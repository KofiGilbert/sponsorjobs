// Two billing gaps left after security batch 4 (PR #732):
//  1. an upgrade's prorated charge is recorded in the paid_grants ledger (kind 'upgrade'), so a
//     refund or a dispute of it takes back exactly what the upgrade gave, and a won dispute gives
//     it back;
//  2. an admin's gifted month on top of a running subscription no longer swallows the next real
//     renewal (its refill was skipped as "stale" whenever the month had 30 days or fewer), and the
//     gifted month is kept on top of the paid periods.
// Stripe is stubbed (no network); webhooks are signed here with a test secret.
import { afterEach, describe, expect, it, vi } from "vitest";
import { signPayload, STRIPE_API } from "../src/billing";
import type { Env } from "../src/env";
import { DAY_SECONDS, INTERVIEW_SECONDS, PLANS } from "../src/metering";
import { grantPassOnce } from "../src/store";
import { call, env, signedInAccount } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const WHSEC = "whsec_test_not_real";
const STRIPE: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_test_not_real",
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_STANDARD_MONTHLY: "price_standard_m",
  STRIPE_PRICE_PRO_MONTHLY: "price_pro_m",
};
const now = () => Math.floor(Date.now() / 1000);
let seq = 0;

async function deliver(event: unknown) {
  const raw = JSON.stringify(event);
  const r = await call("/billing/webhook", { method: "POST", rawBody: raw, env: STRIPE,
                                             headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
  expect(r.status).toBe(200);
}

const invoicePaid = (user: string, sub: string, start: number, end: number, pi: string, id = `in_g_${++seq}`) => ({
  id: `evt_${++seq}`, type: "invoice.paid", created: now(),
  data: { object: { id, object: "invoice", subscription: sub, customer: `cus_${user}`, status: "paid",
                    billing_reason: "subscription_cycle", payment_intent: pi,
                    subscription_details: { metadata: { user, plan: "standard_monthly" } },
                    lines: { data: [{ period: { start, end }, price: { id: "price_standard_m" } }] } } } });

const userRow = (id: string) => env.DB.prepare(
  "SELECT plan, pass_until, pass_seconds, pass_packages FROM users WHERE user = ?").bind(id)
  .first<{ plan: string; pass_until: number; pass_seconds: number; pass_packages: number }>();
const grantOf = (pi: string) => env.DB.prepare("SELECT kind, period_end FROM paid_grants WHERE payment_intent = ?")
  .bind(pi).first<{ kind: string; period_end: number }>();

const p = PLANS.standard_monthly!;

describe("a gifted month on a subscriber, then the real renewal", () => {
  for (const monthDays of [28, 30, 31]) {
    it(`a ${monthDays}-day renewal still refills, and the gifted 30 days stay on top`, async () => {
      const a = await signedInAccount();
      const sub = `sub_gift_${monthDays}_${++seq}`;
      const e1 = now() + 2 * DAY_SECONDS;
      await deliver(invoicePaid(a.id, sub, e1 - 30 * DAY_SECONDS, e1, `pi_g_${++seq}`));
      // The admin gives a free month (admin_actions give-plan: grantPassOnce with an admin key).
      expect(await grantPassOnce(env.DB, `admin:${crypto.randomUUID()}`, a.id, "standard_monthly", now())).toBe(true);
      expect((await userRow(a.id))!.pass_until).toBe(e1 + 30 * DAY_SECONDS);
      // Most of this month's allowance spent.
      await env.DB.prepare("UPDATE users SET pass_packages = 1, pass_seconds = 0 WHERE user = ?").bind(a.id).run();
      const e2 = e1 + monthDays * DAY_SECONDS;
      const pi2 = `pi_g_${++seq}`;
      const renewal = invoicePaid(a.id, sub, e1, e2, pi2);
      await deliver(renewal);
      const after = (await userRow(a.id))!;
      expect(after).toMatchObject({ plan: "standard_monthly", pass_packages: p.packages, pass_seconds: p.avatarSecondsIncluded });
      expect(after.pass_until).toBe(e2 + 30 * DAY_SECONDS);          // the paid month, then the gift
      expect(await grantOf(pi2)).toMatchObject({ kind: "period", period_end: e2 });
      // A replay of the same invoice (a new event id, or the same event again) changes nothing.
      await env.DB.prepare("UPDATE users SET pass_packages = 5 WHERE user = ?").bind(a.id).run();
      await deliver(renewal);
      await deliver({ ...renewal, id: `evt_${++seq}` });
      expect(await userRow(a.id)).toMatchObject({ pass_until: e2 + 30 * DAY_SECONDS, pass_packages: 5 });
      // A late older invoice is still stale.
      await deliver(invoicePaid(a.id, sub, e1 - 30 * DAY_SECONDS, e1, `pi_g_${++seq}`));
      expect(await userRow(a.id)).toMatchObject({ pass_until: e2 + 30 * DAY_SECONDS, pass_packages: 5 });
    });
  }
});

describe("the gifted month through refunds, disputes and the end of the plan", () => {
  const refunded = (pi: string, amount: number, refundedCents: number) => ({
    id: `evt_${++seq}`, type: "charge.refunded", created: now(),
    data: { object: { id: `ch_${pi}`, object: "charge", payment_intent: pi, amount, amount_refunded: refundedCents } } });

  async function giftedAndRenewed() {
    const a = await signedInAccount();
    const sub = `sub_gr_${++seq}`;
    const e1 = now() + 1 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, e1 - 30 * DAY_SECONDS, e1, `pi_g_${++seq}`));
    await grantPassOnce(env.DB, `admin:${crypto.randomUUID()}`, a.id, "standard_monthly", now());
    const e2 = e1 + 30 * DAY_SECONDS;
    const pi2 = `pi_g_${++seq}`;
    await deliver(invoicePaid(a.id, sub, e1, e2, pi2));
    return { a, sub, e2, pi2 };
  }

  it("a full refund of the renewal ends the paid month now and leaves the gifted month", async () => {
    const { a, pi2 } = await giftedAndRenewed();
    await deliver(refunded(pi2, 4900, 4900));
    const after = (await userRow(a.id))!;
    expect(Math.abs(after.pass_until - (now() + 30 * DAY_SECONDS))).toBeLessThanOrEqual(2);
    await deliver(refunded(pi2, 4900, 4900));                              // replayed: nothing more
    expect(await userRow(a.id)).toEqual(after);
  });

  it("a dispute of the renewal holds the paid month; won gives it back, lost keeps it taken", async () => {
    for (const close of ["won", "lost"] as const) {
      const { a, pi2, e2 } = await giftedAndRenewed();
      const before = (await userRow(a.id))!;
      expect(before.pass_until).toBe(e2 + 30 * DAY_SECONDS);
      const dispute = (type: string, status: string) => ({
        id: `evt_${++seq}`, type, created: now(),
        data: { object: { id: `dp_${pi2}`, object: "dispute", charge: `ch_${pi2}`, payment_intent: pi2, amount: 4900, status } } });
      await deliver(dispute("charge.dispute.created", "needs_response"));
      await deliver(dispute("charge.dispute.created", "needs_response"));   // replayed
      const held = (await userRow(a.id))!;
      expect(Math.abs(held.pass_until - (now() + 30 * DAY_SECONDS))).toBeLessThanOrEqual(2);
      expect(held).toMatchObject({ pass_packages: 0, pass_seconds: 0 });
      await deliver(dispute("charge.dispute.closed", close));
      await deliver(dispute("charge.dispute.closed", close));               // replayed
      expect(await userRow(a.id)).toEqual(close === "won" ? before : held);
    }
  });

  it("a plan that ends (cancelled, or ended unpaid) still leaves the gifted month", async () => {
    const { a, sub } = await giftedAndRenewed();
    await deliver({ id: `evt_${++seq}`, type: "customer.subscription.deleted", created: now(),
                    data: { object: { id: sub, object: "subscription", customer: `cus_${a.id}`, status: "canceled",
                                      cancel_at_period_end: false, metadata: { user: a.id, plan: "standard_monthly" } } } });
    const after = (await userRow(a.id))!;
    expect(Math.abs(after.pass_until - (now() + 30 * DAY_SECONDS))).toBeLessThanOrEqual(2);

    // Without a gift, the end of the plan still ends access at once.
    const b = await signedInAccount();
    const sub2 = `sub_gr_${++seq}`;
    await deliver(invoicePaid(b.id, sub2, now() - 10 * DAY_SECONDS, now() + 20 * DAY_SECONDS, `pi_g_${++seq}`));
    await deliver({ id: `evt_${++seq}`, type: "customer.subscription.deleted", created: now(),
                    data: { object: { id: sub2, object: "subscription", customer: `cus_${b.id}`, status: "canceled",
                                      cancel_at_period_end: false, metadata: { user: b.id, plan: "standard_monthly" } } } });
    expect((await userRow(b.id))!.pass_until).toBeLessThanOrEqual(now());
  });

  it("a plan cancelled early does not make a new plan's first period look stale", async () => {
    const a = await signedInAccount();
    const sub = `sub_gr_${++seq}`;
    await deliver(invoicePaid(a.id, sub, now(), now() + 30 * DAY_SECONDS, `pi_g_${++seq}`));
    await deliver({ id: `evt_${++seq}`, type: "customer.subscription.deleted", created: now(),
                    data: { object: { id: sub, object: "subscription", customer: `cus_${a.id}`, status: "canceled",
                                      cancel_at_period_end: false, metadata: { user: a.id, plan: "standard_monthly" } } } });
    await env.DB.prepare("UPDATE users SET pass_packages = 0 WHERE user = ?").bind(a.id).run();
    const end = now() + 20 * DAY_SECONDS;                                   // ends before the cancelled one would have
    await deliver(invoicePaid(a.id, `sub_gr_${++seq}`, now(), end, `pi_g_${++seq}`));
    expect(await userRow(a.id)).toMatchObject({ pass_until: end, pass_packages: p.packages });
  });
});

// ---- gap 1: an upgrade's prorated charge ----------------------------------------------------- //

describe("a refunded or disputed upgrade", () => {
  /** A Standard plan with 20 of 30 days left, and a Stripe stub for the switch and the lookups a
   * refund or dispute makes. */
  async function upgraded(o: { spend?: boolean; failReprice?: boolean } = {}) {
    const a = await signedInAccount();
    const sub = `sub_up_${++seq}`;
    const end = now() + 20 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, end - 30 * DAY_SECONDS, end, `pi_p_${++seq}`));
    if (o.spend) await env.DB.prepare("UPDATE users SET pass_packages = 0, pass_seconds = 0 WHERE user = ?").bind(a.id).run();
    const before = (await userRow(a.id))!;
    const invoice = `in_up_${++seq}`;
    const pi = `pi_up_${++seq}`;
    // Stripe's side of the subscription: its price, and every price change asked for.
    const stripe = { price: "price_standard_m", plan: "standard_monthly", posts: [] as Record<string, string>[] };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      const u = new URL(req.url);
      const path = `${u.origin}${u.pathname}`;
      if (path === `${STRIPE_API}/subscriptions/${sub}`) {
        if (req.method === "POST") {
          const form = Object.fromEntries([...(await req.formData()).entries()].map(([k, v]) => [k, String(v)]));
          // The reversal's move (proration "none"); the switch itself is always_invoice.
          if (o.failReprice && form.proration_behavior === "none") {
            return Response.json({ error: { message: "stripe is down" } }, { status: 500 });
          }
          stripe.posts.push(form);
          stripe.price = form["items[0][price]"] || stripe.price;
          stripe.plan = form["metadata[plan]"] || stripe.plan;
        }
        return Response.json({ id: sub, object: "subscription", customer: `cus_${a.id}`, status: "active",
                               cancel_at_period_end: false, latest_invoice: invoice,
                               metadata: { user: a.id, plan: stripe.plan },
                               items: { data: [{ id: `si_${a.id}`, current_period_start: end - 30 * DAY_SECONDS,
                                                 current_period_end: end, price: { id: stripe.price } }] } });
      }
      if (path === `${STRIPE_API}/checkout/sessions`) return Response.json({ object: "list", data: [] });
      if (path === `${STRIPE_API}/invoice_payments`) {
        const found = u.searchParams.get("payment[payment_intent]") === pi;
        return Response.json({ object: "list", data: found ? [{ invoice }] : [] });
      }
      throw new Error(`unexpected fetch ${req.url}`);
    });
    const r = await call("/billing/subscription/switch", { token: a.token, method: "POST", body: { tier: "pro" }, env: STRIPE });
    expect(r.status).toBe(200);
    const after = (await userRow(a.id))!;
    // Two thirds of the period left: two thirds of the extra 40 resumes and 2 interviews.
    const extra = { packages: Math.round(40 * 2 / 3), seconds: Math.round(2 * INTERVIEW_SECONDS * 2 / 3) };
    expect(after).toMatchObject({ plan: "pro_monthly", pass_until: before.pass_until,
                                  pass_packages: before.pass_packages + extra.packages,
                                  pass_seconds: before.pass_seconds + extra.seconds });
    // Stripe's invoice.paid for the prorated charge (2025 shape: the flag under invoice_item_details)
    // grants no fresh period.
    await deliver({ id: `evt_${++seq}`, type: "invoice.paid", created: now(),
                    data: { object: { id: invoice, object: "invoice", status: "paid", billing_reason: "subscription_update",
                                      customer: `cus_${a.id}`,
                                      parent: { type: "subscription_details", subscription_details: { subscription: sub, metadata: {} } },
                                      lines: { data: [{ amount: 3333, period: { start: now(), end },
                                                        parent: { type: "invoice_item_details", invoice_item_details: { proration: true } },
                                                        pricing: { price_details: { price: "price_pro_m" } } }] } } } });
    expect(await userRow(a.id)).toEqual(after);
    expect(await env.DB.prepare("SELECT kind, plan, from_plan, packages, seconds FROM paid_grants WHERE payment_intent = ?")
      .bind(`invoice:${invoice}`).first()).toEqual({ kind: "upgrade", plan: "pro_monthly", from_plan: "standard_monthly",
                                                     packages: extra.packages, seconds: extra.seconds });
    expect(stripe).toMatchObject({ price: "price_pro_m", plan: "pro_monthly" });
    return { a, sub, end, invoice, pi, before, after, extra, stripe };
  }
  const refunded = (pi: string, amount: number, refundedCents: number) => ({
    id: `evt_${++seq}`, type: "charge.refunded", created: now(),
    data: { object: { id: `ch_${pi}`, object: "charge", payment_intent: pi, amount, amount_refunded: refundedCents } } });
  const dispute = (pi: string, type: string, status: string) => ({
    id: `evt_${++seq}`, type, created: now(),
    data: { object: { id: `dp_${pi}`, object: "dispute", charge: `ch_${pi}`, payment_intent: pi, amount: 3333, status } } });

  const subRow = (id: string) => env.DB.prepare("SELECT plan FROM subscriptions WHERE id = ?").bind(id).first<{ plan: string }>();

  it("a full refund moves the account back to the old plan and takes the extra allowance; a replay takes nothing more", async () => {
    const { a, sub, pi, before, stripe } = await upgraded();
    await deliver(refunded(pi, 3333, 3333));
    const after = (await userRow(a.id))!;
    expect(after).toEqual(before);                                           // Standard, Standard's allowance, same end
    // Stripe goes back to the Standard price from the next renewal, with nothing charged now.
    expect(stripe.posts.at(-1)).toMatchObject({ "items[0][id]": `si_${a.id}`, "items[0][price]": "price_standard_m",
                                                "metadata[plan]": "standard_monthly", proration_behavior: "none" });
    expect(stripe.price).toBe("price_standard_m");
    expect((await subRow(sub))!.plan).toBe("standard_monthly");
    const posts = stripe.posts.length;
    await deliver(refunded(pi, 3333, 3333));
    await deliver({ ...refunded(pi, 3333, 3333), id: `evt_${++seq}` });
    expect(await userRow(a.id)).toEqual(before);
    expect(stripe.posts).toHaveLength(posts);                                // a replay moves no price
  });

  it("a Stripe failure while moving the price is logged; the account's reversal still applies", async () => {
    const { a, sub, pi, before, stripe } = await upgraded({ failReprice: true });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await deliver(refunded(pi, 3333, 3333));                                 // still answered 200
    expect(await userRow(a.id)).toEqual(before);
    expect(stripe.price).toBe("price_pro_m");
    expect((await subRow(sub))!.plan).toBe("pro_monthly");
    expect(errors.mock.calls.some((c) => String(c[0]).includes("the Stripe price was not moved"))).toBe(true);
  });

  it("the charge naming its invoice (older API versions) finds the upgrade without asking Stripe", async () => {
    const { a, pi, invoice, before } = await upgraded();
    const ev = refunded(pi, 3333, 3333);
    (ev.data.object as Record<string, unknown>).invoice = invoice;
    await deliver(ev);
    expect(await userRow(a.id)).toEqual(before);
  });

  it("a partial refund takes the same share of the extra allowance and keeps the plan, on Stripe too", async () => {
    const { a, pi, after, extra, stripe } = await upgraded();
    const posts = stripe.posts.length;
    await deliver(refunded(pi, 3332, 1666));
    expect(await userRow(a.id)).toEqual({ ...after, pass_packages: after.pass_packages - Math.round(extra.packages / 2),
                                          pass_seconds: after.pass_seconds - Math.round(extra.seconds / 2) });
    expect(stripe.posts).toHaveLength(posts);
    expect(stripe.price).toBe("price_pro_m");
  });

  it("a won dispute moves Stripe back up only if the hold moved it down", async () => {
    const { a, sub, pi, stripe } = await upgraded();
    // The person moved down to Standard themselves before the dispute: the hold finds the account
    // no longer on Pro, so it moves neither the plan nor Stripe, and the win moves nothing up.
    await env.DB.prepare("UPDATE users SET plan = 'standard_monthly' WHERE user = ?").bind(a.id).run();
    await env.DB.prepare("UPDATE subscriptions SET plan = 'standard_monthly' WHERE id = ?").bind(sub).run();
    stripe.price = "price_standard_m";
    const posts = stripe.posts.length;
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    expect(stripe.posts).toHaveLength(posts);
    expect(stripe.price).toBe("price_standard_m");
    expect((await userRow(a.id))!.plan).toBe("standard_monthly");
  });

  it("only what is unspent is taken back, and a won dispute gives back exactly what the hold took", async () => {
    const { a, pi, after } = await upgraded({ spend: true });
    await env.DB.prepare("UPDATE users SET pass_packages = 5 WHERE user = ?").bind(a.id).run();   // most of the extra used
    const spent = { ...after, pass_packages: 5 };
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    expect(await userRow(a.id)).toEqual({ ...spent, plan: "standard_monthly", pass_packages: 0, pass_seconds: 0 });
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    await deliver(dispute(pi, "charge.dispute.closed", "won"));               // replayed
    expect(await userRow(a.id)).toEqual(spent);
  });

  it("a dispute holds the upgrade while open; won gives it back, lost keeps it taken; replays change nothing", async () => {
    const one = await upgraded();
    await deliver(dispute(one.pi, "charge.dispute.created", "needs_response"));
    expect(one.stripe).toMatchObject({ price: "price_standard_m" });         // the hold moves Stripe down
    const posts = one.stripe.posts.length;
    await deliver(dispute(one.pi, "charge.dispute.created", "needs_response"));
    expect(one.stripe.posts).toHaveLength(posts);
    expect(await userRow(one.a.id)).toEqual(one.before);
    await deliver(dispute(one.pi, "charge.dispute.closed", "won"));
    expect(await userRow(one.a.id)).toEqual(one.after);
    // Won: back up to the upgraded price, again with nothing charged now.
    expect(one.stripe.posts.at(-1)).toMatchObject({ "items[0][price]": "price_pro_m", "metadata[plan]": "pro_monthly",
                                                    proration_behavior: "none" });
    expect((await subRow(one.sub))!.plan).toBe("pro_monthly");
    const afterWon = one.stripe.posts.length;
    await deliver(dispute(one.pi, "charge.dispute.closed", "won"));           // replayed
    await deliver(dispute(one.pi, "charge.dispute.closed", "lost"));          // a later close: nothing
    expect(await userRow(one.a.id)).toEqual(one.after);
    expect(one.stripe.posts).toHaveLength(afterWon);
    vi.restoreAllMocks();

    const two = await upgraded();
    await deliver(dispute(two.pi, "charge.dispute.created", "needs_response"));
    await deliver(dispute(two.pi, "charge.dispute.closed", "lost"));
    await deliver(dispute(two.pi, "charge.dispute.closed", "won"));
    expect(await userRow(two.a.id)).toEqual(two.before);
    expect(two.stripe.price).toBe("price_standard_m");                        // lost: stays down
    vi.restoreAllMocks();

    // A close that arrives before its open takes it all at once.
    const three = await upgraded();
    await deliver(dispute(three.pi, "charge.dispute.closed", "lost"));
    await deliver(dispute(three.pi, "charge.dispute.created", "needs_response"));
    expect(await userRow(three.a.id)).toEqual(three.before);
  });

  it("a refund after the next renewal leaves the new period (paid on its own) alone", async () => {
    const { a, sub, end, pi, stripe } = await upgraded();
    const next = end + 30 * DAY_SECONDS;
    await deliver({ id: `evt_${++seq}`, type: "invoice.paid", created: now(),
                    data: { object: { id: `in_ren_${++seq}`, object: "invoice", subscription: sub, customer: `cus_${a.id}`,
                                      status: "paid", payment_intent: `pi_ren_${++seq}`,
                                      subscription_details: { metadata: { user: a.id, plan: "pro_monthly" } },
                                      lines: { data: [{ period: { start: end, end: next }, price: { id: "price_pro_m" } }] } } } });
    const renewed = (await userRow(a.id))!;
    expect(renewed).toMatchObject({ plan: "pro_monthly", pass_until: next, pass_packages: PLANS.pro_monthly!.packages });
    const posts = stripe.posts.length;
    await deliver(refunded(pi, 3333, 3333));
    expect(await userRow(a.id)).toEqual(renewed);
    expect(stripe.posts).toHaveLength(posts);
  });
});
