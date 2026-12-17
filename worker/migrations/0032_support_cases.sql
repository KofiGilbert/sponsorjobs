-- Talk to a person through Maud (2026-12-16, Part 2 of the Annalisa port; src/support.ts).
--
-- When Maud cannot help, or the person asks for someone, the app sends a support case here after
-- the person confirms what is sent: their account e-mail, the app version and OS, Maud's one
-- paragraph summary of the problem, and the last few chat messages. The team answers from the
-- admin dashboard (admin.sponsorjobs.ai/support) and the answer shows in Maud's chat.
--
-- One open case per account at a time (waiting or answered); at most 3 new cases an account per
-- Chicago day. An answered case with no reply from the person for 7 days closes as "no reply".
CREATE TABLE IF NOT EXISTS support_cases (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ref           TEXT NOT NULL UNIQUE,                  -- "SJ-4821": what the person and the team see
  account_id    TEXT NOT NULL,
  email         TEXT NOT NULL DEFAULT '',              -- the account's e-mail when the case was sent ('' = anonymous)
  status        TEXT NOT NULL DEFAULT 'waiting',       -- waiting (on the team) | answered (on the person) | closed
  reason        TEXT NOT NULL DEFAULT '',              -- human_requested | no_answer | billing | account | privacy | bug | frustrated
  summary       TEXT NOT NULL DEFAULT '',              -- Maud's one paragraph summary, at most 1200 characters
  app_version   TEXT NOT NULL DEFAULT '',
  os            TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,                      -- unix seconds
  updated_at    INTEGER NOT NULL,                      -- the last message or status change
  closed_at     INTEGER,
  close_reason  TEXT,                                  -- solved | no_reply | duplicate | other
  rating        INTEGER,                               -- 1 to 5, once the case is closed; NULL = not rated
  rating_note   TEXT,
  alerted_at    INTEGER                                -- the last "new case / new message" e-mail to the team
);
CREATE INDEX IF NOT EXISTS support_cases_account ON support_cases(account_id, created_at);
CREATE INDEX IF NOT EXISTS support_cases_status ON support_cases(status, updated_at);

CREATE TABLE IF NOT EXISTS support_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id     INTEGER NOT NULL,
  sender      TEXT NOT NULL,                           -- user | maud | team
  text        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  context     INTEGER NOT NULL DEFAULT 0               -- 1 = Maud's earlier chat, sent with the case (shown muted)
);
CREATE INDEX IF NOT EXISTS support_messages_case ON support_messages(case_id, id);
