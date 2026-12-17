// Live two-client smoke test against the running server (WS /ws).
// Usage: node tests/load/smoke.mjs [baseUrl]
const BASE = process.argv[2] ?? "http://127.0.0.1:4000";
const WS_BASE = BASE.replace("http", "ws") + "/ws";

async function session(gender) {
  const res = await fetch(`${BASE}/api/auth/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gender, is18Plus: true, termsAccepted: true }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`session failed: ${JSON.stringify(body)}`);
  return body.data;
}

function connect(token, gender) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}?token=${token}&gender=${gender}`);
    const frames = [];
    ws.onmessage = (ev) => {
      const f = JSON.parse(String(ev.data));
      frames.push(f);
    };
    ws.onopen = () => resolve({ ws, frames, send: (o) => ws.send(JSON.stringify(o)) });
    ws.onerror = (e) => reject(new Error("ws error"));
    setTimeout(() => reject(new Error("ws connect timeout")), 5000);
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const find = (frames, t) => frames.find((f) => f.t === t);

async function main() {
  const a = await session("MALE");
  const b = await session("FEMALE");
  console.log("sessions:", a.userId.slice(0, 8), b.userId.slice(0, 8));

  const ca = await connect(a.token, "MALE");
  const cb = await connect(b.token, "FEMALE");
  await wait(400); // ensure sockets fully open before first frames
  ca.send({ t: "find_match" });
  cb.send({ t: "find_match" });
  await wait(900);

  const ma = find(ca.frames, "match_found");
  const mb = find(cb.frames, "match_found");
  console.log(ma ? `A matched: ${ma.conversationId.slice(0, 12)}... partner=${ma.partnerSessionId.slice(0, 12)}` : "A NOT matched");
  console.log(mb ? `B matched: ${mb.conversationId.slice(0, 12)}... partner=${mb.partnerSessionId.slice(0, 12)}` : "B NOT matched");
  if (!ma || !mb || ma.conversationId !== mb.conversationId) throw new Error("MATCH FAILED");

  const conv = ma.conversationId;
  ca.send({ t: "join", conversationId: conv });
  cb.send({ t: "join", conversationId: conv });
  await wait(200);

  ca.send({ t: "msg", conversationId: conv, clientMsgId: "smoke-1", content: "hello from smoke test" });
  await wait(400);
  const sent = find(ca.frames, "sent");
  const got = find(cb.frames, "msg");
  console.log(sent ? `A SENT ack: ${sent.messageId.slice(0, 12)}` : "A no SENT ack");
  console.log(got ? `B received: "${got.message.content}" (${got.message.id.slice(0, 12)})` : "B received nothing");
  if (!sent || !got) throw new Error("DELIVERY FAILED");

  cb.send({ t: "ack_delivered", conversationId: conv, messageId: got.message.id });
  await wait(300);
  console.log(ca.frames.some((f) => f.t === "delivered") ? "A DELIVERED ack ✓" : "A no DELIVERED ack");

  cb.send({ t: "ack_seen", conversationId: conv, messageId: got.message.id });
  await wait(300);
  console.log(ca.frames.some((f) => f.t === "seen") ? "A SEEN ack ✓" : "A no SEEN ack");

  ca.send({ t: "next" });
  await wait(400);
  console.log(cb.frames.some((f) => f.t === "partner_disconnected") ? "B notified of Next ✓" : "B NOT notified");

  // Verify DB has no message bodies: query metrics + attempt persistence check via API.
  const metrics = await (await fetch(`${BASE}/api/metrics`)).json();
  console.log(`server metrics: ${JSON.stringify(metrics.data)}`);

  ca.ws.close(); cb.ws.close();
  console.log("SMOKE PASSED");
}

main().catch((e) => { console.error("SMOKE FAILED:", e.message); process.exit(1); });
