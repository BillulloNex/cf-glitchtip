import { useState, type FormEvent } from "react";
import { api } from "../api";
import { Pattern, Wordmark } from "../components/ui";
import { errorMessage } from "../hooks";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api<{ ok: boolean }>("/api/login", { method: "POST", body: { token: token.trim() } });
      setToken("");
      onLogin();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-card">
        <Wordmark />
        <Pattern />
        <h1 className="section-title">
          <strong>Sign in.</strong> <span>Paste your admin token to open the dashboard.</span>
        </h1>
        <form onSubmit={(e) => void submit(e)} className="login-form">
          <label className="field">
            <span className="field-label">Admin token</span>
            <input
              type="password"
              autoComplete="current-password"
              autoFocus
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="••••••••••••"
              aria-invalid={error ? true : undefined}
            />
          </label>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary" disabled={busy || !token.trim()}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </div>
  );
}
