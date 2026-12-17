# TwoSides — Database

PostgreSQL via Prisma. Schema: `packages/database/prisma/schema.prisma`.

## Entities

| Model | Purpose |
|-------|---------|
| `User` | Anonymous account: gender, 18+ flag, country eligibility, ban state |
| `Session` | Guest session per user (status, IP, user-agent) |
| `Conversation` | One-to-one chat room |
| `ConversationParticipant` | Membership (unique per user per conversation) |
| `ChatMessage` | Text messages (retained for moderation only) |
| `Report` | User reports with category + status workflow |
| `Block` | User blocks (unique pair) |
| `Ban` | Temporary/permanent bans |
| `ModAction` | Audit log of moderation decisions |
| `SecurityEvent` | Auth/rate-limit/security signals |

## Indexes

- `User(gender, isBanned)`, `User(createdAt)` — queue/admin queries
- `Session(userId, status)`, `Session(lastSeenAt)` — active session lookups
- `ConversationParticipant(userId)`, `(conversationId)`, unique `(conversationId, userId)`
- `ChatMessage(conversationId, createdAt)` — history ordering
- `Report(status, createdAt)`, `(targetUserId)` — moderation queue
- `Block(userId)`, unique `(userId, blockedUserId)`

## Retention

- Chat messages: retained only as long as needed for safety/moderation; purge policy TBD per legal review.
- Reports/evidence: restricted admin access, audit-logged, documented retention.
- No unnecessary personal data: no names, phone numbers, or precise location.

## Commands

```bash
npx prisma generate --schema packages/database/prisma/schema.prisma
npx prisma migrate dev --schema packages/database/prisma/schema.prisma
npx prisma migrate deploy --schema packages/database/prisma/schema.prisma  # production
npx prisma studio --schema packages/database/prisma/schema.prisma
```

## Connection Pooling

Prisma pools per instance. For multiple server replicas, place PgBouncer in front of PostgreSQL and size pools so total connections stay within DB limits (see `docs/scaling.md`).
