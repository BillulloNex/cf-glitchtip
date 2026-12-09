/** Read/admin REST API used by the dashboard and scripts. Auth: Bearer ADMIN_TOKEN or session cookie. */
import { Hono } from "hono";
import { checkToken, clearSession, createSession, requireAdmin, validSession } from "../auth";
import type { Env } from "../env";
import { clampInt, parseSince } from "../lib/util";
import { eventDetail } from "../store/format";
import {
  createProject,
  dailySeries,
  deleteProject,
  getEvent,
  getIssue,
  getProject,
  homeStats,
  InputError,
  issueTagSummary,
  latestEvent,
  listEvents,
  listIssues,
  listProjects,
  overview,
  projectFeed,
  projectStats,
  projectUsage,
  projectWithSnippets,
  resolveProjectId,
  searchLogs,
  setIssueStatus,
  updateProject,
  type FeedKind,
  type FeedStatus,
  type IssueSort,
} from "../store/queries";

export const api = new Hono<{ Bindings: Env }>();

api.post("/api/login", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  if (!c.env.ADMIN_TOKEN) return c.json({ error: "ADMIN_TOKEN is not configured" }, 503);
  if (!checkToken(c.env, body.token)) return c.json({ error: "invalid token" }, 401);
  await createSession(c);
  return c.json({ ok: true });
});

api.post("/api/logout", (c) => {
  clearSession(c);
  return c.json({ ok: true });
});

api.get("/api/me", async (c) => c.json({ authenticated: await validSession(c) }));

const admin = new Hono<{ Bindings: Env }>();
admin.use("*", requireAdmin);

admin.onError((err, c) => {
  if (err instanceof InputError) return c.json({ error: err.message }, 400);
  console.error("api error", err);
  return c.json({ error: "internal error" }, 500);
});

async function projectParam(c: { env: Env; req: { query: (k: string) => string | undefined } }): Promise<number | null | "missing"> {
  const ref = c.req.query("project");
  if (!ref) return null;
  const id = await resolveProjectId(c.env, ref);
  return id ?? "missing";
}

// ---- projects

admin.get("/projects", async (c) => c.json({ projects: await listProjects(c.env) }));

admin.post("/projects", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const p = await createProject(c.env, body);
  return c.json({ project: projectWithSnippets(c.env, p) }, 201);
});

admin.get("/projects/:id", async (c) => {
  const id = await resolveProjectId(c.env, c.req.param("id"));
  const p = id ? await getProject(c.env, id) : null;
  if (!p) return c.json({ error: "project not found" }, 404);
  const usage = await projectUsage(c.env, p.id).catch(() => null);
  return c.json({ project: projectWithSnippets(c.env, p), usage });
});

admin.patch("/projects/:id", async (c) => {
  const id = await resolveProjectId(c.env, c.req.param("id"));
  if (!id) return c.json({ error: "project not found" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const p = await updateProject(c.env, id, body);
  return c.json({ project: p && projectWithSnippets(c.env, p) });
});

admin.delete("/projects/:id", async (c) => {
  const id = await resolveProjectId(c.env, c.req.param("id"));
  if (!id) return c.json({ error: "project not found" }, 404);
  await deleteProject(c.env, id);
  return c.json({ ok: true });
});

admin.post("/projects/:id/reset-quota", async (c) => {
  const id = await resolveProjectId(c.env, c.req.param("id"));
  if (!id) return c.json({ error: "project not found" }, 404);
  await c.env.LIMITER.get(c.env.LIMITER.idFromName(String(id))).resetDay(id);
  return c.json({ ok: true });
});

// ---- issues & events

admin.get("/issues", async (c) => {
  const pid = await projectParam(c);
  if (pid === "missing") return c.json({ error: "project not found" }, 404);
  const sort = (["last_seen", "first_seen", "count"].includes(c.req.query("sort") ?? "") ? c.req.query("sort") : "last_seen") as IssueSort;
  const r = await listIssues(c.env, {
    projectId: pid,
    status: c.req.query("status") ?? "unresolved",
    since: c.req.query("since") ? parseSince(c.req.query("since"), 0) : null,
    sort,
    limit: clampInt(c.req.query("limit"), 1, 200, 50),
    offset: clampInt(c.req.query("offset"), 0, 1e6, 0),
    query: c.req.query("q") || null,
  });
  return c.json(r);
});

admin.get("/issues/:id", async (c) => {
  const issue = await getIssue(c.env, c.req.param("id"));
  if (!issue) return c.json({ error: "issue not found" }, 404);
  const [latest, tags] = await Promise.all([latestEvent(c.env, issue), issueTagSummary(c.env, issue.id)]);
  return c.json({ issue, latestEvent: latest ? eventDetail(latest) : null, tags });
});

admin.patch("/issues/:id", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { status?: string };
  const issue = await setIssueStatus(c.env, c.req.param("id"), String(body.status ?? ""));
  if (!issue) return c.json({ error: "issue not found" }, 404);
  return c.json({ issue });
});

admin.get("/issues/:id/events", async (c) => {
  const before = c.req.query("before") ? Number(c.req.query("before")) : undefined;
  const events = await listEvents(c.env, c.req.param("id"), clampInt(c.req.query("limit"), 1, 100, 25), before);
  return c.json({
    events: events.map((e) => ({
      id: e.id,
      timestamp: e.timestamp,
      level: e.level,
      environment: e.environment,
      release: e.release,
      title: e.title,
      user: e.user,
      url: e.url,
    })),
  });
});

admin.get("/events/:id", async (c) => {
  const e = await getEvent(c.env, c.req.param("id"));
  if (!e) return c.json({ error: "event not found" }, 404);
  return c.json({ event: eventDetail(e) });
});

// ---- logs

admin.get("/logs", async (c) => {
  const pid = await projectParam(c);
  if (pid === "missing") return c.json({ error: "project not found" }, 404);
  const logs = await searchLogs(c.env, {
    query: c.req.query("q") || null,
    projectId: pid,
    level: c.req.query("level") || null,
    since: c.req.query("since") ? parseSince(c.req.query("since"), 0) : null,
    until: c.req.query("until") ? parseSince(c.req.query("until"), 0) : null,
    traceId: c.req.query("trace_id") || null,
    limit: clampInt(c.req.query("limit"), 1, 500, 100),
  });
  return c.json({ logs });
});

// ---- dashboard

const pick = <T extends string>(v: string | undefined, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;

/** Home screen: headline totals + one row per project. */
admin.get("/home", async (c) => {
  const since = parseSince(c.req.query("since") ?? "24h", Date.now() - 86_400_000);
  return c.json(await homeStats(c.env, since));
});

/** Project screen: header stats (first page only) + merged issues/logs feed. */
admin.get("/projects/:id/feed", async (c) => {
  const id = await resolveProjectId(c.env, c.req.param("id"));
  if (!id) return c.json({ error: "project not found" }, 404);
  const sinceRaw = c.req.query("since") ?? "24h";
  const since = sinceRaw === "all" ? null : parseSince(sinceRaw, Date.now() - 86_400_000);
  const before = Number(c.req.query("before"));
  const hasBefore = Number.isFinite(before) && before > 0;
  const [feed, stats] = await Promise.all([
    projectFeed(c.env, {
      projectId: id,
      since,
      kind: pick(c.req.query("kind"), ["all", "errors", "warnings", "normal"] as const, "all") as FeedKind,
      status: pick(c.req.query("status"), ["open", "resolved", "all"] as const, "open") as FeedStatus,
      query: c.req.query("q")?.trim() || null,
      before: hasBefore ? before : null,
      limit: clampInt(c.req.query("limit"), 1, 200, 100),
    }),
    hasBefore ? Promise.resolve(null) : projectStats(c.env, since ?? 0, id).then((r) => r[0] ?? null),
  ]);
  return c.json({ ...feed, stats });
});

// ---- overview & stats

admin.get("/overview", async (c) => {
  const since = parseSince(c.req.query("since") ?? "24h", Date.now() - 86_400_000);
  return c.json(await overview(c.env, since));
});

admin.get("/stats/daily", async (c) => {
  const pid = await projectParam(c);
  if (pid === "missing") return c.json({ error: "project not found" }, 404);
  const days = clampInt(c.req.query("days"), 1, 90, 30);
  return c.json({ days: await dailySeries(c.env, days, pid) });
});

api.route("/api/v1", admin);
