import type { ClientFrame, ServerFrame, ChatMessageV2 } from "@twosides/shared";

/**
 * Transport-agnostic realtime engine.
 *
 * ALL state is in-memory Maps. There is deliberately NO persistence hook:
 * messages are forwarded and forgotten. Acknowledgement bookkeeping keeps
 * only (messageId -> status) scalars in RAM per conversation, bounded by
 * a short TTL + count cap so a long chat cannot grow memory without bound.
 *
 * Ordering: per conversation, messages are forwarded in arrival order
 * (single-threaded processing). No cross-conversation delivery is possible:
 * every frame is validated against the sender's current conversation.
 */

export interface RealtimeConnection {
  /** Send a frame to this client (transport-specific). */
  send(frame: ServerFrame): void;
  /** Anonymous session id bound to the connection. */
  sessionId: string;
  gender: "MALE" | "FEMALE";
  /** Buffered bytes estimate for backpressure (> limit => drop slow consumer frame). */
  bufferedAmount?: number;
}

export interface ModerationSink {
  /** Records a report (metadata only; NO message bodies). Persistence is the sink's choice. */
  report(input: {
    reporterSessionId: string;
    targetSessionId: string;
    category: string;
    description?: string;
    conversationId?: string;
  }): void | Promise<void>;
  block(input: { userSessionId: string; targetSessionId: string }): void | Promise<void>;
  /** Optional: is this pair blocked (either direction)? Checked at match time. */
  isBlocked?(a: string, b: string): boolean | Promise<boolean>;
  /** Optional: BAN check at connect/match time. */
  isBanned?(sessionId: string): boolean | Promise<boolean>;
}

export interface EngineOptions {
  maxMessageChars?: number;
  /** Max messages per sliding window per session. */
  rateLimit?: { max: number; windowMs: number };
  /** Ack-state TTL per conversation (ms). */
  ackTtlMs?: number;
  /** Max ack entries kept per conversation. */
  ackMaxEntries?: number;
  /** Queue entry TTL (ms); stale waiters are dropped by sweep(). */
  queueTtlMs?: number;
  /** Recent-partner exclusion window (ms). */
  exclusionMs?: number;
  /** Max buffered bytes before shedding a frame to a slow consumer. */
  maxBufferedBytes?: number;
}

const OPPOSITE = { MALE: "FEMALE", FEMALE: "MALE" } as const;

interface UserState {
  conn: RealtimeConnection;
  conversationId: string | null;
  partnerId: string | null;
  queuedAt: number | null;
  tabId: string | null;
  lastSeenAt: number;
  /** sliding-window timestamps for rate limiting */
  msgTimes: number[];
  reportTimes: number[];
}

interface AckState {
  status: "SENT" | "DELIVERED" | "SEEN";
  senderId: string;
  expiresAt: number;
  /** client idempotency id -> server messageId (per conversation) */
  byClientId: Map<string, string>;
}

let seq = 0;
function newId(prefix: string): string {
  seq = (seq + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}${seq.toString(36)}`;
}

export class RealtimeEngine {
  private users = new Map<string, UserState>();
  private queues: Record<"MALE" | "FEMALE", string[]> = { MALE: [], FEMALE: [] };
  /** conversationId -> member session ids (usually 2) */
  private conversations = new Map<string, Set<string>>();
  /** conversationId -> messageId -> ack state (scalars only, TTL-bounded) */
  private acks = new Map<string, Map<string, AckState>>();
  /** conversationId -> clientMsgId -> messageId (idempotency, RAM only) */
  private idempotency = new Map<string, Map<string, string>>();
  /** sessionId -> Set<recent partner ids> with expiry */
  private exclusions = new Map<string, { partner: string; until: number }[]>();

  private readonly maxChars: number;
  private readonly rateMax: number;
  private readonly rateWindowMs: number;
  private readonly ackTtlMs: number;
  private readonly ackMaxEntries: number;
  private readonly queueTtlMs: number;
  private readonly exclusionMs: number;
  private readonly maxBufferedBytes: number;

  constructor(
    private sink: ModerationSink,
    opts: EngineOptions = {}
  ) {
    this.maxChars = opts.maxMessageChars ?? 1000;
    this.rateMax = opts.rateLimit?.max ?? 30;
    this.rateWindowMs = opts.rateLimit?.windowMs ?? 60_000;
    this.ackTtlMs = opts.ackTtlMs ?? 120_000;
    this.ackMaxEntries = opts.ackMaxEntries ?? 500;
    this.queueTtlMs = opts.queueTtlMs ?? 300_000;
    this.exclusionMs = opts.exclusionMs ?? 60_000;
    this.maxBufferedBytes = opts.maxBufferedBytes ?? 1_000_000;
  }

  // ---------- connection lifecycle ----------

  /** Register a connection. Duplicate-tab protection: a newer tab for the
   *  same session replaces the old one (old socket is told to close). */
  attach(conn: RealtimeConnection, tabId?: string): void {
    const existing = this.users.get(conn.sessionId);
    if (existing && existing.conn !== conn) {
      try {
        existing.conn.send({ t: "error", code: "duplicate_tab", message: "This session is active in another tab." });
      } catch { /* ignore */ }
      this.detach(existing.conn, { notifyPartner: false });
    }
    this.users.set(conn.sessionId, {
      conn,
      conversationId: existing?.conversationId ?? null,
      partnerId: existing?.partnerId ?? null,
      queuedAt: existing?.queuedAt ?? null,
      tabId: tabId ?? null,
      lastSeenAt: Date.now(),
      msgTimes: existing?.msgTimes ?? [],
      reportTimes: existing?.reportTimes ?? [],
    });
  }

  detach(conn: RealtimeConnection, opts: { notifyPartner?: boolean } = { notifyPartner: true }): void {
    const u = this.users.get(conn.sessionId);
    if (!u || u.conn !== conn) return;
    this.removeFromQueue(conn.sessionId);
    if (u.conversationId && u.partnerId) {
      this.teardownConversation(u.conversationId, conn.sessionId, "disconnected", opts.notifyPartner ?? true);
    }
    this.users.delete(conn.sessionId);
  }

  /** Heartbeat from transport layer (ping/pong or activity). */
  touch(sessionId: string): void {
    const u = this.users.get(sessionId);
    if (u) u.lastSeenAt = Date.now();
  }

  // ---------- frame handling ----------

  async handleFrame(conn: RealtimeConnection, frame: ClientFrame): Promise<void> {
    const u = this.users.get(conn.sessionId);
    if (!u) return;
    u.lastSeenAt = Date.now();

    switch (frame.t) {
      case "ping":
        this.send(conn, { t: "pong" });
        return;
      case "find_match":
        await this.findMatch(conn);
        return;
      case "cancel_match":
        this.removeFromQueue(conn.sessionId);
        if (u.queuedAt) u.queuedAt = null;
        return;
      case "join":
        this.handleJoin(conn, frame.conversationId);
        return;
      case "msg":
        this.handleMessage(conn, frame);
        return;
      case "ack_delivered":
        this.handleAck(conn, frame.conversationId, frame.messageId, "DELIVERED");
        return;
      case "ack_seen":
        this.handleAck(conn, frame.conversationId, frame.messageId, "SEEN");
        return;
      case "typing":
        this.handleTyping(conn, frame.conversationId, frame.state);
        return;
      case "next":
        this.handleNext(conn);
        return;
      case "end":
        this.handleEnd(conn, "ended");
        return;
      case "report":
        await this.handleReport(conn, frame);
        return;
      case "block":
        await this.handleBlock(conn, frame.targetSessionId);
        return;
      default:
        this.send(conn, { t: "error", code: "bad_frame", message: "Unknown frame type" });
    }
  }

  private handleJoin(conn: RealtimeConnection, conversationId: string): void {
    const members = this.conversations.get(conversationId);
    if (!members?.has(conn.sessionId)) {
      this.send(conn, { t: "error", code: "forbidden", message: "Not a participant in this conversation" });
      return;
    }
    const u = this.users.get(conn.sessionId)!;
    u.conversationId = conversationId;
    const partnerId = [...members].find((id) => id !== conn.sessionId) ?? null;
    u.partnerId = partnerId;
    if (partnerId) {
      const p = this.users.get(partnerId);
      if (p) this.send(p.conn, { t: "partner_connected" });
    }
  }

  private handleMessage(conn: RealtimeConnection, frame: Extract<ClientFrame, { t: "msg" }>): void {
    const u = this.users.get(conn.sessionId)!;
    const { conversationId, content, clientMsgId } = frame;

    // Authorization: sender must be a current member of THIS conversation.
    if (!u.conversationId || u.conversationId !== conversationId) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "not_in_conversation" });
      return;
    }
    const members = this.conversations.get(conversationId);
    if (!members?.has(conn.sessionId)) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "not_a_participant" });
      return;
    }
    if (typeof content !== "string") {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "invalid_content" });
      return;
    }
    const trimmed = content.trim();
    if (trimmed.length === 0) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "empty" });
      return;
    }
    if (content.length > this.maxChars) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "too_long" });
      return;
    }
    if (typeof clientMsgId !== "string" || clientMsgId.length === 0 || clientMsgId.length > 128) {
      this.send(conn, { t: "failed", clientMsgId: String(clientMsgId ?? ""), conversationId, reason: "bad_client_msg_id" });
      return;
    }

    // Rate limit (sliding window, in-RAM only)
    const now = Date.now();
    u.msgTimes = u.msgTimes.filter((t) => now - t < this.rateWindowMs);
    if (u.msgTimes.length >= this.rateMax) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "rate_limited" });
      return;
    }
    u.msgTimes.push(now);

    // Idempotency: same clientMsgId in this conversation => re-ack, never redeliver.
    let idem = this.idempotency.get(conversationId);
    if (!idem) { idem = new Map(); this.idempotency.set(conversationId, idem); }
    const existingId = idem.get(clientMsgId);
    if (existingId) {
      this.send(conn, { t: "sent", clientMsgId, messageId: existingId, conversationId });
      return;
    }

    const message: ChatMessageV2 = {
      id: newId("msg"),
      conversationId,
      senderSessionId: conn.sessionId,
      clientMsgId,
      clientTs: typeof frame.clientTs === "number" ? frame.clientTs : now,
      serverTs: now,
      content: trimmed,
    };
    idem.set(clientMsgId, message.id);
    if (idem.size > this.ackMaxEntries) {
      // drop oldest insertion-order entries
      const drop = idem.size - this.ackMaxEntries;
      let i = 0;
      for (const k of idem.keys()) { if (i++ >= drop) break; idem.delete(k); }
    }

    // Ack bookkeeping (ids + status only — never the body).
    let ackMap = this.acks.get(conversationId);
    if (!ackMap) { ackMap = new Map(); this.acks.set(conversationId, ackMap); }
    ackMap.set(message.id, {
      status: "SENT",
      senderId: conn.sessionId,
      expiresAt: now + this.ackTtlMs,
      byClientId: new Map(),
    });
    if (ackMap.size > this.ackMaxEntries) {
      const drop = ackMap.size - this.ackMaxEntries;
      let i = 0;
      for (const k of ackMap.keys()) { if (i++ >= drop) break; ackMap.delete(k); }
    }

    // 1) SENT to sender (server accepted)
    this.send(conn, { t: "sent", clientMsgId, messageId: message.id, conversationId });

    // 2) Forward to partner (RAM only; discarded after send)
    const partnerId = [...members].find((id) => id !== conn.sessionId);
    if (!partnerId) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "no_partner" });
      return;
    }
    const partner = this.users.get(partnerId);
    if (!partner) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "partner_disconnected" });
      return;
    }
    // Backpressure: never queue for a stuck consumer; fail fast instead.
    if ((partner.conn.bufferedAmount ?? 0) > this.maxBufferedBytes) {
      this.send(conn, { t: "failed", clientMsgId, conversationId, reason: "partner_busy" });
      return;
    }
    this.send(partner.conn, { t: "msg", message });
    // `message` goes out of scope here; body is not retained anywhere.
  }

  private handleAck(conn: RealtimeConnection, conversationId: string, messageId: string, kind: "DELIVERED" | "SEEN"): void {
    const u = this.users.get(conn.sessionId);
    if (!u || u.conversationId !== conversationId) return;
    const ackMap = this.acks.get(conversationId);
    const ack = ackMap?.get(messageId);
    if (!ack) return; // unknown/expired: nothing to do (no storage of bodies to replay)
    if (ack.senderId === conn.sessionId) return; // sender cannot ack own message
    if (ack.status === "SENT" && kind === "DELIVERED") ack.status = "DELIVERED";
    if ((ack.status === "DELIVERED" || ack.status === "SENT") && kind === "SEEN") ack.status = "SEEN";
    ack.expiresAt = Date.now() + this.ackTtlMs;
    const sender = this.users.get(ack.senderId);
    if (sender) {
      this.send(sender.conn, kind === "DELIVERED" ? { t: "delivered", messageId, conversationId } : { t: "seen", messageId, conversationId });
    }
  }

  private handleTyping(conn: RealtimeConnection, conversationId: string, state: boolean): void {
    const u = this.users.get(conn.sessionId);
    if (!u || u.conversationId !== conversationId || !u.partnerId) return;
    const p = this.users.get(u.partnerId);
    if (p) this.send(p.conn, { t: "typing", state });
  }

  private handleNext(conn: RealtimeConnection): void {
    const u = this.users.get(conn.sessionId);
    if (!u) return;
    if (u.conversationId && u.partnerId) {
      this.teardownConversation(u.conversationId, conn.sessionId, "next", true);
    }
    void this.findMatch(conn);
  }

  private handleEnd(conn: RealtimeConnection, reason: "ended" | "disconnected"): void {
    const u = this.users.get(conn.sessionId);
    if (!u?.conversationId || !u.partnerId) return;
    this.teardownConversation(u.conversationId, conn.sessionId, reason, true);
  }

  private async handleReport(conn: RealtimeConnection, frame: Extract<ClientFrame, { t: "report" }>): Promise<void> {
    if (frame.targetSessionId === conn.sessionId) {
      this.send(conn, { t: "error", code: "self_report", message: "You cannot report yourself" });
      return;
    }
    const u = this.users.get(conn.sessionId)!;
    const now = Date.now();
    u.reportTimes = u.reportTimes.filter((t) => now - t < 3_600_000);
    if (u.reportTimes.length >= 5) {
      this.send(conn, { t: "error", code: "rate_limited", message: "Report rate limit exceeded" });
      return;
    }
    u.reportTimes.push(now);
    // Metadata only — description is the reporter's own text, never chat history.
    await this.sink.report({
      reporterSessionId: conn.sessionId,
      targetSessionId: frame.targetSessionId,
      category: String(frame.category ?? "OTHER").slice(0, 32),
      description: frame.description ? String(frame.description).slice(0, 1000) : undefined,
      conversationId: frame.conversationId,
    });
    this.send(conn, { t: "sent", clientMsgId: "", messageId: "", conversationId: frame.conversationId ?? "" });
  }

  private async handleBlock(conn: RealtimeConnection, targetSessionId: string): Promise<void> {
    if (targetSessionId === conn.sessionId) return;
    await this.sink.block({ userSessionId: conn.sessionId, targetSessionId });
    this.addExclusion(conn.sessionId, targetSessionId);
    this.addExclusion(targetSessionId, conn.sessionId);
    const u = this.users.get(conn.sessionId);
    if (u?.conversationId && u.partnerId === targetSessionId) {
      this.teardownConversation(u.conversationId, conn.sessionId, "blocked", true);
    }
  }

  // ---------- matchmaking (in-RAM, single-object consistent) ----------

  private async findMatch(conn: RealtimeConnection): Promise<void> {
    const u = this.users.get(conn.sessionId);
    if (!u) return;
    if (u.conversationId) {
      this.send(conn, { t: "error", code: "already_matched", message: "Already in a conversation" });
      return;
    }
    if (u.queuedAt) {
      // already waiting: report position, do not duplicate-enqueue
      const pos = this.queues[u.conn.gender].indexOf(conn.sessionId);
      this.send(conn, { t: "queued", position: pos >= 0 ? pos + 1 : 0 });
      return;
    }

    if (this.sink.isBanned && (await this.sink.isBanned(conn.sessionId))) {
      this.send(conn, { t: "error", code: "banned", message: "This session is banned" });
      return;
    }

    const oppGender = OPPOSITE[u.conn.gender];
    const oppQueue = this.queues[oppGender];

    // Scan oldest-first; eligibility checks are synchronous-safe:
    // blocked (async sink) is checked for the head candidates only.
    for (let i = 0; i < oppQueue.length; i++) {
      const candId = oppQueue[i];
      if (candId === conn.sessionId) continue;
      const cand = this.users.get(candId);
      if (!cand || cand.conversationId || !cand.queuedAt) continue; // stale
      if (this.isExcluded(conn.sessionId, candId) || this.isExcluded(candId, conn.sessionId)) continue;
      if (this.sink.isBlocked && (await this.sink.isBlocked(conn.sessionId, candId))) continue;
      if (this.sink.isBlocked && (await this.sink.isBlocked(candId, conn.sessionId))) continue;

      // Atomic in this single-threaded object: reserve both, dequeue both.
      oppQueue.splice(i, 1);
      const conversationId = newId("conv");
      this.conversations.set(conversationId, new Set([conn.sessionId, candId]));
      u.conversationId = conversationId;
      u.partnerId = candId;
      u.queuedAt = null;
      cand.conversationId = conversationId;
      cand.partnerId = conn.sessionId;
      cand.queuedAt = null;
      this.addExclusion(conn.sessionId, candId);
      this.addExclusion(candId, conn.sessionId);

      const now = Date.now();
      this.send(conn, { t: "match_found", conversationId, partnerSessionId: candId, matchedAt: now });
      this.send(cand.conn, { t: "match_found", conversationId, partnerSessionId: conn.sessionId, matchedAt: now });
      return;
    }

    // No eligible partner: enqueue self (FIFO tail).
    u.queuedAt = Date.now();
    this.queues[u.conn.gender].push(conn.sessionId);
    const pos = this.queues[u.conn.gender].indexOf(conn.sessionId);
    this.send(conn, { t: "queued", position: pos >= 0 ? pos + 1 : 0 });
  }

  private removeFromQueue(sessionId: string): void {
    const u = this.users.get(sessionId);
    if (!u) return;
    for (const g of ["MALE", "FEMALE"] as const) {
      const q = this.queues[g];
      const idx = q.indexOf(sessionId);
      if (idx >= 0) q.splice(idx, 1);
    }
    u.queuedAt = null;
  }

  private teardownConversation(conversationId: string, initiatorId: string, reason: string, notifyPartner: boolean): void {
    const members = this.conversations.get(conversationId);
    if (!members) return;
    this.conversations.delete(conversationId);
    // Purge ack + idempotency RAM for this conversation immediately.
    this.acks.delete(conversationId);
    this.idempotency.delete(conversationId);
    for (const id of members) {
      const u = this.users.get(id);
      if (!u) continue;
      const partnerId = u.partnerId;
      u.conversationId = null;
      u.partnerId = null;
      if (id !== initiatorId && notifyPartner) {
        this.send(u.conn, { t: "partner_disconnected", reason: reason as any });
        this.send(u.conn, { t: "conversation_ended", reason });
      }
      if (partnerId) this.addExclusion(id, partnerId);
    }
  }

  private isExcluded(a: string, b: string): boolean {
    const list = this.exclusions.get(a);
    if (!list) return false;
    const now = Date.now();
    const alive = list.filter((e) => e.until > now);
    this.exclusions.set(a, alive);
    return alive.some((e) => e.partner === b);
  }

  private addExclusion(a: string, b: string): void {
    const list = this.exclusions.get(a) ?? [];
    list.push({ partner: b, until: Date.now() + this.exclusionMs });
    // bound memory
    while (list.length > 50) list.shift();
    this.exclusions.set(a, list);
  }

  /** Periodic cleanup: stale queue entries, expired acks, dead sessions. */
  sweep(now = Date.now()): { prunedQueue: number; prunedAcks: number; deadSessions: number } {
    let prunedQueue = 0;
    for (const g of ["MALE", "FEMALE"] as const) {
      const q = this.queues[g];
      for (let i = q.length - 1; i >= 0; i--) {
        const id = q[i];
        const u = this.users.get(id);
        if (!u || !u.queuedAt || now - u.queuedAt > this.queueTtlMs) {
          q.splice(i, 1);
          if (u) u.queuedAt = null;
          prunedQueue++;
        }
      }
    }
    let prunedAcks = 0;
    for (const [convId, map] of this.acks) {
      for (const [mid, ack] of map) {
        if (ack.expiresAt <= now) { map.delete(mid); prunedAcks++; }
      }
      if (map.size === 0) this.acks.delete(convId);
    }
    // Idempotency maps are conversation-scoped; drop empty ones.
    for (const [convId, map] of this.idempotency) {
      if (!this.conversations.has(convId)) this.idempotency.delete(convId);
      void map;
    }
    let deadSessions = 0;
    for (const [id, u] of [...this.users]) {
      if (now - u.lastSeenAt > 120_000 && !u.conversationId && !u.queuedAt) {
        this.users.delete(id);
        deadSessions++;
      }
    }
    return { prunedQueue, prunedAcks, deadSessions };
  }

  stats(): { users: number; queuedMale: number; queuedFemale: number; conversations: number } {
    return {
      users: this.users.size,
      queuedMale: this.queues.MALE.length,
      queuedFemale: this.queues.FEMALE.length,
      conversations: this.conversations.size,
    };
  }

  private send(conn: RealtimeConnection, frame: ServerFrame): void {
    if ((conn.bufferedAmount ?? 0) > this.maxBufferedBytes) return; // shed, don't queue
    try { conn.send(frame); } catch { /* transport closed */ }
  }
}
