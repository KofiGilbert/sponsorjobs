-- The free trial (owner decision 2026-12-08, src/trial.ts, src/metering.ts).
--
-- There is no monthly free plan any more. Each person gets ONE free trial: 3 tailored resumes or 7
-- days, whichever comes first (a resume counts when it starts). The trial starts when the person
-- confirms an e-mail (the e-mail code or Google). Before a trial and after it, the account sees a
-- 10 job preview of the board and gets no AI.
--
-- Per account, on `accounts` (every registered account has a row there):
--   trial_started_at    unix seconds the trial started; NULL = never started
--   trial_resumes_used  tailored resumes started in the trial (0..3)
--   trial_tokens        AI tokens the trial used, over the WHOLE trial (the monthly counter in
--                       `usage` resets with the month; a trial can cross a month end)
--   trial_last_package  unix seconds the last trial resume started: AI calls keep working for a
--                       short while after it, so a resume started just before the trial ends can
--                       finish
--   trial_ended_reason  'email' or 'device' when this account can never start a trial because that
--                       e-mail or that computer already had one; 'paid_before' when the account has
--                       had a paid plan or pass (trials are for new customers); NULL otherwise (a
--                       trial that ran out by time or resumes is read from the columns above)
--   trial_reminded_at   unix seconds the "ends tomorrow" e-mail went out; NULL = not sent
--
-- Existing accounts get NULLs and zeros: nobody has a trial yet. An account with a confirmed e-mail
-- starts its trial on its next /me/usage call; any other on its next e-mail confirmation.
ALTER TABLE accounts ADD COLUMN trial_started_at INTEGER;
ALTER TABLE accounts ADD COLUMN trial_resumes_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN trial_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN trial_last_package INTEGER;
ALTER TABLE accounts ADD COLUMN trial_ended_reason TEXT;
ALTER TABLE accounts ADD COLUMN trial_reminded_at INTEGER;

-- The reminder cron looks for trials about a day from their end.
CREATE INDEX IF NOT EXISTS accounts_trial_started ON accounts(trial_started_at) WHERE trial_started_at IS NOT NULL;

-- Who has had a trial, so a second account cannot start another one with the same e-mail or on
-- the same computer. Keys, never the raw values:
--   'e:' || sha256(canonical e-mail)   (lowercased, "+tag" dropped, dots dropped for Gmail)
--   'd:' || the app's device hash      (X-SJ-Device: a salted sha256 of the machine id, 64 hex,
--                                       made on the person's machine; the raw id never leaves it)
-- A row is never deleted: one trial per e-mail and per computer, for good.
CREATE TABLE IF NOT EXISTS trial_claims (
    key        TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    at         INTEGER NOT NULL
);

-- "Continue with Google" carries the device hash from the start request to the callback (the
-- callback is a browser redirect that cannot carry the app's header).
ALTER TABLE oauth_states ADD COLUMN device_hash TEXT;

-- Job description shards a PREVIEW account read today (src/feed.ts): it needs only the 10 shown
-- jobs' descriptions, so it gets a small daily allowance. Rows older than today are dropped as
-- new ones are written.
CREATE TABLE IF NOT EXISTS preview_reads (
    account_id TEXT NOT NULL,
    day        TEXT NOT NULL,
    n          INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, day)
);
CREATE INDEX IF NOT EXISTS preview_reads_day ON preview_reads(day);
