import type { Socket } from "socket.io";
import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { hashToken } from "../lib/tokens";
import { SecurityService } from "../services/security";

/**
 * Socket authentication.
 * Accepts either:
 *  - auth.token (opaque session token returned by POST /api/auth/session), preferred
 *  - auth.userId + auth.gender (legacy clients) — still verified against the DB
 *    (user must exist, match gender, be country-eligible, not banned).
 * The session token path additionally requires an ACTIVE session row.
 */
export function socketAuth(prisma: PrismaClient, redis?: Redis) {
  const security = redis ? new SecurityService(prisma, redis) : null;
  return async (socket: Socket, next: (err?: any) => void) => {
    try {
      const auth = (socket.handshake.auth ?? {}) as { token?: string; userId?: string; gender?: string };

      let userId: string | undefined;
      if (auth.token) {
        const session = await prisma.session.findFirst({
          where: { tokenHash: hashToken(auth.token), status: "ACTIVE" },
          select: { userId: true },
        });
        if (!session) return next(new Error("Invalid session token"));
        userId = session.userId;
      } else if (auth.userId) {
        userId = auth.userId;
      } else {
        return next(new Error("Authentication required"));
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, gender: true, countryEligible: true, isBanned: true, banExpiresAt: true, banType: true },
      });
      if (!user) return next(new Error("User not found"));
      if (auth.gender && auth.gender !== user.gender) return next(new Error("Gender mismatch"));

      if (user.isBanned) {
        if (user.banType === "TEMPORARY" && user.banExpiresAt && user.banExpiresAt < new Date()) {
          await prisma.user.update({
            where: { id: user.id },
            data: { isBanned: false, banExpiresAt: null, banType: null, bannedAt: null, bannedReason: null },
          });
          await security?.setBanCache(user.id, false).catch(() => undefined);
        } else {
          return next(new Error("User is banned"));
        }
      } else if (security && (await security.checkBan(user.id))) {
        return next(new Error("User is banned"));
      }

      if (!user.countryEligible) return next(new Error("Country not eligible"));

      socket.data.userId = user.id;
      socket.data.gender = user.gender;
      socket.data.countryEligible = user.countryEligible;
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error("Authentication failed"));
    }
  };
}

export function socketGender(socket: Socket) {
  return { gender: socket.data.gender as any };
}

export function socketJoinRoom(socket: Socket, room: string) {
  socket.join(room);
}
