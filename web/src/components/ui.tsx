import { useState, type ReactNode } from "react";
import { iso, normalizeLevel, pretty, relative } from "../format";
import { useNow } from "../hooks";

export function Wordmark() {
  return (
    <span className="wordmark">
      <svg width="16" height="20" viewBox="0 0 16 20" fill="none" aria-hidden="true">
        <path opacity="0.25" d="M12 16H4V10H12V16Z" fill="currentColor" />
        <path d="M12 4H4V16H12V4ZM16 20H0V0H16V20Z" fill="currentColor" />
      </svg>
      <span className="wordmark-text">BEELOGS</span>
    </span>
  );
}

export function Pattern({ className = "" }: { className?: string }) {
  return <div className={`pattern ${className}`} aria-hidden="true" />;
}

export function SectionTitle({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="section-head">
      <h2 className="section-title">
        <strong>{title}</strong> {children ? <span>{children}</span> : null}
      </h2>
      {actions ? <div className="section-actions">{actions}</div> : null}
    </div>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
  className = "",
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`section ${className}`}>
      {title ? (
        <SectionTitle title={title} actions={actions}>
          {description}
        </SectionTitle>
      ) : null}
      {children}
    </section>
  );
}

export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-head-row">
        <div className="page-head-copy">
          <h1>{title}</h1>
          {children ? <p>{children}</p> : null}
        </div>
        {actions ? <div className="page-head-actions">{actions}</div> : null}
      </div>
      <Pattern />
    </header>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="state state-loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}…
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="state state-error" role="alert">
      <span>{error}</span>
      {onRetry ? (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="state state-empty">{children}</div>;
}

export function RelTime({ ms }: { ms: number | null | undefined }) {
  const now = useNow();
  if (ms === null || ms === undefined) return <span className="faint">–</span>;
  return (
    <time dateTime={iso(ms)} title={iso(ms)}>
      {relative(ms, Math.max(now, Date.now()))}
    </time>
  );
}

export function LevelDot({ level }: { level: string | null | undefined }) {
  const l = normalizeLevel(level);
  return <span className="level-dot" data-level={l} title={l} aria-label={l} />;
}

export function LevelBadge({ level }: { level: string | null | undefined }) {
  const l = normalizeLevel(level);
  return (
    <span className="level-badge" data-level={l}>
      {l}
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className="status-badge" data-status={status}>
      {status}
    </span>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        // ignore
      }
      ta.remove();
    }
    setDone(true);
    window.setTimeout(() => setDone(false), 1400);
  }
  return (
    <button type="button" className="btn btn-small btn-copy" onClick={() => void copy()} aria-live="polite">
      {done ? "Copied" : label}
    </button>
  );
}

export function CodeBlock({ code, copy = true, className = "" }: { code: string; copy?: boolean; className?: string }) {
  return (
    <div className={`code-block ${className}`}>
      {copy ? (
        <div className="code-block-actions">
          <CopyButton text={code} />
        </div>
      ) : null}
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export interface FilterOption<T extends string> {
  value: T;
  label: string;
}

/** The quiet text-button filter group from the reference ("product" = dot marker, "range" = boxed). */
export function FilterGroup<T extends string>({
  options,
  value,
  onChange,
  variant = "product",
  label,
}: {
  options: FilterOption<T>[];
  value: T;
  onChange: (v: T) => void;
  variant?: "product" | "range";
  label: string;
}) {
  return (
    <div className="usage-filter" data-variant={variant} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          data-active={o.value === value ? "true" : undefined}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Key/value table for arbitrary JSON objects (nested values become compact JSON). */
export function KeyValue({ data }: { data: unknown }) {
  if (data === null || data === undefined) return <Empty>None.</Empty>;
  if (!isPlainObject(data)) return <CodeBlock code={pretty(data)} copy={false} />;
  const entries = Object.entries(data).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!entries.length) return <Empty>None.</Empty>;
  return (
    <dl className="kv">
      {entries.map(([k, v]) => (
        <div className="kv-row" key={k}>
          <dt>{k}</dt>
          <dd>
            {typeof v === "object" ? <pre className="kv-json">{pretty(v)}</pre> : <span className="kv-text">{String(v)}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (isPlainObject(v)) return Object.keys(v).length === 0;
  return false;
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  label,
  className = "",
}: {
  value: T;
  onChange: (v: T) => void;
  options: FilterOption<T>[];
  label: string;
  className?: string;
}) {
  return (
    <label className={`field field-select ${className}`}>
      <span className="field-label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
