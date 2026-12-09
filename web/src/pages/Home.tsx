import type { HomeStats, ProjectStats } from "../api";
import { Empty, ErrorBox, Loading, RelTime } from "../components/ui";
import { compact, full } from "../format";
import { useApi } from "../hooks";
import { Link } from "../router";

const REASONS: Record<string, string> = {
  rate_limited: "rate limit",
  quota_items: "daily quota",
  quota_bytes: "daily MB quota",
  inactive: "ingest paused",
  too_large: "too large",
};

export function rejectedText(by: Record<string, number>): string {
  return Object.entries(by)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${full(n)} ${REASONS[k] ?? k}`)
    .join(", ");
}

export function HomePage() {
  const { data, error, reload, loading } = useApi<HomeStats>("/api/v1/home?since=24h");

  if (error && !data)
    return (
      <section className="section">
        <ErrorBox error={error} onRetry={reload} />
      </section>
    );
  if (!data) return <Loading />;

  const t = data.totals;
  const projects = data.projects;
  const sub: string[] = [];
  sub.push(`${full(t.newIssues)} new`);
  if (t.regressions) sub.push(`${full(t.regressions)} came back`);
  sub.push(`${full(t.errors)} error ${t.errors === 1 ? "event" : "events"}`);
  sub.push(`${full(t.logs)} log lines`);

  return (
    <>
      <header className="hero">
        <div className="hero-stat" data-tone={t.openIssues ? "open" : "clear"}>
          <span className="hero-number">{full(t.openIssues)}</span>
          <span className="hero-label">
            open {t.openIssues === 1 ? "error" : "errors"}
            {t.openIssues ? (
              <span className="faint">
                {" "}
                in {t.projectsWithOpen} of {projects.length} {projects.length === 1 ? "project" : "projects"}
              </span>
            ) : (
              <span className="faint"> · all clear</span>
            )}
          </span>
        </div>
        <p className="hero-sub">
          <span className="faint">Last 24h:</span> {sub.join(" · ")}
          {t.rejected ? <span className="text-warn"> · {full(t.rejected)} requests rejected by limits</span> : null}
        </p>
        <div className="hero-actions">
          <button type="button" className="btn btn-small btn-ghost" onClick={reload} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">
            <strong>Projects.</strong> <span>Open errors are unresolved; the rest is the last 24 hours.</span>
          </h2>
        </div>
        {!projects.length ? (
          <Empty>
            No projects yet. <Link to="/settings">Create one in Settings</Link>.
          </Empty>
        ) : (
          <div className="table-scroll">
            <div className={`data-table home-table${loading ? " is-loading" : ""}`}>
              <div className="table-head">
                <span>Project</span>
                <span className="num">Open</span>
                <span className="num">New</span>
                <span className="num">Errors</span>
                <span className="num">Logs</span>
                <span className="num">Last event</span>
              </div>
              {projects.map((p) => (
                <ProjectRow key={p.id} p={p} />
              ))}
            </div>
          </div>
        )}
      </section>
    </>
  );
}

function ProjectRow({ p }: { p: ProjectStats }) {
  const to = `/projects/${encodeURIComponent(p.name)}`;
  return (
    <Link to={to} className="table-row" data-open={p.openIssues ? "true" : undefined}>
      <span className="cell-main">
        <span className="name">{p.name}</span>
        <span className="sub">
          {p.platform ?? "no platform"}
          {!p.active ? <span className="text-warn"> · ingest paused</span> : null}
          {p.rejected ? <span className="text-warn"> · rejected: {rejectedText(p.rejectedBy)}</span> : null}
        </span>
      </span>
      <span className="num value open-count" title={`${full(p.openIssues)} unresolved`}>
        {p.openIssues ? compact(p.openIssues) : <span className="faint">0</span>}
      </span>
      <span className="num secondary">{p.newIssues ? compact(p.newIssues) : <span className="faint">0</span>}</span>
      <span className="num secondary" title={full(p.errors)}>
        {p.errors ? compact(p.errors) : <span className="faint">0</span>}
      </span>
      <span className="num secondary" title={full(p.logs)}>
        {p.logs ? compact(p.logs) : <span className="faint">0</span>}
      </span>
      <span className="num secondary">{p.lastSeen ? <RelTime ms={p.lastSeen} /> : <span className="faint">never</span>}</span>
    </Link>
  );
}
