import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import { z } from "zod";
import { generateSessionToken, hashToken } from "../lib/tokens";
import type { GeoIPService } from "../services/geoip";
import type { SecurityService } from "../services/security";

const SESSION_COOKIE = "twosides_session";
const SESSION_TTL_SEC = 24 * 60 * 60;

const SessionCreateSchema = z.object({
  gender: z.enum(["MALE", "FEMALE"]),
  is18Plus: z.literal(true, { message: "You must be 18 years or older." }),
  termsAccepted: z.literal(true, { message: "Terms must be accepted." }),
});

function clientIp(req: FastifyRequest): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return req.ip ?? "127.0.0.1";
}

export interface AuthDeps {
  prisma: PrismaClient;
  redis: Redis;
  geoip: GeoIPService;
  security: SecurityService;
  cookieSecure: boolean;
}

export function registerAuthRoutes(fastify: FastifyInstance, deps: AuthDeps) {
  const { prisma, geoip, security, cookieSecure } = deps;

  fastify.post("/api/auth/session", async (req: FastifyRequest, reply: FastifyReply) => {
    const parsed = SessionCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ success: false, error: parsed.error.issues[0]?.message ?? "Invalid request" });
    }
    const ip = clientIp(req);

    // Server-side country eligibility (client value is never trusted)
    const geo = await geoip.lookup(ip);
    if (!geo.isEligible) {
      await security.logSecurityEvent("geoip_reject", undefined, ip, { country: geo.countryCode, provider: geo.provider });
      return reply.status(403).send({ success: false, error: "TwoSides is currently available only in Bangladesh." });
    }

    const user = await prisma.user.create({
      data: { gender: parsed.data.gender, is18Plus: true, countryEligible: true },
    });
    const token = generateSessionToken();
    const session = await prisma.session.create({
      data: {
        userId: user.id,
        status: "ACTIVE",
        ipAddress: ip,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
        tokenHash: hashToken(token),
      },
    });

    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: cookieSecure,
      sameSite: "lax",
      maxAge: SESSION_TTL_SEC,
      path: "/",
    });

    return reply.status(201).send({
      success: true,
      data: {
        userId: user.id,
        sessionId: session.id,
        gender: user.gender,
        countryEligible: true,
        token,
      },
    });
  });

  fastify.get("/api/auth/session/me", async (req: FastifyRequest, reply: FastifyReply) => {
    const token = (req as any).cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) return reply.status(401).send({ success: false, error: "No session" });
    const session = await prisma.session.findFirst({
      where: { tokenHash: hashToken(token), status: "ACTIVE" },
      include: { user: true },
    });
    if (!session) return reply.status(401).send({ success: false, error: "Session inactive" });
    return reply.send({
      success: true,
      data: {
        sessionId: session.id,
        userId: session.user.id,
        gender: session.user.gender,
        countryEligible: session.user.countryEligible,
        status: session.status,
      },
    });
  });

  fastify.get("/api/auth/session/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    // Ownership: the cookie's session must be the requested one (or the user must match)
    const token = (req as any).cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) return reply.status(401).send({ success: false, error: "No session" });
    const session = await prisma.session.findFirst({
      where: { tokenHash: hashToken(token), status: "ACTIVE" },
      include: { user: true },
    });
    if (!session || session.id !== id) {
      return reply.status(403).send({ success: false, error: "Forbidden" });
    }
    return reply.send({
      success: true,
      data: {
        sessionId: session.id,
        userId: session.user.id,
        gender: session.user.gender,
        countryEligible: session.user.countryEligible,
        status: session.status,
      },
    });
  });

  fastify.delete("/api/auth/session/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const token = (req as any).cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) return reply.status(401).send({ success: false, error: "No session" });
    const existing = await prisma.session.findFirst({
      where: { tokenHash: hashToken(token), status: "ACTIVE" },
    });
    if (!existing || existing.id !== id) {
      return reply.status(403).send({ success: false, error: "Forbidden" });
    }
    await prisma.session.update({ where: { id }, data: { status: "INACTIVE" } });
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.send({ success: true });
  });
}
