import type Redis from "ioredis";
import type { PrismaClient } from "@prisma/client";
import type { Server, Socket } from "socket.io";
import { RedisMatchmaking, newId } from "../lib/redis-matchmaking";

interface AckMatch {
  ok: boolean;
  status?: "matched" | "queued";
  conversationId?: string;
  partnerId?: string;
  position?: number;
  error?: string;
}

type AnySocket = Socket & { data: Record<string, any> };

/**
 * Distributed matchmaking service.
 *
 * Truth lives in Redis (atomic Lua). PostgreSQL stores the durable
 * conversation + participants AFTER a Redis match is reserved, so a race
 * loser never creates phantom DB rows. Partner notification goes through
 * the Socket.IO Redis adapter room `user:<userId>` — works across instances.
 */
export class MatchmakingService {
  private mm: RedisMatchmaking;

  constructor(
    private prisma: PrismaClient,
    private redis: Redis,
    private io: Server
  ) {
    this.mm = new RedisMatchmaking(redis);
  }

  private userRoom(userId: string) {
    return `user:${userId}`;
  }

  async handleFindMatch(socket: AnySocket): Promise<AckMatch> {
    const userId = socket.data.userId as string;
    const gender = socket.data.gender as "MALE" | "FEMALE";
    if (!userId || !gender) return { ok: false, error: "Invalid session" };

    // Record socket location for cross-instance delivery
    await this.mm.setSocketId(userId, socket.id);

    const conversationId = newId("conv"); // only used if a match is reserved in Lua
    const result = await this.mm.findMatch(userId, gender, conversationId);

    if (result.status === "error") {
      return { ok: false, error: result.message ?? "Matchmaking unavailable" };
    }

    if (result.status === "already_matched") {
      return {
        ok: true,
        status: "matched",
        conversationId: result.conversationId,
        partnerId: undefined,
      };
    }

    if (result.status === "queued") {
      socket.emit("queued", { position: result.queuePosition ?? 0 });
      return { ok: true, status: "queued", position: result.queuePosition ?? 0 };
    }

    // matched — persist conversation, then notify BOTH users (cross-instance safe)
    const partnerId = result.partnerId!;
    const convId = await this.persistConversation(result.conversationId!, userId, partnerId);

    this.io.to(this.userRoom(userId)).emit("match_found", { conversationId: convId, partnerId });
    this.io.to(this.userRoom(partnerId)).emit("match_found", { conversationId: convId, partnerId: userId });

    // Join both to the conversation room if their sockets are on this instance;
    // cross-instance sockets join when they emit join_conversation (see index.ts).
    socket.join(convId);
    socket.data.conversationId = convId;
    socket.data.partnerId = partnerId;

    return { ok: true, status: "matched", conversationId: convId, partnerId };
  }

  private async persistConversation(redisConversationId: string, a: string, b: string): Promise<string> {
    // NOTE: the Redis Lua script generated `redisConversationId` (prefixed string).
    // Notifications already emitted used that id. To keep ONE identifier everywhere,
    // we persist a DB row with a fresh UUID and re-key Redis to the DB id, then the
    // caller re-emits with the DB id. Simpler and race-free: create the row with an
    // explicit id equal to a UUID; Lua ids are only placeholders.
    // Strategy: create conversation with generated uuid, move Redis conv hash to it,
    // and return the DB id. handleFindMatch emits with the returned id.
    const conv = await this.prisma.conversation.create({
      data: {
        status: "ACTIVE",
        participants: { create: [{ userId: a }, { userId: b }] },
      },
    });
    const pipe = this.redis.pipeline();
    pipe.hset(`twosides:{match}:user:${a}`, "conversationId", conv.id);
    pipe.hset(`twosides:{match}:user:${b}`, "conversationId", conv.id);
    await pipe.exec().catch(() => undefined);
    // Copy conv hash to DB id (members a/b) so join/message verification works with DB id.
    await this.redis
      .hset(`twosides:{match}:conv:${conv.id}`, "a", a, "b", b, "createdAt", String(Date.now()))
      .catch(() => undefined);
    await this.redis.expire(`twosides:{match}:conv:${conv.id}`, 86400).catch(() => undefined);
    return conv.id;
  }

  async handleNextPartner(socket: AnySocket): Promise<AckMatch> {
    const userId = socket.data.userId as string;
    const partnerId = socket.data.partnerId as string | undefined;
    const conversationId = socket.data.conversationId as string | undefined;
    if (!userId) return { ok: false, error: "Invalid session" };

    if (conversationId && partnerId) {
      await this.endConversation(userId, partnerId, conversationId, "next");
    }

    // socket.data cleared by endConversation; re-enter queue
    const ack = await this.handleFindMatch(socket);
    return ack;
  }

  async endConversation(
    userId: string,
    partnerId: string,
    conversationId: string,
    reason: "next" | "disconnect" | "blocked" | "ended"
  ): Promise<void> {
    // Exclusions first (so instant requeue doesn't rematch the same pair)
    await this.mm.addExclusion(userId, partnerId);
    await this.mm.clearConversation(userId, partnerId, conversationId);

    // DB: mark ended (best effort)
    await this.prisma.conversation
      .update({ where: { id: conversationId }, data: { status: "ENDED", endedAt: new Date() } })
      .catch(() => undefined);

    // Notify partner on whichever instance hosts their socket
    this.io.to(this.userRoom(partnerId)).emit("conversation_ended", { reason });
    this.io.to(conversationId).emit("partner_disconnected", { reason, userId } as any);
  }

  async handleJoinConversation(socket: AnySocket, conversationId: string): Promise<{ ok: boolean; error?: string }> {
    const userId = socket.data.userId as string;
    // Verify membership via Redis conv hash OR DB participant row
    const members = await this.redis.hgetall(`twosides:{match}:conv:${conversationId}`);
    let isMember = members && (members.a === userId || members.b === userId);
    if (!isMember) {
      const row = await this.prisma.conversationParticipant.findFirst({
        where: { conversationId, userId },
      });
      isMember = !!row;
    }
    if (!isMember) return { ok: false, error: "Not a participant in this conversation" };

    socket.join(conversationId);
    socket.data.conversationId = conversationId;
    const partnerId = members?.a === userId ? members.b : members?.b;
    if (partnerId) socket.data.partnerId = partnerId;
    socket.to(conversationId).emit("partner_connected" as any);
    return { ok: true };
  }

  async handleDisconnect(socket: AnySocket): Promise<void> {
    const userId = socket.data.userId as string | undefined;
    const gender = socket.data.gender as "MALE" | "FEMALE" | undefined;
    if (!userId) return;

    const partnerId = socket.data.partnerId as string | undefined;
    const conversationId = socket.data.conversationId as string | undefined;

    if (gender) {
      await this.mm.removeFromQueue(userId, gender).catch(() => undefined);
    }
    if (conversationId && partnerId) {
      await this.endConversation(userId, partnerId, conversationId, "disconnect").catch(() => undefined);
    }
  }

  async getQueueLengths() {
    return this.mm.queueLengths();
  }

  async pruneStale() {
    return this.mm.pruneStale();
  }
}
