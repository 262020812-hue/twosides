# TwoSides — Scaling & Operations

Designed for 20,000 concurrent connected users (10,000 conversations). **Not yet benchmarked** — see `docs/load-testing.md`. Do not claim 20K readiness until k6 results under a documented deployment prove it.

## Topology

- N stateless `server` replicas (Fastify + Socket.IO) behind a load balancer (nginx locally; ALB/Cloudflare in production).
- Socket.IO Redis adapter (`@socket.io/redis-adapter`) broadcasts across instances; pub/sub clients are dedicated connections.
- WebSocket transport preferred; sticky sessions only needed for polling fallback.
- PostgreSQL with PgBouncer pooling; Redis Cluster / managed Redis at scale.

## Per-Instance Capacity Notes

Node.js is single-threaded per process: one replica realistically sustains a few thousand idle WebSocket connections and far fewer high-throughput chats. Scale by adding replicas, not by enlarging one process. Monitor event-loop lag, heap, and GC pauses.

## Failure Behavior

| Failure | Effect | Recovery |
|---------|--------|----------|
| Server instance crashes | Its connections drop; clients auto-reconnect (jittered backoff) to healthy replicas; in-flight conversations on that instance end | LB health checks remove instance; clients requeue |
| Redis unavailable | Matchmaking pauses; existing conversations continue (messages still flow DB-backed) | Redis failover / restart; queues rebuild as clients requeue |
| PostgreSQL unavailable | New sessions/messages fail fast; socket auth fails closed | DB failover; clients retry with backoff |
| Client loses internet | Server detects disconnect (ping timeout), ends conversation, notifies partner | Client reconnects and requeues |
| LB removes instance | Graceful drain (SIGTERM handler closes HTTP; Socket.IO clients reconnect) | Deploy proceeds replica-by-replica |
| Simultaneous match requests | Redis Lua atomic reservation ensures exactly one winner | Loser remains queued |
| Mass reconnect after outage | Risk of thundering herd | Client reconnection jitter + server-side connection rate limiting |

No zero-downtime guarantee.

## Scaling Levers (in order)

1. More server replicas (stateless) + LB capacity.
2. Redis Cluster with hash-tagged keys (Lua scripts must be single-slot — use `{userId}` tags).
3. PgBouncer + read replicas for admin/reporting queries.
4. Edge: Cloudflare for TLS, DDoS, and WebSocket-friendly routing.
5. Split HTTP API and Socket.IO tiers if HTTP load dominates.

## Monitoring

- `/health` — liveness; `/ready` — readiness (DB/Redis checks to be added in hardening).
- Track: concurrent connections, queue sizes by gender, match latency, message throughput, Redis memory/latency, PG pool saturation, event-loop lag.
- Alert on: error-rate spike, queue growth without matches (gender imbalance), Redis memory > 80%, pool exhaustion.
