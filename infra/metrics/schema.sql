-- D1 schema for the usage metrics. Apply once: see README.md.
-- No IP, no free text, no coordinates, no full user agent. `session` is a random per-tab id.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,          -- server time, unix seconds
  event TEXT NOT NULL,          -- allowlisted event name
  session TEXT NOT NULL,        -- random id, one per browser tab
  props TEXT,                   -- JSON of allowlisted props, or NULL
  ref TEXT,                     -- ?ref= label of the link that was opened
  referrer TEXT,                -- referrer host only
  country TEXT,                 -- two-letter code from Cloudflare
  device TEXT,                  -- mobile | desktop
  lang TEXT,                    -- en | es | fr | pt
  view TEXT                     -- screen the event happened on
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_session ON events (session);
CREATE INDEX IF NOT EXISTS events_ref ON events (ref);

-- Keep-warm health checks from the Cron Trigger (rows older than 30 days are deleted by the Worker).
CREATE TABLE IF NOT EXISTS uptime (
  ts INTEGER NOT NULL,          -- unix seconds
  ok INTEGER NOT NULL,          -- 1 if status 2xx
  status INTEGER NOT NULL,      -- HTTP status, 0 = timeout or network error
  ms INTEGER NOT NULL           -- time to answer
);
CREATE INDEX IF NOT EXISTS uptime_ts ON uptime (ts);
