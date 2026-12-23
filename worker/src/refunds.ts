// What a refund or a dispute takes back when the payment bought a plan period, a pass or a pack of
// live interviews (credit lots have their own rules in store.ts). Stripe's charge.refunded and
// charge.dispute.* events name the payment (its PaymentIntent); the grant it paid for is the
// `paid_grants` row written in the same batch as the grant itself (store.grantPassOnce,
// addCreditOnce, grantSubscriptionPeriodOnce), under the payment, or, when the grant's event did not
// name it, under "checkout:<session>" or "invoice:<invoice>", which Stripe is asked for.
//
// How much: the share of the payment that came back. A refund of the whole amount takes the whole
// grant back; a partial refund takes the same share. A dispute holds the whole of what is left
// while it is open; a dispute the business wins gives back exactly what the hold removed, one it
// loses keeps it taken. Only what is unspent can be taken: interviews and packages already used are
// not owed back, and nothing goes below zero, except interview seconds a room holds when the step
// lands: those count as unspent, so the purchased balance may go below zero and the room's unused
// seconds pay it off when it ends (store.settleAvatar).
//
// An upgrade (kind 'upgrade', subscriptions.switchPlan) is the prorated charge for moving to a dearer
// plan mid-period. Taking it back takes the extra allowance it added (as far as unspent) and, for a
// whole refund or a dispute's hold, moves the account back to the plan it came from for the rest of
// that period, while the account is still on the plan the upgrade bought; a won dispute moves it up
// again only if the hold moved it down. The next renewal is paid for on its own and is not touched.
//
// Which grant: by the payment, never by the plan's name. A pass or a period is taken back while its
// run of access (users.grant_epoch) is still the account's: a plan switch, a pass carried into the
// first period or an admin's month on top keep that run; a new period or a fresh pass start another,
// which is paid for on its own. Plan time is taken as seconds off pass_until, so time another grant
// added on top (an admin's month) stays.
//
// Each step is planned from one read of the grant and the account, then applied in ONE batch whose
// first statement changes the grant only if neither has moved since (the grant's `step`, the
// account's balances), and whose second changes the account only if the first did. A refund and a
// dispute of the same payment landing at once therefore cannot both proceed: the loser reads again.
// So one take-back per payment, however many events arrive, in any order.

import type { Billing } from "./billing";
import { stripeCall } from "./billing";
import type { Reversal } from "./billing";
import { DAY_SECONDS } from "./metering";
import { roomCredit, roomCreditSql } from "./store";

export type GrantKind = "pass" | "pack" | "period" | "upgrade";

export interface PaidGrant {
  payment_intent: string; user: string; kind: GrantKind; plan: string; seconds: number; packages: number;
  days: number; period_end: number; taken_ppm: number; dispute_ppm: number; chain: number;
  dispute_status: string | null; held_seconds: number; held_packages: number; held_time: number; step: string;
  from_plan: string; held_plan: number;
}

interface Account {
  plan: string; pass_until: number; pass_seconds: number; pass_packages: number; credit_seconds: number; grant_epoch: number;
}

/** Seconds, tailored resumes, plan time (seconds off pass_until) and, for an upgrade, whether the
 * plan itself moves (1: back to the plan it came from on a take, up again on a give-back). */
interface Amounts { seconds: number; packages: number; time: number; plan: number }
const NONE: Amounts = { seconds: 0, packages: 0, time: 0, plan: 0 };

const PPM = 1_000_000;
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" ? v as Record<string, any> : {});
const idOf = (v: unknown): string => typeof v === "string" ? v : typeof obj(v).id === "string" ? obj(v).id : "";

const GRANT_COLS = "payment_intent, user, kind, plan, seconds, packages, days, period_end, taken_ppm, dispute_ppm, " +
  "chain, dispute_status, held_seconds, held_packages, held_time, step, from_plan, held_plan";

async function grantById(db: D1Database, id: string): Promise<PaidGrant | null> {
  return id ? db.prepare(`SELECT ${GRANT_COLS} FROM paid_grants WHERE payment_intent = ?`).bind(id).first<PaidGrant>() : null;
}

/** The grant a payment bought: recorded under the payment, else under the checkout session or the
 * invoice that Stripe says the payment paid. null when we granted nothing for it. */
async function findGrant(db: D1Database, b: Billing, pi: string, event: unknown): Promise<PaidGrant | null> {
  const direct = await grantById(db, pi);
  if (direct) return direct;
  // A renewing plan's invoice: named on the charge (older API versions) or found by its payment.
  let invId = idOf(obj(obj(obj(event).data).object).invoice);
  if (!invId) {
    // A one-time checkout (a pass or a pack) whose completed event did not name its payment.
    const found = await stripeCall(b, "GET", `/checkout/sessions?payment_intent=${encodeURIComponent(pi)}&limit=1`);
    const s = Array.isArray(found.data) ? obj(found.data[0]) : {};
    if (s.mode === "payment" && typeof s.id === "string") return grantById(db, `checkout:${s.id}`);
    const pays = await stripeCall(b, "GET",
      `/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=${encodeURIComponent(pi)}&limit=1`);
    invId = Array.isArray(pays.data) ? idOf(obj(pays.data[0]).invoice) : "";
  }
  return invId ? grantById(db, `invoice:${invId}`) : null;
}

/** What `ppm` millionths of the grant are, before what is unspent caps them. `endPeriod`: the rest
 * of a renewing plan's period goes too (a whole refund, or a dispute's hold). */
function nominal(g: PaidGrant, ppm: number, endPeriod: boolean, u: Account, now: number): Amounts {
  const share = (n: number) => Math.round((n * ppm) / PPM);
  if (g.kind === "pack") return { seconds: share(g.seconds), packages: 0, time: 0, plan: 0 };
  if (g.kind === "pass") {
    return { seconds: share(g.seconds), packages: share(g.packages), time: share(g.days * DAY_SECONDS), plan: 0 };
  }
  if (g.kind === "upgrade") return { seconds: share(g.seconds), packages: share(g.packages), time: 0, plan: endPeriod ? 1 : 0 };
  return { seconds: share(g.seconds), packages: share(g.packages),
           time: endPeriod ? Math.max(0, Math.min(u.pass_until, g.period_end) - now) : 0, plan: 0 };
}

/** Whether the grant still makes up the account's access: a pack always (it never expires); a pass,
 * a period or an upgrade while its run of access is the account's. */
const live = (g: PaidGrant, u: Account | null): boolean => Boolean(u) && (g.kind === "pack" || g.chain === u!.grant_epoch);

/** What can really be taken now: the nominal amounts, capped by what the account has unspent. */
function takeable(g: PaidGrant, want: Amounts, u: Account | null, room: number, now: number): Amounts {
  if (!u || !live(g, u)) return NONE;
  if (g.kind === "pack") {
    return { seconds: Math.min(want.seconds, Math.max(0, u.credit_seconds + room)), packages: 0, time: 0, plan: 0 };
  }
  return { seconds: Math.min(want.seconds, Math.max(0, u.pass_seconds)),
           packages: Math.min(want.packages, Math.max(0, u.pass_packages)),
           time: Math.min(want.time, Math.max(0, u.pass_until - now)),
           // An upgrade moves the plan back only while the account is still on the plan it bought.
           plan: want.plan && g.kind === "upgrade" && g.from_plan && u.plan === g.plan ? 1 : 0 };
}

interface Plan {
  taken: number; dispute: number; status: string | null; held: Amounts;
  delta: Amounts;            // added to the account (negative takes; `plan` 1: the plan moves)
  setPlan: string | null;    // the plan the account moves to (an upgrade taken back or given back)
  ppm: number;               // the share taken now (negative: given back), for the log
}

/** A take: the amounts negated; an upgrade's plan moves back to the plan it came from. */
const takeOf = (g: PaidGrant, a: Amounts) => ({
  delta: { seconds: -a.seconds, packages: -a.packages, time: -a.time, plan: a.plan },
  setPlan: a.plan ? g.from_plan : null,
});

/** One step's new grant columns and the change to the account, from one snapshot; null when the
 * step changes nothing (a replay, a late event, a dispute already closed). */
function planStep(g: PaidGrant, r: Reversal, u: Account | null, room: number, now: number): Plan | null {
  const held: Amounts = { seconds: g.held_seconds, packages: g.held_packages, time: g.held_time, plan: g.held_plan };
  if (r.kind === "refund") {
    const target = Math.min(PPM, Math.round((r.refunded * PPM) / r.amount));
    if (target <= g.taken_ppm) return null;
    // A dispute already holding part of the grant covers that much of the part refunded now; the
    // hold keeps the rest, in the same share.
    const delta = target - g.taken_ppm;
    const covered = Math.min(delta, g.dispute_ppm);
    const extra = delta - covered;
    const dispute = g.dispute_ppm - covered;
    const keep = g.dispute_ppm > 0 ? dispute / g.dispute_ppm : 0;
    // A plan the hold moved back stays held while any of the dispute is left (a partial refund
    // keeps the plan); a whole refund keeps it moved back for good.
    const scaled = { seconds: Math.round(held.seconds * keep), packages: Math.round(held.packages * keep),
                     time: Math.round(held.time * keep), plan: dispute > 0 ? g.held_plan : 0 };
    const take = extra > 0 && u ? takeable(g, nominal(g, extra, target >= PPM, u, now), u, room, now) : NONE;
    return { taken: target, dispute, status: g.dispute_status, held: scaled, ...takeOf(g, take), ppm: extra };
  }
  if (r.step === "created") {
    if (g.dispute_status !== null) return null;                // one hold per payment
    const hold = Math.max(0, PPM - g.taken_ppm - g.dispute_ppm);
    const take = hold > 0 && u ? takeable(g, nominal(g, hold, true, u, now), u, room, now) : NONE;
    return { taken: g.taken_ppm, dispute: g.dispute_ppm + hold, status: "open", held: take, ...takeOf(g, take), ppm: hold };
  }
  if (g.dispute_status !== null && g.dispute_status !== "open") return null;   // already closed
  if (r.step === "won") {
    // The business kept the money: give back exactly what the hold removed, while the grant is
    // still the account's (a pack always). An upgrade's plan goes up again only if the hold moved
    // it down and the account is still on the plan it came from.
    const back = live(g, u) ? { ...held, plan: held.plan && u!.plan === g.from_plan ? 1 : 0 } : NONE;
    return { taken: g.taken_ppm, dispute: 0, status: "won", held: NONE, delta: back,
             setPlan: back.plan ? g.plan : null, ppm: -g.dispute_ppm };
  }
  // Lost: the hold stays taken. A close that arrives before its open takes it all now.
  const rest = g.dispute_status === "open" ? 0 : Math.max(0, PPM - g.taken_ppm - g.dispute_ppm);
  const take = rest > 0 && u ? takeable(g, nominal(g, rest, true, u, now), u, room, now) : NONE;
  return { taken: Math.min(PPM, g.taken_ppm + g.dispute_ppm + rest), dispute: 0, status: "lost", held: NONE,
           ...takeOf(g, take), ppm: rest };
}

/** Apply one refund or dispute step to the grant its payment bought. Returns what happened, or
 * null when the payment bought none of these (or the step was already applied). `setPlan`: the plan
 * this step moved the account to (an upgrade taken back, or given back by a won dispute), else null;
 * the caller moves the Stripe price to match (subscriptions.repriceAfterReversal). */
export async function reverseGrant(db: D1Database, b: Billing, r: Reversal, event: unknown, now: number,
                                   attempts = 8): Promise<{ grant: PaidGrant; ppm: number; setPlan: string | null } | null> {
  const found = await findGrant(db, b, r.paymentIntent, event);
  if (!found) return null;
  for (let i = 0; i < attempts; i++) {
    const g = await grantById(db, found.payment_intent);
    if (!g) return null;
    const u = await db.prepare("SELECT plan, pass_until, pass_seconds, pass_packages, credit_seconds, grant_epoch FROM users WHERE user = ?")
      .bind(g.user).first<Account>();
    const room = g.kind === "pack" ? await roomCredit(db, g.user) : 0;
    const plan = planStep(g, r, u, room, now);
    if (!plan) return null;
    const step = crypto.randomUUID();
    const moves = plan.delta.seconds !== 0 || plan.delta.packages !== 0 || plan.delta.time !== 0 || plan.setPlan !== null;
    // The account guard: the balances, the plan (and the run of access) this plan was made from,
    // and for a pack the seconds open rooms hold.
    const binds: unknown[] = [plan.taken, plan.dispute, plan.status, plan.held.seconds, plan.held.packages, plan.held.time,
                              step, g.payment_intent, g.step, plan.held.plan];
    let guard = "";
    if (u) {
      guard = " AND EXISTS (SELECT 1 FROM users WHERE user = ?11 AND pass_until = ?12 AND pass_seconds = ?13 " +
              "AND pass_packages = ?14 AND credit_seconds = ?15 AND grant_epoch = ?16 AND plan IS ?17)" +
              (g.kind === "pack" ? ` AND ${roomCreditSql(11)} = ?18` : "");
      binds.push(g.user, u.pass_until, u.pass_seconds, u.pass_packages, u.credit_seconds, u.grant_epoch, u.plan);
      if (g.kind === "pack") binds.push(room);
    }
    const stmts = [db.prepare(
      "UPDATE paid_grants SET taken_ppm = ?1, dispute_ppm = ?2, dispute_status = ?3, held_seconds = ?4, " +
      `held_packages = ?5, held_time = ?6, step = ?7, held_plan = ?10 WHERE payment_intent = ?8 AND step = ?9${guard} ` +
      "RETURNING 1 AS ok",
    ).bind(...binds)];
    if (moves && u) {
      stmts.push(g.kind === "pack"
        ? db.prepare("UPDATE users SET credit_seconds = credit_seconds + ?1 " +
                     "WHERE user = ?2 AND EXISTS (SELECT 1 FROM paid_grants WHERE payment_intent = ?3 AND step = ?4)")
            .bind(plan.delta.seconds, g.user, g.payment_intent, step)
        : db.prepare("UPDATE users SET pass_seconds = pass_seconds + ?1, pass_packages = pass_packages + ?2, " +
                     "pass_until = pass_until + ?3, plan = COALESCE(?7, plan) " +
                     "WHERE user = ?4 AND EXISTS (SELECT 1 FROM paid_grants WHERE payment_intent = ?5 AND step = ?6)")
            .bind(plan.delta.seconds, plan.delta.packages, plan.delta.time, g.user, g.payment_intent, step, plan.setPlan));
    }
    const [res] = await db.batch(stmts);
    if (res!.results.length) return { grant: g, ppm: plan.ppm, setPlan: u ? plan.setPlan : null };
  }
  throw new Error(`paid grant ${found.payment_intent}: the reversal lost ${attempts} races`);
}
