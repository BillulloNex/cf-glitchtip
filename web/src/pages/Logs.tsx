import { useEffect, useRef, useState } from "react";
import { api, qs, type LogRow } from "../api";
import { CodeBlock, Empty, ErrorBox, Loading, PageHead, Section, Select } from "../components/ui";
import { clock, dateTime, iso, normalizeLevel, pretty } from "../format";
import { errorMessage, useDebounced, useProjects } from "../hooks";
import { setQuery, useLocation } from "../router";

const LIMIT = 100;

const LEVELS = [
  { value: "", label: "All levels" },
  { value: "debug+", label: "Debug+" },
  { value: "info+", label: "Info+" },
  { value: "warn+", label: "Warn+" },
  { value: "error+", label: "Error+" },
];

const SINCES = [
  { value: "30m", label: "Last 30 min" },
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "Last 24h" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "Any time" },
];

function pick(v: string | null, allowed: { value: string }[], fallback: string): string {
  return v !== null && allowed.some((a) => a.value === v) ? v : fallback;
}

export function LogsPage() {
  const { search } = useLocation();
  const { projects, byId } = useProjects();

  const q = search.get("q") ?? "";
  const project = search.get("project") ?? "";
  const level = pick(search.get("level"), LEVELS, "");
  const since = pick(search.get("since"), SINCES, "24h");
  const traceId = search.get("trace_id") ?? "";

  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 350);
  useEffect(() => {
    if (debounced !== q) setQuery({ q: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  useEffect(() => {
    setText(q);
  }, [q]);

  const [logs, setLogs] = useState<LogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [nonce, setNonce] = useState(0);
  const reqId = useRef(0);

  const base = { q, project, level, since: since === "all" ? "" : since, trace_id: traceId, limit: LIMIT };
  const key = JSON.stringify(base);

  async function fetchPage(until?: number) {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const r = await api<{ logs: LogRow[] }>(`/api/v1/logs${qs({ ...base, until })}`);
      if (id !== reqId.current) return;
      setLogs((prev) => {
        if (!until) return r.logs;
        const seen = new Set(prev.map((l) => l.id));
        return [...prev, ...r.logs.filter((l) => !seen.has(l.id))];
      });
      setDone(r.logs.length < LIMIT);
    } catch (e) {
      if (id === reqId.current) setError(errorMessage(e));
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }

  useEffect(() => {
    setOpen(new Set());
    void fetchPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);

  function toggle(id: number) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const projectOptions = [{ value: "", label: "All projects" }, ...(projects ?? []).map((p) => ({ value: String(p.id), label: p.name }))];
  const oldest = logs[logs.length - 1]?.timestamp;

  return (
    <>
      <PageHead
        title="Logs"
        actions={
          <button type="button" className="btn btn-small" onClick={() => setNonce((n) => n + 1)} disabled={loading}>
            Refresh
          </button>
        }
      >
        Full-text search over structured logs, newest first.
      </PageHead>

      <Section className="section-tight">
        <div className="toolbar">
          <div className="toolbar-fields">
            <label className="field field-search">
              <span className="field-label">Search</span>
              <input type="search" placeholder='Words, "phrases", prefix*…' value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <Select label="Project" value={project} options={projectOptions} onChange={(v) => setQuery({ project: v })} />
            <Select label="Level" value={level} options={LEVELS} onChange={(v) => setQuery({ level: v })} />
            <Select label="Since" value={since} options={SINCES} onChange={(v) => setQuery({ since: v === "24h" ? null : v })} />
          </div>
          {traceId ? (
            <div className="active-filter">
              <span className="faint">Trace</span> <code>{traceId}</code>
              <button type="button" className="btn btn-small btn-ghost" onClick={() => setQuery({ trace_id: null })}>
                Clear
              </button>
            </div>
          ) : null}
        </div>

        {error && !logs.length ? (
          <ErrorBox error={error} onRetry={() => setNonce((n) => n + 1)} />
        ) : loading && !logs.length ? (
          <Loading />
        ) : !logs.length ? (
          <Empty>No logs match.</Empty>
        ) : (
          <div className="table-scroll">
            <div className={`data-table logs-table${loading ? " is-loading" : ""}`}>
              <div className="table-head">
                <span>Time</span>
                <span>Level</span>
                <span className="col-project">Project</span>
                <span className="col-logger">Logger</span>
                <span>Message</span>
              </div>
              {logs.map((l) => {
                const lv = normalizeLevel(l.level);
                const isOpen = open.has(l.id);
                return (
                  <div key={l.id} className="log-entry" data-open={isOpen ? "true" : undefined}>
                    <button type="button" className="table-row" onClick={() => toggle(l.id)} aria-expanded={isOpen}>
                      <span className="secondary mono-small" title={iso(l.timestamp)}>
                        {clock(l.timestamp)}
                      </span>
                      <span className="level-text" data-level={lv}>
                        {lv}
                      </span>
                      <span className="secondary truncate col-project">{byId.get(l.project_id)?.name ?? `#${l.project_id}`}</span>
                      <span className="secondary truncate col-logger">{l.logger ?? "–"}</span>
                      <span className="log-message">{l.message}</span>
                    </button>
                    {isOpen ? <LogDetail log={l} onTrace={(t) => setQuery({ trace_id: t })} /> : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {logs.length ? (
          <div className="pager">
            <span className="faint">
              {logs.length} shown{oldest ? ` · back to ${dateTime(oldest)}` : ""}
            </span>
            {!done ? (
              <button type="button" className="btn btn-small" disabled={loading || !oldest} onClick={() => oldest && void fetchPage(oldest)}>
                {loading ? "Loading…" : "Load older"}
              </button>
            ) : (
              <span className="faint">End of results</span>
            )}
          </div>
        ) : null}
        {error && logs.length ? <ErrorBox error={error} /> : null}
      </Section>
    </>
  );
}

function LogDetail({ log, onTrace }: { log: LogRow; onTrace: (t: string) => void }) {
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
    ["source", log.source],
    ["logger", log.logger],
    ["environment", log.environment],
    ["release", log.release],
    ["severity", log.severity != null ? String(log.severity) : null],
  ];
  return (
    <div className="log-detail">
      <pre className="log-full">{log.message}</pre>
      <dl className="kv">
        {meta
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div className="kv-row" key={k}>
              <dt>{k}</dt>
              <dd>
                <span className="kv-text">{v}</span>
              </dd>
            </div>
          ))}
        {log.trace_id ? (
          <div className="kv-row">
            <dt>trace id</dt>
            <dd>
              <button type="button" className="link-button" onClick={() => onTrace(log.trace_id ?? "")} title="Show all logs in this trace">
                {log.trace_id}
              </button>
            </dd>
          </div>
        ) : null}
      </dl>
      {attrs !== null ? <CodeBlock code={typeof attrs === "string" ? attrs : pretty(attrs)} /> : <p className="faint small">No attributes.</p>}
    </div>
  );
}
