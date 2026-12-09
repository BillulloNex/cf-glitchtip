import { useState } from "react";
import type { Breadcrumb, EventDetail, ExceptionInfo, Frame, Issue } from "../api";
import { clock, dateTime, iso, normalizeLevel, pretty } from "../format";
import { useApi } from "../hooks";
import { CodeBlock, CopyButton, ErrorBox, isEmptyValue, KeyValue, Loading, RelTime } from "./ui";

interface IssueResponse {
  issue: Issue;
  latestEvent: EventDetail | null;
  tags: Record<string, Record<string, number>>;
}

/** Inline detail for an issue row: latest event's exception chain, breadcrumbs, tags and context. */
export function IssueDetail({ id }: { id: string }) {
  const { data, error, reload } = useApi<IssueResponse>(`/api/v1/issues/${encodeURIComponent(id)}`);
  if (error && !data) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading label="Loading error" />;
  const { issue, latestEvent: ev, tags } = data;
  const exceptions = [...(ev?.exceptions ?? [])].reverse(); // main exception first

  const facts: [string, string | null][] = [
    ["first seen", issue.first_seen ? dateTime(issue.first_seen) : null],
    ["total", `${issue.count.toLocaleString("en-US")} event${issue.count === 1 ? "" : "s"}`],
    ["environment", ev?.environment ?? issue.environment],
    ["release", ev?.release ?? issue.last_release],
    ["regressed", issue.regressed_at ? dateTime(issue.regressed_at) : null],
  ];

  return (
    <div className="issue-detail">
      <div className="issue-facts">
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <span key={k}>
              <span className="faint">{k}</span> {v}
            </span>
          ))}
        <span className="issue-id">
          <span className="faint">id</span> <code>{issue.id}</code> <CopyButton text={issue.id} label="Copy id" />
        </span>
      </div>

      {!ev ? (
        <p className="faint small">No stored event (expired under retention).</p>
      ) : (
        <>
          {ev.message && (!exceptions.length || ev.message !== exceptions[0]?.value) ? <pre className="event-message">{ev.message}</pre> : null}
          {exceptions.map((ex, i) => (
            <ExceptionView key={i} ex={ex} caused={i > 0} />
          ))}
          {ev.breadcrumbs?.length ? <Breadcrumbs crumbs={ev.breadcrumbs} /> : null}
          <TagLine tags={tags} />
          <More event={ev} />
        </>
      )}
      {ev ? (
        <p className="faint small">
          Latest event <code>{ev.id.slice(0, 12)}</code> · <RelTime ms={ev.timestamp} /> · {iso(ev.timestamp)}
        </p>
      ) : null}
    </div>
  );
}

function TagLine({ tags }: { tags: Record<string, Record<string, number>> }) {
  const entries = Object.entries(tags ?? {}).filter(([k]) => k !== "environment" && k !== "release");
  if (!entries.length) return null;
  return (
    <div className="tag-line">
      {entries.slice(0, 16).map(([k, vals]) => {
        const top = Object.entries(vals).sort((a, b) => b[1] - a[1]);
        const rest = top.length - 1;
        return (
          <span key={k} className="chip" title={top.map(([v, n]) => `${v}: ${n}`).join("\n")}>
            <span className="faint">{k}</span> {top[0]?.[0] || "(empty)"}
            {rest > 0 ? <span className="faint">+{rest}</span> : null}
          </span>
        );
      })}
    </div>
  );
}

function More({ event }: { event: EventDetail }) {
  const blocks: [string, unknown][] = [
    ["request", event.request],
    ["user", event.user],
    ["contexts", event.contexts],
    ["extra", event.extra],
  ];
  const shown = blocks.filter(([, v]) => !isEmptyValue(v));
  return (
    <details className="more">
      <summary>Request, user, context and raw JSON</summary>
      <div className="more-body">
        {shown.map(([k, v]) => (
          <div key={k} className="more-group">
            <h3>{k}</h3>
            <KeyValue data={v} />
          </div>
        ))}
        <div className="more-group">
          <h3>raw</h3>
          <CodeBlock code={pretty(event.raw ?? event)} />
        </div>
      </div>
    </details>
  );
}

// ------------------------------------------------------------------ stack trace

type FrameGroup = { kind: "app"; frame: Frame; index: number } | { kind: "lib"; frames: Frame[] };

function groupFrames(frames: Frame[]): FrameGroup[] {
  const anyApp = frames.some((f) => f.inApp);
  const out: FrameGroup[] = [];
  frames.forEach((frame, index) => {
    if (frame.inApp || !anyApp) {
      out.push({ kind: "app", frame, index });
      return;
    }
    const last = out[out.length - 1];
    if (last && last.kind === "lib") last.frames.push(frame);
    else out.push({ kind: "lib", frames: [frame] });
  });
  return out;
}

function ExceptionView({ ex, caused }: { ex: ExceptionInfo; caused: boolean }) {
  const frames = [...(ex.frames ?? [])].reverse(); // crash frame first
  const groups = groupFrames(frames);
  let opened = false;
  return (
    <div className="exception">
      {caused ? <div className="caused-by">Caused by</div> : null}
      <div className="exception-head">
        <strong>{ex.type ?? "Error"}</strong>
        {ex.handled === false ? (
          <span className="status-badge" data-status="unhandled">
            unhandled
          </span>
        ) : null}
      </div>
      {ex.value ? <pre className="exception-value">{ex.value}</pre> : null}
      {frames.length ? (
        <div className="frames">
          {groups.map((g, i) => {
            if (g.kind === "lib") return <LibraryFrames key={`l${i}`} frames={g.frames} />;
            // Open the first in-app frame that has source context.
            const open = !opened && g.frame.inApp && !!g.frame.context;
            if (open) opened = true;
            return <FrameRow key={`a${g.index}`} frame={g.frame} defaultOpen={open} />;
          })}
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
      <button
        type="button"
        className="frame-head"
        onClick={() => hasContext && setOpen(!open)}
        disabled={!hasContext}
        aria-expanded={hasContext ? open : undefined}
      >
        <span className="frame-file">
          {frame.file ?? "<unknown>"}
          <span className="faint">{loc}</span>
        </span>
        {frame.function ? <span className="frame-fn">in {frame.function}</span> : null}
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
  const n = typeof t === "number" ? t : Number(t);
  if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
  const p = Date.parse(String(t));
  return Number.isFinite(p) ? p : null;
}

function Breadcrumbs({ crumbs }: { crumbs: Breadcrumb[] }) {
  const [all, setAll] = useState(false);
  const LIMIT = 8;
  const shown = all ? crumbs : crumbs.slice(-LIMIT);
  return (
    <div className="crumbs">
      <div className="crumbs-head">
        <span className="caused-by">Breadcrumbs</span>
        {crumbs.length > LIMIT ? (
          <button type="button" className="link-button small" onClick={() => setAll(!all)}>
            {all ? `Show last ${LIMIT}` : `Show all ${crumbs.length}`}
          </button>
        ) : null}
      </div>
      <ol className="crumb-list">
        {shown.map((c, i) => {
          const t = crumbTime(c.timestamp);
          const lv = normalizeLevel(c.level);
          const data = !isEmptyValue(c.data) ? pretty(c.data) : null;
          return (
            <li key={i}>
              <span className="faint">{t ? clock(t) : "–"}</span>
              <span className="level-text" data-level={lv}>
                {c.category ?? c.type ?? lv}
              </span>
              <span className="crumb-msg">
                {c.message ?? (data ? <code className="crumb-data">{data.length > 300 ? `${data.slice(0, 300)}…` : data}</code> : "–")}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
