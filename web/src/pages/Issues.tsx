import { useEffect, useState } from "react";
import { qs, type Issue } from "../api";
import { Empty, ErrorBox, FilterGroup, LevelDot, Loading, PageHead, RelTime, Section, Select, StatusBadge } from "../components/ui";
import { compact, full } from "../format";
import { useApi, useDebounced, useProjects } from "../hooks";
import { Link, setQuery, useLocation } from "../router";

const PAGE = 50;

type Status = "unresolved" | "resolved" | "ignored" | "all";
const STATUSES: { value: Status; label: string }[] = [
  { value: "unresolved", label: "Unresolved" },
  { value: "resolved", label: "Resolved" },
  { value: "ignored", label: "Ignored" },
  { value: "all", label: "All" },
];

type Sort = "last_seen" | "first_seen" | "count";
const SORTS: { value: Sort; label: string }[] = [
  { value: "last_seen", label: "Last seen" },
  { value: "first_seen", label: "First seen" },
  { value: "count", label: "Events" },
];

const SINCES = [
  { value: "", label: "Any time" },
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "Last 24h" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
];

function pick<T extends string>(v: string | null, allowed: readonly { value: T }[], fallback: T): T {
  return allowed.some((a) => a.value === v) ? (v as T) : fallback;
}

export function IssuesPage() {
  const { search } = useLocation();
  const { projects, byId } = useProjects();

  const status = pick(search.get("status"), STATUSES, "unresolved");
  const sort = pick(search.get("sort"), SORTS, "last_seen");
  const since = pick(search.get("since"), SINCES, "");
  const project = search.get("project") ?? "";
  const q = search.get("q") ?? "";
  const offset = Math.max(0, Number(search.get("offset")) || 0);

  const [text, setText] = useState(q);
  const debounced = useDebounced(text, 300);
  useEffect(() => {
    if (debounced !== q) setQuery({ q: debounced, offset: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const url = `/api/v1/issues${qs({ project, status, since, sort, q, limit: PAGE, offset })}`;
  const { data, error, loading, reload } = useApi<{ issues: Issue[]; total: number }>(url);

  const projectOptions = [{ value: "", label: "All projects" }, ...(projects ?? []).map((p) => ({ value: String(p.id), label: p.name }))];

  const total = data?.total ?? 0;
  const issues = data?.issues ?? [];

  return (
    <>
      <PageHead title="Issues">Grouped errors across projects. {data ? <span className="faint">{full(total)} matching.</span> : null}</PageHead>

      <Section className="section-tight">
        <div className="toolbar">
          <FilterGroup label="Status" options={STATUSES} value={status} onChange={(v) => setQuery({ status: v === "unresolved" ? null : v, offset: null })} />
          <div className="toolbar-fields">
            <label className="field field-search">
              <span className="field-label">Search</span>
              <input type="search" placeholder="Title, culprit, type…" value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <Select label="Project" value={project} options={projectOptions} onChange={(v) => setQuery({ project: v, offset: null })} />
            <Select label="Sort" value={sort} options={SORTS} onChange={(v) => setQuery({ sort: v === "last_seen" ? null : v, offset: null })} />
            <Select label="Since" value={since} options={SINCES} onChange={(v) => setQuery({ since: v, offset: null })} />
          </div>
        </div>

        {error ? (
          <ErrorBox error={error} onRetry={reload} />
        ) : !data ? (
          <Loading />
        ) : !issues.length ? (
          <Empty>{q || project || since || status !== "unresolved" ? "No issues match these filters." : "No unresolved issues. Nice."}</Empty>
        ) : (
          <div className={`data-table issues-table${loading ? " is-loading" : ""}`}>
            <div className="table-head">
              <span aria-hidden="true" />
              <span>Issue</span>
              <span className="col-project">Project</span>
              <span className="num">Events</span>
              <span className="num col-first">First seen</span>
              <span className="num">Last seen</span>
              <span className="col-status">Status</span>
            </div>
            {issues.map((it) => (
              <Link key={it.id} to={`/issues/${it.id}`} className="table-row">
                <LevelDot level={it.level} />
                <span className="cell-main">
                  <span className="name">{it.title}</span>
                  <span className="sub">{it.culprit || it.value || it.type || " "}</span>
                </span>
                <span className="secondary col-project truncate">{byId.get(it.project_id)?.name ?? `#${it.project_id}`}</span>
                <span className="value" title={full(it.count)}>
                  {compact(it.count)}
                </span>
                <span className="secondary col-first">
                  <RelTime ms={it.first_seen} />
                </span>
                <span className="secondary">
                  <RelTime ms={it.last_seen} />
                </span>
                <span className="col-status">
                  <StatusBadge status={it.status} />
                </span>
              </Link>
            ))}
          </div>
        )}

        {data && total > 0 ? (
          <div className="pager">
            <span className="faint">
              {full(offset + 1)}–{full(Math.min(offset + issues.length, total))} of {full(total)}
            </span>
            <div className="pager-buttons">
              <button type="button" className="btn btn-small" disabled={offset === 0} onClick={() => setQuery({ offset: Math.max(0, offset - PAGE) || null })}>
                ← Prev
              </button>
              <button type="button" className="btn btn-small" disabled={offset + PAGE >= total} onClick={() => setQuery({ offset: offset + PAGE })}>
                Next →
              </button>
            </div>
          </div>
        ) : null}
      </Section>
    </>
  );
}
