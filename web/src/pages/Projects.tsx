import { useState, type FormEvent } from "react";
import { api, type Project } from "../api";
import { CopyButton, Empty, ErrorBox, Loading, PageHead, Section, Select } from "../components/ui";
import { bytes, compact } from "../format";
import { errorMessage, invalidateProjects, loadProjects, useProjects } from "../hooks";
import { Link, navigate } from "../router";

export const PLATFORMS = [
  { value: "browser", label: "Browser (JS)" },
  { value: "react", label: "React" },
  { value: "nextjs", label: "Next.js" },
  { value: "node", label: "Node.js" },
  { value: "python", label: "Python" },
  { value: "cloudflare", label: "Cloudflare Workers" },
  { value: "otlp", label: "OpenTelemetry (OTLP)" },
];

export const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;

export function limitsText(l: Project["limits"]): string {
  const rate = l.ratePerMin ? `${compact(l.ratePerMin)}/min` : "∞/min";
  const items = l.dailyItems ? `${compact(l.dailyItems)}/day` : "∞/day";
  const b = l.dailyBytes ? `${bytes(l.dailyBytes)}/day` : "∞ bytes";
  return `${rate} · ${items} · ${b}`;
}

export function ProjectsPage() {
  const { projects, error } = useProjects();
  return (
    <>
      <PageHead title="Projects">Each project gets its own DSN, limits and retention.</PageHead>
      <Section title="New project." description="Lowercase name, letters, digits, dot, dash or underscore.">
        <NewProjectForm />
      </Section>
      <Section title="All projects." description={projects ? `${projects.length} total.` : undefined}>
        {error && !projects ? (
          <ErrorBox error={error} onRetry={() => void loadProjects(true)} />
        ) : !projects ? (
          <Loading />
        ) : !projects.length ? (
          <Empty>No projects yet. Create the first one above.</Empty>
        ) : (
          <div className="project-list">
            {projects.map((p) => (
              <div className="project-row" key={p.id}>
                <div className="project-row-head">
                  <Link to={`/projects/${p.id}`} className="name">
                    {p.name}
                  </Link>
                  <span className="chip">{p.platform ?? "—"}</span>
                  {!p.active ? (
                    <span className="status-badge" data-status="ignored">
                      paused
                    </span>
                  ) : null}
                  <span className="project-limits faint">{limitsText(p.limits)}</span>
                </div>
                <div className="dsn-line">
                  <code className="dsn" title={p.dsn}>
                    {p.dsn}
                  </code>
                  <CopyButton text={p.dsn} label="Copy DSN" />
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

function NewProjectForm() {
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState("browser");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = NAME_RE.test(name);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) {
      setError("Name must be lowercase and match ^[a-z0-9][a-z0-9._-]{0,62}$");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ project: Project }>("/api/v1/projects", { method: "POST", body: { name, platform } });
      invalidateProjects();
      navigate(`/projects/${r.project.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="inline-form" onSubmit={(e) => void submit(e)}>
      <label className="field">
        <span className="field-label">Name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value.toLowerCase())}
          placeholder="my-app"
          maxLength={63}
          spellCheck={false}
          autoCapitalize="off"
          aria-invalid={name && !valid ? true : undefined}
        />
      </label>
      <Select label="Platform" value={platform} options={PLATFORMS} onChange={setPlatform} />
      <button type="submit" className="btn btn-primary" disabled={busy || !valid}>
        {busy ? "Creating…" : "Create project"}
      </button>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
