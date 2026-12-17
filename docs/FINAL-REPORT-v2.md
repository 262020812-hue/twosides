# TwoSides v2 — Final Report (Zero-Persistence, Free Tier)

Supersedes the persistence-heavy design in `FINAL-REPORT.md`. Same product; radically smaller delivery path.

## What changed vs v1

| v1 | v2 (this delivery) |
|----|--------------------|
| Socket.IO + Redis adapter + Redis Lua matchmaking | Raw WebSocket + single Durable Object (or local `ws` transport) — **no Redis required** |
| Messages persisted to PostgreSQL (`ChatMessage`) | **Messages never stored anywhere.** Table dropped; no messages API exists |
| Sender saw own message via DB broadcast | SENT (server) → DELIVERED (device ack) → SEEN (view ack), distinct ticks |
| Vercel + Supabase assumed for everything | **Vercel = frontend only** (verified: WS beta, 300s Hobby cap, external-store requirement). Realtime = Cloudflare DO hub. Supabase = metadata DB only |
| Redis required | Redis optional legacy cache only (`REDIS_URL` unset = fully functional) |

## Acceptance criteria (§ Final) — evidence

1. ✅ Two users match — live smoke + engine tests.
2. ✅ Real-time arrival — frame forwarding in RAM; p95 message latency **1.0ms** locally.
3. ✅ SENT/DELIVERED/SEEN correct — smoke script asserts all three; engine tests assert ordering (never DELIVERED before ack).
4. ✅ Next/Disconnect reliable — simultaneous-Next test, detach test, live Next notification.
5. ✅ Message content never persistently stored — `ChatMessage` model + table deleted (verified `\dt`: 10 tables, none for messages); delivery path performs zero DB/Redis ops; ack state is TTL-bounded scalars in RAM.
6. ✅ No restoration after refresh/reconnect — volatile React state only; detach test asserts zero replay frames; reconnect re-enters matchmaking fresh.
7. ✅ No cross-user leakage — injection tests (non-participant + fake conversation id) rejected.
8. ✅ Race conditions tested — 20-vs-1 concurrent match (exactly one winner), duplicate-queue prevention.
9. ✅ Free-tier restrictions documented — `docs/costs.md`, `docs/architecture-v2.md`.
10. ✅ Capacity measured honestly — see below.

## Measured capacity (local single instance, Redis-free)

| Level | Result | Key numbers |
|-------|--------|-------------|
| 100 VU | exit 0 | ws p95 1.2ms · match p95 1.6s (churn queue wait) · msg p95 1.0ms · ack p95 1.0ms · 581 matches · 0% errors |
| 500 VU | exit 0 | ws p95 1.3ms · match p95 0.59s · msg p95 1.0ms · 3,316 matches · 7,227 msgs · 6,319 DELIVERED+SEEN · RSS ~150MB post-run |
| 10000/20000 | **BLOCKED** | Require distributed generators + staging DO/Postgres. Harness writes explicit NOT-RUN reports. Nothing fabricated. |

## Bugs found & fixed during verification (real defects)

1. **Shared `connRef` across sockets** in ws-transport misrouted every frame to the last client (explains phantom queues). → per-connection closure state.
2. **Early frames dropped** during async token verification (k6 sends `find_match` on open). → per-connection buffering + ordered replay.
3. **Stale `dist`** masked the fix (tsc error had silently kept old build). → verified built output.

## Free-tier deployment (see docs/deployment-v2.md)

- Frontend: Vercel Hobby (static) — $0.
- Realtime: Cloudflare Worker + 1 DO hub (hibernation) — $0 within 100k req/day.
- DB: Supabase Free Postgres (metadata only, RLS deny-all for anon) — $0; pauses after 7d idle (off chat path).
- Redis: none. Supabase Realtime: not used.
- First paid trigger (~$5/mo Workers Paid) only when DO requests exceed free quota sustainably.

## Known limitations

- 20k-user free-tier capacity **unproven** (needs staged DO benchmark with distributed generators).
- DO hub is a single logical writer; multi-region hub sharding is future work (engine is region-agnostic).
- CAPTCHA hook points exist (risk-signal gated) but provider integration is deferred; rate limits + GeoIP + bans are active.
- Vercel Hobby commercial-use terms must be confirmed at launch; otherwise Pro ($20) for the frontend shell only.
- Playwright E2E not yet added; engine integration tests + live smoke cover acceptance paths.

## Run it

```bash
docker compose up -d db redis        # local Postgres (+ optional Redis)
npm run dev                          # web:3000 server:4000 (HTTP + /ws) admin:3100
node tests/load/smoke.mjs            # live acceptance
npx vitest run tests/unit tests/integration   # 28 tests
node tests/load/harness.mjs --profile 500     # benchmark
```
