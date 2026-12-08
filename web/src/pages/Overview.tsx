import { Fragment, useMemo, useState } from "react";
import { qs, type DailyStats, type Overview, type OverviewProject } from "../api";
import { CompactIssueList, IssueLeaderboard } from "../components/IssueList";
import { Legend, StackedBarChart, type BarDatum, type Series } from "../components/StackedBarChart";
import { Empty, ErrorBox, FilterGroup, Loading, PageHead, Section } from "../components/ui";
import { bytes, colorAt, compact, full, megabytes } from "../format";
import { useApi } from "../hooks";
import { Link, setQuery, useLocation } from "../router";

type Window = "24h" | "7d" | "30d";
type Metric = "events" | "logs" | "dropped";

const WINDOWS: { value: Window; label: string }[] = [
  { value: "24h", label: "24H" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
];

const METRICS: { value: Metric; label: string }[] = [
  { value: "events", label: "Events" },
  { value: "logs", label: "Logs" },
  { value: "dropped", label: "Dropped" },
];

const WINDOW_TEXT: Record<Window, string> = { "24h": "last 24 hours", "7d": "last 7 days", "30d": "last 30 days" };

export function OverviewPage() {
  const { search } = useLocation();
  const win = (["24h", "7d", "30d"].includes(search.get("since") ?? "") ? search.get("since") : "24h") as Window;
  const [metric, setMetric] = useState<Metric>("events");

  const overview = useApi<Overview>(`/api/v1/overview${qs({ since: win })}`);
  const daily = useApi<DailyStats>("/api/v1/stats/daily?days=30");

  const nameMap = useMemo(() => {
    const m = new Map<number, { name: string }>();
    for (const p of overview.data?.projects ?? []) m.set(p.id, { name: p.name });
    return m;
  }, [overview.data]);

  // Stable colors: projects sorted by name, plus any ids only seen in daily stats.
  const series: Series[] = useMemo(() => {
    const ids = new Map<string, string>();
    for (const p of overview.data?.projects ?? []) ids.set(String(p.id), p.name);
    for (const d of daily.data?.days ?? []) for (const k of Object.keys(d.projects)) if (!ids.has(k)) ids.set(k, `#${k}`);
    return [...ids.entries()]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([key, label], i) => ({ key, label, color: colorAt(i) }));
  }, [overview.data, daily.data]);

  const bars: BarDatum[] = useMemo(
    () =>
      (daily.data?.days ?? []).map((d) => {
        const values: Record<string, number> = {};
        for (const [k, v] of Object.entries(d.projects)) values[k] = v[metric] ?? 0;
        return { day: d.day, values };
      }),
    [daily.data, metric],
  );

  const legend = series
    .map((s) => ({ ...s, total: bars.reduce((sum, b) => sum + (b.values[s.key] ?? 0), 0) }))
    .filter((s) => s.total > 0)
    .sort((a, b) => b.total - a.total);

  const ov = overview.data;

  return (
    <>
      <PageHead
        title="Overview"
        actions={
          <FilterGroup
            label="Time window"
            variant="range"
            options={WINDOWS}
            value={win}
            onChange={(v) => setQuery({ since: v === "24h" ? null : v })}
          />
        }
      >
        Errors, logs and quota across every project, {WINDOW_TEXT[win]}.
        {ov?.countersSinceDay ? <span className="faint"> Counters since {ov.countersSinceDay}.</span> : null}
      </PageHead>

      <Section title="Volume." description={`Stored ${metric} per day, by project. Last 30 days.`}>
        {daily.error ? (
          <ErrorBox error={daily.error} onRetry={daily.reload} />
        ) : !daily.data ? (
          <Loading />
        ) : (
          <>
            <StackedBarChart series={series} data={bars} unit={metric} label={`Daily ${metric} by project`} />
            <div className="chart-footer">
              <FilterGroup label="Metric" options={METRICS} value={metric} onChange={setMetric} />
              <Legend items={legend} />
            </div>
          </>
        )}
      </Section>

      {overview.error && !ov ? (
        <Section>
          <ErrorBox error={overview.error} onRetry={overview.reload} />
        </Section>
      ) : !ov ? (
        <Section>
          <Loading />
        </Section>
      ) : (
        <>
          <Section title="Top issues." description={`Most frequent issues, ${WINDOW_TEXT[win]}.`}>
            <IssueLeaderboard issues={ov.topIssues.slice(0, 12)} projects={nameMap} emptyText="No issues in this window. Quiet." />
          </Section>

          <Section title="Projects." description="Ingest, errors and quota per project.">
            <ProjectsTable projects={ov.projects} />
          </Section>

          <div className="split">
            <Section title="New issues." description="First seen in this window.">
              <CompactIssueList issues={ov.newIssues} projects={nameMap} emptyText="No new issues." timeField="first_seen" />
            </Section>
            <Section title="Regressions." description="Resolved issues that came back.">
              <CompactIssueList issues={ov.regressions} projects={nameMap} emptyText="No regressions." timeField="regressed_at" />
            </Section>
          </div>
        </>
      )}
    </>
  );
}

function breakdown(dropped: Record<string, number>, prefix: string): [string, number][] {
  return Object.entries(dropped)
    .filter(([k, v]) => k.startsWith(prefix) && v > 0)
    .map(([k, v]): [string, number] => [k.slice(prefix.length).replace(/_/g, " "), v])
    .sort((a, b) => b[1] - a[1]);
}

function DroppedCell({ total, parts, onToggle, open }: { total: number; parts: [string, number][]; onToggle: () => void; open: boolean }) {
  if (!total) return <span className="secondary faint">0</span>;
  return (
    <button
      type="button"
      className="dropped-cell"
      data-open={open ? "true" : undefined}
      title={parts.map(([k, v]) => `${k}: ${full(v)}`).join("\n") || undefined}
      onClick={onToggle}
      aria-expanded={open}
    >
      {compact(total)}
      <span aria-hidden="true">{open ? "−" : "+"}</span>
    </button>
  );
}

function ProjectsTable({ projects }: { projects: OverviewProject[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!projects.length)
    return (
      <Empty>
        No projects yet. <Link to="/projects">Create one</Link> to start collecting.
      </Empty>
    );
  return (
    <div className="table-scroll">
      <div className="data-table projects-overview">
        <div className="table-head">
          <span>Project</span>
          <span className="num">Events</span>
          <span className="num">Errors</span>
          <span className="num">Err/h</span>
          <span className="num">Logs</span>
          <span className="num">Accepted</span>
          <span className="num">Dropped items</span>
          <span className="num">Dropped req.</span>
          <span className="num">Unresolved</span>
        </div>
        {projects.map((p) => {
          const items = breakdown(p.dropped ?? {}, "dropped_items.");
          const reqs = breakdown(p.dropped ?? {}, "dropped_requests.");
          const isOpen = open === p.id;
          return (
            <Fragment key={p.id}>
              <div className="table-row">
                <Link to={`/projects/${p.id}`} className="name">
                  {p.name}
                </Link>
                <span className="value" title={full(p.events)}>
                  {compact(p.events)}
                </span>
                <span className="value" title={full(p.errors)}>
                  {compact(p.errors)}
                </span>
                <span className="secondary">{p.errorsPerHour ? p.errorsPerHour.toFixed(p.errorsPerHour < 10 ? 1 : 0) : "0"}</span>
                <span className="value" title={full(p.logs)}>
                  {compact(p.logs)}
                </span>
                <span className="secondary" title={bytes(p.acceptedBytes)}>
                  {megabytes(p.acceptedBytes)}
                </span>
                <DroppedCell total={p.droppedItems} parts={items} open={isOpen} onToggle={() => setOpen(isOpen ? null : p.id)} />
                <DroppedCell total={p.droppedRequests} parts={reqs} open={isOpen} onToggle={() => setOpen(isOpen ? null : p.id)} />
                <span className="value">
                  {p.unresolvedIssues ? (
                    <Link to={`/issues?project=${p.id}`} className="link-quiet">
                      {compact(p.unresolvedIssues)}
                    </Link>
                  ) : (
                    <span className="faint">0</span>
                  )}
                </span>
              </div>
              {isOpen ? (
                <div className="table-row table-row-detail">
                  <DropList title="Dropped items" parts={items} />
                  <DropList title="Dropped requests" parts={reqs} />
                </div>
              ) : null}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function DropList({ title, parts }: { title: string; parts: [string, number][] }) {
  return (
    <div className="drop-list">
      <span className="faint">{title}</span>
      {parts.length ? (
        <ul>
          {parts.map(([k, v]) => (
            <li key={k}>
              <span>{k}</span>
              <b>{full(v)}</b>
            </li>
          ))}
        </ul>
      ) : (
        <span className="faint">None.</span>
      )}
    </div>
  );
}
