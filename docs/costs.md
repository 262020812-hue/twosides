# TwoSides — Free-Tier Infrastructure & Cost Report

Initial budget: **$0**. No paid service is introduced. This report documents every service's free quota, restrictions, and exceedance behavior (verified Dec 2026 against official docs).

## Service inventory

### 1. Vercel (frontend) — Hobby plan, $0
- **Quota:** 100 GB Fast Data Transfer/mo; function invocations/duration counted if API routes run there (we rewrite `/api/*` to the API host instead).
- **Restrictions:** Hobby max function duration 300s — chat never runs on Vercel (see architecture-v2.md). Bandwidth is the binding limit.
- **Sleep:** none (CDN/static always on).
- **Exceedance:** overage blocked/billed per plan terms; monitor dashboard. At 500-user scale static assets ≈ few GB/mo.
- **Commercial use:** Hobby prohibits commercial use — **validate before public launch**; Pro is $20/mo/seat if commercial stricto sensu is required. (Engineering note, not legal advice.)

### 2. Cloudflare Workers Free + Durable Objects — $0
- **Quota:** 100k DO requests/day; 13,000 GB-s duration/day; 5M SQLite row-reads/day; 100k writes/day; 5 GB storage.
- **Message billing:** incoming WS messages at 20:1 (100 msgs = 5 requests). Outgoing free. Hibernation ⇒ idle sockets free.
- **Exceedance:** requests **error** (no charges) until next UTC midnight reset. Set Durable Objects spend limit + billing alerts.
- **Sleep:** hibernation is the norm; wake is instant on message.
- **Commercial use:** permitted.

### 3. Supabase Free — $0
- **Quota:** 500 MB DB, 1 GB storage, 5 GB egress, 50k MAU, 2 active projects.
- **Restrictions:** **pauses after 7 days idle** (chat unaffected; session/report calls fail until wake — acceptable for moderation tier, never on message path). Shared CPU.
- **Exceedance:** writes fail at quota; enable autoscaling alerts. Our metadata volume is tiny (reports/blocks only).
- **Commercial use:** permitted.

### 4. Not used (deliberately)
- **Redis:** unnecessary with single-writer DO matchmaking. Saves $0 → complexity. Optional legacy cache in self-hosted mode only.
- **Supabase Realtime:** forbidden as chat transport; adds DB hop per message.
- **Paid WS hosts (Ably/Pusher/etc.):** unnecessary at this scale.

## Worked usage at measured scale (500 VU local run)

- Connections/day (est.): ~10–30k/day → 10–30k DO requests.
- Messages/day/user (est. 20): 500 users → 10k msgs → 500 billed requests (20:1).
- **Total ≪ 100k/day free budget.** Headroom ≈ 3–10× before Workers Paid.

At 20,000 concurrent users (architectural objective, unmeasured on free tier): requests/day ≈ 20k connections + (20k×20 msgs)/20 ≈ 40k — still inside 100k/day for requests, but **duration** (13k GB-s/day) and connection churn become binding; hibernation mitigates duration only for idle sockets. Honest statement: **20k on free tier is unproven**; measure on staging-equivalent DO deployment before claiming it.

## When paid infrastructure becomes necessary

| Trigger | Upgrade | Est. cost |
|---------|---------|-----------|
| DO requests > 100k/day sustained | Workers Paid | $5/mo + $0.15/M requests |
| Supabase egress > 5 GB/mo or DB > 500 MB | Supabase Pro | $25/project/mo |
| Vercel bandwidth > 100 GB/mo or commercial requirement | Vercel Pro | $20/seat/mo |
| Need multi-region hubs / >20k | Workers Paid + DO scale-out, possibly dedicated WS tier | $25–150/mo |

No silent upgrades occur: free tiers error/block rather than charge (Cloudflare DO free; Supabase caps writes; Vercel alerts). A spend limit is configured in `wrangler.toml` guidance + dashboard checklist (`docs/deployment-v2.md`).

## Cost estimate (launch)

- **Beta (free): $0/mo** — Vercel Hobby + Cloudflare Free + Supabase Free.
- **First paid step (when traffic demands): ~$5/mo** (Workers Paid) — likely the only change needed for a long time.
