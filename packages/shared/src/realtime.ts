/**
 * Zero-persistence realtime protocol (v2).
 *
 * Design invariants:
 * - Message bodies exist only in server RAM in transit. Nothing here touches
 *   a database, Redis, disk, or logs on the delivery path.
 * - Every message carries: server messageId, conversationId, senderSessionId,
 *   client idempotencyId (clientMsgId), timestamp, content.
 * - Statuses are distinct: SENT (server accepted) -> DELIVERED (recipient
 *   device ack) -> SEEN (recipient viewed ack). Never conflate.
 * - No replay, no offline queueing: undeliverable messages fail fast.
 */
export type MessageStatus = "SENT" | "DELIVERED" | "SEEN" | "FAILED";

export interface ChatMessageV2 {
  /** Server-assigned unique id (uuid). Dedupes display after retries. */
  id: string;
  /** Conversation scope; messages never cross conversations. */
  conversationId: string;
  /** Sender's anonymous session id. */
  senderSessionId: string;
  /** Client-generated idempotency key (uuid per composed message). */
  clientMsgId: string;
  /** ISO timestamp assigned by the sender client (server echoes its own too). */
  clientTs: number;
  /** Server acceptance timestamp (ms epoch). */
  serverTs: number;
  content: string;
}

export type ClientFrame =
  | { t: "find_match" }
  | { t: "cancel_match" }
  | { t: "join", conversationId: string }
  | { t: "msg", conversationId: string, clientMsgId: string, content: string, clientTs?: number }
  | { t: "ack_delivered", conversationId: string, messageId: string }
  | { t: "ack_seen", conversationId: string, messageId: string }
  | { t: "typing", conversationId: string, state: boolean }
  | { t: "next" }
  | { t: "end" }
  | { t: "report", targetSessionId: string, category: string, description?: string, conversationId?: string }
  | { t: "block", targetSessionId: string }
  | { t: "ping" };

export type ServerFrame =
  | { t: "queued", position: number }
  | { t: "match_found", conversationId: string, partnerSessionId: string, matchedAt: number }
  | { t: "msg", message: ChatMessageV2 }
  | { t: "sent", clientMsgId: string, messageId: string, conversationId: string }
  | { t: "delivered", messageId: string, conversationId: string }
  | { t: "seen", messageId: string, conversationId: string }
  | { t: "failed", clientMsgId: string, conversationId: string, reason: string }
  | { t: "typing", state: boolean }
  | { t: "partner_connected" }
  | { t: "partner_disconnected", reason: "next" | "ended" | "blocked" | "disconnected" }
  | { t: "conversation_ended", reason: string }
  | { t: "error", code: string, message: string }
  | { t: "pong" };
