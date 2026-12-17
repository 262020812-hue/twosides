import type { Gender, ReportCategory } from "@twosides/shared";

export type { Gender, ReportCategory };

/** Raw WebSocket handle (no Socket.IO). Stored as unknown-ish for flexibility. */
export type Socket = WebSocket;

export type Step = "gender" | "terms" | "matching" | "chat";

export type UiMessageStatus = "PENDING" | "SENT" | "DELIVERED" | "SEEN" | "FAILED";

/**
 * Volatile UI message. Lives ONLY in React state (RAM).
 * Never persisted to localStorage/IndexedDB/caches/logs.
 */
export interface UiMessage {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  createdAt: string;
  clientMsgId?: string;
  status: UiMessageStatus;
}

export interface ChatStore {
  step: Step;
  gender: Gender | null;
  socket: Socket | null;
  userId: string | null;
  conversationId: string | null;
  partnerId: string | null;
  messages: UiMessage[];
  typing: boolean;
  queuedPosition: number | null;
  error: string | null;
  partnerDisconnected: boolean;
  reportModalOpen: boolean;
  blockModalOpen: boolean;
  reportCategory: ReportCategory | null;
  reportDescription: string;

  setStep: (step: Step) => void;
  setGender: (gender: Gender | null) => void;
  setSocket: (socket: Socket | null) => void;
  setUserId: (id: string | null) => void;
  setConversationId: (id: string | null) => void;
  setPartnerId: (id: string | null) => void;
  setMessages: (messages: UiMessage[]) => void;
  addMessage: (message: UiMessage) => void;
  setTyping: (typing: boolean) => void;
  setQueuedPosition: (position: number | null) => void;
  setError: (error: string | null) => void;
  setPartnerDisconnected: (value: boolean) => void;
  setReportModalOpen: (value: boolean) => void;
  setBlockModalOpen: (value: boolean) => void;
  setReportCategory: (value: ReportCategory | null) => void;
  setReportDescription: (value: string) => void;
  resetChat: () => void;
}
