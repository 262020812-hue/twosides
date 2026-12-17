import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { z } from "zod";
import { hashPassword, verifyPassword, DUMMY_PASSWORD_HASH } from "../lib/passwords";
import { signToken, verifyToken } from "../lib/signing";
import { hashToken } from "../lib/tokens";
import type { SecurityService } from "../services/security";

const ReportCreateSchema = z.object({
  targetUserId: z.string().uuid(),
  category: z.enum([
    "HARASSMENT", "SEXUAL_HARASSMENT", "THREATS", "SCAMS",
    "SPAM", "IMPERSONATION", "SUSPECTED_UNDERAGE", "OTHER",
  ]),
  description: z.string().max(1000).optional(),
  conversationId: z.string().uuid().optional(),
});

const BanCreateSchema = z.object({
  userId: z.string().uuid(),
  type: z.enum(["TEMPORARY", "PERMANENT"]),
  durationHours: z.number().int().min(1).max(8760).optional(),
  reason: z.string().max(500).optional(),
});

const AdminLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

export interface ModerationDeps {
  prisma: PrismaClient;
  redis: Redis;
  security: SecurityService;
  adminSecret: string;
  cookieSecure: boolean;
  /** queue lengths provider (optional) */
  queueLengths?: () => Promise<{ male: number; female: number }>;
}

const SESSION_COOKIE = "twosides_session";
const ADMIN_COOKIE = "twosides_admin";

export function registerModerationRoutes(fastify: FastifyInstance, deps: ModerationDeps) {
  const { prisma, security, adminSecret, cookieSecure, queueLengths } = deps;

  /** Resolve the authenticated guest user from the session cookie. */
  async function currentUser(req: FastifyRequest) {
    const token = (req as any).cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) return null;
    const session = await prisma.session.findFirst({
      where: { tokenHash: hashToken(token), status: "ACTIVE" },
      select: { userId: true },
    });
    return session?.userId ?? null;
  }

  /** Admin guard: requires a valid signed admin token AND an Admin row still active. */
  async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    const token = (req as any).cookies?.[ADMIN_COOKIE] as string | undefined;
    const authz = req.headers.authorization;
    const bearer = authz?.startsWith("Bearer ") ? authz.slice(7) : undefined;
    const raw = token ?? bearer;
    if (!raw) {
      reply.status(401).send({ success: false, error: "Admin authentication required" });
      return null;
    }
    const payload = verifyToken(raw, adminSecret);
    if (!payload || payload.role !== "ADMIN") {
      reply.status(401).send({ success: false, error: "Invalid admin token" });
      return null;
    }
    const admin = await prisma.admin.findUnique({ where: { id: payload.sub } });
    if (!admin || !admin.isActive) {
      reply.status(401).send({ success: false, error: "Admin not found or disabled" });
      return null;
    }
    return admin;
  }

  // ---------- Guest/report flows ----------
  fastify.post("/api/reports", async (req: FastifyRequest, reply: FastifyReply) => {
    const reporterId = await currentUser(req);
    if (!reporterId) return reply.status(401).send({ success: false, error: "Authentication required" });
    const parsed = ReportCreateSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: "Invalid report payload" });
    if (parsed.data.targetUserId === reporterId) {
      return reply.status(400).send({ success: false, error: "You cannot report yourself" });
    }
    const recent = await security.countReportsLastHour(reporterId);
    if (recent >= 5) return reply.status(429).send({ success: false, error: "Report rate limit exceeded" });

    const report = await prisma.report.create({
      data: {
        reporterId,
        targetUserId: parsed.data.targetUserId,
        category: parsed.data.category,
        description: parsed.data.description ?? null,
        conversationId: parsed.data.conversationId ?? null,
      },
    });
    await prisma.user.update({ where: { id: parsed.data.targetUserId }, data: { reportCount: { increment: 1 } } }).catch(() => undefined);
    return reply.status(201).send({ success: true, data: report });
  });

  fastify.post("/api/blocks", async (req: FastifyRequest, reply: FastifyReply) => {
    const userId = await currentUser(req);
    if (!userId) return reply.status(401).send({ success: false, error: "Authentication required" });
    const parsed = z.object({ targetUserId: z.string().uuid() }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: "Invalid payload" });
    if (parsed.data.targetUserId === userId) return reply.status(400).send({ success: false, error: "You cannot block yourself" });
    const block = await prisma.block.upsert({
      where: { userId_blockedUserId: { userId, blockedUserId: parsed.data.targetUserId } },
      create: { userId, blockedUserId: parsed.data.targetUserId },
      update: {},
    });
    return reply.status(201).send({ success: true, data: block });
  });

  // ---------- Admin auth ----------
  fastify.post("/api/admin/login", async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = AdminLoginSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: "Invalid credentials payload" });
    const admin = await prisma.admin.findUnique({ where: { email: parsed.data.email } });
    const ok = await verifyPassword(parsed.data.password, admin?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!admin || !admin.isActive || !ok) {
      await security.logSecurityEvent("admin_login_failed", undefined, req.ip, { email: parsed.data.email });
      return reply.status(401).send({ success: false, error: "Invalid email or password" });
    }
    const token = signToken({ sub: admin.id, role: "ADMIN" }, adminSecret);
    reply.setCookie(ADMIN_COOKIE, token, {
      httpOnly: true, secure: cookieSecure, sameSite: "strict", maxAge: 8 * 3600, path: "/",
    });
    await security.logSecurityEvent("admin_login", admin.id, req.ip, {});
    return reply.send({ success: true, data: { adminId: admin.id, email: admin.email, role: admin.role, token } });
  });

  fastify.post("/api/admin/logout", async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.clearCookie(ADMIN_COOKIE, { path: "/" });
    return reply.send({ success: true });
  });

  fastify.get("/api/admin/me", async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    return reply.send({ success: true, data: { id: admin.id, email: admin.email, role: admin.role } });
  });

  // ---------- Admin data ----------
  fastify.get("/api/admin/stats", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireAdmin(req, reply))) return;
    const [activeUsers, pendingReports, activeConversations] = await Promise.all([
      prisma.user.count({ where: { isBanned: false } }),
      prisma.report.count({ where: { status: "PENDING" } }),
      prisma.conversation.count({ where: { status: "ACTIVE" } }),
    ]);
    const queues = queueLengths ? await queueLengths() : { male: 0, female: 0 };
    return reply.send({
      success: true,
      data: {
        activeUsers, pendingReports, activeConversations,
        maleQueue: queues.male, femaleQueue: queues.female,
        timestamp: new Date().toISOString(),
      },
    });
  });

  fastify.get("/api/admin/reports", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireAdmin(req, reply))) return;
    const q = req.query as { status?: string; take?: string };
    const take = Math.min(200, Math.max(1, parseInt(q.take ?? "100", 10) || 100));
    const reports = await prisma.report.findMany({
      where: q.status ? { status: q.status as any } : {},
      include: {
        reporter: { select: { id: true, gender: true } },
        targetUser: { select: { id: true, gender: true, reportCount: true } },
      },
      orderBy: { createdAt: "desc" },
      take,
    });
    return reply.send({ success: true, data: reports });
  });

  fastify.patch("/api/admin/reports/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const parsed = z.object({
      status: z.enum(["REVIEWED", "RESOLVED", "DISMISSED"]),
      adminNotes: z.string().max(1000).optional(),
    }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: "Invalid payload" });
    const report = await prisma.report.update({
      where: { id },
      data: {
        status: parsed.data.status,
        adminNotes: parsed.data.adminNotes ?? null,
        resolvedAt: parsed.data.status === "RESOLVED" || parsed.data.status === "DISMISSED" ? new Date() : undefined,
      },
    });
    await prisma.modAction.create({
      data: { type: `report_${parsed.data.status.toLowerCase()}`, adminId: admin.id, targetUserId: report.targetUserId, description: report.id },
    }).catch(() => undefined);
    return reply.send({ success: true, data: report });
  });

  fastify.post("/api/admin/bans", async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const parsed = BanCreateSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ success: false, error: "Invalid payload" });
    const expiresAt = parsed.data.type === "PERMANENT" ? null : new Date(Date.now() + (parsed.data.durationHours ?? 24) * 3600_000);
    const ttl = expiresAt ? Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)) : 86400;

    const [ban] = await prisma.$transaction([
      prisma.user.update({
        where: { id: parsed.data.userId },
        data: { isBanned: true, banType: parsed.data.type, banExpiresAt: expiresAt, bannedAt: new Date(), bannedReason: parsed.data.reason ?? null },
      }),
      prisma.ban.create({
        data: { userId: parsed.data.userId, type: parsed.data.type, expiresAt, reason: parsed.data.reason ?? null, appliedBy: admin.id },
      }),
    ]);
    await security.setBanCache(parsed.data.userId, true, ttl);
    await prisma.modAction.create({
      data: { type: "ban", adminId: admin.id, targetUserId: parsed.data.userId, description: parsed.data.reason ?? `${parsed.data.type} ban` },
    }).catch(() => undefined);
    return reply.status(201).send({ success: true, data: { ban, user: ban } as any });
  });

  fastify.delete("/api/admin/bans/:userId", async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { userId } = req.params as { userId: string };
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { isBanned: false, banType: null, banExpiresAt: null, bannedAt: null, bannedReason: null } }),
      prisma.ban.updateMany({ where: { userId, status: "ACTIVE" }, data: { status: "EXPIRED" } }),
    ]);
    await security.setBanCache(userId, false);
    await prisma.modAction.create({ data: { type: "unban", adminId: admin.id, targetUserId: userId } }).catch(() => undefined);
    return reply.send({ success: true });
  });

  fastify.get("/api/admin/security-events", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireAdmin(req, reply))) return;
    const events = await prisma.securityEvent.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
    return reply.send({ success: true, data: events });
  });

  fastify.get("/api/admin/moderation", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await requireAdmin(req, reply))) return;
    const actions = await prisma.modAction.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
    return reply.send({ success: true, data: actions });
  });
}

export { hashPassword };
