import { useEffect, useRef, useState } from "react";
import { api, qs, type Feed, type FeedItem, type Issue, type LogRow, type ProjectStats } from "../api";
import { IssueDetail } from "../components/IssueDetail";
import { CodeBlock, Empty, ErrorBox, FilterGroup, Loading, RelTime } from "../components/ui";
import { feedTime, full, iso, normalizeLevel, pretty } from "../format";
import { errorMessage, useDebounced } from "../hooks";
import { Link, setQuery, useLocation } from "../router";
import { rejectedText } from "./Home";

const LIMIT = 100;

const WINDOWS = [
  { value: "1h", label: "1H" },
  { value: "24h", label: "24H" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "all", label: "All" },
] as const;

const KINDS = [
  { value: "all", label: "All" },
  { value: "errors", label: "Errors" },
  { value: "warnings", label: "Warnings" },
  { value: "normal", label: "Normal" },
] as const;

const STATUSES = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "Any" },
] as const;

const WINDOW_TEXT: Record<string, string> = { "1h": "last hour", "24h": "last 24h", "7d": "last 7 days", "30d": "last 30 days", all: "all time" };

function pick<T extends string>(v: string | null, allowed: readonly { value: T }[], fallback: T): T {
  return allowed.some((a) => a.value === v) ? (v as T) : fallback;
}

const itemKey = (it: FeedItem) => (it.type === "issue" ? `i:${it.issue.id}` : `l:${it.log.id}`);

export function ProjectPage({ name }: { name: string }) {
  const { search } = useLocation();
  const since = pick(search.get("since"), WINDOWS, "24h");
  const kind = pick(search.get("kind"), KINDS, "all");
  const status = pick(search.get("status"), STATUSES, "open");
  const q = search.get("q") ?? "";

  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 350);
  useEffect(() => {
    if (debounced !== q) setQuery({ q: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  useEffect(() => setText(q), [q]);

  const [items, setItems] = useState<FeedItem[]>([]);
  const [stats, setStats] = useState<ProjectStats | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [nonce, setNonce] = useState(0);
  const reqId = useRef(0);

  const params = { since, kind, status, q, limit: LIMIT };
  const key = JSON.stringify([name, params]);

  async function fetchPage(before?: number) {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const r = await api<Feed>(`/api/v1/projects/${encodeURIComponent(name)}/feed${qs({ ...params, before })}`);
      if (id !== reqId.current) return;
      if (r.stats) setStats(r.stats);
      setItems((prev) => {
        if (!before) return r.items;
        const seen = new Set(prev.map(itemKey));
        return [...prev, ...r.items.filter((it) => !seen.has(itemKey(it)))];
      });
      setNext(r.nextBefore);
    } catch (e) {
      if (id === reqId.current) setError(errorMessage(e));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }

  useEffect(() => {
    void fetchPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);

  useEffect(() => {
    setOpen(new Set());
    setStats(null);
  }, [name]);

  function toggle(k: string) {
    setOpen((prev) => {
      const n = new Set(prev);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  }

  function patchIssue(issue: Issue) {
    setItems((prev) => prev.map((it) => (it.type === "issue" && it.issue.id === issue.id ? { ...it, issue: { ...it.issue, ...issue } } : it)));
    setStats((s) => (s ? { ...s, openIssues: Math.max(0, s.openIssues + (issue.status === "unresolved" ? 1 : -1)) } : s));
  }

  const projectName = stats?.name ?? name;
  const settingsLink = `/settings?project=${encodeURIComponent(projectName)}`;

  return (
    <>
      <div className="back-link">
        <Link to="/">← Projects</Link>
      </div>
      <header className="page-head project-head">
        <div className="page-head-row">
          <div className="page-head-copy">
            <h1>{projectName}</h1>
            <p>
              {stats ? (
                <>
                  {stats.platform ?? "no platform"}
                  {!stats.active ? <span className="text-warn"> · ingest paused</span> : null}
                  {" · last event "}
                  {stats.lastSeen ? <RelTime ms={stats.lastSeen} /> : "never"}
                </>
              ) : (
                " "
              )}
            </p>
          </div>
          <div className="page-head-actions">
            <button type="button" className="btn btn-small" onClick={() => setNonce((n) => n + 1)} disabled={loading}>
              {loading ? "Loading…" : "Refresh"}
            </button>
            <Link to={settingsLink} className="btn btn-small btn-ghost">
              Settings
            </Link>
          </div>
        </div>
        {stats ? (
          <dl className="stat-row">
            <div data-tone={stats.openIssues ? "open" : undefined}>
              <dt>Open errors</dt>
              <dd>{full(stats.openIssues)}</dd>
            </div>
            <div>
              <dt>New · {WINDOW_TEXT[since]}</dt>
              <dd>{full(stats.newIssues)}</dd>
            </div>
            <div>
              <dt>Error events · {WINDOW_TEXT[since]}</dt>
              <dd>{full(stats.errors)}</dd>
            </div>
            <div>
              <dt>Logs · {WINDOW_TEXT[since]}</dt>
              <dd>{full(stats.logs)}</dd>
            </div>
          </dl>
        ) : null}
        {stats?.rejected ? (
          <p className="text-warn small">
            Rejected by limits: {rejectedText(stats.rejectedBy)}. <Link to={settingsLink}>Adjust limits</Link>
          </p>
        ) : null}
      </header>

      <section className="section section-tight">
        <div className="feed-toolbar">
          <FilterGroup label="Time window" variant="range" options={[...WINDOWS]} value={since} onChange={(v) => setQuery({ since: v === "24h" ? null : v })} />
          <FilterGroup label="Type" variant="range" options={[...KINDS]} value={kind} onChange={(v) => setQuery({ kind: v === "all" ? null : v })} />
          <div className="filter-labeled">
            <span className="faint">errors</span>
            <FilterGroup label="Error status" variant="range" options={[...STATUSES]} value={status} onChange={(v) => setQuery({ status: v === "open" ? null : v })} />
          </div>
          <label className="field feed-search">
            <input type="search" placeholder="Search messages…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search" />
          </label>
        </div>

        {error && !items.length ? (
          <ErrorBox error={error} onRetry={() => setNonce((n) => n + 1)} />
        ) : loading && !items.length ? (
          <Loading />
        ) : !items.length ? (
          <Empty>
            {status === "resolved" ? "No resolved errors" : "Nothing"} in the {WINDOW_TEXT[since]}
            {kind !== "all" ? ` for ${kind}` : ""}
            {q ? ` matching “${q}”` : ""}.
          </Empty>
        ) : (
          <div className={`feed${loading ? " is-loading" : ""}`}>
            {items.map((it) => {
              const k = itemKey(it);
              return it.type === "issue" ? (
                <IssueItem key={k} issue={it.issue} open={open.has(k)} onToggle={() => toggle(k)} onChange={patchIssue} />
              ) : (
                <LogItem key={k} log={it.log} open={open.has(k)} onToggle={() => toggle(k)} />
              );
            })}
          </div>
        )}

        {items.length ? (
          <div className="pager">
            <span className="faint">{items.length} shown</span>
            {next ? (
              <button type="button" className="btn btn-small" disabled={loading} onClick={() => void fetchPage(next)}>
                {loading ? "Loading…" : "Load older"}
              </button>
            ) : (
              <span className="faint">End of results</span>
            )}
          </div>
        ) : null}
        {error && items.length ? <ErrorBox error={error} /> : null}
      </section>
    </>
  );
}

function IssueItem({
  issue,
  open,
  onToggle,
  onChange,
}: {
  issue: Issue & { window_count: number };
  open: boolean;
  onToggle: () => void;
  onChange: (i: Issue) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const lv = normalizeLevel(issue.level ?? "error");
  const isOpen = issue.status === "unresolved";

  async function setStatus(status: string) {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ issue: Issue }>(`/api/v1/issues/${encodeURIComponent(issue.id)}`, { method: "PATCH", body: { status } });
      onChange(r.issue);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const sub = [
    issue.culprit,
    issue.window_count !== issue.count ? `${full(issue.window_count)} in window · ${full(issue.count)} total` : `${full(issue.count)}×`,
    issue.regressed_at && isOpen ? "came back" : null,
  ].filter(Boolean);

  return (
    <div className="feed-item feed-issue" data-open={open ? "true" : undefined} data-status={issue.status}>
      <div className="feed-row">
        <button type="button" className="feed-main" onClick={onToggle} aria-expanded={open}>
          <span className="level-bar" data-level={lv} />
          <span className="feed-time" title={`last seen ${iso(issue.last_seen)}`}>
            {feedTime(issue.last_seen)}
          </span>
          <span className="feed-kind" data-level={lv}>
            {lv}
          </span>
          <span className="feed-body">
            <span className="feed-title">{issue.title}</span>
            <span className="sub">{sub.join(" · ")}</span>
          </span>
        </button>
        <span className="feed-actions">
          {!isOpen ? (
            <span className="status-badge" data-status={issue.status}>
              {issue.status}
            </span>
          ) : null}
          <button
            type="button"
            className={`btn btn-small${isOpen ? "" : " btn-ghost"}`}
            disabled={busy}
            onClick={() => void setStatus(isOpen ? "resolved" : "unresolved")}
            title={isOpen ? "Mark resolved; it reopens if it happens again" : "Reopen"}
          >
            {busy ? "…" : isOpen ? "Resolve" : "Reopen"}
          </button>
        </span>
      </div>
      {err ? <ErrorBox error={err} /> : null}
      {open ? <IssueDetail id={issue.id} /> : null}
    </div>
  );
}

function LogItem({ log, open, onToggle }: { log: LogRow; open: boolean; onToggle: () => void }) {
  const lv = normalizeLevel(log.level);
  return (
    <div className="feed-item feed-log" data-open={open ? "true" : undefined}>
      <button type="button" className="feed-row feed-main" onClick={onToggle} aria-expanded={open}>
        <span className="level-bar" data-level={lv} />
        <span className="feed-time" title={iso(log.timestamp)}>
          {feedTime(log.timestamp)}
        </span>
        <span className="feed-kind level-text" data-level={lv}>
          {lv}
        </span>
        <span className="feed-body">
          <span className="log-message">{log.message}</span>
        </span>
      </button>
      {open ? <LogDetail log={log} /> : null}
    </div>
  );
}

function LogDetail({ log }: { log: LogRow }) {
  let attrs: unknown = null;
  if (log.attributes) {
    try {
      attrs = JSON.parse(log.attributes);
    } catch {
      attrs = log.attributes;
    }
  }
  const meta: [string, string | null][] = [
    ["time", iso(log.timestamp)],
    ["logger", log.logger],
    ["environment", log.environment],
    ["release", log.release],
    ["trace", log.trace_id],
    ["source", log.source],
  ];
  return (
    <div className="issue-detail">
      <pre className="log-full">{log.message}</pre>
      <div className="issue-facts">
        {meta
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <span key={k}>
              <span className="faint">{k}</span> {v}
            </span>
          ))}
      </div>
      {attrs !== null ? <CodeBlock code={typeof attrs === "string" ? attrs : pretty(attrs)} /> : null}
    </div>
  );
}
