-- Live interview time is held when a room is made and settled from the server's own clock.
--
--   avatar_sessions.held        seconds taken from the balance when the room was made (a paid
--                               interview: INTERVIEW_SECONDS; the trial's: 0). What the call did
--                               not use goes back when it is settled.
--   avatar_sessions.held_pass   the part of `held` that came from the plan's seconds (the rest came
--                               from purchased seconds), and held_until the plan's pass_until at
--                               that moment: plan seconds go back only into the same period.
--   avatar_sessions.last_beat   unix seconds of the latest heartbeat (0 = none yet).
--   avatar_sessions.end_by      who ended the room: 'app' (the end route) or 'server' (no heartbeat
--                               for a while, or past the hard stop). NULL on older rows.
--   avatar_sessions.settled     1 once the hold was settled.
ALTER TABLE avatar_sessions ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
ALTER TABLE avatar_sessions ADD COLUMN held_pass INTEGER NOT NULL DEFAULT 0;
ALTER TABLE avatar_sessions ADD COLUMN held_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE avatar_sessions ADD COLUMN last_beat INTEGER NOT NULL DEFAULT 0;
ALTER TABLE avatar_sessions ADD COLUMN end_by TEXT;
ALTER TABLE avatar_sessions ADD COLUMN settled INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS avatar_sessions_open ON avatar_sessions(settled, started);
