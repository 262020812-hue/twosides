import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";

/**
 * Security/moderation primitives.
 * PostgreSQL is authoritative. Redis (when configured) is ONLY a ban cache;
 * with no Redis every check falls through to the DB. Rate limiting on the
 * hot path lives in the realtime engine (in-RAM); the DB-backed counters
 * here are for HTTP endpoints (login/report abuse).
 */
export class SecurityService {
  constructor(
    private prisma: PrismaClient,
    private redis: Redis | null
  ) {}

  async checkRateLimit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
    if (!this.redis) return true; // rely on engine-level limits; DB is not hit per-request
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, windowSeconds);
    return count <= limit;
  }

  /** True if banned (expired temp bans cleared). Redis cache is best-effort. */
  async checkBan(userId: string): Promise<boolean> {
    if (this.redis) {
      const cached = await this.redis.get(`twosides:{sec}:ban:${userId}`).catch(() => null);
      if (cached === "1") return true;
      if (cached === "0") return false;
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isBanned: true, banExpiresAt: true, banType: true },
    });
    if (!user || !user.isBanned) {
      await this.redis?.set(`twosides:{sec}:ban:${userId}`, "0", "EX", 30).catch(() => undefined);
      return false;
    }
    if (user.banType === "TEMPORARY" && user.banExpiresAt && user.banExpiresAt < new Date()) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { isBanned: false, banExpiresAt: null, banType: null, bannedAt: null, bannedReason: null },
      });
      await this.setBanCache(userId, false);
      return false;
    }
    const ttl = user.banExpiresAt
      ? Math.max(1, Math.floor((new Date(user.banExpiresAt).getTime() - Date.now()) / 1000))
      : 86400;
    await this.setBanCache(userId, true, ttl);
    return true;
  }

  async setBanCache(userId: string, banned: boolean, ttlSec = 86400): Promise<void> {
    if (!this.redis) return;
    await this.redis.set(`twosides:{sec}:ban:${userId}`, banned ? "1" : "0", "EX", banned ? ttlSec : 30).catch(() => undefined);
  }

  async isBlocked(userId: string, targetUserId: string): Promise<boolean> {
    if (this.redis) {
      const inRedis = await this.redis.sismember(`twosides:{match}:block:${userId}`, targetUserId).catch(() => 0);
      if (inRedis === 1) return true;
    }
    const block = await this.prisma.block.findUnique({
      where: { userId_blockedUserId: { userId, blockedUserId: targetUserId } },
    });
    if (block) {
      await this.redis?.sadd(`twosides:{match}:block:${userId}`, targetUserId).catch(() => undefined);
      return true;
    }
    return false;
  }

  async isRecentlyMatched(_userId: string, _partnerId: string): Promise<boolean> {
    // Recent-match exclusions live in the realtime engine (RAM). DB has no role.
    return false;
  }

  async logSecurityEvent(
    type: string,
    userId?: string,
    ipAddress?: string,
    details?: Record<string, unknown>
  ): Promise<void> {
    try {
      await this.prisma.securityEvent.create({
        data: { type, userId: userId ?? null, ipAddress: ipAddress ?? null, details: (details ?? {}) as any },
      });
    } catch {
      // Audit logging must never break the request path; DB outage ≠ open gate.
    }
  }

  async countReportsLastHour(userId: string): Promise<number> {
    const since = new Date(Date.now() - 60 * 60 * 1000);
    return this.prisma.report.count({ where: { reporterId: userId, createdAt: { gte: since } } });
  }
}
