# TwoSides — Matchmaking (single-writer Durable Object)

> v2 note: production matchmaking now runs in ONE Cloudflare Durable Object (apps/realtime-worker) using the transport-agnostic engine (apps/server/src/realtime/engine.ts). The Redis Lua design below is retained as the self-hosted fallback reference and race-safety proof.

# TwoSides — Matchmaking (Redis-authoritative)

## Design

Users queue by self-declared gender (MALE / FEMALE) in Redis lists. A male user only ever matches a female user and vice versa. No same-gender matching, no self-match, one active conversation per user.

Implementation: `apps/server/src/lib/redis-matchmaking.ts` (Lua scripts) + `apps/server/src/services/matchmaking.ts` (service layer). **Redis is the source of truth for matchmaking state** — no in-process queues.

## Data structures (hash-tagged, Redis Cluster single-slot safe)

| Key | Type | Purpose |
|-----|------|---------|
| `twosides:{match}:queue:MALE` / `:FEMALE` | LIST (FIFO) | Waiting userIds |
| `twosides:{match}:user:<id>` | HASH | state (queued/matched), gender, partnerId, conversationId, socketId, joinedAt |
| `twosides:{match}:conv:<id>` | HASH | members a/b + createdAt (room verification) |
| `twosides:{match}:excl:<id>` | SET (TTL 60s) | Recent partners excluded from rematch |
| `twosides:{match}:block:<id>` | SET | Blocked users (mirrored from DB on block) |

## Atomic reservation (Lua)

One script does everything atomically on the owning slot:

1. If requester already `matched`, return existing conversation.
2. Enqueue requester if not queued (idempotent) with TTL'd user hash.
3. Scan opposite queue oldest-first; skip blocked-either-way and recently-excluded candidates.
4. On first eligible candidate: mark **both** `matched`, remove both from queues, write conv hash + mutual exclusions — all atomically. No other instance can interleave, so double-matching is impossible (proven by the concurrent-findMatch integration test: 5 racers, exactly 1 winner).
5. Stale queue entries (user hash gone / state ≠ queued) are pruned in-script.

PostgreSQL conversation+participants are persisted *after* the Redis reservation wins, then both clients are notified via per-user Socket.IO rooms (`user:<id>`) through the Redis adapter — works across instances.

## Expiry & cleanup

- Queue user hashes carry a TTL (300s default); a periodic pruner (`pruneStale`) removes dead entries.
- Disconnect: `removeFromQueue` Lua removes the user and deletes state; if matched, `endConversation` clears both sides, marks the DB conversation ENDED, notifies the partner, and records exclusions.
- `Next`: ends current pair (exclusions first), then re-runs matchmaking for the requester queuing behind existing waiters. Simultaneous Next from both sides is safe — teardown is delete-idempotent.
- `Block`: upserts DB block, mirrors into the Redis block set, ends the live conversation if the blocked user is the current partner.

## Security invariants

- Client-supplied `userId`/gender are never trusted: socket auth validates the session token (or user row: gender match, country eligible, not banned) before any matchmaking call.
- Conversation membership is verified (Redis conv hash, DB fallback) on join and on every message.
