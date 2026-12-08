import { useEffect, useState, type FormEvent } from "react";
import { api, type Project, type ProjectUsage } from "../api";
import { CodeBlock, CopyButton, Empty, ErrorBox, FilterGroup, Loading, PageHead, RelTime, Section, Select } from "../components/ui";
import { bytes, full } from "../format";
import { errorMessage, invalidateProjects, useApi } from "../hooks";
import { Link, navigate } from "../router";
import { NAME_RE, PLATFORMS } from "./Projects";

interface ProjectResponse {
  project: Project;
  usage: ProjectUsage | null;
}

export function ProjectDetailPage({ id }: { id: string }) {
  const { data, error, reload, setData } = useApi<ProjectResponse>(`/api/v1/projects/${encodeURIComponent(id)}`);

  if (error && !data) {
    return (
      <>
        <Back />
        <Section>
          <ErrorBox error={error} onRetry={reload} />
        </Section>
      </>
    );
  }
  if (!data) return <Loading />;

  const { project, usage } = data;
  const update = (p: Project) => {
    setData({ ...data, project: { ...p, snippets: p.snippets ?? project.snippets } });
    invalidateProjects();
  };

  return (
    <>
      <Back />
      <PageHead title={project.name}>
        {project.platform ?? "No platform"} · {project.active ? "active" : <span className="text-warn">paused</span>} · created{" "}
        <RelTime ms={project.createdAt} />
      </PageHead>

      <Section title="DSN." description="Point any Sentry SDK here.">
        <div className="dsn-line dsn-line-large">
          <code className="dsn" title={project.dsn}>
            {project.dsn}
          </code>
          <CopyButton text={project.dsn} label="Copy DSN" />
        </div>
        <p className="faint small">
          Public key <code>{project.publicKey}</code>
        </p>
      </Section>

      <Section title="Setup." description="Install and initialise the SDK.">
        <Snippets project={project} />
      </Section>

      <Section title="Usage." description="Current minute and day against this project's limits." actions={<ResetQuota id={project.id} onDone={reload} />}>
        <UsageView usage={usage} />
      </Section>

      <Section title="Settings." description="Limits, retention and ingest switch.">
        <SettingsForm project={project} onSaved={update} />
      </Section>

      <Section title="Danger zone." description="Deleting removes the project and all of its data.">
        <DeleteProject project={project} />
      </Section>
    </>
  );
}

function Back() {
  return (
    <div className="back-link">
      <Link to="/projects">← Projects</Link>
    </div>
  );
}

function Snippets({ project }: { project: Project }) {
  const snippets = project.snippets ?? [];
  const [tab, setTab] = useState(snippets[0]?.id ?? "");
  useEffect(() => {
    if (!snippets.some((s) => s.id === tab) && snippets[0]) setTab(snippets[0].id);
  }, [snippets, tab]);
  if (!snippets.length) return <Empty>No snippets for this platform.</Empty>;
  const active = snippets.find((s) => s.id === tab) ?? snippets[0];
  if (!active) return null;
  return (
    <div className="snippets">
      <div className="tabs" role="tablist">
        {snippets.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={s.id === active.id} data-active={s.id === active.id ? "true" : undefined} onClick={() => setTab(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      {active.install ? (
        <div className="snippet-part">
          <span className="field-label">Install</span>
          <CodeBlock code={active.install} className="code-install" />
        </div>
      ) : null}
      <div className="snippet-part">
        <span className="field-label">{active.lang}</span>
        <CodeBlock code={active.code} />
      </div>
    </div>
  );
}

function Meter({ label, used, limit, fmt }: { label: string; used: number; limit: number | null; fmt: (n: number) => string }) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  const tone = !limit ? "none" : pct >= 100 ? "over" : pct >= 80 ? "high" : "ok";
  return (
    <div className="meter" data-tone={tone}>
      <div className="meter-head">
        <span>{label}</span>
        <span>
          <b>{fmt(used)}</b>
          <span className="faint"> / {limit ? fmt(limit) : "unlimited"}</span>
        </span>
      </div>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function UsageView({ usage }: { usage: ProjectUsage | null }) {
  if (!usage) return <Empty>No usage recorded yet.</Empty>;
  return (
    <div className="meters">
      <Meter label={`This minute · resets in ${Math.max(0, Math.round(usage.minute.resetsIn))}s`} used={usage.minute.items} limit={usage.limits.ratePerMin} fmt={full} />
      <Meter label={`Items today (${usage.day.day})`} used={usage.day.items} limit={usage.limits.dailyItems} fmt={full} />
      <Meter label="Bytes today" used={usage.day.bytes} limit={usage.limits.dailyBytes} fmt={bytes} />
      {!usage.limits.active ? <p className="text-warn small">Ingest is paused for this project.</p> : null}
    </div>
  );
}

function ResetQuota({ id, onDone }: { id: number; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function reset() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/projects/${id}/reset-quota`, { method: "POST" });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="button-row">
      {error ? <span className="form-error">{error}</span> : null}
      <button type="button" className="btn btn-small" disabled={busy} onClick={() => void reset()}>
        {busy ? "Resetting…" : "Reset quota"}
      </button>
    </span>
  );
}

const MB = 1024 * 1024;

function numOrNull(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

function SettingsForm({ project, onSaved }: { project: Project; onSaved: (p: Project) => void }) {
  const init = () => ({
    name: project.name,
    platform: project.platform ?? "",
    rate: project.limits.ratePerMin?.toString() ?? "",
    items: project.limits.dailyItems?.toString() ?? "",
    mb: project.limits.dailyBytes ? String(Math.round((project.limits.dailyBytes / MB) * 100) / 100) : "",
    logDays: project.retention.logDays?.toString() ?? "",
    eventDays: project.retention.eventDays?.toString() ?? "",
  });
  const [f, setF] = useState(init);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [activeBusy, setActiveBusy] = useState(false);

  useEffect(() => {
    setF(init());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const set = (k: keyof ReturnType<typeof init>) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (!NAME_RE.test(f.name)) {
      setMsg({ ok: false, text: "Invalid name." });
      return;
    }
    const rate = numOrNull(f.rate);
    const items = numOrNull(f.items);
    const mb = numOrNull(f.mb);
    const logDays = numOrNull(f.logDays);
    const eventDays = numOrNull(f.eventDays);
    if ([rate, items, mb].some((n) => n === null || Number.isNaN(n) || n <= 0)) {
      setMsg({ ok: false, text: "Limits must be positive numbers." });
      return;
    }
    if ([logDays, eventDays].some((n) => n !== null && (Number.isNaN(n) || n < 1))) {
      setMsg({ ok: false, text: "Retention must be at least 1 day, or blank for the default." });
      return;
    }
    const next: Record<string, unknown> = {
      name: f.name,
      platform: f.platform || null,
      rateLimitPerMin: Math.round(rate ?? 0),
      dailyQuotaItems: Math.round(items ?? 0),
      dailyQuotaBytes: Math.round((mb ?? 0) * MB),
      logRetentionDays: logDays === null ? null : Math.round(logDays),
      eventRetentionDays: eventDays === null ? null : Math.round(eventDays),
    };
    const prev: Record<string, unknown> = {
      name: project.name,
      platform: project.platform ?? null,
      rateLimitPerMin: project.limits.ratePerMin,
      dailyQuotaItems: project.limits.dailyItems,
      dailyQuotaBytes: project.limits.dailyBytes,
      logRetentionDays: project.retention.logDays,
      eventRetentionDays: project.retention.eventDays,
    };
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next)) {
      // Bytes are entered in MB; ignore rounding noise from the MB conversion.
      if (k === "dailyQuotaBytes" && typeof prev[k] === "number" && Math.abs((prev[k] as number) - (v as number)) < MB / 200) continue;
      if (prev[k] !== v) body[k] = v;
    }
    if (!Object.keys(body).length) {
      setMsg({ ok: true, text: "No changes." });
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ project: Project }>(`/api/v1/projects/${project.id}`, { method: "PATCH", body });
      onSaved(r.project);
      setMsg({ ok: true, text: "Saved." });
    } catch (err) {
      setMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function setActive(active: boolean) {
    setActiveBusy(true);
    setMsg(null);
    try {
      const r = await api<{ project: Project }>(`/api/v1/projects/${project.id}`, { method: "PATCH", body: { active } });
      onSaved(r.project);
    } catch (err) {
      setMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setActiveBusy(false);
    }
  }

  return (
    <div className="settings">
      <div className="setting-row">
        <div>
          <strong>Ingest</strong>
          <p className="faint small">When paused, the DSN rejects new events and logs.</p>
        </div>
        <FilterGroup
          label="Ingest"
          variant="range"
          options={[
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          value={project.active ? "on" : "off"}
          onChange={(v) => !activeBusy && void setActive(v === "on")}
        />
      </div>

      <form className="form-grid" onSubmit={(e) => void save(e)}>
        <label className="field">
          <span className="field-label">Name</span>
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} spellCheck={false} />
        </label>
        <Select label="Platform" value={f.platform} options={[{ value: "", label: "None" }, ...PLATFORMS]} onChange={(v) => setF({ ...f, platform: v })} />
        <label className="field">
          <span className="field-label">Rate limit / min</span>
          <input inputMode="numeric" value={f.rate} onChange={set("rate")} />
        </label>
        <label className="field">
          <span className="field-label">Daily items</span>
          <input inputMode="numeric" value={f.items} onChange={set("items")} />
        </label>
        <label className="field">
          <span className="field-label">Daily MB</span>
          <input inputMode="decimal" value={f.mb} onChange={set("mb")} />
        </label>
        <label className="field">
          <span className="field-label">Log retention (days)</span>
          <input inputMode="numeric" value={f.logDays} onChange={set("logDays")} placeholder="default" />
        </label>
        <label className="field">
          <span className="field-label">Event retention (days)</span>
          <input inputMode="numeric" value={f.eventDays} onChange={set("eventDays")} placeholder="default" />
        </label>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save settings"}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setF(init())}>
            Reset
          </button>
          {msg ? (
            <span className={msg.ok ? "form-ok" : "form-error"} role="status">
              {msg.text}
            </span>
          ) : null}
        </div>
        <p className="faint small form-note">Leave a retention field blank to use the server default.</p>
      </form>
    </div>
  );
}

function DeleteProject({ project }: { project: Project }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const match = typed === project.name;

  async function del(e: FormEvent) {
    e.preventDefault();
    if (!match) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/projects/${project.id}`, { method: "DELETE" });
      invalidateProjects();
      navigate("/projects");
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="danger" onSubmit={(e) => void del(e)}>
      <label className="field">
        <span className="field-label">
          Type <code>{project.name}</code> to confirm
        </span>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" />
      </label>
      <button type="submit" className="btn btn-danger" disabled={!match || busy}>
        {busy ? "Deleting…" : "Delete project and all data"}
      </button>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
