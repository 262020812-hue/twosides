// TwoSides zero-persistence k6 scenario (raw WebSocket, JSON frames).
// VU: POST /api/auth/session -> WS /ws?token&gender -> find_match -> chat
// with SENT/DELIVERED/SEEN acks -> occasional Next -> disconnect.
// Server stores NOTHING: messages exist only in RAM in transit.
import http from "k6/http";
import ws from "k6/ws";
import { check, sleep } from "k6";
import { Trend, Rate, Counter } from "k6/metrics";

const PROFILE = __ENV.PROFILE || "100";
const BASE = __ENV.BASE_URL || "http://127.0.0.1:4000";
const MALE_PCT = parseInt(__ENV.GENDER_MALE_PCT || "50", 10);

const PROFILES = {
  "100": { vus: 100, duration: "45s" },
  "500": { vus: 500, duration: "60s" },
  "1000": { vus: 1000, duration: "90s" },
  "5000": { vus: 5000, duration: "3m" },
  "10000": { vus: 10000, duration: "5m" },
  "20000": { vus: 20000, duration: "10m" },
  endurance: { vus: 2000, duration: "30m" },
};
const p = PROFILES[PROFILE] || PROFILES["100"];

export const options = {
  scenarios: {
    ramp: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "10s", target: Math.floor(p.vus * 0.5) },
        { duration: "20s", target: p.vus },
        { duration: p.duration, target: p.vus },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "10s",
    },
  },
  thresholds: {
    checks: ["rate>0.95"],
    "http_req_duration{type:session}": ["p(95)<800"],
    ws_connecting: ["p(95)<3000"],
    match_latency: ["p(95)<8000"],
    message_latency: ["p(95)<800"],
    ack_latency: ["p(95)<800"],
    error_rate: ["rate<0.05"],
  },
};

const matchLatency = new Trend("match_latency", true);
const messageLatency = new Trend("message_latency", true);
const ackLatency = new Trend("ack_latency", true);
const errorRate = new Rate("error_rate");
const matchedCount = new Counter("matched");
const messagesSent = new Counter("messages_sent");
const nextCount = new Counter("next_ops");
const deliveredAcks = new Counter("delivered_acks");
const seenAcks = new Counter("seen_acks");

function pickGender() {
  return Math.random() * 100 < MALE_PCT ? "MALE" : "FEMALE";
}

export function setup() {
  const res = http.get(`${BASE}/health`);
  if (res.status !== 200) throw new Error(`health check failed: ${res.status}`);
  return { base: BASE };
}

export default function (data) {
  const gender = pickGender();
  const sessionRes = http.post(
    `${data.base}/api/auth/session`,
    JSON.stringify({ gender, is18Plus: true, termsAccepted: true }),
    { headers: { "Content-Type": "application/json" }, tags: { type: "session" } }
  );
  const sessionOk = check(sessionRes, { "session 201": (r) => r.status === 201 });
  errorRate.add(sessionOk ? 0 : 1);
  if (!sessionOk) { sleep(1); return; }

  let token = "";
  try { token = JSON.parse(sessionRes.body).data.token; } catch (e) { /* ignore */ }
  if (!token) { errorRate.add(1); return; }

  const wsUrl = `${data.base.replace("http", "ws")}/ws?token=${token}&gender=${gender}`;
  const queuedAt = Date.now();
  let matchedAt = 0;
  let conversationId = null;
  let msgSentAt = 0;
  let didNext = false;
  let sentCount = 0;

  const res = ws.connect(wsUrl, {}, function (socket) {
    let opened = false;
    socket.on("open", () => {
      opened = true;
      socket.send(JSON.stringify({ t: "find_match" }));
    });
    socket.on("message", (raw) => {
      let frame;
      try { frame = JSON.parse(String(raw)); } catch (e) { return; }
      if (frame.t === "match_found") {
        if (!matchedAt) {
          matchedAt = Date.now();
          matchLatency.add(matchedAt - queuedAt);
          matchedCount.add(1);
        }
        conversationId = frame.conversationId;
        socket.send(JSON.stringify({ t: "join", conversationId }));
        // realistic chat: 1-3 messages, then ack partner messages as seen
        const n = 1 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++) {
          msgSentAt = Date.now();
          socket.send(JSON.stringify({
            t: "msg", conversationId,
            clientMsgId: `k6_${__VU}_${Date.now()}_${i}`,
            content: "hello from k6",
          }));
          messagesSent.add(1);
          sentCount++;
        }
      } else if (frame.t === "msg" && frame.message) {
        // recipient: ack delivered, then seen
        if (msgSentAt) messageLatency.add(Date.now() - msgSentAt);
        socket.send(JSON.stringify({ t: "ack_delivered", conversationId: frame.message.conversationId, messageId: frame.message.id }));
        socket.send(JSON.stringify({ t: "ack_seen", conversationId: frame.message.conversationId, messageId: frame.message.id }));
      } else if (frame.t === "delivered") {
        deliveredAcks.add(1);
        if (msgSentAt) ackLatency.add(Date.now() - msgSentAt);
      } else if (frame.t === "seen") {
        seenAcks.add(1);
      } else if (frame.t === "partner_disconnected") {
        if (!didNext && Math.random() < 0.15) {
          didNext = true;
          nextCount.add(1);
          socket.send(JSON.stringify({ t: "next" }));
        }
      }
    });
    socket.on("error", () => { errorRate.add(1); });
    void opened;
    socket.setTimeout(() => {
      if (conversationId && Math.random() < 0.3) {
        nextCount.add(1);
        socket.send(JSON.stringify({ t: "next" }));
      }
      socket.close();
    }, 8000 + Math.random() * 8000);
  });

  const wsOk = check(res, { "ws handshake 101": (r) => r && r.status === 101 });
  errorRate.add(wsOk ? 0 : 1);
  sleep(1);
}
