-- The free trial's one live interview (owner decision 2026-12-08, later the same day): during an
-- active trial the person gets the whole app, with caps, including ONE live interview of 5 minutes.
--
--   accounts.trial_interview_at   unix seconds this account's trial interview started; NULL = not
--                                 used. Set by one guarded UPDATE (... WHERE trial_interview_at IS
--                                 NULL), so two starts at the same moment cannot both get a room.
--                                 Cleared again only when the room could not be made (Tavus failed).
--   avatar_sessions.trial         1 for the trial's interview: its heartbeats never draw down a
--                                 balance, and the app is told to stop after 6 minutes.
ALTER TABLE accounts ADD COLUMN trial_interview_at INTEGER;
ALTER TABLE avatar_sessions ADD COLUMN trial INTEGER NOT NULL DEFAULT 0;
