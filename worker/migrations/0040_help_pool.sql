-- Maud's help answers, all accounts together (security batch 2, 2026-12-22): the tokens held and
-- spent on one Chicago day, so the free help route has a daily ceiling on the company key
-- (HELP_POOL_DAILY_TOKENS). One row per day; counts only.
CREATE TABLE IF NOT EXISTS help_pool (
  day TEXT PRIMARY KEY,                  -- "YYYY-MM-DD" on the Chicago clock
  tokens INTEGER NOT NULL DEFAULT 0      -- held by calls in flight plus spent by calls answered
);
