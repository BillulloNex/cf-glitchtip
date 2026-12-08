import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, onUnauthorized } from "./api";
import { Header, ThemeToggle } from "./components/Header";
import { ErrorBox, Loading, Pattern } from "./components/ui";
import { resetProjects } from "./hooks";
import { IssueDetailPage } from "./pages/IssueDetail";
import { IssuesPage } from "./pages/Issues";
import { LoginPage } from "./pages/Login";
import { LogsPage } from "./pages/Logs";
import { OverviewPage } from "./pages/Overview";
import { ProjectDetailPage } from "./pages/ProjectDetail";
import { ProjectsPage } from "./pages/Projects";
import { Link, useLocation } from "./router";
import { useTheme } from "./theme";

type Auth = "checking" | "in" | "out" | "error";

function route(pathname: string): { key: string; node: ReactNode; title: string } {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { key: "overview", node: <OverviewPage />, title: "Overview" };
  if (path === "/issues") return { key: "issues", node: <IssuesPage />, title: "Issues" };
  let m = /^\/issues\/([^/]+)$/.exec(path);
  if (m?.[1]) return { key: `issue-${m[1]}`, node: <IssueDetailPage id={decodeURIComponent(m[1])} />, title: "Issue" };
  if (path === "/logs") return { key: "logs", node: <LogsPage />, title: "Logs" };
  if (path === "/projects") return { key: "projects", node: <ProjectsPage />, title: "Projects" };
  m = /^\/projects\/([^/]+)$/.exec(path);
  if (m?.[1]) return { key: `project-${m[1]}`, node: <ProjectDetailPage id={decodeURIComponent(m[1])} />, title: "Project" };
  return {
    key: "404",
    title: "Not found",
    node: (
      <div className="not-found">
        <h1>Not found.</h1>
        <p>
          Nothing lives at <code>{pathname}</code>. <Link to="/">Back to overview</Link>
        </p>
      </div>
    ),
  };
}

export function App() {
  const [auth, setAuth] = useState<Auth>("checking");
  const [authError, setAuthError] = useState<string | null>(null);
  const [theme, setTheme] = useTheme();
  const { pathname } = useLocation();

  function check() {
    setAuth("checking");
    api<{ authenticated: boolean }>("/api/me")
      .then((r) => setAuth(r.authenticated ? "in" : "out"))
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) {
          setAuth("out");
          return;
        }
        setAuthError(e instanceof Error ? e.message : String(e));
        setAuth("error");
      });
  }

  useEffect(() => {
    onUnauthorized(() => {
      resetProjects();
      setAuth("out");
    });
    check();
  }, []);

  const r = route(pathname);

  useEffect(() => {
    document.title = auth === "in" ? `${r.title} · BeeLogs` : "BeeLogs";
  }, [r.title, auth]);

  async function logout() {
    try {
      await api("/api/logout", { method: "POST" });
    } catch {
      // ignore; we drop local state anyway
    }
    resetProjects();
    setAuth("out");
  }

  if (auth === "checking") {
    return (
      <div className="app app-center">
        <Loading label="Checking session" />
      </div>
    );
  }
  if (auth === "error") {
    return (
      <div className="app app-center">
        <ErrorBox error={`Could not reach the API: ${authError ?? "unknown error"}`} onRetry={check} />
      </div>
    );
  }
  if (auth === "out") {
    return (
      <div className="app">
        <LoginPage onLogin={() => setAuth("in")} />
        <footer className="footer footer-min">
          <ThemeToggle value={theme} onChange={setTheme} />
        </footer>
      </div>
    );
  }

  return (
    <div className="app">
      <Header pathname={pathname} theme={theme} onTheme={setTheme} onLogout={() => void logout()} />
      <main className="container" key={r.key}>
        {r.node}
      </main>
      <footer className="footer">
        <Pattern />
        <div className="footer-bottom">
          <span className="status-ok">Collecting</span>
          <span className="faint">BeeLogs · Sentry-compatible errors &amp; logs</span>
        </div>
      </footer>
    </div>
  );
}
