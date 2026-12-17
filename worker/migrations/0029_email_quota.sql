-- Resend quota alert (2026-12-16). Resend's free plan allows 100 e-mails a UTC day and 3,000 a
-- month for the whole team: the broker's own mail AND support replies sent from Gmail through
-- Resend's SMTP. The broker only counts its own sends (n), so it also keeps the team's usage that
-- Resend reports on each send (x-resend-daily-quota / x-resend-monthly-quota response headers),
-- and remembers whether today's "80 used" alert e-mail already went out.
ALTER TABLE email_sends ADD COLUMN team_n INTEGER NOT NULL DEFAULT 0;      -- Resend's daily count
ALTER TABLE email_sends ADD COLUMN team_month INTEGER NOT NULL DEFAULT 0;  -- Resend's monthly count
ALTER TABLE email_sends ADD COLUMN alerted INTEGER NOT NULL DEFAULT 0;     -- 1 once the alert is sent
