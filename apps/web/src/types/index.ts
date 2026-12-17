import {
  ClientToServerEvents,
  Gender,
  ReportCategory,
  ServerToClientEvents,
  SocketData,
  InterServerEvents,
  ChatMessage,
} from "@twosides/shared";

export interface SocketEvents {
  serverToClient: ServerToClientEvents;
  clientToServer: ClientToServerEvents;
  interServer: InterServerEvents;
  socketData: SocketData;
}

export type Socket = import("socket.io-client").Socket<ServerToClientEvents, ClientToServerEvents>;

export type MessageType = ChatMessage;

export type { Gender, ReportCategory };

export { OPPOSITE_GENDER } from "@twosides/shared";

export interface ChatState {
  step: "gender" | "terms" | "matching" | "chat";
  gender: Gender | null;
  socket: Socket | null;
  conversationId: string | null;
  partnerId: string | null;
  partnerName: string | null;
  messages: ChatMessage[];
  typing: boolean;
  error: string | null;
  partnerDisconnected: boolean;
  reportModalOpen: boolean;
  blockModalOpen: boolean;
}
