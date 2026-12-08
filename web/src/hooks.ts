import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, type Project } from "./api";

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: (d: T | null) => void;
}

/** GET a URL; refetches when the URL changes. Keeps the previous data while loading. */
export function useApi<T>(url: string | null): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(url !== null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (url === null) {
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    api<T>(url, { signal: ctrl.signal })
      .then((d) => {
        if (!ctrl.signal.aborted) {
          setData(d);
          setLoading(false);
        }
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [url, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, loading, reload, setData };
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

// ---------------------------------------------------------------- projects store

let projects: Project[] | null = null;
let projectsError: string | null = null;
let inflight: Promise<void> | null = null;
const projectSubs = new Set<() => void>();
let projectsVersion = 0;

function notifyProjects() {
  projectsVersion++;
  for (const s of projectSubs) s();
}

export function loadProjects(force = false): Promise<void> {
  if (inflight) return inflight;
  if (projects && !force) return Promise.resolve();
  inflight = api<{ projects: Project[] }>("/api/v1/projects")
    .then((r) => {
      projects = [...r.projects].sort((a, b) => a.name.localeCompare(b.name));
      projectsError = null;
    })
    .catch((e: unknown) => {
      projectsError = errorMessage(e);
    })
    .finally(() => {
      inflight = null;
      notifyProjects();
    });
  return inflight;
}

export function invalidateProjects() {
  void loadProjects(true);
}

export function resetProjects() {
  projects = null;
  projectsError = null;
  notifyProjects();
}

/** Shared, cached project list (sorted by name). */
export function useProjects(): { projects: Project[] | null; error: string | null; byId: Map<number, Project> } {
  useSyncExternalStore(
    (fn) => {
      projectSubs.add(fn);
      return () => projectSubs.delete(fn);
    },
    () => projectsVersion,
  );
  useEffect(() => {
    void loadProjects();
  }, []);
  const byIdRef = useRef<{ v: number; map: Map<number, Project> }>({ v: -1, map: new Map() });
  if (byIdRef.current.v !== projectsVersion) {
    byIdRef.current = { v: projectsVersion, map: new Map((projects ?? []).map((p) => [p.id, p])) };
  }
  return { projects, error: projectsError, byId: byIdRef.current.map };
}

// ---------------------------------------------------------------- ticking clock

let now = Date.now();
const tickSubs = new Set<() => void>();
let timer: number | null = null;

/** A shared clock that updates every 30s so relative times stay fresh. */
export function useNow(): number {
  return useSyncExternalStore(
    (fn) => {
      tickSubs.add(fn);
      if (timer === null) {
        timer = window.setInterval(() => {
          now = Date.now();
          for (const s of tickSubs) s();
        }, 30_000);
      }
      return () => {
        tickSubs.delete(fn);
        if (tickSubs.size === 0 && timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
      };
    },
    () => now,
  );
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}
