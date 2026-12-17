import type { PrismaClient } from "@prisma/client";
import type { RealtimeConnection } from "../realtime/engine";
import type { ChatMessageV2 } from "@twosides/shared";

/**
 * Backward-compat shim for the legacy Socket.IO chat service.
 *
 * The zero-persistence realtime engine (engine.ts) is the ONLY message path.
 * This file intentionally contains NO database writes and NO retention:
 * handleSendMessage forwards via the in-RAM engine and returns the ack.
 * Kept so any stale importers keep compiling during migration.
 */
export interface SendAck {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export class ChatService {
  constructor(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _prisma?: PrismaClient
  ) {}

  /** Legacy signature retained; real delivery happens in RealtimeEngine. */
  async handleSendMessage(
    conn: RealtimeConnection,
    data: { conversationId: string; content: string; clientMsgId?: string }
  ): Promise<SendAck> {
    // No persistence. No DB query. Delivery is engine.handleFrame({t:"msg"}).
    void conn;
    void data;
    return { ok: false, error: "Use RealtimeEngine (zero-persistence path)" };
  }
}

export type { ChatMessageV2 };
