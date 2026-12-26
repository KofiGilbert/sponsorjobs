// Delete account (src/account_delete.ts): POST /account/delete and the admin dashboard's "Delete
// user" share one function. Every row keyed to the account goes, from every table: the test fills
// every table that can hold an account id, deletes, then scans EVERY table and EVERY column of the
// database for the id, the e-mail and their hashes. Stripe is stubbed (no network).
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_TABLES } from "../src/account_delete";
import { sha256Hex } from "../src/accounts";
import { signPayload, STRIPE_API } from "../src/billing";
import type { Env } from "../src/env";
import { call, env, newAccount, signedInAccount } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const WHSEC = "whsec_test_not_real";
const STRIPE: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_test_not_real",
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_STANDARD_MONTHLY: "price_standard_m",
};
const now = () => Math.floor(Date.now() / 1000);

/** One row for the account in every table that can hold one, plus the hashed counters. */
async function fillEverything(id: string, email: string) {
  const db = env.DB;
  const t = now();
  const eh = await sha256Hex(email), uh = await sha256Hex(id);
  await db.batch([
    db.prepare("INSERT INTO users(user, plan) VALUES(?, 'standard_monthly')").bind(id),
    db.prepare("INSERT INTO usage(user, period, llm_tokens) VALUES(?, '2026-12', 5)").bind(id),
    db.prepare("INSERT INTO avatar_sessions(conversation_id, user, started, ended) VALUES(?, ?, ?, 1)").bind(`c_${id}`, id, t),
    db.prepare("INSERT INTO email_codes(email, code_hash, salt, expires) VALUES(?, 'h', 's', ?)").bind(email, t + 600),
    db.prepare("INSERT INTO signin_codes(email, net, code_hash, salt, expires, created) VALUES(?, 'n', 'h', 's', ?, ?)").bind(email, t + 600, t),
    db.prepare("INSERT INTO send_limits(key, hour, n) VALUES(?, 1, 1), (?, 1, 1), (?, 1, 1), (?, 1, 1)")
      .bind(`e:${eh}`, `ei:${eh}:abc`, `su:${uh}`, `se:school_${id}`),
    db.prepare("INSERT INTO limit_counts(key, day, n) VALUES(?, '2026-12-16', 1), (?, '2026-12-16', 1), (?, '2026-12-16', 1), " +
               "(?, '2026-12-16', 1), (?, '2026-12-16', 1), (?, '2026-12-16', 1), (?, '2026-12-16', 1), (?, '2027-06-16', 1), (?, '2026-12-16', 1)")
      .bind(`codefail:${eh}`, `codefailnet:${eh}:abc`, `codesend:${eh}`, `codesendmore:${eh}`, `codesendfrom:${eh}:abc`, `signedfrom:${eh}:n:abc`, `stusend:${uh}`, `stufail:${uh}`, `helpacct:${uh}`),
    db.prepare("INSERT INTO oauth_states(state_hash, redirect, account_id, verifier, expires) VALUES(?, 'r', ?, 'v', ?)").bind(`st_${id}`, id, t + 600),
    db.prepare("INSERT INTO mail_aliases(local, user, forward_to, created_at) VALUES(?, ?, ?, ?)").bind(`l_${id}`, id, email, t),
    db.prepare("INSERT INTO mail_events(user, kind, at) VALUES(?, 'code', ?)").bind(id, t),
    db.prepare("INSERT INTO mail_messages(user, local, received_at) VALUES(?, ?, ?)").bind(id, `l_${id}`, t),
    db.prepare("INSERT INTO alias_retired(local, user, retired_at) VALUES(?, ?, ?)").bind(`old_${id}`, id, t),
    db.prepare("INSERT INTO sign_limits(user, minute, n) VALUES(?, 1, 1)").bind(id),
    db.prepare("INSERT INTO sign_daily(key, day, n) VALUES(?, '2026-12-16', 1), (?, '2026-12-16', 1)").bind(`u:${id}`, `r:${id}`),
    db.prepare("INSERT INTO sign_sites(user, day, site) VALUES(?, '2026-12-16', 'x')").bind(id),
    db.prepare("INSERT INTO agent_runs(run_hash, user, site, created, expires) VALUES(?, ?, 'x', ?, ?)").bind(`run_${id}`, id, t, t + 60),
    db.prepare("INSERT INTO telegram_links(code_hash, account, expires_at) VALUES(?, ?, ?)").bind(`tl_${id}`, id, t),
    db.prepare("INSERT INTO telegram_chats(account, chat_id, linked_at) VALUES(?, ?, 'x')").bind(id, Math.floor(Math.random() * 1e9)),
    db.prepare("INSERT INTO telegram_events(account, type, at) VALUES(?, 'text', ?)").bind(id, t),
    db.prepare("INSERT INTO telegram_sends(account, kind, at) VALUES(?, 'send', ?)").bind(id, t),
    db.prepare("INSERT INTO telegram_files(account, file_id, at) VALUES(?, 'f', ?)").bind(id, t),
    db.prepare("INSERT INTO subscriptions(id, user, customer, plan, status, created_at) VALUES(?, ?, ?, 'standard_monthly', 'canceled', ?)")
      .bind(`sub_old_${id}`, id, `cus_${id}`, t),
    db.prepare("INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) VALUES(?, 'x.edu', ?, '', ?)")
      .bind(id, `school_${id}`, t),
    db.prepare("INSERT INTO student_codes(user, email_hash, school_domain, grad_month, code_hash, salt, expires) VALUES(?, ?, 'x.edu', '', 'h', 's', ?)")
      .bind(id, `school_${id}`, t),
    db.prepare("INSERT INTO autofill_events(account, at, day, type) VALUES(?, ?, '2026-12-16', 'run_finished')").bind(id, t),
    db.prepare("INSERT INTO trial_claims(key, account_id, at) VALUES(?, ?, ?)").bind(`e:${await sha256Hex(`trial:${email}`)}`, id, t),
    db.prepare("INSERT INTO preview_reads(account_id, day, n) VALUES(?, '2026-12-16', 1)").bind(id),
    db.prepare("INSERT INTO help_usage(user, day, n, feedback) VALUES(?, '2026-12-16', 3, 2)").bind(id),
    db.prepare("INSERT INTO crash_reports(created_at, crashed_at, account_id, kind, log) VALUES(?, ?, ?, 'main', 'x')").bind(t, t, id),
    db.prepare("INSERT INTO credit_lots(user, cents_granted, cents_left, granted_at, expires_at, source) VALUES(?, 100, 100, ?, ?, ?)")
      .bind(id, t, t + 1000, `checkout:${id}`),
    db.prepare("INSERT INTO paid_grants(payment_intent, user, kind, at) VALUES(?, ?, 'pack', ?)").bind(`pi_${id}`, id, t),
    db.prepare("INSERT INTO build_claims(id, user, period, created) VALUES(?, ?, '2026-12', ?)").bind(`b_${id}`, id, t),
    db.prepare("INSERT INTO admin_actions(at, admin, action, target) VALUES(?, 'kofi@example.com', 'give_pass', ?)").bind(t, id),
    db.prepare("INSERT INTO support_cases(ref, account_id, email, reason, summary, created_at, updated_at) VALUES(?, ?, ?, 'billing', ?, ?, ?)")
      .bind(`SJ-${Math.floor(100000 + Math.random() * 899999)}`, id, email, `Charged twice, write to ${email}`, t, t),
  ]);
  await db.prepare("INSERT INTO support_messages(case_id, sender, text, created_at) SELECT id, 'user', ?, ? FROM support_cases WHERE account_id = ?")
    .bind(`my address is ${email}`, t, id).run();
}

const SKIP = (name: string) => name.startsWith("sqlite_") || name.startsWith("_cf_") || name === "d1_migrations";

/** Every (table, column, rowid) in the database whose value contains one of the needles. */
async function findAnywhere(needles: string[]): Promise<string[]> {
  const db = env.DB;
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results
    .map((r) => r.name).filter((n) => !SKIP(n));
  const hits: string[] = [];
  for (const t of tables) {
    const cols = (await db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all<{ name: string }>()).results.map((c) => c.name);
    for (const c of cols) {
      for (const n of needles) {
        const r = await db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE instr(CAST("${c}" AS TEXT), ?) > 0`).bind(n).first<{ n: number }>();
        if ((r?.n ?? 0) > 0) hits.push(`${t}.${c}`);
      }
    }
  }
  return hits;
}

describe("delete account: every table is cleared", () => {
  it("POST /account/delete leaves no row for the account in any table, and the other account is untouched", async () => {
    const a = await signedInAccount("delete.me@example.com");
    const other = await signedInAccount("stays@example.com");
    await fillEverything(a.id, a.email);
    await fillEverything(other.id, other.email);
    // Every table that names the account in a column is on the list the deletion walks.
    for (const [t] of ACCOUNT_TABLES) {
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>();
      expect(n!.n, t).toBeGreaterThan(0);
    }
    const before = await findAnywhere([a.id]);

    const r = await call("/account/delete", { token: a.token, body: { email: "  Delete.Me@example.com " } });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, deleted: true, subscriptions_cancelled: 0 });
    expect(r.data.tokens_revoked).toBeGreaterThan(0);

    // Signed out everywhere.
    expect((await call("/account/me", { token: a.token })).status).toBe(401);

    // Nothing names the account, its e-mail or the hashes it was counted under, anywhere, except
    // the admin audit log (the random id only, never edited) and the blanked trial claim's key.
    const eh = await sha256Hex(a.email), uh = await sha256Hex(a.id);
    const left = await findAnywhere([a.id, a.email, eh, `school_${a.id}`]);
    expect(left.sort()).toEqual(["admin_actions.target"]);
    expect(await findAnywhere([uh])).toEqual(["deleted_accounts.id_hash"]);
    expect(before.length).toBeGreaterThan(20);
    const audit = (await env.DB.prepare("SELECT admin, action, detail FROM admin_actions WHERE target = ? ORDER BY id").bind(a.id)
      .all()).results;
    expect(audit).toEqual([{ admin: "kofi@example.com", action: "give_pass", detail: "" },
                           { admin: "self", action: "delete_account", detail: "" }]);
    const claim = await env.DB.prepare("SELECT account_id FROM trial_claims WHERE key = ?")
      .bind(`e:${await sha256Hex(`trial:${a.email}`)}`).first();
    expect(claim).toEqual({ account_id: "" });

    // The other account still has every row.
    for (const [t, c] of ACCOUNT_TABLES) {
      const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} = ?`).bind(other.id).first<{ n: number }>();
      expect(n!.n, t).toBeGreaterThan(0);
    }
    expect((await call("/account/me", { token: other.token })).status).toBe(200);
  });

  it("needs the account's e-mail typed; a wrong one deletes nothing", async () => {
    const a = await signedInAccount();
    const r = await call("/account/delete", { token: a.token, body: { email: "someone.else@example.com" } });
    expect(r.status).toBe(400);
    expect(r.data.reason).toBe("confirm_mismatch");
    expect((await call("/account/delete", { token: a.token, body: {} })).status).toBe(400);
    expect((await call("/account/me", { token: a.token })).status).toBe(200);
    expect((await call("/account/delete", { body: { email: a.email } })).status).toBe(401);
  });

  it("an account without an e-mail confirms with {confirm: true}", async () => {
    const a = await newAccount();
    expect((await call("/account/delete", { token: a.token, body: {} })).status).toBe(400);
    const r = await call("/account/delete", { token: a.token, body: { confirm: true } });
    expect(r.status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM accounts WHERE account_id = ?").bind(a.id).first()).toBeNull();
  });
});

describe("delete account: a running plan", () => {
  async function withPlan() {
    const a = await signedInAccount();
    await env.DB.prepare("INSERT INTO subscriptions(id, user, customer, plan, status, current_period_end, created_at) " +
                         "VALUES(?, ?, ?, 'standard_monthly', 'active', ?, ?)")
      .bind(`sub_${a.id}`, a.id, `cus_${a.id}`, now() + 20 * 86400, now()).run();
    return a;
  }

  it("is cancelled on Stripe at once (DELETE, not at the period end), and the customer is kept", async () => {
    const a = await withPlan();
    const sent: Array<{ method: string; url: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      sent.push({ method: req.method, url: req.url });
      return Response.json({ id: `sub_${a.id}`, status: "canceled" });
    });
    const r = await call("/account/delete", { token: a.token, body: { email: a.email }, env: STRIPE });
    expect(r.status).toBe(200);
    expect(r.data.subscriptions_cancelled).toBe(1);
    expect(sent).toEqual([{ method: "DELETE", url: `${STRIPE_API}/subscriptions/sub_${a.id}` }]);
    expect(await env.DB.prepare("SELECT 1 FROM subscriptions WHERE user = ?").bind(a.id).first()).toBeNull();
    expect((await env.DB.prepare("SELECT detail FROM admin_actions WHERE target = ? AND action = 'delete_account'").bind(a.id)
      .first<{ detail: string }>())!.detail).toBe("plan cancelled (1)");
  });

  it("a subscription Stripe no longer has counts as cancelled", async () => {
    const a = await withPlan();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ error: { message: "No such subscription" } }, { status: 404 }));
    const r = await call("/account/delete", { token: a.token, body: { email: a.email }, env: STRIPE });
    expect(r.status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM accounts WHERE account_id = ?").bind(a.id).first()).toBeNull();
  });

  it("when Stripe fails, nothing is deleted and the app is told to try again", async () => {
    const a = await withPlan();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ error: { message: "secret detail" } }, { status: 500 }));
    const r = await call("/account/delete", { token: a.token, body: { email: a.email }, env: STRIPE });
    expect(r.status).toBe(502);
    expect(r.data.reason).toBe("billing_unavailable");
    expect(r.text).not.toContain("secret detail");
    expect((await call("/account/me", { token: a.token })).status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM subscriptions WHERE user = ?").bind(a.id).first()).not.toBeNull();
  });

  it("without billing configured a running plan blocks the deletion", async () => {
    const a = await withPlan();
    const r = await call("/account/delete", { token: a.token, body: { email: a.email } });
    expect(r.status).toBe(502);
    expect((await call("/account/me", { token: a.token })).status).toBe(200);
  });

  it("Stripe's late events for the deleted account write nothing back", async () => {
    const a = await withPlan();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ id: `sub_${a.id}`, status: "canceled" }));
    expect((await call("/account/delete", { token: a.token, body: { email: a.email }, env: STRIPE })).status).toBe(200);
    const deliver = async (event: unknown) => {
      const raw = JSON.stringify(event);
      return call("/billing/webhook", { method: "POST", rawBody: raw, env: STRIPE,
                                        headers: { "Stripe-Signature": await signPayload(raw, WHSEC, now()) } });
    };
    const subDeleted = { id: "evt_del_1", type: "customer.subscription.deleted", created: now(),
      data: { object: { id: `sub_${a.id}`, object: "subscription", status: "canceled", customer: `cus_${a.id}`,
                        metadata: { user: a.id, plan: "standard_monthly" },
                        items: { data: [{ price: { id: "price_standard_m" }, current_period_end: now() + 86400 }] } } } };
    expect((await deliver(subDeleted)).status).toBe(200);
    const wallet = { id: "evt_pay_1", type: "checkout.session.completed", created: now(),
      data: { object: { id: `cs_late_${a.id}`, object: "checkout.session", mode: "payment", payment_status: "paid",
                        client_reference_id: a.id, payment_intent: `pi_late_${a.id}`,
                        metadata: { kind: "credit", credit: "credit_10", cents: "1000" } } } };
    expect((await deliver(wallet)).status).toBe(200);
    const left = await findAnywhere([a.id]);
    expect(left).toEqual(["admin_actions.target"]);
  });
});
