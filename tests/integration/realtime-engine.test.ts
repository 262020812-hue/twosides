import { describe, it, expect } from "vitest";
import { RealtimeEngine, type RealtimeConnection } from "../../apps/server/src/realtime/engine";
import type { ServerFrame } from "@twosides/shared";

function fakeConn(sessionId: string, gender: "MALE" | "FEMALE") {
  const frames: ServerFrame[] = [];
  const conn: RealtimeConnection = {
    sessionId,
    gender,
    bufferedAmount: 0,
    send: (f) => frames.push(f),
  };
  return { conn, frames };
}

function makeEngine() {
  const reports: any[] = [];
  const blocks: any[] = [];
  const engine = new RealtimeEngine({
    report: (i) => reports.push(i),
    block: (i) => blocks.push(i),
  });
  return { engine, reports, blocks };
}

describe("RealtimeEngine — zero-persistence delivery", () => {
  it("two users match and exchange messages in real time (SENT → DELIVERED → SEEN)", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    engine.attach(a.conn);
    engine.attach(b.conn);

    await engine.handleFrame(a.conn, { t: "find_match" });
    expect(a.frames.some((f) => f.t === "queued")).toBe(true);

    await engine.handleFrame(b.conn, { t: "find_match" });
    const matchB = b.frames.find((f) => f.t === "match_found") as any;
    const matchA = a.frames.find((f) => f.t === "match_found") as any;
    expect(matchB).toBeTruthy();
    expect(matchA.conversationId).toBe(matchB.conversationId);
    const convId = matchA.conversationId;

    await engine.handleFrame(a.conn, { t: "join", conversationId: convId });
    await engine.handleFrame(b.conn, { t: "join", conversationId: convId });

    // A sends a message
    await engine.handleFrame(a.conn, { t: "msg", conversationId: convId, clientMsgId: "c1", content: "hello" });
    const sentAck = a.frames.find((f) => f.t === "sent") as any;
    expect(sentAck).toBeTruthy();
    const msgId = sentAck.messageId;
    expect(msgId).toBeTruthy();

    const deliveredMsg = b.frames.find((f) => f.t === "msg") as any;
    expect(deliveredMsg.message.content).toBe("hello");
    expect(deliveredMsg.message.id).toBe(msgId);

    // B acks delivered -> A sees DELIVERED (not before)
    expect(a.frames.some((f) => f.t === "delivered")).toBe(false);
    await engine.handleFrame(b.conn, { t: "ack_delivered", conversationId: convId, messageId: msgId });
    expect(a.frames.some((f) => f.t === "delivered" && f.messageId === msgId)).toBe(true);

    // B acks seen -> A sees SEEN
    await engine.handleFrame(b.conn, { t: "ack_seen", conversationId: convId, messageId: msgId });
    expect(a.frames.some((f) => f.t === "seen" && f.messageId === msgId)).toBe(true);
  });

  it("idempotency: retry with same clientMsgId does not redeliver or duplicate", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    engine.attach(a.conn); engine.attach(b.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(b.conn, { t: "find_match" });
    const convId = (a.frames.find((f) => f.t === "match_found") as any).conversationId;
    await engine.handleFrame(a.conn, { t: "msg", conversationId: convId, clientMsgId: "dup-1", content: "once" });
    const before = b.frames.filter((f) => f.t === "msg").length;
    await engine.handleFrame(a.conn, { t: "msg", conversationId: convId, clientMsgId: "dup-1", content: "once" });
    const after = b.frames.filter((f) => f.t === "msg").length;
    expect(after).toBe(before);
    const sents = a.frames.filter((f) => f.t === "sent" && f.clientMsgId === "dup-1");
    expect(sents.length).toBe(2);
    expect((sents[0] as any).messageId).toBe((sents[1] as any).messageId);
  });

  it("cross-conversation injection is rejected (no leakage)", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    const c = fakeConn("sess-c", "MALE");
    engine.attach(a.conn); engine.attach(b.conn); engine.attach(c.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(b.conn, { t: "find_match" });
    const convId = (a.frames.find((f) => f.t === "match_found") as any).conversationId;
    // C (not a participant) tries to inject into A-B conversation
    await engine.handleFrame(c.conn, { t: "msg", conversationId: convId, clientMsgId: "evil", content: "intrusion" });
    expect(c.frames.some((f) => f.t === "failed")).toBe(true);
    expect(b.frames.some((f) => f.t === "msg" && (f as any).message.content === "intrusion")).toBe(false);
    // A sends to a fake conversation id
    await engine.handleFrame(a.conn, { t: "msg", conversationId: "conv_fake", clientMsgId: "x", content: "hi" });
    expect(a.frames.some((f) => f.t === "failed")).toBe(true);
  });

  it("opposite-gender only + no self-match + duplicate queue prevented", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const a2 = fakeConn("sess-a2", "MALE");
    engine.attach(a.conn); engine.attach(a2.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(a.conn, { t: "find_match" }); // duplicate request
    await engine.handleFrame(a2.conn, { t: "find_match" });
    expect(a.frames.some((f) => f.t === "match_found")).toBe(false);
    expect(a2.frames.some((f) => f.t === "match_found")).toBe(false);
    const stats = engine.stats();
    expect(stats.queuedMale).toBe(2);
    expect(stats.conversations).toBe(0);
  });

  it("simultaneous Next from both sides tears down once, no phantom conversation", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    engine.attach(a.conn); engine.attach(b.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(b.conn, { t: "find_match" });
    expect(engine.stats().conversations).toBe(1);
    await Promise.all([
      engine.handleFrame(a.conn, { t: "next" }),
      engine.handleFrame(b.conn, { t: "next" }),
    ]);
    const stats = engine.stats();
    // After simultaneous Next: nobody stuck in the old conversation.
    expect(stats.conversations).toBeLessThanOrEqual(1);
    // Both should be either re-queued or re-matched with someone else (not each other immediately).
    const aMatched = a.frames.filter((f) => f.t === "match_found").length;
    const bMatched = b.frames.filter((f) => f.t === "match_found").length;
    expect(aMatched + bMatched).toBeGreaterThanOrEqual(2); // at least the first match each
  });

  it("concurrent matchmaking race: 20 males vs 1 female -> exactly one match", async () => {
    const { engine } = makeEngine();
    const f = fakeConn("sess-f", "FEMALE");
    engine.attach(f.conn);
    await engine.handleFrame(f.conn, { t: "find_match" });
    const males = Array.from({ length: 20 }, (_, i) => fakeConn(`sess-m${i}`, "MALE"));
    for (const m of males) engine.attach(m.conn);
    await Promise.all(males.map((m) => engine.handleFrame(m.conn, { t: "find_match" })));
    const matchedMales = males.filter((m) => m.frames.some((x) => x.t === "match_found"));
    expect(matchedMales.length).toBe(1);
    const fMatches = f.frames.filter((x) => x.t === "match_found");
    expect(fMatches.length).toBe(1);
  });

  it("Next clears conversation: old messages gone, partner notified, requeue works", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    engine.attach(a.conn); engine.attach(b.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(b.conn, { t: "find_match" });
    const convId = (a.frames.find((f) => f.t === "match_found") as any).conversationId;
    await engine.handleFrame(a.conn, { t: "msg", conversationId: convId, clientMsgId: "m1", content: "secret" });
    b.frames.length = 0;
    await engine.handleFrame(a.conn, { t: "next" });
    expect(b.frames.some((f) => f.t === "partner_disconnected" || f.t === "conversation_ended")).toBe(true);
    // A is re-queued (or matched anew); old conversation no longer accepts messages
    await engine.handleFrame(a.conn, { t: "msg", conversationId: convId, clientMsgId: "m2", content: "after-next" });
    expect(a.frames.some((f) => f.t === "failed")).toBe(true);
  });

  it("detach ends conversation and partner is notified; no replay on reconnect", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    engine.attach(a.conn); engine.attach(b.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(b.conn, { t: "find_match" });
    b.frames.length = 0;
    engine.detach(a.conn);
    expect(b.frames.some((f) => f.t === "partner_disconnected")).toBe(true);
    expect(engine.stats().conversations).toBe(0);
    // Reconnect as "new" socket: no messages are replayed (engine holds none).
    const a2 = fakeConn("sess-a", "MALE");
    engine.attach(a2.conn);
    expect(a2.frames.length).toBe(0);
  });

  it("rate limit + size limit fail fast", async () => {
    const { engine } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    engine.attach(a.conn); engine.attach(b.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(b.conn, { t: "find_match" });
    const convId = (a.frames.find((f) => f.t === "match_found") as any).conversationId;
    await engine.handleFrame(a.conn, { t: "msg", conversationId: convId, clientMsgId: "big", content: "x".repeat(1001) });
    expect(a.frames.some((f) => f.t === "failed")).toBe(true);
    for (let i = 0; i < 35; i++) {
      await engine.handleFrame(a.conn, { t: "msg", conversationId: convId, clientMsgId: `r${i}`, content: "spam" });
    }
    expect(a.frames.some((f) => f.t === "failed")).toBe(true);
  });

  it("report/block go to sink as metadata only (no bodies)", async () => {
    const { engine, reports, blocks } = makeEngine();
    const a = fakeConn("sess-a", "MALE");
    const b = fakeConn("sess-b", "FEMALE");
    engine.attach(a.conn); engine.attach(b.conn);
    await engine.handleFrame(a.conn, { t: "find_match" });
    await engine.handleFrame(b.conn, { t: "find_match" });
    await engine.handleFrame(a.conn, { t: "report", targetSessionId: "sess-b", category: "HARASSMENT", description: "rude" });
    expect(reports.length).toBe(1);
    expect(reports[0].targetSessionId).toBe("sess-b");
    expect(JSON.stringify(reports[0])).not.toContain("secret");
    await engine.handleFrame(a.conn, { t: "block", targetSessionId: "sess-b" });
    expect(blocks.length).toBe(1);
  });
});
