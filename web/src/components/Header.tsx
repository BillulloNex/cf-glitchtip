import { Link } from "../router";
import type { ThemeChoice } from "../theme";
import { Wordmark } from "./ui";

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

export function Header({ pathname }: { pathname: string }) {
  const onSettings = pathname.startsWith("/settings");
  const onHome = pathname === "/" || pathname.startsWith("/projects");
  return (
    <header className="top">
      <div className="header-bar">
        <Link to="/" className="brand" aria-label="BeeLogs projects">
          <Wordmark />
        </Link>
        <nav className="main-nav" aria-label="Main">
          <ul>
            <li>
              <Link to="/" aria-current={onHome ? "page" : undefined}>
                Projects
              </Link>
            </li>
            <li>
              <Link to="/settings" aria-current={onSettings ? "page" : undefined}>
                Settings
              </Link>
            </li>
          </ul>
        </nav>
      </div>
    </header>
  );
}
