/**
 * Cloudflare Worker + Durable Object realtime tier (zero-persistence).
 *
 * Architecture (smallest viable FREE topology):
 *   Browser --(WSS)--> Cloudflare Worker --> ONE Durable Object ("hub")
 *   Hub holds queues + conversations in RAM only (engine.ts).
 *   WebSocket Hibernation API: idle sockets cost $0 duration.
 *   Supabase is NOT contacted on the message path at all.
 *
 * Auth handshake: ?token=<session-token>&gender=MALE|FEMALE
 * The Worker validates Origin allowlist + token shape; token verification
 * (hash lookup) is delegated to the Supabase-backed HTTP API via fetch
 * ONLY at connect time (never per message). In this reference worker the
 * token is treated as an opaque bearer that must be a 64-hex string AND
 * pass the optional AUTH_VERIFY_URL check when configured.
 *
 * Moderation sink: reports/blocks are POSTed fire-and-forget to the HTTP
 * API (Supabase-backed). Bodies of chat messages are NEVER sent anywhere.
 */
import { RealtimeEngine, type ModerationSink, type RealtimeConnection } from "../../server/src/realtime/engine";
import type { ClientFrame, ServerFrame } from "@twosides/shared";

export interface Env {
  HUB: DurableObjectNamespace;
  ALLOWED_ORIGINS?: string;
  AUTH_VERIFY_URL?: string;
  MODERATION_URL?: string;
  MODERATION_SECRET?: string;
}

const MAX_FRAME_BYTES = 8 * 1024;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") ?? "";
    const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (allowed.length && origin && !allowed.includes(origin)) {
      return jsonResponse({ error: "origin_forbidden" }, 403);
    }

    if (url.pathname === "/health") return jsonResponse({ status: "ok" });

    if (url.pathname === "/ws") {
      const upgrade = request.headers.get("Upgrade") ?? "";
      if (upgrade.toLowerCase() !== "websocket") {
        return jsonResponse({ error: "websocket_upgrade_required" }, 426);
      }
      const stub = env.HUB.get(env.HUB.idFromName("twosides-hub"));
      return stub.fetch(request);
    }

    return jsonResponse({ error: "not_found" }, 404);
  },
};

interface WsAttachment {
  sessionId: string;
  gender: "MALE" | "FEMALE";
  tabId: string | null;
}

export class Hub implements DurableObject {
  private engine: RealtimeEngine;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private state: DurableObjectState,
    private env: Env
  ) {
    const sink: ModerationSink = {
      report: async (input) => {
        if (!this.env.MODERATION_URL) return;
        await fetch(`${this.env.MODERATION_URL}/api/moderation/report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.env.MODERATION_SECRET ? { Authorization: `Bearer ${this.env.MODERATION_SECRET}` } : {}),
          },
          body: JSON.stringify({ ...input, ts: Date.now() }),
        }).catch(() => undefined);
      },
      block: async (input) => {
        if (!this.env.MODERATION_URL) return;
        await fetch(`${this.env.MODERATION_URL}/api/moderation/block`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.env.MODERATION_SECRET ? { Authorization: `Bearer ${this.env.MODERATION_SECRET}` } : {}),
          },
          body: JSON.stringify({ ...input, ts: Date.now() }),
        }).catch(() => undefined);
      },
      // Block/ban checks hit the HTTP API at match time only (never per message).
      // For the free tier the engine falls back to in-RAM exclusions if URL unset.
      isBlocked: async (a, b) => {
        if (!this.env.MODERATION_URL) return false;
        try {
          const res = await fetch(`${this.env.MODERATION_URL}/api/moderation/check-block?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`);
          if (!res.ok) return false;
          const data = (await res.json()) as { blocked?: boolean };
          return !!data.blocked;
        } catch {
          return false;
        }
      },
      isBanned: async (sessionId) => {
        if (!this.env.MODERATION_URL) return false;
        try {
          const res = await fetch(`${this.env.MODERATION_URL}/api/moderation/check-ban?session=${encodeURIComponent(sessionId)}`);
          if (!res.ok) return false;
          const data = (await res.json()) as { banned?: boolean };
          return !!data.banned;
        } catch {
          return false;
        }
      },
    };
    this.engine = new RealtimeEngine(sink, {
      maxMessageChars: 1000,
      rateLimit: { max: 30, windowMs: 60_000 },
    });
    this.startCleanup();
  }

  private startCleanup(): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      try { this.engine.sweep(); } catch { /* ignore */ }
    }, 30_000);
    // In Workers, intervals without unref keep the isolate warm; hibernation
    // still applies to idle WebSockets. The alarm pattern (setAlarm) is the
    // preferred prod mechanism; the interval is the simple reference impl.
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const token = url.searchParams.get("token") ?? "";
    const genderParam = (url.searchParams.get("gender") ?? "").toUpperCase();
    const gender = (genderParam === "MALE" || genderParam === "FEMALE" ? genderParam : null) as
      | "MALE"
      | "FEMALE"
      | null;
    if (!gender) return jsonResponse({ error: "gender_required" }, 400);
    if (!/^[0-9a-f]{64}$/.test(token)) {
      return jsonResponse({ error: "invalid_token" }, 401);
    }
    // Optional authoritative verification against the HTTP API (connect-time only).
    if (this.env.AUTH_VERIFY_URL) {
      try {
        const res = await fetch(this.env.AUTH_VERIFY_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        if (!res.ok) return jsonResponse({ error: "token_rejected" }, 401);
      } catch {
        return jsonResponse({ error: "auth_unavailable" }, 503);
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    // Hibernation API: enables $0 duration while idle.
    this.state.acceptWebSocket(server);
    const sessionId = `s_${token.slice(0, 16)}_${Math.random().toString(36).slice(2, 8)}`;
    server.serializeAttachment({ sessionId, gender, tabId: null } satisfies WsAttachment);
    this.engine.attach(this.wrap(server, sessionId, gender));
    return new Response(null, { status: 101, webSocket: client });
  }

  private wrap(ws: WebSocket, sessionId: string, gender: "MALE" | "FEMALE"): RealtimeConnection {
    return {
      sessionId,
      gender,
      get bufferedAmount() {
        return 0; // Workers WebSockets buffer internally; app-level cap enforced by engine shedding.
      },
      send: (frame: ServerFrame) => {
        try { ws.send(JSON.stringify(frame)); } catch { /* closed */ }
      },
    };
  }

  async webSocketMessage(ws: WebSocket, message: string): Promise<void> {
    if (typeof message !== "string") return;
    if (message.length > MAX_FRAME_BYTES) {
      try { ws.send(JSON.stringify({ t: "error", code: "frame_too_large", message: "Frame too large" })); } catch { /* ignore */ }
      return;
    }
    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (!att) return;
    let frame: ClientFrame;
    try {
      frame = JSON.parse(message) as ClientFrame;
    } catch {
      try { ws.send(JSON.stringify({ t: "error", code: "bad_json", message: "Invalid JSON" })); } catch { /* ignore */ }
      return;
    }
    if (frame.t === "ping") {
      try { ws.send(JSON.stringify({ t: "pong" })); } catch { /* ignore */ }
      return;
    }
    await this.engine.handleFrame(this.wrap(ws, att.sessionId, att.gender), frame);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (!att) return;
    this.engine.detach(this.wrap(ws, att.sessionId, att.gender));
    try { ws.close(); } catch { /* ignore */ }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (!att) return;
    this.engine.detach(this.wrap(ws, att.sessionId, att.gender));
  }
}
