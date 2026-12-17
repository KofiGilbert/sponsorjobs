-- Maud in the admin dashboard, phase A (2026-12-17; src/admin_maud.ts). The Annalisa port's team chat.
--
-- Every admin page has a Maud bubble. Its Team view is 1:1 messages between admins, each known by
-- their Cloudflare Access e-mail (only e-mails in ADMIN_EMAILS can send or receive). The bubble
-- polls for new messages; a poll never writes, except admin_seen at most once every 5 minutes.

CREATE TABLE IF NOT EXISTS admin_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,                 -- unix seconds
  from_email  TEXT NOT NULL,
  to_email    TEXT NOT NULL,
  body        TEXT NOT NULL,                    -- at most 2000 characters
  read_at     INTEGER                           -- NULL = not read by to_email yet
);
CREATE INDEX IF NOT EXISTS admin_messages_to ON admin_messages(to_email, read_at);
CREATE INDEX IF NOT EXISTS admin_messages_pair ON admin_messages(from_email, to_email, id);

-- Who has opened the admin, and when last (written at most once every 5 minutes an admin).
CREATE TABLE IF NOT EXISTS admin_seen (
  email      TEXT PRIMARY KEY,
  last_seen  INTEGER NOT NULL                   -- unix seconds
);
-- Admins who already acted on the dashboard count as seen, at their last action.
INSERT OR IGNORE INTO admin_seen(email, last_seen)
  SELECT admin, MAX(at) FROM admin_actions WHERE admin LIKE '%@%' GROUP BY admin;
