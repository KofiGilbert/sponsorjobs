// Refunds and disputes of a pass, an interview pack or a plan's period take back what the payment
// bought, as far as unspent (src/refunds.ts). Stripe is stubbed; webhooks are signed here.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { signPayload, STRIPE_API } from "../src/billing";
import { DAY_SECONDS, INTERVIEW_SECONDS, PLANS } from "../src/metering";
import { grantPassOnce, holdAvatar, recordAvatarSession, settleAvatar } from "../src/store";
import { call, env, signedInAccount } from "./helpers";

const WHSEC = "whsec_test_not_real";
const STRIPE: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_test_not_real",
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_STANDARD_MONTHLY: "price_standard_m",
  STRIPE_PRICE_PACK_1: "price_pack1",
};
const now = () => Math.floor(Date.now() / 1000);
let seq = 0;

afterEach(() => vi.restoreAllMocks());

async function deliver(event: unknown) {
  const raw = JSON.stringify(event);
  const r = await call("/billing/webhook", { method: "POST", rawBody: raw, env: STRIPE,
                                             headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
  expect(r.status).toBe(200);
}

/** Stripe answering the lookups a refund may make; records each call. */
function stubStripe(o: { sessions?: Record<string, unknown>; invoiceFor?: Record<string, string>; invoices?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    calls.push(`${req.method} ${req.url}`);
    const u = new URL(req.url);
    const path = `${u.origin}${u.pathname}`;
    if (path === `${STRIPE_API}/checkout/sessions`) {
      const sess = o.sessions?.[u.searchParams.get("payment_intent") ?? ""];
      return Response.json({ object: "list", data: sess ? [sess] : [] });
    }
    if (path === `${STRIPE_API}/invoice_payments`) {
      const inv = o.invoiceFor?.[u.searchParams.get("payment[payment_intent]") ?? ""];
      return Response.json({ object: "list", data: inv ? [{ invoice: inv }] : [] });
    }
    if (u.pathname.startsWith("/v1/invoices/")) {
      return Response.json(o.invoices?.[decodeURIComponent(u.pathname.slice("/v1/invoices/".length))] ?? {});
    }
    throw new Error(`unexpected fetch ${req.url}`);
  });
  return calls;
}

const paidCheckout = (user: string, metadata: Record<string, string>, pi: string) => ({
  id: `evt_${++seq}`, type: "checkout.session.completed", created: now(),
  data: { object: { id: `cs_${++seq}`, object: "checkout.session", mode: "payment", payment_status: "paid",
                    client_reference_id: user, metadata, payment_intent: pi } } });
const refunded = (pi: string, amount: number, refundedCents: number) => ({
  id: `evt_${++seq}`, type: "charge.refunded", created: now(),
  data: { object: { id: `ch_${pi}`, object: "charge", payment_intent: pi, amount, amount_refunded: refundedCents } } });
const dispute = (pi: string, type: "charge.dispute.created" | "charge.dispute.closed", status: string) => ({
  id: `evt_${++seq}`, type, created: now(),
  data: { object: { id: `dp_${pi}`, object: "dispute", charge: `ch_${pi}`, payment_intent: pi, amount: 4900, status } } });

const userRow = (id: string) => env.DB.prepare(
  "SELECT plan, pass_until, pass_seconds, pass_packages, credit_seconds FROM users WHERE user = ?").bind(id)
  .first<{ plan: string; pass_until: number; pass_seconds: number; pass_packages: number; credit_seconds: number }>();

describe("a refunded or disputed pass", () => {
  it("a full refund ends the pass and takes its interviews and packages back; a redelivery takes nothing more", async () => {
    const a = await signedInAccount();
    const pi = `pi_pass_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "pass", pass: "pass30" }, pi));
    const before = (await userRow(a.id))!;
    expect(before.plan).toBe("pass30");
    expect(before.pass_until).toBeGreaterThan(now() + 29 * DAY_SECONDS);
    await deliver(refunded(pi, 4900, 4900));
    const after = (await userRow(a.id))!;
    expect(after.pass_until).toBeLessThanOrEqual(now());
    expect(after.pass_seconds).toBe(0);
    expect(after.pass_packages).toBe(0);
    await deliver(refunded(pi, 4900, 4900));
    expect(await userRow(a.id)).toEqual(after);
  });

  it("a partial refund takes the same share; what was already used is not owed back", async () => {
    const a = await signedInAccount();
    const pi = `pi_pass_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "pass", pass: "pass30" }, pi));
    const p = PLANS.pass30!;
    await env.DB.prepare("UPDATE users SET pass_packages = 2 WHERE user = ?").bind(a.id).run();   // most used
    const before = (await userRow(a.id))!;
    await deliver(refunded(pi, 4900, 2450));                                   // half
    const after = (await userRow(a.id))!;
    expect(before.pass_until - after.pass_until).toBe(Math.round((p.days * DAY_SECONDS) / 2));
    expect(after.pass_seconds).toBe(before.pass_seconds - Math.round(p.avatarSecondsIncluded / 2));
    expect(after.pass_packages).toBe(0);                                       // never below zero
  });

  it("a dispute holds the rest while open; won gives it back, lost keeps it taken", async () => {
    const a = await signedInAccount();
    const pi = `pi_pass_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "pass", pass: "pass30" }, pi));
    const before = (await userRow(a.id))!;
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    expect((await userRow(a.id))!.pass_until).toBeLessThanOrEqual(now());
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    expect(await userRow(a.id)).toEqual(before);

    const b = await signedInAccount();
    const pi2 = `pi_pass_${++seq}`;
    await deliver(paidCheckout(b.id, { kind: "pass", pass: "pass30" }, pi2));
    await deliver(dispute(pi2, "charge.dispute.created", "needs_response"));
    const held = (await userRow(b.id))!;
    await deliver(dispute(pi2, "charge.dispute.closed", "lost"));
    expect(await userRow(b.id)).toEqual(held);
  });
});

describe("a refunded interview pack", () => {
  it("takes the pack's seconds back, as far as unspent, and leaves another pack alone", async () => {
    const a = await signedInAccount();
    const pi = `pi_pack_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "credit_pack", pack: "pack_1" }, pi));
    await deliver(paidCheckout(a.id, { kind: "credit_pack", pack: "pack_1" }, `pi_pack_${++seq}`));
    expect((await userRow(a.id))!.credit_seconds).toBe(2 * INTERVIEW_SECONDS);
    await deliver(refunded(pi, 1500, 1500));
    expect((await userRow(a.id))!.credit_seconds).toBe(INTERVIEW_SECONDS);
    await env.DB.prepare("UPDATE users SET credit_seconds = 0 WHERE user = ?").bind(a.id).run();   // all spent
    const pi3 = `pi_pack_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "credit_pack", pack: "pack_1" }, pi3));
    await env.DB.prepare("UPDATE users SET credit_seconds = 60 WHERE user = ?").bind(a.id).run();
    await deliver(refunded(pi3, 1500, 1500));
    expect((await userRow(a.id))!.credit_seconds).toBe(0);
  });

  it("a pack whose checkout event did not name its payment is found through Stripe's checkout session", async () => {
    const a = await signedInAccount();
    const sid = `cs_nopi_${++seq}`;
    await deliver({ id: `evt_${++seq}`, type: "checkout.session.completed", created: now(),
                    data: { object: { id: sid, object: "checkout.session", mode: "payment", payment_status: "paid",
                                      client_reference_id: a.id, metadata: { kind: "credit_pack", pack: "pack_1" } } } });
    expect((await userRow(a.id))!.credit_seconds).toBe(INTERVIEW_SECONDS);
    const pi = `pi_old_${++seq}`;
    stubStripe({ sessions: { [pi]: { id: sid, mode: "payment", client_reference_id: a.id,
                                     metadata: { kind: "credit_pack", pack: "pack_1" } } } });
    await deliver(refunded(pi, 1500, 1500));
    expect((await userRow(a.id))!.credit_seconds).toBe(0);
  });

  it("a payment we granted nothing for takes nothing, even when Stripe names a checkout", async () => {
    const a = await signedInAccount();
    await env.DB.prepare("INSERT OR IGNORE INTO users(user) VALUES(?)").bind(a.id).run();
    await env.DB.prepare("UPDATE users SET credit_seconds = ? WHERE user = ?").bind(INTERVIEW_SECONDS, a.id).run();
    const pi = `pi_never_${++seq}`;
    stubStripe({ sessions: { [pi]: { id: "cs_never", mode: "payment", client_reference_id: a.id,
                                     metadata: { kind: "credit_pack", pack: "pack_1" } } } });
    await deliver(refunded(pi, 1500, 1500));
    expect((await userRow(a.id))!.credit_seconds).toBe(INTERVIEW_SECONDS);
  });
});

describe("a refunded plan period", () => {
  const invoicePaid = (user: string, sub: string, end: number, pi?: string, id = `in_${++seq}`) => ({
    id: `evt_${++seq}`, type: "invoice.paid", created: now(),
    data: { object: { id, object: "invoice", subscription: sub, customer: `cus_${user}`, status: "paid",
                      ...(pi ? { payment_intent: pi } : {}),
                      subscription_details: { metadata: { user, plan: "standard_monthly" } },
                      lines: { data: [{ period: { start: now(), end }, price: { id: "price_standard_m" } }] } } } });

  it("a full refund ends the period now and takes its allowances back", async () => {
    const a = await signedInAccount();
    const end = now() + 30 * DAY_SECONDS;
    const pi = `pi_inv_${++seq}`;
    await deliver(invoicePaid(a.id, `sub_${++seq}`, end, pi));
    expect((await userRow(a.id))!.pass_until).toBe(end);
    await deliver(refunded(pi, 4900, 4900));
    const after = (await userRow(a.id))!;
    expect(after.pass_until).toBeLessThanOrEqual(now());
    expect(after.pass_packages).toBe(0);
    expect(after.pass_seconds).toBe(0);
  });

  it("an invoice that did not name its payment is found through Stripe's invoice payments", async () => {
    const a = await signedInAccount();
    const end = now() + 30 * DAY_SECONDS;
    const sub = `sub_${++seq}`;
    const inv = `in_lookup_${++seq}`;
    await deliver(invoicePaid(a.id, sub, end, undefined, inv));
    const pi = `pi_new_${++seq}`;
    const calls = stubStripe({ invoiceFor: { [pi]: inv } });
    await deliver(refunded(pi, 4900, 4900));
    expect((await userRow(a.id))!.pass_until).toBeLessThanOrEqual(now());
    expect(calls.some((c) => c.includes("/invoice_payments?"))).toBe(true);
  });

  it("a refund of an older period leaves the newer one running", async () => {
    const a = await signedInAccount();
    const sub = `sub_${++seq}`;
    const pi1 = `pi_inv_${++seq}`;
    await deliver(invoicePaid(a.id, sub, now() + 5 * DAY_SECONDS, pi1));
    const next = now() + 35 * DAY_SECONDS;
    await deliver(invoicePaid(a.id, sub, next, `pi_inv_${++seq}`));
    await deliver(refunded(pi1, 4900, 4900));
    expect((await userRow(a.id))!.pass_until).toBe(next);
  });
});

describe("take-backs follow the payment, not the plan name (security batch 4)", () => {
  const invoicePaid = (user: string, sub: string, end: number, pi: string, plan = "standard_monthly") => ({
    id: `evt_${++seq}`, type: "invoice.paid", created: now(),
    data: { object: { id: `in_${++seq}`, object: "invoice", subscription: sub, customer: `cus_${user}`, status: "paid",
                      payment_intent: pi, subscription_details: { metadata: { user, plan } },
                      lines: { data: [{ period: { start: now(), end }, price: { id: "price_standard_m" } }] } } } });
  const grant = (pi: string) => env.DB.prepare(
    "SELECT taken_ppm, dispute_ppm, dispute_status, held_seconds, held_packages, held_time FROM paid_grants WHERE payment_intent = ?")
    .bind(pi).first<Record<string, unknown>>();

  it("#8 a won dispute gives back only what the hold took, not what was already spent", async () => {
    const a = await signedInAccount();
    const pi = `pi_pack_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "credit_pack", pack: "pack_1" }, pi));
    await env.DB.prepare("UPDATE users SET credit_seconds = 100 WHERE user = ?").bind(a.id).run();    // most used
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    expect((await userRow(a.id))!.credit_seconds).toBe(0);
    expect(await grant(pi)).toMatchObject({ dispute_status: "open", held_seconds: 100 });
    await deliver(dispute(pi, "charge.dispute.closed", "warning_closed"));
    expect((await userRow(a.id))!.credit_seconds).toBe(100);                 // not 1200

    const b = await signedInAccount();
    const pi2 = `pi_pass_${++seq}`;
    await deliver(paidCheckout(b.id, { kind: "pass", pass: "pass30" }, pi2));
    await env.DB.prepare("UPDATE users SET pass_packages = 3, pass_seconds = 0 WHERE user = ?").bind(b.id).run();
    const before = (await userRow(b.id))!;
    await deliver(dispute(pi2, "charge.dispute.created", "needs_response"));
    expect((await userRow(b.id))!).toMatchObject({ pass_packages: 0, pass_seconds: 0 });
    await deliver(dispute(pi2, "charge.dispute.closed", "won"));
    expect(await userRow(b.id)).toEqual(before);
  });

  it("#9 an admin's month on top of a running period: a refund of the period still takes the period", async () => {
    const a = await signedInAccount();
    const end = now() + 20 * DAY_SECONDS;
    const pi = `pi_inv_${++seq}`;
    await deliver(invoicePaid(a.id, `sub_${++seq}`, end, pi));
    expect(await grantPassOnce(env.DB, `admin:${++seq}`, a.id, "standard_monthly", now())).toBe(true);
    expect((await userRow(a.id))!.pass_until).toBe(end + 30 * DAY_SECONDS);
    await deliver(refunded(pi, 4900, 4900));
    const after = (await userRow(a.id))!;
    // The period's 20 days left are gone; the admin's 30 days stay.
    expect(Math.abs(after.pass_until - (now() + 30 * DAY_SECONDS))).toBeLessThanOrEqual(2);
    const p = PLANS.standard_monthly!;
    expect(after.pass_packages).toBe(p.packages);                              // the gift's allowance stays
    expect(after.pass_seconds).toBe(p.avatarSecondsIncluded);
  });

  it("#26 a plan switch, or a pass carried into the first period, does not hide the grant", async () => {
    const a = await signedInAccount();
    const end = now() + 30 * DAY_SECONDS;
    const pi = `pi_inv_${++seq}`;
    await deliver(invoicePaid(a.id, `sub_${++seq}`, end, pi));
    await env.DB.prepare("UPDATE users SET plan = 'pro_monthly' WHERE user = ?").bind(a.id).run();   // switched up
    await deliver(refunded(pi, 4900, 4900));
    expect((await userRow(a.id))!.pass_until).toBeLessThanOrEqual(now());

    const b = await signedInAccount();
    const piPass = `pi_pass_${++seq}`;
    await deliver(paidCheckout(b.id, { kind: "pass", pass: "pass30" }, piPass));
    const passEnd = (await userRow(b.id))!.pass_until;
    await deliver(invoicePaid(b.id, `sub_${++seq}`, now() + 10 * DAY_SECONDS, `pi_inv_${++seq}`));   // carried
    expect((await userRow(b.id))!).toMatchObject({ plan: "standard_monthly", pass_until: passEnd });
    const carried = (await userRow(b.id))!;
    await deliver(refunded(piPass, 4900, 4900));
    const after = (await userRow(b.id))!;
    const p = PLANS.pass30!;
    expect(carried.pass_until - after.pass_until).toBe(p.days * DAY_SECONDS);
    expect(after.pass_packages).toBe(carried.pass_packages - p.packages);
  });

  it("#27 a refund and a dispute of one payment at once: one take-back, and 'won' gives nothing back", async () => {
    for (let i = 0; i < 3; i++) {
      const a = await signedInAccount();
      const pi = `pi_pass_${++seq}`;
      await deliver(paidCheckout(a.id, { kind: "pass", pass: "pass30" }, pi));
      await Promise.all([deliver(refunded(pi, 4900, 4900)), deliver(dispute(pi, "charge.dispute.created", "needs_response"))]);
      const taken = (await userRow(a.id))!;
      expect(taken.pass_until).toBeLessThanOrEqual(now());
      expect(taken).toMatchObject({ pass_seconds: 0, pass_packages: 0 });
      expect((await grant(pi))!.taken_ppm).toBe(1_000_000);
      await deliver(dispute(pi, "charge.dispute.closed", "won"));
      expect(await userRow(a.id)).toEqual(taken);
    }
  });

  it("#27 a close that arrives before its open is applied once; the late open does nothing", async () => {
    const a = await signedInAccount();
    const pi = `pi_pass_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "pass", pass: "pass30" }, pi));
    await deliver(dispute(pi, "charge.dispute.closed", "lost"));
    const lost = (await userRow(a.id))!;
    expect(lost.pass_until).toBeLessThanOrEqual(now());
    await deliver(dispute(pi, "charge.dispute.created", "needs_response"));
    await deliver(dispute(pi, "charge.dispute.closed", "won"));
    expect(await userRow(a.id)).toEqual(lost);
  });

  it("#28 pack seconds held in an open room are taken too; the room's unused seconds pay it off", async () => {
    const a = await signedInAccount();
    const pi = `pi_pack_${++seq}`;
    await deliver(paidCheckout(a.id, { kind: "credit_pack", pack: "pack_1" }, pi));
    const hold = (await holdAvatar(env.DB, a.id, INTERVIEW_SECONDS, now()))!;
    await recordAvatarSession(env.DB, `conv_${a.id}`, a.id, now(), false, hold);
    expect((await userRow(a.id))!.credit_seconds).toBe(0);
    await deliver(refunded(pi, 1500, 1500));
    expect((await userRow(a.id))!.credit_seconds).toBe(-INTERVIEW_SECONDS);
    expect(await settleAvatar(env.DB, `conv_${a.id}`, now(), "app")).toBe(true);   // ended unused
    expect((await userRow(a.id))!.credit_seconds).toBe(0);
  });
});
