# TwoSides — Load Testing (Single Unified Suite)

## Profiles

| Profile | Concurrent users | Where it may run |
|---------|-----------------|------------------|
| 100 | 100 | Local laptop (Docker Compose) |
| 500 | 500 | Local laptop |
| 1000 | 1,000 | Local laptop (upper bound of laptop validity) |
| 5000 | 5,000 | Staging: multiple server replicas + dedicated generator host |
| 10000 | 10,000 | Production-equivalent infra + distributed generators |
| 20000 | 20,000 | Production-equivalent infra + distributed generators |
| endurance | 2,000 for 30m | Staging soak (leak/stability) |

**Honesty rule:** 5,000+ results are only valid on production-equivalent infrastructure. The harness (`tests/load/harness.mjs`) refuses to run 10000/20000 against localhost unless `LOCAL_HIGH_SCALE=1` is set explicitly, and labels any local high-scale run as non-production. Never present a laptop run as a production benchmark.

## What each VU does (`tests/load/k6-load-test.js`)

1. `POST /api/auth/session` (real guest session; server-side GeoIP + token).
2. Socket.IO `websocket` connect with the session token.
3. `find_match` → waits for `match_found` (matched) or stays queued.
4. Sends 1–3 realistic chat messages; measures delivery latency.
5. Exercises `next_partner` (Next/Skip) with probability, disconnect/reconnect.
6. Gender distribution configurable via `GENDER_MALE_PCT` (default 50/50).

## Scenario coverage

- WebSocket connection establishment + sustained sessions
- Concurrent matchmaking (/atomic Lua reservation; race-condition profile in integration tests)
- Realistic chat traffic + message-delivery latency percentiles
- Next/Skip storms, disconnect/reconnect churn
- Queue imbalance (`--imbalance` → 90% male) — verifies graceful queue growth/expiry, no deadlock
- Redis Lua coordination under contention (integration test)
- PostgreSQL load (pool saturation visible in server metrics; monitor via `/api/metrics`)
- Failure recovery: kill a replica mid-run (`docker compose kill server-2`) and observe reconnects; mass-reconnect jitter is client-side (`reconnectionDelayMax`)
- Memory/CPU: server `/api/metrics` (RSS/heap/uptime/connections) scraped by Prometheus; endurance profile soaks for leaks
- Long-duration endurance (2000 VU / 30m)

## Acceptance criteria (k6 thresholds)

- `checks` pass rate ≥ 98%
- Session HTTP p95 < 800ms
- WS connect p95 < 3000ms
- Match latency p95 < 5000ms (balanced queues)
- Message latency p95 < 500ms
- Error rate < 2%

## Running

```bash
# Local (100 / 500 / 1000)
docker compose up -d db redis
DATABASE_URL=postgresql://user:pass@localhost:5432/twosides npx prisma db push --schema packages/database/prisma/schema.prisma
node tests/load/harness.mjs --profile 100
node tests/load/harness.mjs --all-local

# Imbalance scenario
node tests/load/harness.mjs --profile 500 --imbalance

# Staging (5k+): point BASE_URL at the staging load-balanced endpoint
node tests/load/harness.mjs --profile 5000 --base http://staging.example.com:4000
```

Per-level reports land in `tests/load/results/<profile>.md` (+ raw `<profile>.json`).

## Reporting rules

Record actual achieved concurrency, error rates, and latencies. If a level fails, document the bottleneck (event-loop lag, Redis Lua throughput, PG pool, LB limits) and the infra change required. **Never fabricate passing results.**
