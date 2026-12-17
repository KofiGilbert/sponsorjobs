-- Invite-only testers (owner decision 2026-12-17; src/testers.ts).
--
-- The download stays public, but while INVITE_ONLY is "1" (wrangler.jsonc) only an e-mail on this
-- list can CREATE an account (the e-mail code and Google, src/signin.ts). An account that already
-- has its e-mail signs in as before, invited or not. An invited e-mail gets the Tester allowance
-- instead of the free trial when its account starts one (src/trial.ts). Removing an invite never
-- deletes an account: it only stops one that does not exist yet.
CREATE TABLE IF NOT EXISTS tester_invites (
    email     TEXT PRIMARY KEY,                -- trimmed and lowercased, as accounts.email is stored
    added_by  TEXT NOT NULL,                   -- the Cloudflare Access e-mail that added it
    added_at  INTEGER NOT NULL,                -- unix seconds
    note      TEXT NOT NULL DEFAULT ''         -- at most 200 characters, e.g. who they are
);

-- The Tester allowance rides on the free trial's columns (trial_started_at, trial_resumes_used,
-- trial_tokens, trial_interview_at ...); only its caps differ, read from admin_settings
-- ("tester_days", "tester_resumes", "tester_interviews", "tester_interview_minutes",
-- "tester_recorded"; no row = the defaults in src/metering.ts: 14 days, 10 resumes, 1 live
-- interview of 5 minutes, 3 recorded interviews). Changing them applies to new and existing testers.
--   accounts.tester            1 when the account's trial is the Tester allowance
--   accounts.trial_interviews  live interviews claimed in the trial or test (a give-back does not
--                              count again). The trial allows 1; a tester "tester_interviews".
ALTER TABLE accounts ADD COLUMN tester INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN trial_interviews INTEGER NOT NULL DEFAULT 0;
UPDATE accounts SET trial_interviews = 1 WHERE trial_interview_at IS NOT NULL;

-- The length a trial or test room was made for (seconds; 0 = an older row, read as the trial's 300).
-- Its hard stop is this plus one minute, for the heartbeat and the room sweep (src/store.ts).
ALTER TABLE avatar_sessions ADD COLUMN max_seconds INTEGER NOT NULL DEFAULT 0;

-- The admin dashboard's "Live interview minutes this month" reads rooms by start time.
CREATE INDEX IF NOT EXISTS avatar_sessions_started ON avatar_sessions(started);
