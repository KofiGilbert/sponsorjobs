// Invite-only testers (src/testers.ts, owner decision 2026-12-17): the invite gate on the e-mail code
// and Google, the Tester allowance and its caps from the dashboard's settings, the Testers page and
// its writes, and the "Live interview minutes this month" card. Resend, Google, Tavus and Access are
// stubbed; no network.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { RESEND_API } from "../src/mailer";
import { GOOGLE_TOKEN, STATE_COOKIE } from "../src/signin";
import { DAY_SECONDS, EMPTY_STATE, TESTER_DEFAULTS, testerCaps, testerSettingsOf, trialCaps, trialView } from "../src/metering";
import {
  chicagoMidnight, chicagoMonth, INTERVIEW_BUDGET_DEFAULT, interviewMinutes, minutesView, parseEmails,
} from "../src/testers";
import { call, env, freshIp, newAccount, signedInAccount } from "./helpers";

const ON: Partial<Env> = { INVITE_ONLY: "1", RESEND_API_KEY: "re_test_not_real" };
const GOOGLE: Partial<Env> = { GOOGLE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "gsecret" };

afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare("DELETE FROM admin_settings WHERE key LIKE 'tester_%' OR key = 'interview_budget_minutes'").run();
});

let seq = 0;
const freshEmail = (tag = "person") => `${tag}${++seq}.${Date.now()}@example.com`;
const invite = (email: string) =>
  env.DB.prepare("INSERT OR IGNORE INTO tester_invites(email, added_by, added_at, note) VALUES(?, 'kofi@example.com', ?, '')")
    .bind(email.toLowerCase(), Math.floor(Date.now() / 1000)).run();
const setting = (key: string, value: number) =>
  env.DB.prepare("INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES(?, ?, 0, 'test') " +
                 "ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run();

// ---- the e-mail code ---------------------------------------------------------------------------- //

function stubMail() {
  const mails: any[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url === RESEND_API) { mails.push(await req.json()); return Response.json({ id: "email_1" }); }
    throw new Error(`unexpected fetch ${req.url}`);
  });
  return mails;
}
/** Ask for a code and type it from the same network, as the person would. `verify` is the answer to
 * the request for a code when that was refused. */
async function signInByCode(email: string, o: { token?: string; env?: Partial<Env> } = {}) {
  const ip = freshIp();
  const mails = stubMail();
  const e = { ...ON, ...(o.env ?? {}) };
  const start = await call("/account/email/start", { body: { email }, headers: { "CF-Connecting-IP": ip }, env: e });
  vi.restoreAllMocks();
  if (start.status !== 200) return { start, verify: start, mails };
  const code = /\b(\d{6})\b/.exec(mails.at(-1)!.text)![1]!;
  const verify = await call("/account/email/verify", { body: { email, code }, token: o.token, env: e, headers: { "CF-Connecting-IP": ip } });
  return { start, verify, mails };
}
/** A live code for this address and network, put straight into the store. */
async function storedCode(email: string, ip: string, code: string) {
  const hex = async (v: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))]
    .map((x) => x.toString(16).padStart(2, "0")).join("");
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO signin_codes(email, net, code_hash, salt, expires, attempts, created) VALUES(?, ?, ?, 'salt', ?, 0, ?)")
    .bind(email, await hex(ip), await hex(`salt:${email}:${code}`), now + 600, now).run();
}
const mailCounted = async () =>
  (await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM limit_counts WHERE key LIKE 'mail:%'").first<{ n: number }>())!.n;
const accountsWith = async (email: string) =>
  Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE email = ?").bind(email.toLowerCase()).first<{ n: number }>())!.n);

describe("the invite gate: e-mail code", () => {
  const REFUSED = { error: "SponsorJobs is invite-only right now. Ask us for an invite at support@sponsorjobs.ai.",
                    reason: "invite_required" };

  it("answers invite_required when a code is asked for, sends no e-mail, and makes no account", async () => {
    const email = freshEmail();
    const before = await mailCounted();
    const { start, mails } = await signInByCode(email);
    expect(start.status).toBe(403);
    expect(start.data).toEqual(REFUSED);
    expect(mails).toHaveLength(0);
    expect(await mailCounted()).toBe(before);
    expect(await accountsWith(email)).toBe(0);
    const row = await env.DB.prepare("SELECT 1 AS ok FROM signin_codes WHERE email = ?").bind(email).first();
    expect(row).toBeNull();
  });

  it("requests from one network are counted, so its answers stop at the network's own limit", async () => {
    const ip = freshIp();
    const mails = stubMail();
    const got: number[] = [];
    for (let i = 0; i < 7; i++) {
      got.push((await call("/account/email/start", { body: { email: freshEmail("many") }, headers: { "CF-Connecting-IP": ip }, env: ON })).status);
    }
    expect(got).toEqual([403, 403, 403, 403, 403, 429, 429]);
    expect(mails).toHaveLength(0);
  });

  it("refuses at the code too, when the invite was taken away after the code went out", async () => {
    const email = freshEmail("gone"), ip = freshIp();
    await storedCode(email, ip, "123456");
    const a = await newAccount({ trial: false });
    const r = await call("/account/email/verify", { body: { email, code: "123456" }, token: a.token, env: ON, headers: { "CF-Connecting-IP": ip } });
    expect(r.status).toBe(403);
    expect(r.data).toEqual(REFUSED);
    expect(await accountsWith(email)).toBe(0);
    // nor is it attached to the caller's anonymous account
    const row = await env.DB.prepare("SELECT email FROM accounts WHERE account_id = ?").bind(a.id).first<{ email: string | null }>();
    expect(row!.email).toBeNull();
  });

  it("an invited address and one with an account get the same answer, and a code", async () => {
    const inv = freshEmail("inv");
    await invite(inv);
    const old = await signedInAccount(freshEmail("has"));
    const a = await signInByCode(inv), b = await signInByCode(old.email);
    expect([a.start.status, b.start.status]).toEqual([200, 200]);
    expect(a.start.data).toEqual(b.start.data);
    expect([a.mails.length, b.mails.length]).toEqual([1, 1]);
  });

  it("an invited e-mail creates its account with the Tester allowance, not the trial", async () => {
    const email = freshEmail("Tester");               // the list keeps it lowercased; the person may type capitals
    await invite(email);
    const r = (await signInByCode(email)).verify;
    expect(r.status).toBe(200);
    expect(r.data.token).toBeTruthy();
    const u = await call("/me/usage", { token: r.data.token, env: ON });
    expect(u.data.access).toBe("trial");
    expect(u.data.trial).toMatchObject({ state: "active", resumes_left: 10, resumes_total: 10, tester: true });
    const now = Math.floor(Date.now() / 1000);
    expect(Math.abs(u.data.trial.ends_at - (now + 14 * DAY_SECONDS))).toBeLessThan(30);
    expect(u.data.trial_interview_seconds).toBe(300);
    expect(u.data.recorded_left).toBe(3);
    const row = await env.DB.prepare("SELECT tester FROM accounts WHERE account_id = ?").bind(r.data.account_id).first<{ tester: number }>();
    expect(row!.tester).toBe(1);
  });

  it("the Tester allowance is once per invited e-mail: delete the account, sign in again, no second one (findings 21, 22)", async () => {
    const email = freshEmail("again");
    await invite(email);
    const first = (await signInByCode(email)).verify;
    expect(first.status).toBe(200);
    expect((await call("/me/usage", { token: first.data.token, env: ON })).data.trial.tester).toBe(true);
    const del = await call("/account/delete", { token: first.data.token, body: { email } });
    expect(del.status).toBe(200);
    for (const spelling of [email, email.replace("@", "+2@")]) {
      if (spelling !== email) await invite(spelling);           // a +tag form of the same inbox, invited too
      const again = (await signInByCode(spelling)).verify;
      expect(again.status, spelling).toBe(200);                 // still let in: the invite stands
      const row = await env.DB.prepare("SELECT tester, trial_started_at, trial_ended_reason FROM accounts WHERE account_id = ?")
        .bind(again.data.account_id).first<{ tester: number; trial_started_at: number | null; trial_ended_reason: string | null }>();
      expect(row, spelling).toEqual({ tester: 0, trial_started_at: null, trial_ended_reason: "email" });
      const u = await call("/me/usage", { token: again.data.token, env: ON });
      expect(u.data.trial.state, spelling).toBe("ended");
      await call("/account/delete", { token: again.data.token, body: { email: spelling } });
    }
  });

  it("an account that already has its e-mail signs in as before, invited or not", async () => {
    const a = await signedInAccount(freshEmail("old"));
    const r = (await signInByCode(a.email)).verify;
    expect(r.status).toBe(200);
    expect(r.data.account_id).toBe(a.id);
  });

  it("with the switch off, anyone can sign up and gets the normal free trial", async () => {
    const r = (await signInByCode(freshEmail(), { env: { INVITE_ONLY: "0" } })).verify;
    expect(r.status).toBe(200);
    const u = await call("/me/usage", { token: r.data.token });
    expect(u.data.trial).toMatchObject({ state: "active", resumes_total: 3 });
    expect(u.data.trial.tester).toBeUndefined();
  });

  it("a wrong code is still just a wrong code for an uninvited address (the proof comes first)", async () => {
    const email = freshEmail(), ip = freshIp();
    await storedCode(email, ip, "123456");
    const r = await call("/account/email/verify", { body: { email, code: "000000" }, env: ON, headers: { "CF-Connecting-IP": ip } });
    expect(r.status).toBe(400);
    expect(r.data.reason).toBe("bad_code");
  });
});

// ---- Google ----------------------------------------------------------------------------------- //

const APP = "http://127.0.0.1:57000/account/google/done?via=browser&n=abc";
async function raw(path: string, headers: Record<string, string> = {}, extra: Partial<Env> = {}) {
  return worker.fetch(new Request(`https://broker.test${path}`, { headers: { "CF-Connecting-IP": freshIp(), ...headers } }),
                      { ...env, ...GOOGLE, ...ON, ...extra } as Env);
}
async function google(email: string, extra: Partial<Env> = {}) {
  const s = await raw(`/account/google/start?redirect=${encodeURIComponent(APP)}`, {}, extra);
  const state = new URL(s.headers.get("Location")!).searchParams.get("state")!;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url !== GOOGLE_TOKEN) throw new Error(`unexpected fetch ${req.url}`);
    const enc = (x: unknown) => btoa(JSON.stringify(x)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const claims = { aud: GOOGLE.GOOGLE_CLIENT_ID, iss: "https://accounts.google.com", email, email_verified: true };
    return Response.json({ id_token: `${enc({ alg: "RS256" })}.${enc(claims)}.sig` });
  });
  const r = await raw(`/account/google/callback?state=${encodeURIComponent(state)}&code=abc`, { Cookie: `${STATE_COOKIE}=${state}` }, extra);
  vi.restoreAllMocks();
  return r.headers.get("Location") ?? "";
}

describe("the invite gate: Google", () => {
  it("refuses a new uninvited Google e-mail back to the app with #error=invite_required, and makes no account", async () => {
    const email = freshEmail("g");
    const loc = await google(email);
    expect(loc).toBe(`${APP}#error=invite_required`);
    expect(await accountsWith(email)).toBe(0);
  });

  it("lets an invited Google e-mail in as a tester, and an existing account in as before", async () => {
    const inv = freshEmail("ginv");
    await invite(inv);
    expect(await google(inv)).toMatch(/#token=/);
    const row = await env.DB.prepare("SELECT tester, trial_started_at FROM accounts WHERE email = ?").bind(inv)
      .first<{ tester: number; trial_started_at: number }>();
    expect(row).toMatchObject({ tester: 1 });
    expect(row!.trial_started_at).toBeGreaterThan(0);
    const old = await signedInAccount(freshEmail("gold"));
    expect(await google(old.email)).toMatch(/#token=/);
  });
});

// ---- the allowance ----------------------------------------------------------------------------- //

async function tester(o: { ago?: number; used?: number } = {}) {
  const email = freshEmail("t");
  await invite(email);
  const a = await signedInAccount(email);
  const now = Math.floor(Date.now() / 1000);
  // signedInAccount puts the account on a free trial: make it a tester's instead
  await env.DB.prepare("UPDATE accounts SET tester = 1, trial_started_at = ?, trial_resumes_used = ? WHERE account_id = ?")
    .bind(now - (o.ago ?? 0), o.used ?? 0, a.id).run();
  return a;
}

describe("the Tester allowance", () => {
  it("defaults: 14 days, 10 resumes, 1 live interview of 5 minutes, 3 recorded; pure rules", () => {
    expect(TESTER_DEFAULTS).toEqual({ days: 14, resumes: 10, interviews: 1, interviewMinutes: 5, recorded: 3 });
    expect(testerCaps()).toMatchObject({ seconds: 14 * DAY_SECONDS, resumes: 10, interviews: 1, interviewSeconds: 300, recorded: 3,
                                         tokens: 1_100_000, tester: true });
    // the free trial's caps are unchanged
    expect(trialCaps(EMPTY_STATE)).toMatchObject({ seconds: 7 * DAY_SECONDS, resumes: 3, interviews: 1, interviewSeconds: 300,
                                                   recorded: 1, tokens: 400_000, tester: false });
    // out-of-range or garbage settings fall back to the default
    expect(testerSettingsOf([{ key: "tester_days", value: "30" }, { key: "tester_resumes", value: "0" },
                             { key: "tester_interview_minutes", value: "abc" }, { key: "tester_recorded", value: "5" }]))
      .toEqual({ days: 30, resumes: 10, interviews: 1, interviewMinutes: 5, recorded: 5 });
    const T0 = 1_800_000_000;
    const s = { ...EMPTY_STATE, tester: true, trialStartedAt: T0 - 8 * DAY_SECONDS, trialResumesUsed: 4 };
    expect(trialView(s, T0)).toMatchObject({ state: "active", resumes_left: 6, resumes_total: 10, tester: true });
    expect(trialView({ ...s, trialResumesUsed: 10 }, T0)).toMatchObject({ state: "ended", ended_reason: "resumes", tester: true });
    expect(trialView(s, T0 + 7 * DAY_SECONDS)).toMatchObject({ state: "ended", ended_reason: "time" });
  });

  it("reads its caps from the dashboard's settings, for existing testers too", async () => {
    const a = await tester({ ago: 20 * DAY_SECONDS, used: 1 });
    expect((await call("/me/usage", { token: a.token })).data.access).toBe("preview");    // 20 days > 14
    await setting("tester_days", 30);
    await setting("tester_resumes", 2);
    await setting("tester_recorded", 7);
    const u = await call("/me/usage", { token: a.token });
    expect(u.data.access).toBe("trial");
    expect(u.data.trial).toMatchObject({ state: "active", resumes_left: 1, resumes_total: 2, tester: true });
    expect(u.data.recorded_left).toBe(7);
    // the last resume, then none: the refusal thanks the tester
    expect((await call("/llm/package", { token: a.token, body: {} })).status).toBe(200);
    const r = await call("/llm/package", { token: a.token, body: {} });
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("trial_ended");
    expect(r.data.error).toBe("Your test is complete. Thank you!");
  });

  it("allows as many live interviews as the settings say, each as long as they say", async () => {
    await setting("tester_interviews", 2);
    await setting("tester_interview_minutes", 10);
    const a = await tester();
    const sent: any[] = [];
    let n = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      const text = await req.text();
      sent.push({ url: req.url, body: text ? JSON.parse(text) : null });
      n++;
      return Response.json({ conversation_id: `c_t${n}_${a.id}`, conversation_url: `https://tavus.daily.co/c${n}`, meeting_token: "mt" });
    });
    const TAVUS = { TAVUS_API_KEY: "tvs-test-not-real" };
    const first = await call("/avatar/session/start", { token: a.token, body: {}, env: TAVUS });
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ trial: true, max_seconds: 600, remaining: 600 });
    expect(sent[0].body.properties.max_call_duration).toBe(660);
    const beat = await call("/avatar/heartbeat", { token: a.token, body: { seconds: 120, conversation_id: first.data.provider_session_id },
                                                   env: TAVUS });
    expect(beat.data).toMatchObject({ trial: true, remaining: 480, stop: false, charged: 0 });
    expect((await call("/me/usage", { token: a.token })).data.trial_interview_seconds).toBe(600);
    expect((await call("/avatar/session/start", { token: a.token, body: {}, env: TAVUS })).status).toBe(200);
    expect((await call("/me/usage", { token: a.token })).data.trial_interview_seconds).toBe(0);
    const third = await call("/avatar/session/start", { token: a.token, body: {}, env: TAVUS });
    expect(third.status).toBe(402);
    expect(third.data).toMatchObject({ reason: "tester_limit", what: "interview", cause: "trial_interview_used", tester: true,
                                       error: "You've used your live interview for this test." });
    // never credit or a plan: no price, no wallet
    expect(third.data.price_cents).toBeUndefined();
    expect(third.data.balance_cents).toBeUndefined();
  });

  it("recorded interviews: the tester's 3, then tester_limit, never credit or a plan", async () => {
    const a = await tester();
    for (let i = 0; i < 3; i++) expect((await call("/interview/recorded", { token: a.token, method: "POST" })).status).toBe(200);
    const over = await call("/interview/recorded", { token: a.token, method: "POST" });
    expect(over.status).toBe(402);
    expect(over.data).toMatchObject({ reason: "tester_limit", what: "recorded", cause: "trial_recorded_used", tester: true,
                                      error: "You've used your recorded interviews for this test." });
    expect(over.data.price_cents).toBeUndefined();
  });

  it("an ended tester's start is thanked, never offered credit", async () => {
    const a = await tester({ ago: 15 * DAY_SECONDS });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Tavus must not be called"); });
    const r = await call("/avatar/session/start", { token: a.token, body: {}, env: { TAVUS_API_KEY: "tvs-test-not-real" } });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ reason: "trial_ended", tester: true, error: "Your test is complete. Thank you!" });
    expect(r.data.price_cents).toBeUndefined();
  });

  it("gets no free trial reminder e-mails", async () => {
    const a = await tester({ ago: 13 * DAY_SECONDS + 3600 });
    const { trialsToRemind } = await import("../src/trial");
    const due = await trialsToRemind(env.DB, Math.floor(Date.now() / 1000), "last", 500);
    expect(due.map((d) => d.account_id)).not.toContain(a.id);
  });
});

// ---- pure helpers -------------------------------------------------------------------------------- //

describe("helpers", () => {
  it("reads a pasted list: commas, new lines, spaces, duplicates, junk", () => {
    expect(parseEmails("A@x.com, b@y.org\n<c@z.io>; a@X.com  not-an-email\n\n")).toEqual({
      emails: ["a@x.com", "b@y.org", "c@z.io"], bad: ["not-an-email"] });
  });

  it("a month is a calendar month on the Chicago clock", () => {
    // midnight Dec 1 in Chicago is 06:00 UTC (CST); midnight Jul 1 is 05:00 UTC (CDT)
    expect(chicagoMidnight(2026, 12, 1)).toBe(Date.UTC(2026, 11, 1, 6) / 1000);
    expect(chicagoMidnight(2026, 7, 1)).toBe(Date.UTC(2026, 6, 1, 5) / 1000);
    // 03:00 UTC on Dec 1 is still Nov 30 in Chicago
    const late = chicagoMonth(Date.UTC(2026, 11, 1, 3));
    expect(late.key).toBe("2026-11");
    expect(late.start).toBe(chicagoMidnight(2026, 11, 1));
    expect(late.end).toBe(Date.UTC(2026, 11, 1, 6) / 1000);
    const dec = chicagoMonth(Date.UTC(2026, 11, 1, 7));
    expect(dec).toMatchObject({ key: "2026-12", label: "December 2026" });
    expect(dec.end).toBe(Date.UTC(2027, 0, 1, 6) / 1000);
  });

  it("the minutes card: used, left, and the warning under 10 minutes", () => {
    const m = { key: "2026-12", label: "December 2026" };
    expect(minutesView(5 * 60 + 1, 2, 20, m)).toMatchObject({ used_minutes: 6, left_minutes: 14, level: "ok", budget: 20 });
    expect(minutesView(11 * 60, 3, 20, m)).toMatchObject({ used_minutes: 11, left_minutes: 9, level: "warn" });
    expect(minutesView(25 * 60, 5, 20, m)).toMatchObject({ used_minutes: 25, left_minutes: 0, level: "bad" });
  });

  it("counts this Chicago month's rooms from the broker's own records, capped at each room's hard stop", async () => {
    await env.DB.prepare("DELETE FROM avatar_sessions").run();
    const nowMs = Date.UTC(2026, 11, 17, 18);           // Dec 17, noon in Chicago
    const now = nowMs / 1000;
    const dec1 = chicagoMidnight(2026, 12, 1);
    const add = (id: string, started: number, ended: number, trial = 0, max = 0) =>
      env.DB.prepare("INSERT INTO avatar_sessions(conversation_id, user, started, ended, trial, max_seconds) VALUES(?, 'u', ?, ?, ?, ?)")
        .bind(id, started, ended, trial, max).run();
    await add("before", dec1 - 60, dec1 + 600);              // started in November: not this month
    await add("paid", dec1 + 100, dec1 + 100 + 15 * 60);      // 15 minutes
    await add("trial", dec1 + 5000, dec1 + 5000 + 900, 1);    // ran long: capped at the trial's 6 minutes
    await add("open", now - 120, 0, 1, 600);                  // still open: 2 minutes so far
    const m = await interviewMinutes(env.DB, nowMs);
    expect(m.budget).toBe(INTERVIEW_BUDGET_DEFAULT);
    expect(m.rooms).toBe(3);
    expect(m.used_seconds).toBe(15 * 60 + 360 + 120);
    expect(m).toMatchObject({ used_minutes: 23, left_minutes: 0, level: "bad" });
    await setting("interview_budget_minutes", 30);
    expect(await interviewMinutes(env.DB, nowMs)).toMatchObject({ budget: 30, left_minutes: 7, level: "warn" });
    await env.DB.prepare("DELETE FROM avatar_sessions").run();
  });
});

// ---- the admin dashboard ------------------------------------------------------------------------ //

const TEAM = "sjteam", ISS = "https://sjteam.cloudflareaccess.com", AUD = "aud-tag-0123456789abcdef", ADMIN = "kofi@example.com";
const CFG: Partial<Env> = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: ADMIN, INVITE_ONLY: "1" };
const HOST = "https://admin.sponsorjobs.ai";
const enc = new TextEncoder();
const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
let keys: CryptoKeyPair;
let jwks: unknown;
beforeAll(async () => {
  keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
  jwks = { keys: [{ kid: "kid-1", kty: "RSA", alg: "RS256", use: "sig", n: pub.n, e: pub.e }] };
});
async function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "kid-1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: ISS, email: ADMIN, iat: now, nbf: now - 5, exp: now + 600, sub: "u1" }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}
function stubWorld() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const u = new Request(input as RequestInfo, init as RequestInit).url;
    if (u === `${ISS}/cdn-cgi/access/certs`) return Response.json(jwks);
    if (u.startsWith("https://api.stripe.com/")) return Response.json({ data: [] });
    if (u.startsWith("https://feed.sponsorjobs.ai/")) return Response.json({ generated_at: new Date().toISOString(), count: 1 });
    if (u.startsWith("https://api.github.com/")) return Response.json({ workflow_runs: [] });
    throw new Error(`unexpected fetch ${u}`);
  });
}
async function get(path: string, extra: Partial<Env> = {}) {
  const res = await worker.fetch(new Request(`${HOST}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await jwt() } }),
    { ...env, ...CFG, ...extra } as Env);
  return { status: res.status, text: await res.text() };
}
async function post(path: string, form: Record<string, string>, origin: string | null = HOST) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await jwt(), "content-type": "application/x-www-form-urlencoded" };
  if (origin) headers.Origin = origin;
  const res = await worker.fetch(new Request(`${HOST}${path}`, { method: "POST", headers, body: new URLSearchParams(form).toString() }),
    { ...env, ...CFG } as Env);
  const loc = new URL(res.headers.get("location") ?? "/", HOST);
  return { status: res.status, ok: loc.searchParams.get("ok"), err: loc.searchParams.get("err"), hash: loc.hash };
}
const invited = async (email: string) => Boolean(await env.DB.prepare("SELECT 1 AS x FROM tester_invites WHERE email = ?").bind(email).first());

describe("the Testers page", () => {
  it("invites a pasted list, says what happened, and keeps an audit row", async () => {
    stubWorld();
    const a = freshEmail("adm"), b = freshEmail("adm");
    const r = await post("/testers/add", { emails: `${a.toUpperCase()},\n${b}\nnope`, note: "Friends of the founder" });
    expect(r.status).toBe(303);
    expect(r.ok).toBe("2 invited, 1 not an e-mail.");
    expect(await invited(a)).toBe(true);
    const again = await post("/testers/add", { emails: a, note: "" });
    expect(again.ok).toBe("0 invited, 1 already on the list.");
    const row = await env.DB.prepare("SELECT note, added_by FROM tester_invites WHERE email = ?").bind(b).first();
    expect(row).toEqual({ note: "Friends of the founder", added_by: ADMIN });
    const log = await env.DB.prepare("SELECT detail FROM admin_actions WHERE action = 'invite_add' ORDER BY id DESC LIMIT 1").first<{ detail: string }>();
    expect(log!.detail).toContain(a);
    expect((await post("/testers/add", { emails: "" })).err).toBe("Paste one or more e-mails first.");
  });

  it("needs this host's own origin", async () => {
    stubWorld();
    const r = await post("/testers/add", { emails: freshEmail() }, "https://evil.example");
    expect(r.status).toBe(403);
  });

  it("lists invites with each one's status and usage, and removing one keeps its account", async () => {
    stubWorld();
    const waiting = freshEmail("waiting");
    await invite(waiting);
    const t = await tester();
    await env.DB.prepare("UPDATE accounts SET trial_resumes_used = 3 WHERE account_id = ?").bind(t.id).run();
    const page = await get("/testers");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Invite-only is on");
    expect(page.text).toContain("Live Interview Minutes");
    expect(page.text).toContain("Tester Allowance");
    const rowOf = (email: string) => page.text.slice(page.text.indexOf(email), page.text.indexOf("</tr>", page.text.indexOf(email)));
    expect(rowOf(waiting)).toContain("Invited");
    expect(rowOf(t.email)).toContain("Active");
    expect(rowOf(t.email)).toContain("3 of 10");
    expect(rowOf(t.email)).toContain("0 of 1");
    expect(rowOf(t.email)).toContain("0 of 3");

    const r = await post("/testers/remove", { email: t.email });
    expect(r.ok).toBe("Invite removed. An account it already made keeps working.");
    expect(await invited(t.email)).toBe(false);
    expect((await call("/me/usage", { token: t.token })).data.trial.tester).toBe(true);
    const after = await get("/testers");
    expect(after.text).toContain("Invite removed");
    expect((await post("/testers/remove", { email: t.email })).err).toBe("That e-mail was not on the list.");
  });

  it("saves the five numbers and the budget, refusing out-of-range values", async () => {
    stubWorld();
    const form = { days: "21", resumes: "12", interviews: "2", interviewMinutes: "8", recorded: "4", budget: "250" };
    const r = await post("/testers/settings", form);
    expect(r.ok).toBe("Settings saved. They apply to every tester now.");
    expect(r.hash).toBe("#settings");
    const rows = await env.DB.prepare("SELECT key, value, updated_by FROM admin_settings WHERE key LIKE 'tester_%' OR key = 'interview_budget_minutes' ORDER BY key").all();
    expect(rows.results).toEqual([
      { key: "interview_budget_minutes", value: "250", updated_by: ADMIN },
      { key: "tester_days", value: "21", updated_by: ADMIN }, { key: "tester_interview_minutes", value: "8", updated_by: ADMIN },
      { key: "tester_interviews", value: "2", updated_by: ADMIN }, { key: "tester_recorded", value: "4", updated_by: ADMIN },
      { key: "tester_resumes", value: "12", updated_by: ADMIN },
    ]);
    expect((await post("/testers/settings", form)).ok).toBe("Nothing changed.");
    expect((await post("/testers/settings", { ...form, interviewMinutes: "45" })).err).toBe("Minutes per live interview must be 1 to 20.");
    expect((await post("/testers/settings", { ...form, days: "x" })).err).toBe("Days must be 1 to 90.");
    const page = await get("/testers");
    expect(page.text).toContain('name="resumes" value="12"');
    expect(page.text).toContain("of 250 min used");
  });

  it("a tester's own page shows the Tester caps from the settings, not the trial's", async () => {
    stubWorld();
    await setting("tester_resumes", 12);
    await setting("tester_interviews", 2);
    const t = await tester({ used: 4 });
    const page = await get(`/users/${encodeURIComponent(t.id)}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain("Tester Resumes");
    expect(page.text).toContain("4 / 12");
    expect(page.text).not.toContain("Trial Resumes");
    expect(page.text).toContain("0 of 2, 5 min each");
    expect(page.text).toContain("0 of 3");
    expect(page.text).toContain("Active, 4 of 12 resumes");
  });

  it("the overview shows the live interview minutes card, and testers count as Tester", async () => {
    stubWorld();
    await tester();
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Live Interview Minutes");
    expect(page.text).toContain("Change the budget");
    const users = await get("/users");
    expect(users.text).toContain("Tester");
  });
});
