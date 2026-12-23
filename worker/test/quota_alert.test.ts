// Resend's free plan allows 100 e-mails a UTC day for the whole team: the broker's own mail and
// support replies sent from Gmail through Resend's SMTP. Resend reports the team's count on each
// send (x-resend-daily-quota / x-resend-monthly-quota); the broker keeps the highest it has seen
// and e-mails one alert a day once 80 are used. Resend is stubbed (no network).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { countSend, QUOTA_ALERT_TO, quotaAlertAt, RESEND_API } from "../src/mailer";
const QUOTA_ALERT_AT = quotaAlertAt(100);
import { emailDays } from "../src/admin_data";
import { call, env, freshIp } from "./helpers";

afterEach(() => vi.restoreAllMocks());
beforeEach(async () => { await env.DB.prepare("DELETE FROM email_sends").run(); });

const MAIL: Partial<Env> = { RESEND_API_KEY: "re_test_not_real" };
const NOW = Math.floor(Date.UTC(2031, 4, 6, 12) / 1000);
const DAY = "2031-05-06";

/** Stub Resend; each send answers with the given team counts. */
function stubResend(quota: { daily?: string; monthly?: string } = {}) {
  const sent: Array<{ to: string[]; subject: string; text: string }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url !== RESEND_API) throw new Error(`unexpected fetch ${req.url}`);
    sent.push(await req.json());
    const headers: Record<string, string> = {};
    if (quota.daily !== undefined) headers["x-resend-daily-quota"] = quota.daily;
    if (quota.monthly !== undefined) headers["x-resend-monthly-quota"] = quota.monthly;
    return new Response(JSON.stringify({ id: "email_1" }), { status: 200, headers });
  });
  return sent;
}

const row = () => env.DB.prepare("SELECT n, team_n, team_month, alerted FROM email_sends WHERE day = ?").bind(DAY).first();
const e = (extra: Partial<Env> = {}) => ({ ...env, ...MAIL, ...extra } as Env);

describe("Resend quota: Resend's own count and the 80-a-day alert", () => {
  it("keeps the highest team count Resend reports, next to the broker's own count", async () => {
    stubResend();
    await countSend(e(), NOW, { dailyUsed: 41, monthlyUsed: 900 });
    await countSend(e(), NOW, { dailyUsed: 12, monthlyUsed: 850 });   // an older answer never lowers it
    await countSend(e(), NOW);                                           // no headers (Cloudflare mailer)
    expect(await row()).toEqual({ n: 3, team_n: 41, team_month: 900, alerted: 0 });
  });

  it("e-mails one alert when the day reaches 80, and only once that day", async () => {
    const sent = stubResend();
    await countSend(e(), NOW, { dailyUsed: QUOTA_ALERT_AT - 1 });
    expect(sent).toHaveLength(0);
    await countSend(e(), NOW, { dailyUsed: QUOTA_ALERT_AT });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual([QUOTA_ALERT_TO]);
    expect(sent[0]!.subject).toBe("Resend: 80 of 100 e-mails used today");
    expect(sent[0]!.text).toContain("20 are left");
    expect(sent[0]!.text).toContain("$20 a month");
    await countSend(e(), NOW, { dailyUsed: 95 });
    expect(sent).toHaveLength(1);                                   // already alerted today
    expect(await row()).toMatchObject({ n: 4, alerted: 1 });        // 3 counted sends + the alert itself
  });

  it("the broker's own count also triggers it when Resend sends no header", async () => {
    const sent = stubResend();
    await env.DB.prepare("INSERT INTO email_sends(day, n) VALUES(?, ?)").bind(DAY, QUOTA_ALERT_AT - 1).run();
    await countSend(e(), NOW);
    expect(sent).toHaveLength(1);
  });

  it("goes to QUOTA_ALERT_TO when set", async () => {
    const sent = stubResend();
    await countSend(e({ QUOTA_ALERT_TO: "ops@sponsorjobs.ai" }), NOW, { dailyUsed: 85 });
    expect(sent[0]!.to).toEqual(["ops@sponsorjobs.ai"]);
  });

  it("a real sign-in send reads Resend's headers, and the dashboard shows the higher count", async () => {
    const sent = stubResend({ daily: "37", monthly: "1200" });
    const r = await call("/account/email/start",
      { body: { email: `quota${Date.now()}@example.com` }, headers: { "CF-Connecting-IP": freshIp() }, env: MAIL });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(1);
    const today = new Date().toISOString().slice(0, 10);
    expect(await env.DB.prepare("SELECT n, team_n, team_month FROM email_sends WHERE day = ?").bind(today).first())
      .toEqual({ n: 1, team_n: 37, team_month: 1200 });
  });

  it("a bad header is ignored, not stored", async () => {
    stubResend({ daily: "lots", monthly: "-3" });
    await call("/account/email/start",
      { body: { email: `bad${Date.now()}@example.com` }, headers: { "CF-Connecting-IP": freshIp() }, env: MAIL });
    const today = new Date().toISOString().slice(0, 10);
    expect(await env.DB.prepare("SELECT n, team_n, team_month FROM email_sends WHERE day = ?").bind(today).first())
      .toEqual({ n: 1, team_n: 0, team_month: 0 });
  });

  it("the dashboard chart shows Resend's count when it is higher (support replies from Gmail)", async () => {
    await env.DB.prepare("INSERT INTO email_sends(day, n, team_n) VALUES(?, 5, 50)").bind(DAY).run();
    const days = await emailDays(env.DB, Math.floor(Date.UTC(2031, 4, 6) / 1000), 2);
    expect(days.at(-1)).toEqual({ label: DAY, value: 50 });
  });
});
