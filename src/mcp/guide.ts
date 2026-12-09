/**
 * The agent manual served by the MCP `guide` tool. The short version is the server's `instructions`
 * (clients show it at connect and may truncate long text); this is the full one, by topic.
 */
import { intVar, publicUrl, type Env } from "../env";

export const GUIDE_TOPICS = ["start", "add_app", "check", "triage", "troubleshoot", "limits", "all"] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

export function instructions(env: Env): string {
  const url = publicUrl(env);
  return `BeeLogs collects errors and logs from Thomas's apps at ${url}. Apps send with the official Sentry SDKs (or OTLP for logs).
- What's broken: overview, then list_issues -> get_issue (stack trace, breadcrumbs) and search_logs for the logs around it.
- After a fix is deployed: set_issue_status(ids, "resolved"). A resolved issue that happens again reopens as a regression. "ignored" is for noise you won't fix.
- Add an app: read guide("add_app") first. Then list_projects (reuse an existing project), create_project(name, platform) or get_project(project, platform) for the DSN and setup snippet, install the Sentry SDK, trigger a test error and confirm with list_issues(project, since: "10m").
- Data missing or rejected: get_project shows ingest on/off, usage and drop reasons; update_project changes limits, retention or pauses ingest.
- Full manual: guide(topic) with topics start, add_app, check, triage, troubleshoot, limits (or all).
Times accept "15m", "24h", "7d" or ISO timestamps. DSNs are public (send-only). The admin token this server uses is secret: never print or commit it.`;
}

function start(url: string): string {
  return `# BeeLogs for agents

BeeLogs (${url}) collects errors and logs from Thomas's apps. It speaks the Sentry ingest protocol, so apps use
the official Sentry SDKs with a BeeLogs DSN (no custom SDK). Container and service logs can also arrive over OTLP.

## Concepts
- project: one deployable app ("beehive", "shop-web" and "shop-api" are three projects). It has a numeric id,
  a lowercase name (a-z 0-9 . _ -), a platform, a DSN, limits and retention.
- DSN: https://<publicKey>@${new URL(url).host}/<projectId>. It only allows sending data, so it is safe in
  browser bundles and config files. It is not the admin token this MCP server uses; that one is secret.
- issue (an "error" in the dashboard): events grouped by fingerprint (exception type + in-app stack frames,
  or the normalized message). Id = 16 hex chars. Status: unresolved (open), resolved, ignored. A resolved
  issue that happens again goes back to unresolved and is marked regressed. Ignored issues stay quiet.
- event: one occurrence of an issue, with the full payload: exception chain, stack frames with source lines,
  breadcrumbs, tags, request, user, runtime context, release, environment.
- log: one log line (Sentry logger, forwarded console output, Python logging, OTLP). Levels: trace, debug,
  info, warn, error, fatal. Logs have no status and cannot be resolved.
- Not stored: performance traces/transactions, spans, sessions, replays, profiles, attachments, metrics.
  Sending them is harmless: they are counted, dropped, and the SDK still gets 200.

## Tools
- overview(since): start here. Open-error count, new issues, regressions, per-project counts and drops, top issues.
- list_projects; get_project(project, platform?) = DSN, limits, usage, drops, setup snippet;
  create_project(name, platform); update_project(project, ...) = limits, retention, ingest on/off.
- list_issues(project?, status?, since?, sort?, query?) -> get_issue(id) -> list_events(issue_id) / get_event(id).
- search_logs(query?, project?, level?, since?, until?, trace_id?, limit?).
- set_issue_status(ids[], status): resolved | unresolved | ignored, many ids at once.
- guide(topic): this manual. Topics: ${GUIDE_TOPICS.join(", ")}.

## Dashboard (send Thomas links)
- ${url}/  open errors across projects + one row per project
- ${url}/projects/<name>  that project's errors and logs, filterable (time, level, status, text)
- ${url}/settings  projects, DSNs, setup snippets, limits, MCP setup

Time arguments: "15m", "2h", "24h", "7d", or an ISO timestamp.`;
}

function addApp(url: string): string {
  return `# Add an app to BeeLogs

## Steps
1. Pick the project name: the app's name, one project per deployable (a web front end and its API are two).
   Call list_projects first and reuse an existing project instead of creating a near-duplicate.
2. Get the DSN and snippet: create_project(name, platform) for a new app, get_project(project, platform) for an
   existing one. platform: browser | react | nextjs | node | python | cloudflare | otlp.
3. Install the SDK and add the snippet (platform notes below). For every platform:
   - Initialize once, as early as possible (before other app code), so startup errors are caught.
   - Set environment ("production", "staging", "development") and release (git sha or version) when the
     app has them. Both show on every error and make regressions per deploy obvious.
   - Turn logs on: enableLogs: true (JavaScript SDKs), LoggingIntegration() (Python sentry-sdk 3.x) or
     enable_logs=True (2.x).
   - Leave tracesSampleRate / traces_sample_rate unset. Tracing data is dropped anyway.
   - Read the DSN from config or an env var (SENTRY_DSN is conventional) where the app already uses env
     config; a literal DSN is fine for browser bundles and small apps.
   - Keep sendDefaultPii off (the default). Don't log tokens, passwords, cookies or whole request bodies.
4. Report errors the app catches itself. SDKs capture uncaught errors automatically, but code that catches an
   error and carries on hides it: try/catch blocks that return a message, framework error handlers that render
   a 500 page (Hono, Express, Next.js error boundaries), retry loops. There, call Sentry.captureException(error)
   (Python: sentry_sdk.capture_exception(e)) or log it at error level with the error object.
5. Ship it the way the repo ships (follow its AGENTS.md / CLAUDE.md), then verify (below).

## Platform notes
- Browser / React (Vite etc.): npm i @sentry/react (or @sentry/browser). Sentry.init in main.tsx before
  createRoot. React 19: createRoot(el, { onUncaughtError: Sentry.reactErrorHandler(), onCaughtError:
  Sentry.reactErrorHandler() }). Logs: Sentry.logger.info("msg", { attrs }). BeeLogs has no source map support,
  so minified browser stack traces stay minified and group per build.
- Next.js: npm i @sentry/nextjs. Sentry.init in instrumentation-client.ts, sentry.server.config.ts and
  sentry.edge.config.ts; instrumentation.ts imports the server/edge config in register() and exports
  onRequestError (captureRequestError). withSentryConfig is optional; if used, set sourcemaps: { disable: true }.
- Node: npm i @sentry/node. Put Sentry.init in instrument.mjs and start with node --import ./instrument.mjs
  app.mjs (CommonJS: require("./instrument") first). To turn console output into logs:
  integrations: [Sentry.consoleLoggingIntegration({ levels: ["log", "info", "warn", "error"] })]
  (the default snippet forwards only warn and error). Express: Sentry.setupExpressErrorHandler(app) after the
  routes (Fastify/Koa have setupFastifyErrorHandler / setupKoaErrorHandler). Scripts and CLIs that exit quickly
  must await Sentry.flush(2000) before exiting.
- Python: pip install -U sentry-sdk; sentry_sdk.init(dsn=..., environment=..., release=...) at startup.
  sentry-sdk 3.x sends stdlib logging INFO and above as logs with LoggingIntegration(); 2.x needs
  enable_logs=True. Django, Flask, FastAPI, Celery integrations switch on automatically. Short scripts:
  sentry_sdk.flush() before exit.
- Cloudflare Workers: npm i @sentry/cloudflare; wrangler compatibility_flags must include "nodejs_compat"
  (or "nodejs_als"). One options callback for everything:
    const sentry = (env) => ({ dsn: env.SENTRY_DSN, environment: "production", enableLogs: true,
      integrations: [Sentry.consoleLoggingIntegration({ levels: ["log", "info", "warn", "error"] })] });
    export default Sentry.withSentry(sentry, { fetch: app.fetch, scheduled, queue });  // or withSentry(sentry, honoApp)
    export const MyObject = Sentry.instrumentDurableObjectWithSentry(sentry, MyObjectBase);  // each Durable Object class
  Hono catches route errors before Sentry sees them: call Sentry.captureException(err) inside app.onError (and in
  each sub-app's onError). Set the DSN with wrangler secret put SENTRY_DSN or as a var.
- Containers, servers, anything that can ship OTLP logs: POST ${url}/v1/logs with
  Authorization: Bearer <DSN public key>, OTLP JSON or protobuf, gzip optional. get_project(project, "otlp")
  returns a Vector sink config. These arrive as logs only (no grouped errors).
- Other languages (Go, Ruby, PHP, Java, .NET, Rust, mobile): use that language's official Sentry SDK with the
  DSN. Errors work the same way. Logs work where the SDK supports Sentry logs; otherwise ship logs over OTLP.

## Verify
1. Trigger one test error and one log line in the deployed app (or a one-off script with the same DSN), e.g.
   throw new Error("beelogs test") and Sentry.logger.info("beelogs test"), flushing if the process exits.
2. Wait 10 to 30 seconds (ingest goes through a queue), then:
   list_issues(project, since: "10m") and search_logs(project, query: "beelogs test", since: "10m").
3. Nothing? Follow guide("troubleshoot"). When it works, resolve the test issue with set_issue_status.
4. Tell Thomas the project name and link: ${url}/projects/<name>.`;
}

function check(url: string): string {
  return `# Check errors and logs

- What's broken now: overview(since: "24h"). The first line is the open-error count; then per-project
  events, errors, logs, unresolved count and drops; then new issues, regressions and the busiest issues.
- One app's errors: list_issues(project, status: "unresolved", since: "7d", sort: "last_seen" | "count" |
  "first_seen", query: text in the title or culprit). Each line starts with the issue id.
  status "all" includes resolved and ignored ones.
- Detail: get_issue(id) returns the latest event: exception chain, in-app frames with source lines (file:line
  in function), breadcrumbs (what happened just before), tag value counts, request, user, runtime.
  list_events(issue_id) lists other occurrences; get_event(event_id) opens one (compare releases, users, URLs).
- Logs: search_logs(project, since: "1h", level: "warn+", query, trace_id, until, limit). Newest first.
  - query is full-text on the message. Plain words are AND-ed prefix matches ("checkout fail" finds
    "checkout failed"). Use quotes for a phrase ("card declined"); OR and NOT work too.
  - level is one level (trace, debug, info, warn, error, fatal) or "<level>+" for that level and above.
  - Logs around an error: take its last_seen from get_issue and call search_logs(project, since: <ISO a few
    minutes earlier>, until: <ISO a minute later>).
  - Same request: logs from Sentry SDKs carry the trace id; search_logs(trace_id: "...") finds the rest.
- Dashboard for Thomas: ${url}/projects/<name>?since=7d&kind=errors (kind: all | errors | warnings | normal;
  status: open | resolved | all; q: text).`;
}

function triage(): string {
  return `# Triage: fix and resolve

1. overview, then pick: regressions and new issues first, then the highest counts.
2. get_issue(id): read the exception, the in-app frames and the breadcrumbs. Check release and environment
   (is it only on the newest release? only in staging?). search_logs around last_seen for context.
3. Find the code from the frames (file, line, function), fix the cause, add a test if the repo has tests, and
   ship it the way that repo ships.
4. Once the fix is deployed (not before), set_issue_status(ids: [...], status: "resolved"). Pass several ids at
   once when one fix covers them. If the error comes back, BeeLogs reopens it as a regression; get_issue shows
   whether the new event is on the new release.
5. Noise you will not fix (bots, browser extensions, third-party scripts, expected client errors):
   status "ignored". Wrong call? status "unresolved" reopens it.
6. Tell Thomas what broke, what you changed, and which issue ids you resolved or ignored.

Open errors are the dashboard's headline number, so only resolve what you actually fixed or verified.`;
}

function troubleshoot(): string {
  return `# Troubleshooting: data not showing up

Start with get_project(project): ingest on/off, usage this minute and today, last event, and drops by reason.

- Ingest paused -> update_project(project, active: true).
- Rejected rate_limited / quota_items / quota_bytes -> the app sends more than its limits. Find the noisy
  source (search_logs for the last hour, the top issues in overview) and fix it, or raise the limit with
  update_project. SDKs get 429 with Retry-After and stop sending until then, so data in that window is lost.
- Rejected too_large -> a request over 2 MiB compressed or 8 MiB decompressed (huge log batches, attachments).
- Dropped binary -> log bodies that are not text (non-UTF-8 bytes, control characters). Log text, not bytes.
- Dropped transaction / span / session / client_report / replay_* / profile -> expected; not stored.
- Dropped duplicate_event -> SDK retries of an event already stored; harmless.
- No usage and no drops at all -> nothing reaches BeeLogs: wrong DSN (check the key and the project id at the
  end), SDK initialized after the failing code, process exits before flushing, the DSN env var missing in that
  environment, or network egress blocked. In browsers an ad blocker can block the request.
- Ingest answers 401 -> unknown or revoked public key; get_project shows the current DSN.
- Errors arrive but no logs -> logs not enabled (enableLogs: true, LoggingIntegration, enable_logs=True), or the
  console integration forwards only warn and error.
- Errors you expect are missing -> the app catches them itself (see guide("add_app") step 4).
- Minified browser stack frames -> expected; BeeLogs does not process source maps.
- Normal delay is a few seconds (queue). If usage counts it but it never appears, tell Thomas: the queue
  consumer may be failing.`;
}

function limits(env: Env): string {
  const logDays = intVar(env.LOG_RETENTION_DAYS, 30);
  const eventDays = intVar(env.EVENT_RETENTION_DAYS, 90);
  return `# Limits, retention and grouping

Per project (change with update_project or in the dashboard Settings):
- rate limit: 1000 records per minute (events + log lines)
- daily quota: 200000 records and 256 MiB decompressed per UTC day
Global: request body at most 2 MiB compressed and 8 MiB decompressed (413 otherwise).
Over a limit: 429 with Retry-After and X-Sentry-Rate-Limits; SDKs back off on their own.

Trimming: events are stored up to 256 KB (strings over 8 KB, arrays over 200 items, more than 100 breadcrumbs
or 100 frames are cut). Log message and attributes: 8 KB each.

Retention: logs ${logDays} days, events ${eventDays} days (per project: update_project log_retention_days /
event_retention_days, null = default). Issues are kept forever, so counts and history survive. Raw envelopes
are archived 30 days.

Grouping: the SDK fingerprint if set; otherwise every exception's type plus its in-app frames (module or file
+ function, no line numbers); otherwise the message with numbers, ids, URLs, emails and timestamps replaced.
To merge or split issues, set a fingerprint in the app: Sentry.withScope(s => { s.setFingerprint(["key"]);
Sentry.captureException(err); }) (Python: scope.fingerprint = ["key"]).`;
}

export function guide(env: Env, topic: GuideTopic = "all"): string {
  const url = publicUrl(env);
  const parts: Record<Exclude<GuideTopic, "all">, () => string> = {
    start: () => start(url),
    add_app: () => addApp(url),
    check: () => check(url),
    triage,
    troubleshoot,
    limits: () => limits(env),
  };
  if (topic === "all") return Object.values(parts).map((f) => f()).join("\n\n");
  return parts[topic]();
}
