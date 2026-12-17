-- Maud's help answers (2026-12-16): questions about how the app works, free for every account
-- whatever its plan or trial, up to 20 a Chicago day (America/Chicago). One row per account per
-- day: how many questions were answered and the tokens they used (counts only, never the words),
-- so the owner can see what help costs. Not part of the trial's, the plan's or credit's AI.
CREATE TABLE IF NOT EXISTS help_usage (
  user TEXT NOT NULL,
  day TEXT NOT NULL,                          -- "YYYY-MM-DD" on the Chicago clock
  n INTEGER NOT NULL DEFAULT 0,               -- questions counted today
  input_tokens INTEGER NOT NULL DEFAULT 0,    -- every input token billed (cache reads and writes too)
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user, day)
);
CREATE INDEX IF NOT EXISTS help_usage_day ON help_usage(day);
