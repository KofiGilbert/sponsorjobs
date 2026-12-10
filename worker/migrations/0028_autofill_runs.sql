-- Autofill run logging (2026-12-10): whole runs, not only their stops. Every event of one Autofill
-- run carries the same run_id (random, made by the app for that run, never linked to the person),
-- so stops and run ends join. New event types in the same table: run_finished (one a run end),
-- finish_decision (whether the agent was sent in after the fast fill) and popup_stop (a stop).
-- Defaults keep every older row valid: a stop has no run, outcome, pages, filled or labels.
ALTER TABLE autofill_events ADD COLUMN run_id TEXT NOT NULL DEFAULT '';
ALTER TABLE autofill_events ADD COLUMN outcome TEXT NOT NULL DEFAULT '';     -- run_finished: how it ended; finish_decision: sent / skipped / refused
ALTER TABLE autofill_events ADD COLUMN pages INTEGER NOT NULL DEFAULT 0;     -- run_finished: the furthest page reached
ALTER TABLE autofill_events ADD COLUMN filled INTEGER NOT NULL DEFAULT 0;    -- run_finished: fields filled
ALTER TABLE autofill_events ADD COLUMN left_labels TEXT NOT NULL DEFAULT '[]'; -- run_finished: the LABELS left empty (public words, cut), never a value
ALTER TABLE autofill_events ADD COLUMN detail TEXT NOT NULL DEFAULT '{}';    -- small fixed keys per type (see src/stoplog.ts sanitize)
CREATE INDEX IF NOT EXISTS autofill_events_run ON autofill_events(run_id) WHERE run_id != '';
