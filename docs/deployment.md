# TwoSides — Deployment

## Prerequisites

- Node.js >= 20, npm >= 10
- Docker + Docker Compose (for local infra)
- PostgreSQL 16, Redis 7 (or managed equivalents)

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Copy env template and configure
cp .env.example .env
# Edit .env: DATABASE_URL, REDIS_URL, SESSION_SECRET (min 32 chars)

# 3. Start Postgres + Redis
docker compose up -d db redis

# 4. Generate Prisma client and push schema
npm run db:generate
npx prisma db push --schema packages/database/prisma/schema.prisma

# 5. Run dev servers (turbo)
npm run dev
# web: http://localhost:3000
# server: http://localhost:4000
# admin: http://localhost:3100
```

## Production (Docker Compose)

```bash
cp .env.example .env
# Set production values: NODE_ENV=production, COOKIE_SECURE=true, real DATABASE_URL/REDIS_URL

docker compose up -d --build
```

Services:
- `web` — Next.js frontend (3000)
- `server` — Fastify + Socket.IO (4000)
- `admin` — Admin dashboard (3100)
- `db` — PostgreSQL (5432)
- `redis` — Redis (6379)
- `lb` (production profile) — nginx load balancer with WebSocket upgrade support (80)

## Horizontal Scaling

For the 20K target:

1. Run multiple `server` replicas behind the load balancer. Socket.IO uses the Redis adapter, so events broadcast across instances.
2. Use managed PostgreSQL with PgBouncer connection pooling; size per-instance pools so total connections stay within DB limits.
3. Use Redis Cluster or managed Redis with persistence; Lua matchmaking scripts require cluster hash tags if sharded — see `docs/matchmaking.md`.
4. Put Cloudflare in front for DDoS protection and TLS.
5. Enable sticky sessions only if polling fallback is needed; prefer WebSocket transport.

## Environment Variables

See `.env.example` for the full list. Key production settings:

| Variable | Notes |
|----------|-------|
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string |
| `SESSION_SECRET` | Min 32 chars; rotate on compromise |
| `GEOIP_PROVIDER` | `ipinfo` / `maxmind` / `mock` (mock only for dev) |
| `CORS_ORIGIN` | Frontend origin(s) |
| `COOKIE_SECURE` | `true` in production (HTTPS) |

## Migrations

```bash
npx prisma migrate dev --schema packages/database/prisma/schema.prisma
npx prisma migrate deploy --schema packages/database/prisma/schema.prisma  # production
```

## Health Checks

- `GET /health` — liveness
- `GET /ready` — readiness (extend to check DB/Redis in production hardening)

Wire these into the load balancer / orchestrator health probes. Graceful shutdown handles SIGTERM (drains HTTP; Socket.IO disconnects clients who reconnect elsewhere).

## Failure Behavior

- **Server instance crash**: clients reconnect to remaining instances; in-flight conversations on the dead instance end.
- **Redis unavailable**: matchmaking pauses; existing conversations continue.
- **PostgreSQL unavailable**: new sessions/messages fail; existing Socket.IO connections degrade.
- No zero-downtime guarantee is made.
