// What a refund or a dispute takes back when the payment bought a plan period, a pass or a pack of
// live interviews (credit lots have their own rules in store.ts). Stripe's charge.refunded and
// charge.dispute.* events name the payment (its PaymentIntent); the grant it paid for is found by
// that id: recorded when the grant was made (`paid_grants`), or, for a payment granted before the
// record existed, asked of Stripe (the checkout session, or the invoice, of that payment).
//
// How much: the share of the payment that came back. A refund of the whole amount takes the whole
// grant back; a partial refund takes the same share. A dispute holds the whole of what is left
// while it is open; a dispute the business wins gives that share back, one it loses keeps it taken.
// Only what is unspent can be taken: interviews and packages already used are not owed back, and
// nothing goes below zero. Each step is recorded on the grant's row, so a redelivered event takes
// nothing twice.

import { wasDeleted } from "./account_delete";
import type { Billing } from "./billing";
import { stripeCall } from "./billing";
import type { Reversal } from "./billing";
import { DAY_SECONDS, ONE_TIME_PASSES, PACKS, packSeconds, PLANS, SUBSCRIPTION_PLANS } from "./metering";
import { invoiceParts, subById } from "./subscriptions";

export type GrantKind = "pass" | "pack" | "period";

export interface PaidGrant {
  payment_intent: string; user: string; kind: GrantKind; plan: string; seconds: number; packages: number;
  days: number; period_end: number; taken_ppm: number; dispute_ppm: number;
}

const PPM = 1_000_000;
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" ? v as Record<string, any> : {});
const idOf = (v: unknown): string => typeof v === "string" ? v : typeof obj(v).id === "string" ? obj(v).id : "";

/** Remember what a payment granted, so a later refund or dispute can find it. Idempotent. */
export async function recordGrant(db: D1Database, g: Omit<PaidGrant, "taken_ppm" | "dispute_ppm">, now: number): Promise<void> {
  if (!g.payment_intent || !g.user) return;
  if (await wasDeleted(db, g.user)) return;                 // a late event for a deleted account
  await db.prepare(
    "INSERT INTO paid_grants(payment_intent, user, kind, plan, seconds, packages, days, period_end, at) " +
    "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(payment_intent) DO NOTHING")
    .bind(g.payment_intent, g.user, g.kind, g.plan, Math.trunc(g.seconds), Math.trunc(g.packages), Math.trunc(g.days),
          Math.trunc(g.period_end), now).run();
}

/** The grant of a one-time pass. */
export const passGrant = (pi: string, user: string, pass: string) => {
  const p = PLANS[pass]!;
  return { payment_intent: pi, user, kind: "pass" as const, plan: pass, seconds: p.avatarSecondsIncluded,
           packages: p.packages, days: p.days, period_end: 0 };
};

/** The grant of an interview pack (seconds of live interview). */
export const packGrant = (pi: string, user: string, seconds: number) =>
  ({ payment_intent: pi, user, kind: "pack" as const, plan: "", seconds, packages: 0, days: 0, period_end: 0 });

/** The grant of one paid period of a renewing plan. */
export const periodGrant = (pi: string, user: string, plan: string, periodEnd: number) => {
  const p = PLANS[plan]!;
  return { payment_intent: pi, user, kind: "period" as const, plan, seconds: p.avatarSecondsIncluded,
           packages: p.packages, days: 0, period_end: periodEnd };
};

async function grantByPayment(db: D1Database, pi: string): Promise<PaidGrant | null> {
  return db.prepare("SELECT payment_intent, user, kind, plan, seconds, packages, days, period_end, taken_ppm, dispute_ppm " +
                    "FROM paid_grants WHERE payment_intent = ?").bind(pi).first<PaidGrant>();
}

/** A payment granted before grants were recorded: what Stripe says it paid for, recorded now. */
async function grantFromStripe(db: D1Database, b: Billing, pi: string, event: unknown, now: number): Promise<PaidGrant | null> {
  // A one-time checkout (a pass or a pack).
  const found = await stripeCall(b, "GET", `/checkout/sessions?payment_intent=${encodeURIComponent(pi)}&limit=1`);
  const s = Array.isArray(found.data) ? obj(found.data[0]) : {};
  const user = typeof s.client_reference_id === "string" ? s.client_reference_id : "";
  const meta = obj(s.metadata);
  if (user && s.mode === "payment") {
    if (meta.kind === "pass" && ONE_TIME_PASSES.includes(String(meta.pass))) {
      await recordGrant(db, passGrant(pi, user, String(meta.pass)), now);
    } else if (meta.kind === "credit_pack" && String(meta.pack) in PACKS) {
      await recordGrant(db, packGrant(pi, user, packSeconds(String(meta.pack))), now);
    }
    return grantByPayment(db, pi);
  }
  // A renewing plan's invoice: named on the charge (older API versions) or found by its payment.
  let invId = idOf(obj(obj(obj(event).data).object).invoice);
  if (!invId) {
    const pays = await stripeCall(b, "GET",
      `/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(pi)}&limit=1`);
    invId = Array.isArray(pays.data) ? idOf(obj(pays.data[0]).invoice) : "";
  }
  if (!invId) return null;
  const inv = invoiceParts(await stripeCall(b, "GET", `/invoices/${encodeURIComponent(invId)}`));
  const row = inv.sub ? await subById(db, inv.sub) : null;
  const owner = (typeof inv.meta.user === "string" && inv.meta.user) || row?.user || "";
  const plan = typeof inv.meta.plan === "string" && SUBSCRIPTION_PLANS.includes(inv.meta.plan) ? inv.meta.plan : row?.plan ?? "";
  if (!owner || !SUBSCRIPTION_PLANS.includes(plan) || inv.periodEnd <= 0) return null;
  await recordGrant(db, periodGrant(pi, owner, plan, inv.periodEnd), now);
  return grantByPayment(db, pi);
}

/** Take `ppm` millionths of the grant back (a negative share gives it back), as far as unspent. */
async function adjust(db: D1Database, g: PaidGrant, ppm: number, endPeriod: boolean, now: number): Promise<void> {
  const share = (n: number) => Math.round((n * ppm) / PPM);
  if (g.kind === "pack") {
    await db.prepare("UPDATE users SET credit_seconds = MAX(0, credit_seconds - ?) WHERE user = ?")
      .bind(share(g.seconds), g.user).run();
    return;
  }
  if (g.kind === "pass") {
    // Only while that pass is still the account's plan: a later plan is paid for on its own.
    await db.prepare(
      "UPDATE users SET pass_until = pass_until - ?1, pass_seconds = MAX(0, pass_seconds - ?2), " +
      "pass_packages = MAX(0, pass_packages - ?3) WHERE user = ?4 AND plan = ?5")
      .bind(share(g.days * DAY_SECONDS), share(g.seconds), share(g.packages), g.user, g.plan).run();
    return;
  }
  // A renewing plan's period: only while that period is the one running.
  await db.prepare(
    "UPDATE users SET pass_seconds = MAX(0, pass_seconds - ?1), pass_packages = MAX(0, pass_packages - ?2), " +
    "pass_until = CASE WHEN ?3 = 1 THEN MIN(pass_until, ?4) WHEN ?3 = 2 THEN MAX(pass_until, ?7) ELSE pass_until END " +
    "WHERE user = ?5 AND plan = ?6 AND pass_until <= ?7 AND pass_until > ?7 - 100 * 86400")
    .bind(share(g.seconds), share(g.packages), endPeriod ? 1 : ppm < 0 ? 2 : 0, now, g.user, g.plan, g.period_end).run();
}

/** Apply one refund or dispute step to the grant its payment bought. Returns what happened, or
 * null when the payment bought none of these (or the step was already applied). */
export async function reverseGrant(db: D1Database, b: Billing, r: Reversal, event: unknown, now: number):
    Promise<{ grant: PaidGrant; ppm: number } | null> {
  const g = (await grantByPayment(db, r.paymentIntent)) ?? (await grantFromStripe(db, b, r.paymentIntent, event, now));
  if (!g) return null;
  if (r.kind === "refund") {
    const target = Math.min(PPM, Math.round((r.refunded * PPM) / r.amount));
    // Guarded: only the share not taken yet, and only once per share.
    const row = await db.prepare(
      "UPDATE paid_grants SET taken_ppm = MAX(taken_ppm, ?1) WHERE payment_intent = ?2 AND taken_ppm < ?1 " +
      "RETURNING taken_ppm").bind(target, g.payment_intent).first();
    if (!row) return null;
    // A dispute already holding the rest covers the part refunded now.
    const extra = Math.max(0, target - g.taken_ppm - g.dispute_ppm);
    if (g.dispute_ppm > 0) {
      await db.prepare("UPDATE paid_grants SET dispute_ppm = MAX(0, dispute_ppm - ?) WHERE payment_intent = ?")
        .bind(target - g.taken_ppm - extra, g.payment_intent).run();
    }
    if (extra > 0) await adjust(db, g, extra, target >= PPM, now);
    return { grant: g, ppm: extra };
  }
  if (r.step === "created") {
    const hold = PPM - g.taken_ppm - g.dispute_ppm;
    if (hold <= 0) return null;
    const row = await db.prepare(
      "UPDATE paid_grants SET dispute_ppm = dispute_ppm + ?1 WHERE payment_intent = ?2 AND dispute_ppm = ?3 RETURNING 1")
      .bind(hold, g.payment_intent, g.dispute_ppm).first();
    if (!row) return null;
    await adjust(db, g, hold, true, now);
    return { grant: g, ppm: hold };
  }
  if (g.dispute_ppm <= 0) return null;
  const row = await db.prepare(
    "UPDATE paid_grants SET dispute_ppm = 0, taken_ppm = taken_ppm + CASE WHEN ?1 = 'lost' THEN ?2 ELSE 0 END " +
    "WHERE payment_intent = ?3 AND dispute_ppm = ?2 RETURNING 1").bind(r.step, g.dispute_ppm, g.payment_intent).first();
  if (!row) return null;
  if (r.step === "won") await adjust(db, g, -g.dispute_ppm, false, now);   // the business kept the money
  return { grant: g, ppm: r.step === "won" ? -g.dispute_ppm : 0 };
}
