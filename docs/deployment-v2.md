# TwoSides v2 — Deployment (Free Tier)

## Topology

```
Browser ──HTTPS──▶ Vercel (Next.js static) ──/api rewrite──▶ HTTP API (Fastify)
   │                                                              │
   └────WSS────▶ Cloudflare Worker ──▶ Durable Object Hub        │ Prisma
                      (origin gate)     (RAM engine)             ▼
                                                     Supabase PostgreSQL
                                                     (metadata only)
```

## 1. Supabase (database)

1. Create a project (Free). Note the connection string (direct session-mode/pooler URL).
2. SQL Editor → run `supabase/migrations/0001_init.sql` (tables + RLS deny-all for anon).
3. Keep the **service-role key server-side only**. Browser gets no Supabase keys.
4. `DATABASE_URL` for the API = Supabase connection string (pooler port 6543 with `?pgbouncer=true` recommended).

## 2. Cloudflare realtime tier

```bash
cd apps/realtime-worker
npm install
npx wrangler login
# set vars in wrangler.toml: ALLOWED_ORIGINS=https://your-site.vercel.app, AUTH_VERIFY_URL, MODERATION_URL
npx wrangler deploy
```

- One named hub object (`twosides-hub`) — single-writer matchmaking.
- Set a Durable Objects **spend limit** (dashboard → Workers → Settings) + email alert at 80% of free quota.
- Local dev: `npm run dev` in `apps/realtime-worker` (wrangler dev), or use the self-hosted WS transport (`apps/server` `/ws`) — same engine.

## 3. HTTP API (Fastify)

Self-host options (free): Fly.io trial/Hobby, Render free web service (sleeps — acceptable for moderation tier, NOT for chat), or a $0-tier VPS. The API is stateless; scale horizontally freely.

```bash
DATABASE_URL=... SESSION_SECRET=... GEOIP_PROVIDER=ipinfo CORS_ORIGIN=https://your-site.vercel.app npm start
```

Env: see `.env.example` (+ `AUTH_VERIFY_URL`/`MODERATION_URL` counterparts on the Worker).

## 4. Vercel frontend

1. Import the repo; set root to `apps/web`.
2. Env: `NEXT_PUBLIC_API_BASE=https://api.your-domain`, `NEXT_PUBLIC_WS_URL=wss://realtime.your-domain/ws`.
3. `apps/web/vercel.json` rewrites `/api/*` to the API host (replace `REPLACE_WITH_API_HOST`).
4. Deploy. Verify security headers (`vercel.json` ships nosniff/DENY/referrer/permissions policies).

## 5. Clients must never…

- Touch Supabase directly (no anon key in browser bundles).
- Store messages (no localStorage/IndexedDB/service-worker caches — enforced by code audit; service workers are not registered by this app).
- Fall back to polling (transport is WS-only with jittered reconnect).

## 6. Verification checklist

- [ ] Two browsers (MALE/FEMALE) match; SENT → DELIVERED → SEEN ticks correct.
- [ ] Refresh mid-chat: history gone, must re-match.
- [ ] Next/End clear UI immediately.
- [ ] Supabase tables contain zero message rows (there is no such table).
- [ ] Cloudflare dashboard shows hibernation (duration ~0 idle).
- [ ] Origin rejection: WS from disallowed origin → 403.

## Local development (unchanged)

```bash
docker compose up -d db redis   # Postgres (+ optional Redis)
npm run dev                      # turbo: web:3000, server:4000 (HTTP + /ws), admin:3100
node tests/load/smoke.mjs        # live two-client acceptance
npx vitest run tests/unit tests/integration
```
