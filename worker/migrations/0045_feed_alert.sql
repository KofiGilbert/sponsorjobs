-- The job feed's admin alert (2026-12-24, src/feed_health.ts). The hourly cron reads the feed's run
-- history (feed_run in the SEARCH database, written by the feed workflow) and keeps ONE row here:
-- the open incident, if any. While it is open the admin Overview says so at the top and in
-- Notifications; ONE e-mail goes to the admin's own address when it opens (mailed_at claims it, so
-- a second isolate or cron never sends it again); a good publish closes it. Each open and close is
-- also written once to the admin log (admin_actions, by "system": feed_alert / feed_ok), so an
-- incident that came and went still shows on the Alerts page. Nothing about any person.
CREATE TABLE IF NOT EXISTS feed_alert (
  key        TEXT PRIMARY KEY,               -- always 'feed'
  active     INTEGER NOT NULL DEFAULT 0,     -- 1 while an incident is open
  since      INTEGER,                        -- unix seconds the open incident began
  kinds      TEXT NOT NULL DEFAULT '',       -- what is wrong now: refused,failed,stale,held,shrink
  detail     TEXT NOT NULL DEFAULT '',       -- the lines the dashboard and the e-mail show (JSON list)
  run_id     TEXT,                           -- the newest run it was judged on
  mailed_at  INTEGER,                        -- when this incident's one e-mail went (NULL: not yet)
  mail_note  TEXT NOT NULL DEFAULT '',       -- why it was not sent, when it was not
  updated_at INTEGER,
  cleared_at INTEGER                         -- when the last incident closed
);
