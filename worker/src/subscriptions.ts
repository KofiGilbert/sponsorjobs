// Plans that renew automatically (owner decision 2026-11-20): Stripe's subscription events turned
// into what an account may use, plus cancel, resume, the billing portal and renewal reminders.
//
// Entitlement: an account is on its plan until the end of the period it has PAID for. Each paid
// invoice for a whole period (invoice.paid; an upgrade's prorated invoice is not one: switchPlan
// grants the upgrade and records it under that invoice, kind 'upgrade') starts a
// period with fresh allowances, once per invoice id
// (store.grantSubscriptionPeriodOnce), and access runs to that invoice's period end. Nothing else
// extends access: a failed renewal (invoice.payment_failed) just marks the plan so the app can
// say so, and access ends when the paid period does unless a retry succeeds. A subscription that
// is deleted (cancelled immediately, or ended unpaid) ends access at once.
//
// The `subscriptions` table (migrations/0014) mirrors what the app shows: the plan, whether it
// renews and when. It follows customer.subscription.created / updated / deleted, applying an event
// only when it is not older than the last one applied (Stripe does not promise delivery order).
//
// Stripe's object shapes changed in its 2025 API versions (the period end moved onto subscription
// items; an invoice's subscription moved under `parent`), and our webhook endpoint renders events
// in the account's default version, so every reader below accepts both shapes.
//
// Renewal reminder: Stripe sends invoice.upcoming a few days before each renewal (the number of
// days is the "Upcoming renewal events" setting in the Stripe dashboard, docs/stripe-setup.md). We
// answer it with our own e-mail through the existing mailer, once per subscription and period, so
// the reminder does not depend on which customer e-mails are switched on in Stripe.

import { wasDeleted } from "./account_delete";
import { emailOf } from "./accounts";
import { emailHtml } from "./email_layout";
import { type Billing, billingFor, planForPrice, StripeError, stripeCall } from "./billing";
import type { Env } from "./env";
import { countSend, mailerFrom, type SendUsage } from "./mailer";
import { PLANS, priceCents, SUBSCRIPTION_PLANS, subscriptionPlan } from "./metering";
import { studentEligible, studentRow } from "./student";
import { endSubscriptionAccess, grantSubscriptionPeriodOnce } from "./store";

/** Statuses in which a subscription is still running (it may renew, or end at its period end). */
export const LIVE_STATUSES = ["active", "trialing", "past_due"] as const;
const ENDED_STATUSES = new Set(["canceled", "unpaid", "incomplete_expired"]);

export interface SubRow {
  id: string; user: string; customer: string | null; plan: string; status: string;
  current_period_end: number; cancel_at_period_end: number; consent_at: number | null;
  payment_failed_at: number | null; created_at: number; event_at: number;
}

const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" ? v as Record<string, any> : {});
const idOf = (v: unknown): string => typeof v === "string" ? v : typeof obj(v).id === "string" ? obj(v).id : "";
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0);
const validPlan = (v: unknown): string | null => (typeof v === "string" && SUBSCRIPTION_PLANS.includes(v) ? v : null);

// ---- reading Stripe objects (both API shapes) ------------------------------------------------- //

/** A subscription's current period end: top level before 2025-03, on its items after. */
export function subPeriodEnd(sub: Record<string, any>): number {
  const top = num(sub.current_period_end);
  if (top) return top;
  const items = Array.isArray(obj(sub.items).data) ? obj(sub.items).data : [];
  return items.reduce((m: number, it: unknown) => Math.max(m, num(obj(it).current_period_end)), 0);
}

/** A subscription's current period start, in the same two shapes; 0 when Stripe did not say. */
export function subPeriodStart(sub: Record<string, any>): number {
  const top = num(sub.current_period_start);
  if (top) return top;
  const items = Array.isArray(obj(sub.items).data) ? obj(sub.items).data : [];
  const starts = items.map((it: unknown) => num(obj(it).current_period_start)).filter((x: number) => x > 0);
  return starts.length ? Math.min(...starts) : 0;
}

/** The share of the period still to run at `at`, 0..1: what a mid-period upgrade's prorated charge
 * pays for, so the extra allowance is scaled by the same share. The period comes from Stripe's
 * subscription, else from the stored end and the plan's own length. */
export function periodShareLeft(sub: Record<string, any>, row: SubRow, days: number, at: number): number {
  const end = subPeriodEnd(sub) || row.current_period_end;
  const start = subPeriodStart(sub) || (end - Math.max(1, days) * 86_400);
  if (!(end > start)) return 0;
  return Math.min(1, Math.max(0, (end - at) / (end - start)));
}

/** Whether a subscription is set to end instead of renewing: cancel_at_period_end, or a cancel_at
 * at (or before) the period end, which is how newer API versions record a portal cancellation. */
export function subCanceling(sub: Record<string, any>): boolean {
  if (sub.cancel_at_period_end === true) return true;
  const at = num(sub.cancel_at);
  return at > 0 && at <= subPeriodEnd(sub) + 60;
}

/** The first price id on a subscription or invoice line. */
function priceOfItem(it: Record<string, any>): string {
  return idOf(it.price) || idOf(obj(obj(it.pricing).price_details).price) || idOf(it.plan);
}

export function subPlan(sub: Record<string, any>, b: Billing): string | null {
  const fromMeta = validPlan(obj(sub.metadata).plan);
  if (fromMeta) return fromMeta;
  const items = Array.isArray(obj(sub.items).data) ? obj(sub.items).data : [];
  for (const it of items) {
    const p = planForPrice(b, priceOfItem(obj(it)));
    if (p) return p;
  }
  return null;
}

/** Whether an invoice line is a proration (a mid-period plan change), in both API shapes. Since
 * 2025-03 the flag sits under the line's parent: `subscription_item_details` for a subscription
 * item's line, `invoice_item_details` for the pending invoice items a price change creates (which
 * is how an upgrade's prorated lines arrive). */
export const isProration = (l: Record<string, any>): boolean => {
  const parent = obj(l.parent);
  return l.proration === true || obj(parent.subscription_item_details).proration === true ||
    obj(parent.invoice_item_details).proration === true;
};

/** The subscription an invoice belongs to, its metadata, its paid period end and its price.
 * `fullPeriodEnd` is the end of the period its whole-period lines pay for, 0 when every line is a
 * proration: an upgrade's prorated charge pays for the rest of the period already running
 * (switchPlan adds that share), never for a fresh period. */
export function invoiceParts(inv: Record<string, any>) {
  const parent = obj(obj(inv.parent).subscription_details);
  const sub = idOf(inv.subscription) || idOf(parent.subscription);
  const meta = { ...obj(parent.metadata), ...obj(obj(inv.subscription_details).metadata) };
  const lines = Array.isArray(obj(inv.lines).data) ? obj(inv.lines).data.map(obj) : [];
  const periodEnd = lines.reduce((m: number, l: Record<string, any>) => Math.max(m, num(obj(l.period).end)), 0);
  const fullPeriodEnd = lines.filter((l: Record<string, any>) => !isProration(l))
    .reduce((m: number, l: Record<string, any>) => Math.max(m, num(obj(l.period).end)), 0);
  const periodStarts = lines.map((l: Record<string, any>) => num(obj(l.period).start)).filter((x: number) => x > 0);
  const periodStart = periodStarts.length ? Math.min(...periodStarts) : 0;
  const price = lines.map(priceOfItem).find((p: string) => p) ?? "";
  return { sub, meta, periodEnd, fullPeriodEnd, periodStart, price };
}

// ---- the table ------------------------------------------------------------------------------- //

export async function subById(db: D1Database, id: string): Promise<SubRow | null> {
  return id ? db.prepare("SELECT * FROM subscriptions WHERE id = ?").bind(id).first<SubRow>() : null;
}

/** The account's running subscription, if any (newest first). */
export async function liveSub(db: D1Database, user: string): Promise<SubRow | null> {
  return db.prepare(
    `SELECT * FROM subscriptions WHERE user = ? AND status IN (${LIVE_STATUSES.map((s) => `'${s}'`).join(", ")}) ` +
    "ORDER BY created_at DESC LIMIT 1").bind(user).first<SubRow>();
}

/** The newest Stripe customer this account has paid as, for the portal and the next checkout. */
export async function customerOf(db: D1Database, user: string): Promise<string | null> {
  const r = await db.prepare("SELECT customer FROM subscriptions WHERE user = ? AND customer IS NOT NULL " +
                             "ORDER BY created_at DESC LIMIT 1").bind(user).first<{ customer: string }>();
  return r?.customer ?? null;
}

/** The dearer plan paid for this period while a move down waits for the renewal (Pro paid for,
 * Standard from the renewal), or null. A move down changes Stripe's price at once without a refund,
 * so the subscription already names the cheaper plan; the account (users.plan, the allowance) keeps
 * the plan paid for until the renewal's invoice. Like Claude's and ChatGPT's plan pages (2026-12-16,
 * Kofi), the person is on the plan they paid for until then, with "Changes to Standard on <date>". */
export function paidAbove(r: SubRow, paidPlan: string | null | undefined): string | null {
  if (!paidPlan || paidPlan === r.plan) return null;
  const paid = PLANS[paidPlan], cur = PLANS[r.plan];
  if (!paid?.tier || !cur?.tier || paid.interval !== cur.interval) return null;
  return switchIsUp(r.plan, paidPlan) ? paidPlan : null;
}

/** The plan this period was paid at, which a switch is measured from: the account's own plan
 * (`paidPlan`, while its pass runs) when a change is waiting for the renewal, so it differs from the
 * plan the subscription already names (in either direction: a move down, or a student price that
 * ended). Otherwise the subscription's plan. */
export function periodPlan(r: SubRow, paidPlan: string | null | undefined): string {
  const paid = PLANS[paidPlan ?? ""], cur = PLANS[r.plan];
  return paid?.tier && cur?.tier && paid.interval === cur.interval ? paid.name : r.plan;
}

/** What the app shows about a running plan: whether and when it renews, or when it ends. With the
 * account's paid plan (`paidPlan`, only while its pass runs): during a move down that waits for the
 * renewal, the plan shown is the one paid for, and `next_plan` the one it changes to at `changes_at`. */
export function subView(r: SubRow | null, paidPlan?: string | null) {
  if (!r || !LIVE_STATUSES.includes(r.status as typeof LIVE_STATUSES[number])) return null;
  const end = r.current_period_end || null;
  const canceling = Boolean(r.cancel_at_period_end);
  const paid = paidAbove(r, paidPlan);
  const shown = paid ?? r.plan;
  const next = paid && !canceling ? r.plan : null;
  return {
    plan: shown, tier: PLANS[shown]?.tier ?? null, interval: PLANS[shown]?.interval ?? null,
    price_label: PLANS[shown]?.priceLabel ?? null, status: r.status,
    renews: !canceling, renews_at: canceling ? null : end, ends_at: canceling ? end : null,
    current_period_end: end, cancel_at_period_end: canceling,
    payment_failed: r.status === "past_due" || Boolean(r.payment_failed_at),
    next_plan: next, next_tier: next ? PLANS[next]?.tier ?? null : null,
    next_price_label: next ? PLANS[next]?.priceLabel ?? null : null, changes_at: next ? end : null,
  };
}

/** Write a subscription's state from a Stripe subscription object, unless a newer event already
 * did. Returns the row as stored. */
async function upsertFromSub(db: D1Database, sub: Record<string, any>, user: string, plan: string,
                             eventAt: number, now: number): Promise<SubRow | null> {
  await db.prepare(
    `INSERT INTO subscriptions(id, user, customer, plan, status, current_period_end, cancel_at_period_end, created_at, event_at)
     VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT(id) DO UPDATE SET
       customer = COALESCE(excluded.customer, subscriptions.customer),
       plan = excluded.plan, status = excluded.status,
       current_period_end = CASE WHEN excluded.current_period_end > 0 THEN excluded.current_period_end
                                 ELSE subscriptions.current_period_end END,
       cancel_at_period_end = excluded.cancel_at_period_end,
       payment_failed_at = CASE WHEN excluded.status = 'active' THEN NULL ELSE subscriptions.payment_failed_at END,
       event_at = excluded.event_at
     WHERE excluded.event_at >= subscriptions.event_at`,
  ).bind(idOf(sub), user, idOf(sub.customer) || null, plan, String(sub.status ?? "active"), subPeriodEnd(sub),
         subCanceling(sub) ? 1 : 0, num(sub.created) || now, eventAt).run();
  return subById(db, idOf(sub));
}

// ---- webhook --------------------------------------------------------------------------------- //

const HANDLED = new Set([
  "checkout.session.completed", "invoice.paid", "invoice.payment_failed", "invoice.upcoming",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
]);

/** Apply one VERIFIED Stripe event that concerns a renewing plan. Anything else is ignored (the
 * one-time payments are granted by billing.grantFor). Throws only on a database or mail failure,
 * which the route turns into a 5xx so Stripe delivers the event again; every step is idempotent. */
export async function applySubscriptionEvent(env: Env, b: Billing, event: unknown, now: number): Promise<void> {
  const e = obj(event);
  const type = String(e.type ?? "");
  if (!HANDLED.has(type)) return;
  const o = obj(obj(e.data).object);
  const eventAt = num(e.created) || now;
  const db = env.DB;

  if (type === "checkout.session.completed") {
    if (o.mode !== "subscription") return;
    const meta = obj(o.metadata);
    const user = typeof o.client_reference_id === "string" ? o.client_reference_id : "";
    const plan = validPlan(meta.plan);
    const subId = idOf(o.subscription);
    if (!user || !plan || !subId || await wasDeleted(db, user)) return;
    // Remember who the subscription belongs to and the consent time; the period itself is granted
    // by invoice.paid (which may arrive before or after this event).
    await db.prepare(
      `INSERT INTO subscriptions(id, user, customer, plan, status, consent_at, created_at, event_at)
       VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)
       ON CONFLICT(id) DO UPDATE SET customer = COALESCE(subscriptions.customer, excluded.customer),
         consent_at = COALESCE(subscriptions.consent_at, excluded.consent_at)`,
    ).bind(subId, user, idOf(o.customer) || null, plan, o.payment_status === "paid" ? "active" : "incomplete",
           num(Number(meta.consent_at)) || null, now).run();
    return;
  }

  if (type.startsWith("invoice.")) {
    const inv = invoiceParts(o);
    if (!inv.sub) return;                                      // not a plan's invoice
    const row = await subById(db, inv.sub);
    const user = (typeof inv.meta.user === "string" && inv.meta.user) || row?.user || "";
    const plan = validPlan(inv.meta.plan) ?? row?.plan ?? planForPrice(b, inv.price);
    if (!user || !plan || !validPlan(plan)) {
      console.error(`subscription ${inv.sub}: ${type} with no known account or plan; ignored`);
      return;
    }
    if (await wasDeleted(db, user)) return;                    // the account was deleted (src/account_delete.ts)
    if (type === "invoice.paid") {
      const invId = idOf(o);
      if (!invId || inv.periodEnd <= 0) return;
      // Test mode: a plan paid with Stripe's test card is honoured only for an account that is a
      // named tester NOW (STRIPE_TEST_ACCOUNTS); one taken off the list gets no further period.
      if (!billingFor(env, user)) {
        console.log(`subscription ${inv.sub}: test-mode renewal for an account that is not a named tester; not granted`);
        return;
      }
      // Only an invoice that pays for a whole period starts one. An upgrade's prorated invoice
      // (every line a proration) pays for the rest of the period already running, which
      // switchPlan added when the switch was made: it grants nothing, moves no period end and
      // does not mark an unpaid renewal paid.
      if (inv.fullPeriodEnd <= 0) return;
      // Recorded with the grant under the payment when the invoice names it (older API versions),
      // else under the invoice, which src/refunds.ts asks Stripe for.
      const pi = idOf(o.payment_intent);
      await grantSubscriptionPeriodOnce(db, `invoice:${invId}`, user, plan, inv.fullPeriodEnd, now, pi || `invoice:${invId}`);
      await db.prepare(
        `INSERT INTO subscriptions(id, user, customer, plan, status, current_period_end, created_at, event_at)
         VALUES(?1, ?2, ?3, ?4, 'active', ?5, ?6, 0)
         ON CONFLICT(id) DO UPDATE SET customer = COALESCE(subscriptions.customer, excluded.customer),
           current_period_end = MAX(subscriptions.current_period_end, excluded.current_period_end),
           status = CASE WHEN subscriptions.status IN ('past_due', 'incomplete') THEN 'active' ELSE subscriptions.status END,
           payment_failed_at = NULL`,
      ).bind(inv.sub, user, idOf(o.customer) || null, plan, inv.fullPeriodEnd, now).run();
      // The period is paid for at the price it was charged. If the student check has run out by
      // its end, the next one is charged at the Standard price (when invoice.upcoming did not
      // already move it). A Stripe failure throws, so the event is delivered again.
      await endLapsedStudentPrice(env, b, await subById(db, inv.sub), user, plan, inv.fullPeriodEnd, now);
      return;
    }
    if (type === "invoice.payment_failed") {
      if (!row) return;
      await db.prepare("UPDATE subscriptions SET payment_failed_at = ?, " +
                       "status = CASE WHEN status = 'active' THEN 'past_due' ELSE status END WHERE id = ?")
        .bind(now, inv.sub).run();
      return;
    }
    // invoice.upcoming: the renewal reminder. A student price whose school check has run out by
    // the renewal moves to the Standard price first, and the reminder says so.
    const renewAt = inv.periodStart || row?.current_period_end || now;
    const renews = await endLapsedStudentPrice(env, b, row, user, plan, renewAt, now);
    await sendRenewalReminder(env, row, user, renews, inv, renews === plan ? num(o.amount_due) : 0, now,
                              renews === plan ? undefined : STUDENT_ENDED_LINE);
    return;
  }

  // customer.subscription.created / updated / deleted
  const subId = idOf(o);
  if (!subId) return;
  const row = await subById(db, subId);
  const user = (typeof obj(o.metadata).user === "string" && obj(o.metadata).user) || row?.user || "";
  const plan = subPlan(o, b) ?? row?.plan ?? null;
  if (!user || !plan) {
    console.error(`subscription ${subId}: ${type} with no known account or plan; ignored`);
    return;
  }
  if (await wasDeleted(db, user)) return;                      // the account was deleted (src/account_delete.ts)
  const status = type === "customer.subscription.deleted" ? "canceled" : String(o.status ?? "active");
  const after = await upsertFromSub(db, { ...o, status }, user, plan, eventAt, now);
  if (ENDED_STATUSES.has(status)) await endSubscriptionAccess(db, user, subId, now);
  // A cancellation undone (the portal's renew button): the renewal it brings back must pass the
  // student check like any other, so a lapsed student price moves to Standard now.
  if (row?.cancel_at_period_end && after && !after.cancel_at_period_end) {
    await endLapsedStudentPrice(env, b, after, user, after.plan, after.current_period_end || now, now);
  }
}

/** The reminder e-mail before a renewal, at most once per subscription and period. */
/** The line a renewal reminder adds when the student price ended. */
export const STUDENT_ENDED_LINE = "Your student price has ended because your school email check is more than 12 months old. " +
  "To get it back, confirm a school email in SponsorJobs before the renewal.";

/** A student-priced plan whose school check no longer holds at `at` (the renewal): move it to the
 * Standard price of the same interval from the next renewal, with nothing charged now, and return
 * the plan it renews as. Any other plan, or a check that still holds, is returned unchanged. */
export async function endLapsedStudentPrice(env: Env, b: Billing, row: SubRow | null, user: string, plan: string,
                                            at: number, now: number): Promise<string> {
  const p = PLANS[plan];
  if (!row || p?.tier !== "student" || !p.interval) return plan;
  const target = subscriptionPlan("standard", p.interval);
  if (row.plan === target) return target;                      // already moved (an earlier event)
  if (row.plan !== plan) return plan;
  if (!LIVE_STATUSES.includes(row.status as typeof LIVE_STATUSES[number]) || row.cancel_at_period_end) return plan;
  if (studentEligible(await studentRow(env.DB, user), at)) return plan;
  const price = b.planPrices[target];
  if (!price) {
    console.error(`subscription ${row.id}: the student price ended but ${target} has no price; left as is`);
    return plan;
  }
  const item = await itemOf(b, row);
  const sub = await stripeCall(b, "POST", `/subscriptions/${encodeURIComponent(row.id)}`, {
    items: [{ id: item, price }],
    metadata: { plan: target, user },
    proration_behavior: "none",
  });
  await upsertFromSub(env.DB, sub, row.user, target, Math.max(now, row.event_at), now);
  console.log(`subscription ${row.id}: the student price ended; renews as ${target}`);
  return target;
}

async function sendRenewalReminder(env: Env, row: SubRow | null, user: string, plan: string,
                                   inv: ReturnType<typeof invoiceParts>, amountDue: number, now: number,
                                   note?: string) {
  if (row && (row.cancel_at_period_end || !LIVE_STATUSES.includes(row.status as typeof LIVE_STATUSES[number]))) return;
  const renewAt = inv.periodStart || row?.current_period_end || 0;
  if (!renewAt) return;
  const mailer = mailerFrom(env);
  const email = await emailOf(env.DB, user);
  if (!mailer || !email) {
    console.error(`renewal reminder for ${inv.sub} not sent: ${mailer ? "no e-mail on the account" : "no mailer configured"}`);
    return;
  }
  const key = `reminder:${inv.sub}:${renewAt}`;
  const claimed = await env.DB.prepare("INSERT OR IGNORE INTO processed_events(key, at) VALUES(?, ?)").bind(key, now).run();
  if ((claimed.meta.changes ?? 0) === 0) return;               // already sent for this period
  const p = PLANS[plan]!;
  const price = amountDue > 0 ? `$${(amountDue / 100).toFixed(amountDue % 100 ? 2 : 0)}` : p.priceLabel;
  const date = new Date(renewAt * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const every = p.months === 1 ? "every month" : `every ${p.months} months`;
  const name = `${p.tier === "student" ? "Student" : p.tier === "pro" ? "Pro" : "Standard"} plan`;
  let usage: SendUsage | void;
  try {
    usage = await mailer.send({
      to: email,
      subject: `Your SponsorJobs plan renews on ${date}`,
      text: (note ? `${note}\n\n` : "") +
            `Your SponsorJobs ${name} renews on ${date}. You will be charged ${price}, and it renews ${every} until you cancel.\n\n` +
            "Nothing to do if you want to keep it. To cancel, open SponsorJobs, click your account, then Manage plan, " +
            "then Manage plan on your current plan. You keep the plan until the end of the period you paid for.\n",
      html: emailHtml({
        preheader: `You will be charged ${price} on ${date}.`,
        heading: `Your plan renews on ${date}`,
        lines: [...(note ? [note] : []),
                `Your ${name} renews for ${price}, then ${every} until you cancel. Nothing to do if you want to keep it.`,
                "To cancel, open SponsorJobs, click your account, then Manage plan, then Manage plan on your current plan. " +
                "You keep the plan until the end of the period you paid for."],
      }),
    });
  } catch (err) {
    // Let a redelivery try again, and make Stripe redeliver.
    await env.DB.prepare("DELETE FROM processed_events WHERE key = ?").bind(key).run();
    throw err;
  }
  await countSend(env, now, usage);
}

// ---- cancel, resume, portal ------------------------------------------------------------------ //

/** Set a running subscription to end at its period end (cancel) or to renew again (resume), on
 * Stripe first, then here from Stripe's answer. Returns the stored row. */
export async function setCanceling(env: Env, b: Billing, row: SubRow, cancel: boolean, now: number): Promise<SubRow | null> {
  let sub = await stripeCall(b, "POST", `/subscriptions/${encodeURIComponent(row.id)}`, { cancel_at_period_end: cancel });
  // A cancellation made in the billing portal on a newer API version sets cancel_at instead;
  // resuming clears that too.
  if (!cancel && num(sub.cancel_at) > 0) {
    sub = await stripeCall(b, "POST", `/subscriptions/${encodeURIComponent(row.id)}`, { cancel_at: "" });
  }
  return upsertFromSub(env.DB, sub, row.user, subPlan(sub, b) ?? row.plan, Math.max(now, row.event_at), now);
}

/** Move a running plan to another plan of the same interval (any two of Student, Standard and Pro;
 * Pro since 2026-12-09, monthly only), the way
 * Claude's and ChatGPT's plan pages switch plans. A move to a dearer plan takes effect now: Stripe
 * charges the prorated difference at once (or refuses, and nothing changes, if the card is
 * declined), and the extra allowance of the dearer plan is added to this period. A move to a
 * cheaper plan changes the price from the next renewal without a refund: this period keeps what
 * was paid for, and the next invoice.paid grants the cheaper plan's allowance. */
/** Whether moving from one plan to another costs more (charged now) or less (from the renewal), by
 * price: Student < Standard < Pro, so Standard or Student -> Pro is an upgrade and Pro -> Standard a
 * downgrade that keeps Pro's allowance until the renewal. */
export const switchIsUp = (from: string, to: string): boolean =>
  priceCents(PLANS[to]!) > priceCents(PLANS[from]!);

/** The subscription's one item id, which a price change has to name. */
const itemOf = async (b: Billing, row: SubRow): Promise<string> => (await itemAndPrice(b, row)).item;

async function itemAndPrice(b: Billing, row: SubRow): Promise<{ item: string; price: string }> {
  const cur = await stripeCall(b, "GET", `/subscriptions/${encodeURIComponent(row.id)}`);
  const items = Array.isArray(obj(cur.items).data) ? obj(cur.items).data.map(obj) : [];
  const item = idOf(items[0]);
  if (!item) throw new Error(`subscription ${row.id} has no item`);
  return { item, price: priceOfItem(items[0]!) };
}

/** A card's brand and last 4 digits from a payment method or a legacy card source (expanded);
 * null for anything else (an id that was not expanded, a bank account, a wallet without a card). */
function cardOf(v: unknown): { brand: string; last4: string } | null {
  const o = obj(v), c = obj(o.card);
  if (typeof c.last4 === "string" && c.last4) return { brand: String(c.brand || ""), last4: c.last4 };
  if (o.object === "card" && typeof o.last4 === "string" && o.last4) return { brand: String(o.brand || ""), last4: o.last4 };
  return null;
}

/** One side of the proration: the new plan for the rest of the period, or the credit for the
 * unused time of the old one. Several lines of one sign add up; the period spans them all. */
function prorationPart(lines: Record<string, any>[], plan: string) {
  if (!lines.length) return null;
  const starts = lines.map(l => num(obj(l.period).start)).filter(n => n > 0);
  const ends = lines.map(l => num(obj(l.period).end)).filter(n => n > 0);
  return { plan, amount: lines.reduce((t, l) => t + num(l.amount), 0),
           period_start: starts.length ? Math.min(...starts) : null, period_end: ends.length ? Math.max(...ends) : null };
}

/** The subscription with its default card expanded (its own, else the customer's), for the
 * confirm pop-up's card row. */
const SUB_EXPAND = ["default_payment_method", "default_source",
                    "customer.invoice_settings.default_payment_method", "customer.default_source"]
  .map(e => `expand%5B%5D=${encodeURIComponent(e)}`).join("&");

/** The preview of a switch that charges nothing now (a move down, or back to the plan paid for):
 * the same shape as previewSwitch, without asking Stripe. */
export function freeSwitchPreview(row: SubRow, target: string, now: number, keep: boolean, base = row.plan) {
  return { amount_due: 0, currency: "usd", proration_date: now, keep, plan: target, from_plan: keep ? row.plan : base,
           remaining: null, unused: null, next_amount: priceCents(PLANS[target]!),
           next_date: row.current_period_end || null, card: null };
}

/** What a move to a dearer plan charges today, from Stripe's own invoice preview, so the app can
 * show the exact amount before the person confirms. `proration_date` is passed back on the switch
 * so Stripe charges exactly the previewed amount. With it, for the confirm pop-up (2026-12-16):
 * the two proration lines (`remaining`: the new plan for the rest of the period; `unused`: the
 * credit for the old plan's unused time, negative), what renews when (`next_amount` in cents,
 * `next_date`), and the default card's brand and last 4 (`card`, null when there is none).
 *
 * `base` is the plan this period was paid at (periodPlan). When a change waits for the renewal,
 * Stripe's subscription already carries another price and its preview credits that one, so the
 * credit is taken from a second preview, of a move to `base` at the same moment: the amount is the
 * one switchPlan charges, from `base` to the new plan. */
export async function previewSwitch(b: Billing, row: SubRow, target: string, now: number, base = row.plan) {
  const price = b.planPrices[target], basePrice = b.planPrices[base];
  if (!price || (base !== row.plan && !basePrice)) throw new Error(`no price for ${price ? base : target}`);
  const cur = await stripeCall(b, "GET", `/subscriptions/${encodeURIComponent(row.id)}?${SUB_EXPAND}`);
  const items = Array.isArray(obj(cur.items).data) ? obj(cur.items).data.map(obj) : [];
  const item = idOf(items[0]);
  if (!item) throw new Error(`subscription ${row.id} has no item`);
  const preview = async (to: string) => {
    const inv = await stripeCall(b, "POST", "/invoices/create_preview", {
      customer: row.customer || undefined,
      subscription: row.id,
      subscription_details: { items: [{ id: item, price: to }], proration_behavior: "always_invoice", proration_date: now },
    });
    const lines = Array.isArray(obj(inv.lines).data) ? obj(inv.lines).data.map(obj) : [];
    return { inv, prorated: lines.filter(isProration) as Record<string, any>[] };
  };
  let { inv, prorated } = await preview(price);
  if (base !== row.plan) {
    // The new plan's line, and the unused time of the plan paid for (its own line, as a credit).
    const plus = (l: Record<string, any>) => num(l.amount) > 0;
    prorated = [...prorated.filter(plus),
                ...(await preview(basePrice!)).prorated.filter(plus).map((l) => ({ ...l, amount: -num(l.amount) }))];
  }
  const amount = prorated.length ? prorated.reduce((t: number, l: Record<string, any>) => t + num(l.amount), 0) : num(inv.amount_due);
  const customer = obj(cur.customer);
  const card = cardOf(cur.default_payment_method) || cardOf(cur.default_source)
    || cardOf(obj(customer.invoice_settings).default_payment_method) || cardOf(customer.default_source);
  return {
    amount_due: Math.max(0, amount), currency: String(inv.currency || "usd"), proration_date: now, keep: false,
    plan: target, from_plan: base,
    remaining: prorationPart(prorated.filter((l: Record<string, any>) => num(l.amount) > 0), target),
    unused: prorationPart(prorated.filter((l: Record<string, any>) => num(l.amount) < 0), base),
    next_amount: priceCents(PLANS[target]!),
    next_date: subPeriodEnd(cur) || row.current_period_end || null,
    card,
  };
}

/** Another switch of the same subscription is running, or it changed since it was read. */
export class SwitchBusy extends Error {}

/** One switch at a time for a subscription whose waiting change has to be undone first (two calls
 * to Stripe). The lock is a processed_events row, dropped at the end; one left behind by a call
 * that died is taken over after two minutes. */
async function withSwitchLock<T>(db: D1Database, subId: string, fn: () => Promise<T>): Promise<T> {
  const key = `switching:${subId}`, at = Math.floor(Date.now() / 1000);
  const got = await db.prepare("INSERT INTO processed_events(key, at) VALUES(?1, ?2) " +
                               "ON CONFLICT(key) DO UPDATE SET at = excluded.at WHERE at < ?2 - 120 RETURNING key").bind(key, at).first();
  if (!got) throw new SwitchBusy(`subscription ${subId}: a switch is already running`);
  try {
    return await fn();
  } finally {
    await db.prepare("DELETE FROM processed_events WHERE key = ?").bind(key).run();
  }
}

/** What a switch starts from besides the subscription's row. `base`: the plan this period was paid
 * at (periodPlan). `stored`: the plan on the account right now (users.plan). `keep`: back to the
 * plan already paid for (a move down undone before the renewal): nothing is charged and nothing is
 * added, since this period was paid at that plan and the account still has its allowance. */
export interface SwitchFrom { base?: string; stored?: string; keep?: boolean }

export async function switchPlan(env: Env, b: Billing, row: SubRow, target: string, now: number,
                                 prorationDate?: number, o: SwitchFrom = {}): Promise<SubRow | null> {
  const base = o.base ?? row.plan, stored = o.stored ?? base;
  const price = b.planPrices[target], basePrice = b.planPrices[base], rowPrice = b.planPrices[row.plan];
  const from = PLANS[base], to = PLANS[target];
  if (!price || !from || !to) throw new Error(`no price for ${target}`);
  const path = `/subscriptions/${encodeURIComponent(row.id)}`;
  const reprice = (item: string, plan: string, p: string) =>
    stripeCall(b, "POST", path, { items: [{ id: item, price: p }], metadata: { plan }, proration_behavior: "none" });
  if (o.keep || !switchIsUp(base, target)) {
    // From the renewal, with nothing charged or credited now.
    const sub = await reprice(await itemOf(b, row), target, price);
    return upsertFromSub(env.DB, sub, row.user, target, Math.max(now, row.event_at), now);
  }
  const upgrade = async (item: string): Promise<Record<string, any>> => {
    const sub = await stripeCall(b, "POST", path, {
      items: [{ id: item, price }],
      metadata: { plan: target },
      proration_behavior: "always_invoice",
      proration_date: prorationDate || undefined,
      payment_behavior: "error_if_incomplete",
    });
    await grantUpgrade(env.DB, row, base, stored, target, sub, prorationDate ?? now, now);
    return sub;
  };
  if (base === row.plan) {
    const sub = await upgrade(await itemOf(b, row));
    return upsertFromSub(env.DB, sub, row.user, target, Math.max(now, row.event_at), now);
  }
  // A change waits for the renewal, so Stripe's subscription already carries another price than the
  // one this period was paid at, and Stripe prorates from the price it carries. Put the paid price
  // back first (nothing charged), then upgrade: the charge is the difference from the plan paid for.
  if (!basePrice || !rowPrice) throw new Error(`no price for ${basePrice ? row.plan : base}`);
  return withSwitchLock(env.DB, row.id, async () => {
    const { item, price: current } = await itemAndPrice(b, row);
    if (current !== rowPrice) throw new SwitchBusy(`subscription ${row.id} changed since it was read`);
    await reprice(item, base, basePrice);
    let sub: Record<string, any>;
    try {
      sub = await upgrade(item);
    } catch (err) {
      // Refused (a declined card): the waiting change goes back as it was. An unclear failure is
      // left alone; Stripe's own events then say what the subscription became.
      if (err instanceof StripeError && err.status < 500) {
        try {
          await upsertFromSub(env.DB, await reprice(item, row.plan, rowPrice), row.user, row.plan, justNow(), now);
        } catch (again) {
          console.error(`subscription ${row.id}: the waiting change to ${row.plan} was not put back:`,
                        again instanceof Error ? again.message : again);
        }
      }
      throw err;
    }
    // Stamped after both calls, so the first call's event, whenever it arrives, is the older one.
    return upsertFromSub(env.DB, sub, row.user, target, justNow(), now);
  });
}

const justNow = () => Math.floor(Date.now() / 1000) + 1;

/** Give what an upgrade's prorated charge paid for: the dearer plan, and the extra allowance for the
 * share of the period still to run at `at`, on top of what the account has left. `base` is the plan
 * the charge was measured from, `stored` the plan on the account. */
async function grantUpgrade(db: D1Database, row: SubRow, base: string, stored: string, target: string,
                            sub: Record<string, any>, at: number, now: number): Promise<void> {
  const from = PLANS[base]!, to = PLANS[target]!;
  // Stripe charges the price difference for the time left in the period, so the extra allowance
  // is the same share of the difference.
  const share = periodShareLeft(sub, row, from.days, at);
  const packages = Math.round(Math.max(0, to.packages - from.packages) * share);
  const seconds = Math.round(Math.max(0, to.avatarSecondsIncluded - from.avatarSecondsIncluded) * share);
  const stmts = [db.prepare(
    "UPDATE users SET plan = ?1, pass_packages = MAX(0, pass_packages) + ?2, pass_seconds = MAX(0, pass_seconds) + ?3 " +
    "WHERE user = ?4 AND plan = ?5",
  ).bind(target, packages, seconds, row.user, stored)];
  // The upgrade is paid by the invoice always_invoice just created (the subscription's latest
  // invoice). Its grant is recorded under that invoice in the same batch, before the account
  // changes, so a refund or dispute of the prorated charge takes back exactly this upgrade: the
  // extra allowance as far as unspent and, for a whole refund or a dispute, the plan itself for
  // the rest of the period (src/refunds.ts); a dispute that is won gives it back.
  const invoice = idOf(sub.latest_invoice);
  if (invoice) {
    stmts.unshift(db.prepare(
      `INSERT INTO paid_grants(payment_intent, user, kind, plan, from_plan, seconds, packages, days, period_end, chain, at)
       SELECT ?1, user, 'upgrade', ?2, ?3, ?4, ?5, 0, ?6, grant_epoch, ?7 FROM users WHERE user = ?8 AND plan = ?9
       ON CONFLICT(payment_intent) DO NOTHING`,
    ).bind(`invoice:${invoice}`, target, base, seconds, packages, subPeriodEnd(sub) || row.current_period_end,
           now, row.user, stored));
  } else {
    console.error(`subscription ${row.id}: the upgrade to ${target} named no invoice; a refund of it cannot be matched`);
  }
  const res = await db.batch(stmts);
  if ((res[res.length - 1]!.meta.changes ?? 0) === 0) {
    console.error(`subscription ${row.id}: the upgrade to ${target} found the account on another plan than ${stored}; not given`);
  }
}

/** After a reversal moved the account between an upgrade's two plans (`from` -> `to`: back down on a
 * whole refund or a dispute's hold, up again on a won dispute), move the running subscription's
 * Stripe price the same way, with nothing charged or credited now (proration "none"), so the next
 * renewal is charged and granted at `to`. Does nothing when the subscription is no longer on `from`
 * (the person switched since, or it ended), and is safe to repeat: a price already at `to` is only
 * mirrored. Throws on a Stripe failure; the caller logs it. */
export async function repriceAfterReversal(env: Env, b: Billing, user: string, from: string, to: string,
                                           now: number): Promise<void> {
  const row = await liveSub(env.DB, user);
  if (!row || row.plan !== from) return;
  const price = b.planPrices[to];
  if (!price) {
    console.error(`subscription ${row.id}: ${to} has no price; the Stripe price was left as is`);
    return;
  }
  const cur = await stripeCall(b, "GET", `/subscriptions/${encodeURIComponent(row.id)}`);
  const items = Array.isArray(obj(cur.items).data) ? obj(cur.items).data.map(obj) : [];
  const item = idOf(items[0]);
  if (!item) throw new Error(`subscription ${row.id} has no item`);
  const sub = priceOfItem(items[0]!) === price ? cur : await stripeCall(b, "POST", `/subscriptions/${encodeURIComponent(row.id)}`, {
    items: [{ id: item, price }],
    metadata: { plan: to },
    proration_behavior: "none",
  });
  await upsertFromSub(env.DB, sub, row.user, to, Math.max(now, row.event_at), now);
}

/** A Stripe billing portal session (update the card, see invoices) for this customer. */
export async function portalUrl(b: Billing, customer: string, returnUrl: string, configuration?: string): Promise<string> {
  // Our own portal settings (scripts/stripe_setup.py) when set; otherwise the dashboard's default.
  const out = await stripeCall(b, "POST", "/billing_portal/sessions",
                               { customer, return_url: returnUrl, configuration: configuration || undefined });
  if (!out.url) throw new Error("stripe returned no portal url");
  return String(out.url);
}
