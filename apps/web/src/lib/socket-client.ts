"use client";

import { useEffect } from "react";
import { useChatStore } from "@/hooks/useChatStore";
import type { Gender } from "@/hooks/types";
import type { ClientFrame, ServerFrame } from "@twosides/shared";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "https://twosides-realtime.sugary-acapella-f8f.workers.dev";
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || API_BASE.replace("http", "ws") + "/ws";

function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Create a guest session, then open a raw WebSocket (no Socket.IO).
 * Frames are JSON ClientFrame/ServerFrame objects. Messages live ONLY in
 * React state (volatile memory) — never localStorage/IndexedDB, never
 * restored after refresh/reconnect/backgrounding.
 *
 * Reconnection: exponential backoff with jitter, fresh socket per attempt,
 * re-enters matchmaking (old conversation is gone by design). Listens to
 * `online`/`visibilitychange` so Wi-Fi↔cellular switches and tab wake-ups
 * reconnect immediately instead of waiting out the backoff.
 */

interface ConnCtx {
  token: string;
  gender: Gender;
  closedByUser: boolean;
  retryDelay: number;
  timer: ReturnType<typeof setTimeout> | null;
  socket: WebSocket | null;
}

function wireSocket(ctx: ConnCtx): WebSocket {
  const ws = new WebSocket(`${WS_URL}?token=${ctx.token}&gender=${ctx.gender}`);
  ctx.socket = ws;
  useChatStore.getState().setSocket(ws as any);

  const send = (frame: ClientFrame) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  };

  ws.onopen = () => {
    ctx.retryDelay = 1000;
    useChatStore.getState().setPartnerDisconnected(false);
    send({ t: "find_match" });
  };

  ws.onmessage = (ev) => {
    let frame: ServerFrame;
    try { frame = JSON.parse(String(ev.data)) as ServerFrame; } catch { return; }
    const s = useChatStore.getState();
    switch (frame.t) {
      case "queued":
        s.setQueuedPosition(frame.position);
        break;
      case "match_found":
        s.setConversationId(frame.conversationId);
        s.setPartnerId(frame.partnerSessionId);
        s.setPartnerDisconnected(false);
        s.setMessages([]); // fresh conversation: prior RAM cleared, never restored
        s.setStep("chat");
        send({ t: "join", conversationId: frame.conversationId });
        break;
      case "msg": {
        const m = frame.message;
        send({ t: "ack_delivered", conversationId: m.conversationId, messageId: m.id });
        useChatStore.setState((st) => {
          if (st.messages.some((x) => x.id === m.id)) return st;
          return {
            ...st,
            messages: [...st.messages, {
              id: m.id, conversationId: m.conversationId, senderId: m.senderSessionId,
              content: m.content, createdAt: new Date(m.serverTs).toISOString(),
              clientMsgId: m.clientMsgId, status: "DELIVERED" as const,
            }],
          };
        });
        break;
      }
      case "sent":
        useChatStore.setState((st) => ({
          ...st,
          messages: st.messages.map((x) => x.clientMsgId === frame.clientMsgId ? { ...x, id: frame.messageId, status: "SENT" as const } : x),
        }));
        break;
      case "delivered":
        useChatStore.setState((st) => ({
          ...st,
          messages: st.messages.map((x) => x.id === frame.messageId && x.status !== "SEEN" ? { ...x, status: "DELIVERED" as const } : x),
        }));
        break;
      case "seen":
        useChatStore.setState((st) => ({
          ...st,
          messages: st.messages.map((x) => x.id === frame.messageId ? { ...x, status: "SEEN" as const } : x),
        }));
        break;
      case "failed":
        useChatStore.setState((st) => ({
          ...st,
          messages: st.messages.map((x) => x.clientMsgId === frame.clientMsgId ? { ...x, status: "FAILED" as const } : x),
        }));
        s.setError(`Message failed: ${frame.reason}`);
        break;
      case "typing":
        s.setTyping(frame.state);
        break;
      case "partner_connected":
        s.setPartnerDisconnected(false);
        break;
      case "partner_disconnected":
        s.setPartnerDisconnected(true);
        s.setTyping(false);
        break;
      case "conversation_ended":
        s.resetChat();
        s.setStep("matching");
        send({ t: "find_match" });
        break;
      case "error":
        s.setError(frame.message);
        break;
      case "pong":
        break;
    }
  };

  ws.onerror = () => {
    useChatStore.getState().setError("Connection error — we'll keep trying to reconnect.");
  };

  ws.onclose = () => {
    useChatStore.getState().setPartnerDisconnected(true);
    useChatStore.getState().setTyping(false);
    if (ctx.closedByUser) return;
    scheduleReconnect(ctx);
  };

  return ws;
}

function scheduleReconnect(ctx: ConnCtx): void {
  if (ctx.closedByUser) return;
  if (ctx.timer) return;
  const delay = ctx.retryDelay + Math.random() * 500;
  ctx.retryDelay = Math.min(ctx.retryDelay * 2, 30000);
  ctx.timer = setTimeout(() => {
    ctx.timer = null;
    if (ctx.closedByUser) return;
    // Fresh socket every attempt; old conversation is intentionally gone.
    wireSocket(ctx);
  }, delay);
}

export async function createSessionAndConnect(gender: Gender): Promise<string> {
  const res = await fetch(`${API_BASE}/api/auth/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ gender, is18Plus: true, termsAccepted: true }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || "Failed to create session");
  }
  const payload = (await res.json()) as { data: { userId: string; token: string } };
  const { userId, token } = payload.data;
  const store = useChatStore.getState();
  store.setUserId(userId);

  const ctx: ConnCtx = { token, gender, closedByUser: false, retryDelay: 1000, timer: null, socket: null };
  (window as any).__twosidesCtx = ctx;
  wireSocket(ctx);

  // Network / visibility recovery: reconnect promptly on return-online or wake.
  const recover = () => {
    if (ctx.closedByUser) return;
    if (ctx.socket && ctx.socket.readyState === WebSocket.OPEN) return;
    if (ctx.timer) { clearTimeout(ctx.timer); ctx.timer = null; }
    ctx.retryDelay = 1000;
    try { ctx.socket?.close(); } catch { /* already closed */ }
    wireSocket(ctx);
  };
  window.addEventListener("online", recover);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") recover();
  });

  return userId;
}

/** Compose + send a message with optimistic SENT-pending UI (never fakes DELIVERED). */
export function sendChatMessage(content: string): void {
  const s = useChatStore.getState();
  const ws = s.socket as unknown as WebSocket | null;
  if (!ws || ws.readyState !== WebSocket.OPEN || !s.conversationId) return;
  const clientMsgId = uuid();
  useChatStore.setState((st) => ({
    ...st,
    messages: [...st.messages, {
      id: `pending_${clientMsgId}`, conversationId: s.conversationId!,
      senderId: s.userId ?? "me", content, createdAt: new Date().toISOString(),
      clientMsgId, status: "PENDING" as const,
    }],
  }));
  ws.send(JSON.stringify({ t: "msg", conversationId: s.conversationId, clientMsgId, content, clientTs: Date.now() } satisfies ClientFrame));
}

/** Seen ack (call when the message becomes visible). */
export function ackSeen(messageId: string, conversationId: string): void {
  const s = useChatStore.getState();
  const ws = s.socket as unknown as WebSocket | null;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ t: "ack_seen", conversationId, messageId } satisfies ClientFrame));
  useChatStore.setState((st) => ({
    ...st,
    messages: st.messages.map((x) => x.id === messageId && x.senderId !== st.userId ? { ...x, status: "SEEN" as const } : x),
  }));
}

export function useSocketConnection() {
  const socket = useChatStore((s) => s.socket);
  useEffect(() => {
    return () => {
      const ctx = (window as any).__twosidesCtx as ConnCtx | undefined;
      if (ctx) ctx.closedByUser = true;
      (socket as unknown as WebSocket | null)?.close();
    };
  }, [socket]);
  return socket;
}
