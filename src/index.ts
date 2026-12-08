import { Hono } from "hono";
import { api } from "./api/routes";
import type { Env, IngestMessage } from "./env";
import { handleQueue } from "./ingest/consumer";
import { CORS_HEADERS, handleOtlpLogs, handleSentryIngest } from "./ingest/http";
import { handleMcp } from "./mcp/server";
import { runRetention } from "./retention";

export { ProjectLimiter } from "./limiter";

const app = new Hono<{ Bindings: Env }>({ strict: false });

// ---- Sentry ingest (trailing slash optional). CORS preflight for browser SDKs.
for (const kind of ["envelope", "store"] as const) {
  app.options(`/api/:projectId{[0-9]+}/${kind}/`, (c) => c.body(null, 204, CORS_HEADERS));
  app.options(`/api/:projectId{[0-9]+}/${kind}`, (c) => c.body(null, 204, CORS_HEADERS));
  app.post(`/api/:projectId{[0-9]+}/${kind}/`, (c) => handleSentryIngest(c, kind));
  app.post(`/api/:projectId{[0-9]+}/${kind}`, (c) => handleSentryIngest(c, kind));
}

// ---- OTLP logs
app.post("/v1/logs", handleOtlpLogs);

// ---- MCP
app.all("/mcp", handleMcp);

app.get("/health", (c) => c.json({ ok: true }));

app.route("/", api);

// Everything else is the dashboard (static assets with SPA fallback).
app.all("*", async (c) => {
  if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/v1/")) return c.json({ error: "not found" }, 404);
  if (!c.env.ASSETS) return c.text("BeeLogs", 200);
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  console.error("unhandled error", err);
  return c.json({ error: "internal error" }, 500);
});

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<IngestMessage>, env: Env) {
    await handleQueue(batch, env);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      runRetention(env).then(
        (r) => console.log(JSON.stringify({ event: "retention", ...r })),
        (err) => console.error("retention failed", err),
      ),
    );
  },
} satisfies ExportedHandler<Env, IngestMessage>;
