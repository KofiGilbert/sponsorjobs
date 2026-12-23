// Pay as you go and the Pro plan (owner decision 2026-12-09). Credit is a dollar wallet of lots that
// expire 12 months after purchase; it pays for a tailored resume ($1.50, with 200k AI tokens) or a
// live interview ($12) or a scored recorded practice interview ($1, 2026-12-23) only when no plan or
// trial allowance is left, and never unlocks Autofill or the apply agent. Pro is a third monthly plan ($119: 5 interviews, 100
// resumes). Stripe, Anthropic and Tavus are stubbed; webhooks are signed here with a test secret.
import { afterEach, describe, expect, it, vi } from "vitest";
import { signPayload, STRIPE_API } from "../src/billing";
import type { Env } from "../src/env";
import {
  CREDIT_DAYS, CREDIT_INTERVIEW_CENTS, CREDIT_PACKS, CREDIT_RECORDED_CENTS, CREDIT_RECORDED_TOKENS, CREDIT_RESUME_CENTS, CREDIT_RESUME_TOKENS, DAY_SECONDS, EMPTY_STATE,
  INTERVIEW_SECONDS, PLANS, QuotaExceeded, requireLlm, SUBSCRIPTION_PLANS,
} from "../src/metering";
import { addCreditLotOnce, setPass, spendCredit, walletOf } from "../src/store";
import { switchIsUp } from "../src/subscriptions";
import { RESEND_API } from "../src/mailer";
import { call, env, givePass, newAccount, okReply, signedInAccount, startTrial, stubAnthropic } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const WHSEC = "whsec_test_not_real";
const STRIPE: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_test_not_real",
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_STUDENT_MONTHLY: "price_student_m",
  STRIPE_PRICE_STANDARD_MONTHLY: "price_standard_m",
  STRIPE_PRICE_STANDARD_QUARTERLY: "price_standard_q",
  STRIPE_PRICE_PRO_MONTHLY: "price_pro_m",
  STRIPE_PRICE_CREDIT_15: "price_credit15",
  STRIPE_PRICE_CREDIT_30: "price_credit30",
  STRIPE_PRICE_CREDIT_60: "price_credit60",
  STRIPE_PRICE_PACK_1: "price_pack1",
  RESEND_API_KEY: "re_test_not_real",
};
const TAVUS = { TAVUS_API_KEY: "tvs-test-not-real" };

const now = () => Math.floor(Date.now() / 1000);
let seq = 0;

interface Sent { url: string; method: string; form: Record<string, string>; json?: any }

/** Stub fetch as Stripe (and Resend). `subscription` is what /subscriptions/<id> answers. */
function stubStripe(o: { subscription?: (form: Record<string, string>) => unknown } = {}) {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url === RESEND_API) {
      sent.push({ url: req.url, method: req.method, form: {}, json: await req.json() });
      return new Response(JSON.stringify({ id: "email_1" }));
    }
    const form = Object.fromEntries([...(await req.formData()).entries()].map(([k, v]) => [k, String(v)]));
    sent.push({ url: req.url, method: req.method, form });
    if (req.url === `${STRIPE_API}/checkout/sessions`) {
      return new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" }));
    }
    if (req.url.startsWith(`${STRIPE_API}/subscriptions/`)) return new Response(JSON.stringify(o.subscription!(form)));
    throw new Error(`unexpected fetch ${req.url}`);
  });
  return sent;
}

async function deliver(event: unknown) {
  const raw = JSON.stringify(event);
  return call("/billing/webhook", { method: "POST", rawBody: raw, env: STRIPE,
                                    headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
}

/** A paid credit checkout, as Stripe sends it. */
function creditPaid(user: string, credit: string, over: Record<string, unknown> = {}, sid = `cs_credit_${++seq}`) {
  return { id: `evt_${++seq}`, type: "checkout.session.completed", created: now(),
           data: { object: { id: sid, object: "checkout.session", mode: "payment", payment_status: "paid",
                             client_reference_id: user, metadata: { kind: "credit", credit, cents: "1" }, ...over } } };
}

const usage = async (token: string) => (await call("/me/usage", { token, env: STRIPE })).data;
const lots = async (user: string) => (await env.DB.prepare(
  "SELECT cents_granted, cents_left, expires_at - granted_at AS life FROM credit_lots WHERE user = ? ORDER BY id").bind(user)
  .all<{ cents_granted: number; cents_left: number; life: number }>()).results;
const creditTokens = async (user: string) => (await env.DB.prepare("SELECT credit_tokens FROM users WHERE user = ?")
  .bind(user).first<{ credit_tokens: number }>())?.credit_tokens ?? 0;
const creditSeconds = async (user: string) => (await env.DB.prepare("SELECT credit_seconds FROM users WHERE user = ?")
  .bind(user).first<{ credit_seconds: number }>())?.credit_seconds ?? 0;

/** A signed-in account whose trial is over (its 3 resumes used): no plan, no trial, an e-mail. */
async function afterTrial() {
  const a = await signedInAccount();
  await startTrial(a.id, 0, 3);
  return a;
}
const give = (user: string, cents: number, at = now()) => addCreditLotOnce(env.DB, `test:${++seq}`, user, cents, at);

// ---- the Pro plan --------------------------------------------------------------------------- //

describe("Pro: offered, bought and switched to and from", () => {
  it("is offered third, after Student and Standard, only while its price is set", async () => {
    const a = await signedInAccount();
    const o = (await call("/billing/offers", { token: a.token, env: STRIPE })).data;
    expect(o.plans.map((p: any) => p.id)).toEqual(["student_monthly", "standard_monthly", "pro_monthly"]);
    expect(o.plans[2]).toEqual({ id: "pro_monthly", tier: "pro", interval: "monthly", months: 1, price_label: "$119",
                                 interviews: 5, packages: 100, recorded: 40, builds: 6, auto_renew: true });
    const without = (await call("/billing/offers", { token: a.token, env: { ...STRIPE, STRIPE_PRICE_PRO_MONTHLY: "" } })).data;
    expect(without.plans.map((p: any) => p.id)).toEqual(["student_monthly", "standard_monthly"]);
    expect(SUBSCRIPTION_PLANS).toContain("pro_monthly");
  });

  it("subscribe with tier pro checks out Pro, never at the student price; Pro is monthly only", async () => {
    const a = await signedInAccount();
    await env.DB.prepare("INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) " +
                         "VALUES(?, 'example.edu', ?, '', ?)").bind(a.id, `h_${a.id}`, now()).run();
    const sent = stubStripe();
    const r = await call("/billing/subscribe", { token: a.token, body: { interval: "monthly", consent: true, tier: "pro" }, env: STRIPE });
    expect(r.status).toBe(200);
    expect(r.data.plan).toBe("pro_monthly");
    expect(sent[0]!.form).toMatchObject({ mode: "subscription", "line_items[0][price]": "price_pro_m",
                                          "metadata[plan]": "pro_monthly", "subscription_data[metadata][plan]": "pro_monthly" });
    expect(sent[0]!.form["custom_text[submit][message]"]).toContain("$119 every month.");
    // Without tier the student check still picks the price, as before.
    const s = await call("/billing/subscribe", { token: a.token, body: { interval: "monthly", consent: true }, env: STRIPE });
    expect(s.data.plan).toBe("student_monthly");
    const q = await call("/billing/subscribe", { token: a.token, body: { interval: "quarterly", consent: true, tier: "pro" },
                                                  env: { ...STRIPE, SELL_QUARTERLY: "1" } });
    expect(q.status).toBe(400);
    expect(q.data.reason).toBe("not_on_sale");
  });

  it("a paid Pro invoice grants 5 interviews, 100 resumes, 100 agent finishes and the Standard model", async () => {
    const a = await signedInAccount();
    const sub = `sub_pro_${a.id}`;
    const end = now() + 30 * DAY_SECONDS;
    await deliver(invoice(a.id, sub, "pro_monthly", now(), end));
    expect(await usage(a.token)).toMatchObject({ tier: "pro_monthly", access: "paid", interviews_left: 5, packages_left: 100,
                                                 finishes_limit: 100, llm_model: "claude-sonnet-5-5", pass_until: end });
  });

  it("up or down is by price: Student < Standard < Pro", () => {
    expect(switchIsUp("standard_monthly", "pro_monthly")).toBe(true);
    expect(switchIsUp("student_monthly", "pro_monthly")).toBe(true);
    expect(switchIsUp("pro_monthly", "standard_monthly")).toBe(false);
    expect(switchIsUp("pro_monthly", "student_monthly")).toBe(false);
    expect(switchIsUp("student_monthly", "standard_monthly")).toBe(true);
  });

  function invoice(user: string, sub: string, plan: string, start: number, end: number, id = `in_${++seq}`) {
    return { id: `evt_${++seq}`, type: "invoice.paid", created: now(),
             data: { object: { id, object: "invoice", subscription: sub, customer: `cus_${user}`, status: "paid",
                               subscription_details: { metadata: { user, plan } },
                               lines: { data: [{ period: { start, end }, price: { id: "price_x" } }] } } } };
  }

  async function onPlan(plan: string) {
    const a = await signedInAccount();
    const sub = `sub_sw_${a.id}`;
    const end = now() + 20 * DAY_SECONDS;
    await deliver({ id: `evt_${++seq}`, type: "checkout.session.completed", created: now(),
                    data: { object: { id: `cs_${sub}`, mode: "subscription", payment_status: "paid", client_reference_id: a.id,
                                      subscription: sub, customer: `cus_${a.id}`, metadata: { kind: "subscription", plan, user: a.id } } } });
    await deliver(invoice(a.id, sub, plan, now() - 10 * DAY_SECONDS, end));
    const sent = stubStripe({ subscription: (form) => ({
      id: sub, object: "subscription", customer: `cus_${a.id}`, status: "active", cancel_at_period_end: false,
      metadata: { user: a.id, plan: form["metadata[plan]"] || plan },
      items: { data: [{ id: `si_${a.id}`, current_period_end: end, price: { id: form["items[0][price]"] || "price_x" } }] } }) });
    return { a, sub, end, sent };
  }
  const sw = (token: string, tier: string) =>
    call("/billing/subscription/switch", { token, method: "POST", body: { tier }, env: STRIPE });

  it("Standard to Pro charges the prorated difference now and adds Pro's extra resumes and interviews", async () => {
    const { a, sent } = await onPlan("standard_monthly");
    await env.DB.prepare("UPDATE users SET pass_packages = 50 WHERE user = ?").bind(a.id).run();   // 10 used
    const r = await sw(a.token, "pro");
    expect(r.status).toBe(200);
    expect(sent[1]!.form).toMatchObject({ "items[0][price]": "price_pro_m", "metadata[plan]": "pro_monthly",
                                          proration_behavior: "always_invoice", payment_behavior: "error_if_incomplete" });
    expect(r.data.subscription).toMatchObject({ plan: "pro_monthly", tier: "pro", price_label: "$119" });
    // A third of the period has gone, so two thirds of Pro's extra 40 resumes and 2 interviews are
    // added (the prorated charge pays for two thirds).
    expect(await usage(a.token)).toMatchObject({ tier: "pro_monthly", packages_left: 77, finishes_limit: 100 });
    expect((await env.DB.prepare("SELECT pass_seconds FROM users WHERE user = ?").bind(a.id).first<{ pass_seconds: number }>())!
      .pass_seconds).toBe(3 * 1200 + Math.round(2 * 1200 * 2 / 3));
  });

  it("Student to Pro is an upgrade too, with no school check", async () => {
    const { a, sent } = await onPlan("student_monthly");
    const r = await sw(a.token, "pro");
    expect(r.status).toBe(200);
    expect(sent[1]!.form).toMatchObject({ "items[0][price]": "price_pro_m", proration_behavior: "always_invoice" });
    expect(await usage(a.token)).toMatchObject({ tier: "pro_monthly", packages_left: 40 + 40 });
  });

  it("Pro to Standard changes the price from the renewal: this period keeps Pro's allowance, the next is Standard's", async () => {
    const { a, sub, end, sent } = await onPlan("pro_monthly");
    await env.DB.prepare("UPDATE users SET pass_packages = 80 WHERE user = ?").bind(a.id).run();   // 20 used
    const r = await sw(a.token, "standard");
    expect(r.status).toBe(200);
    expect(sent[1]!.form).toMatchObject({ "items[0][price]": "price_standard_m", proration_behavior: "none" });
    expect(sent[1]!.form.payment_behavior).toBeUndefined();
    // Still Pro until the renewal (paid for), changing to Standard then, like Claude's plan page.
    expect(r.data.subscription).toMatchObject({ plan: "pro_monthly", tier: "pro", next_plan: "standard_monthly",
                                                next_tier: "standard", next_price_label: "$49", changes_at: end });
    expect(await usage(a.token)).toMatchObject({ tier: "pro_monthly", packages_left: 80, interviews_left: 5 });
    vi.restoreAllMocks();
    await deliver(invoice(a.id, sub, "standard_monthly", end, end + 30 * DAY_SECONDS));
    expect(await usage(a.token)).toMatchObject({ tier: "standard_monthly", packages_left: 60, interviews_left: 3 });
  });

  it("Pro to Standard and back to Pro in one month adds no second allowance (it was paid for once)", async () => {
    const { a } = await onPlan("pro_monthly");
    await env.DB.prepare("UPDATE users SET pass_packages = 80 WHERE user = ?").bind(a.id).run();   // 20 used
    const seconds = async () => (await env.DB.prepare("SELECT pass_seconds FROM users WHERE user = ?")
      .bind(a.id).first<{ pass_seconds: number }>())!.pass_seconds;
    const before = await seconds();
    expect((await sw(a.token, "standard")).status).toBe(200);
    const up = await sw(a.token, "pro");
    expect(up.status).toBe(200);
    expect(up.data.subscription).toMatchObject({ plan: "pro_monthly", tier: "pro" });
    // Still this month's Pro allowance, never Pro's extra added on top of it again.
    expect(await usage(a.token)).toMatchObject({ tier: "pro_monthly", packages_left: 80, interviews_left: 5 });
    expect(await seconds()).toBe(before);
  });

  it("Keep Pro after a move to Standard: free (this month is paid at Pro), no second allowance, renews at Pro", async () => {
    const { a, end, sent } = await onPlan("pro_monthly");
    await env.DB.prepare("UPDATE users SET pass_packages = 80 WHERE user = ?").bind(a.id).run();   // 20 used
    const seconds = async () => (await env.DB.prepare("SELECT pass_seconds FROM users WHERE user = ?")
      .bind(a.id).first<{ pass_seconds: number }>())!.pass_seconds;
    const before = await seconds();
    expect((await sw(a.token, "standard")).status).toBe(200);
    const offers = await call("/billing/offers", { token: a.token, env: STRIPE });
    expect(offers.data.subscription).toMatchObject({ plan: "pro_monthly", next_plan: "standard_monthly", changes_at: end });
    // The preview says free and does not ask Stripe for a charge.
    const n = sent.length;
    const pv = await call("/billing/subscription/switch", { token: a.token, method: "POST", body: { tier: "pro", preview: true }, env: STRIPE });
    expect(pv.data.preview).toMatchObject({ amount_due: 0, keep: true });
    expect(sent.length).toBe(n);
    const keep = await sw(a.token, "pro");
    expect(keep.status).toBe(200);
    const post = sent.filter(x => x.method === "POST").pop()!;
    expect(post.form).toMatchObject({ "items[0][price]": "price_pro_m", "metadata[plan]": "pro_monthly", proration_behavior: "none" });
    expect(post.form.payment_behavior).toBeUndefined();
    expect(keep.data.subscription).toMatchObject({ plan: "pro_monthly", tier: "pro", next_plan: null, changes_at: null, renews_at: end });
    expect(await usage(a.token)).toMatchObject({ tier: "pro_monthly", packages_left: 80, interviews_left: 5 });
    expect(await seconds()).toBe(before);
  });

  it("a real Standard plan moving to Pro is still charged (no keep without a Pro payment this period)", async () => {
    const { a, sent } = await onPlan("standard_monthly");
    const r = await sw(a.token, "pro");
    expect(r.status).toBe(200);
    expect(sent.filter(x => x.method === "POST").pop()!.form).toMatchObject({ proration_behavior: "always_invoice",
                                                                             payment_behavior: "error_if_incomplete" });
    expect(r.data.subscription).toMatchObject({ plan: "pro_monthly", next_plan: null });
  });

  it("a plan on the every-3-months interval cannot move to Pro (monthly only)", async () => {
    const { a } = await onPlan("standard_quarterly");
    const r = await sw(a.token, "pro");
    expect(r.status).toBe(400);
    expect(r.data.reason).toBe("not_on_sale");
  });

  it("the renewal reminder names the Pro plan", async () => {
    const a = await signedInAccount();
    const sub = `sub_rem_${a.id}`;
    const renewAt = now() + 3 * DAY_SECONDS;
    await deliver(invoice(a.id, sub, "pro_monthly", now() - 27 * DAY_SECONDS, renewAt));
    const sent = stubStripe();
    await deliver({ id: `evt_${++seq}`, type: "invoice.upcoming", created: now(),
                    data: { object: { object: "invoice", subscription: sub, amount_due: 11900,
                                      subscription_details: { metadata: { user: a.id, plan: "pro_monthly" } },
                                      lines: { data: [{ period: { start: renewAt, end: renewAt + 30 * DAY_SECONDS } }] } } } });
    const mail = sent.find((s) => s.url === RESEND_API)!;
    expect(mail.json.text).toContain("SponsorJobs Pro plan renews");
    expect(mail.json.text).toContain("$119");
  });

  it("Pro's monthly AI safety net is 13.5M tokens", () => {
    const s = { ...EMPTY_STATE, plan: "pro_monthly", passUntil: 2_000_000_000, llmTokens: 13_000_000 };
    expect(requireLlm(s, 1_900_000_000, 400_000)).toBe("plan");
    expect(() => requireLlm(s, 1_900_000_000, 600_000)).toThrow(QuotaExceeded);
    expect(PLANS.pro_monthly!.llmTokenCap).toBe(13_500_000);
  });
});

// ---- buying credit ---------------------------------------------------------------------------- //

describe("buying credit", () => {
  it("is offered to every caller, signed in or not, with the wallet in current.credit", async () => {
    const anon = (await call("/billing/offers", { env: STRIPE })).data;
    expect(anon.credit_packs).toEqual([{ id: "credit_15", cents: 1500, label: "$15" },
                                       { id: "credit_30", cents: 3000, label: "$30" },
                                       { id: "credit_60", cents: 6000, label: "$60" }]);
    expect(anon.current).toBeNull();
    expect(anon.packs).toEqual([]);                          // credit replaced the packs
    const a = await signedInAccount();
    await give(a.id, 1500);
    const o = (await call("/billing/offers", { token: a.token, env: STRIPE })).data;
    expect(o.credit_packs).toHaveLength(3);
    expect(o.current.credit).toEqual({ balance_cents: 1500, next_expiry: expect.any(Number), resume_cents: 150,
                                       interview_cents: 1200, recorded_cents: 100 });
    expect(CREDIT_PACKS).toEqual({ credit_15: 1500, credit_30: 3000, credit_60: 6000 });
  });

  it("checkout needs a signed-in account but no plan, and names the product and its cents", async () => {
    const a = await afterTrial();                            // no plan, no trial
    const sent = stubStripe();
    const r = await call("/billing/credits/credit_30/checkout", { method: "POST", token: a.token, env: STRIPE });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_1" });
    expect(sent[0]!.form).toMatchObject({ mode: "payment", "line_items[0][price]": "price_credit30", client_reference_id: a.id,
                                          customer_email: a.email, "metadata[kind]": "credit", "metadata[credit]": "credit_30",
                                          "metadata[cents]": "3000" });
    // A subscriber may top up too.
    await givePass(a.id, "standard_monthly");
    expect((await call("/billing/credits/credit_15/checkout", { method: "POST", token: a.token, env: STRIPE })).status).toBe(200);
  });

  it("refuses an unknown or unpriced product with 400, and routes past the old /billing/credits stub", async () => {
    const a = await signedInAccount();
    const sent = stubStripe();
    for (const [path, e] of [["/billing/credits/credit_99/checkout", STRIPE], ["/billing/credits/pack_1/checkout", STRIPE],
                             ["/billing/credits/credit_60/checkout", { ...STRIPE, STRIPE_PRICE_CREDIT_60: "" }]] as const) {
      const r = await call(path, { method: "POST", token: a.token, env: e });
      expect(r.status, path).toBe(400);
      expect(r.data.reason, path).toBe("not_on_sale");
    }
    expect(sent).toHaveLength(0);
    expect((await call("/billing/credits", { token: a.token, body: { seconds: 900 } })).status).toBe(403);
    expect((await call("/billing/credits/credit_15/checkout", { method: "GET", token: a.token, env: STRIPE })).status).toBe(405);
    expect((await call("/billing/credits/credit_15/checkout", { method: "POST", env: STRIPE })).status).toBe(401);
  });

  it("the webhook grants one lot per checkout session, from our own amounts, expiring in 12 months", async () => {
    const a = await signedInAccount();
    const ev = creditPaid(a.id, "credit_15");
    await deliver(ev);
    await deliver(ev);
    await deliver({ ...ev, type: "checkout.session.async_payment_succeeded" });
    await Promise.all([deliver(ev), deliver(ev)]);
    expect(await lots(a.id)).toEqual([{ cents_granted: 1500, cents_left: 1500, life: CREDIT_DAYS * DAY_SECONDS }]);
    await deliver(creditPaid(a.id, "credit_60"));
    const u = await usage(a.token);
    expect(u.credit.balance_cents).toBe(7500);
    expect(u.credit.next_expiry).toBeGreaterThan(now() + 364 * DAY_SECONDS);
    // Unpaid, or an unknown product with no usable amount, grants nothing.
    await deliver(creditPaid(a.id, "credit_15", { payment_status: "unpaid" }));
    await deliver(creditPaid(a.id, "credit_x", { metadata: { kind: "credit", credit: "credit_x" } }));
    expect((await usage(a.token)).credit.balance_cents).toBe(7500);
  });
});

// ---- the wallet ------------------------------------------------------------------------------- //

describe("the wallet", () => {
  it("expired lots do not count and are never spent", async () => {
    const a = await signedInAccount();
    await give(a.id, 1000, now() - CREDIT_DAYS * DAY_SECONDS - 5);     // expired 5 seconds ago
    await give(a.id, 100);
    expect((await usage(a.token)).credit.balance_cents).toBe(100);
    expect(await spendCredit(env.DB, a.id, 150, now(), {})).toBeNull();
    expect((await lots(a.id)).map((l) => l.cents_left)).toEqual([1000, 100]);
  });

  it("spends the soonest-expiring lot first, across lots, and grants what it buys in the same step", async () => {
    const a = await signedInAccount();
    await give(a.id, 1500);                                           // expires in a year
    await give(a.id, 100, now() - 300 * DAY_SECONDS);                 // expires in about 65 days: first
    expect(await spendCredit(env.DB, a.id, 150, now(), { tokens: 7, seconds: 9 })).toBe(1450);
    expect((await lots(a.id)).map((l) => l.cents_left)).toEqual([1450, 0]);
    expect(await creditTokens(a.id)).toBe(7);
    expect(await creditSeconds(a.id)).toBe(9);
    const w = await walletOf(env.DB, a.id, now());
    expect(w.cents).toBe(1450);
    expect(w.next).toBeGreaterThan(now() + 364 * DAY_SECONDS);        // the spent-out lot no longer sets it
  });

  it("concurrent spends can never spend the same cents twice", async () => {
    const a = await signedInAccount();
    await give(a.id, 300);
    await give(a.id, 150, now() - 100 * DAY_SECONDS);
    const results = await Promise.all(Array.from({ length: 6 }, () => spendCredit(env.DB, a.id, 150, now(), { tokens: 1 })));
    expect(results.filter((r) => r !== null)).toHaveLength(3);
    expect((await lots(a.id)).map((l) => l.cents_left)).toEqual([0, 0]);
    expect(await creditTokens(a.id)).toBe(3);                         // nothing granted without being paid
  });

  it("D1 rolls a whole spend back when one lot would go below zero (what makes a lost race safe)", async () => {
    const a = await signedInAccount();
    await give(a.id, 100);
    const lot = (await env.DB.prepare("SELECT id FROM credit_lots WHERE user = ?").bind(a.id).first<{ id: number }>())!.id;
    await expect(env.DB.batch([
      env.DB.prepare("INSERT INTO users(user, credit_tokens) VALUES(?, 99) ON CONFLICT(user) DO UPDATE SET credit_tokens = 99")
        .bind(a.id),
      env.DB.prepare("UPDATE credit_lots SET cents_left = cents_left - 150 WHERE id = ?").bind(lot),
    ])).rejects.toThrow(/CHECK constraint failed/);
    expect(await creditTokens(a.id)).toBe(0);
    expect((await lots(a.id))[0]!.cents_left).toBe(100);
  });

  it("a plan that ends mid-month leaves the credit as it was", async () => {
    const a = await afterTrial();
    await setPass(env.DB, a.id, "standard_monthly", now() - 10, 0, 7);
    await give(a.id, 1500);
    expect((await usage(a.token)).credit.balance_cents).toBe(1500);
    stubAnthropic(okReply());
    const r = await call("/llm/package", { token: a.token, method: "POST" });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ paid_with: "credit", credit: { balance_cents: 1350 } });
  });
});

// ---- spending: a tailored resume -------------------------------------------------------------- //

describe("a tailored resume from credit", () => {
  it("the plan's or the trial's allowance is used first; credit is not touched", async () => {
    const t = await signedInAccount();                                // a running trial
    await give(t.id, 1500);
    const r = await call("/llm/package", { token: t.token, method: "POST" });
    expect(r.status).toBe(200);
    expect(r.data.paid_with).toBeUndefined();
    expect(r.data.credit.balance_cents).toBe(1500);
    const p = await signedInAccount();
    await givePass(p.id, "standard_monthly");
    await give(p.id, 1500);
    expect((await call("/llm/package", { token: p.token, method: "POST" })).data).toMatchObject({ packages_left: 59 });
    expect((await lots(p.id))[0]!.cents_left).toBe(1500);
  });

  it("after the trial: $1.50 from the wallet buys the resume and 200k tokens on the Standard model", async () => {
    const a = await afterTrial();
    await give(a.id, 1500);
    const r = await call("/llm/package", { token: a.token, method: "POST" });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ model: "claude-sonnet-5-5", packages_left: 0, tier: "free", access: "preview",
                                   paid_with: "credit", credit: { balance_cents: 1350, resume_cents: 150, interview_cents: 1200 } });
    expect(await creditTokens(a.id)).toBe(CREDIT_RESUME_TOKENS);
    expect(CREDIT_RESUME_CENTS).toBe(150);
  });

  it("a plan whose month's resumes are used tops up from credit", async () => {
    const a = await signedInAccount();
    await givePass(a.id, "standard_monthly", 0);
    await give(a.id, 150);
    const r = await call("/llm/package", { token: a.token, method: "POST" });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ tier: "standard_monthly", access: "paid", paid_with: "credit", credit: { balance_cents: 0 } });
    const again = await call("/llm/package", { token: a.token, method: "POST" });
    expect(again.status).toBe(402);
    expect(again.data).toMatchObject({ reason: "out_of_credit", what: "resume", balance_cents: 0, price_cents: 150,
                                       cause: "package_limit", tier: "standard_monthly", access: "paid", packages_left: 0,
                                       error: "This month's tailored resumes are used. Add credit to tailor more." });
  });

  it("402 out_of_credit names what, the wallet and the price; two starts for the last $1.50 get one resume", async () => {
    const a = await afterTrial();
    await give(a.id, 100);
    const r = await call("/llm/package", { token: a.token, method: "POST" });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ error: "Your free trial has ended. Add credit or choose a plan to keep going.",
                                   reason: "out_of_credit", what: "resume", balance_cents: 100, price_cents: 150,
                                   cause: "trial_ended", access: "preview", packages_left: 0,
                                   trial: { state: "ended", ended_reason: "resumes" } });
    expect(r.data.error).not.toMatch(/[–—]/);
    await give(a.id, 100);                                            // 200 now: one resume, not two
    const both = await Promise.all([0, 1].map(() => call("/llm/package", { token: a.token, method: "POST" })));
    expect(both.map((x) => x.status).sort()).toEqual([200, 402]);
    expect((await usage(a.token)).credit.balance_cents).toBe(50);
    expect(await creditTokens(a.id)).toBe(CREDIT_RESUME_TOKENS);
  });

  it("an account without an e-mail (it cannot buy credit) gets the answer it got before", async () => {
    const a = await newAccount({ trial: false });
    const r = await call("/llm/package", { token: a.token, method: "POST" });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ reason: "trial_not_started", error: "Start your free trial to tailor resumes." });
  });
});

// ---- spending: model calls on credit tokens ---------------------------------------------------- //

describe("model calls on credit tokens", () => {
  const complete = (token: string, purpose = "") =>
    call("/llm/complete", { token, body: { prompt: "hi", ...(purpose ? { purpose } : {}) } });

  it("an account with only credit runs on the Standard model, its tokens come off the credit, not the free pool", async () => {
    const a = await afterTrial();
    await give(a.id, 150);
    await call("/llm/package", { token: a.token, method: "POST" });
    const { sent } = stubAnthropic(okReply("x", 30, 12));
    const pool = async () => (await env.DB.prepare("SELECT COALESCE(SUM(llm_tokens), 0) AS t FROM usage WHERE user = '__free_pool__'")
      .first<{ t: number }>())!.t;
    const before = await pool();
    const r = await complete(a.token);
    expect(r.status).toBe(200);
    expect(r.data.model).toBe("claude-sonnet-5-5");
    expect(sent[0]!.body.model).toBe("claude-sonnet-5-5");
    expect(r.data.tokens).toEqual({ used: 42, cap: null, over_cap: false, credit_tokens_left: CREDIT_RESUME_TOKENS - 42,
                                    funded_by: "credit" });
    expect(await creditTokens(a.id)).toBe(CREDIT_RESUME_TOKENS - 42);
    expect(await pool()).toBe(before);
  });

  it("Maud's chat runs on credit tokens; Autofill, assisted apply and the apply agent stay with a plan or trial", async () => {
    const a = await afterTrial();
    await give(a.id, 150);
    await call("/llm/package", { token: a.token, method: "POST" });
    stubAnthropic(okReply());
    expect((await complete(a.token, "orb")).status).toBe(200);
    expect((await complete(a.token, "chat")).status).toBe(200);
    for (const p of ["autofill", "apply", "agent"]) {
      const r = await complete(a.token, p);
      expect(r.status, p).toBe(402);
      expect(r.data.reason, p).toBe("paid_only");
    }
    // Nor the apply agent's finishes. A scored recorded interview needs 10 credits, and the wallet is empty.
    expect((await call("/apply/finish", { token: a.token, method: "POST" })).data.reason).toBe("paid_only");
    expect((await call("/interview/recorded", { token: a.token, method: "POST" })).data)
      .toMatchObject({ reason: "out_of_credit", what: "recorded", price_cents: 100, balance_cents: 0 });
  });

  it("credit tokens used up while the wallet has cents: credit_tokens_used, start a new resume", async () => {
    const a = await afterTrial();
    await give(a.id, 1500);
    await call("/llm/package", { token: a.token, method: "POST" });
    await env.DB.prepare("UPDATE users SET credit_tokens = 0 WHERE user = ?").bind(a.id).run();
    const r = await complete(a.token);
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("credit_tokens_used");
    // A chat with no credit tokens is a plan feature again.
    expect((await complete(a.token, "orb")).data.reason).toBe("paid_only");
  });

  it("a plan over its monthly AI cap falls back to credit tokens before refusing", async () => {
    const a = await signedInAccount();
    await givePass(a.id, "standard_monthly");
    const period = new Date().toISOString().slice(0, 7);
    await env.DB.prepare("INSERT INTO usage(user, period, llm_tokens) VALUES(?, ?, ?)").bind(a.id, period, 8_000_000).run();
    stubAnthropic(okReply());
    const refused = await complete(a.token);
    expect(refused.status).toBe(402);
    expect(refused.data.reason).toBe("token_cap");
    await env.DB.prepare("UPDATE users SET credit_tokens = 1000 WHERE user = ?").bind(a.id).run();
    const r = await complete(a.token, "agent");
    expect(r.status).toBe(200);
    expect(r.data.tokens.funded_by).toBe("credit");
    expect(await creditTokens(a.id)).toBe(1000 - 42);
  });

  it("the pure rules: trial first, then credit; the trial's grace window never outranks credit", () => {
    const T = 1_900_000_000;
    const trialOn = { ...EMPTY_STATE, trialStartedAt: T - 100, creditTokens: 5000 };
    expect(requireLlm(trialOn, T, 10)).toBe("trial");
    // Maud past the resumes' reserve in a trial: credit pays when there is some.
    const reserveGone = { ...trialOn, trialTokens: 390_000 };
    expect(requireLlm(reserveGone, T, 10, { chat: true })).toBe("credit");
    expect(() => requireLlm({ ...reserveGone, creditTokens: 0 }, T, 10, { chat: true })).toThrow(/Maud/);
    // The trial's last resume finishing (grace) with credit tokens: credit pays, on the Standard model.
    const grace = { ...EMPTY_STATE, trialStartedAt: T - 100, trialResumesUsed: 3, trialLastPackage: T - 50, creditTokens: 5000 };
    expect(requireLlm(grace, T, 10)).toBe("credit");
    expect(requireLlm({ ...grace, creditTokens: 0 }, T, 10)).toBe("trial");
    // An estimate larger than the credit tokens left is refused.
    expect(() => requireLlm({ ...EMPTY_STATE, creditTokens: 5 }, T, 10)).toThrow(QuotaExceeded);
  });
});

// ---- spending: a live interview ------------------------------------------------------------------ //

describe("a live interview from credit", () => {
  let n = 0;
  function stubTavus(status = 200) {
    const sent: any[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      const text = await req.text();
      sent.push({ url: req.url, body: text ? JSON.parse(text) : null });
      const id = `c_credit_${++n}_${Date.now()}`;
      return new Response(JSON.stringify(status === 200 ? { conversation_id: id, conversation_url: `https://tavus.daily.co/${id}` }
                                                        : { message: "down" }), { status });
    });
    return sent;
  }
  const start = (token: string) => call("/avatar/session/start", { token, body: {}, env: TAVUS });

  it("a plan whose interviews are used: $12 from the wallet buys a full 20 minutes", async () => {
    const a = await signedInAccount();
    await givePass(a.id, "standard_monthly");
    await env.DB.prepare("UPDATE users SET pass_seconds = 300 WHERE user = ?").bind(a.id).run();
    await give(a.id, 1500);
    const sent = stubTavus();
    const r = await start(a.token);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ remaining: 300 + INTERVIEW_SECONDS, paid_with: "credit" });
    expect(sent[0]!.body.properties.max_call_duration).toBe(1260);
    // The interview's 20 minutes are held from the balance at the start (plan seconds first).
    expect(await creditSeconds(a.id)).toBe(300);
    expect((await usage(a.token)).credit.balance_cents).toBe(1500 - CREDIT_INTERVIEW_CENTS);
  });

  it("after the trial's one interview: credit pays; if the room then fails the seconds stay for the next start", async () => {
    const a = await signedInAccount();
    await env.DB.prepare("UPDATE accounts SET trial_interview_at = ? WHERE account_id = ?").bind(now() - 10, a.id).run();
    await give(a.id, 1200);
    stubTavus(500);
    expect((await start(a.token)).status).toBe(502);
    expect(await creditSeconds(a.id)).toBe(INTERVIEW_SECONDS);
    expect((await usage(a.token)).credit.balance_cents).toBe(0);
    vi.restoreAllMocks();
    stubTavus();
    const r = await start(a.token);
    expect(r.status).toBe(200);
    expect(r.data.paid_with).toBeUndefined();                          // the seconds it already bought
    expect(r.data.trial).toBeUndefined();
  });

  it("the trial's own 5-minute interview comes first, unchanged", async () => {
    const a = await signedInAccount();
    await give(a.id, 1200);
    stubTavus();
    const r = await start(a.token);
    expect(r.data).toMatchObject({ trial: true, max_seconds: 300 });
    expect((await usage(a.token)).credit.balance_cents).toBe(1200);
  });

  it("not enough credit: 402 out_of_credit for an interview, with the wallet and the price", async () => {
    const a = await afterTrial();
    await give(a.id, 1000);
    const sent = stubTavus();
    const r = await start(a.token);
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ reason: "out_of_credit", what: "interview", balance_cents: 1000, price_cents: 1200,
                                   cause: "pass_required", access: "preview", tier: "free",
                                   error: "Add credit or choose a plan for a live interview." });
    const t = await signedInAccount();
    await env.DB.prepare("UPDATE accounts SET trial_interview_at = ? WHERE account_id = ?").bind(now() - 10, t.id).run();
    const used = await start(t.token);
    expect(used.data).toMatchObject({ reason: "out_of_credit", what: "interview", cause: "trial_interview_used", balance_cents: 0,
                                      error: "Your free trial's live interview is used. Add credit or choose a plan to keep going." });
    expect(sent).toHaveLength(0);
  });
});

// ---- spending: a scored recorded practice interview (2026-12-23) ------------------------------ //

describe("a recorded practice interview from credit", () => {
  const recorded = (token: string) => call("/interview/recorded", { token, method: "POST" });
  const month = () => new Date().toISOString().slice(0, 7);

  it("costs 10 credits with 120k AI tokens; /me/usage says so", async () => {
    expect([CREDIT_RECORDED_CENTS, CREDIT_RECORDED_TOKENS]).toEqual([100, 120_000]);
    const a = await afterTrial();
    expect((await usage(a.token)).credit.recorded_cents).toBe(100);
  });

  it("the trial's or the plan's allowance is used first; credit is not touched", async () => {
    const t = await signedInAccount();                                // a running trial: 1 a month
    await give(t.id, 1500);
    const r = await recorded(t.token);
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ recorded_left: 0, tier: "free" });
    expect((await lots(t.id))[0]!.cents_left).toBe(1500);
    const p = await signedInAccount();
    await givePass(p.id, "standard_monthly");
    await give(p.id, 1500);
    expect((await recorded(p.token)).data).toMatchObject({ recorded_left: 19, recorded_total: 20 });
    expect((await recorded(p.token)).data.paid_with).toBeUndefined();
    expect((await lots(p.id))[0]!.cents_left).toBe(1500);
  });

  it("pay as you go (no plan, no trial): 10 credits from the wallet buy the interview and its AI", async () => {
    const a = await afterTrial();
    await give(a.id, 150);
    const r = await recorded(a.token);
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ recorded_left: 0, tier: "free", paid_with: "credit",
                             credit: { balance_cents: 50, next_expiry: expect.any(Number), resume_cents: 150,
                                       interview_cents: 1200, recorded_cents: 100 } });
    expect(await creditTokens(a.id)).toBe(CREDIT_RECORDED_TOKENS);
    // the AI it bought pays for the questions and the scoring
    stubAnthropic(okReply("x", 30, 12));
    const c = await call("/llm/complete", { token: a.token, body: { prompt: "write the questions" } });
    expect(c.status).toBe(200);
    expect(c.data.tokens).toMatchObject({ funded_by: "credit", credit_tokens_left: CREDIT_RECORDED_TOKENS - 42 });
    // 50 left: not enough for another
    const again = await recorded(a.token);
    expect(again.status).toBe(402);
    expect(again.data).toMatchObject({ reason: "out_of_credit", what: "recorded", balance_cents: 50, price_cents: 100,
                                       cause: "trial_ended", access: "preview", recorded_left: 0,
                                       error: "Add credit or choose a plan for a recorded practice interview." });
  });

  it("an account that never had a trial or a plan can pay for one with credit", async () => {
    const a = await newAccount({ trial: false });
    await env.DB.prepare("UPDATE accounts SET email = ? WHERE account_id = ?").bind(`payg-${a.id}@example.com`, a.id).run();
    const none = await recorded(a.token);
    expect(none.status).toBe(402);
    expect(none.data).toMatchObject({ reason: "out_of_credit", what: "recorded", cause: "trial_not_started",
                                      error: "Add credit or choose a plan for a recorded practice interview." });
    await give(a.id, 100);
    expect((await recorded(a.token)).data).toMatchObject({ paid_with: "credit", credit: { balance_cents: 0 } });
  });

  it("a plan whose month's 20 are used tops up from credit, then 402 out_of_credit worded for the plan", async () => {
    const a = await signedInAccount();
    await givePass(a.id, "standard_monthly");
    await env.DB.prepare("INSERT INTO usage(user, period, recorded_interviews) VALUES(?, ?, 20)").bind(a.id, month()).run();
    await give(a.id, 100);
    const r = await recorded(a.token);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ recorded_left: 0, tier: "standard_monthly", recorded_total: 20, paid_with: "credit",
                                   credit: { balance_cents: 0 } });
    const over = await recorded(a.token);
    expect(over.status).toBe(402);
    expect(over.data).toMatchObject({ reason: "out_of_credit", what: "recorded", cause: "recorded_limit", access: "paid",
                                      balance_cents: 0, price_cents: 100, recorded_total: 20,
                                      error: "This month's recorded practice interviews are used. Add credit for another one." });
    expect(over.data.error).not.toMatch(/[\u2013\u2014]/);
  });

  it("the trial's one used: credit tops it up; without credit the trial's own wording", async () => {
    const a = await signedInAccount();
    expect((await recorded(a.token)).status).toBe(200);              // the trial's one
    const used = await recorded(a.token);
    expect(used.status).toBe(402);
    expect(used.data).toMatchObject({ reason: "out_of_credit", what: "recorded", cause: "trial_recorded_used", access: "trial",
                                      error: "Your free trial's recorded practice interview is used. Add credit or choose a plan to keep going." });
    await give(a.id, 100);
    expect((await recorded(a.token)).data).toMatchObject({ recorded_left: 0, paid_with: "credit", credit: { balance_cents: 0 } });
  });

  it("two starts for the last 10 credits get one interview", async () => {
    const a = await afterTrial();
    await give(a.id, 150);
    const both = await Promise.all([0, 1].map(() => recorded(a.token)));
    expect(both.map((x) => x.status).sort()).toEqual([200, 402]);
    expect((await usage(a.token)).credit.balance_cents).toBe(50);
    expect(await creditTokens(a.id)).toBe(CREDIT_RECORDED_TOKENS);
  });

  it("the retired passes stay unlimited and never touch credit", async () => {
    const a = await signedInAccount();
    await givePass(a.id, "pass30");
    await give(a.id, 100);
    expect((await recorded(a.token)).data).toEqual({ recorded_left: null, tier: "pass30" });
    expect((await lots(a.id))[0]!.cents_left).toBe(100);
  });
});
