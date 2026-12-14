-- Pay as you go (owner decision 2026-12-09): a DOLLAR credit balance that pays for AI actions only,
-- a tailored resume $1.50 and a live interview of 20 minutes $12. It replaces the extra-interview
-- packs (seconds already granted from a pack keep working in users.credit_seconds).
--
--   credit_lots          one row per purchase. Balance = SUM(cents_left) over lots with
--                        expires_at > now; a purchase expires 12 months (365 days) after it was
--                        granted. Spending takes from the soonest-expiring lot first.
--     source             what granted it, e.g. "checkout:cs_..." (the Stripe checkout session): UNIQUE,
--                        so a webhook delivered twice, or twice at once, grants one lot.
--     cents_left         CHECK >= 0: a spend is one D1 batch of per-lot UPDATEs, and when two spends
--                        race for the same cents the second drives a lot below zero, the CHECK fails
--                        and D1 rolls the WHOLE batch back (lots and the grant alike). D1 has no
--                        transaction that spans an await, so this is what keeps a spend all or
--                        nothing (store.spendCredit).
--   users.credit_tokens  AI tokens bought with credit: each tailored resume paid from credit adds
--                        CREDIT_RESUME_TOKENS, and model calls that no plan or trial covers draw them
--                        down. They do not expire (they are already paid for).
CREATE TABLE IF NOT EXISTS credit_lots (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user          TEXT NOT NULL,
    cents_granted INTEGER NOT NULL,
    cents_left    INTEGER NOT NULL CHECK (cents_left >= 0),
    granted_at    INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL,
    source        TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS credit_lots_user ON credit_lots(user, expires_at);

ALTER TABLE users ADD COLUMN credit_tokens INTEGER NOT NULL DEFAULT 0;
