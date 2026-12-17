# TwoSides — Architecture

## Overview

TwoSides is a Bangladesh-focused anonymous random stranger chat platform designed for up to 20,000 concurrent connected users (10,000 simultaneous one-to-one conversations).

## System Design

### High-Level Architecture

```
┌─────────────┐     ┌─────────────┐     ┌──────────────┐
│   Clients   │     │Load Balancer│     │ Web Servers  │
│  (Browser)  │────▶│  (nginx/ALB)│────▶│ (Next.js)    │
└─────────────┘     └─────────────┘     └──────────────┘
                              │
                    ┌─────────┴─────────┐
                    │                   │
            ┌───────▼───────┐   ┌──────▼────────┐
            │  Socket.IO    │   │  Fastify API  │
            │   Servers     │   │   Servers     │
            │ (horizontal)  │   │ (horizontal)  │
            └───────┬───────┘   └───────┬───────┘
                    │                   │
            ┌───────┴───────────────────┴───────┐
            │                                   │
        ┌───▼────┐                        ┌────▼─────┐
        │ Redis  │◀──────────────────────▶│PostgreSQL│
        │Cluster │    (coordination)      │  (pool)  │
        └────────┘                        └──────────┘
```

### Key Components

**Frontend (apps/web)**
- Next.js 14 with React + TypeScript
- Tailwind CSS for styling
- Framer Motion for animations
- Socket.IO client for real-time communication

**Backend (apps/server)**
- Fastify for HTTP API (health, auth, admin)
- Socket.IO for WebSocket connections
- Redis adapter for cross-instance communication
- Prisma ORM for database access

**Data Layer**
- PostgreSQL: Users, sessions, conversations, messages, reports, blocks, bans
- Redis: Matchmaking queues, session state, rate limiting, coordination

## Matchmaking Engine

Distributed matchmaking uses Redis for atomic coordination:

1. **Queue**: Users join gender-specific queues (MALE/FEMALE) ordered by join time
2. **Atomic Lua script**: Prevents race conditions when multiple servers try to match the same user
3. **Exclusions**: Blocked users and recent matches (60s) are avoided
4. **Heartbeat**: Queue entries expire after 300s if not refreshed
5. **Cleanup**: Abandoned entries removed on disconnect or expiry

### Redis Keys

| Key Pattern | Type | Purpose |
|-------------|------|---------|
| `twosides:queue:{MALE\|FEMALE}` | List | Waiting users |
| `twosides:user:{id}:queueEntry` | String (JSON) | Queue state with TTL |
| `twosides:user:{id}:conversation` | String | Active conversation ID |
| `twosides:conversation:{id}:participants` | Set | Conversation members |
| `twosides:exclusion:{userId}` | String | Recent partner (60s TTL) |
| `twosides:block:{userId}` | Set | Blocked users |
| `twosides:ratelimit:msg:{userId}` | Counter | Message rate limit |
| `twosides:ban:{userId}` | String | Ban cache |

## Horizontal Scaling

### Socket.IO Scaling
- Multiple server instances behind load balancer
- Redis adapter broadcasts events across instances
- Sticky sessions required for HTTP fallback; WebSocket preferred
- Graceful shutdown drains connections

### Database Scaling
- Connection pooling via Prisma (configurable pool size per instance)
- Read replicas for admin queries (future)
- Indexes on hot paths: conversation participants, reports, blocks

### Redis Scaling
- Redis Cluster for production (>5k concurrent)
- Managed Redis (ElastiCache, Upstash) recommended
- Pub/Sub for coordination; not relied upon for durability

## Failure Modes

| Scenario | Behavior |
|----------|----------|
| Server crash | Clients reconnect to another instance; conversation may be lost |
| Redis unavailable | Matchmaking pauses; existing conversations continue |
| PostgreSQL unavailable | New sessions fail; active chats degraded |
| Client disconnect | Conversation ends; partner notified; queue cleaned |
| Load balancer removes instance | Graceful drain; clients reconnect |

## Security

- Server-side country check (BD only) via GeoIP provider
- Session validation on every Socket.IO connection
- Conversation membership verified per message
- Rate limiting on messages and API endpoints
- Input validation (Zod) on all boundaries
- Secure cookies, CORS restrictions, origin validation

## Performance Targets

Designed for 20,000 concurrent users but **not yet benchmarked**. See `docs/load-testing.md` for the k6 plan and acceptance criteria. Do not claim 20K readiness until load tests demonstrate it under a documented deployment configuration.
