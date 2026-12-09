/** Copy-paste setup snippets per platform. Apps use the official Sentry SDKs with a BeeLogs DSN. */

export interface Snippet {
  id: string;
  label: string;
  install: string;
  code: string;
  lang: string;
}

export function dsnFor(publicUrl: string, publicKey: string, projectId: number): string {
  const u = new URL(publicUrl);
  return `${u.protocol}//${publicKey}@${u.host}/${projectId}`;
}

export function snippetsFor(dsn: string, publicUrl: string, publicKey: string): Snippet[] {
  const base = publicUrl.replace(/\/+$/, "");
  return [
    {
      id: "browser",
      label: "Browser",
      lang: "js",
      install: "npm install @sentry/browser",
      code: `import * as Sentry from "@sentry/browser";

Sentry.init({
  dsn: "${dsn}",
  environment: "production",
  release: import.meta.env?.VITE_RELEASE,
  enableLogs: true,
});

// Errors are captured automatically. Logs:
Sentry.logger.info("checkout started", { cartId: 42 });`,
    },
    {
      id: "react",
      label: "React",
      lang: "tsx",
      install: "npm install @sentry/react",
      code: `// main.tsx — before createRoot()
import * as Sentry from "@sentry/react";

Sentry.init({
  dsn: "${dsn}",
  environment: import.meta.env.MODE,
  enableLogs: true,
});

// React 19: capture render errors
const root = createRoot(document.getElementById("root")!, {
  onUncaughtError: Sentry.reactErrorHandler(),
  onCaughtError: Sentry.reactErrorHandler(),
});`,
    },
    {
      id: "nextjs",
      label: "Next.js",
      lang: "ts",
      install: "npm install @sentry/nextjs",
      code: `// instrumentation-client.ts, sentry.server.config.ts and sentry.edge.config.ts
import * as Sentry from "@sentry/nextjs";

Sentry.init({
  dsn: "${dsn}",
  environment: process.env.NODE_ENV,
  enableLogs: true,
});

// instrumentation.ts
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./sentry.server.config");
  if (process.env.NEXT_RUNTIME === "edge") await import("./sentry.edge.config");
}
export { captureRequestError as onRequestError } from "@sentry/nextjs";

// next.config.ts: export default withSentryConfig(nextConfig, { silent: true, sourcemaps: { disable: true } });`,
    },
    {
      id: "node",
      label: "Node",
      lang: "js",
      install: "npm install @sentry/node",
      code: `// instrument.mjs — load first: node --import ./instrument.mjs app.mjs
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: "${dsn}",
  environment: process.env.NODE_ENV ?? "production",
  release: process.env.RELEASE,
  enableLogs: true,
  // Forward console.warn/error to BeeLogs logs as well:
  integrations: [Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })],
});

Sentry.logger.info("worker started", { queue: "emails" });`,
    },
    {
      id: "python",
      label: "Python",
      lang: "python",
      install: "pip install --upgrade sentry-sdk",
      code: `import logging
import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration

sentry_sdk.init(
    dsn="${dsn}",
    environment="production",
    # sentry-sdk 3.x: stdlib logging (INFO+) is sent as logs. On 2.x use enable_logs=True instead.
    integrations=[LoggingIntegration()],
)

logging.getLogger(__name__).warning("cache miss for %s", "user:42")
sentry_sdk.logger.info("job finished", attributes={"job": "nightly"})`,
    },
    {
      id: "cloudflare",
      label: "Cloudflare Workers",
      lang: "ts",
      install: "npm install @sentry/cloudflare   # needs compatibility_flags: [\"nodejs_als\"] or [\"nodejs_compat\"]",
      code: `import * as Sentry from "@sentry/cloudflare";

// One options callback for the Worker and its Durable Objects.
const sentry = (env: Env) => ({
  dsn: "${dsn}",
  environment: "production",
  enableLogs: true,
  // Every console.* call becomes a BeeLogs log line:
  integrations: [Sentry.consoleLoggingIntegration({ levels: ["log", "info", "warn", "error"] })],
});

// Wraps fetch, scheduled (cron) and queue handlers. A Hono app works too: Sentry.withSentry(sentry, app)
export default Sentry.withSentry(sentry, {
  async fetch(request, env, ctx) {
    return new Response("ok");
  },
} satisfies ExportedHandler<Env>);

// Durable Objects: export const MyObject = Sentry.instrumentDurableObjectWithSentry(sentry, MyObjectBase);
// Hono turns route errors into 500s before Sentry sees them, so report them in onError:
// app.onError((err, c) => { Sentry.captureException(err); return c.text("Internal error", 500); });`,
    },
    {
      id: "otlp",
      label: "OTLP / Vector",
      lang: "toml",
      install: "# any OTLP/HTTP logs exporter (protobuf or JSON)",
      code: `# Endpoint: ${base}/v1/logs   Header: Authorization: Bearer ${publicKey}
# Vector (vector.toml):
[sinks.beelogs]
type = "opentelemetry"
inputs = ["docker_logs"]
protocol.type = "http"
protocol.uri = "${base}/v1/logs"
protocol.method = "post"
protocol.encoding.codec = "json"
protocol.request.headers.Authorization = "Bearer ${publicKey}"
protocol.request.headers.content-type = "application/json"`,
    },
  ];
}
