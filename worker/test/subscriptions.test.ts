// Plans that renew automatically: the server picks the student or standard price, checkout needs
// the renewal consent, and Stripe's subscription events move the entitlement (paid through the
// period end). Stripe and Resend are stubbed (no network); webhook payloads are signed here with a
// test secret, the way Stripe signs them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { renewalTerms, signPayload, STRIPE_API } from "../src/billing";
import type { Env } from "../src/env";
import { RESEND_API } from "../src/mailer";
import { DAY_SECONDS, INTERVIEW_SECONDS } from "../src/metering";
import { setPass } from "../src/store";
import { STUDENT_ENDED_LINE } from "../src/subscriptions";
import { call, env, newAccount, signedInAccount } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const WHSEC = "whsec_test_not_real";
const STRIPE: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_test_not_real",
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_STUDENT_MONTHLY: "price_student_m",
  STRIPE_PRICE_STUDENT_QUARTERLY: "price_student_q",
  STRIPE_PRICE_STANDARD_MONTHLY: "price_standard_m",
  STRIPE_PRICE_STANDARD_QUARTERLY: "price_standard_q",
  STRIPE_PRICE_PACK_1: "price_pack1",
  RESEND_API_KEY: "re_test_not_real",
};
// The switch that sells the every-3-months plans again. Off (the default) everywhere else here.
const QUARTERLY: Partial<Env> = { ...STRIPE, SELL_QUARTERLY: "1" };

const now = () => Math.floor(Date.now() / 1000);

interface Sent { url: string; method: string; form: Record<string, string>; json?: any }

/** Stub fetch as Stripe (and Resend). `subscription` is what POST /subscriptions/<id> answers. */
function stubStripe(o: { subscription?: (form: Record<string, string>) => unknown; status?: number; preview?: unknown } = {}) {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url === RESEND_API) {
      sent.push({ url: req.url, method: req.method, form: {}, json: await req.json() });
      return new Response(JSON.stringify({ id: "email_1" }));
    }
    const form = Object.fromEntries([...(await req.formData()).entries()].map(([k, v]) => [k, String(v)]));
    sent.push({ url: req.url, method: req.method, form });
    if (o.status) return new Response(JSON.stringify({ error: { message: "secret detail" } }), { status: o.status });
    if (req.url === `${STRIPE_API}/checkout/sessions`) {
      return new Response(JSON.stringify({ id: "cs_sub_1", url: "https://checkout.stripe.com/c/pay/cs_sub_1" }));
    }
    if (req.url.startsWith(`${STRIPE_API}/subscriptions/`)) return new Response(JSON.stringify(o.subscription!(form)));
    if (req.url === `${STRIPE_API}/invoices/create_preview`) return new Response(JSON.stringify(o.preview));
    if (req.url === `${STRIPE_API}/billing_portal/sessions`) {
      return new Response(JSON.stringify({ url: "https://billing.stripe.com/p/session/test_1" }));
    }
    throw new Error(`unexpected fetch ${req.url}`);
  });
  return sent;
}

async function deliver(event: unknown) {
  const raw = JSON.stringify(event);
  return call("/billing/webhook", { method: "POST", rawBody: raw, env: STRIPE,
                                    headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
}

const usage = async (token: string) => (await call("/me/usage", { token, env: STRIPE })).data;
const offers = async (token: string) => (await call("/billing/offers", { token, env: STRIPE })).data;
const subscribe = (token: string, b: Record<string, unknown>) => call("/billing/subscribe", { token, body: b, env: STRIPE });

/** "YYYY-MM" `delta` months from this month (UTC). */
function monthFromNow(delta: number): string {
  const d = new Date();
  const idx = d.getUTCFullYear() * 12 + d.getUTCMonth() + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** Store a student check directly (the code flow itself is tested in student.test.ts). A new check
 * has no graduation month (""); `monthsAgo` backdates the check. */
async function makeStudent(user: string, gradMonth = "", monthsAgo = 0) {
  await env.DB.prepare("INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) " +
                       "VALUES(?, 'example.edu', ?, ?, ?)")
    .bind(user, `h_${user}`, gradMonth, now() - monthsAgo * 31 * 86400).run();
}

let seq = 0;
const evtId = () => `evt_${++seq}`;

function sessionCompleted(user: string, sub: string, plan: string) {
  return { id: evtId(), type: "checkout.session.completed", created: now(),
           data: { object: { id: `cs_${sub}`, object: "checkout.session", mode: "subscription", payment_status: "paid",
                             client_reference_id: user, subscription: sub, customer: `cus_${user}`,
                             metadata: { kind: "subscription", plan, user, consent_at: String(now()) } } } };
}

/** invoice.paid in the pre-2025 shape (invoice.subscription, subscription_details.metadata). */
function invoicePaid(user: string, sub: string, plan: string, start: number, end: number, id = `in_${++seq}`) {
  return { id: evtId(), type: "invoice.paid", created: now(),
           data: { object: { id, object: "invoice", subscription: sub, customer: `cus_${user}`, status: "paid",
                             amount_paid: 2900, subscription_details: { metadata: { user, plan } },
                             lines: { data: [{ period: { start, end }, price: { id: "price_x" } }] } } } };
}

/** invoice.paid in the 2025+ shape (parent.subscription_details, pricing.price_details), with no
 * metadata at all: the plan comes from the price and the account from our own table. */
function invoicePaidNewShape(sub: string, price: string, start: number, end: number, id = `in_${++seq}`) {
  return { id: evtId(), type: "invoice.paid", created: now(),
           data: { object: { id, object: "invoice", status: "paid", customer: "cus_new",
                             parent: { type: "subscription_details", subscription_details: { subscription: sub, metadata: {} } },
                             lines: { data: [{ period: { start, end }, pricing: { price_details: { price } } }] } } } };
}

function subEvent(type: string, user: string, sub: string, plan: string, over: Record<string, unknown> = {}, created = now()) {
  return { id: evtId(), type, created,
           data: { object: { id: sub, object: "subscription", customer: `cus_${user}`, status: "active",
                             cancel_at_period_end: false, current_period_end: now() + 30 * DAY_SECONDS,
                             metadata: { user, plan }, ...over } } };
}

describe("offers", () => {
  it("lists only the two monthly plans, renewing, and says which tier the caller pays", async () => {
    const a = await signedInAccount();
    const o = await offers(a.token);
    // The every-3-months prices are still configured (STRIPE above), and still not offered.
    expect(o.plans.map((p: any) => p.id)).toEqual(["student_monthly", "standard_monthly"]);
    expect(o.plans.map((p: any) => p.price_label)).toEqual(["$29", "$49"]);
    expect(o.plans.every((p: any) => p.auto_renew === true)).toBe(true);
    for (const p of o.plans) expect(p).toMatchObject({ interval: "monthly", months: 1, interviews: 3 });
    // Student includes 40 tailored applications a month, Standard 60 (owner decision 2026-11-25).
    expect(o.plans.map((p: any) => p.packages)).toEqual([40, 60]);
    expect(o.price_tier).toBe("standard");
    expect(o.passes).toEqual([]);                          // the retired passes are not on sale
    await makeStudent(a.id);
    expect((await offers(a.token)).price_tier).toBe("student");
  });
});

describe("the every-3-months plans are behind one switch", () => {
  it("off (the default): a quarterly checkout is refused and Stripe is never called", async () => {
    const a = await signedInAccount();
    const sent = stubStripe();
    for (const env of [STRIPE, { ...STRIPE, SELL_QUARTERLY: "0" }, { ...STRIPE, SELL_QUARTERLY: "" }]) {
      const r = await call("/billing/subscribe", { token: a.token, body: { interval: "quarterly", consent: true }, env });
      expect(r.status).toBe(400);
      expect(r.data.reason).toBe("not_on_sale");
    }
    expect(sent).toHaveLength(0);
  });

  it("on: all four plans are offered and a quarterly checkout starts", async () => {
    const a = await signedInAccount();
    const sent = stubStripe();
    const o = (await call("/billing/offers", { token: a.token, env: QUARTERLY })).data;
    expect(o.plans.map((p: any) => p.id)).toEqual(["student_monthly", "student_quarterly", "standard_monthly", "standard_quarterly"]);
    expect(o.plans.map((p: any) => p.price_label)).toEqual(["$29", "$69", "$49", "$119"]);
    expect(o.plans[1]).toMatchObject({ tier: "student", interval: "quarterly", months: 3, interviews: 9, packages: 100 });
    expect(o.plans[3]).toMatchObject({ tier: "standard", interval: "quarterly", packages: 150 });
    const r = await call("/billing/subscribe", { token: a.token, body: { interval: "quarterly", consent: true }, env: QUARTERLY });
    expect(r.status).toBe(200);
    expect(r.data.plan).toBe("standard_quarterly");
    expect(sent[0]!.form["line_items[0][price]"]).toBe("price_standard_q");
    expect(sent[0]!.form["custom_text[submit][message]"]).toContain("$119 every 3 months. Renews automatically until you cancel.");
  });

  it("off: a subscription already on a quarterly plan still renews, reads and cancels correctly", async () => {
    const a = await signedInAccount();
    const sub = `sub_q_${a.id}`;
    const end = now() + 90 * DAY_SECONDS;
    await deliver(sessionCompleted(a.id, sub, "student_quarterly"));
    await deliver(invoicePaid(a.id, sub, "student_quarterly", now(), end));
    expect(await usage(a.token)).toMatchObject({ tier: "student_quarterly", pass_until: end, interviews_left: 9, packages_left: 100 });
    // The next period is paid: refilled, and the end moves out, all with the switch off.
    const next = end + 90 * DAY_SECONDS;
    await env.DB.prepare("UPDATE users SET pass_packages = 5 WHERE user = ?").bind(a.id).run();
    await deliver(invoicePaid(a.id, sub, "student_quarterly", end, next));
    expect(await usage(a.token)).toMatchObject({ tier: "student_quarterly", pass_until: next, packages_left: 100 });
    const o = await offers(a.token);
    expect(o.subscription).toMatchObject({ plan: "student_quarterly", tier: "student", interval: "quarterly", price_label: "$69" });
    expect(o.plans.map((p: any) => p.id)).toEqual(["student_monthly", "standard_monthly"]);
    // One running plan per account still holds.
    expect((await subscribe(a.token, { interval: "monthly", consent: true })).data.reason).toBe("already_subscribed");
  });
});

describe("checkout picks the price on the server", () => {
  it("needs the renewal consent and a real interval; Stripe is not called otherwise", async () => {
    const a = await signedInAccount();
    const sent = stubStripe();
    expect((await subscribe(a.token, { interval: "monthly" })).data.reason).toBe("consent_required");
    expect((await subscribe(a.token, { interval: "monthly", consent: "yes" })).data.reason).toBe("consent_required");
    expect((await subscribe(a.token, { interval: "weekly", consent: true })).data.reason).toBe("bad_interval");
    expect(sent).toHaveLength(0);
  });

  it("an anonymous account must sign in first", async () => {
    const a = await newAccount();
    const r = await subscribe(a.token, { interval: "monthly", consent: true });
    expect(r.status).toBe(401);
    expect(r.data.reason).toBe("sign_in_required");
  });

  it("standard for everyone without a student check, whatever the client asks for", async () => {
    const a = await signedInAccount();
    const sent = stubStripe();
    const r = await subscribe(a.token, { interval: "monthly", consent: true, plan: "student_monthly", tier: "student" });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_sub_1", plan: "standard_monthly" });
    const f = sent[0]!.form;
    expect(f).toMatchObject({
      mode: "subscription", "line_items[0][price]": "price_standard_m", "line_items[0][quantity]": "1",
      client_reference_id: a.id, customer_email: a.email,
      "metadata[kind]": "subscription", "metadata[plan]": "standard_monthly",
      "subscription_data[metadata][user]": a.id, "subscription_data[metadata][plan]": "standard_monthly",
    });
    expect(Number(f["subscription_data[metadata][consent_at]"])).toBeGreaterThan(now() - 60);
    // The renewal terms are on Stripe's page too, next to its button.
    expect(f["custom_text[submit][message]"]).toBe(renewalTerms("standard_monthly"));
    expect(f["custom_text[submit][message]"]).toContain("$49 every month. Renews automatically until you cancel.");
  });

  it("the student price for 12 months after the check, and an older check's graduation month + 24", async () => {
    for (const [grad, ago] of [["", 0], ["", 11], [monthFromNow(-24), 30]] as const) {
      const a = await signedInAccount();
      await makeStudent(a.id, grad, ago);
      const sent = stubStripe();
      const r = await subscribe(a.token, { interval: "monthly", consent: true });
      expect(r.data.plan, grad).toBe("student_monthly");
      expect(sent[0]!.form["line_items[0][price]"]).toBe("price_student_m");
      vi.restoreAllMocks();
    }
  });

  it("standard again once the check's 12 months (or an older check's 24 after graduation) have passed", async () => {
    for (const [grad, ago] of [["", 14], [monthFromNow(-25), 30]] as const) {
      const a = await signedInAccount();
      await makeStudent(a.id, grad, ago);
      stubStripe();
      expect((await offers(a.token)).price_tier, `${grad}/${ago}`).toBe("standard");
      expect((await subscribe(a.token, { interval: "monthly", consent: true })).data.plan).toBe("standard_monthly");
      vi.restoreAllMocks();
    }
  });

  it("one running plan per account; a Stripe failure is a clean 502", async () => {
    const a = await signedInAccount();
    await deliver(sessionCompleted(a.id, `sub_one_${a.id}`, "standard_monthly"));
    stubStripe();
    const r = await subscribe(a.token, { interval: "monthly", consent: true });
    expect(r.status).toBe(409);
    expect(r.data.reason).toBe("already_subscribed");
    vi.restoreAllMocks();
    const b = await signedInAccount();
    stubStripe({ status: 500 });
    const failed = await subscribe(b.token, { interval: "monthly", consent: true });
    expect(failed.status).toBe(502);
    expect(failed.data).toEqual({ error: "could not start checkout" });
  });
});

describe("webhook: entitlement follows the paid period", () => {
  it("a paid first invoice starts the plan until its period end, once", async () => {
    const a = await signedInAccount();
    const sub = `sub_a_${a.id}`;
    const end = now() + 30 * DAY_SECONDS;
    await makeStudent(a.id);
    await deliver(sessionCompleted(a.id, sub, "student_monthly"));
    expect((await usage(a.token)).tier).toBe("free");              // nothing until the invoice is paid
    const paid = invoicePaid(a.id, sub, "student_monthly", now(), end);
    expect((await deliver(paid)).status).toBe(200);
    const u = await usage(a.token);
    expect(u).toMatchObject({ tier: "student_monthly", pass_until: end, interviews_left: 3, packages_left: 40 });
    expect(u.subscription).toMatchObject({ plan: "student_monthly", renews: true, renews_at: end, cancel_at_period_end: false });
    await deliver(paid);                                             // redelivered: no second grant
    await deliver({ ...paid, id: evtId() });
    expect((await usage(a.token)).interviews_left).toBe(3);
    // The consent time from checkout is kept on the subscription.
    const row = await env.DB.prepare("SELECT consent_at FROM subscriptions WHERE id = ?").bind(sub).first<{ consent_at: number }>();
    expect(row!.consent_at).toBeGreaterThan(0);
  });

  it("each renewal refills the allowances; a late older invoice changes nothing", async () => {
    const a = await signedInAccount();
    const sub = `sub_b_${a.id}`;
    const t = now();
    await deliver(invoicePaid(a.id, sub, "standard_monthly", t, t + 30 * DAY_SECONDS, `in_first_${a.id}`));
    await env.DB.prepare("UPDATE users SET pass_seconds = 0, pass_packages = 2 WHERE user = ?").bind(a.id).run();
    const next = t + 61 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, "standard_monthly", t + 30 * DAY_SECONDS, next));
    expect(await usage(a.token)).toMatchObject({ tier: "standard_monthly", pass_until: next, interviews_left: 3, packages_left: 60 });
    await env.DB.prepare("UPDATE users SET pass_packages = 7 WHERE user = ?").bind(a.id).run();
    await deliver(invoicePaid(a.id, sub, "standard_monthly", t - 30 * DAY_SECONDS, t + 30 * DAY_SECONDS));
    expect(await usage(a.token)).toMatchObject({ pass_until: next, packages_left: 7 });
  });

  it("reads Stripe's 2025 invoice shape: subscription under parent, price under pricing", async () => {
    const a = await signedInAccount();
    const sub = `sub_c_${a.id}`;
    await deliver(sessionCompleted(a.id, sub, "student_quarterly"));
    const end = now() + 90 * DAY_SECONDS;
    await deliver(invoicePaidNewShape(sub, "price_student_q", now(), end));
    expect(await usage(a.token)).toMatchObject({ tier: "student_quarterly", pass_until: end, interviews_left: 9 });
  });

  it("someone still on a one-time pass keeps what is left of it", async () => {
    const a = await signedInAccount();
    const passEnd = now() + 50 * DAY_SECONDS;
    await setPass(env.DB, a.id, "pass90", passEnd, 2 * INTERVIEW_SECONDS, 40);
    const end = now() + 30 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, `sub_d_${a.id}`, "standard_monthly", now(), end));
    expect(await usage(a.token)).toMatchObject({ tier: "standard_monthly", pass_until: passEnd,
                                                 interviews_left: 2 + 3, packages_left: 40 + 60 });
  });

  it("a failed renewal is shown, and access still ends with the paid period", async () => {
    const a = await signedInAccount();
    const sub = `sub_e_${a.id}`;
    const end = now() + 5 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, "standard_monthly", now() - 25 * DAY_SECONDS, end));
    await deliver({ id: evtId(), type: "invoice.payment_failed", created: now(),
                    data: { object: { id: "in_failed", subscription: sub, lines: { data: [] },
                                      subscription_details: { metadata: { user: a.id, plan: "standard_monthly" } } } } });
    const u = await usage(a.token);
    expect(u.pass_until).toBe(end);
    expect(u.subscription).toMatchObject({ status: "past_due", payment_failed: true });
    // A retry that succeeds clears it and starts the next period.
    await deliver(invoicePaid(a.id, sub, "standard_monthly", end, end + 30 * DAY_SECONDS));
    expect((await usage(a.token)).subscription).toMatchObject({ status: "active", payment_failed: false });
  });

  it("cancel at period end keeps access to the end; deletion ends it; an older event is ignored", async () => {
    const a = await signedInAccount();
    const sub = `sub_f_${a.id}`;
    const end = now() + 20 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, "student_monthly", now() - 10 * DAY_SECONDS, end));
    await deliver(subEvent("customer.subscription.updated", a.id, sub, "student_monthly",
                           { cancel_at_period_end: true, current_period_end: end }));
    let u = await usage(a.token);
    expect(u.tier).toBe("student_monthly");
    expect(u.subscription).toMatchObject({ renews: false, renews_at: null, ends_at: end, cancel_at_period_end: true });
    // An update that Stripe made earlier but delivered late does not undo the cancellation.
    await deliver(subEvent("customer.subscription.updated", a.id, sub, "student_monthly",
                           { cancel_at_period_end: false, current_period_end: end }, now() - 3600));
    expect((await usage(a.token)).subscription.cancel_at_period_end).toBe(true);
    // Newer API versions record a portal cancellation as cancel_at instead.
    await deliver(subEvent("customer.subscription.updated", a.id, sub, "student_monthly",
                           { cancel_at_period_end: false, cancel_at: end, current_period_end: undefined,
                             items: { data: [{ current_period_end: end, price: { id: "price_student_m" } }] } }));
    expect((await usage(a.token)).subscription).toMatchObject({ cancel_at_period_end: true, ends_at: end });
    await deliver(subEvent("customer.subscription.deleted", a.id, sub, "student_monthly", { status: "canceled" }));
    u = await usage(a.token);
    expect(u.tier).toBe("free");
    expect(u.subscription).toBeNull();
  });

  it("an event for an unknown subscription with no account is acknowledged and changes nothing", async () => {
    const r = await deliver(invoicePaidNewShape("sub_nobody", "price_unknown", now(), now() + DAY_SECONDS));
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ received: true });
  });
});

describe("cancel, resume and the billing portal", () => {
  it("one call cancels renewal on Stripe; another resumes it", async () => {
    const a = await signedInAccount();
    const sub = `sub_g_${a.id}`;
    const end = now() + 30 * DAY_SECONDS;
    await deliver(sessionCompleted(a.id, sub, "standard_quarterly"));
    await deliver(invoicePaid(a.id, sub, "standard_quarterly", now(), end));
    const stripeSub = (form: Record<string, string>) => ({
      id: sub, object: "subscription", customer: `cus_${a.id}`, status: "active", metadata: { user: a.id, plan: "standard_quarterly" },
      cancel_at_period_end: form.cancel_at_period_end === "true", current_period_end: end });
    const sent = stubStripe({ subscription: stripeSub });
    const c = await call("/billing/subscription/cancel", { token: a.token, method: "POST", env: STRIPE });
    expect(c.status).toBe(200);
    expect(sent[0]).toMatchObject({ url: `${STRIPE_API}/subscriptions/${sub}`, method: "POST", form: { cancel_at_period_end: "true" } });
    expect(c.data.subscription).toMatchObject({ renews: false, ends_at: end });
    expect((await usage(a.token)).tier).toBe("standard_quarterly");    // still theirs until the end
    const r = await call("/billing/subscription/resume", { token: a.token, method: "POST", env: STRIPE });
    expect(sent[1]!.form).toEqual({ cancel_at_period_end: "false" });
    expect(r.data.subscription).toMatchObject({ renews: true, renews_at: end });
    const p = await call("/billing/portal", { token: a.token, method: "POST", env: STRIPE });
    expect(p.data).toEqual({ url: "https://billing.stripe.com/p/session/test_1" });
    expect(sent[2]!.form).toMatchObject({ customer: `cus_${a.id}`, return_url: "https://sponsorjobs.ai/paid?checkout=portal" });
  });

  it("without a plan there is nothing to cancel", async () => {
    const a = await signedInAccount();
    const sent = stubStripe();
    for (const path of ["/billing/subscription/cancel", "/billing/subscription/resume", "/billing/portal"]) {
      const r = await call(path, { token: a.token, method: "POST", env: STRIPE });
      expect(r.status, path).toBe(404);
      expect(r.data.reason, path).toBe("no_subscription");
    }
    expect(sent).toHaveLength(0);
  });
});

describe("the renewal reminder", () => {
  const upcoming = (user: string, sub: string, renewAt: number) => ({
    id: evtId(), type: "invoice.upcoming", created: now(),
    data: { object: { object: "invoice", subscription: sub, amount_due: 4900,
                      subscription_details: { metadata: { user, plan: "standard_monthly" } },
                      lines: { data: [{ period: { start: renewAt, end: renewAt + 30 * DAY_SECONDS } }] } } } });

  it("e-mails the price, the date and how to cancel, once per period", async () => {
    const a = await signedInAccount();
    const sub = `sub_h_${a.id}`;
    const renewAt = now() + 3 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, "standard_monthly", now() - 27 * DAY_SECONDS, renewAt));
    const sent = stubStripe();
    await deliver(upcoming(a.id, sub, renewAt));
    await deliver(upcoming(a.id, sub, renewAt));
    const mails = sent.filter((s) => s.url === RESEND_API);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.json.to).toEqual([a.email]);
    expect(mails[0]!.json.subject).toContain("renews on");
    expect(mails[0]!.json.text).toContain("$49");
    expect(mails[0]!.json.text).toContain("Manage plan");
  });

  it("a student price whose school check has run out by the renewal moves to Standard first, and says so", async () => {
    const a = await signedInAccount();
    const sub = `sub_st_${a.id}`;
    const renewAt = now() + 3 * DAY_SECONDS;
    await makeStudent(a.id, "", 2);
    await deliver(sessionCompleted(a.id, sub, "student_monthly"));
    await deliver(invoicePaid(a.id, sub, "student_monthly", now() - 27 * DAY_SECONDS, renewAt));
    // The check then runs out (13 months old) before the renewal.
    await env.DB.prepare("UPDATE student_verifications SET verified_at = ? WHERE user = ?").bind(now() - 13 * 31 * 86400, a.id).run();
    const sent = stubStripe({ subscription: (form) => ({ id: sub, object: "subscription", customer: `cus_${a.id}`,
      status: "active", cancel_at_period_end: false, current_period_end: renewAt,
      items: { data: [{ id: "si_1", price: { id: form["items[0][price]"] || "price_student_m" } }] },
      metadata: { user: a.id, plan: form["metadata[plan]"] || "student_monthly" } }) });
    await deliver({ ...upcoming(a.id, sub, renewAt),
                    data: { object: { object: "invoice", subscription: sub, amount_due: 2900,
                                      subscription_details: { metadata: { user: a.id, plan: "student_monthly" } },
                                      lines: { data: [{ period: { start: renewAt, end: renewAt + 30 * DAY_SECONDS } }] } } } });
    const update = sent.find((x) => x.method === "POST" && x.url.startsWith(`${STRIPE_API}/subscriptions/`));
    expect(update!.form).toMatchObject({ "items[0][price]": "price_standard_m", "metadata[plan]": "standard_monthly",
                                         proration_behavior: "none" });
    const mail = sent.find((x) => x.url === RESEND_API)!;
    expect(mail.json.text).toContain(STUDENT_ENDED_LINE);
    expect(mail.json.text).toContain("$49");
    expect(mail.json.text).toContain("Standard plan");
    const row = await env.DB.prepare("SELECT plan FROM subscriptions WHERE id = ?").bind(sub).first<{ plan: string }>();
    expect(row!.plan).toBe("standard_monthly");
  });

  it("a student check that still holds at the renewal keeps the student price, with no call to Stripe", async () => {
    const a = await signedInAccount();
    await makeStudent(a.id, "", 2);
    const sub = `sub_sk_${a.id}`;
    const renewAt = now() + 3 * DAY_SECONDS;
    await deliver(sessionCompleted(a.id, sub, "student_monthly"));
    await deliver(invoicePaid(a.id, sub, "student_monthly", now() - 27 * DAY_SECONDS, renewAt));
    const sent = stubStripe();
    await deliver({ ...upcoming(a.id, sub, renewAt),
                    data: { object: { object: "invoice", subscription: sub, amount_due: 2900,
                                      subscription_details: { metadata: { user: a.id, plan: "student_monthly" } },
                                      lines: { data: [{ period: { start: renewAt, end: renewAt + 30 * DAY_SECONDS } }] } } } });
    expect(sent.filter((x) => x.url.startsWith(STRIPE_API))).toHaveLength(0);
    expect(sent.find((x) => x.url === RESEND_API)!.json.text).toContain("$29");
  });

  it("a paid student period whose check runs out by its end is kept, and the next one is Standard", async () => {
    const a = await signedInAccount();
    await makeStudent(a.id, "", 13);
    const sub = `sub_sp_${a.id}`;
    const end = now() + 30 * DAY_SECONDS;
    await deliver(sessionCompleted(a.id, sub, "student_monthly"));
    const sent = stubStripe({ subscription: (form) => ({ id: sub, object: "subscription", customer: `cus_${a.id}`,
      status: "active", cancel_at_period_end: false, current_period_end: end,
      items: { data: [{ id: "si_1", price: { id: form["items[0][price]"] || "price_student_m" } }] },
      metadata: { user: a.id, plan: form["metadata[plan]"] || "student_monthly" } }) });
    expect((await deliver(invoicePaid(a.id, sub, "student_monthly", now(), end))).status).toBe(200);
    expect((await usage(a.token)).tier).toBe("student_monthly");          // this period was paid at that price
    const update = sent.find((x) => x.method === "POST" && x.url.startsWith(`${STRIPE_API}/subscriptions/`));
    expect(update!.form["items[0][price]"]).toBe("price_standard_m");
  });

  it("is not sent for a plan that is set to end", async () => {
    const a = await signedInAccount();
    const sub = `sub_i_${a.id}`;
    const renewAt = now() + 3 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, "standard_monthly", now() - 27 * DAY_SECONDS, renewAt));
    await deliver(subEvent("customer.subscription.updated", a.id, sub, "standard_monthly",
                           { cancel_at_period_end: true, current_period_end: renewAt }));
    const sent = stubStripe();
    await deliver(upcoming(a.id, sub, renewAt));
    expect(sent.filter((s) => s.url === RESEND_API)).toHaveLength(0);
  });
});

describe("switching between Student and Standard", () => {
  /** A running monthly plan, and a Stripe stub that answers GET and POST /subscriptions/<id>. */
  async function onPlan(plan: "student_monthly" | "standard_monthly", o: { status?: number; preview?: unknown } = {}) {
    const a = await signedInAccount();
    const sub = `sub_sw_${a.id}`;
    const end = now() + 20 * DAY_SECONDS;
    if (plan === "student_monthly") await makeStudent(a.id);
    await deliver(sessionCompleted(a.id, sub, plan));
    await deliver(invoicePaid(a.id, sub, plan, now() - 10 * DAY_SECONDS, end));
    const stripeSub = (form: Record<string, string>) => {
      const price = form["items[0][price]"] || (plan === "student_monthly" ? "price_student_m" : "price_standard_m");
      return { id: sub, object: "subscription", customer: `cus_${a.id}`, status: "active",
               metadata: { user: a.id, plan: form["metadata[plan]"] || plan }, cancel_at_period_end: false,
               items: { data: [{ id: `si_${a.id}`, current_period_end: end, price: { id: price } }] } };
    };
    const sent = stubStripe({ subscription: stripeSub, status: o.status, preview: o.preview });
    return { a, sub, end, sent };
  }
  const sw = (token: string, tier: string) =>
    call("/billing/subscription/switch", { token, method: "POST", body: { tier }, env: STRIPE });

  it("Student to Standard charges the difference now and adds the extra applications to this month", async () => {
    const { a, sub, end, sent } = await onPlan("student_monthly");
    await env.DB.prepare("UPDATE users SET pass_packages = 30 WHERE user = ?").bind(a.id).run();   // 10 used
    const r = await sw(a.token, "standard");
    expect(r.status).toBe(200);
    expect(sent[0]).toMatchObject({ url: `${STRIPE_API}/subscriptions/${sub}`, method: "GET" });
    expect(sent[1]).toMatchObject({ url: `${STRIPE_API}/subscriptions/${sub}`, method: "POST" });
    expect(sent[1]!.form).toMatchObject({ "items[0][id]": `si_${a.id}`, "items[0][price]": "price_standard_m",
                                          "metadata[plan]": "standard_monthly", proration_behavior: "always_invoice",
                                          payment_behavior: "error_if_incomplete" });
    expect(r.data.subscription).toMatchObject({ plan: "standard_monthly", tier: "standard", renews_at: end });
    // A third of the period has gone: two thirds of the extra 20 applications (the prorated share).
    expect(await usage(a.token)).toMatchObject({ tier: "standard_monthly", packages_left: 30 + 13, interviews_left: 3 });
  });

  it("an upgrade adds the extra allowance in proportion to the period left, from Stripe's own period", async () => {
    const { a } = await onPlan("student_monthly");
    await env.DB.prepare("UPDATE users SET pass_packages = 40 WHERE user = ?").bind(a.id).run();
    // Stripe says the period started 27 of 30 days ago: a tenth is left, so a tenth of 20 is added.
    const end = now() + 3 * DAY_SECONDS;
    stubStripe({ subscription: (form: Record<string, string>) => ({
      id: `sub_sw_${a.id}`, object: "subscription", customer: `cus_${a.id}`, status: "active", cancel_at_period_end: false,
      metadata: { user: a.id, plan: form["metadata[plan]"] || "student_monthly" },
      items: { data: [{ id: `si_${a.id}`, current_period_start: end - 30 * DAY_SECONDS, current_period_end: end,
                        price: { id: form["items[0][price]"] || "price_student_m" } }] } }) });
    expect((await sw(a.token, "standard")).status).toBe(200);
    expect(await usage(a.token)).toMatchObject({ tier: "standard_monthly", packages_left: 42 });
  });

  it("Standard to Student needs a school email check, then changes the price from the next renewal", async () => {
    const { a, sent } = await onPlan("standard_monthly");
    const no = await sw(a.token, "student");
    expect(no.status).toBe(403);
    expect(no.data.reason).toBe("student_required");
    expect(sent).toHaveLength(0);
    await makeStudent(a.id);
    const r = await sw(a.token, "student");
    expect(r.status).toBe(200);
    expect(sent[1]!.form).toMatchObject({ "items[0][price]": "price_student_m", "metadata[plan]": "student_monthly",
                                          proration_behavior: "none" });
    expect(sent[1]!.form.payment_behavior).toBeUndefined();
    // Still Standard until the renewal (paid for), Student from then.
    expect(r.data.subscription).toMatchObject({ plan: "standard_monthly", tier: "standard",
                                                next_plan: "student_monthly", next_tier: "student" });
    // This month keeps what was paid for: still Standard's 60 applications.
    expect(await usage(a.token)).toMatchObject({ packages_left: 60 });
  });

  it("refuses the same plan, a plan set to end, and a bad tier; a declined card changes nothing", async () => {
    const { a, sub, sent } = await onPlan("student_monthly", { status: 402 });
    expect((await sw(a.token, "student")).data.reason).toBe("same_plan");
    expect((await sw(a.token, "gold")).data.reason).toBe("bad_tier");
    const d = await sw(a.token, "standard");
    expect(d.status).toBe(402);
    expect(d.data).toEqual({ error: "your card was declined", reason: "payment_failed" });
    expect(await usage(a.token)).toMatchObject({ tier: "student_monthly", packages_left: 40 });
    await env.DB.prepare("UPDATE subscriptions SET cancel_at_period_end = 1 WHERE id = ?").bind(sub).run();
    const c = await sw(a.token, "standard");
    expect(c.status).toBe(409);
    expect(c.data.reason).toBe("canceling");
    expect(sent.length).toBe(1);                 // only the declined attempt reached Stripe
  });

  it("a preview of Student to Standard gives Stripe's prorated amount and changes nothing", async () => {
    const preview = { amount_due: 4233, currency: "usd", lines: { data: [
      { amount: -1933, parent: { subscription_item_details: { proration: true } } },
      { amount: 3266, parent: { subscription_item_details: { proration: true } } },
      { amount: 4900, parent: { subscription_item_details: { proration: false } } }] } };
    const { a, sub, sent } = await onPlan("student_monthly", { preview });
    const r = await call("/billing/subscription/switch", { token: a.token, method: "POST", body: { tier: "standard", preview: true }, env: STRIPE });
    expect(r.status).toBe(200);
    expect(r.data.preview).toMatchObject({ amount_due: 1333, currency: "usd" });
    const pd = r.data.preview.proration_date;
    expect(sent[1]).toMatchObject({ url: `${STRIPE_API}/invoices/create_preview`, method: "POST" });
    expect(sent[1]!.form).toMatchObject({ subscription: sub, "subscription_details[items][0][price]": "price_standard_m",
                                          "subscription_details[proration_behavior]": "always_invoice",
                                          "subscription_details[proration_date]": String(pd) });
    expect(await usage(a.token)).toMatchObject({ tier: "student_monthly", packages_left: 40 });
    // The switch passes the previewed proration date back, so Stripe charges the amount shown.
    await call("/billing/subscription/switch", { token: a.token, method: "POST", body: { tier: "standard", proration_date: pd }, env: STRIPE });
    expect(sent[3]!.form).toMatchObject({ proration_date: String(pd), proration_behavior: "always_invoice" });
  });

  // The confirm pop-up (2026-12-16) shows Stripe's own lines: the new plan for the rest of the
  // period, the credit for the old plan's unused time, the next renewal, and the card on file.
  describe("the preview's lines for the confirm pop-up", () => {
    const pv = (token: string, tier = "standard") =>
      call("/billing/subscription/switch", { token, method: "POST", body: { tier, preview: true }, env: STRIPE });
    /** A Student plan whose GET /subscriptions/<id> also carries the expanded card fields `extra`. */
    async function withCard(extra: Record<string, unknown>, preview: unknown) {
      const { a, sub, end, sent } = await onPlan("student_monthly", { preview });
      vi.restoreAllMocks();
      const base = { id: sub, object: "subscription", customer: `cus_${a.id}`, status: "active", cancel_at_period_end: false,
                     metadata: { user: a.id, plan: "student_monthly" },
                     items: { data: [{ id: `si_${a.id}`, current_period_end: end, price: { id: "price_student_m" } }] } };
      const sent2 = stubStripe({ subscription: () => ({ ...base, ...extra }), preview });
      return { a, sub, end, sent: sent2, before: sent };
    }
    const start = now() - 5, end0 = now() + 20 * DAY_SECONDS;
    // The 2025+ shape: proration under parent.subscription_item_details.
    const NEW_SHAPE = { amount_due: 1333, currency: "usd", lines: { data: [
      { amount: -1933, description: "Unused time on Student", period: { start, end: end0 },
        parent: { subscription_item_details: { proration: true } } },
      { amount: 3266, description: "Remaining time on Standard", period: { start, end: end0 },
        parent: { subscription_item_details: { proration: true } } }] } };

    it("gives the remaining and unused lines with their periods, the next price and date, and the subscription's card", async () => {
      const { a, sub, end, sent } = await withCard(
        { default_payment_method: { id: "pm_1", object: "payment_method", type: "card", card: { brand: "visa", last4: "4242" } } },
        NEW_SHAPE);
      const r = await pv(a.token);
      expect(r.status).toBe(200);
      expect(r.data.preview).toMatchObject({
        amount_due: 1333, currency: "usd", keep: false, plan: "standard_monthly", from_plan: "student_monthly",
        remaining: { plan: "standard_monthly", amount: 3266, period_start: start, period_end: end0 },
        unused: { plan: "student_monthly", amount: -1933, period_start: start, period_end: end0 },
        next_amount: 4900, next_date: end, card: { brand: "visa", last4: "4242" },
      });
      expect(Number.isInteger(r.data.preview.proration_date)).toBe(true);
      // The card comes from the same GET that names the item, with the card fields expanded.
      expect(sent[0]!.method).toBe("GET");
      const u = new URL(sent[0]!.url);
      expect(u.pathname).toBe(`/v1/subscriptions/${sub}`);
      expect(u.searchParams.getAll("expand[]")).toEqual(["default_payment_method", "default_source",
        "customer.invoice_settings.default_payment_method", "customer.default_source"]);
      expect(sent[1]!.url).toBe(`${STRIPE_API}/invoices/create_preview`);
      expect(sent).toHaveLength(2);                 // nothing is changed or charged
    });

    it("falls back to the customer's default card, then to an old card source; the older line shape works", async () => {
      const OLD_SHAPE = { amount_due: 1333, currency: "usd", lines: { data: [
        { amount: 3266, proration: true, period: { start, end: end0 } },
        { amount: -1933, proration: true, period: { start, end: end0 } },
        { amount: 4900, proration: false, period: { start: end0, end: end0 + 30 * DAY_SECONDS } }] } };
      const c = await withCard({ default_payment_method: "pm_not_expanded",
        customer: { id: "cus_x", invoice_settings: { default_payment_method: { type: "card", card: { brand: "mastercard", last4: "4444" } } } } },
        OLD_SHAPE);
      const r = await pv(c.a.token);
      expect(r.data.preview).toMatchObject({ amount_due: 1333, card: { brand: "mastercard", last4: "4444" },
        remaining: { amount: 3266 }, unused: { amount: -1933 } });
      const s = await withCard({ customer: { id: "cus_y", default_source: { id: "card_1", object: "card", brand: "Visa", last4: "1881" } } }, OLD_SHAPE);
      expect((await pv(s.a.token)).data.preview.card).toEqual({ brand: "Visa", last4: "1881" });
    });

    it("no card on file: card is null (the pop-up hides the row); no proration lines: both lines are null", async () => {
      const { a } = await withCard({ default_payment_method: { type: "us_bank_account", us_bank_account: { last4: "6789" } } },
                                   { amount_due: 0, currency: "usd", lines: { data: [] } });
      const r = await pv(a.token);
      expect(r.data.preview).toMatchObject({ amount_due: 0, card: null, remaining: null, unused: null, next_amount: 4900 });
    });

    it("a move down previews free without asking Stripe, with the next price and date", async () => {
      const { a, end, sent } = await onPlan("standard_monthly");
      await makeStudent(a.id);
      const r = await pv(a.token, "student");
      expect(r.data.preview).toMatchObject({ amount_due: 0, keep: false, plan: "student_monthly", from_plan: "standard_monthly",
                                             remaining: null, unused: null, card: null, next_amount: 2900, next_date: end });
      expect(sent).toHaveLength(0);
    });
  });

  it("without a plan there is nothing to switch", async () => {
    const a = await signedInAccount();
    stubStripe();
    expect((await sw(a.token, "standard")).status).toBe(404);
  });
});

describe("plan changes and renewals (security batch 4)", () => {
  const stripeSubOf = (user: string, sub: string, plan: string, end: number) => (form: Record<string, string>) => {
    const price = form["items[0][price]"] || (plan.startsWith("student") ? "price_student_m" : "price_standard_m");
    return { id: sub, object: "subscription", customer: `cus_${user}`, status: "active",
             metadata: { user, plan: form["metadata[plan]"] || plan },
             cancel_at_period_end: form.cancel_at_period_end === "true",
             items: { data: [{ id: `si_${user}`, current_period_end: end, price: { id: price } }] } };
  };
  const sw = (token: string, tier: string, e: Partial<Env> = STRIPE) =>
    call("/billing/subscription/switch", { token, method: "POST", body: { tier }, env: e });

  it("#24 test mode: an account taken off STRIPE_TEST_ACCOUNTS gets no renewal and cannot switch, resume or open the portal", async () => {
    const TEST: Partial<Env> = { ...STRIPE, STRIPE_SECRET_KEY: "", STRIPE_TEST_SECRET_KEY: "sk_test_not_real" };
    const a = await signedInAccount();
    const listed = { ...TEST, STRIPE_TEST_ACCOUNTS: a.id };
    const deliverWith = async (e: Partial<Env>, event: unknown) => {
      const raw = JSON.stringify(event);
      return call("/billing/webhook", { method: "POST", rawBody: raw, env: e,
                                        headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
    };
    const sub = `sub_t_${a.id}`;
    const end = now() + 30 * DAY_SECONDS;
    await deliverWith(listed, sessionCompleted(a.id, sub, "standard_monthly"));
    await deliverWith(listed, invoicePaid(a.id, sub, "standard_monthly", now(), end));
    expect((await usage(a.token)).tier).toBe("standard_monthly");
    // Taken off the list: the next renewal is not granted.
    const unlisted = { ...TEST, STRIPE_TEST_ACCOUNTS: "acct_someone_else" };
    const next = end + 30 * DAY_SECONDS;
    expect((await deliverWith(unlisted, invoicePaid(a.id, sub, "standard_monthly", end, next))).status).toBe(200);
    const u = await env.DB.prepare("SELECT pass_until FROM users WHERE user = ?").bind(a.id).first<{ pass_until: number }>();
    expect(u!.pass_until).toBe(end);
    const sent = stubStripe({ subscription: stripeSubOf(a.id, sub, "standard_monthly", end) });
    for (const path of ["/billing/subscription/switch", "/billing/subscription/resume", "/billing/portal"]) {
      const r = await call(path, { token: a.token, method: "POST", body: { tier: "pro" }, env: unlisted });
      expect(r.status, path).toBe(503);
    }
    expect(sent).toHaveLength(0);
  });

  it("#25 a move down to Student needs the school check to still hold at the renewal that first charges it", async () => {
    const a = await signedInAccount();
    const sub = `sub_s25_${a.id}`;
    const end = now() + 20 * DAY_SECONDS;
    await deliver(sessionCompleted(a.id, sub, "standard_monthly"));
    await deliver(invoicePaid(a.id, sub, "standard_monthly", now() - 10 * DAY_SECONDS, end));
    // A check 11.8 months old: valid today, run out by the renewal in 20 days.
    await env.DB.prepare("INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) " +
                         "VALUES(?, 'example.edu', ?, '', ?)").bind(a.id, `h_${a.id}`, now() - 365 * 86400 + 5 * 86400).run();
    expect((await offers(a.token)).student.eligible).toBe(true);
    const sent = stubStripe({ subscription: stripeSubOf(a.id, sub, "standard_monthly", end) });
    const r = await sw(a.token, "student");
    expect(r.status).toBe(403);
    expect(r.data.reason).toBe("student_required");
    expect(sent).toHaveLength(0);
  });

  it("#32 a past_due plan cannot be moved up, and a proration-only invoice grants no fresh period", async () => {
    const a = await signedInAccount();
    const sub = `sub_s32_${a.id}`;
    const end = now() + 20 * DAY_SECONDS;
    await makeStudent(a.id);
    await deliver(sessionCompleted(a.id, sub, "student_monthly"));
    await deliver(invoicePaid(a.id, sub, "student_monthly", now() - 10 * DAY_SECONDS, end));
    await env.DB.prepare("UPDATE subscriptions SET status = 'past_due' WHERE id = ?").bind(sub).run();
    const sent = stubStripe({ subscription: stripeSubOf(a.id, sub, "student_monthly", end) });
    const r = await sw(a.token, "standard");
    expect(r.status).toBe(409);
    expect(r.data.reason).toBe("payment_failed");
    expect(sent).toHaveLength(0);
    // Stripe's invoice for an upgrade: only proration lines, the newer ones ending a month later.
    const later = end + 30 * DAY_SECONDS;
    const before = await env.DB.prepare("SELECT plan, pass_until, pass_packages FROM users WHERE user = ?").bind(a.id).first();
    for (const line of [{ proration: true }, { parent: { subscription_item_details: { proration: true } } },
                        { parent: { type: "invoice_item_details", invoice_item_details: { proration: true } } }]) {
      await deliver({ id: evtId(), type: "invoice.paid", created: now(),
                      data: { object: { id: `in_${++seq}`, object: "invoice", subscription: sub, customer: `cus_${a.id}`,
                                        billing_reason: "subscription_update", status: "paid",
                                        subscription_details: { metadata: { user: a.id, plan: "standard_monthly" } },
                                        lines: { data: [{ ...line, amount: 2000, period: { start: now(), end: later },
                                                          price: { id: "price_standard_m" } }] } } } });
    }
    expect(await env.DB.prepare("SELECT plan, pass_until, pass_packages FROM users WHERE user = ?").bind(a.id).first()).toEqual(before);
    const row = await env.DB.prepare("SELECT status, current_period_end FROM subscriptions WHERE id = ?").bind(sub)
      .first<{ status: string; current_period_end: number }>();
    expect(row).toEqual({ status: "past_due", current_period_end: end });
  });

  it("#33 resuming a cancelled student plan re-checks the student price for the renewal it brings back", async () => {
    const a = await signedInAccount();
    const sub = `sub_s33_${a.id}`;
    const end = now() + 3 * DAY_SECONDS;
    await makeStudent(a.id, "", 13);                                   // run out
    await deliver(sessionCompleted(a.id, sub, "student_monthly"));
    await env.DB.prepare("UPDATE subscriptions SET cancel_at_period_end = 1, status = 'active', current_period_end = ? WHERE id = ?")
      .bind(end, sub).run();
    const sent = stubStripe({ subscription: stripeSubOf(a.id, sub, "student_monthly", end) });
    const r = await call("/billing/subscription/resume", { token: a.token, method: "POST", env: STRIPE });
    expect(r.status).toBe(200);
    const moved = sent.filter((x) => x.method === "POST" && x.form["items[0][price]"]);
    expect(moved).toHaveLength(1);
    expect(moved[0]!.form).toMatchObject({ "items[0][price]": "price_standard_m", proration_behavior: "none" });
    const row = await env.DB.prepare("SELECT plan, cancel_at_period_end FROM subscriptions WHERE id = ?").bind(sub)
      .first<{ plan: string; cancel_at_period_end: number }>();
    expect(row).toEqual({ plan: "standard_monthly", cancel_at_period_end: 0 });
  });

  it("#33 a renewal turned back on in the portal re-checks the student price too", async () => {
    const a = await signedInAccount();
    const sub = `sub_s33p_${a.id}`;
    const end = now() + 3 * DAY_SECONDS;
    await makeStudent(a.id, "", 13);
    await deliver(sessionCompleted(a.id, sub, "student_monthly"));
    await deliver(subEvent("customer.subscription.updated", a.id, sub, "student_monthly",
                           { cancel_at_period_end: true, current_period_end: end }, now() - 10));
    const sent = stubStripe({ subscription: stripeSubOf(a.id, sub, "student_monthly", end) });
    await deliver(subEvent("customer.subscription.updated", a.id, sub, "student_monthly",
                           { cancel_at_period_end: false, current_period_end: end }));
    const moved = sent.filter((x) => x.method === "POST" && x.form["items[0][price]"]);
    expect(moved).toHaveLength(1);
    expect(moved[0]!.form["items[0][price]"]).toBe("price_standard_m");
  });
});
