#!/usr/bin/env node
/**
 * TwoSides load-test harness.
 *
 * Runs one k6 profile at a time against a running server and writes a
 * per-level Markdown report into tests/load/results/<profile>.md.
 *
 * Usage:
 *   node tests/load/harness.mjs --profile 100
 *   node tests/load/harness.mjs --profile 5000 --base http://server:4000
 *   node tests/load/harness.mjs --all-local     (100/500/1000 only — laptop-safe)
 *
 * High profiles (5000+) MUST run against production-equivalent, multi-instance
 * infrastructure with distributed generators. This harness refuses to run
 * 10000/20000 locally unless LOCAL_HIGH_SCALE=1 is explicitly set (and even
 * then results are labelled "local, non-production").
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = join(__dirname, "results");
mkdirSync(RESULTS_DIR, { recursive: true });

const PROFILES = {
  "100": { vus: 100, genderMalePct: 50 },
  "500": { vus: 500, genderMalePct: 50 },
  "1000": { vus: 1000, genderMalePct: 50 },
  "5000": { vus: 5000, genderMalePct: 50 },
  "10000": { vus: 10000, genderMalePct: 50 },
  "20000": { vus: 20000, genderMalePct: 50 },
  endurance: { vus: 2000, genderMalePct: 50 },
};
const LOCAL_OK = new Set(["100", "500", "1000", "endurance"]);

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { base: process.env.BASE_URL || "http://127.0.0.1:4000", profiles: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--profile") out.profiles.push(args[++i]);
    else if (args[i] === "--base") out.base = args[++i];
    else if (args[i] === "--all-local") out.profiles.push("100", "500", "1000");
    else if (args[i] === "--imbalance") out.imbalance = true;
  }
  if (!out.profiles.length) out.profiles = ["100"];
  return out;
}

function runProfile(profile, base, opts = {}) {
  const isLocal = base.includes("127.0.0.1") || base.includes("localhost");
  if (!LOCAL_OK.has(profile) && isLocal && process.env.LOCAL_HIGH_SCALE !== "1") {
    const md = `# Benchmark — ${profile} concurrent users (NOT RUN)\n\n`
      + `Status: **skipped — requires distributed/production infrastructure.**\n\n`
      + `Profile ${profile} was not executed locally. Running it on a developer laptop would not be a valid production benchmark. `
      + `Provision production-equivalent backend replicas + distributed k6 generators (k6 Cloud or multiple hosts), then re-run:\n\n`
      + `\`\`\`bash\nnode tests/load/harness.mjs --profile ${profile} --base http://<staging-host>:4000\n\`\`\`\n\n`
      + `See docs/load-testing.md for acceptance criteria and required topology.\n`;
    writeFileSync(join(RESULTS_DIR, `${profile}.md`), md);
    console.log(`⏭️  ${profile}: skipped (needs distributed infra)`);
    return { profile, ran: false };
  }

  const jsonOut = join(RESULTS_DIR, `${profile}.json`);
  const malePct = opts.imbalance ? 90 : PROFILES[profile].genderMalePct;
  console.log(`▶️  Running profile ${profile} (VUs=${PROFILES[profile].vus}, male=${malePct}%) against ${base} ...`);
  const env = { ...process.env, PROFILE: profile, BASE_URL: base, GENDER_MALE_PCT: String(malePct) };
  const result = spawnSync("k6", ["run", "--out", `json=${jsonOut}`, join(__dirname, "k6-load-test.js")], {
    env,
    stdio: "inherit",
  });
  const exitCode = result.status ?? 1;

  let summary = "(no metrics parsed)";
  if (existsSync(jsonOut)) {
    try {
      const lines = readFileSync(jsonOut, "utf8").trim().split("\n").filter(Boolean);
      const byMetric = {};
      for (const line of lines) {
        const row = JSON.parse(line);
        if (row.type !== "Point" || !row.metric) continue;
        (byMetric[row.metric] ??= []).push(row.data?.value ?? row.data?.count ?? 0);
      }
      const pick = (name) => {
        const vals = byMetric[name];
        if (!vals?.length) return "n/a";
        const sorted = [...vals].sort((a, b) => a - b);
        const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
        return `n=${vals.length} p95=${p95.toFixed(1)}`;
      };
      summary = [
        `- ws_connecting: ${pick("ws_connecting")}`,
        `- match_latency (ms): ${pick("match_latency")}`,
        `- message_latency (ms): ${pick("message_latency")}`,
        `- http_req_duration session (ms): ${pick("http_req_duration")}`,
      ].join("\n");
    } catch (e) {
      summary = `(parse error: ${e.message})`;
    }
  }

  const label = isLocal ? "local run (non-production)" : "staging/production run";
  const md = [
    `# Benchmark — ${profile} concurrent users`,
    "",
    `- Ran: ${new Date().toISOString()} (${label})`,
    `- Base URL: ${base}`,
    `- Exit code: ${exitCode} (0 = thresholds passed)`,
    `- Gender split: ${malePct}% male`,
    "",
    "## Metrics",
    summary,
    "",
    "Raw k6 JSON: `" + `${profile}.json` + "`",
    "",
  ].join("\n");
  writeFileSync(join(RESULTS_DIR, `${profile}.md`), md);
  console.log(`✅ ${profile}: report written (exit ${exitCode})`);
  return { profile, ran: true, exitCode };
}

const args = parseArgs();
for (const profile of args.profiles) {
  if (!PROFILES[profile]) {
    console.error(`Unknown profile "${profile}". Valid: ${Object.keys(PROFILES).join(", ")}`);
    process.exit(2);
  }
  runProfile(profile, args.base, { imbalance: args.imbalance });
}
