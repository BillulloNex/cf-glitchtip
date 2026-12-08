#!/usr/bin/env node
/**
 * BeeLogs end-to-end check with the real Sentry SDKs against a deployed instance.
 *
 *   node e2e/run.mjs [--base https://logs.beenex.company] [--limiter] [--cleanup]
 *
 * Uses (or creates) the project "e2e-test". Reads the admin token from ~/.config/beelogs/admin-token.
 * Requires: npm install (in e2e/), uv (for the Python SDK), Google Chrome (Playwright channel "chrome").
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const BASE = opt("--base", process.env.BEELOGS_URL ?? "https://logs.beenex.company").replace(/\/$/, "");
const TOKEN = (process.env.BEELOGS_TOKEN ?? readFileSync(join(homedir(), ".config/beelogs/admin-token"), "utf8")).trim();
const RUN = `r${Date.now().toString(36)}`;
const results = [];

const api = async (path, init = {}) => {
  const r = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${r.status} ${JSON.stringify(body)}`);
  return body;
};

let rpcId = 0;
const mcp = async (name, args = {}) => {
  const r = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`mcp ${name}: ${j.error.message}`);
  return j.result.content[0].text;
};

const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(name, fn, timeoutMs = 90_000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await fn().catch((e) => `error: ${e.message}`);
    if (last === true) return true;
    await sleep(3000);
  }
  check(name, false, `timed out; last: ${String(last).slice(0, 300)}`);
  return false;
}

// ---------------------------------------------------------------- project

const { projects } = await api("/api/v1/projects");
let project = projects.find((p) => p.name === "e2e-test");
if (!project) project = (await api("/api/v1/projects", { method: "POST", body: JSON.stringify({ name: "e2e-test", platform: "node" }) })).project;
// Generous limits for the SDK part.
await api(`/api/v1/projects/${project.id}`, { method: "PATCH", body: JSON.stringify({ rateLimitPerMin: 1000, dailyQuotaItems: 200000, active: true }) });
await api(`/api/v1/projects/${project.id}/reset-quota`, { method: "POST" });
const DSN = project.dsn;
console.log(`base=${BASE} project=${project.name}#${project.id} run=${RUN}\n`);

// ---------------------------------------------------------------- 1. @sentry/node

const nodeOut = execFileSync("node", [join(here, "node-sdk.mjs")], { env: { ...process.env, DSN, RUN }, encoding: "utf8" });
check("@sentry/node sent and flushed", nodeOut.includes('"flushed":true'), nodeOut.trim());

// ---------------------------------------------------------------- 2. Python sentry-sdk

try {
  const pyOut = execFileSync("uv", ["run", "--quiet", "--refresh-package", "sentry-sdk", "--with", "sentry-sdk>=2.40", "python", join(here, "python_sdk.py")], {
    env: { ...process.env, DSN, RUN },
    encoding: "utf8",
  });
  check("python sentry-sdk sent", pyOut.includes('"sdk": "python"'), pyOut.trim());
} catch (err) {
  check("python sentry-sdk sent", false, String(err.message).slice(0, 300));
}

// ---------------------------------------------------------------- 3. Browser (@sentry/browser in headless Chrome)

const bundle = await build({ entryPoints: [join(here, "browser-app.js")], bundle: true, write: false, format: "iife", minify: true });
const appJs = bundle.outputFiles[0].text;
const ORIGIN = "https://e2e-app.example.test";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const ingest = [];
page.on("response", (r) => {
  if (r.url().startsWith(BASE)) ingest.push({ url: r.url(), status: r.status(), acao: r.headers()["access-control-allow-origin"] });
});
const consoleErrors = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
await page.route(`${ORIGIN}/**`, (route) =>
  route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html><body><button id="buy">Buy</button>
<script>window.__E2E__ = ${JSON.stringify({ dsn: DSN, run: RUN })};</script>
<script>${appJs}</script></body></html>`,
  }),
);
await page.goto(`${ORIGIN}/shop`);
await page.click("#buy");
await sleep(1500);
await page.evaluate(() => window.e2eFlush());
await sleep(1500);
await browser.close();
const envelopes = ingest.filter((r) => r.url.includes("/envelope/"));
check(
  "browser: cross-origin envelopes accepted (CORS + ?sentry_key)",
  envelopes.length > 0 && envelopes.every((r) => r.status === 200 && r.acao === "*") && envelopes.every((r) => r.url.includes("sentry_key=")),
  `${envelopes.length} envelope requests, statuses ${[...new Set(envelopes.map((r) => r.status))].join(",")}`,
);
const corsErrors = consoleErrors.filter((t) => /CORS|blocked/i.test(t));
check("browser: no CORS errors in console", corsErrors.length === 0, corsErrors.join(" | ").slice(0, 300));

// ---------------------------------------------------------------- verify through MCP

const expectations = [
  { name: "node exception -> issue", tool: "list_issues", args: { project: "e2e-test", query: "reading 'card'", since: "10m" }, match: /TypeError: Cannot read properties of undefined \(reading 'card'\)/ },
  { name: "node message -> issue", tool: "list_issues", args: { project: "e2e-test", query: `e2e node message ${RUN}` }, match: new RegExp(`e2e node message ${RUN}`) },
  { name: "node Sentry.logger logs", tool: "search_logs", args: { project: "e2e-test", query: `e2e node log ${RUN}` }, match: new RegExp(`e2e node log error ${RUN}[\\s\\S]*|e2e node log info ${RUN}`), count: 2 },
  { name: "python exception -> issue", tool: "list_issues", args: { project: "e2e-test", query: `not-a-number-${RUN}` }, match: /ValueError/ },
  { name: "python logging -> logs", tool: "search_logs", args: { project: "e2e-test", query: `e2e python log ${RUN}` }, match: new RegExp(`e2e python log warning ${RUN}`), count: 2 },
  { name: "browser uncaught error -> issue", tool: "list_issues", args: { project: "e2e-test", query: "TypeError", since: "10m" }, match: /Cannot read properties of undefined \(reading 'items'\)/ },
  { name: "browser Sentry.logger logs", tool: "search_logs", args: { project: "e2e-test", query: `e2e browser log ${RUN}` }, match: new RegExp(`e2e browser log`), count: 2 },
];

for (const e of expectations) {
  let lastText = "";
  const ok = await waitFor(e.name, async () => {
    lastText = await mcp(e.tool, e.args);
    if (!e.match.test(lastText)) return lastText;
    if (e.count) {
      const lines = lastText.split("\n").filter((l) => l.includes(RUN)).length;
      if (lines < e.count) return `only ${lines} lines`;
    }
    return true;
  });
  if (ok) check(e.name, true, lastText.split("\n").find((l) => l.includes(RUN) || e.match.test(l))?.trim().slice(0, 160));
}

// Stack trace + breadcrumbs via get_issue.
const nodeIssues = await mcp("list_issues", { project: "e2e-test", query: "reading 'card'" });
const nodeIssueId = /^([0-9a-f]{16})/m.exec(nodeIssues)?.[1];
if (nodeIssueId) {
  const detail = await mcp("get_issue", { id: nodeIssueId });
  check("get_issue shows in-app stack frame", /at chargeCard \(.*node-sdk\.mjs:\d+/.test(detail), detail.split("\n").find((l) => l.includes("chargeCard"))?.trim());
  check("get_issue shows breadcrumbs", detail.includes(`opened cart for run`), "");
} else check("get_issue shows in-app stack frame", false, "node issue not found");

const ov = await mcp("overview", { since: "1h" });
check("overview lists e2e-test", /e2e-test \(id \d+\): events=\d+/.test(ov), ov.split("\n").find((l) => l.includes("e2e-test"))?.trim());

// ---------------------------------------------------------------- limiter

if (flag("--limiter")) {
  await api(`/api/v1/projects/${project.id}`, { method: "PATCH", body: JSON.stringify({ rateLimitPerMin: 30 }) });
  await api(`/api/v1/projects/${project.id}/reset-quota`, { method: "POST" });
  await sleep(2000);
  const key = project.publicKey;
  // Oversized body -> 413 + counter.
  const big = "x".repeat(3 * 1024 * 1024);
  const r413 = await fetch(`${BASE}/api/${project.id}/envelope/?sentry_key=${key}`, { method: "POST", body: big });
  check("limiter: oversized envelope -> 413", r413.status === 413, `status ${r413.status}`);
  const body = `{}\n{"type":"event"}\n${JSON.stringify({ message: `limiter blast ${RUN}`, level: "info" })}\n`;
  const droppedNow = async () =>
    (await api(`/api/v1/overview?since=1h`)).projects.find((x) => x.name === "e2e-test")?.dropped?.["dropped_requests.rate_limited"] ?? 0;
  const baseline = await droppedNow();
  const statuses = [];
  let retryAfter = null;
  let rateHeader = null;
  for (let wave = 0; wave < 5; wave++) {
    const rs = await Promise.all(
      Array.from({ length: 20 }, () => fetch(`${BASE}/api/${project.id}/envelope/?sentry_key=${key}`, { method: "POST", body })),
    );
    for (const r of rs) {
      statuses.push(r.status);
      if (r.status === 429) {
        retryAfter ??= r.headers.get("retry-after");
        rateHeader ??= r.headers.get("x-sentry-rate-limits");
      }
    }
  }
  const ok200 = statuses.filter((s) => s === 200).length;
  const n429 = statuses.filter((s) => s === 429).length;
  check("limiter: blast of 100 -> 30 accepted, rest 429", ok200 === 30 && n429 === 70, `200=${ok200} 429=${n429} retry-after=${retryAfter} x-sentry-rate-limits=${rateHeader}`);
  await waitFor("limiter: drop counters visible", async () => {
    const delta = (await droppedNow()) - baseline;
    if (delta >= 70) {
      check("limiter: drop counters visible", true, `dropped_requests.rate_limited +${delta}`);
      return true;
    }
    return `dropped_requests.rate_limited +${delta}`;
  }, 60_000);
  await api(`/api/v1/projects/${project.id}`, { method: "PATCH", body: JSON.stringify({ rateLimitPerMin: 1000 }) });
}

if (flag("--cleanup")) {
  await api(`/api/v1/projects/${project.id}`, { method: "DELETE" });
  console.log("deleted project e2e-test and its data");
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed (run ${RUN})`);
process.exit(failed.length ? 1 : 0);
