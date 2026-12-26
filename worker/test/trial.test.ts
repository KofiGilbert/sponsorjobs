// The free trial (owner decision 2026-12-08): 3 tailored resumes or 7 days, whichever comes first,
// started by a confirmed e-mail, once per e-mail and once per computer. Before and after it the
// account is a PREVIEW: no AI, 10 jobs (the feed and search halves are in feed.test.ts and
// search.test.ts). A running trial is the whole app with caps (Maud, Autofill, assisted apply, one
// 5 minute live interview in avatar.test.ts); the apply agent is paid only. The "ends tomorrow"
// reminder goes out once from the hourly cron.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { RESEND_API } from "../src/mailer";
import {
  accessOf, DAY_SECONDS, EMPTY_STATE, PLANS, previewRefusal, QuotaExceeded, requireLlm, requireTrialChat, status,
  TRIAL_FINISH_GRACE, TRIAL_OTHER_USED_MESSAGE, READ_FILE_CALLS_PER_DAY, TRIAL_RESUME_RESERVE_TOKENS, TRIAL_SECONDS, trialView,
} from "../src/metering";
import {
  canonicalTrialEmail, deviceFrom, endDay, reminderMail, sendTrialReminders, startTrialIfEligible,
  trialsToRemind,
} from "../src/trial";
import worker from "../src/index";
import { trialLine } from "../src/admin_pages";
import { call, env, freshIp, givePass, newAccount, okReply, previewAccount, startTrial, stubAnthropic } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const T0 = 1_780_000_000;
const NO_ENV = {};
const trial = (over: Partial<typeof EMPTY_STATE> = {}) => ({ ...EMPTY_STATE, hasEmail: true, trialStartedAt: T0, ...over });
const reasonOf = (f: () => void) => { try { f(); } catch (e) { return (e as QuotaExceeded).reason; } return null; };

describe("the trial's rules (pure)", () => {
  it("none, then active, then ended by time or by resumes", () => {
    expect(trialView(EMPTY_STATE, T0)).toEqual({ state: "none", ends_at: null, resumes_left: 3, resumes_total: 3, ended_reason: null });
    expect(accessOf(EMPTY_STATE, T0)).toBe("preview");
    expect(trialView(trial(), T0)).toEqual({ state: "active", ends_at: T0 + 7 * DAY_SECONDS, resumes_left: 3, resumes_total: 3,
                                             ended_reason: null });
    expect(accessOf(trial(), T0 + TRIAL_SECONDS - 1)).toBe("trial");
    expect(trialView(trial({ trialResumesUsed: 2 }), T0).resumes_left).toBe(1);
    // 7 days: over at exactly start + 7 days
    expect(accessOf(trial(), T0 + TRIAL_SECONDS)).toBe("preview");
    expect(trialView(trial({ trialResumesUsed: 1 }), T0 + TRIAL_SECONDS))
      .toEqual({ state: "ended", ends_at: T0 + TRIAL_SECONDS, resumes_left: 0, resumes_total: 3, ended_reason: "time" });
    // 3 resumes: over at the third start, whatever the day
    expect(accessOf(trial({ trialResumesUsed: 3 }), T0 + 60)).toBe("preview");
    expect(trialView(trial({ trialResumesUsed: 3 }), T0 + 9 * DAY_SECONDS).ended_reason).toBe("resumes");
    // an e-mail or a computer that already had one
    for (const why of ["email", "device", "paid_before"]) {
      expect(trialView({ ...EMPTY_STATE, trialEndedReason: why }, T0))
        .toEqual({ state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: why });
    }
  });

  it("a paid plan is paid, trial or not; once it ends, the account had a plan and gets no trial", () => {
    const paid = { ...EMPTY_STATE, plan: "standard_monthly", passUntil: T0 + 99 };
    expect(accessOf(paid, T0)).toBe("paid");
    expect(accessOf(paid, T0 + 99)).toBe("preview");
    expect(trialView(paid, T0 + 99)).toMatchObject({ state: "ended", ended_reason: "paid_before" });
    expect(previewRefusal(paid, T0 + 99).message).toBe("Your subscription was cancelled. Renew to keep going.");
    // a trial that ran before the plan keeps its own story
    expect(trialView({ ...paid, trialStartedAt: T0 - 30 * DAY_SECONDS }, T0 + 99).ended_reason).toBe("time");
    expect(accessOf({ ...paid, trialStartedAt: T0 - 30 * DAY_SECONDS }, T0)).toBe("paid");
  });

  it("the preview has no AI: trial_not_started before a trial, trial_ended after; plain words, no own key", () => {
    expect(reasonOf(() => requireLlm(EMPTY_STATE, T0, 1))).toBe("trial_not_started");
    expect(reasonOf(() => requireLlm(trial(), T0 + TRIAL_SECONDS, 1))).toBe("trial_ended");
    expect(reasonOf(() => requireLlm(trial({ trialResumesUsed: 3 }), T0, 1))).toBe("trial_ended");
    expect(reasonOf(() => requireLlm(trial(), T0, 1))).toBeNull();
    const messages = [
      previewRefusal(EMPTY_STATE, T0), previewRefusal(trial(), T0 + TRIAL_SECONDS),
      previewRefusal({ ...EMPTY_STATE, trialEndedReason: "email" }, T0),
      previewRefusal({ ...EMPTY_STATE, trialEndedReason: "device" }, T0),
    ].map((e) => e.message);
    expect(messages).toEqual([
      "Start your free trial to tailor resumes.",
      "Your free trial has ended. Choose a plan to keep going.",
      "This email already had a free trial. Choose a plan to keep going.",
      "This computer already had a free trial. Choose a plan to keep going.",
    ]);
    for (const m of messages) {
      expect(m).not.toMatch(/own|key|[-–—]/i);
    }
  });

  it("a resume started in the trial may finish: its AI keeps working for the grace window", () => {
    const last = trial({ trialResumesUsed: 3, trialLastPackage: T0 + 100 });
    expect(accessOf(last, T0 + 200)).toBe("preview");                        // the board is the preview...
    expect(reasonOf(() => requireLlm(last, T0 + 200, 1))).toBeNull();         // ...but the resume finishes
    expect(reasonOf(() => requireLlm(last, T0 + 100 + TRIAL_FINISH_GRACE, 1))).toBe("trial_ended");
    // the same at the 7 day end
    const late = trial({ trialResumesUsed: 1, trialLastPackage: T0 + TRIAL_SECONDS - 60 });
    expect(reasonOf(() => requireLlm(late, T0 + TRIAL_SECONDS + 60, 1))).toBeNull();
    // and the trial's token cap still holds then
    expect(reasonOf(() => requireLlm({ ...late, trialTokens: PLANS.free!.llmTokenCap! }, T0 + TRIAL_SECONDS + 60, 1)))
      .toBe("token_cap");
  });

  it("the trial's allowances: 3 resumes, 1 recorded interview, no apply agent, the cheap model", () => {
    const st = status(trial(), T0, NO_ENV);
    expect(st).toMatchObject({ access: "trial", tier: "free", packages_left: 3, recorded_left: 1, finishes_left: 0,
                               finishes_limit: 0, llm_model: "claude-haiku-4-5", preview_size: 10 });
    expect(status(EMPTY_STATE, T0, NO_ENV)).toMatchObject({ access: "preview", packages_left: 0, recorded_left: 0,
                                                             finishes_left: 0, trial: { state: "none" } });
  });

  it("canonical e-mail for the one-trial rule: case, +tags and Gmail dots", () => {
    expect(canonicalTrialEmail(" Kofi.G+jobs@GMail.com ")).toBe("kofig@gmail.com");
    expect(canonicalTrialEmail("k.o.f.i.g@googlemail.com")).toBe("kofig@gmail.com");
    expect(canonicalTrialEmail("first.last+x@school.edu")).toBe("first.last@school.edu");
  });

  it("the device header: 64 hex only, lowercased", () => {
    const h = (v: string) => deviceFrom(new Request("https://x/", { headers: { "X-SJ-Device": v } }));
    expect(h("A".repeat(64))).toBe("a".repeat(64));
    expect(h("a".repeat(63))).toBeNull();
    expect(h("my-laptop")).toBeNull();
    expect(deviceFrom(new Request("https://x/"))).toBeNull();
  });
});

// ---- starting a trial ----------------------------------------------------------------------- //

let seq = 0;
const freshEmail = () => `trial${++seq}.${Date.now()}@example.com`;
const dev = () => crypto.getRandomValues(new Uint8Array(32)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");
const MAIL: Partial<Env> = { RESEND_API_KEY: "re_test_not_real" };
const nowS = () => Math.floor(Date.now() / 1000);

/** Sign in with an e-mail code, as the app does, from a device. */
async function emailSignIn(email: string, o: { token?: string; device?: string | null } = {}) {
  const mails: any[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url !== RESEND_API) throw new Error(`unexpected fetch ${req.url}`);
    mails.push(await req.json());
    return new Response("{}", { status: 200 });
  });
  const headers: Record<string, string> = { "CF-Connecting-IP": freshIp() };
  if (o.device) headers["X-SJ-Device"] = o.device;
  expect((await call("/account/email/start", { body: { email }, headers, env: MAIL })).status).toBe(200);
  const code = /\b(\d{6})\b/.exec(mails.at(-1)!.text)![1]!;
  const r = await call("/account/email/verify", { body: { email, code }, token: o.token, headers, env: MAIL });
  vi.restoreAllMocks();
  expect(r.status).toBe(200);
  return r.data as { token: string; account_id: string };
}
const usage = async (token: string, device?: string) =>
  (await call("/me/usage", { token, headers: device ? { "X-SJ-Device": device } : {} })).data;

describe("the trial starts with a confirmed e-mail", () => {
  it("an e-mail code starts it on the device's account; /me/usage shows it", async () => {
    const d = dev();
    const anon = await previewAccount();
    expect((await usage(anon.token)).trial.state).toBe("none");
    const r = await emailSignIn(freshEmail(), { token: anon.token, device: d });
    expect(r.account_id).toBe(anon.id);
    const u = await usage(r.token);
    expect(u.access).toBe("trial");
    expect(u.trial).toMatchObject({ state: "active", resumes_left: 3, resumes_total: 3, ended_reason: null });
    expect(u.trial.ends_at - nowS()).toBeGreaterThan(7 * DAY_SECONDS - 60);
    // only hashes are stored
    const claims = await env.DB.prepare("SELECT key FROM trial_claims WHERE account_id = ?").bind(anon.id).all<{ key: string }>();
    expect(claims.results.map((c) => c.key.slice(0, 1) + c.key.length).sort()).toEqual(["d66", "e66"]);
    expect(claims.results.map((c) => c.key).join()).not.toContain("example.com");
  });

  it("the same computer cannot start a second trial on another e-mail", async () => {
    const d = dev();
    await emailSignIn(freshEmail(), { device: d });
    const second = await emailSignIn(freshEmail(), { device: d });
    const u = await usage(second.token);
    expect(u.access).toBe("preview");
    expect(u.trial).toEqual({ state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "device" });
    const r = await call("/llm/complete", { token: second.token, body: { prompt: "hi" } });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ reason: "trial_ended", error: "This computer already had a free trial. Choose a plan to keep going." });
  });

  it("the same inbox under another spelling cannot start a second trial", async () => {
    const base = `tr${++seq}x${Date.now()}`;
    await emailSignIn(`${base}@gmail.com`, { device: dev() });
    const again = await emailSignIn(`${base.slice(0, 2)}.${base.slice(2)}+jobs@gmail.com`, { device: dev() });
    expect((await usage(again.token)).trial.ended_reason).toBe("email");
  });

  it("an address on the company's mail domain never starts a trial, and claims nothing", async () => {
    for (const email of [`al${++seq}x${Date.now()}@sponsorjobs.ai`, `al${++seq}@mail.sponsorjobs.ai`, "support@SponsorJobs.ai."]) {
      const { id } = await newAccount({ trial: false });
      await env.DB.prepare("UPDATE accounts SET email = ? WHERE account_id = ?").bind(email, id).run();
      expect(await startTrialIfEligible(env.DB, id, nowS(), dev())).toBe("email");
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM trial_claims WHERE account_id = ?").bind(id)
        .first<{ n: number }>();
      expect(n!.n).toBe(0);
      expect(await startTrialIfEligible(env.DB, id, nowS(), dev())).toBe("skipped");   // marked for good
    }
  });

  it("a refused start claims nothing: the fresh e-mail can still start a trial on another computer", async () => {
    const used = dev();
    await emailSignIn(freshEmail(), { device: used });
    const email = freshEmail();
    const a = await emailSignIn(email, { device: used });
    expect((await usage(a.token)).trial.ended_reason).toBe("device");
    // that account is marked for good, but the e-mail itself was not burned
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM trial_claims WHERE account_id = ?").bind(a.account_id)
      .first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it("signing in again to an account that has its trial changes nothing", async () => {
    const email = freshEmail();
    const d = dev();
    const first = await emailSignIn(email, { device: d });
    await startTrial(first.account_id, 3 * DAY_SECONDS, 1);
    const again = await emailSignIn(email, { device: dev() });                // another computer, same account
    expect(again.account_id).toBe(first.account_id);
    expect((await usage(again.token)).trial).toMatchObject({ state: "active", resumes_left: 2 });
  });

  it("without the device header the trial starts on the e-mail alone (older app versions)", async () => {
    const r = await emailSignIn(freshEmail(), { device: null });
    expect((await usage(r.token)).access).toBe("trial");
  });

  it("a paid account does not start a trial", async () => {
    const a = await previewAccount();
    await givePass(a.id);
    const r = await emailSignIn(freshEmail(), { token: a.token, device: dev() });
    const u = await usage(r.token);
    expect(u.access).toBe("paid");
    expect(u.trial).toMatchObject({ state: "ended", ended_reason: "paid_before" });
  });

  it("an account that ever had a plan or pass gets no trial when it lapses, nor does its inbox", async () => {
    const base = `lapsed${++seq}x${Date.now()}`;
    const a = await previewAccount();
    await env.DB.prepare("INSERT INTO users(user, plan, pass_until) VALUES(?, 'student_monthly', ?)")
      .bind(a.id, nowS() - 60).run();                                       // the plan ended a minute ago
    const r = await emailSignIn(`${base}@gmail.com`, { token: a.token, device: dev() });
    const u = await usage(r.token, dev());
    expect(u.access).toBe("preview");
    expect(u.trial).toEqual({ state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "paid_before" });
    const c = await call("/llm/complete", { token: r.token, body: { prompt: "hi" } });
    expect(c.status).toBe(402);
    expect(c.data).toMatchObject({ reason: "trial_ended", error: "Your subscription was cancelled. Renew to keep going." });
    // the same inbox under another spelling, on another computer: no trial either
    const other = await emailSignIn(`${base}+new@gmail.com`, { device: dev() });
    expect((await usage(other.token)).trial.ended_reason).toBe("email");
  });

  it("a lapsed account that confirmed its e-mail long ago gets no trial on /me/usage", async () => {
    const a = await previewAccount();
    await env.DB.prepare("UPDATE accounts SET email = ? WHERE account_id = ?").bind(freshEmail(), a.id).run();
    await env.DB.prepare("INSERT INTO users(user, plan, pass_until) VALUES(?, 'pass30', ?)").bind(a.id, nowS() - 86_400).run();
    const u = await usage(a.token, dev());
    expect([u.access, u.trial.state, u.trial.ended_reason]).toEqual(["preview", "ended", "paid_before"]);
    const row = await env.DB.prepare("SELECT trial_started_at, trial_ended_reason FROM accounts WHERE account_id = ?")
      .bind(a.id).first<{ trial_started_at: number | null; trial_ended_reason: string }>();
    expect(row).toEqual({ trial_started_at: null, trial_ended_reason: "paid_before" });
  });

  it("two accounts racing for the same computer: only one trial", async () => {
    const d = dev();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const a = await previewAccount();
      await env.DB.prepare("UPDATE accounts SET email = ? WHERE account_id = ?").bind(freshEmail(), a.id).run();
      ids.push(a.id);
    }
    const out = await Promise.all(ids.map((id) => startTrialIfEligible(env.DB, id, nowS(), d)));
    expect(out.filter((o) => o === "started")).toHaveLength(1);
    expect(out.filter((o) => o === "device")).toHaveLength(3);
  });

  it("Continue with Google carries the device hash from the start to the callback (header or ?device=)", async () => {
    const GOOGLE: Partial<Env> = { GOOGLE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "gsecret" };
    const run = async (email: string, device: string, how: "header" | "query" = "header") => {
      const go = (path: string, headers: Record<string, string>) =>
        worker.fetch(new Request(`https://broker.test${path}`, { headers: { "CF-Connecting-IP": freshIp(), ...headers } }),
                     { ...env, ...GOOGLE } as Env);
      const redirect = `?redirect=${encodeURIComponent("http://127.0.0.1:57000/account/google/done")}`;
      const s = how === "header" ? await go(`/account/google/start${redirect}`, { "X-SJ-Device": device })
                                 : await go(`/account/google/start${redirect}&device=${encodeURIComponent(device)}`, {});
      const state = new URL(s.headers.get("Location")!).searchParams.get("state")!;
      const enc = (x: unknown) => btoa(JSON.stringify(x)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
        id_token: `${enc({ alg: "RS256" })}.${enc({ iss: "https://accounts.google.com", aud: GOOGLE.GOOGLE_CLIENT_ID, email,
                                                    email_verified: true })}.sig` })));
      const r = await go(`/account/google/callback?state=${encodeURIComponent(state)}&code=abc`, { Cookie: `sj_gstate=${state}` });
      vi.restoreAllMocks();
      return decodeURIComponent(r.headers.get("Location")!.split("#token=")[1]!);
    };
    const d = dev();
    expect((await usage(await run(freshEmail(), d))).access).toBe("trial");
    expect((await usage(await run(freshEmail(), d))).trial.ended_reason).toBe("device");
    // the system browser cannot send a header: the same hash as ?device= counts the same
    expect((await usage(await run(freshEmail(), d, "query"))).trial.ended_reason).toBe("device");
    const q = dev();
    expect((await usage(await run(freshEmail(), q, "query"))).access).toBe("trial");
    expect((await usage(await run(freshEmail(), q, "header"))).trial.ended_reason).toBe("device");
    // not 64 lowercase hex: ignored (the trial starts on the e-mail alone)
    for (const bad of [q.toUpperCase(), q.slice(1), "x".repeat(64)]) {
      expect((await usage(await run(freshEmail(), bad, "query"))).access).toBe("trial");
    }
    const stored = await env.DB.prepare("SELECT COUNT(*) AS n FROM trial_claims WHERE key = ?").bind(`d:${q.toUpperCase()}`)
      .first<{ n: number }>();
    expect(stored!.n).toBe(0);
  });
});

describe("the trial starts at sign-up (owner, 2026-12-08: no card)", () => {
  const startedAt = async (id: string) => (await env.DB.prepare("SELECT trial_started_at AS t FROM accounts WHERE account_id = ?")
    .bind(id).first<{ t: number | null }>())!.t;

  it("the e-mail code alone starts it: no card, no other call, and the app's /me/usage finds it running", async () => {
    const before = nowS();
    // emailSignIn fails on any outside call but the mailer, so no payment provider is touched
    const r = await emailSignIn(freshEmail(), { device: dev() });
    const t = await startedAt(r.account_id);
    expect(t).not.toBeNull();
    expect(t!).toBeGreaterThanOrEqual(before - 1);
    const u = await usage(r.token);
    expect([u.access, u.trial.state, u.trial.resumes_left]).toEqual(["trial", "active", 3]);
  });

  it("the 7 days and both reminders count from the sign-in that started it", async () => {
    const r = await emailSignIn(freshEmail(), { device: dev() });
    const t = (await startedAt(r.account_id))!;
    expect((await usage(r.token)).trial.ends_at).toBe(t + TRIAL_SECONDS);
    expect(TRIAL_SECONDS).toBe(7 * DAY_SECONDS);
    // three days before the end, then the day before: both from that start
    expect((await trialsToRemind(env.DB, t + 4 * DAY_SECONDS + 600, "early")).map((x) => x.account_id)).toContain(r.account_id);
    expect((await trialsToRemind(env.DB, t + 4 * DAY_SECONDS - 600, "early")).map((x) => x.account_id)).not.toContain(r.account_id);
    expect((await trialsToRemind(env.DB, t + 6 * DAY_SECONDS + 3600, "last")).map((x) => x.account_id)).toContain(r.account_id);
    expect((await trialsToRemind(env.DB, t + 7 * DAY_SECONDS + 60, "last")).map((x) => x.account_id)).not.toContain(r.account_id);
  });

  it("is idempotent: /me/usage on every app open, a second sign-in and a direct call never move the start", async () => {
    const email = freshEmail();
    const d = dev();
    const r = await emailSignIn(email, { device: d });
    const t = (await startedAt(r.account_id))!;
    for (let i = 0; i < 3; i++) await usage(r.token, d);
    await emailSignIn(email, { device: d });
    expect(await startTrialIfEligible(env.DB, r.account_id, t + 5 * DAY_SECONDS, d)).toBe("skipped");
    expect(await startedAt(r.account_id)).toBe(t);
    const claims = await env.DB.prepare("SELECT COUNT(*) AS n FROM trial_claims WHERE account_id = ?").bind(r.account_id)
      .first<{ n: number }>();
    expect(claims!.n).toBe(2);                                   // one e-mail key, one device key
  });

  it("an ineligible sign-in starts nothing and says why; the app's gate then shows the plans", async () => {
    const d = dev();
    await emailSignIn(freshEmail(), { device: d });
    const second = await emailSignIn(freshEmail(), { device: d });
    expect(await startedAt(second.account_id)).toBeNull();
    const u = await usage(second.token, d);
    expect([u.access, u.trial.state, u.trial.ended_reason]).toEqual(["preview", "ended", "device"]);
  });

  it("an account never signed in stays 'none' (the app's sign-up gate) however often the app opens", async () => {
    const a = await previewAccount();
    for (let i = 0; i < 2; i++) expect((await usage(a.token, dev())).trial.state).toBe("none");
    expect(await startedAt(a.id)).toBeNull();
  });
});

describe("accounts that confirmed an e-mail before the trial existed", () => {
  it("start their trial on their next /me/usage, same rules", async () => {
    const a = await previewAccount();
    await env.DB.prepare("UPDATE accounts SET email = ? WHERE account_id = ?").bind(freshEmail(), a.id).run();
    const d = dev();
    const u = await usage(a.token, d);
    expect(u.access).toBe("trial");
    expect(u.trial.state).toBe("active");
    // a second old account on the same computer gets the device refusal
    const b = await previewAccount();
    await env.DB.prepare("UPDATE accounts SET email = ? WHERE account_id = ?").bind(freshEmail(), b.id).run();
    expect((await usage(b.token, d)).trial.ended_reason).toBe("device");
  });

  it("an anonymous account stays a preview until it confirms an e-mail", async () => {
    const a = await previewAccount();
    const u = await usage(a.token, dev());
    expect([u.access, u.trial.state, u.packages_left]).toEqual(["preview", "none", 0]);
  });
});

// ---- what the trial and the preview may use ------------------------------------------------- //

describe("the routes", () => {
  it("preview: no AI, no resumes, no recorded interview, with the reason", async () => {
    const { token } = await previewAccount();
    const { sent } = stubAnthropic(okReply());
    const c = await call("/llm/complete", { token, body: { prompt: "hi" } });
    expect(c.status).toBe(402);
    expect(c.data).toEqual({ error: "Start your free trial to tailor resumes.", reason: "trial_not_started", tier: "free",
                             access: "preview" });
    const p = await call("/llm/package", { token, method: "POST" });
    expect(p.status).toBe(402);
    expect(p.data).toMatchObject({ reason: "trial_not_started", packages_left: 0, access: "preview" });
    const r = await call("/interview/recorded", { token, method: "POST" });
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("trial_not_started");
    expect(sent).toHaveLength(0);
  });

  it("trial: tailoring works on the cheap model and the tokens count over the whole trial", async () => {
    const { id, token } = await newAccount();
    stubAnthropic(okReply("x", 30, 12));
    const r = await call("/llm/complete", { token, body: { prompt: "hi" } });
    expect(r.status).toBe(200);
    expect(r.data.model).toBe("claude-haiku-4-5");
    expect(r.data.tokens).toEqual({ used: 42, cap: 400_000, over_cap: false });
    const row = await env.DB.prepare("SELECT trial_tokens FROM accounts WHERE account_id = ?").bind(id).first<{ trial_tokens: number }>();
    expect(row!.trial_tokens).toBe(42);
  });

  it("the trial is the whole app: Maud, Autofill and assisted apply work; the apply agent stays paid only", async () => {
    const t = await newAccount();
    const paid = await newAccount();
    await givePass(paid.id);
    stubAnthropic(okReply());
    for (const purpose of ["orb", "chat", "autofill", "apply"]) {
      expect((await call("/llm/complete", { token: t.token, body: { prompt: "hi", purpose } })).status).toBe(200);
      expect((await call("/llm/complete", { token: paid.token, body: { prompt: "hi", purpose } })).status).toBe(200);
    }
    const r = await call("/llm/complete", { token: t.token, body: { prompt: "hi", purpose: "agent" } });
    expect(r.status).toBe(402);
    expect(r.data).toEqual({ error: "This comes with a paid plan.", reason: "paid_only", tier: "free", access: "trial" });
    expect((await call("/llm/complete", { token: paid.token, body: { prompt: "hi", purpose: "agent" } })).status).toBe(200);
    expect((await call("/llm/complete", { token: t.token, body: { prompt: "hi", purpose: "tailor" } })).status).toBe(200);
  });

  it("the preview and an ended trial still get no Maud, Autofill, assisted apply or agent", async () => {
    const preview = await previewAccount();
    const ended = await newAccount();
    await startTrial(ended.id, 7 * DAY_SECONDS + 5);
    // A resume that is only finishing in its grace window does not reopen them either.
    const finishing = await newAccount();
    await startTrial(finishing.id, 0, 3);
    await env.DB.prepare("UPDATE accounts SET trial_last_package = ? WHERE account_id = ?").bind(nowS(), finishing.id).run();
    const { sent } = stubAnthropic(okReply());
    for (const a of [preview, ended, finishing]) {
      for (const purpose of ["orb", "chat", "autofill", "apply", "agent"]) {
        const r = await call("/llm/complete", { token: a.token, body: { prompt: "hi", purpose } });
        expect(r.status).toBe(402);
        expect(r.data).toMatchObject({ reason: "paid_only", error: "This comes with a paid plan.", access: "preview" });
      }
    }
    expect(sent).toHaveLength(0);
    // The finishing resume itself still gets its AI.
    expect((await call("/llm/complete", { token: finishing.token, body: { prompt: "last resume" } })).status).toBe(200);
  });

  it("Maud keeps off the AI the resumes left need: trial_chat_used, while tailoring still works", async () => {
    const { id, token } = await newAccount();
    stubAnthropic(okReply());
    const setTokens = (n: number, used = 0) =>
      env.DB.prepare("UPDATE accounts SET trial_tokens = ?, trial_resumes_used = ? WHERE account_id = ?").bind(n, used, id).run();
    // 3 resumes left: 300k kept back, so Maud may use the pool down to 300k left.
    await setTokens(400_000 - 3 * TRIAL_RESUME_RESERVE_TOKENS);
    expect((await call("/llm/complete", { token, body: { prompt: "hi", purpose: "orb" } })).status).toBe(200);
    await setTokens(400_000 - 3 * TRIAL_RESUME_RESERVE_TOKENS + 1);
    for (const purpose of ["orb", "chat"]) {
      const r = await call("/llm/complete", { token, body: { prompt: "hi", purpose } });
      expect(r.status).toBe(402);
      expect(r.data).toEqual({ error: "Maud has used the chat your free trial includes. Your resumes still have their AI.",
                               reason: "trial_chat_used", tier: "free", access: "trial" });
      expect(r.data.error).not.toMatch(/[\u2013\u2014]/);
    }
    for (const purpose of ["autofill", "apply"]) {
      expect((await call("/llm/complete", { token, body: { prompt: "hi", purpose } })).status).toBe(200);
    }
    // A call with no named part counts as a resume's only while the server has a resume being made:
    // with none, it keeps off the reserve too, whatever it says it is for.
    for (const purpose of ["tailor", "", "agentx"]) {
      const r = await call("/llm/complete", { token, body: { prompt: "hi", purpose, max_tokens: 9_000 } });
      expect(r.status).toBe(402);
      expect(r.data.reason).toBe("trial_chat_used");
      expect(r.data.error).toBe(TRIAL_OTHER_USED_MESSAGE);
    }
    await env.DB.prepare("UPDATE accounts SET trial_last_package = ? WHERE account_id = ?")
      .bind(Math.floor(Date.now() / 1000) - 60, id).run();
    expect((await call("/llm/complete", { token, body: { prompt: "hi", purpose: "tailor" } })).status).toBe(200);
    expect((await call("/llm/complete", { token, body: { prompt: "hi", purpose: "orb" } })).status).toBe(402);
    await env.DB.prepare("UPDATE accounts SET trial_last_package = ? WHERE account_id = ?")
      .bind(Math.floor(Date.now() / 1000) - TRIAL_FINISH_GRACE - 1, id).run();
    expect((await call("/llm/complete", { token, body: { prompt: "hi", purpose: "tailor", max_tokens: 9_000 } })).status).toBe(402);
    // One resume started: only 200k kept back now, so Maud has room again.
    await setTokens(400_000 - 3 * TRIAL_RESUME_RESERVE_TOKENS + 1, 1);
    expect((await call("/llm/complete", { token, body: { prompt: "hi", purpose: "chat" } })).status).toBe(200);
  });

  it("a resume a person adds is still read once Maud's share is used, a few times a day", async () => {
    const { id, token } = await newAccount();
    stubAnthropic(okReply());
    await env.DB.prepare("UPDATE accounts SET trial_tokens = ? WHERE account_id = ?")
      .bind(400_000 - 3 * TRIAL_RESUME_RESERVE_TOKENS + 1, id).run();
    const read = (extra = {}) => call("/llm/complete", { token, body: { system: "Extract the resume.", prompt: "word ".repeat(3_200), max_tokens: 3_000, ...extra } });
    // Maud, a long answer, a conversation and a call with tools stay refused, and take none of the day's reads
    for (const extra of [{ purpose: "chat" }, { purpose: "orb" }, { max_tokens: 3_001 }, { prompt: "word ".repeat(30_000) },
                         { prompt: "", messages: [{ role: "user", content: "hi" }] }]) {
      const r = await read(extra);
      expect([r.status, r.data.reason]).toEqual([402, "trial_chat_used"]);
    }
    for (let i = 0; i < READ_FILE_CALLS_PER_DAY; i++) expect((await read()).status).toBe(200);
    expect((await read()).data.reason).toBe("trial_chat_used");
    // the trial's whole pool still bounds it
    const b = await newAccount();
    await env.DB.prepare("UPDATE accounts SET trial_tokens = 399000 WHERE account_id = ?").bind(b.id).run();
    expect((await call("/llm/complete", { token: b.token, body: { prompt: "word ".repeat(3_200), max_tokens: 3_000 } })).status).toBe(402);
  });

  it("the chat reserve never applies to a paid plan", () => {
    const paid = { ...EMPTY_STATE, plan: "pass30", passUntil: T0 + DAY_SECONDS, trialStartedAt: T0, trialTokens: 399_000 };
    expect(reasonOf(() => requireTrialChat(paid, T0 + 10))).toBeNull();
    expect(reasonOf(() => requireTrialChat(trial({ trialTokens: 399_000 }), T0 + 10))).toBe("trial_chat_used");
    expect(reasonOf(() => requireTrialChat(trial({ trialTokens: 100_000 }), T0 + 10))).toBeNull();
    // 3 x the reserve fits under the trial's pool, or Maud would get nothing at all.
    expect(3 * TRIAL_RESUME_RESERVE_TOKENS).toBeLessThan(PLANS.free!.llmTokenCap!);
  });

  it("the third resume ends the trial, and that resume can still finish", async () => {
    const { token } = await newAccount();
    for (let i = 0; i < 3; i++) expect((await call("/llm/package", { token, method: "POST" })).status).toBe(200);
    const u = await usage(token);
    expect(u.access).toBe("preview");
    expect(u.trial).toMatchObject({ state: "ended", ended_reason: "resumes", resumes_left: 0 });
    stubAnthropic(okReply());
    expect((await call("/llm/complete", { token, body: { prompt: "the last resume" } })).status).toBe(200);
  });

  it("seven days end the trial", async () => {
    const { id, token } = await newAccount();
    await startTrial(id, 7 * DAY_SECONDS + 5);
    const u = await usage(token);
    expect(u.trial).toMatchObject({ state: "ended", ended_reason: "time" });
    const r = await call("/llm/package", { token, method: "POST" });
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("trial_ended");
  });
});

describe("the admin page", () => {
  it("shows the trial in one line", () => {
    const at = (started: number | null, used = 0, why: string | null = null) =>
      trialLine({ trial_started_at: started, trial_resumes_used: used, trial_ended_reason: why }, T0);
    expect(at(null)).toBe("None");
    expect(at(T0 - DAY_SECONDS, 1)).toBe(`Active, 1 of 3 resumes, ends ${new Date((T0 + 6 * DAY_SECONDS) * 1000).toISOString().slice(5, 10)}`);
    expect(at(T0 - 8 * DAY_SECONDS)).toBe("Ended (time)");
    expect(at(T0, 3)).toBe("Ended (resumes)");
    expect(at(null, 0, "device")).toBe("Ended (device)");
    expect(at(null, 0, "paid_before")).toBe("Ended (paid before)");
  });
});

// ---- the reminder --------------------------------------------------------------------------- //

describe("the 'ends tomorrow' reminder", () => {
  /** An account with an e-mail whose trial started `ago` seconds before `now`. */
  async function trialAt(now: number, ago: number, o: { used?: number; reminded?: boolean; email?: boolean } = {}) {
    const a = await previewAccount();
    await env.DB.prepare(
      "UPDATE accounts SET email = ?, trial_started_at = ?, trial_resumes_used = ?, trial_reminded_at = ? WHERE account_id = ?")
      .bind(o.email === false ? null : freshEmail(), now - ago, o.used ?? 0, o.reminded ? now - 10 : null, a.id).run();
    return a.id;
  }

  it("picks the trials that end in the next day, not reminded, with resumes left, no plan", async () => {
    const now = nowS() + 1000 * DAY_SECONDS;            // far ahead, so earlier tests' trials are out of the window
    const due = await trialAt(now, 6 * DAY_SECONDS + 3600);
    const dueLast = await trialAt(now, 7 * DAY_SECONDS - 60);
    const early = await trialAt(now, 5 * DAY_SECONDS);
    const over = await trialAt(now, 7 * DAY_SECONDS + 60);
    const noneLeft = await trialAt(now, 6 * DAY_SECONDS + 3600, { used: 3 });
    const sent = await trialAt(now, 6 * DAY_SECONDS + 3600, { reminded: true });
    const noEmail = await trialAt(now, 6 * DAY_SECONDS + 3600, { email: false });
    const paid = await trialAt(now, 6 * DAY_SECONDS + 3600);
    const { setPass } = await import("../src/store");
    await setPass(env.DB, paid, "standard_monthly", now + 30 * DAY_SECONDS, 0, 60);
    const picked = (await trialsToRemind(env.DB, now)).map((r) => r.account_id);
    expect(picked.sort()).toEqual([due, dueLast].sort());
    for (const id of [early, over, noneLeft, sent, noEmail, paid]) expect(picked).not.toContain(id);
  });

  it("sends once, through the mailer, in plain words with the plans link; a failed send is tried again", async () => {
    const now = nowS() + 2000 * DAY_SECONDS;
    const id = await trialAt(now, 6 * DAY_SECONDS + 7200);
    const mails: any[] = [];
    let fail = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      if (req.url !== RESEND_API) throw new Error(`unexpected fetch ${req.url}`);
      if (fail) return new Response("down", { status: 500 });
      mails.push(await req.json());
      return new Response("{}", { status: 200 });
    });
    const menv = { ...env, ...MAIL } as Env;
    expect(await sendTrialReminders(menv, now)).toEqual({ sent: 0, failed: 1 });
    fail = false;
    expect(await sendTrialReminders(menv, now + 3600)).toEqual({ sent: 1, failed: 0 });
    expect(await sendTrialReminders(menv, now + 7200)).toEqual({ sent: 0, failed: 0 });
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe("Your SponsorJobs trial ends tomorrow");
    expect(mails[0].reply_to).toBe("support@sponsorjobs.ai");
    expect(mails[0].text).toContain("https://sponsorjobs.ai/pricing.html");
    expect(mails[0].html).toContain("https://sponsorjobs.ai/pricing.html");
    expect(mails[0].html).toContain(">Keep full access</a>");
    expect(mails[0].html).toContain("https://sponsorjobs.ai/email-logo.png?v=2");
    expect(mails[0].subject + mails[0].text + mails[0].html).not.toMatch(/[–—]| - /);
    const row = await env.DB.prepare("SELECT trial_reminded_at FROM accounts WHERE account_id = ?").bind(id)
      .first<{ trial_reminded_at: number }>();
    expect(row!.trial_reminded_at).toBe(now + 3600);
  });

  it("without a mailer nothing is sent or marked", async () => {
    const now = nowS() + 3000 * DAY_SECONDS;
    const id = await trialAt(now, 6 * DAY_SECONDS + 7200);
    expect(await sendTrialReminders({ ...env, RESEND_API_KEY: undefined, EMAIL: undefined } as Env, now))
      .toEqual({ sent: 0, failed: 0 });
    expect((await trialsToRemind(env.DB, now)).map((r) => r.account_id)).toContain(id);
  });
});

it("sends the early one three days before the end, once, and the day-before one after it", async () => {
  const now = nowS() + 4000 * DAY_SECONDS;
  const a = await previewAccount();
  const started = now - 4 * DAY_SECONDS - 600;
  await env.DB.prepare("UPDATE accounts SET email = ?, trial_started_at = ?, trial_resumes_used = 1 WHERE account_id = ?")
    .bind(freshEmail(), started, a.id).run();
  expect((await trialsToRemind(env.DB, now, "early")).map((r) => r.account_id)).toEqual([a.id]);
  expect((await trialsToRemind(env.DB, now, "last")).map((r) => r.account_id)).not.toContain(a.id);
  const mails: any[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    mails.push(await new Request(input as RequestInfo, init as RequestInit).json());
    return new Response("{}", { status: 200 });
  });
  const menv = { ...env, ...MAIL } as Env;
  expect(await sendTrialReminders(menv, now)).toEqual({ sent: 1, failed: 0 });
  expect(await sendTrialReminders(menv, now + 3600)).toEqual({ sent: 0, failed: 0 });
  expect(mails[0].subject).toBe(`Your SponsorJobs trial ends ${endDay(started + 7 * DAY_SECONDS).weekday}`);
  expect(await sendTrialReminders(menv, now + 2 * DAY_SECONDS + 1200)).toEqual({ sent: 1, failed: 0 });
  expect(mails[1].subject).toBe("Your SponsorJobs trial ends tomorrow");
});

describe("the reminder's words", () => {
  const ends = Date.UTC(2026, 11, 16, 20) / 1000;          // Wednesday Dec 16, 20:00 UTC (12:00 Pacific)
  it("names the day, what they did, what they lose, the price, and a person to reply to", () => {
    const two = reminderMail("a@b.co", 2, ends, "last", "249,000");
    expect(two.html).toContain("Your trial ends Wednesday, December 16</h1>");
    expect(two.text).toContain("You tailored 2 resumes for jobs that sponsor visas.");
    expect(two.text).toContain("10 jobs instead of all 249,000");
    expect(two.text).not.toContain("stay on your computer");
    expect(two.text).toContain("$29 a month");
    expect(two.text + two.html).not.toContain("Kofi");
    expect(reminderMail("a@b.co", 1, ends, "early", null).text).toContain("1 resume for jobs");
    expect(reminderMail("a@b.co", 1, ends, "early", null).text).toContain("instead of every job");
  });
  it("nudges someone who has not tailored yet to try it", () => {
    const none = reminderMail("a@b.co", 0, ends, "early", "249,000");
    expect(none.subject).toBe("Your SponsorJobs trial ends Wednesday");
    expect(none.html).toContain("3 free resumes left until Wednesday</h1>");
    expect(none.text).toContain("click Tailor");
    expect(none.text + none.html).not.toMatch(/résumé|\bCV\b|[–—]/);
  });
  it("names the Pacific day, so it is never later than the real end for a US reader", () => {
    expect(endDay(Date.UTC(2026, 11, 17, 3) / 1000).weekday).toBe("Wednesday");   // Thu 03:00 UTC = Wed 19:00 PT
  });
});
