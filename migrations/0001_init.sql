-- BeeLogs schema v1. All timestamps are unix milliseconds (UTC).

-- Projects. The id is numeric because Sentry SDKs (Python in particular) require a numeric
-- project id in the DSN path.
CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  platform TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  -- Limits (enforced by the ProjectLimiter Durable Object at ingest).
  rate_limit_per_min INTEGER NOT NULL DEFAULT 1000,       -- events + log records per minute
  daily_quota_items INTEGER NOT NULL DEFAULT 200000,      -- events + log records per UTC day
  daily_quota_bytes INTEGER NOT NULL DEFAULT 268435456,   -- decompressed bytes per UTC day (256 MiB)
  -- Retention overrides (NULL = use the global LOG_RETENTION_DAYS / EVENT_RETENTION_DAYS).
  log_retention_days INTEGER,
  event_retention_days INTEGER,
  created_at INTEGER NOT NULL
);

-- DSN public keys. Public by design: they only grant ingest for one project.
CREATE TABLE project_keys (
  public_key TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX project_keys_project ON project_keys(project_id);

-- Grouped errors. id = first 16 hex chars of sha256(project_id ":" fingerprint).
CREATE TABLE issues (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  title TEXT NOT NULL,
  culprit TEXT,
  type TEXT,
  value TEXT,
  level TEXT,
  platform TEXT,
  status TEXT NOT NULL DEFAULT 'unresolved',  -- unresolved | resolved | ignored
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  last_event_id TEXT,
  first_release TEXT,
  last_release TEXT,
  environment TEXT,
  regressed_at INTEGER,       -- set when a resolved issue receives a new event
  status_changed_at INTEGER
);
CREATE INDEX issues_project_last_seen ON issues(project_id, last_seen DESC);
CREATE INDEX issues_status_last_seen ON issues(status, last_seen DESC);
CREATE INDEX issues_first_seen ON issues(first_seen);
CREATE INDEX issues_regressed ON issues(regressed_at) WHERE regressed_at IS NOT NULL;

-- Individual error/message events. data holds the full (truncated) Sentry event JSON.
CREATE TABLE events (
  id TEXT PRIMARY KEY,          -- Sentry event_id (32 hex)
  project_id INTEGER NOT NULL,
  issue_id TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  level TEXT,
  platform TEXT,
  environment TEXT,
  release TEXT,
  title TEXT,
  culprit TEXT,
  user TEXT,
  url TEXT,
  tags TEXT,                    -- JSON object
  data TEXT NOT NULL            -- JSON (full event)
);
CREATE INDEX events_issue_time ON events(issue_id, timestamp DESC);
CREATE INDEX events_project_time ON events(project_id, timestamp DESC);
CREATE INDEX events_time ON events(timestamp);

-- Log records from Sentry `log` envelope items and OTLP /v1/logs.
CREATE TABLE logs (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  level TEXT NOT NULL,
  severity INTEGER,
  message TEXT NOT NULL,
  source TEXT NOT NULL,         -- sentry | otlp
  logger TEXT,
  trace_id TEXT,
  environment TEXT,
  release TEXT,
  attributes TEXT               -- JSON object
);
CREATE INDEX logs_project_time ON logs(project_id, timestamp DESC);
CREATE INDEX logs_time ON logs(timestamp);

CREATE VIRTUAL TABLE logs_fts USING fts5(message, content='logs', content_rowid='id');
CREATE TRIGGER logs_ai AFTER INSERT ON logs BEGIN
  INSERT INTO logs_fts(rowid, message) VALUES (new.id, new.message);
END;
CREATE TRIGGER logs_ad AFTER DELETE ON logs BEGIN
  INSERT INTO logs_fts(logs_fts, rowid, message) VALUES ('delete', old.id, old.message);
END;

-- Daily counters per project: accepted/stored/dropped, by reason. See README "Counters".
CREATE TABLE counters (
  project_id INTEGER NOT NULL,
  day TEXT NOT NULL,            -- YYYY-MM-DD (UTC)
  metric TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, day, metric)
) WITHOUT ROWID;
CREATE INDEX counters_day ON counters(day);
