-- Maud on the website (2026-12-21; src/site_chat.ts): an AI help chat for visitors of
-- sponsorjobs.ai, with a hand-off to a person by e-mail.
--
-- No raw IP address is stored anywhere: a visitor's network is the SHA-256 of their IP and a
-- secret salt (ip_key), kept only in the per-day counters, which are pruned after a few days.
-- Chat messages are pruned after 30 days by the hourly cron. The admin's site-wide daily ceiling
-- is the admin_settings key "site_chat_ceiling" (default 5000).

-- One row per chat session (a random id the website makes per browser tab).
CREATE TABLE IF NOT EXISTS site_chat_sessions (
  session         TEXT PRIMARY KEY,
  created_at      INTEGER NOT NULL,                 -- unix seconds
  last_at         INTEGER NOT NULL,                 -- the last message or event
  verified_at     INTEGER,                          -- the last passed bot check (re-checked after 2 hours)
  case_id         INTEGER,                          -- the session's website support case (support_cases.id), if any
  escalate_reason TEXT,                             -- the reason of Maud's last hand-off, used when a case is made
  human_reason    TEXT,                             -- why messages went to the team instead of Maud (ip_daily_limit | site_busy)
  opened_at       INTEGER,                          -- event "open", counted once a session
  trial_at        INTEGER,                          -- event "trial_click", counted once a session
  polled_at       INTEGER                           -- the last GET /site/case (at most every 15 seconds)
);
CREATE INDEX IF NOT EXISTS site_chat_sessions_last ON site_chat_sessions(last_at);

-- The conversation, kept on the server so the model's context never comes from the client.
-- to_team = 1: a message sent while answers come from a person; it joins the case when the visitor
-- gives an e-mail (case_id set then).
CREATE TABLE IF NOT EXISTS site_chat_messages (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  session  TEXT NOT NULL,
  role     TEXT NOT NULL,                           -- user | maud
  text     TEXT NOT NULL,
  at       INTEGER NOT NULL,
  to_team  INTEGER NOT NULL DEFAULT 0,
  case_id  INTEGER
);
CREATE INDEX IF NOT EXISTS site_chat_messages_session ON site_chat_messages(session, id);
CREATE INDEX IF NOT EXISTS site_chat_messages_at ON site_chat_messages(at);

-- Per visitor network (hashed) per Chicago day: AI questions, messages to the team, cases made, events.
CREATE TABLE IF NOT EXISTS site_chat_ip_days (
  ip_key    TEXT NOT NULL,
  day       TEXT NOT NULL,                          -- YYYY-MM-DD on the Chicago clock
  questions INTEGER NOT NULL DEFAULT 0,
  human     INTEGER NOT NULL DEFAULT 0,
  handoffs  INTEGER NOT NULL DEFAULT 0,
  events    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_key, day)
);

-- The whole website per Chicago day (no IP): what the admin's Website chat card shows.
CREATE TABLE IF NOT EXISTS site_chat_days (
  day            TEXT PRIMARY KEY,
  opens          INTEGER NOT NULL DEFAULT 0,        -- chats opened
  questions      INTEGER NOT NULL DEFAULT 0,        -- questions answered by the model (the ceiling counts these)
  human          INTEGER NOT NULL DEFAULT 0,        -- messages that went to the team instead
  handoffs       INTEGER NOT NULL DEFAULT 0,        -- website support cases made
  trial_clicks   INTEGER NOT NULL DEFAULT 0,
  ceiling_logged INTEGER NOT NULL DEFAULT 0         -- 1 once today's "site_chat_ceiling" admin_actions row is written
);
