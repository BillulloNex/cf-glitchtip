# AGENTS.md — BeeLogs

Sentry-compatible error + log collector on Cloudflare Workers. Read `README.md` first.

## Map

- `src/index.ts`: routes (ingest, `/v1/logs`, `/mcp`, `/api/v1`, assets), queue + cron handlers
- `src/ingest/`: `http.ts` (ingest endpoints, CORS, limits), `envelope.ts` (byte-level envelope
  parser), `compression.ts` (capped gzip/deflate/br + sniffing), `classify.ts` (which items are kept),
  `event.ts` (normalize + truncate), `grouping.ts` (fingerprints), `logs.ts` (log rows, binary filter),
  `consumer.ts` (queue → D1), `keys.ts` (DSN key lookup)
- `src/limiter.ts`: `ProjectLimiter` Durable Object (rate limit, quotas, counters → D1 via alarm)
- `src/otlp/logs.ts`: OTLP logs protobuf/JSON decoder
- `src/store/queries.ts` (all reads/admin writes), `src/store/format.ts` (API shapes + compact MCP text)
- `src/mcp/server.ts`: stateless MCP JSON-RPC server; add tools to `TOOLS`. `src/mcp/guide.ts` is the
  agent manual (`instructions` + `guide` tool): update it whenever tools, limits or SDK setup change
- `src/api/routes.ts`: REST API; `src/auth.ts`: admin token + session cookie
- `migrations/`: D1 schema (add new numbered files; never edit applied ones)
- `web/`: React + Vite dashboard, three screens only: Home, Project feed, Settings (hand-written CSS
  in the OpenCode data-page style; no router lib). Keep it that small.
- `e2e/`: real-SDK end-to-end run against the deployed URL (`node e2e/run.mjs --limiter`)
- `scripts/project.mjs`: CLI to create/list/delete projects and print snippets

## Rules

- Ship to `main`; CI deploys when Cloudflare secrets exist. Otherwise `pnpm run deploy` locally.
- Before pushing: `pnpm test && pnpm run typecheck && pnpm run build`.
- Never print or commit the admin token (`~/.config/beelogs/admin-token`, wrangler secret `ADMIN_TOKEN`).
- Keep ingest cheap: no D1 writes on the ingest path (the limiter DO batches counters; the consumer writes data).
- Every new drop path must bump a `dropped_*` counter. Unsupported item types must still return 200.
- Grouping changes alter issue ids. Bump the `v1` prefix in `grouping.ts` deliberately and document it.
- This Worker owns only `beelogs*` resources. Never touch LangFlare/BeeTrace resources (`langflare*`).
- No Workers AI or paid add-ons beyond D1/R2/Queues/DO.
- On this Mac the system resolver can't resolve `dash.cloudflare.com`; if wrangler says the auth
  server is unreachable, use a `NODE_OPTIONS=--require` DNS shim that falls back to `dns.resolve4`.
