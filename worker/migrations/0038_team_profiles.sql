-- Team names and photos in the website chat (2026-12-21; src/team_profiles.ts). When someone on the
-- team replies to a website visitor, the chat shows that person's chat name and photo, the way
-- Intercom shows "<Name> joined the chat" (owner, 2026-12-21).
--
-- One row per admin (their Cloudflare Access e-mail). The row is made on the admin's first team reply
-- or first save of the "Your chat name and photo" form on the Support page. `id` is a random opaque id:
-- the only thing about an admin the website ever sees (with the name and the photo), never the e-mail.
CREATE TABLE IF NOT EXISTS team_profiles (
  id            TEXT PRIMARY KEY,                    -- 24 random hex characters
  email         TEXT NOT NULL UNIQUE,                -- the admin's Access e-mail (lower case)
  display_name  TEXT,                                -- 1 to 40 characters of plain text; NULL = not set yet
  photo         TEXT,                                -- base64 of the image bytes (webp, jpeg or png, at most 60 KB); NULL = none
  photo_type    TEXT,                                -- image/webp | image/jpeg | image/png
  updated_at    INTEGER NOT NULL                     -- unix seconds; the photo URL carries it to bust caches
);

-- Who on the team wrote a team message (team_profiles.id). NULL for every other message, and for
-- team replies written before this migration (they show as "SponsorJobs team").
ALTER TABLE support_messages ADD COLUMN author TEXT;
