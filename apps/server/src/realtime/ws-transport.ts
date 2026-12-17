import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import type { Server as HttpServer } from "node:http";
import type { Gender } from "@twosides/shared";
import { RealtimeEngine, type ModerationSink, type RealtimeConnection } from "./engine";
import type { ClientFrame } from "@twosides/shared";

/**
 * Local-dev / self-hosted transport: raw `ws` WebSocketServer driving the
 * exact same RealtimeEngine as the Cloudflare Durable Object adapter.
 *
 * Protocol: JSON frames (ClientFrame/ServerFrame from @twosides/shared),
 * one JSON object per WS text message. No Socket.IO, no polling, no DB
 * on the message path (token verification is connect-time only).
 * Auth: ?token=<64-hex>&gender=MALE|FEMALE on the upgrade request.
 *
 * Message handlers attach IMMEDIATELY; frames arriving during the async
 * token verification are buffered per-connection and replayed in order.
 * (A shared mutable "current connection" across clients would misroute
 * every frame — state here is strictly per-socket closure state.)
 */

export interface WsTransportOptions {
  path?: string;
  /** Verify token at connect. Return sessionId+gender or null to reject. */
  verifyToken?: (token: string) => Promise<{ sessionId: string; gender: Gender } | null>;
  maxPayloadBytes?: number;
  pingIntervalMs?: number;
}

export function attachRealtimeWs(httpServer: HttpServer, sink: ModerationSink, opts: WsTransportOptions = {}) {
  const engine = new RealtimeEngine(sink, {
    maxMessageChars: 1000,
    rateLimit: { max: 30, windowMs: 60_000 },
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: opts.path ?? "/ws",
    maxPayload: opts.maxPayloadBytes ?? 8192,
    perMessageDeflate: false,
  });

  const pingMs = opts.pingIntervalMs ?? 25_000;

  async function handleData(conn: RealtimeConnection, data: Buffer): Promise<void> {
    let frame: ClientFrame;
    try {
      frame = JSON.parse(data.toString("utf8")) as ClientFrame;
    } catch {
      conn.send({ t: "error", code: "bad_json", message: "Invalid JSON" } as any);
      return;
    }
    if ((frame as any)?.t === "ping") {
      conn.send({ t: "pong" } as any);
      return;
    }
    await engine.handleFrame(conn, frame).catch(() => undefined);
  }

  wss.on("connection", async (ws: WebSocket, req: IncomingMessage) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const token = url.searchParams.get("token") ?? "";
    const genderParam = (url.searchParams.get("gender") ?? "").toUpperCase();
    const gender: Gender | null = genderParam === "MALE" || genderParam === "FEMALE" ? (genderParam as Gender) : null;

    // Per-connection state (closure-local; never shared between sockets).
    const pending: Buffer[] = [];
    let myConn: RealtimeConnection | null = null;
    let closed = false;

    ws.on("message", (data: Buffer) => {
      if (!myConn) {
        if (pending.length < 100) pending.push(data);
        return;
      }
      void handleData(myConn, data);
    });
    const cleanup = () => {
      closed = true;
      if (myConn) engine.detach(myConn);
    };
    ws.on("close", cleanup);
    ws.on("error", cleanup);

    // Authenticate (connect-time DB lookup only).
    let sessionId: string | null = null;
    let finalGender: Gender = gender ?? "MALE";
    if (opts.verifyToken && token) {
      const verified = await opts.verifyToken(token).catch(() => null);
      if (verified) {
        sessionId = verified.sessionId;
        finalGender = verified.gender;
      }
    }
    if (!sessionId) {
      if (!/^[0-9a-f]{64}$/.test(token)) {
        ws.close(4401, "invalid_token");
        return;
      }
      if (!gender) {
        ws.close(4400, "gender_required");
        return;
      }
      sessionId = `s_${token.slice(0, 16)}_${Math.random().toString(36).slice(2, 8)}`;
    }
    if (closed || ws.readyState !== WebSocket.OPEN) return;

    const conn: RealtimeConnection = {
      sessionId,
      gender: finalGender,
      get bufferedAmount() {
        return ws.bufferedAmount;
      },
      send: (frame) => {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify(frame)); } catch { /* closed */ }
        }
      },
    };
    myConn = conn;
    engine.attach(conn);

    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.ping(); engine.touch(sessionId!); } catch { /* ignore */ }
      }
    }, pingMs);
    pingTimer.unref?.();
    ws.once("close", () => clearInterval(pingTimer));
    ws.once("error", () => clearInterval(pingTimer));

    // Replay buffered frames in order.
    for (const data of pending) {
      await handleData(conn, data).catch(() => undefined);
    }
    pending.length = 0;
  });

  const sweepTimer = setInterval(() => engine.sweep(), 30_000);
  sweepTimer.unref?.();

  return { wss, engine, close: () => { clearInterval(sweepTimer); wss.close(); } };
}
