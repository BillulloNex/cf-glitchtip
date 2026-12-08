import { useEffect, useState } from "react";
import { api, qs, type Breadcrumb, type EventDetail, type EventSummary, type ExceptionInfo, type Frame, type Issue } from "../api";
import {
  CodeBlock,
  Empty,
  ErrorBox,
  isEmptyValue,
  KeyValue,
  LevelBadge,
  LevelDot,
  Loading,
  PageHead,
  RelTime,
  Section,
  StatusBadge,
} from "../components/ui";
import { clock, compact, dateTime, full, iso, normalizeLevel, pretty } from "../format";
import { errorMessage, useApi, useProjects } from "../hooks";
import { Link } from "../router";

interface IssueResponse {
  issue: Issue;
  latestEvent: EventDetail | null;
  tags: Record<string, Record<string, number>>;
}

export function IssueDetailPage({ id }: { id: string }) {
  const { data, error, reload, setData } = useApi<IssueResponse>(`/api/v1/issues/${encodeURIComponent(id)}`);
  const { byId } = useProjects();
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const picked = useApi<{ event: EventDetail }>(selected ? `/api/v1/events/${encodeURIComponent(selected)}` : null);

  if (error && !data) {
    return (
      <>
        <BackLink />
        <Section>
          <ErrorBox error={error} onRetry={reload} />
        </Section>
      </>
    );
  }
  if (!data) return <Loading />;

  const { issue, latestEvent, tags } = data;
  const event = selected ? (picked.data?.event.id === selected ? picked.data.event : null) : latestEvent;

  async function setStatus(status: string) {
    if (!data) return;
    setBusy(true);
    setActionError(null);
    try {
      const r = await api<{ issue: Issue }>(`/api/v1/issues/${issue.id}`, { method: "PATCH", body: { status } });
      setData({ ...data, issue: r.issue });
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const project = byId.get(issue.project_id);

  return (
    <>
      <BackLink />
      <PageHead
        title={issue.type || "Issue"}
        actions={
          <div className="button-row">
            {issue.status !== "resolved" ? (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void setStatus("resolved")}>
                Resolve
              </button>
            ) : null}
            {issue.status !== "ignored" ? (
              <button type="button" className="btn" disabled={busy} onClick={() => void setStatus("ignored")}>
                Ignore
              </button>
            ) : null}
            {issue.status !== "unresolved" ? (
              <button type="button" className="btn" disabled={busy} onClick={() => void setStatus("unresolved")}>
                Unresolve
              </button>
            ) : null}
          </div>
        }
      >
        <span className="issue-title-line">{issue.value || issue.title}</span>
      </PageHead>

      <Section className="section-tight">
        <div className="issue-head">
          <div className="issue-head-badges">
            <LevelBadge level={issue.level} />
            <StatusBadge status={issue.status} />
            {issue.regressed_at ? <span className="status-badge" data-status="regressed">regressed</span> : null}
            {project ? (
              <Link to={`/projects/${project.id}`} className="chip">
                {project.name}
              </Link>
            ) : (
              <span className="chip">#{issue.project_id}</span>
            )}
          </div>
          {issue.culprit ? <p className="culprit">{issue.culprit}</p> : null}
          <dl className="stat-row">
            <div>
              <dt>Events</dt>
              <dd title={full(issue.count)}>{compact(issue.count)}</dd>
            </div>
            <div>
              <dt>First seen</dt>
              <dd>
                <RelTime ms={issue.first_seen} />
              </dd>
            </div>
            <div>
              <dt>Last seen</dt>
              <dd>
                <RelTime ms={issue.last_seen} />
              </dd>
            </div>
            <div>
              <dt>First release</dt>
              <dd className="truncate" title={issue.first_release ?? ""}>
                {issue.first_release ?? "–"}
              </dd>
            </div>
            <div>
              <dt>Last release</dt>
              <dd className="truncate" title={issue.last_release ?? ""}>
                {issue.last_release ?? "–"}
              </dd>
            </div>
            {issue.environment ? (
              <div>
                <dt>Environment</dt>
                <dd>{issue.environment}</dd>
              </div>
            ) : null}
          </dl>
          {actionError ? <ErrorBox error={actionError} /> : null}
        </div>
      </Section>

      <div className="detail-grid">
        <div className="detail-main">
          {selected && !event ? (
            <Section title="Event.">
              {picked.error ? <ErrorBox error={picked.error} onRetry={picked.reload} /> : <Loading label="Loading event" />}
            </Section>
          ) : event ? (
            <EventView event={event} isLatest={!selected || selected === latestEvent?.id} onLatest={() => setSelected(null)} />
          ) : (
            <Section title="Event.">
              <Empty>No stored event for this issue.</Empty>
            </Section>
          )}
        </div>
        <aside className="detail-side">
          <Section title="Tags." description="Across all events.">
            <TagSummary tags={tags} />
          </Section>
          <Section title="Recent events.">
            <RecentEvents issueId={issue.id} selected={event?.id ?? null} onSelect={(eid) => setSelected(eid === latestEvent?.id ? null : eid)} />
          </Section>
        </aside>
      </div>
    </>
  );
}

function BackLink() {
  return (
    <div className="back-link">
      <Link to="/issues">← Issues</Link>
    </div>
  );
}

// ------------------------------------------------------------------------ event

function EventView({ event, isLatest, onLatest }: { event: EventDetail; isLatest: boolean; onLatest: () => void }) {
  const exceptions = [...(event.exceptions ?? [])].reverse(); // main exception first
  return (
    <>
      <Section
        title="Event."
        description={
          <>
            <code className="mono-id" title={event.id}>
              {event.id.slice(0, 12)}
            </code>{" "}
            · <time title={iso(event.timestamp)}>{dateTime(event.timestamp)}</time>
            {isLatest ? " · latest" : null}
          </>
        }
        actions={
          !isLatest ? (
            <button type="button" className="btn btn-small" onClick={onLatest}>
              Show latest
            </button>
          ) : null
        }
      >
        <dl className="stat-row stat-row-small">
          <div>
            <dt>Level</dt>
            <dd>
              <LevelBadge level={event.level} />
            </dd>
          </div>
          <div>
            <dt>Release</dt>
            <dd className="truncate">{event.release ?? "–"}</dd>
          </div>
          <div>
            <dt>Environment</dt>
            <dd>{event.environment ?? "–"}</dd>
          </div>
          <div>
            <dt>Platform</dt>
            <dd>{event.platform ?? "–"}</dd>
          </div>
        </dl>
        {event.message && (!exceptions.length || event.message !== exceptions[0]?.value) ? (
          <pre className="event-message">{event.message}</pre>
        ) : null}
        {exceptions.length ? (
          <div className="exceptions">
            {exceptions.map((ex, i) => (
              <ExceptionView key={i} ex={ex} caused={i > 0} />
            ))}
          </div>
        ) : !event.message ? (
          <Empty>No exception or message in this event.</Empty>
        ) : null}
      </Section>

      {event.breadcrumbs?.length ? (
        <Section title="Breadcrumbs." description={`${event.breadcrumbs.length} recorded before the event.`}>
          <Breadcrumbs crumbs={event.breadcrumbs} />
        </Section>
      ) : null}

      {!isEmptyValue(event.request) ? (
        <Section title="Request.">
          <KeyValue data={event.request} />
        </Section>
      ) : null}

      {!isEmptyValue(event.user) ? (
        <Section title="User.">
          <KeyValue data={event.user} />
        </Section>
      ) : null}

      {!isEmptyValue(event.tags) ? (
        <Section title="Event tags.">
          <KeyValue data={event.tags} />
        </Section>
      ) : null}

      {!isEmptyValue(event.contexts) ? (
        <Section title="Contexts.">
          <Contexts contexts={event.contexts} />
        </Section>
      ) : null}

      {!isEmptyValue(event.extra) ? (
        <Section title="Extra.">
          <KeyValue data={event.extra} />
        </Section>
      ) : null}

      {!isEmptyValue(event.sdk) ? (
        <Section title="SDK.">
          <KeyValue data={event.sdk} />
        </Section>
      ) : null}

      <Section title="Raw." description="The stored event JSON.">
        <details className="raw">
          <summary>Show raw JSON</summary>
          <CodeBlock code={pretty(event.raw ?? event)} />
        </details>
      </Section>
    </>
  );
}

function Contexts({ contexts }: { contexts: unknown }) {
  if (typeof contexts !== "object" || contexts === null || Array.isArray(contexts)) return <KeyValue data={contexts} />;
  return (
    <div className="contexts">
      {Object.entries(contexts as Record<string, unknown>).map(([k, v]) => (
        <div key={k} className="context-group">
          <h3>{k}</h3>
          <KeyValue data={v} />
        </div>
      ))}
    </div>
  );
}

type FrameGroup = { kind: "app"; frame: Frame; index: number } | { kind: "lib"; frames: { frame: Frame; index: number }[] };

function groupFrames(frames: Frame[]): FrameGroup[] {
  const anyApp = frames.some((f) => f.inApp);
  const out: FrameGroup[] = [];
  frames.forEach((frame, index) => {
    if (frame.inApp || !anyApp) {
      out.push({ kind: "app", frame, index });
      return;
    }
    const last = out[out.length - 1];
    if (last && last.kind === "lib") last.frames.push({ frame, index });
    else out.push({ kind: "lib", frames: [{ frame, index }] });
  });
  return out;
}

function ExceptionView({ ex, caused }: { ex: ExceptionInfo; caused: boolean }) {
  const frames = [...(ex.frames ?? [])].reverse(); // newest (crash) frame first
  const groups = groupFrames(frames);
  return (
    <div className="exception">
      {caused ? <div className="caused-by">Caused by</div> : null}
      <div className="exception-head">
        <strong>{ex.type ?? "Error"}</strong>
        {ex.handled === false ? <span className="status-badge" data-status="unhandled">unhandled</span> : null}
        {ex.handled === true ? <span className="status-badge">handled</span> : null}
      </div>
      {ex.value ? <pre className="exception-value">{ex.value}</pre> : null}
      {frames.length ? (
        <div className="frames">
          {groups.map((g, i) =>
            g.kind === "app" ? (
              <FrameRow key={`a${g.index}`} frame={g.frame} defaultOpen={g.frame.inApp && (!!g.frame.context || g.index === 0)} />
            ) : (
              <LibraryFrames key={`l${i}`} frames={g.frames.map((x) => x.frame)} />
            ),
          )}
        </div>
      ) : (
        <p className="faint small">No stack trace.</p>
      )}
    </div>
  );
}

function LibraryFrames({ frames }: { frames: Frame[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="lib-frames">
      <button type="button" className="lib-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "−" : "+"} {frames.length} library frame{frames.length === 1 ? "" : "s"}
      </button>
      {open ? frames.map((f, i) => <FrameRow key={i} frame={f} defaultOpen={false} />) : null}
    </div>
  );
}

function FrameRow({ frame, defaultOpen }: { frame: Frame; defaultOpen: boolean }) {
  const hasContext = !!frame.context || frame.pre?.length > 0 || frame.post?.length > 0;
  const [open, setOpen] = useState(defaultOpen && hasContext);
  const loc = frame.line != null ? `:${frame.line}${frame.col != null ? `:${frame.col}` : ""}` : "";
  return (
    <div className="frame" data-in-app={frame.inApp ? "true" : undefined} data-open={open ? "true" : undefined}>
      <button type="button" className="frame-head" onClick={() => hasContext && setOpen(!open)} disabled={!hasContext} aria-expanded={hasContext ? open : undefined}>
        <span className="frame-file">
          {frame.file ?? "<unknown>"}
          <span className="faint">{loc}</span>
        </span>
        {frame.function ? <span className="frame-fn">in {frame.function}</span> : null}
        {frame.inApp ? <span className="frame-tag">app</span> : null}
      </button>
      {open ? <FrameContext frame={frame} /> : null}
    </div>
  );
}

function FrameContext({ frame }: { frame: Frame }) {
  const pre = frame.pre ?? [];
  const post = frame.post ?? [];
  const start = frame.line != null ? frame.line - pre.length : null;
  const lines: { n: number | null; text: string; current: boolean }[] = [
    ...pre.map((t, i) => ({ n: start != null ? start + i : null, text: t, current: false })),
    ...(frame.context != null ? [{ n: frame.line, text: frame.context, current: true }] : []),
    ...post.map((t, i) => ({ n: frame.line != null ? frame.line + 1 + i : null, text: t, current: false })),
  ];
  return (
    <ol className="frame-context">
      {lines.map((l, i) => (
        <li key={i} data-current={l.current ? "true" : undefined}>
          <span className="ln">{l.n ?? ""}</span>
          <code>{l.text || " "}</code>
        </li>
      ))}
    </ol>
  );
}

// ------------------------------------------------------------------ breadcrumbs

function crumbTime(t: Breadcrumb["timestamp"]): number | null {
  if (t === null || t === undefined) return null;
  if (typeof t === "number") return t < 1e12 ? t * 1000 : t;
  const n = Number(t);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  const p = Date.parse(t);
  return Number.isFinite(p) ? p : null;
}

function Breadcrumbs({ crumbs }: { crumbs: Breadcrumb[] }) {
  const [all, setAll] = useState(false);
  const LIMIT = 25;
  const shown = all ? crumbs : crumbs.slice(-LIMIT);
  return (
    <>
      {crumbs.length > LIMIT && !all ? (
        <button type="button" className="btn btn-small btn-ghost crumb-more" onClick={() => setAll(true)}>
          Show {crumbs.length - LIMIT} older
        </button>
      ) : null}
      <div className="table-scroll">
        <div className="data-table crumbs-table">
          <div className="table-head">
            <span>Time</span>
            <span>Category</span>
            <span>Level</span>
            <span>Message</span>
          </div>
          {shown.map((c, i) => {
            const t = crumbTime(c.timestamp);
            const data = !isEmptyValue(c.data) ? pretty(c.data) : null;
            return (
              <div className="table-row" key={i}>
                <span className="secondary mono-small" title={t ? iso(t) : ""}>
                  {t ? clock(t) : "–"}
                </span>
                <span className="truncate">{c.category ?? c.type ?? "–"}</span>
                <span>
                  <span className="level-text" data-level={normalizeLevel(c.level)}>
                    {normalizeLevel(c.level)}
                  </span>
                </span>
                <span className="crumb-msg">
                  {c.message ? <span>{c.message}</span> : null}
                  {data ? <code className="crumb-data">{data.length > 400 ? `${data.slice(0, 400)}…` : data}</code> : null}
                  {!c.message && !data ? <span className="faint">–</span> : null}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------------ tags

function TagSummary({ tags }: { tags: Record<string, Record<string, number>> }) {
  const entries = Object.entries(tags ?? {});
  if (!entries.length) return <Empty>No tags.</Empty>;
  return (
    <div className="tag-summary">
      {entries.map(([name, values]) => {
        const rows = Object.entries(values).sort((a, b) => b[1] - a[1]);
        const total = rows.reduce((s, [, n]) => s + n, 0) || 1;
        return (
          <div className="tag-group" key={name}>
            <h3>{name}</h3>
            <ul>
              {rows.slice(0, 5).map(([v, n]) => (
                <li key={v} title={`${v}: ${full(n)}`}>
                  <span className="tag-bar" style={{ width: `${(n / total) * 100}%` }} />
                  <span className="tag-value">{v || "(empty)"}</span>
                  <span className="tag-pct">{Math.round((n / total) * 100)}%</span>
                </li>
              ))}
              {rows.length > 5 ? <li className="faint tag-more">+{rows.length - 5} more</li> : null}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

// --------------------------------------------------------------- recent events

function RecentEvents({ issueId, selected, onSelect }: { issueId: number; selected: string | null; onSelect: (id: string) => void }) {
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const LIMIT = 25;

  async function load(before?: number) {
    setLoading(true);
    setError(null);
    try {
      const r = await api<{ events: EventSummary[] }>(`/api/v1/issues/${issueId}/events${qs({ limit: LIMIT, before })}`);
      setEvents((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        return [...(before ? prev : []), ...r.events.filter((e) => !before || !seen.has(e.id))];
      });
      setDone(r.events.length < LIMIT);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issueId]);

  if (error && !events.length) return <ErrorBox error={error} onRetry={() => void load()} />;
  if (loading && !events.length) return <Loading />;
  if (!events.length) return <Empty>No events.</Empty>;

  const oldest = events[events.length - 1]?.timestamp;
  return (
    <div className="event-list">
      {events.map((e) => (
        <button key={e.id} type="button" className="event-item" data-active={e.id === selected ? "true" : undefined} onClick={() => onSelect(e.id)}>
          <LevelDot level={e.level} />
          <span className="event-item-main">
            <span className="truncate">{e.title ?? e.id}</span>
            <span className="sub truncate">{[e.release, e.environment, e.url].filter(Boolean).join(" · ") || e.id.slice(0, 12)}</span>
          </span>
          <span className="secondary">
            <RelTime ms={e.timestamp} />
          </span>
        </button>
      ))}
      {error ? <ErrorBox error={error} /> : null}
      {!done && oldest ? (
        <button type="button" className="btn btn-small btn-ghost" disabled={loading} onClick={() => void load(oldest)}>
          {loading ? "Loading…" : "Load older"}
        </button>
      ) : null}
    </div>
  );
}
