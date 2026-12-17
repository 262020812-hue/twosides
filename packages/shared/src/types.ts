/**
 * Shared types for TwoSides platform.
 * All Socket.IO event types, domain models, and API contracts.
 */

export type Gender = "MALE" | "FEMALE";

export type UserRole = "GUEST" | "ADMIN" | "SUPER_ADMIN";

export type SessionStatus = "ACTIVE" | "INACTIVE" | "BANNED" | "RESTRICTED";

export type ConversationStatus = "ACTIVE" | "ENDED" | "REPORTED";

export type ReportStatus = "PENDING" | "REVIEWED" | "RESOLVED" | "DISMISSED";

export type BanStatus = "ACTIVE" | "EXPIRED";

export type BanType = "TEMPORARY" | "PERMANENT";

export type ReportCategory =
  | "HARASSMENT"
  | "SEXUAL_HARASSMENT"
  | "THREATS"
  | "SCAMS"
  | "SPAM"
  | "IMPERSONATION"
  | "SUSPECTED_UNDERAGE"
  | "OTHER";

export interface SessionUser {
  id: string;
  gender: Gender;
  is18Plus: boolean;
  countryEligible: boolean;
  createdAt: Date;
  role?: UserRole;
}

export interface MatchRequest {
  userId: string;
  gender: Gender;
  socketId: string;
  countryEligible: boolean;
}

export interface ConversationParticipant {
  userId: string;
  conversationId: string;
  socketId?: string | null;
  joinedAt: Date;
  leftAt?: Date | null;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  createdAt: Date;
}

export interface ServerToClientEvents {
  match_found: (data: { conversationId: string; partnerId: string }) => void;
  partner_connected: () => void;
  partner_disconnected: (data: { reason: string; userId?: string }) => void;
  new_message: (message: ChatMessage) => void;
  partner_typing: () => void;
  partner_stopped_typing: () => void;
  conversation_ended: (data: { reason: string }) => void;
  error: (data: { code: string; message: string }) => void;
  connection_state: (data: { state: "connecting" | "connected" | "disconnected" }) => void;
  queued: (data: { position: number }) => void;
}

export interface ClientToServerEvents {
  join_conversation: (
    data: { conversationId: string },
    callback?: (ack: { ok: boolean }) => void
  ) => void;
  send_message: (
    data: { conversationId: string; content: string },
    callback?: (ack: { ok: boolean; messageId?: string; error?: string }) => void
  ) => void;
  typing_start: (data: { conversationId: string }) => void;
  typing_stop: (data: { conversationId: string }) => void;
  next_partner: (callback?: (ack: { ok: boolean }) => void) => void;
  end_conversation: (callback?: (ack: { ok: boolean }) => void) => void;
  report_user: (
    data: { targetUserId: string; category: ReportCategory; description?: string },
    callback?: (ack: { ok: boolean; error?: string }) => void
  ) => void;
  block_user: (
    data: { targetUserId: string },
    callback?: (ack: { ok: boolean; error?: string }) => void
  ) => void;
  find_match: (callback?: (ack: { ok: boolean; status?: string; conversationId?: string; partnerId?: string; position?: number; error?: string }) => void) => void;
}

export interface InterServerEvents {
  match_notify: (data: { conversationId: string; userIdA: string; userIdB: string }) => void;
  conversation_end: (data: { conversationId: string; userId: string }) => void;
}

export interface SocketData {
  userId: string;
  gender: Gender;
}

export interface GeoLookupResult {
  countryCode: string;
  isEligible: boolean;
  provider: string;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
}

export interface QueueStats {
  maleQueueSize: number;
  femaleQueueSize: number;
  activeConversations: number;
  totalServers: number;
}

export interface AdminStats {
  activeUsers: number;
  maleQueue: number;
  femaleQueue: number;
  activeConversations: number;
  pendingReports: number;
  systemHealth: Record<string, unknown>;
}
