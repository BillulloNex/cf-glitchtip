import { Link } from "../router";
import type { ThemeChoice } from "../theme";
import { Wordmark } from "./ui";

const NAV = [
  { to: "/", label: "Overview", match: (p: string) => p === "/" },
  { to: "/issues", label: "Issues", match: (p: string) => p.startsWith("/issues") },
  { to: "/logs", label: "Logs", match: (p: string) => p.startsWith("/logs") },
  { to: "/projects", label: "Projects", match: (p: string) => p.startsWith("/projects") },
];

export function ThemeToggle({ value, onChange }: { value: ThemeChoice; onChange: (c: ThemeChoice) => void }) {
  return (
    <div className="theme-toggle" role="group" aria-label="Theme">
      <button type="button" aria-pressed={value === "light"} aria-label="Light theme" title="Light" onClick={() => onChange("light")}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="3" stroke="currentColor" />
          <path
            d="M8 2V4M8 12V14M2 8H4M12 8H14M3.76 3.76L5.17 5.17M10.83 10.83L12.24 12.24M12.24 3.76L10.83 5.17M5.17 10.83L3.76 12.24"
            stroke="currentColor"
          />
        </svg>
      </button>
      <button type="button" aria-pressed={value === "system"} aria-label="System theme" title="System" onClick={() => onChange("system")}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2" y="3" width="12" height="9" rx="1" stroke="currentColor" />
          <path d="M5 14H11" stroke="currentColor" />
        </svg>
      </button>
      <button type="button" aria-pressed={value === "dark"} aria-label="Dark theme" title="Dark" onClick={() => onChange("dark")}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M13.36 10.06A6 6 0 015.94 2.64 6 6 0 108 14a6 6 0 005.36-3.94z" stroke="currentColor" />
        </svg>
      </button>
    </div>
  );
}

export function Header({
  pathname,
  theme,
  onTheme,
  onLogout,
}: {
  pathname: string;
  theme: ThemeChoice;
  onTheme: (c: ThemeChoice) => void;
  onLogout: () => void;
}) {
  const nav = (
    <ul>
      {NAV.map((n) => (
        <li key={n.to}>
          <Link to={n.to} aria-current={n.match(pathname) ? "page" : undefined}>
            {n.label}
          </Link>
        </li>
      ))}
    </ul>
  );
  return (
    <header className="top">
      <div className="header-bar">
        <Link to="/" className="brand" aria-label="BeeLogs overview">
          <Wordmark />
        </Link>
        <nav className="main-nav" aria-label="Main">
          {nav}
        </nav>
        <div className="header-actions">
          <ThemeToggle value={theme} onChange={onTheme} />
          <button type="button" className="header-button" onClick={onLogout}>
            Log out
          </button>
        </div>
      </div>
      <nav className="mobile-nav" aria-label="Main">
        {nav}
      </nav>
    </header>
  );
}
