-- Crash reports from the desktop app (2026-12-23, owner decision "use our own server for the crash
-- reports"; src/crashes.ts). When the app crashes, the next launch asks "Send a report so we can fix
-- it?" and only "Send report" sends one here. The dashboard lists them on admin.sponsorjobs.ai/crashes.
--
-- What is kept: the app version, the system (os, version, architecture), what crashed and why, when,
-- the last lines of the app's logs (the app removes e-mails, tokens, keys, passwords and address
-- queries from every line before it is written), and whether a minidump was kept (in the private
-- R2 bucket bound as CRASH_BUCKET; with no bucket bound the dump is dropped). The account id only
-- when the app sent it signed in; no IP address. Rows older than 90 days are deleted when a new
-- report comes in, and an account's rows go with the account (src/account_delete.ts).
CREATE TABLE IF NOT EXISTS crash_reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   INTEGER NOT NULL,              -- unix seconds the report arrived
  crashed_at   INTEGER NOT NULL,              -- unix seconds the crash happened (the app's clock)
  account_id   TEXT,                          -- NULL: sent with no account
  kind         TEXT NOT NULL,                 -- main | renderer | engine | other
  reason       TEXT NOT NULL DEFAULT '',      -- e.g. "crashed", "oom", "exit 1"
  app_version  TEXT NOT NULL DEFAULT '',
  os           TEXT NOT NULL DEFAULT '',      -- windows | macos | linux | other
  os_version   TEXT NOT NULL DEFAULT '',
  arch         TEXT NOT NULL DEFAULT '',
  log          TEXT NOT NULL DEFAULT '',      -- at most 64,000 characters
  dump_key     TEXT,                          -- the minidump's key in CRASH_BUCKET, when kept
  dump_bytes   INTEGER NOT NULL DEFAULT 0     -- the minidump's size before gzip
);
CREATE INDEX IF NOT EXISTS crash_reports_created ON crash_reports(created_at);
CREATE INDEX IF NOT EXISTS crash_reports_account ON crash_reports(account_id, created_at);
CREATE INDEX IF NOT EXISTS crash_reports_version ON crash_reports(app_version);

-- The newest report each admin has seen on the Crashes page: the sidebar's count is the reports
-- after it. Opening the page moves it to the newest.
CREATE TABLE IF NOT EXISTS crash_seen (
  admin    TEXT PRIMARY KEY,                  -- the Access e-mail
  last_id  INTEGER NOT NULL DEFAULT 0,
  seen_at  INTEGER NOT NULL DEFAULT 0
);
