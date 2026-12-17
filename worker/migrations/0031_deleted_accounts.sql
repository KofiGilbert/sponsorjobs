-- Deleted accounts (src/account_delete.ts, 2026-12-16). When a person deletes their account (or the
-- admin dashboard does), every row keyed to it is removed. Only this marker stays: the sha256 of the
-- random account id, so a late Stripe webhook for that account (the subscription's own "deleted"
-- event, a payment in flight) is ignored instead of writing new rows for an account that is gone.
-- No e-mail, no name: the id was random and nothing else links to it any more.
CREATE TABLE IF NOT EXISTS deleted_accounts (
    id_hash TEXT PRIMARY KEY,           -- sha256 hex of the account id
    at      INTEGER NOT NULL            -- unix seconds the account was deleted
);
