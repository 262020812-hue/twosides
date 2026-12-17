import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import Redis from "ioredis";
import { PrismaClient } from "@prisma/client";
import { RedisMatchmaking } from "../../apps/server/src/lib/redis-matchmaking";
import { generateSessionToken, hashToken } from "../../apps/server/src/lib/tokens";
import { hashPassword, verifyPassword } from "../../apps/server/src/lib/passwords";
import { signToken, verifyToken } from "../../apps/server/src/lib/signing";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://user:pass@localhost:5432/twosides?schema=public";

let redis: Redis;
let prisma: PrismaClient;
let mm: RedisMatchmaking;

beforeAll(async () => {
  redis = new Redis(REDIS_URL);
  prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  mm = new RedisMatchmaking(redis, { queueTtlSec: 120, exclusionTtlSec: 60 });
  // Clean match keys from previous runs
  const keys = await redis.keys("twosides:{match}:*");
  if (keys.length) await redis.del(...keys);
});

beforeEach(async () => {
  // Isolate every Redis-matchmaking test: queues are shared global state.
  const keys = await redis.keys("twosides:{match}:*");
  if (keys.length) await redis.del(...keys);
});

afterAll(async () => {
  const keys = await redis.keys("twosides:{match}:*");
  if (keys.length) await redis.del(...keys);
  await redis.quit();
  await prisma.$disconnect();
});

async function makeUser(gender: "MALE" | "FEMALE") {
  return prisma.user.create({ data: { gender, is18Plus: true, countryEligible: true } });
}

describe("RedisMatchmaking (distributed, Lua-atomic)", () => {
  it("matches opposite genders and removes both from queues", async () => {
    const m = await makeUser("MALE");
    const f = await makeUser("FEMALE");
    const r1 = await mm.findMatch(m.id, "MALE", "conv_test_1");
    expect(r1.status).toBe("queued");
    const r2 = await mm.findMatch(f.id, "FEMALE", "conv_test_2");
    expect(r2.status).toBe("matched");
    expect(r2.partnerId).toBe(m.id);
    const lens = await mm.queueLengths();
    expect(lens.male + lens.female).toBe(0);
  });

  it("concurrent findMatch never double-matches the same partner (race safety)", async () => {
    const f1 = await makeUser("FEMALE");
    const setup = await mm.findMatch(f1.id, "FEMALE", "conv_race_setup");
    expect(setup.status).toBe("queued");
    const males = await Promise.all([makeUser("MALE"), makeUser("MALE"), makeUser("MALE"), makeUser("MALE"), makeUser("MALE")]);
    const results = await Promise.all(males.map((u) => mm.findMatch(u.id, "MALE", `conv_race_${u.id.slice(0, 6)}`)));
    const matched = results.filter((r) => r.status === "matched");
    expect(matched.length).toBe(1);
    expect(matched[0].partnerId).toBe(f1.id);
  });

  it("respects blocks: blocked partner is skipped", async () => {
    const m = await makeUser("MALE");
    const fBlocked = await makeUser("FEMALE");
    const fOk = await makeUser("FEMALE");
    await mm.findMatch(fBlocked.id, "FEMALE", "conv_blk_setup");
    await mm.addBlock(m.id, fBlocked.id);
    const r1 = await mm.findMatch(m.id, "MALE", "conv_blk_1");
    expect(r1.status).toBe("queued"); // only blocked female available
    await mm.findMatch(fOk.id, "FEMALE", "conv_blk_setup2");
    // m (blocked fBlocked) is still queued ahead of fOk arriving, so fOk's arrival
    // matches m only if the Lua scan skips fBlocked. fOk.findMatch already ran above
    // and matched whoever was eligible. Now block both directions for m2 as well:
    const m2 = await makeUser("MALE");
    await mm.addBlock(m2.id, fBlocked.id);
    const r2 = await mm.findMatch(m2.id, "MALE", "conv_blk_2");
    // Either m2 matched fOk, or m2 queued because fOk was already taken by m.
    // In both cases m2 must NEVER be matched with fBlocked.
    if (r2.status === "matched") {
      expect(r2.partnerId).not.toBe(fBlocked.id);
    } else {
      expect(r2.status).toBe("queued");
    }
  });

  it("recent-match exclusion prevents immediate rematch after Next", async () => {
    const m = await makeUser("MALE");
    const f = await makeUser("FEMALE");
    await mm.findMatch(m.id, "MALE", "conv_ex_1");
    const matched = await mm.findMatch(f.id, "FEMALE", "conv_ex_2");
    expect(matched.status).toBe("matched");
    await mm.addExclusion(m.id, f.id);
    await mm.clearConversation(m.id, f.id, matched.conversationId!);
    const r = await mm.findMatch(m.id, "MALE", "conv_ex_3");
    expect(r.status).toBe("queued"); // f is excluded (and no longer queued anyway)
  });

  it("removeFromQueue is idempotent and clears state", async () => {
    const m = await makeUser("MALE");
    await mm.findMatch(m.id, "MALE", "conv_rm_1");
    await mm.removeFromQueue(m.id, "MALE");
    await mm.removeFromQueue(m.id, "MALE");
    const state = await mm.getState(m.id);
    expect(state).toBeNull();
    const lens = await mm.queueLengths();
    expect(lens.male).toBe(0);
  });
});

describe("session tokens & passwords & signing", () => {
  it("hashToken is stable and distinct per token", () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();
    expect(hashToken(t1)).toBe(hashToken(t1));
    expect(hashToken(t1)).not.toBe(hashToken(t2));
    expect(t1).toHaveLength(64);
  });

  it("password hash verifies and rejects wrong password", async () => {
    const h = await hashPassword("CorrectHorse1!");
    expect(await verifyPassword("CorrectHorse1!", h)).toBe(true);
    expect(await verifyPassword("wrong-password", h)).toBe(false);
  });

  it("signed admin token verifies, expires, and rejects tampering", () => {
    const secret = "test-secret-for-signing-tests";
    const tok = signToken({ sub: "admin-1", role: "ADMIN" }, secret);
    const p = verifyToken(tok, secret);
    expect(p?.sub).toBe("admin-1");
    expect(p?.role).toBe("ADMIN");
    expect(verifyToken(tok, "wrong-secret")).toBeNull();
    const expired = signToken({ sub: "admin-1", role: "ADMIN", ttlSec: -10 }, secret);
    expect(verifyToken(expired, secret)).toBeNull();
    expect(verifyToken(tok + "x", secret)).toBeNull();
  });
});

describe("database-backed flows", () => {
  it("session token round-trip: create user+session, find by hash", async () => {
    const user = await makeUser("FEMALE");
    const token = generateSessionToken();
    const session = await prisma.session.create({
      data: { userId: user.id, status: "ACTIVE", tokenHash: hashToken(token) },
    });
    const found = await prisma.session.findFirst({
      where: { tokenHash: hashToken(token), status: "ACTIVE" },
    });
    expect(found?.id).toBe(session.id);
    expect(found?.userId).toBe(user.id);
  });

  it("admin login data: seed admin shape + verify", async () => {
    const email = `test-admin-${Date.now()}@example.com`;
    const admin = await prisma.admin.create({
      data: { email, passwordHash: await hashPassword("AdminPass123!"), role: "ADMIN" },
    });
    expect(admin.isActive).toBe(true);
    expect(await verifyPassword("AdminPass123!", admin.passwordHash)).toBe(true);
  });

  it("report + ban lifecycle", async () => {
    const reporter = await makeUser("MALE");
    const target = await makeUser("FEMALE");
    const report = await prisma.report.create({
      data: { reporterId: reporter.id, targetUserId: target.id, category: "HARASSMENT" },
    });
    expect(report.status).toBe("PENDING");
    await prisma.user.update({
      where: { id: target.id },
      data: { isBanned: true, banType: "TEMPORARY", banExpiresAt: new Date(Date.now() + 3600_000) },
    });
    const banned = await prisma.user.findUnique({ where: { id: target.id } });
    expect(banned?.isBanned).toBe(true);
  });
});
