-- Refunds and disputes take credit back (2026-12-09). Before this, a credit purchase that was
-- refunded or disputed in Stripe stayed in the wallet. Additive only: four columns on credit_lots
-- and an index, all with defaults, so the lots granted before this keep working unchanged.
--
--   payment_intent   the Stripe PaymentIntent that paid for the lot (pi_...). Stripe's refund and
--                    dispute events name the charge's payment intent, not the checkout session, so
--                    this is how they find the lot. NULL on lots granted before this migration; the
--                    webhook fills it in from Stripe the first time such a lot is refunded.
--   refunded_cents   credit (in the lot's own cents) that refunds of this purchase took back, in
--                    total. It is the running total of the refunds, never a sum of deliveries: a
--                    refund event carries the charge's CUMULATIVE amount refunded, so a replayed or
--                    late event computes the same or a smaller total and changes nothing.
--   shortfall_cents  the part of refunded_cents that had already been SPENT (it was no longer in
--                    the lot to take back). What the admin checks after a refund; never taken from
--                    the person's other lots.
--   disputed_cents   credit held because the purchase is disputed (a chargeback): what was left in
--                    the lot when the dispute opened. Given back if the dispute is won.
--   dispute_status   NULL (never disputed), 'open', 'won' or 'lost'.
ALTER TABLE credit_lots ADD COLUMN payment_intent TEXT;
ALTER TABLE credit_lots ADD COLUMN refunded_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN shortfall_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN disputed_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE credit_lots ADD COLUMN dispute_status TEXT;
CREATE INDEX IF NOT EXISTS credit_lots_payment_intent ON credit_lots(payment_intent);
