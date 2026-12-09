import { useEffect, useRef } from "react";
import type { Project, ProjectUsage } from "../api";
import { ThemeToggle } from "../components/Header";
import { DeleteProject, NewProjectForm, ResetQuota, SettingsForm, Snippets, UsageView } from "../components/ProjectConfig";
import { CodeBlock, CopyButton, Empty, ErrorBox, Loading, PageHead, Section } from "../components/ui";
import { bytes, compact } from "../format";
import { invalidateProjects, loadProjects, useApi, useProjects } from "../hooks";
import { Link, setQuery, useLocation } from "../router";
import type { ThemeChoice } from "../theme";

const MCP_TOOLS: [string, string][] = [
  ["guide", "the full manual: add an app, read errors and logs, triage, troubleshoot, limits"],
  ["overview", "open errors, new issues, regressions and per-project counts for a window"],
  ["list_projects / get_project", "projects; one project's DSN, usage, drops and setup snippet"],
  ["create_project / update_project", "new project with DSN + snippet; limits, retention, ingest on/off"],
  ["list_issues", "grouped errors, filter by project, status, time, text"],
  ["get_issue", "stack trace, breadcrumbs, tags and context of the latest event"],
  ["list_events / get_event", "individual occurrences"],
  ["search_logs", "full-text log search by project, level, time window, trace id"],
  ["set_issue_status", "resolve, reopen or ignore one or many errors"],
];

export function SettingsPage({ theme, onTheme, onLogout }: { theme: ThemeChoice; onTheme: (c: ThemeChoice) => void; onLogout: () => void }) {
  const { search } = useLocation();
  const selected = search.get("project");
  const { projects, error } = useProjects();
  const origin = window.location.origin;

  return (
    <>
      <PageHead title="Settings">Projects, agent access and this session.</PageHead>

      <Section title="Projects." description="DSN, setup snippet, limits and retention.">
        <div className="settings-new">
          <NewProjectForm />
        </div>
        {error && !projects ? (
          <ErrorBox error={error} onRetry={() => void loadProjects(true)} />
        ) : !projects ? (
          <Loading />
        ) : !projects.length ? (
          <Empty>No projects yet. Create the first one above.</Empty>
        ) : (
          <div className="project-list">
            {projects.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                open={selected === p.name || selected === String(p.id)}
                onToggle={(o) => setQuery({ project: o ? p.name : null })}
              />
            ))}
          </div>
        )}
      </Section>

      <Section title="Agents." description="Coding agents read everything and resolve errors over MCP.">
        <div className="agent-setup">
          <p className="muted">
            Endpoint <code>{origin}/mcp</code>, auth <code>Authorization: Bearer &lt;admin token&gt;</code>. The token lives in{" "}
            <code>~/.config/beelogs/admin-token</code>; never paste it into chat.
          </p>
          <div className="snippet-part">
            <span className="field-label">Claude Code (all projects)</span>
            <CodeBlock
              code={`claude mcp add --transport http --scope user beelogs ${origin}/mcp \\\n  --header "Authorization: Bearer $(cat ~/.config/beelogs/admin-token)"`}
            />
          </div>
          <div className="snippet-part">
            <span className="field-label">Codex (~/.codex/config.toml, with BEELOGS_TOKEN exported)</span>
            <CodeBlock code={`[mcp_servers.beelogs]\nurl = "${origin}/mcp"\nbearer_token_env_var = "BEELOGS_TOKEN"`} />
          </div>
          <dl className="kv">
            {MCP_TOOLS.map(([name, what]) => (
              <div className="kv-row" key={name}>
                <dt>
                  <code>{name}</code>
                </dt>
                <dd className="muted">{what}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>

      <Section title="Session.">
        <div className="setting-row setting-row-last">
          <div>
            <strong>Theme</strong>
          </div>
          <ThemeToggle value={theme} onChange={onTheme} />
        </div>
        <div className="setting-row setting-row-last">
          <div>
            <strong>Signed in with the admin token</strong>
            <p className="faint small">The session cookie lasts 30 days.</p>
          </div>
          <button type="button" className="btn" onClick={onLogout}>
            Log out
          </button>
        </div>
      </Section>
    </>
  );
}

function limitsText(l: Project["limits"]): string {
  return `${l.ratePerMin ? compact(l.ratePerMin) : "∞"}/min · ${l.dailyItems ? compact(l.dailyItems) : "∞"}/day · ${l.dailyBytes ? bytes(l.dailyBytes) : "∞"}/day`;
}

function ProjectCard({ project, open, onToggle }: { project: Project; open: boolean; onToggle: (open: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    // Only when it opens from a link, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="project-row" ref={ref} data-open={open ? "true" : undefined}>
      <div className="project-row-head">
        <Link to={`/projects/${encodeURIComponent(project.name)}`} className="name">
          {project.name}
        </Link>
        <span className="chip">{project.platform ?? "—"}</span>
        {!project.active ? (
          <span className="status-badge" data-status="ignored">
            paused
          </span>
        ) : null}
        <span className="project-limits faint">{limitsText(project.limits)}</span>
        <button type="button" className="btn btn-small" onClick={() => onToggle(!open)} aria-expanded={open}>
          {open ? "Close" : "Configure"}
        </button>
      </div>
      <div className="dsn-line">
        <code className="dsn" title={project.dsn}>
          {project.dsn}
        </code>
        <CopyButton text={project.dsn} label="Copy DSN" />
      </div>
      {open ? <ProjectConfig id={project.id} /> : null}
    </div>
  );
}

function ProjectConfig({ id }: { id: number }) {
  const { data, error, reload, setData } = useApi<{ project: Project; usage: ProjectUsage | null }>(`/api/v1/projects/${id}`);
  if (error && !data) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const { project, usage } = data;
  const update = (p: Project) => {
    setData({ ...data, project: { ...p, snippets: p.snippets ?? project.snippets } });
    invalidateProjects();
  };
  return (
    <div className="project-config">
      <div className="config-block">
        <h3>Setup</h3>
        <Snippets project={project} />
      </div>
      <div className="config-block">
        <div className="config-head">
          <h3>Usage</h3>
          <ResetQuota id={project.id} onDone={reload} />
        </div>
        <UsageView usage={usage} />
      </div>
      <div className="config-block">
        <h3>Limits and retention</h3>
        <SettingsForm project={project} onSaved={update} />
      </div>
      <div className="config-block">
        <h3>Delete</h3>
        <DeleteProject project={project} />
      </div>
    </div>
  );
}
