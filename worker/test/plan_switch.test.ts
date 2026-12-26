// Switching plans while another change waits for the renewal: whatever the order of changes, an
// upgrade charges the difference from the plan the account has paid for this period, and gives
// exactly the plan it charged for, once. Stripe is a small stand-in that keeps the subscription's
// price and adds up what it charges, as Stripe's prorations do. No network.
import { afterEach, describe, expect, it, vi } from "vitest";
import { signPayload, STRIPE_API } from "../src/billing";
import type { Env } from "../src/env";
import { DAY_SECONDS, INTERVIEW_SECONDS, PLANS, priceCents } from "../src/metering";
import { call, env, signedInAccount } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const WHSEC = "whsec_test_not_real";
const STRIPE: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_live_not_real", STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_PRICE_STUDENT_MONTHLY: "price_student_m",
  STRIPE_PRICE_STANDARD_MONTHLY: "price_standard_m", STRIPE_PRICE_PRO_MONTHLY: "price_pro_m",
};
const PRICE: Record<string, string> = { student: "price_student_m", standard: "price_standard_m", pro: "price_pro_m" };
const CENTS = (price: string) => priceCents(PLANS[`${Object.keys(PRICE).find((t) => PRICE[t] === price)}_monthly`]!);
type Tier = "student" | "standard" | "pro";
const TIERS: Tier[] = ["student", "standard", "pro"];
const planOf = (t: Tier) => PLANS[`${t}_monthly`]!;
const now = () => Math.floor(Date.now() / 1000);
let seq = 0;

async function deliver(event: unknown) {
  const raw = JSON.stringify(event);
  const r = await call("/billing/webhook", { method: "POST", rawBody: raw, env: STRIPE,
                                             headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
  expect(r.status).toBe(200);
}
const invoicePaid = (user: string, sub: string, tier: Tier, start: number, end: number) => ({
  id: `evt_sw_${++seq}`, type: "invoice.paid", created: now(),
  data: { object: { id: `in_sw_${++seq}`, object: "invoice", subscription: sub, customer: `cus_${user}`, status: "paid",
                    payment_intent: `pi_sw_${++seq}`, subscription_details: { metadata: { user, plan: `${tier}_monthly` } },
                    lines: { data: [{ period: { start, end }, price: { id: PRICE[tier] } }] } } } });

/** An account on `tier`, 15 of its 30 days left, and Stripe's side of its subscription. */
async function onPlan(tier: Tier, o: { decline?: boolean } = {}) {
  const a = await signedInAccount();
  const sub = `sub_ps_${++seq}`;
  const end = now() + 15 * DAY_SECONDS, start = end - 30 * DAY_SECONDS;
  await env.DB.prepare("INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) " +
                       "VALUES(?, 'example.edu', ?, '', ?)").bind(a.id, `h_${a.id}`, now() - 86_400).run();
  await deliver(invoicePaid(a.id, sub, tier, start, end));
  const s = { price: PRICE[tier]!, plan: `${tier}_monthly`, charged: 0, invoices: 0, posts: [] as Record<string, string>[],
              status: "active", decline: Boolean(o.decline) };
  const half = (price: string) => Math.round(CENTS(price) / 2);
  const view = () => ({ id: sub, object: "subscription", customer: `cus_${a.id}`, status: s.status, cancel_at_period_end: false,
                        latest_invoice: `in_${sub}_${s.invoices}`, metadata: { user: a.id, plan: s.plan },
                        items: { data: [{ id: `si_${a.id}`, current_period_start: start, current_period_end: end, price: { id: s.price } }] } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    const u = new URL(req.url), path = `${u.origin}${u.pathname}`;
    const form = req.method === "POST" ? Object.fromEntries(new URLSearchParams(await req.text())) : {};
    if (path === `${STRIPE_API}/invoices/create_preview`) {
      const to = form["subscription_details[items][0][price]"]!;
      const line = (amount: number) => ({ amount, period: { start: now(), end }, parent: { subscription_item_details: { proration: true } } });
      return Response.json({ currency: "usd", amount_due: half(to) - half(s.price), lines: { data: [line(-half(s.price)), line(half(to))] } });
    }
    if (path !== `${STRIPE_API}/subscriptions/${sub}`) throw new Error(`unexpected fetch ${req.url}`);
    if (req.method === "POST") {
      s.posts.push(form);
      const to = form["items[0][price]"] || s.price;
      if (form.proration_behavior === "always_invoice" && to !== s.price) {
        if (s.decline) return Response.json({ error: { message: "declined" } }, { status: 402 });
        s.charged += half(to) - half(s.price);
        s.invoices++;
      }
      s.price = to;
      s.plan = form["metadata[plan]"] || s.plan;
    }
    return Response.json(view());
  });
  const sw = (to: Tier, extra: Record<string, unknown> = {}) =>
    call("/billing/subscription/switch", { token: a.token, method: "POST", body: { tier: to, ...extra }, env: STRIPE });
  return { a, sub, start, end, s, sw };
}
const account = (id: string) => env.DB.prepare("SELECT plan, pass_packages, pass_seconds, pass_until FROM users WHERE user = ?")
  .bind(id).first<{ plan: string; pass_packages: number; pass_seconds: number; pass_until: number }>();
const mirror = (sub: string) => env.DB.prepare("SELECT plan FROM subscriptions WHERE id = ?").bind(sub).first<{ plan: string }>();
/** The difference between two plans for the half period left: what is charged and what is added. */
const diff = (from: Tier, to: Tier) => ({
  cents: Math.round(priceCents(planOf(to)) / 2) - Math.round(priceCents(planOf(from)) / 2),
  packages: Math.round((planOf(to).packages - planOf(from).packages) / 2),
  seconds: Math.round(Math.max(0, planOf(to).avatarSecondsIncluded - planOf(from).avatarSecondsIncluded) / 2),
});

describe("a change that waits for the renewal, then another change", () => {
  // Every paid plan, every cheaper plan it may be set to move to, every plan picked next.
  const cases = TIERS.flatMap((paid, i) => TIERS.slice(0, i).flatMap((next) =>
    TIERS.filter((t) => t !== next).map((then) => ({ paid, next, then }))));
  for (const { paid, next, then } of cases) {
    const up = priceCents(planOf(then)) > priceCents(planOf(paid));
    it(`paid ${paid}, ${next} from the renewal, then ${then}: ${up ? "charges the difference from the paid plan and gives the plan" : "charges nothing and keeps the paid plan"}`, async () => {
      const { a, sub, s, sw, end } = await onPlan(paid);
      expect((await sw(next)).status).toBe(200);
      expect(s).toMatchObject({ charged: 0, price: PRICE[next] });
      const before = (await account(a.id))!;
      const pv = await sw(then, { preview: true });
      expect(pv.status).toBe(200);
      const want = up ? diff(paid, then) : { cents: 0, packages: 0, seconds: 0 };
      expect(pv.data.preview.amount_due).toBe(want.cents);
      const r = await sw(then);
      expect(r.status).toBe(200);
      expect(s.charged).toBe(want.cents);
      expect(s.price).toBe(PRICE[then]);
      expect(await account(a.id)).toEqual({ plan: `${up ? then : paid}_monthly`, pass_until: end,
        pass_packages: before.pass_packages + want.packages, pass_seconds: before.pass_seconds + want.seconds });
      expect((await mirror(sub))!.plan).toBe(`${then}_monthly`);
      expect(r.data.subscription).toMatchObject({ plan: `${up ? then : paid}_monthly`,
                                                  next_plan: up || then === paid ? null : `${then}_monthly` });
      // The same request again changes nothing more.
      await sw(then);
      expect(s.charged).toBe(want.cents);
    });
  }

  it("the preview names the plan paid for, with its unused time", async () => {
    const { sw } = await onPlan("standard");
    await sw("student");
    const p = (await sw("pro", { preview: true })).data.preview;
    expect(p).toMatchObject({ from_plan: "standard_monthly", plan: "pro_monthly", amount_due: 5950 - 2450,
                              remaining: { plan: "pro_monthly", amount: 5950 }, unused: { plan: "standard_monthly", amount: -2450 } });
  });

  it("a declined card charges nothing, gives nothing and leaves the waiting change in place", async () => {
    const { a, sub, s, sw } = await onPlan("standard", { decline: true });
    await sw("student");
    const before = await account(a.id);
    const r = await sw("pro");
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("payment_failed");
    expect(s).toMatchObject({ charged: 0, price: PRICE.student, plan: "student_monthly" });
    expect(await account(a.id)).toEqual(before);
    expect((await mirror(sub))!.plan).toBe("student_monthly");
  });

  it("two upgrades at the same moment charge once and give once", async () => {
    const { a, s, sw } = await onPlan("standard");
    await sw("student");
    const before = (await account(a.id))!;
    const rs = await Promise.all([sw("pro"), sw("pro")]);
    expect(rs.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    const want = diff("standard", "pro");
    expect(s.charged).toBe(want.cents);
    expect(s.price).toBe(PRICE.pro);
    expect(await account(a.id)).toMatchObject({ plan: "pro_monthly", pass_packages: before.pass_packages + want.packages });
  });

  it("a student price that ends at the renewal, then Pro: charged from Student, and Pro is given", async () => {
    const { a, sub, s, sw } = await onPlan("student");
    // As endLapsedStudentPrice leaves it: Standard from the renewal, Student paid for this period.
    s.price = PRICE.standard!; s.plan = "standard_monthly";
    await env.DB.prepare("UPDATE subscriptions SET plan = 'standard_monthly' WHERE id = ?").bind(sub).run();
    const before = (await account(a.id))!;
    expect((await sw("pro")).status).toBe(200);
    const want = diff("student", "pro");
    expect(s.charged).toBe(want.cents);
    expect(await account(a.id)).toMatchObject({ plan: "pro_monthly", pass_packages: before.pass_packages + want.packages });
  });

  it("the grant is recorded under the upgrade's invoice, from the plan paid for", async () => {
    const { a, sub, s, sw } = await onPlan("standard");
    await sw("student");
    await sw("pro");
    const g = await env.DB.prepare("SELECT user, kind, plan, from_plan, packages FROM paid_grants WHERE payment_intent = ?")
      .bind(`invoice:in_${sub}_${s.invoices}`).first();
    expect(g).toEqual({ user: a.id, kind: "upgrade", plan: "pro_monthly", from_plan: "standard_monthly", packages: diff("standard", "pro").packages });
  });
});

describe("an upgrade on a plan that is not simply running", () => {
  it("past_due: a move above the plan paid for is refused, whatever change was waiting, and Stripe is not asked", async () => {
    for (const waiting of [null, "student"] as const) {
      const { sub, s, sw } = await onPlan("standard");
      if (waiting) await sw(waiting);
      await env.DB.prepare("UPDATE subscriptions SET status = 'past_due' WHERE id = ?").bind(sub).run();
      const posts = s.posts.length;
      const r = await sw("pro");
      expect(r.status).toBe(409);
      expect(r.data.reason).toBe("payment_failed");
      expect(s.posts).toHaveLength(posts);
    }
  });

  it("set to end: refused until it is renewed; renewed, it is charged and given once", async () => {
    const { a, sub, s, sw } = await onPlan("standard");
    await env.DB.prepare("UPDATE subscriptions SET cancel_at_period_end = 1 WHERE id = ?").bind(sub).run();
    const no = await sw("pro");
    expect(no.status).toBe(409);
    expect(no.data.reason).toBe("canceling");
    expect(s.charged).toBe(0);
    await env.DB.prepare("UPDATE subscriptions SET cancel_at_period_end = 0 WHERE id = ?").bind(sub).run();
    expect((await sw("pro")).status).toBe(200);
    expect(s.charged).toBe(diff("standard", "pro").cents);
    expect((await account(a.id))!.plan).toBe("pro_monthly");
  });

  it("between the period's end and the renewal's payment an upgrade waits: nothing is charged", async () => {
    const { a, s, sw } = await onPlan("standard");
    await env.DB.prepare("UPDATE users SET pass_until = ?1, paid_until = ?1 WHERE user = ?2").bind(now() - 60, a.id).run();
    const r = await sw("pro");
    expect(r.status).toBe(409);
    expect(r.data.reason).toBe("renewal_pending");
    expect(s.charged).toBe(0);
    expect((await account(a.id))!.plan).toBe("standard_monthly");
  });

  it("a plan given on top by the team does not stop the upgrade from being given", async () => {
    const { a, s, sw } = await onPlan("standard");
    await env.DB.prepare("UPDATE users SET plan = 'pass30' WHERE user = ?").bind(a.id).run();
    expect((await sw("pro")).status).toBe(200);
    expect(s.charged).toBe(diff("standard", "pro").cents);
    expect((await account(a.id))!.plan).toBe("pro_monthly");
  });
});

describe("the allowance an upgrade adds", () => {
  it("is the share of the difference for the time left, interviews included", async () => {
    const { a, sw } = await onPlan("standard");
    await sw("student");
    await sw("pro");
    expect((await account(a.id))!.pass_seconds).toBe(3 * INTERVIEW_SECONDS + INTERVIEW_SECONDS);
  });
});
