# TwoSides

Bangladesh-focused anonymous random stranger chat platform for adults (18+). Pick Male or Female, accept the rules, and get matched one-to-one with a stranger across Bangladesh for real-time text chat.

> **Status:** Complete single-phase delivery (see [docs/FINAL-REPORT.md](docs/FINAL-REPORT.md)). Locally proven at **500 concurrent users** (k6, all thresholds pass); 20,000 is the architectural objective and remains **unproven** until benchmarked on production-equivalent multi-instance infrastructure — no results are fabricated.

## Features

- Anonymous guest sessions (opaque tokens, hash-only storage; no names/phone numbers)
- Self-declared gender (Male/Female), opposite-gender matching only
- 18+ age gate + Terms/Privacy/Guidelines acceptance (client + server validated)
- Bangladesh-only access via server-side GeoIP (mock provider refuses to boot in production)
- **Redis-authoritative distributed matchmaking** — atomic Lua reservation, hash-tagged (Cluster-safe) keys, block + recent-match exclusions
- Real-time text chat over Socket.IO (typing indicators, Next/Skip, disconnect, jittered reconnect, sender-inclusive broadcast)
- Report (8 categories incl. suspected underage), Block, rate limiting, temp/permanent bans
- Real admin dashboard (login, stats, reports, bans, security events, moderation audit) at `apps/admin`
- Horizontal scaling: stateless replicas + Socket.IO Redis adapter + nginx LB; Prometheus/Grafana compose profile

## Tech Stack

| Layer | Tech |
|-------|------|
| Frontend | Next.js 14, React, TypeScript, Tailwind CSS, Framer Motion |
| Backend | Node.js, Fastify, Socket.IO, TypeScript |
| Data | PostgreSQL (Prisma), Redis (ioredis) |
| Validation | Zod |
| Testing | Vitest (unit + integration), k6 (progressive 100→20000 profiles) |
| Infra | Docker Compose, nginx LB, Prometheus/Grafana, Cloudflare-ready |

## Monorepo Layout

```
apps/
  web/        Next.js user app (landing → gender → terms → matching → chat)
  server/     Fastify API + Socket.IO (Redis matchmaking, chat, security, GeoIP services)
  admin/      Protected admin dashboard (login, stats, reports, bans)
packages/
  shared/     Types, constants (Redis keys, limits)
  validation/ Zod schemas
  database/   Prisma schema (11 models incl. Admin)
  config/     Env loading/validation
infrastructure/
  docker/     Dockerfiles (web/server/admin) — all build; server container smoke-tested
  deployment/ nginx load-balancer config
  monitoring/ Prometheus scrape config
docs/         architecture, database, api, matchmaking, security, scaling, deployment, load-testing, FINAL-REPORT
tests/
  unit/       Vitest unit tests
  integration/ Vitest integration (Lua race safety, blocks, exclusions, auth)
  load/       k6 script + harness + per-level reports (results/)
```

## Quick Start (local)

Prerequisites: Node ≥ 20, Docker, k6 (for load tests).

```bash
cp .env.example .env   # SESSION_SECRET (32+ chars), DATABASE_URL, REDIS_URL
docker compose up -d db redis
npx prisma db push --schema packages/database/prisma/schema.prisma
ADMIN_SEED_EMAIL=admin@twosides.example ADMIN_SEED_PASSWORD='ChangeMe123!' npm run dev
# web: http://localhost:3000 · server: http://localhost:4000 (/health) · admin: http://localhost:3100
```

## Verification

- `npm run build` (turbo) + `tsc --noEmit` — clean
- `npx vitest run tests/unit tests/integration` — **18/18 pass**
- Docker: all images build; server container `/health` + `/ready` = 200
- Load: **500 VU local run — exit 0**, ws p95 1.4ms, message p95 10ms, 2,837 matches, 0% errors ([results/500.md](tests/load/results/500.md)); 5000/10000/20000 reports explicitly NOT RUN pending distributed infra ([results/20000.md](tests/load/results/20000.md))

## Docs

- [Final Report](docs/FINAL-REPORT.md) — features, capacity, bottlenecks, costs, security findings, limitations
- [Architecture](docs/architecture.md) · [Database](docs/database.md) · [API](docs/api.md) · [Matchmaking](docs/matchmaking.md)
- [Security](docs/security.md) · [Scaling](docs/scaling.md) · [Deployment](docs/deployment.md) · [Load Testing](docs/load-testing.md)
