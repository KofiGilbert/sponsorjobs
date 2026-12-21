-- The company Anthropic credit, counted down (src/ai_credit.ts, 2026-12-21).
--
-- One row, key "ai": the balance an admin typed in (from the Anthropic Console), what the broker's
-- model calls have cost since then at list price, the "warn me under" amount, and when the crossing
-- was logged. Money in micro-dollars (1e-6 USD). Nothing about a person or a prompt is written here.
CREATE TABLE IF NOT EXISTS ai_credit (
    key           TEXT PRIMARY KEY,
    balance_micro INTEGER NOT NULL,
    spent_micro   INTEGER NOT NULL DEFAULT 0,
    warn_micro    INTEGER NOT NULL,
    set_at        INTEGER NOT NULL,      -- unix seconds the balance was typed in
    set_by        TEXT NOT NULL DEFAULT '',
    warned_at     INTEGER                -- unix seconds the low-credit warning was logged, NULL = not yet
);
