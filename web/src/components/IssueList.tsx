import type { Issue } from "../api";
import { compact, full } from "../format";
import { Link } from "../router";
import { Empty, LevelDot, Pattern, RelTime } from "./ui";

/** Ranked issue cards: top 3 featured, the rest compact. */
export function IssueLeaderboard({
  issues,
  projects,
  emptyText,
}: {
  issues: Issue[];
  projects: Map<number, { name: string }>;
  emptyText: string;
}) {
  if (!issues.length) return <Empty>{emptyText}</Empty>;
  const featured = issues.slice(0, 3);
  const rest = issues.slice(3);
  const name = (id: number) => projects.get(id)?.name ?? `#${id}`;
  return (
    <div className="leaderboard">
      <div className="leaderboard-grid">
        {featured.map((it, i) => (
          <Link key={it.id} to={`/issues/${it.id}`} className="leader-card" data-size="featured">
            <span className="rank">#{i + 1}</span>
            <div className="leader-body">
              <span className="leader-avatar" data-level={levelOf(it)}>
                {(name(it.project_id)[0] ?? "?").toUpperCase()}
              </span>
              <div className="leader-copy">
                <strong title={it.title}>{it.title}</strong>
                <div>
                  <span className="leader-value" title={`${full(it.window_count ?? it.count)} events in window`}>
                    {compact(it.window_count ?? it.count)} events
                  </span>
                </div>
                <div className="leader-meta">
                  <span className="truncate">{name(it.project_id)}</span>
                  <span>·</span>
                  <RelTime ms={it.last_seen} />
                </div>
              </div>
            </div>
          </Link>
        ))}
      </div>
      {rest.length ? (
        <>
          <Pattern className="leaderboard-pattern" />
          <div className="leaderboard-grid">
            {rest.map((it, i) => (
              <Link key={it.id} to={`/issues/${it.id}`} className="leader-card" data-size="compact">
                <div className="leader-body">
                  <span className="leader-avatar">{i + 4}</span>
                  <div className="leader-copy">
                    <strong title={it.title}>{it.title}</strong>
                    <div>
                      <span className="leader-value">{compact(it.window_count ?? it.count)}</span>
                      <span className="truncate">{name(it.project_id)}</span>
                      <RelTime ms={it.last_seen} />
                    </div>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function levelOf(it: Issue) {
  return (it.level ?? "error").toLowerCase();
}

/** Compact list of issues (used for new issues and regressions). */
export function CompactIssueList({
  issues,
  projects,
  emptyText,
  timeField = "first_seen",
}: {
  issues: Issue[];
  projects: Map<number, { name: string }>;
  emptyText: string;
  timeField?: "first_seen" | "last_seen" | "regressed_at";
}) {
  if (!issues.length) return <Empty>{emptyText}</Empty>;
  return (
    <div className="data-table compact-issues">
      {issues.map((it) => (
        <Link key={it.id} to={`/issues/${it.id}`} className="table-row">
          <LevelDot level={it.level} />
          <span className="cell-main">
            <span className="name">{it.title}</span>
            <span className="sub">
              {projects.get(it.project_id)?.name ?? `#${it.project_id}`}
              {it.culprit ? ` · ${it.culprit}` : ""}
            </span>
          </span>
          <span className="value">{compact(it.count)}</span>
          <span className="secondary">
            <RelTime ms={it[timeField] ?? it.last_seen} />
          </span>
        </Link>
      ))}
    </div>
  );
}
