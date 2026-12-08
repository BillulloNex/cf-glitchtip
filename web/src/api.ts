// Same-origin JSON client for the BeeLogs Worker API.

export type Level = "fatal" | "error" | "warning" | "warn" | "info" | "debug" | "trace" | string;
export type IssueStatus = "unresolved" | "resolved" | "ignored";

export interface Issue {
  id: number;
  project_id: number;
  fingerprint: string;
  title: string;
  culprit: string | null;
  type: string | null;
  value: string | null;
  level: Level | null;
  platform: string | null;
  status: IssueStatus | string;
  first_seen: number;
  last_seen: number;
  count: number;
  last_event_id: string | null;
  first_release: string | null;
  last_release: string | null;
  environment: string | null;
  regressed_at: number | null;
  status_changed_at: number | null;
  window_count?: number;
}

export interface OverviewProject {
  id: number;
  name: string;
  events: number;
  errors: number;
  errorsPerHour: number;
  logs: number;
  acceptedBytes: number;
  droppedItems: number;
  droppedRequests: number;
  dropped: Record<string, number>;
  unresolvedIssues: number;
}

export interface Overview {
  since: number;
  countersSinceDay: string | null;
  projects: OverviewProject[];
  newIssues: Issue[];
  regressions: Issue[];
  topIssues: Issue[];
}

export interface DailyStats {
  days: { day: string; projects: Record<string, { events: number; logs: number; dropped: number }> }[];
}

export interface Snippet {
  id: string;
  label: string;
  lang: string;
  install: string | null;
  code: string;
}

export interface Project {
  id: number;
  name: string;
  platform: string | null;
  active: boolean;
  dsn: string;
  publicKey: string;
  limits: { ratePerMin: number | null; dailyItems: number | null; dailyBytes: number | null };
  retention: { logDays: number | null; eventDays: number | null };
  createdAt: number;
  snippets?: Snippet[];
}

export interface ProjectUsage {
  limits: { active: boolean; ratePerMin: number | null; dailyItems: number | null; dailyBytes: number | null };
  minute: { items: number; resetsIn: number };
  day: { day: string; items: number; bytes: number };
}

export interface Frame {
  file: string | null;
  function: string | null;
  line: number | null;
  col: number | null;
  inApp: boolean;
  context: string | null;
  pre: string[];
  post: string[];
}

export interface ExceptionInfo {
  type: string | null;
  value: string | null;
  mechanism: unknown;
  handled: boolean | null;
  frames: Frame[];
}

export interface Breadcrumb {
  timestamp: number | string | null;
  type: string | null;
  category: string | null;
  level: string | null;
  message: string | null;
  data: unknown;
}

export interface EventDetail {
  id: string;
  issueId: number | null;
  projectId: number;
  timestamp: number;
  level: Level | null;
  platform: string | null;
  environment: string | null;
  release: string | null;
  title: string | null;
  culprit: string | null;
  message: string | null;
  exceptions: ExceptionInfo[];
  breadcrumbs: Breadcrumb[];
  tags: Record<string, string>;
  user: unknown;
  request: unknown;
  contexts: unknown;
  extra: unknown;
  sdk: unknown;
  raw: unknown;
}

export interface EventSummary {
  id: string;
  timestamp: number;
  level: Level | null;
  environment: string | null;
  release: string | null;
  title: string | null;
  user: unknown;
  url: string | null;
}

export interface LogRow {
  id: number;
  project_id: number;
  timestamp: number;
  level: Level | null;
  severity: number | null;
  message: string;
  source: string | null;
  logger: string | null;
  trace_id: string | null;
  environment: string | null;
  release: string | null;
  attributes: string | null;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let unauthorizedHandler: () => void = () => {};
export function onUnauthorized(fn: () => void) {
  unauthorizedHandler = fn;
}

export async function api<T>(
  path: string,
  opts: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const init: RequestInit = { method: opts.method ?? "GET", credentials: "same-origin", signal: opts.signal };
  if (opts.body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, init);
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // empty or non-JSON body
  }
  if (res.status === 401 && path !== "/api/login") {
    unauthorizedHandler();
    throw new ApiError(401, "Signed out");
  }
  if (!res.ok) {
    const msg =
      data && typeof data === "object" && "error" in data && typeof (data as { error: unknown }).error === "string"
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

/** Build a query string, skipping empty values. */
export function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}
