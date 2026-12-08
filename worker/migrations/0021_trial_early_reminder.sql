-- The trial's first reminder, three days before it ends (owner decision 2026-12-08, after
-- Postmark's "at least three days notice"). The day-before one stays in trial_reminded_at.
--   trial_early_reminded_at   unix seconds the "ends in 3 days" e-mail went out; NULL = not sent
ALTER TABLE accounts ADD COLUMN trial_early_reminded_at INTEGER;
