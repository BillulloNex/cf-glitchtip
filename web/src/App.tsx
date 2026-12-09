import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, onUnauthorized } from "./api";
import { Header, ThemeToggle } from "./components/Header";
import { ErrorBox, Loading } from "./components/ui";
import { resetProjects } from "./hooks";
import { HomePage } from "./pages/Home";
import { LoginPage } from "./pages/Login";
import { ProjectPage } from "./pages/Project";
import { SettingsPage } from "./pages/Settings";
import { navigate, useLocation } from "./router";
import { useTheme, type ThemeChoice } from "./theme";

type Auth = "checking" | "in" | "out" | "error";

interface Shell {
  theme: ThemeChoice;
  onTheme: (c: ThemeChoice) => void;
  onLogout: () => void;
}

/** Three screens: home (projects + headline), one project (feed), settings. */
function route(pathname: string, shell: Shell): { key: string; node: ReactNode; title: string } | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { key: "home", node: <HomePage />, title: "Projects" };
  if (path === "/settings") return { key: "settings", node: <SettingsPage {...shell} />, title: "Settings" };
  const m = /^\/projects\/([^/]+)$/.exec(path);
  if (m?.[1]) {
    const name = decodeURIComponent(m[1]);
    return { key: `project-${name}`, node: <ProjectPage name={name} />, title: name };
  }
  return null;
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

  const shell: Shell = { theme, onTheme: setTheme, onLogout: () => void logout() };
  const r = route(pathname, shell);

  // Old URLs (/issues, /logs, /projects) and typos go home.
  const missing = r === null;
  useEffect(() => {
    if (missing) navigate("/", { replace: true });
  }, [missing]);

  useEffect(() => {
    document.title = auth === "in" && r ? `${r.title} · BeeLogs` : "BeeLogs";
  }, [r?.title, auth]);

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
      <Header pathname={pathname} />
      <main className="container" key={r?.key ?? "redirect"}>
        {r?.node ?? <Loading />}
      </main>
    </div>
  );
}
