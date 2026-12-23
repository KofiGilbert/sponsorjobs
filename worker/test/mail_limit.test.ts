// The daily e-mail limit is one number (src/mail_budget.ts, 2026-12-23): the deploy's
// MAIL_DAILY_LIMIT (100 when unset) or the one an admin sets on the Health page. Every daily mail
// budget is a share of it, and the mailer's 80% quota alert follows it too. Resend is stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import {
  DEFAULT_MAIL_DAILY_LIMIT, MAIL_LIMIT_KEY, mailBudgets, mailDailyLimit, mailSlots, MIN_MAIL_DAILY_LIMIT, takeMail,
} from "../src/mail_budget";
import { countSend, RESEND_API } from "../src/mailer";
import { call, env, freshIp, newAccount, resetMailBudget } from "./helpers";

const MAIL: Partial<Env> = { RESEND_API_KEY: "re_test_not_real" };
const e = (extra: Partial<Env> = {}) => ({ ...env, ...MAIL, ...extra } as Env);
const today = () => new Date().toISOString().slice(0, 10);

async function setLimit(value: string | null) {
  await env.DB.prepare("DELETE FROM admin_settings WHERE key = ?").bind(MAIL_LIMIT_KEY).run();
  if (value !== null) {
    await env.DB.prepare("INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES(?, ?, 1, 'kofi@example.com')")
      .bind(MAIL_LIMIT_KEY, value).run();
  }
}
const fill = (key: string, n: number) =>
  env.DB.prepare("INSERT INTO limit_counts(key, day, n) VALUES(?, ?, ?) ON CONFLICT(key, day) DO UPDATE SET n = excluded.n")
    .bind(key, today(), n).run();

function stubResend() {
  const sent: Array<{ subject: string; text: string }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url !== RESEND_API) throw new Error(`unexpected fetch ${req.url}`);
    sent.push(await req.json());
    return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
  });
  return sent;
}

let seq = 0;
const freshEmail = () => `limit${++seq}.${Date.now()}@example.com`;
const start = (email: string) =>
  call("/account/email/start", { body: { email }, headers: { "CF-Connecting-IP": freshIp() }, env: MAIL });

beforeEach(async () => { await resetMailBudget(); await setLimit(null); await env.DB.prepare("DELETE FROM email_sends").run(); });
afterEach(async () => { vi.restoreAllMocks(); await setLimit(null); });

describe("budgets derived from the daily limit", () => {
  it("at 100 they are exactly the old fixed numbers", () => {
    expect(mailBudgets(100)).toEqual({ total: 100, other: 40, signinNew: 30,
      kind: { student: 15, support_alert: 15, site_alert: 10, visitor_reply: 15 } });
    expect(DEFAULT_MAIL_DAILY_LIMIT).toBe(100);
  });

  it("at 3,000 they keep the same shares", () => {
    expect(mailBudgets(3000)).toEqual({ total: 3000, other: 1200, signinNew: 900,
      kind: { student: 450, support_alert: 450, site_alert: 300, visitor_reply: 450 } });
  });

  it("at the minimum each is rounded down and at least 1, and sign-in codes to accounts keep the rest", () => {
    const b = mailBudgets(MIN_MAIL_DAILY_LIMIT);
    expect(b).toEqual({ total: 10, other: 4, signinNew: 3, kind: { student: 1, support_alert: 1, site_alert: 1, visitor_reply: 1 } });
    expect(b.total - b.other - b.signinNew).toBe(3);
    expect(mailBudgets(1).kind.site_alert).toBe(1);
  });

  it("the slots carry the derived caps", () => {
    expect(mailSlots("signin", 3000)).toEqual([{ key: "mail:all", cap: 3000 }]);
    expect(mailSlots("signin", 3000, { newAddress: true })).toEqual([{ key: "mail:all", cap: 3000 }, { key: "mail:signin_new", cap: 900 }]);
    expect(mailSlots("site_alert", 3000)).toEqual([{ key: "mail:all", cap: 3000 }, { key: "mail:other", cap: 1200 }, { key: "mail:site_alert", cap: 300 }]);
  });
});

describe("the limit in force", () => {
  it("is 100 unset, the deploy's number when set, and the admin's number over both", async () => {
    expect(await mailDailyLimit(e())).toBe(100);
    expect(await mailDailyLimit(e({ MAIL_DAILY_LIMIT: "500" }))).toBe(500);
    await setLimit("3000");
    expect(await mailDailyLimit(e({ MAIL_DAILY_LIMIT: "500" }))).toBe(3000);
  });

  it("ignores a stored value that is not a whole number in range", async () => {
    for (const bad of ["abc", "5", "12.5", "2000000", ""]) {
      await setLimit(bad);
      expect(await mailDailyLimit(e()), bad).toBe(100);
    }
    expect(await mailDailyLimit(e({ MAIL_DAILY_LIMIT: "3" }))).toBe(100);
  });
});

describe("sends follow the new caps", () => {
  it("a new address's sign-in code: refused at 30 on the default limit, sent at 30 under 3,000, refused at 900", async () => {
    const sent = stubResend();
    await fill("mail:signin_new", 30);
    expect((await start(freshEmail())).data.reason).toBe("rate_limited");
    await setLimit("3000");
    expect((await start(freshEmail())).status).toBe(200);
    await fill("mail:signin_new", 900);
    expect((await start(freshEmail())).data.reason).toBe("rate_limited");
    expect(sent).toHaveLength(1);
  });

  it("an account's sign-in code goes until the whole day's limit", async () => {
    stubResend();
    await setLimit("3000");
    const a = await newAccount();
    const email = freshEmail();
    await env.DB.prepare("UPDATE accounts SET email = ? WHERE account_id = ?").bind(email, a.id).run();
    await fill("mail:all", 2999);
    expect((await start(email)).status).toBe(200);
    expect((await start(email)).data.reason).toBe("rate_limited");     // 3,000 used
  });

  it("other mail takes its kind's share of the limit", async () => {
    await fill("mail:support_alert", 15);
    expect(await takeMail(e(), "support_alert", Math.floor(Date.now() / 1000))).toBe(false);
    await setLimit("3000");
    expect(await takeMail(e(), "support_alert", Math.floor(Date.now() / 1000))).toBe(true);
    await fill("mail:support_alert", 450);
    expect(await takeMail(e(), "support_alert", Math.floor(Date.now() / 1000))).toBe(false);
  });
});

describe("the quota alert fires at 80% of the real limit", () => {
  it("not at 80 under 3,000, but at 2,400", async () => {
    const sent = stubResend();
    await setLimit("3000");
    const now = Math.floor(Date.now() / 1000);
    await countSend(e(), now, { dailyUsed: 80 });
    expect(sent).toHaveLength(0);
    await countSend(e(), now, { dailyUsed: 2400 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("Resend: 2400 of 3000 e-mails used today");
    expect(sent[0]!.text).toContain("600 are left");
  });
});
