import type Redis from "ioredis";

/**
 * Redis-authoritative distributed matchmaking.
 *
 * Data structures (single Redis DB, hash-tagged for Cluster compatibility):
 *   twosides:{queue:MALE}    LIST  userIds, FIFO (LPUSH head / RPOPLPUSH semantics via Lua)
 *   twosides:{queue:FEMALE}  LIST
 *   twosides:{user:<id>}     HASH  state: queued|matched|idle, gender, conversationId, socketId, joinedAt
 *   twosides:{excl:<id>}     SET   userIds excluded from re-matching (recent partners, TTL-managed)
 *   twosides:{block:<id>}    SET   blocked userIds (mirrored from DB)
 *   twosides:{conv:<id>}     HASH  members + createdAt
 *
 * All keys for a given pair share the same hash tag `{...}` so the Lua script is
 * single-slot safe on Redis Cluster.
 *
 * The match operation is a Lua script that atomically:
 *   1. marks the requester queued,
 *   2. scans the opposite queue for an eligible partner (not blocked either way,
 *      not recently matched, still queued+alive),
 *   3. reserves both users (state -> matched), removes them from queues,
 *      writes conversation hash + exclusions.
 * No other instance can interleave, so double-matching is impossible.
 */
export interface MatchResult {
  status: "matched" | "queued" | "already_matched" | "error";
  partnerId?: string;
  conversationId?: string;
  queuePosition?: number;
  message?: string;
}

/**
 * KEYS: [queueMine, queueOpp, myUserKey, oppUserKeyPrefix? no...]
 * We use a fixed key layout with hash tags so ARGV carries ids.
 *
 * ARGV: [myUserId, myGender, oppGender, nowMs, queueTtlSec, exclTtlSec, conversationId]
 */
export const MATCH_LUA = `
local myId = ARGV[1]
local myGender = ARGV[2]
local oppGender = ARGV[3]
local nowMs = tonumber(ARGV[4])
local queueTtl = tonumber(ARGV[5])
local exclTtl = tonumber(ARGV[6])
local convId = ARGV[7]

local function userKey(id) return "twosides:{match}:user:" .. id end
local function queueKey(g) return "twosides:{match}:queue:" .. g end
local function exclKey(id) return "twosides:{match}:excl:" .. id end
local function blockKey(id) return "twosides:{match}:block:" .. id end
local function convKey(id) return "twosides:{match}:conv:" .. id end

local myKey = userKey(myId)
local myState = redis.call("HGET", myKey, "state")
if myState == "matched" then
  local existing = redis.call("HGET", myKey, "conversationId")
  return {"already_matched", "", existing or "", "0"}
end

-- Enqueue requester if not already queued (idempotent)
if myState ~= "queued" then
  redis.call("HSET", myKey, "state", "queued", "gender", myGender, "joinedAt", ARGV[4])
  redis.call("EXPIRE", myKey, queueTtl)
  redis.call("RPUSH", queueKey(myGender), myId)
end

-- Scan opposite queue from head (oldest first)
local oppQ = queueKey(oppGender)
local candidates = redis.call("LRANGE", oppQ, 0, -1)
for _, candId in ipairs(candidates) do
  if candId == myId then
    -- skip self (should not happen: opposite gender)
  else
    local candKey = userKey(candId)
    local candState = redis.call("HGET", candKey, "state")
    if candState == "queued" then
      local blockedByMe = redis.call("SISMEMBER", blockKey(myId), candId)
      local blockedByCand = redis.call("SISMEMBER", blockKey(candId), myId)
      local exclMine = redis.call("SISMEMBER", exclKey(myId), candId)
      local exclCand = redis.call("SISMEMBER", exclKey(candId), myId)
      if blockedByMe == 0 and blockedByCand == 0 and exclMine == 0 and exclCand == 0 then
        -- Atomic reservation of both users
        redis.call("HSET", myKey, "state", "matched", "partnerId", candId, "conversationId", convId)
        redis.call("HSET", candKey, "state", "matched", "partnerId", myId, "conversationId", convId)
        redis.call("EXPIRE", myKey, 86400)
        redis.call("EXPIRE", candKey, 86400)
        redis.call("LREM", queueKey(myGender), 0, myId)
        redis.call("LREM", oppQ, 0, candId)
        redis.call("HSET", convKey(convId), "a", myId, "b", candId, "createdAt", ARGV[4])
        redis.call("EXPIRE", convKey(convId), 86400)
        redis.call("SADD", exclKey(myId), candId)
        redis.call("SADD", exclKey(candId), myId)
        redis.call("EXPIRE", exclKey(myId), exclTtl)
        redis.call("EXPIRE", exclKey(candId), exclTtl)
        return {"matched", candId, convId, "0"}
      end
    else
      -- stale entry: matched or expired elsewhere; prune
      redis.call("LREM", oppQ, 0, candId)
    end
  end
end

-- No eligible candidate: report queue position (1-based from head)
local pos = 0
local myPos = redis.call("LPOS", queueKey(myGender), myId)
if myPos then pos = myPos + 1 end
return {"queued", "", "", tostring(pos)}
`;

/** Queue-removal + state reset script. ARGV: [userId, gender] */
export const REMOVE_FROM_QUEUE_LUA = `
local uid = ARGV[1]
local gender = ARGV[2]
local userKey = "twosides:{match}:user:" .. uid
local state = redis.call("HGET", userKey, "state")
if state == "queued" then
  redis.call("LREM", "twosides:{match}:queue:" .. gender, 0, uid)
end
redis.call("DEL", "twosides:{match}:user:" .. uid)
return 1
`;

export class RedisMatchmaking {
  constructor(
    private redis: Redis,
    private opts: { queueTtlSec?: number; exclusionTtlSec?: number } = {}
  ) {}

  private get queueTtl() {
    return this.opts.queueTtlSec ?? 300;
  }
  private get exclTtl() {
    return this.opts.exclusionTtlSec ?? 60;
  }

  /** Attempt to match (or enqueue) a user. conversationId is pre-generated by caller. */
  async findMatch(userId: string, gender: "MALE" | "FEMALE", conversationId: string): Promise<MatchResult> {
    const opp = gender === "MALE" ? "FEMALE" : "MALE";
    try {
      const res = (await this.redis.eval(
        MATCH_LUA,
        0,
        userId,
        gender,
        opp,
        String(Date.now()),
        String(this.queueTtl),
        String(this.exclTtl),
        conversationId
      )) as [string, string, string, string];
      const [status, partnerId, convId, position] = res;
      if (status === "matched") {
        return { status: "matched", partnerId, conversationId: convId };
      }
      if (status === "already_matched") {
        return { status: "already_matched", conversationId: convId || undefined };
      }
      return { status: "queued", queuePosition: parseInt(position || "0", 10) };
    } catch (err) {
      return { status: "error", message: err instanceof Error ? err.message : "matchmaking error" };
    }
  }

  /** Remove user from their gender queue and clear state (idempotent). */
  async removeFromQueue(userId: string, gender: "MALE" | "FEMALE"): Promise<void> {
    await this.redis.eval(REMOVE_FROM_QUEUE_LUA, 0, userId, gender);
  }

  async getState(userId: string): Promise<Record<string, string> | null> {
    const h = await this.redis.hgetall(`twosides:{match}:user:${userId}`);
    return h && Object.keys(h).length ? h : null;
  }

  async setSocketId(userId: string, socketId: string): Promise<void> {
    await this.redis.hset(`twosides:{match}:user:${userId}`, "socketId", socketId);
  }

  async addBlock(userId: string, blockedId: string): Promise<void> {
    await this.redis.sadd(`twosides:{match}:block:${userId}`, blockedId);
  }

  async addExclusion(a: string, b: string): Promise<void> {
    const pipe = this.redis.pipeline();
    pipe.sadd(`twosides:{match}:excl:${a}`, b);
    pipe.sadd(`twosides:{match}:excl:${b}`, a);
    pipe.expire(`twosides:{match}:excl:${a}`, this.exclTtl);
    pipe.expire(`twosides:{match}:excl:${b}`, this.exclTtl);
    await pipe.exec();
  }

  async clearConversation(userIdA: string, userIdB: string, conversationId: string): Promise<void> {
    const pipe = this.redis.pipeline();
    pipe.del(`twosides:{match}:user:${userIdA}`);
    pipe.del(`twosides:{match}:user:${userIdB}`);
    pipe.del(`twosides:{match}:conv:${conversationId}`);
    await pipe.exec();
  }

  async queueLengths(): Promise<{ male: number; female: number }> {
    const [male, female] = await Promise.all([
      this.redis.llen("twosides:{match}:queue:MALE"),
      this.redis.llen("twosides:{match}:queue:FEMALE"),
    ]);
    return { male, female };
  }

  /** Remove entries whose user hash vanished or whose joinedAt is stale. Returns pruned count. */
  async pruneStale(maxAgeMs = 300_000): Promise<number> {
    let pruned = 0;
    for (const gender of ["MALE", "FEMALE"] as const) {
      const qkey = `twosides:{match}:queue:${gender}`;
      const ids = await this.redis.lrange(qkey, 0, -1);
      for (const id of ids) {
        const state = await this.redis.hgetall(`twosides:{match}:user:${id}`);
        const joinedAt = state?.joinedAt ? parseInt(state.joinedAt, 10) : 0;
        const stale =
          !state ||
          Object.keys(state).length === 0 ||
          state.state !== "queued" ||
          (joinedAt > 0 && Date.now() - joinedAt > maxAgeMs);
        if (stale) {
          await this.redis.lrem(qkey, 0, id);
          pruned++;
        }
      }
    }
    return pruned;
  }
}

/** Generate a random conversation/session-id. */
export function newId(prefix = "conv"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
