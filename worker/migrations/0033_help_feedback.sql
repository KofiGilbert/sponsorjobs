-- Was Maud's help answer helpful? (2026-12-17, Part 3 of the Annalisa port; src/help_feedback.ts)
--
-- Under each help answer the person can press a thumbs up or a thumbs down. The app also reports,
-- with no click, an answer Maud handed off because no help article had it ("no_answer"). The team
-- sees the counts and the questions Maud could not answer on admin.sponsorjobs.ai/support/help.
--
-- Privacy: keep the least. A thumbs up is a count only (no words). A thumbs down or a no_answer
-- keeps the question and Maud's answer so the team can write the missing article, but never the
-- account id. Rows older than 90 days are deleted when a new one is written.

-- The day's counts (Chicago clock), never per account. The day's answers are help_usage.n (0030).
CREATE TABLE IF NOT EXISTS help_daily (
  day        TEXT PRIMARY KEY,                -- "YYYY-MM-DD" on the Chicago clock
  up         INTEGER NOT NULL DEFAULT 0,      -- "Helpful"
  down       INTEGER NOT NULL DEFAULT 0,      -- "Not helpful"
  no_answer  INTEGER NOT NULL DEFAULT 0       -- handed off because no article had the answer
);

-- The questions Maud could not answer, for the team to fix (a new or better article).
CREATE TABLE IF NOT EXISTS help_gaps (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  day         TEXT NOT NULL,                  -- Chicago day
  created_at  INTEGER NOT NULL,               -- unix seconds
  kind        TEXT NOT NULL,                  -- down | no_answer
  question    TEXT NOT NULL DEFAULT '',       -- at most 500 characters
  answer      TEXT NOT NULL DEFAULT '',       -- Maud's answer, at most 1000 characters
  sources     TEXT NOT NULL DEFAULT '[]',     -- JSON list of the article ids Maud used
  model       TEXT NOT NULL DEFAULT '',
  handled_at  INTEGER                         -- "Mark fixed" on the dashboard; NULL = still open
);
CREATE INDEX IF NOT EXISTS help_gaps_open ON help_gaps(handled_at, created_at);
CREATE INDEX IF NOT EXISTS help_gaps_created ON help_gaps(created_at);

-- How many feedback reports an account sent today (at most 40 a Chicago day are kept), on the row
-- that already counts its help questions. Deleted with the account (src/account_delete.ts).
ALTER TABLE help_usage ADD COLUMN feedback INTEGER NOT NULL DEFAULT 0;
