import "dotenv/config";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import { PrismaClient } from "@prisma/client";
import Redis from "ioredis";
import { z } from "zod";

import { registerAuthRoutes } from "./routes/auth";
import { registerModerationRoutes } from "./routes/moderation";
import { GeoIPService } from "./services/geoip";
import { SecurityService } from "./services/security";
import { attachRealtimeWs } from "./realtime/ws-transport";
import { hashToken } from "./lib/tokens";

/**
 * TwoSides HTTP API + local realtime server.
 *
 * - HTTP: Fastify (auth sessions, reports/blocks/bans, admin). PostgreSQL
 *   via Prisma. This is the ONLY tier that touches the database.
 * - Realtime: raw WebSocket (`/ws`) driven by the zero-persistence
 *   RealtimeEngine (in-RAM only). In production the same engine runs inside
 *   a Cloudflare Durable Object (apps/realtime-worker); this local adapter
 *   exists for Docker dev + load testing.
 * - Redis: OPTIONAL. Only used when REDIS_URL is set (legacy ban cache /
 *   rate-limit counters). Single-instance deployments need NO Redis.
 */
const booleanFromString = (def: boolean) =>
  z.preprocess((v) => (typeof v === "string" ? v === "true" || v === "1" : v), z.boolean()).default(def);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional(),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  COOKIE_SECURE: booleanFromString(false),
  SESSION_SECRET: z.string().min(16).default("dev-only-change-me-secret-32chars!!"),
  GEOIP_PROVIDER: z.enum(["mock", "ipinfo", "maxmind"]).default("mock"),
  GEOIP_API_KEY: z.string().optional(),
  MAXMIND_ACCOUNT_ID: z.string().optional(),
  MAXMIND_LICENSE_KEY: z.string().optional(),
  ADMIN_SEED_EMAIL: z.string().email().optional(),
  ADMIN_SEED_PASSWORD: z.string().min(8).optional(),
  SERVER_ID: z.string().default("server-1"),
});

const env = envSchema.parse(process.env);
const CORS_ORIGINS = env.CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
const isProd = env.NODE_ENV === "production";
if (isProd && env.GEOIP_PROVIDER === "mock") {
  throw new Error("GEOIP_PROVIDER=mock is not allowed in production.");
}

// ---- Infrastructure clients ----
export const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
export const redis: Redis | null = env.REDIS_URL
  ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true })
  : null;

const fastify = Fastify({ logger: true });
const httpServer = fastify.server;

let geoipService: GeoIPService;
let securityService: SecurityService;
let realtime: ReturnType<typeof attachRealtimeWs> | null = null;

async function seedAdmin() {
  if (!env.ADMIN_SEED_EMAIL || !env.ADMIN_SEED_PASSWORD) return;
  const { hashPassword } = await import("./lib/passwords");
  const existing = await prisma.admin.findUnique({ where: { email: env.ADMIN_SEED_EMAIL } });
  if (!existing) {
    await prisma.admin.create({
      data: { email: env.ADMIN_SEED_EMAIL, passwordHash: await hashPassword(env.ADMIN_SEED_PASSWORD), role: "SUPER_ADMIN" },
    });
    console.log(`👤 Seeded admin ${env.ADMIN_SEED_EMAIL}`);
  }
}

async function bootstrap() {
  geoipService = new GeoIPService(env.GEOIP_PROVIDER, env.GEOIP_API_KEY, isProd);
  securityService = new SecurityService(prisma, redis as any);

  await fastify.register(cors, { origin: CORS_ORIGINS, credentials: true });
  await fastify.register(cookie);
  registerAuthRoutes(fastify, {
    prisma,
    redis: redis as any,
    geoip: geoipService,
    security: securityService,
    cookieSecure: env.COOKIE_SECURE || isProd,
  });
  registerModerationRoutes(fastify, {
    prisma,
    redis: redis as any,
    security: securityService,
    adminSecret: env.SESSION_SECRET,
    cookieSecure: env.COOKIE_SECURE || isProd,
    queueLengths: async () => {
      const s = realtime?.engine.stats() ?? { queuedMale: 0, queuedFemale: 0 };
      return { male: s.queuedMale, female: s.queuedFemale };
    },
  });

  fastify.get("/health", async () => ({ status: "ok", serverId: env.SERVER_ID, timestamp: new Date().toISOString() }));
  fastify.get("/ready", async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      if (redis) await redis.ping();
      return { ready: true, timestamp: new Date().toISOString() };
    } catch {
      return reply.status(503).send({ ready: false });
    }
  });
  fastify.get("/api/matchmaking/stats", async () => {
    const s = realtime?.engine.stats() ?? { queuedMale: 0, queuedFemale: 0, conversations: 0, users: 0 };
    return {
      success: true,
      data: { maleQueueSize: s.queuedMale, femaleQueueSize: s.queuedFemale, activeConversations: s.conversations, connectedUsers: s.users },
    };
  });
  fastify.get("/api/metrics", async () => {
    const mem = process.memoryUsage();
    const s = realtime?.engine.stats() ?? { queuedMale: 0, queuedFemale: 0, conversations: 0, users: 0 };
    return {
      success: true,
      data: {
        uptimeSec: Math.floor(process.uptime()),
        rssMb: Math.round(mem.rss / 1024 / 1024),
        heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
        connections: s.users,
        queuedMale: s.queuedMale,
        queuedFemale: s.queuedFemale,
        conversations: s.conversations,
        serverId: env.SERVER_ID,
        redisEnabled: !!redis,
      },
    };
  });

  // Token verifier for WS connect: token -> session -> user (DB, connect-time only).
  async function verifyToken(token: string) {
    const session = await prisma.session.findFirst({
      where: { tokenHash: hashToken(token), status: "ACTIVE" },
      select: { userId: true },
    });
    if (!session) return null;
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, gender: true, countryEligible: true, isBanned: true },
    });
    if (!user || !user.countryEligible) return null;
    if (user.isBanned && (await securityService.checkBan(user.id).catch(() => true))) return null;
    return { sessionId: user.id, gender: user.gender };
  }

  // Moderation sink: metadata only. Report/block write to Postgres via the
  // same tables the HTTP API uses. NO message content is ever passed here.
  const sink = {
    report: async (input: {
      reporterSessionId: string;
      targetSessionId: string;
      category: string;
      description?: string;
      conversationId?: string;
    }) => {
      await prisma.report
        .create({
          data: {
            reporterId: input.reporterSessionId,
            targetUserId: input.targetSessionId,
            category: (input.category as any) || "OTHER",
            description: input.description ?? null,
            conversationId: null,
          },
        })
        .catch(() => undefined);
      await prisma.user
        .update({ where: { id: input.targetSessionId }, data: { reportCount: { increment: 1 } } })
        .catch(() => undefined);
    },
    block: async (input: { userSessionId: string; targetSessionId: string }) => {
      await prisma.block
        .upsert({
          where: { userId_blockedUserId: { userId: input.userSessionId, blockedUserId: input.targetSessionId } },
          create: { userId: input.userSessionId, blockedUserId: input.targetSessionId },
          update: {},
        })
        .catch(() => undefined);
    },
    isBlocked: async (a: string, b: string) => securityService.isBlocked(a, b).catch(() => false),
    isBanned: async (sessionId: string) => securityService.checkBan(sessionId).catch(() => false),
  };

  realtime = attachRealtimeWs(httpServer, sink, { path: "/ws", verifyToken });

  await fastify.ready();
  await prisma.$connect();
  if (redis) await redis.connect().catch(() => undefined);
  await seedAdmin();

  await new Promise<void>((resolve) => httpServer.listen(env.PORT, "0.0.0.0", resolve));
  console.log(`🚀 Server [${env.SERVER_ID}] running at http://localhost:${env.PORT} (redis=${!!redis}, zero-persistence WS on /ws)`);
}

async function shutdown(signal: string) {
  console.log(`👋 ${signal} received. Draining...`);
  try { realtime?.close(); } catch { /* ignore */ }
  try { await fastify.close(); } catch { /* ignore */ }
  try { await prisma.$disconnect(); } catch { /* ignore */ }
  try { redis?.disconnect(); } catch { /* ignore */ }
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

bootstrap().catch((err) => {
  console.error("❌ Failed to start server:", err);
  process.exit(1);
});

export { fastify, httpServer };
export function getRealtime() { return realtime; }
