/**
 * Remote MCP server (streamable HTTP transport, stateless, JSON responses) at /mcp.
 * Auth: Authorization: Bearer <ADMIN_TOKEN>.
 *
 * Tool output is compact plain text tuned for coding agents: one line per item, ids first.
 */
import type { Context } from "hono";
import { bearerToken, checkToken } from "../auth";
import { publicUrl, type Env } from "../env";
import { clampInt, parseSince } from "../lib/util";
import { snippetsFor } from "../snippets";
import { ago, eventDetail, eventText, iso, issueLine, logLine } from "../store/format";
import {
  createProject,
  getEvent,
  getIssue,
  InputError,
  issueTagSummary,
  latestEvent,
  listEvents,
  listIssues,
  listProjects,
  overview,
  resolveProjectId,
  searchLogs,
  setIssueStatus,
  type IssueSort,
} from "../store/queries";

const SERVER_INFO = { name: "beelogs", version: "0.1.0" };
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `BeeLogs collects errors (Sentry SDK events grouped into issues) and logs for Thomas's apps.
Start with overview (what broke recently), then list_issues / get_issue for stack traces and breadcrumbs,
and search_logs for surrounding log lines. After shipping a fix, mark issues resolved with set_issue_status
(several ids at once is fine); a resolved issue that recurs comes back as unresolved (regressed).
Times accept "15m", "24h", "7d" or ISO dates.`;

type Args = Record<string, unknown>;

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  run: (env: Env, args: Args) => Promise<string>;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

class ToolError extends Error {}

async function projectNames(env: Env): Promise<Map<number, string>> {
  return new Map((await listProjects(env)).map((p) => [p.id, p.name]));
}

async function projectArg(env: Env, v: unknown): Promise<number | null> {
  if (v === undefined || v === null || v === "") return null;
  const id = await resolveProjectId(env, v);
  if (!id) throw new ToolError(`project "${String(v)}" not found (use list_projects)`);
  return id;
}

const sinceProp = { type: "string", description: 'Time window start: "30m", "24h", "7d", or an ISO timestamp.' };
const projectProp = { type: "string", description: "Project name or numeric id. Omit for all projects." };

const TOOLS: Tool[] = [
  {
    name: "overview",
    description:
      "Health summary across all projects for a time window: per-project events/errors/logs/dropped counts, new issues, regressions and the top issues by event count.",
    inputSchema: { type: "object", properties: { since: { ...sinceProp, default: "24h" } } },
    annotations: { readOnlyHint: true },
    async run(env, a) {
      const since = parseSince(str(a.since) ?? "24h", Date.now() - 86_400_000);
      const o = await overview(env, since);
      const names = new Map(o.projects.map((p) => [p.id, p.name]));
      const open = o.projects.reduce((n, p) => n + p.unresolvedIssues, 0);
      const lines: string[] = [
        `open (unresolved) issues: ${open}; new in window: ${o.newIssues.length}; regressions in window: ${o.regressions.length}`,
        `overview since ${iso(since)} (${ago(since)}); counters by UTC day from ${o.countersSinceDay}`,
        "",
      ];
      lines.push("projects:");
      for (const p of o.projects) {
        const drops = Object.entries(p.dropped)
          .filter(([, v]) => v > 0)
          .map(([k, v]) => `${k.replace("dropped_", "")}=${v}`)
          .join(",");
        lines.push(
          `  ${p.name} (id ${p.id}): events=${p.events} errors=${p.errors} (${p.errorsPerHour}/h) logs=${p.logs} unresolved=${p.unresolvedIssues}${drops ? ` dropped[${drops}]` : ""}`,
        );
      }
      const section = (title: string, issues: typeof o.newIssues) => {
        lines.push("", `${title} (${issues.length}):`);
        if (!issues.length) lines.push("  none");
        for (const i of issues) lines.push(`  ${issueLine(i, names.get(i.project_id))}`);
      };
      section("new issues", o.newIssues);
      section("regressions", o.regressions);
      lines.push("", `top issues by events in window:`);
      if (!o.topIssues.length) lines.push("  none");
      for (const i of o.topIssues) lines.push(`  [${i.window_count} in window] ${issueLine(i, names.get(i.project_id))}`);
      return lines.join("\n");
    },
  },
  {
    name: "list_projects",
    description: "List projects with their numeric id, DSN and limits.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async run(env) {
      const ps = await listProjects(env);
      if (!ps.length) return "no projects yet (create one with create_project)";
      return ps
        .map(
          (p) =>
            `${p.id} ${p.name}${p.platform ? ` (${p.platform})` : ""}${p.active ? "" : " [inactive]"}\n    dsn=${p.dsn}\n    limits: ${p.limits.ratePerMin}/min, ${p.limits.dailyItems} records/day, ${Math.round(p.limits.dailyBytes / 1048576)} MiB/day`,
        )
        .join("\n");
    },
  },
  {
    name: "list_issues",
    description: "List grouped error issues. Default: unresolved issues across all projects, most recently seen first.",
    inputSchema: {
      type: "object",
      properties: {
        project: projectProp,
        status: { type: "string", enum: ["unresolved", "resolved", "ignored", "all"], default: "unresolved" },
        since: { ...sinceProp, description: "Only issues seen since then (by last_seen)." },
        sort: { type: "string", enum: ["last_seen", "first_seen", "count"], default: "last_seen" },
        query: { type: "string", description: "Substring match on title or culprit." },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
      },
    },
    annotations: { readOnlyHint: true },
    async run(env, a) {
      const projectId = await projectArg(env, a.project);
      const sort = (["last_seen", "first_seen", "count"].includes(String(a.sort)) ? a.sort : "last_seen") as IssueSort;
      const r = await listIssues(env, {
        projectId,
        status: str(a.status) ?? "unresolved",
        since: str(a.since) ? parseSince(str(a.since), 0) : null,
        sort,
        query: str(a.query) ?? null,
        limit: clampInt(a.limit, 1, 100, 20),
      });
      if (!r.issues.length) return "no matching issues";
      const names = await projectNames(env);
      return [`${r.issues.length} of ${r.total} issues:`, ...r.issues.map((i) => issueLine(i, names.get(i.project_id)))].join("\n");
    },
  },
  {
    name: "get_issue",
    description:
      "Issue details plus its latest event: exception chain with stack trace (in-app frames, source context), breadcrumbs, tags, request, user and runtime context.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Issue id (16 hex chars)." },
        max_frames: { type: "integer", default: 30 },
        max_breadcrumbs: { type: "integer", default: 20 },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true },
    async run(env, a) {
      const id = str(a.id);
      if (!id) throw new ToolError("id is required");
      const issue = await getIssue(env, id);
      if (!issue) throw new ToolError(`issue ${id} not found`);
      const [names, latest, tags] = await Promise.all([projectNames(env), latestEvent(env, issue), issueTagSummary(env, issue.id, 100)]);
      const lines = [
        issueLine(issue, names.get(issue.project_id)),
        `first_seen=${iso(issue.first_seen)} last_seen=${iso(issue.last_seen)} count=${issue.count}` +
          `${issue.first_release ? ` first_release=${issue.first_release}` : ""}${issue.last_release ? ` last_release=${issue.last_release}` : ""}` +
          `${issue.regressed_at ? ` regressed_at=${iso(issue.regressed_at)}` : ""}`,
      ];
      const tagLines = Object.entries(tags)
        .slice(0, 12)
        .map(
          ([k, vals]) =>
            `  ${k}: ${Object.entries(vals)
              .sort((x, y) => y[1] - x[1])
              .slice(0, 5)
              .map(([v, n]) => `${v} (${n})`)
              .join(", ")}`,
        );
      if (tagLines.length) lines.push("tag values (recent events):", ...tagLines);
      lines.push("", "latest event:");
      lines.push(
        latest
          ? eventText(eventDetail(latest), { maxFrames: clampInt(a.max_frames, 1, 200, 30), maxBreadcrumbs: clampInt(a.max_breadcrumbs, 0, 100, 20) })
          : "(no stored event; events may have expired under retention)",
      );
      return lines.join("\n");
    },
  },
  {
    name: "list_events",
    description: "Recent events of an issue (newest first): id, time, environment, release, user, url.",
    inputSchema: {
      type: "object",
      properties: { issue_id: { type: "string" }, limit: { type: "integer", default: 20, minimum: 1, maximum: 100 } },
      required: ["issue_id"],
    },
    annotations: { readOnlyHint: true },
    async run(env, a) {
      const issueId = str(a.issue_id);
      if (!issueId) throw new ToolError("issue_id is required");
      const evs = await listEvents(env, issueId, clampInt(a.limit, 1, 100, 20));
      if (!evs.length) return "no events for that issue";
      return evs
        .map(
          (e) =>
            `${e.id} ${iso(e.timestamp)} ${e.level ?? ""}${e.environment ? ` env=${e.environment}` : ""}${e.release ? ` release=${e.release}` : ""}${e.user ? ` user=${e.user}` : ""}${e.url ? ` url=${e.url}` : ""}`,
        )
        .join("\n");
    },
  },
  {
    name: "get_event",
    description: "Full detail of one event by event id (same format as get_issue's latest event).",
    inputSchema: { type: "object", properties: { id: { type: "string" }, max_frames: { type: "integer", default: 50 } }, required: ["id"] },
    annotations: { readOnlyHint: true },
    async run(env, a) {
      const id = str(a.id);
      if (!id) throw new ToolError("id is required");
      const e = await getEvent(env, id);
      if (!e) throw new ToolError(`event ${id} not found`);
      return `issue ${e.issue_id}\n${eventText(eventDetail(e), { maxFrames: clampInt(a.max_frames, 1, 200, 50), maxBreadcrumbs: 50 })}`;
    },
  },
  {
    name: "search_logs",
    description:
      'Search log records (newest first). query uses full-text search on the message: plain words are AND-ed prefix matches; FTS5 syntax (quotes, OR, NOT) is also accepted. level "warn+" means warn and above.',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        project: projectProp,
        level: { type: "string", description: 'trace|debug|info|warn|error|fatal, optionally with "+" for that level and above.' },
        since: { ...sinceProp, default: "24h" },
        trace_id: { type: "string" },
        limit: { type: "integer", default: 50, minimum: 1, maximum: 500 },
      },
    },
    annotations: { readOnlyHint: true },
    async run(env, a) {
      const projectId = await projectArg(env, a.project);
      const logs = await searchLogs(env, {
        query: str(a.query) ?? null,
        projectId,
        level: str(a.level) ?? null,
        since: parseSince(str(a.since) ?? "24h", Date.now() - 86_400_000),
        traceId: str(a.trace_id) ?? null,
        limit: clampInt(a.limit, 1, 500, 50),
      });
      if (!logs.length) return "no matching logs";
      const names = await projectNames(env);
      return [`${logs.length} logs (newest first):`, ...logs.map((l) => logLine(l, names.get(l.project_id)))].join("\n");
    },
  },
  {
    name: "set_issue_status",
    description:
      'Mark one or more issues resolved (fixed), unresolved (reopen) or ignored (noise, stays quiet if it recurs). A resolved issue that happens again reopens as a regression. Pass ids from list_issues/overview.',
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100, description: "Issue ids (16 hex chars)." },
        status: { type: "string", enum: ["resolved", "unresolved", "ignored"] },
      },
      required: ["ids", "status"],
    },
    annotations: { idempotentHint: true },
    async run(env, a) {
      const status = str(a.status);
      if (!status || !["resolved", "unresolved", "ignored"].includes(status)) throw new ToolError("status must be resolved, unresolved or ignored");
      const raw = Array.isArray(a.ids) ? a.ids : typeof a.ids === "string" ? a.ids.split(/[\s,]+/) : a.id !== undefined ? [a.id] : [];
      const ids = [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))].slice(0, 100);
      if (!ids.length) throw new ToolError("ids is required");
      const out: string[] = [];
      for (const id of ids) {
        const i = await setIssueStatus(env, id, status);
        out.push(i ? `${status} ${i.id}: ${i.title}` : `not found: ${id}`);
      }
      return out.join("\n");
    },
  },
  {
    name: "create_project",
    description:
      "Create a project for a new app and get its DSN plus a setup snippet. platform: browser|react|nextjs|node|python|cloudflare|otlp.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "lowercase name, e.g. my-app-web" },
        platform: { type: "string", enum: ["browser", "react", "nextjs", "node", "python", "cloudflare", "otlp"] },
      },
      required: ["name"],
    },
    async run(env, a) {
      const p = await createProject(env, { name: a.name, platform: a.platform });
      const snippet = snippetsFor(p.dsn!, publicUrl(env), p.publicKey!).find((s) => s.id === (str(a.platform) ?? "node"));
      return [
        `created project ${p.name} (id ${p.id})`,
        `DSN: ${p.dsn}`,
        snippet ? `\n${snippet.install}\n\n${snippet.code}` : "",
      ].join("\n");
    },
  },
];

// ------------------------------------------------------------------ JSON-RPC plumbing

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

function rpcResult(id: RpcRequest["id"], result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: RpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function dispatch(env: Env, req: RpcRequest): Promise<object | null> {
  const isNotification = req.id === undefined || req.id === null;
  if (typeof req.method !== "string") return isNotification ? null : rpcError(req.id, -32600, "invalid request");
  switch (req.method) {
    case "initialize": {
      const requested = String(req.params?.protocolVersion ?? "");
      const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0];
      return rpcResult(req.id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(req.id, {});
    case "tools/list":
      return rpcResult(req.id, {
        tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })),
      });
    case "tools/call": {
      const name = String(req.params?.name ?? "");
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(req.id, -32602, `unknown tool: ${name}`);
      try {
        const text = await tool.run(env, (req.params?.arguments ?? {}) as Args);
        return rpcResult(req.id, { content: [{ type: "text", text }] });
      } catch (err) {
        const known = err instanceof ToolError || err instanceof InputError;
        if (!known) console.error(`mcp tool ${name} failed`, err);
        return rpcResult(req.id, {
          content: [{ type: "text", text: known ? (err as Error).message : `internal error: ${String((err as Error)?.message ?? err)}` }],
          isError: true,
        });
      }
    }
    case "resources/list":
      return rpcResult(req.id, { resources: [] });
    case "resources/templates/list":
      return rpcResult(req.id, { resourceTemplates: [] });
    case "prompts/list":
      return rpcResult(req.id, { prompts: [] });
    default:
      if (isNotification || req.method.startsWith("notifications/")) return null;
      return rpcError(req.id, -32601, `method not found: ${req.method}`);
  }
}

export async function handleMcp(c: Context<{ Bindings: Env }>): Promise<Response> {
  if (c.req.method === "GET") {
    // No server-initiated stream; clients fall back to POST-only.
    return c.body(null, 405, { allow: "POST, DELETE" });
  }
  if (c.req.method === "DELETE") return c.body(null, 200);
  if (c.req.method !== "POST") return c.body(null, 405, { allow: "POST, DELETE" });

  if (!c.env.ADMIN_TOKEN || !checkToken(c.env, bearerToken(c.req.header("authorization")))) {
    return c.json(rpcError(null, -32001, "unauthorized: send Authorization: Bearer <BeeLogs admin token>"), 401, {
      "www-authenticate": 'Bearer realm="beelogs"',
    });
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(rpcError(null, -32700, "parse error"), 400);
  }
  const batch = Array.isArray(body);
  const reqs = (batch ? body : [body]) as RpcRequest[];
  const responses = (await Promise.all(reqs.map((r) => dispatch(c.env, r ?? {})))).filter((r): r is object => r !== null);
  if (responses.length === 0) return c.body(null, 202);
  return c.json(batch ? responses : responses[0]);
}

export const MCP_TOOL_NAMES = TOOLS.map((t) => t.name);
