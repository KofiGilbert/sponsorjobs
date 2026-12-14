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

-- Daily (and hourly) counters for the limits that are not tied to one table (src/limits.ts): inbound mail per
-- alias and in all, forwarded mail per alias and in all, Google sign-in starts per network, and
-- failed sign-in codes per address. One guarded upsert takes a slot, so parallel requests cannot
-- pass a limit together. Rows older than a few days are dropped as new ones are written.
CREATE TABLE IF NOT EXISTS limit_counts (
    key TEXT NOT NULL,
    day TEXT NOT NULL,
    n   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (key, day)
);
CREATE INDEX IF NOT EXISTS limit_counts_day ON limit_counts(day);

-- The stored-mail quotas (src/mail.ts storeMessage) sum `size` per account and in all: this index
-- answers both without reading the message bodies.
CREATE INDEX IF NOT EXISTS mail_messages_user_size ON mail_messages(user, size);

-- GitHub connect: the account the first, PKCE-checked code exchange named. The install page's own
-- authorization (src/github.ts) is accepted only for that same account.
ALTER TABLE github_connects ADD COLUMN gh_user INTEGER;

-- Alias locals that an account has released (DELETE /mail/alias). A retired local is never given
-- to another account (src/mail.ts aliasCreate); the account that held it may take it again.
CREATE TABLE IF NOT EXISTS alias_retired (
    local      TEXT PRIMARY KEY,
    user       TEXT NOT NULL,
    retired_at INTEGER NOT NULL
);
