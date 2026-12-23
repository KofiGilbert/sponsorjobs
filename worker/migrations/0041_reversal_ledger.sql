-- Security batch 4 (refunds, disputes, plan changes). Additive only.
--
-- A refund or a chargeback takes back exactly what that payment granted and is still unspent,
-- keyed on the payment, never on the plan's name; a dispute that is won gives back only what that
-- dispute took. src/refunds.ts and the credit-lot steps in src/store.ts record what each step really
-- removed, and every step is guarded by the row's `step` (a fresh random value per step), so a
-- refund and a dispute of the same payment handled at the same moment cannot both proceed.

-- users.grant_epoch: which run of paid access the account is in. A grant that starts access afresh
-- (a pass bought with none running, a renewing plan's new period) adds 1; one that stacks onto the
-- running access (a second pass, a pass carried into the first period, an admin's month) keeps it.
-- A pass or period is taken back only while its epoch is still the account's.
ALTER TABLE users ADD COLUMN grant_epoch INTEGER NOT NULL DEFAULT 0;

-- paid_grants, now written in the same batch as the grant itself.
--   chain          users.grant_epoch the grant belongs to (0 for interview packs, which never expire)
--   dispute_status NULL (never disputed), 'open', 'won' or 'lost': one hold per payment, in any order
--   held_seconds / held_packages / held_time   what the open dispute really removed (interview
--                  seconds, tailored resumes, seconds of plan time); a won dispute gives back these
--   step           the last step applied (a random value), the guard for the next one
ALTER TABLE paid_grants ADD COLUMN chain INTEGER NOT NULL DEFAULT 0;
ALTER TABLE paid_grants ADD COLUMN dispute_status TEXT;
ALTER TABLE paid_grants ADD COLUMN held_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE paid_grants ADD COLUMN held_packages INTEGER NOT NULL DEFAULT 0;
ALTER TABLE paid_grants ADD COLUMN held_time INTEGER NOT NULL DEFAULT 0;
ALTER TABLE paid_grants ADD COLUMN step TEXT NOT NULL DEFAULT '';

-- credit_lots: what spends from the lot bought, so a refund or dispute of the purchase also takes
-- back the AI tokens and interview seconds it bought that are still unused.
--   spent_cents                      cents spent from this lot
--   bought_tokens / bought_seconds   users.credit_tokens / credit_seconds those spends added
--   rev_tokens / rev_seconds         the part of what was bought that reversals have accounted for
--                                    (taken for good, or held by an open dispute)
--   hold_rev_tokens / hold_rev_seconds   the open dispute's part of rev_*
--   held_tokens / held_seconds       what the open dispute really removed (given back if won)
--   step                             the last reversal step applied (the guard for the next one)
ALTER TABLE credit_lots ADD COLUMN spent_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN bought_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN bought_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN rev_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN rev_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN hold_rev_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN hold_rev_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN held_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN held_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN step TEXT NOT NULL DEFAULT '';

-- usage.build_returns: project builds given back this month (/projects/build/return). The server
-- cannot see whether a build failed, so give-backs are capped (store.BUILD_RETURNS_PER_MONTH).
ALTER TABLE usage ADD COLUMN build_returns INTEGER NOT NULL DEFAULT 0;

-- A dispute already open before this migration keeps its hold: mark it open (held_* stay 0, so a
-- win after the deploy gives back nothing it did not record taking).
UPDATE paid_grants SET dispute_status = 'open' WHERE dispute_ppm > 0 AND dispute_status IS NULL;
