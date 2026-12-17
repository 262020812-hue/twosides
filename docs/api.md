# TwoSides — API Reference

Base URL (dev): `http://localhost:4000`

## HTTP

| Method & Path | Auth | Description |
|---------------|------|-------------|
| `GET /health` | — | Liveness probe |
| `GET /ready` | — | Readiness probe |
| `POST /api/auth/session` | — | Create guest session (validates 18+, terms, country eligibility) |
| `GET /api/auth/session/:id` | Cookie | Fetch session + user |
| `DELETE /api/auth/session/:id` | Cookie | Invalidate session |
| `POST /api/reports` | — | Submit moderation report |
| `GET /api/admin/reports?status=PENDING` | Admin* | List reports (newest first) |
| `POST /api/bans` | Admin* | Create temporary/permanent ban |
| `GET /api/admin/stats` | Admin* | Active users + pending reports |

\* Production hardening must enforce admin role + MFA on `/api/admin/*` and `/api/bans`.

### Create session

```http
POST /api/auth/session
Content-Type: application/json

{
  "gender": "MALE",
  "is18Plus": true,
  "termsAccepted": true,
  "countryEligible": true,
  "ipAddress": "203.0.113.10",
  "userAgent": "Mozilla/5.0 ..."
}

→ 201 { "success": true, "data": { "userId": "...", "sessionId": "...", "gender": "MALE", "countryEligible": true } }
→ Cookie: twosides_session (httpOnly)
```

## Socket.IO

Connect with auth `{ userId, gender }`. All events use typed payloads from `@twosides/shared`.

### Client → Server

| Event | Payload | Ack |
|-------|---------|-----|
| `find_match` | — | `{ ok }` |
| `join_conversation` | `{ conversationId }` | `{ ok }` |
| `send_message` | `{ conversationId, content }` (≤1000 chars, rate-limited) | `{ ok, messageId }` |
| `typing_start` | `{ conversationId }` | — |
| `typing_stop` | `{ conversationId }` | — |
| `next_partner` | — | `{ ok }` |
| `report_user` | `{ targetUserId, category, description? }` | `{ ok, reportId }` |
| `block_user` | `{ targetUserId }` | `{ ok }` |

### Server → Client

| Event | Payload |
|-------|---------|
| `match_found` | `{ conversationId, partnerId }` |
| `queued` | `{ position }` |
| `new_message` | `ChatMessage` |
| `partner_typing` / `partner_stopped_typing` | — |
| `partner_disconnected` | `{ reason, userId }` |
| `conversation_ended` | `{ reason }` |
| `error` | `{ code, message }` |
| `connection_state` | `{ state }` |

Report categories: `HARASSMENT`, `SEXUAL_HARASSMENT`, `THREATS`, `SCAMS`, `SPAM`, `IMPERSONATION`, `SUSPECTED_UNDERAGE`, `OTHER`.
