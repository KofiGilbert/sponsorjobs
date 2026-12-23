// A refunded or disputed credit purchase takes its credit back (2026-12-09). Before this, credit
// bought and then refunded or charged back in Stripe stayed in the wallet. The take-back is from
// the one lot that purchase granted, never from other lots; credit already spent is recorded as a
// shortfall on the lot; replays and Stripe's cumulative refund totals never take back more than was
// refunded. Stripe is stubbed; webhooks are signed here with a test secret.
import { afterEach, describe, expect, it, vi } from "vitest";
import { reversalFor, signPayload, STRIPE_API } from "../src/billing";
import type { Env } from "../src/env";
import { addCreditLotOnce, spendCredit, walletOf } from "../src/store";
import { call, env, signedInAccount } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const WHSEC = "whsec_test_not_real";
const STRIPE: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_test_not_real",
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_STANDARD_MONTHLY: "price_standard_m",
  STRIPE_PRICE_CREDIT_15: "price_credit15",
  STRIPE_PRICE_CREDIT_30: "price_credit30",
  STRIPE_PRICE_CREDIT_60: "price_credit60",
};

const now = () => Math.floor(Date.now() / 1000);
let seq = 0;

async function deliver(event: unknown) {
  const raw = JSON.stringify(event);
  const r = await call("/billing/webhook", { method: "POST", rawBody: raw, env: STRIPE,
                                             headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
  expect(r.status).toBe(200);
  return r;
}

/** Stub Stripe's "which checkout session was this payment" lookup; records every call. */
function stubSessionLookup(sessionFor: Record<string, string>) {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    calls.push(`${req.method} ${req.url}`);
    const u = new URL(req.url);
    if (req.method === "GET" && `${u.origin}${u.pathname}` === `${STRIPE_API}/checkout/sessions`) {
      const sid = sessionFor[u.searchParams.get("payment_intent") ?? ""];
      return new Response(JSON.stringify({ object: "list", data: sid ? [{ id: sid, object: "checkout.session" }] : [] }));
    }
    if (req.method === "GET" && `${u.origin}${u.pathname}` === `${STRIPE_API}/invoice_payments`) {
      return new Response(JSON.stringify({ object: "list", data: [] }));      // no plan invoice either
    }
    throw new Error(`unexpected fetch ${req.url}`);
  });
  return calls;
}

/** Buy credit through the webhook, as Stripe sends a paid checkout; returns its payment intent. */
async function buy(user: string, credit: string, pi: string | null = `pi_${++seq}`, sid = `cs_credit_${++seq}`) {
  await deliver({ id: `evt_${++seq}`, type: "checkout.session.completed", created: now(),
                  data: { object: { id: sid, object: "checkout.session", mode: "payment", payment_status: "paid",
                                    client_reference_id: user, metadata: { kind: "credit", credit },
                                    ...(pi ? { payment_intent: pi } : {}) } } });
  return { pi: pi ?? "", sid };
}

/** charge.refunded: `refunded` is the charge's CUMULATIVE amount_refunded, as Stripe sends it. */
const refunded = (pi: string, amount: number, refundedCents: number, id = `evt_${++seq}`) => ({
  id, type: "charge.refunded", created: now(),
  data: { object: { id: `ch_${pi}`, object: "charge", payment_intent: pi, amount, amount_refunded: refundedCents,
                    refunded: refundedCents >= amount } } });

const dispute = (pi: string, type: "charge.dispute.created" | "charge.dispute.closed", status: string) => ({
  id: `evt_${++seq}`, type, created: now(),
  data: { object: { id: `dp_${pi}`, object: "dispute", charge: `ch_${pi}`, payment_intent: pi, amount: 1500, status } } });

interface Lot { cents_granted: number; cents_left: number; refunded_cents: number; shortfall_cents: number;
                disputed_cents: number; dispute_status: string | null; payment_intent: string | null }
const lotOf = (pi: string) => env.DB.prepare(
  "SELECT cents_granted, cents_left, refunded_cents, shortfall_cents, disputed_cents, dispute_status, payment_intent " +
  "FROM credit_lots WHERE payment_intent = ?").bind(pi).first<Lot>();
const balance = async (user: string) => (await walletOf(env.DB, user, now())).cents;

describe("a refunded credit purchase", () => {
  it("a full refund takes the whole purchase back, and only that purchase", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await buy(a.id, "credit_30");
    expect(await balance(a.id)).toBe(4500);
    await deliver(refunded(pi, 1500, 1500));
    expect(await lotOf(pi)).toMatchObject({ cents_granted: 1500, cents_left: 0, refunded_cents: 1500, shortfall_cents: 0 });
    expect(await balance(a.id)).toBe(3000);                          // the other purchase is untouched
  });

  it("two partial refunds: Stripe's cumulative total decides, so the second takes only the difference", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_30");
    await deliver(refunded(pi, 3000, 1000));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 2000, refunded_cents: 1000 });
    await deliver(refunded(pi, 3000, 2500));                         // a second refund of 15 dollars
    expect(await lotOf(pi)).toMatchObject({ cents_left: 500, refunded_cents: 2500, shortfall_cents: 0 });
    // The first event arriving late (a smaller cumulative total) takes nothing more.
    await deliver(refunded(pi, 3000, 1000));
    expect(await balance(a.id)).toBe(500);
  });

  it("a refund after part was spent takes what is left and records the spent part as the shortfall", async () => {
    const a = await signedInAccount();
    await addCreditLotOnce(env.DB, `test:${++seq}`, a.id, 6000, now() + 100);   // expires later: spent second
    const { pi } = await buy(a.id, "credit_15");
    expect(await spendCredit(env.DB, a.id, 1200, now(), { seconds: 1200 })).toBe(6300);   // from the $15 lot
    expect(await lotOf(pi)).toMatchObject({ cents_left: 300 });
    await deliver(refunded(pi, 1500, 1500));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, refunded_cents: 1500, shortfall_cents: 1200 });
    expect(await balance(a.id)).toBe(6000);                          // never taken from the other lot
    // cents_left never goes below zero, and a replay does not grow the shortfall.
    await deliver(refunded(pi, 1500, 1500));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, shortfall_cents: 1200 });
  });

  it("a replayed event, delivered again and twice at once, takes the refund back once", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_60");
    const ev = refunded(pi, 6000, 2000);
    await deliver(ev);
    await deliver(ev);
    await Promise.all([deliver(ev), deliver(ev), deliver(refunded(pi, 6000, 2000))]);
    expect(await lotOf(pi)).toMatchObject({ cents_left: 4000, refunded_cents: 2000, shortfall_cents: 0 });
  });

  it("takes back the refunded SHARE when the charge differs from the credit (e.g. tax on top)", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await deliver(refunded(pi, 1600, 800));                          // half of a $16 charge
    expect(await lotOf(pi)).toMatchObject({ cents_left: 750, refunded_cents: 750 });
    await deliver(refunded(pi, 1600, 1600));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, refunded_cents: 1500 });
  });

  it("racing spends and a full refund: never below zero, and every spent cent is in the shortfall", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => spendCredit(env.DB, a.id, 150, now(), { tokens: 1 }).catch(() => "lost")),
      deliver(refunded(pi, 1500, 1500)).then(() => "refund"),
    ]);
    const spent = results.filter((r) => typeof r === "number").length * 150;
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, refunded_cents: 1500, shortfall_cents: spent });
  });

  it("a refund of a payment that bought no credit leaves the credit alone", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    const calls = stubSessionLookup({ pi_plan_payment: "cs_some_pass" });
    await deliver(refunded("pi_plan_payment", 4900, 4900));
    await deliver(dispute("pi_plan_payment", "charge.dispute.created", "needs_response"));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 1500, refunded_cents: 0, disputed_cents: 0, dispute_status: null });
    expect(await balance(a.id)).toBe(1500);
    // Only an older lot that predates payment_intent could match, so Stripe is asked at most that.
    for (const c of calls) {
      expect(c).toMatch(/^GET .*\/(checkout\/sessions\?payment_intent=pi_plan_payment|invoice_payments\?.*pi_plan_payment)/);
    }
    // A charge event without a payment intent, or an unrelated charge event, is not a reversal.
    expect(reversalFor({ type: "charge.refunded", data: { object: { amount: 100, amount_refunded: 100 } } })).toBeNull();
    expect(reversalFor({ type: "charge.succeeded", data: { object: { payment_intent: "pi_x", amount: 100 } } })).toBeNull();
  });

  it("a lot granted before payment intents were recorded is found through its checkout session, once", async () => {
    const a = await signedInAccount();
    const { sid } = await buy(a.id, "credit_30", null);              // an older event: no payment_intent kept
    const calls = stubSessionLookup({ pi_older: sid });
    await deliver(refunded("pi_older", 3000, 1500));
    expect(await lotOf("pi_older")).toMatchObject({ cents_left: 1500, refunded_cents: 1500, payment_intent: "pi_older" });
    const asked = calls.length;
    expect(asked).toBeGreaterThan(0);
    await deliver(refunded("pi_older", 3000, 3000));                 // now found directly, no lookup
    expect(calls.length).toBe(asked);
    expect(await lotOf("pi_older")).toMatchObject({ cents_left: 0, refunded_cents: 3000 });
  });
});

describe("a disputed credit purchase", () => {
  it("holds what is left of that purchase; won gives it back, once", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await buy(a.id, "credit_30");
    expect(await spendCredit(env.DB, a.id, 150, now(), {})).toBe(4350);       // from the $15 lot (bought first)
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, disputed_cents: 1350, dispute_status: "open" });
    expect(await balance(a.id)).toBe(3000);
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));   // replayed
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, disputed_cents: 1350 });
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 1350, disputed_cents: 0, dispute_status: "won" });
    // Replays after the close change nothing: no second give-back, no second hold.
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 1350, disputed_cents: 0, dispute_status: "won" });
    expect(await balance(a.id)).toBe(4350);
  });

  it("lost: the held credit stays removed, and a late 'won' cannot bring it back", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    await deliver(dispute(pi, "charge.dispute.closed", "lost"));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, disputed_cents: 1500, dispute_status: "lost" });
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, disputed_cents: 1500, dispute_status: "lost" });
    expect(await balance(a.id)).toBe(0);
  });

  it("held credit cannot be spent; an inquiry closed without a chargeback gives it back", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await deliver(dispute(pi, "charge.dispute.created", "warning_needs_response"));
    expect(await spendCredit(env.DB, a.id, 150, now(), {})).toBeNull();
    await deliver(dispute(pi, "charge.dispute.closed", "warning_closed"));
    expect(await balance(a.id)).toBe(1500);
  });

  it("a refund while credit is held takes it from the hold, so a later win gives back only the rest", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await deliver(dispute(pi, "charge.dispute.created", "warning_needs_response"));
    await deliver(refunded(pi, 1500, 500));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, disputed_cents: 1000, refunded_cents: 500, shortfall_cents: 0 });
    await deliver(dispute(pi, "charge.dispute.closed", "warning_closed"));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 1000, disputed_cents: 0 });
  });
});

describe("what the purchase bought goes back with it (security batch 4, #14)", () => {
  const balances = (user: string) => env.DB.prepare("SELECT credit_tokens, credit_seconds FROM users WHERE user = ?")
    .bind(user).first<{ credit_tokens: number; credit_seconds: number }>();

  it("a full refund takes back the unused tokens and interview seconds its spends bought", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    expect(await spendCredit(env.DB, a.id, 150, now(), { tokens: 200_000 })).toBe(1350);
    expect(await spendCredit(env.DB, a.id, 1200, now(), { seconds: 1200 })).toBe(150);
    expect(await balances(a.id)).toEqual({ credit_tokens: 200_000, credit_seconds: 1200 });
    await env.DB.prepare("UPDATE users SET credit_tokens = 50000 WHERE user = ?").bind(a.id).run();   // most used
    await deliver(refunded(pi, 1500, 1500));
    expect(await lotOf(pi)).toMatchObject({ cents_left: 0, refunded_cents: 1500, shortfall_cents: 1350 });
    expect(await balances(a.id)).toEqual({ credit_tokens: 0, credit_seconds: 0 });
    await deliver(refunded(pi, 1500, 1500));                          // a replay takes nothing more
    expect(await balances(a.id)).toEqual({ credit_tokens: 0, credit_seconds: 0 });
  });

  it("takes only what that purchase bought, never what another purchase bought", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await spendCredit(env.DB, a.id, 150, now(), { tokens: 200_000 });           // from the $15 lot
    await addCreditLotOnce(env.DB, `test:${++seq}`, a.id, 6000, now());
    await env.DB.prepare("UPDATE credit_lots SET cents_left = 0 WHERE payment_intent = ?").bind(pi).run();
    await spendCredit(env.DB, a.id, 150, now(), { tokens: 200_000 });           // from the other lot
    await deliver(refunded(pi, 1500, 1500));
    expect((await balances(a.id))!.credit_tokens).toBe(200_000);
  });

  it("a dispute holds the unused tokens and seconds; won gives back exactly what it held, lost keeps them", async () => {
    const a = await signedInAccount();
    const { pi } = await buy(a.id, "credit_15");
    await spendCredit(env.DB, a.id, 150, now(), { tokens: 200_000 });
    await env.DB.prepare("UPDATE users SET credit_tokens = 10000 WHERE user = ?").bind(a.id).run();
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    expect((await balances(a.id))!.credit_tokens).toBe(0);
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    expect((await balances(a.id))!.credit_tokens).toBe(10000);                  // not 200,000
    expect(await balance(a.id)).toBe(1350);

    const b = await signedInAccount();
    const two = await buy(b.id, "credit_15");
    await spendCredit(env.DB, b.id, 1200, now(), { seconds: 1200 });
    await deliver(dispute(two.pi, "charge.dispute.created", "needs_response"));
    await deliver(dispute(two.pi, "charge.dispute.closed", "lost"));
    await deliver(dispute(two.pi, "charge.dispute.closed", "won"));
    expect(await balances(b.id)).toEqual({ credit_tokens: 0, credit_seconds: 0 });
  });
});
