# BeeLogs

A Cloudflare-native, Sentry-compatible error and log collector at **https://logs.beenex.company**.

Apps send errors and logs with the **official Sentry SDKs** (no custom SDK), pointed at a BeeLogs
DSN. Coding agents (Claude Code, Codex, …) read everything through a remote **MCP server** at `/mcp`.
It replaces the self-hosted GlitchTip on `prime`. Priorities: simple and reliable first; no feature
parity chase.

```
 Sentry SDKs ──► Worker (ingest) ──► Queue ──► consumer ──► D1 (issues, events, logs + FTS5, counters)
 OTLP/Vector ─┘     │   │                                   ▲
                    │   └── R2 raw envelopes (30-day lifecycle)   │
                    └────── ProjectLimiter DO (rate limit, quota, counters) ──┘
 Dashboard (Vite SPA, Workers assets) · REST API /api/v1 · MCP /mcp  ──► D1
```

## Contents

- [How it works](#how-it-works)
- [Add an app](#add-an-app)
- [Connect agents (MCP)](#connect-agents-mcp)
- [Limits](#limits)
- [Grouping](#grouping)
- [Retention](#retention)
- [Counters](#counters)
- [REST API](#rest-api)
- [Development and deploy](#development-and-deploy)
- [Resources](#resources)

## How it works

**Ingest Worker** (`src/ingest/http.ts`) implements the Sentry ingest protocol:

| Endpoint | What |
| --- | --- |
| `POST /api/<projectId>/envelope/` | Sentry envelopes (all modern SDKs) |
| `POST /api/<projectId>/store/` | Legacy JSON event |
| `POST /v1/logs` | OTLP/HTTP logs, JSON or protobuf (`Authorization: Bearer <DSN public key>`) |

- Auth: `X-Sentry-Auth: Sentry sentry_key=…`, `?sentry_key=` (browsers), or the `dsn` in the envelope
  header (tunnels). CORS is open (`*`) so browser SDKs work from any origin.
- Bodies may be `gzip`, `deflate` or `br`, labelled or not (sniffed); decompression is capped (zip-bomb safe).
- `event` and `log` items are stored. Everything else (`transaction`, `session`, `replay_*`,
  `profile`, `attachment`, `client_report`, …) is counted and dropped, and the SDK still gets `200`
  so it never retry-storms.
- Each request asks the project's `ProjectLimiter` Durable Object for admission, then the raw
  (decompressed) envelope goes to R2 and a message to the queue. Responses return in a few ms.

**Consumer** (`src/ingest/consumer.ts`) normalizes and writes to D1 in batches:

- **events**: full event JSON (truncated to 256 KB) plus level, platform, environment, release, tags,
  user, URL.
- **issues**: grouped events with `first_seen`, `last_seen`, `count`, `status`
  (`unresolved`/`resolved`/`ignored`). A resolved issue that gets a new event goes back to
  `unresolved` and gets `regressed_at`. Duplicate `event_id`s (SDK retries) are skipped, so counts stay exact.
- **logs**: Sentry `log` items and OTLP log records, with FTS5 full-text search on the message.

**Dashboard** (`web/`, served by the same Worker), three screens:

- **Home** (`/`): the number that matters, open (unresolved) errors across all projects, plus a row per
  project with open/new errors, error events and log lines in the last 24h, last event, and a warning
  when limits rejected data.
- **Project** (`/projects/<name>`): one feed of errors (grouped issues) and log lines, newest first.
  Filters: time (1H/24H/7D/30D/All), type (All/Errors/Warnings/Normal, by level), error status
  (Open/Resolved/Any) and text search. Click an error for its stack trace and breadcrumbs; Resolve/Reopen
  inline.
- **Settings** (`/settings`): create projects, DSN + setup snippets, usage, limits/retention, pause,
  delete; MCP setup for agents; theme and log out.

Login with the admin token (HttpOnly cookie).

## Add an app

Create a project in the dashboard (**Projects → New project**), with the CLI, or ask an agent to use
the `create_project` MCP tool:

```sh
node scripts/project.mjs create my-app-web react     # prints the DSN and a setup snippet
node scripts/project.mjs snippet my-app-api python   # snippet for an existing project
node scripts/project.mjs list
```

Then add one snippet to the app. The DSN is `https://<publicKey>@logs.beenex.company/<projectId>`.
Public keys only grant ingest, so they can ship in browser bundles.

<details open><summary><b>Browser / React</b> — <code>npm i @sentry/react</code> (or <code>@sentry/browser</code>)</summary>

```js
import * as Sentry from "@sentry/react";

Sentry.init({ dsn: "https://<key>@logs.beenex.company/<id>", environment: import.meta.env.MODE, enableLogs: true });
Sentry.logger.info("checkout started", { cartId: 42 });

// React 19: createRoot(el, { onUncaughtError: Sentry.reactErrorHandler(), onCaughtError: Sentry.reactErrorHandler() })
```
</details>

<details><summary><b>Next.js</b> — <code>npm i @sentry/nextjs</code></summary>

```ts
// instrumentation-client.ts, sentry.server.config.ts, sentry.edge.config.ts
import * as Sentry from "@sentry/nextjs";
Sentry.init({ dsn: "https://<key>@logs.beenex.company/<id>", environment: process.env.NODE_ENV, enableLogs: true });

// instrumentation.ts
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./sentry.server.config");
  if (process.env.NEXT_RUNTIME === "edge") await import("./sentry.edge.config");
}
export { captureRequestError as onRequestError } from "@sentry/nextjs";
```
</details>

<details><summary><b>Node</b> — <code>npm i @sentry/node</code>, run with <code>node --import ./instrument.mjs app.mjs</code></summary>

```js
// instrument.mjs
import * as Sentry from "@sentry/node";
Sentry.init({
  dsn: "https://<key>@logs.beenex.company/<id>",
  environment: process.env.NODE_ENV ?? "production",
  enableLogs: true,
  integrations: [Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })],
});
```
</details>

<details><summary><b>Python</b> — <code>pip install -U sentry-sdk</code></summary>

```python
import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration

sentry_sdk.init(
    dsn="https://<key>@logs.beenex.company/<id>",
    environment="production",
    integrations=[LoggingIntegration()],  # sentry-sdk 3.x; on 2.x use enable_logs=True
)
```
stdlib `logging` at INFO+ becomes logs; `sentry_sdk.logger.info(...)` also works.
</details>

<details><summary><b>Cloudflare Workers</b> — <code>npm i @sentry/cloudflare</code> (needs <code>nodejs_compat</code> or <code>nodejs_als</code>)</summary>

```ts
import * as Sentry from "@sentry/cloudflare";
export default Sentry.withSentry(
  (env: Env) => ({ dsn: "https://<key>@logs.beenex.company/<id>", enableLogs: true }),
  { async fetch(request, env, ctx) { return new Response("ok"); } } satisfies ExportedHandler<Env>,
);
```
</details>

<details><summary><b>OTLP / Vector</b> (container logs)</summary>

`POST https://logs.beenex.company/v1/logs` with `Authorization: Bearer <DSN public key>` (Basic
`<key>:` also works), OTLP JSON or protobuf, gzip optional. Vector:

```toml
[sinks.beelogs]
type = "opentelemetry"
inputs = ["docker_logs"]
protocol.type = "http"
protocol.uri = "https://logs.beenex.company/v1/logs"
protocol.method = "post"
protocol.encoding.codec = "json"
protocol.request.headers.Authorization = "Bearer <key>"
protocol.request.headers.content-type = "application/json"
```
</details>

Leave `tracesSampleRate` unset: transactions are dropped in v1 anyway.

## Connect agents (MCP)

Endpoint: `https://logs.beenex.company/mcp` (streamable HTTP, stateless, JSON responses).
Auth: `Authorization: Bearer <admin token>`. The token lives in `~/.config/beelogs/admin-token`
(chmod 600); never paste it into chat or commit it.

**Claude Code** (user scope, all projects):

```sh
claude mcp add --transport http --scope user beelogs https://logs.beenex.company/mcp \
  --header "Authorization: Bearer $(cat ~/.config/beelogs/admin-token)"
```

Or keep the token out of the Claude config with env expansion in `.mcp.json`:

```json
{ "mcpServers": { "beelogs": { "type": "http", "url": "https://logs.beenex.company/mcp",
  "headers": { "Authorization": "Bearer ${BEELOGS_TOKEN}" } } } }
```
with `export BEELOGS_TOKEN="$(cat ~/.config/beelogs/admin-token)"` in your shell profile.

**Codex** (`~/.codex/config.toml`), token from the environment:

```toml
[mcp_servers.beelogs]
url = "https://logs.beenex.company/mcp"
bearer_token_env_var = "BEELOGS_TOKEN"
```

Agents get a short manual in the MCP `instructions` when they connect, and the full one from the `guide`
tool (topics `start`, `add_app`, `check`, `triage`, `troubleshoot`, `limits`, `all`), so an agent can
onboard an app, read errors and logs, and triage without this README. Tools (compact text output, ids first):

| Tool | Purpose |
| --- | --- |
| `guide(topic?)` | The agent manual: concepts, per-platform SDK setup, search syntax, triage, troubleshooting, limits |
| `overview(since="24h")` | Open errors, new issues, regressions, per-project counts and drops, top issues |
| `list_projects()` | Projects, DSNs, limits |
| `get_project(project, platform?)` | DSN, ingest state, limits, retention, usage, last-24h counts, drops, setup snippet |
| `create_project(name, platform)` | Onboard an app; returns DSN + snippet + next steps |
| `update_project(project, active?, rate_limit_per_min?, daily_quota_items?, daily_quota_mb?, log_retention_days?, event_retention_days?, platform?, reset_quota_today?)` | Limits, retention, ingest on/off |
| `list_issues(project?, status?, since?, sort?, query?, limit?)` | Grouped issues (default: unresolved, newest) |
| `get_issue(id)` | Issue + latest event: exception chain, in-app frames with source context, breadcrumbs, tags, contexts |
| `list_events(issue_id)` / `get_event(id)` | Individual events |
| `search_logs(query?, project?, level?, since?, until?, trace_id?, limit?)` | FTS search; `level: "warn+"` = warn and above |
| `set_issue_status(ids[], status)` | Triage one or many: `resolved`, `unresolved` (reopen) or `ignored` |

The manual lives in `src/mcp/guide.ts`; keep it in step when tools, limits or setup change.

## Limits

GlitchTip once filled `prime`'s disk with a 24 GB/day binary stream. BeeLogs bounds every project:

| Limit | Default | Where |
| --- | --- | --- |
| Rate limit | 1000 records/min (events + log records) | per project, dashboard or `PATCH /api/v1/projects/:id` |
| Daily quota | 200 000 records/day and 256 MiB decompressed/day (UTC day) | per project |
| Max request body | 2 MiB compressed (`MAX_BODY_BYTES`) | global var → `413` |
| Max decompressed body | 8 MiB (`MAX_DECOMPRESSED_BYTES`) | global var → `413` |
| Event size | 256 KB stored; strings > 8 KB, > 200-item arrays, > 100 breadcrumbs, > 100 frames are trimmed | consumer |
| Log message | 8 KB, attributes 8 KB | consumer |
| Binary logs | non-UTF-8 log items, OTLP `bytesValue` bodies, and bodies with NULs/control/replacement chars are dropped | ingest + consumer |

Over a limit, ingest answers `429` with `Retry-After` and `X-Sentry-Rate-Limits`, which every Sentry
SDK honors (it stops sending until then). The limiter is one Durable Object per project, so counts
are exact. Once a project is blocked, each Worker isolate remembers that (up to 60 s) and rejects
without calling the DO, so a flood costs almost nothing. An inactive project (Ingest: Off) rejects everything.

## Grouping

Deterministic and simple (`src/ingest/grouping.ts`), fingerprint = `sha256("v1\n" + components)`:

1. SDK `fingerprint` if present (`{{ default }}` expands to the default components).
2. Exception: for every exception in the chain, `type` + the in-app frames as
   `module-or-cleaned-filename:function` (no line/column numbers; URL origins, query strings and
   content hashes stripped from filenames). If no frame is in-app, all frames are used. No frames:
   `type` + normalized value.
3. Otherwise the message (the `logentry` template when available) with URLs, emails, timestamps,
   UUIDs, IPs, hex and numbers replaced by placeholders.

Issue id = first 16 hex of `sha256(projectId:fingerprint)`. Known limitation: minified browser code
without source maps groups per build (no symbolication in v1).

## Retention

Hourly cron (`src/retention.ts`): logs older than `LOG_RETENTION_DAYS` (30) and events older than
`EVENT_RETENTION_DAYS` (90) are deleted, per-project overrides in the project settings. Issues are
kept forever. Counters are kept 400 days. Raw envelopes in R2 expire after 30 days via the bucket
lifecycle rule `raw-30d` on `raw/`.

## Counters

Per project and UTC day in the `counters` table (overview, dashboard, MCP `overview`):

- `accepted.requests`, `accepted.bytes`, `accepted.events`, `accepted.logs`: admitted at ingest
- `stored.events`, `stored.logs`: written by the consumer
- `dropped_requests.<reason>`: whole requests rejected: `rate_limited`, `quota_items`,
  `quota_bytes`, `inactive`, `too_large`, `invalid`
- `dropped_items.<reason>`: records/items dropped: the item type (`transaction`, `session`, …),
  `binary`, `invalid_event`, `invalid_log`, `duplicate_event`, and the limiter reasons
- `dropped_bytes`, `truncated.events`

## REST API

All under `/api/v1`, `Authorization: Bearer <admin token>` (or the dashboard cookie):
`GET/POST /projects`, `GET/PATCH/DELETE /projects/:id` (id or name), `POST /projects/:id/reset-quota`,
`GET /issues`, `GET/PATCH /issues/:id`, `GET /issues/:id/events`, `GET /events/:id`, `GET /logs`,
`GET /overview?since=24h`, `GET /stats/daily?days=30`. Dashboard: `GET /home?since=24h`,
`GET /projects/:id/feed?since=24h&kind=all|errors|warnings|normal&status=open|resolved|all&q=&before=`.

## Development and deploy

```sh
pnpm install
pnpm test              # unit tests (envelopes, gzip, grouping, limiter, logs/OTLP, retention, auth)
pnpm run typecheck
pnpm run build         # dashboard -> web/dist
pnpm dev               # wrangler dev; needs .dev.vars with ADMIN_TOKEN=...
pnpm run deploy        # build + remote migrations + wrangler deploy
```

End-to-end with the real SDKs against the live URL (`e2e/`, not in CI; needs `uv` and Google Chrome):

```sh
cd e2e && npm install && node run.mjs --limiter   # uses project "e2e-test"; --cleanup deletes it
```

CI (`.github/workflows/ci.yml`) runs tests, typecheck and build on every push; on `main` it also
applies migrations and deploys **if** the repo secrets `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` are set, otherwise the deploy job is skipped with a warning.

Rotate the admin token: write a new one to `~/.config/beelogs/admin-token`, then
`wrangler secret put ADMIN_TOKEN < ~/.config/beelogs/admin-token` and update agent configs.

## Resources

All on the Cloudflare account `aed09ddf6077b29514def05ed3d5e699`, separate from LangFlare/BeeTrace:

| Resource | Name |
| --- | --- |
| Worker | `beelogs` (custom domain `logs.beenex.company`, cron `23 * * * *`) |
| D1 | `beelogs` (`f91a6e4c-d0ad-4b58-931c-3bb4bbcc7acf`) |
| R2 | `beelogs-raw` (lifecycle `raw-30d`) |
| Queues | `beelogs-ingest`, DLQ `beelogs-ingest-dlq` |
| Durable Object | `ProjectLimiter` |
| Secret | `ADMIN_TOKEN` |

Non-goals for v1: source maps, performance/APM, replays, alert emails/Slack, multi-user, uptime checks.
The schema leaves room for them (raw envelopes are kept in R2 for reprocessing).
