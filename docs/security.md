# TwoSides — Security

## Principles

Anonymous chat for adults (18+) in Bangladesh. Gender and age are self-declared; the platform cannot guarantee they reflect reality. Anonymous accounts are **not** completely untraceable — IP addresses are processed for country eligibility and abuse prevention.

## Controls

| Area | Implementation |
|------|----------------|
| Country restriction | Server-side GeoIP check on session creation + socket auth; fail closed on provider errors (except dev mock). Provider replaceable via `GEOIP_PROVIDER` (`ipinfo` / `maxmind`). BD only. VPN/proxy signals considered; country is an access-control signal, not proof of citizenship. |
| Age gate | Explicit 18+ confirmation required client- and server-side (Zod schema rejects `is18Plus=false`). |
| Terms acceptance | Required checkbox; server validates `termsAccepted=true`. |
| Authentication | Guest sessions stored in PostgreSQL; Socket.IO handshake validates user exists, not banned, country eligible. Secure httpOnly cookies for HTTP API. |
| Authorization | Conversation membership verified on every `join_conversation` / `send_message`. Client-supplied participant IDs never trusted. |
| Input validation | Zod schemas on REST + socket payloads; message length ≤ 1000 chars; description ≤ 1000 chars. |
| Rate limiting | Redis counters: per-user message limit (30/min), API limit (60/min window). |
| Bans | Temporary/permanent bans in DB, cached in Redis; enforced at socket auth and re-checked on expiry. |
| Blocks | DB + Redis set; blocked pairs never rematched. |
| Reports | Full category taxonomy incl. suspected underage; evidence restricted to admins with audit trail. |
| CORS / Origin | `CORS_ORIGIN` allow-list; Socket.IO CORS restricted to frontend origin. |
| Secrets | Env-only (`SESSION_SECRET` ≥ 32 chars); `.env.example` committed, `.env` git-ignored. |
| Audit logging | `SecurityEvent` + `ModAction` tables record auth failures, bans, moderation decisions. |
| Headers / XSS | React output encoding by default; add security headers (CSP, HSTS) at the edge (Cloudflare/nginx) in production. |

## Admin Security

- Separate admin app (`apps/admin`) with its own auth surface (email/password + planned MFA).
- Admin endpoints must require role checks before production exposure — currently `/api/admin/*` routes exist for stats/reports; production hardening must gate them behind `SUPER_ADMIN`/`ADMIN` role + MFA and never expose private user data beyond moderation need.

## Data Minimization

No names, phone numbers, or precise location collected. Precise location is never exposed to other users. Chat content retained only for moderation with documented retention; see `docs/database.md`.

## Incident Response (outline)

1. Revoke compromised sessions (`Session.status = BANNED/INACTIVE`), rotate `SESSION_SECRET`.
2. Review `SecurityEvent`/`ModAction` audit logs.
3. Apply bans; purge evidence per retention policy.
4. Rotate DB/Redis credentials; review dependency audit (`npm audit`).
