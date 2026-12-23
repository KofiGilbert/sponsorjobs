-- Billing gaps after security batch 4. Additive only.

-- users.paid_until: the end of the latest renewing-plan period granted (store.grantSubscriptionPeriodOnce).
-- A renewal is stale (a late or older invoice) only when its period does not end after this; before,
-- the check used pass_until, which an admin's gifted month (or a pass bought on top) moves out, so the
-- next real renewal was skipped. Access beyond paid_until (a gift, a pass on top) is kept on top of
-- the next period.
ALTER TABLE users ADD COLUMN paid_until INTEGER NOT NULL DEFAULT 0;

-- paid_grants for an upgrade's prorated charge (kind 'upgrade', subscriptions.switchPlan):
--   from_plan   the plan before the upgrade; a whole refund or a dispute's hold moves the account back
--   held_plan   1 when the open dispute moved the plan back (a won dispute moves it up again)
ALTER TABLE paid_grants ADD COLUMN from_plan TEXT NOT NULL DEFAULT '';
ALTER TABLE paid_grants ADD COLUMN held_plan INTEGER NOT NULL DEFAULT 0;
