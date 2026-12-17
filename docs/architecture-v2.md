# TwoSides v2 — Zero-Persistence, Free-Tier Architecture

## Decision summary

| Tier | Choice | Why |
|------|--------|-----|
| Frontend | **Vercel Free (Hobby)** — Next.js static app | $0; global CDN; preview deploys. Holds NO chat state/transcripts. |
| Realtime | **Cloudflare Worker + one Durable Object ("Hub")** | The only free tier with persistent WebSockets + single-writer consistency + hibernation ($0 idle). |
| Database | **Supabase Free (PostgreSQL)** | Reports/blocks/bans/sessions/admins ONLY. No messages table exists. |
| Redis | **None** | Explicitly unnecessary (§ below). Removed from the hot path; optional legacy cache only. |
| HTTP API | Fastify server (self-hosted / Fly / Render free) **or** Vercel Functions | Sessions, GeoIP, moderation endpoints. Stateless; Postgres-backed. |

## Why not Vercel-only for chat?

Verified against current (2026) Vercel docs:

- WebSockets on Vercel Functions are in **public beta** (since Jun 2026) and connections **close at the function's max duration — 300s on Hobby**. Every chat would sever every 5 minutes.
- Vercel's own guidance: a connection is pinned to one function instance; cross-instance state must live in an **external store** (they recommend Redis). That directly violates the $0/no-Redis constraint and the zero-persistence delivery path.
- Billing: idle WebSockets still count toward provisioned memory.

→ Vercel is excellent for the frontend; it is the wrong place for the persistent realtime tier. The Durable Object hub replaces it with hibernation billing (idle = free).

## Why not Supabase Realtime as transport?

Forbidden by requirements (§2.7) and technically wrong here: Realtime (Postgres changes/broadcast) adds a database hop to every message and persists-oriented semantics. We need direct WS forwarding in RAM.

## Why no Redis?

Matchmaking consistency needs a **single writer**. Options: Redis Lua (previous design) or one Durable Object (this design). The DO gives the same atomicity with zero extra services, zero cost at idle (hibernation), and global edge placement. Redis would only add a hop + a billable service. The engine (`apps/server/src/realtime/engine.ts`) is transport-agnostic: swap the DO for Redis-backed queues later without rewriting app logic.

## Data flow (message path — no DB, no Redis)

```
A browser --WSS--> Cloudflare Worker --> Hub DO (RAM) --> B socket
                     (origin+token gate)   engine.handleFrame
A <-------- {"t":"sent"} -----------------+
B --> ack_delivered/ack_seen (RAM scalars only, TTL 120s)
```

Persistence that remains (all metadata, never bodies):
- Supabase: users, sessions (token **hashes**), reports, blocks, bans, mod actions, security events, admins.
- Report `description` is the reporter's own typed text (≤1000 chars), classified as moderation evidence with a 90-day purge (see `docs/security.md`).

## Free-tier budgets (verified Dec 2026)

### Cloudflare Workers Free + Durable Objects
- DO requests: **100,000/day** (WS messages billed 20:1 → effectively ~2M small messages/day before request limits bind; connections count 1 each).
- DO duration: **13,000 GB-s/day** — with hibernation, idle sockets cost 0; active handling is billed per wall-clock.
- SQLite DO storage: 5M row reads/day, 100k writes/day, 5 GB total (we store nothing in DO storage).
- Exceeding free limits → operations **fail with errors** (no silent charges). Set a spend limit + alerts.
- At 500 concurrent users chatting lightly, daily requests ≈ connections (k sight) + msgs/20 — comfortably inside free tier. At 20k users the request budget needs Workers Paid ($5/mo) — see `docs/costs.md`.

### Supabase Free
- 500 MB database, 1 GB file storage, 5 GB egress, 50k MAU, **2 projects**.
- **Pauses after 7 days of inactivity** (wake takes ~seconds-minutes; never on the chat path).
- Shared CPU (500 MB RAM). Our tables are tiny (metadata only).
- Commercial use: permitted on free tier (check current ToS at launch).

### Vercel Hobby (frontend)
- 100 GB bandwidth/mo, serverless function limits apply if used. We serve static + `/api` rewrites to the API tier; no chat on Vercel Functions.

## Scaling path (no rewrite)

1. **Now (free):** 1 DO hub. Single-writer matchmaking is exact; latency is edge-local.
2. **Growth:** shard hubs by region/gender? No — keep one hub until request budget forces Workers Paid; DO hibernation scales duration-independent of users for idle sockets.
3. **Paid trigger points:** DO requests/day > 100k sustained, or Supabase egress > 5 GB, or Vercel bandwidth > 100 GB → estimated +$5–25/mo (see costs). Architecture unchanged.

## Files

- Engine (shared logic): `apps/server/src/realtime/engine.ts`
- Cloudflare adapter: `apps/realtime-worker/src/index.ts` (+ `wrangler.toml`)
- Local WS transport (same engine): `apps/server/src/realtime/ws-transport.ts`
- Supabase schema (RLS, no messages): `supabase/migrations/0001_init.sql`
- Vercel config: `apps/web/vercel.json`
