// Was Maud's help answer helpful? (src/help_feedback.ts, migration 0033, 2026-12-17, Part 3): the app's
// POST /help/feedback (thumbs up is a count only; thumbs down and no_answer keep the question and the
// answer, never the account id; 40 a Chicago day per account; rows older than 90 days go), and the
// dashboard's "Help answers" tab on the Support page (the 7 day stats, the questions grouped, Mark fixed).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { resetAccessCertCache } from "../src/access";
import { FEEDBACK_DAILY_CAP, GAP_KEEP_DAYS, normQuestion } from "../src/help_feedback";
import { chicagoDayOf } from "../src/metering";
import { call, env, newAccount, signedInAccount } from "./helpers";

// ---- Access for the dashboard (as in support.test.ts) -------------------------------------------- //

const TEAM = "sjteam";
const ISS = "https://sjteam.cloudflareaccess.com";
const AUD = "aud-help-0123456789";
const ADMIN = "kofi@example.com";
const ADMIN_ENV: Partial<Env> = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: ADMIN };
let jwks: unknown;
let key: CryptoKeyPair;
const enc = new TextEncoder();
const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
async function jwt(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: ISS, email: ADMIN, iat: now, nbf: now - 5, exp: now + 600, sub: "u1" }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}
beforeAll(async () => {
  key = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", key.publicKey)) as JsonWebKey;
  jwks = { keys: [{ kid: "k1", kty: "RSA", alg: "RS256", use: "sig", n: pub.n, e: pub.e }] };
});
beforeEach(async () => {
  resetAccessCertCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url === `${ISS}/cdn-cgi/access/certs`) return new Response(JSON.stringify(jwks), { status: 200 });
    throw new Error(`unexpected fetch ${req.url}`);
  });
  await env.DB.batch([env.DB.prepare("DELETE FROM help_gaps"), env.DB.prepare("DELETE FROM help_daily")]);
});
afterEach(() => vi.restoreAllMocks());

async function admin(path: string, o: { method?: string; form?: Record<string, string>; origin?: boolean } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await jwt() };
  let body: string | undefined;
  if (o.form) { body = new URLSearchParams(o.form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  if (o.origin !== false && (o.method ?? "GET") === "POST") headers.origin = "https://admin.sponsorjobs.ai";
  const res = await worker.fetch(new Request(`https://admin.sponsorjobs.ai${path}`, { method: o.method ?? "GET", headers, body }),
    { ...env, ...ADMIN_ENV } as Env);
  return { status: res.status, text: await res.text(), location: res.headers.get("location") };
}

// ---- helpers --------------------------------------------------------------------------------------- //

const rate = (token: string, b: Record<string, unknown>) => call("/help/feedback", { token, body: b });
const today = () => chicagoDayOf(Date.now());
const daily = () => env.DB.prepare("SELECT up, down, no_answer FROM help_daily WHERE day = ?").bind(today()).first<any>();
const gaps = () => env.DB.prepare("SELECT * FROM help_gaps ORDER BY id").all<any>().then((r) => r.results);
const DOWN = { rating: "down", question: "How do I export my tracker?", answer: "I don't have that answer.",
               sources: ["tracker-overview", "BAD id!", "tracker-overview"], model: "claude-haiku-5-5" };

// ---- the app's route ------------------------------------------------------------------------------- //

describe("POST /help/feedback", () => {
  it("a thumbs up is a count only: no words are kept", async () => {
    const a = await newAccount();
    const r = await rate(a.token, { rating: "up", question: "Is there a free trial?", answer: "Yes, 7 days." });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ ok: true, stored: true });
    expect(await daily()).toEqual({ up: 1, down: 0, no_answer: 0 });
    expect(await gaps()).toEqual([]);
  });

  it("a thumbs down and a no_answer keep the question, the answer, the articles and the model, never the account", async () => {
    const a = await signedInAccount("gap.person@example.com");
    expect((await rate(a.token, DOWN)).status).toBe(200);
    expect((await rate(a.token, { rating: "no_answer", question: "x".repeat(900), answer: "y".repeat(3000) })).status).toBe(200);
    expect(await daily()).toEqual({ up: 0, down: 1, no_answer: 1 });
    const [d, n] = await gaps();
    expect(d).toMatchObject({ kind: "down", day: today(), question: DOWN.question, answer: DOWN.answer,
                              sources: '["tracker-overview"]', model: "claude-haiku-5-5", handled_at: null });
    expect(n.kind).toBe("no_answer");
    expect(n.question.length).toBe(500);
    expect(n.answer.length).toBe(1000);
    const cols = Object.keys(d).join(",");
    expect(cols).not.toMatch(/account|user|email/);
    expect(JSON.stringify(await gaps())).not.toContain(a.id);
    expect(JSON.stringify(await gaps())).not.toContain(a.email);
  });

  it("needs an account and a known rating", async () => {
    expect((await call("/help/feedback", { body: { rating: "up" } })).status).toBe(401);
    const a = await newAccount();
    expect((await rate(a.token, { rating: "meh" })).status).toBe(400);
    expect((await rate(a.token, {})).status).toBe(400);
  });

  it(`at most ${FEEDBACK_DAILY_CAP} reports an account a Chicago day: past it the answer is ok and nothing is stored`, async () => {
    const a = await newAccount();
    const b = await newAccount();
    for (let i = 0; i < FEEDBACK_DAILY_CAP; i++) {
      expect((await rate(a.token, i % 2 ? { rating: "up" } : { ...DOWN, question: `q ${i}` })).data.stored).toBe(true);
    }
    const over = await rate(a.token, { ...DOWN, question: "one too many" });
    expect(over.status).toBe(200);
    expect(over.data).toEqual({ ok: true, stored: false });
    expect((await gaps()).some((g: any) => g.question === "one too many")).toBe(false);
    expect(await daily()).toEqual({ up: 20, down: 20, no_answer: 0 });
    // counted on the account's own help_usage row; other accounts are not touched
    const row = await env.DB.prepare("SELECT n, feedback FROM help_usage WHERE user = ? AND day = ?").bind(a.id, today()).first();
    expect(row).toEqual({ n: 0, feedback: FEEDBACK_DAILY_CAP });
    expect((await rate(b.token, { rating: "up" })).data.stored).toBe(true);
  }, 30_000);

  it(`rows older than ${GAP_KEEP_DAYS} days are deleted when a new one is written`, async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO help_gaps(day, created_at, kind, question) VALUES('2026-01-01', ?, 'down', 'old'), ('2026-09-30', ?, 'down', 'recent')")
      .bind(now - (GAP_KEEP_DAYS + 1) * 86_400, now - (GAP_KEEP_DAYS - 1) * 86_400).run();
    const a = await newAccount();
    await rate(a.token, { rating: "up" });
    expect((await gaps()).length).toBe(2);                         // a thumbs up writes no gap, prunes nothing
    await rate(a.token, DOWN);
    expect((await gaps()).map((g: any) => g.question)).toEqual(["recent", DOWN.question]);
  });

  it("deleting the account clears its help counts; the gaps stay, holding no account", async () => {
    const a = await signedInAccount("leaving@example.com");
    await rate(a.token, DOWN);
    const r = await call("/account/delete", { token: a.token, body: { email: a.email } });
    expect(r.status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM help_usage WHERE user = ?").bind(a.id).first()).toEqual({ n: 0 });
    expect((await gaps()).length).toBe(1);
  });
});

// ---- the dashboard ---------------------------------------------------------------------------------- //

describe("the Help answers tab", () => {
  it("normalizes a question: case, punctuation and spaces", () => {
    expect(normQuestion("  How do I  EXPORT my tracker??")).toBe("how do i export my tracker");
    expect(normQuestion("Wie exportiere ich?")).toBe("wie exportiere ich");
  });

  it("needs Cloudflare Access and sits next to Cases", async () => {
    const res = await worker.fetch(new Request("https://admin.sponsorjobs.ai/support/help"), { ...env, ...ADMIN_ENV } as Env);
    expect(res.status).toBe(403);
    const q = await admin("/support");
    expect(q.text).toContain(`<a class="ltab on" href="/support">Cases</a><a class="ltab" href="/support/help">Help answers</a>`);
  });

  it("shows the last 7 days and the questions Maud couldn't answer, grouped, newest first, each with its answer behind a toggle", async () => {
    await env.DB.prepare("DELETE FROM help_usage WHERE day = ?").bind(today()).run();
    const a = await newAccount(), b = await newAccount();
    await env.DB.prepare("INSERT INTO help_usage(user, day, n) VALUES(?, ?, 9)").bind(a.id, today()).run();
    await rate(a.token, { rating: "up" });
    await rate(b.token, { rating: "up" });
    await rate(a.token, { rating: "up" });
    await rate(a.token, DOWN);
    await rate(b.token, { ...DOWN, rating: "no_answer", question: "how do i EXPORT my tracker", sources: ["your-memory"] });
    await rate(a.token, { rating: "no_answer", question: "Can I pay with <b>PayPal</b>?", answer: "A person on the team can help.", sources: [] });
    await env.DB.prepare("UPDATE help_gaps SET created_at = created_at - 100 WHERE question LIKE '%tracker%'").run();
    const p = await admin("/support/help");
    expect(p.status).toBe(200);
    expect(p.text).toContain("Help answers · SponsorJobs Admin");
    expect(p.text).toContain(`<a class="ltab" href="/support">Cases</a><a class="ltab on" href="/support/help">Help answers</a>`);
    for (const [label, value] of [["Answers, 7 Days", "9"], ["Helpful", "3 (75%)"], ["Not Helpful", "1"], ["No Article", "2"]]) {
      expect(p.text).toContain(`<div class="klabel">${label}</div><div class="krow"><span class="kvalue">${value}</span>`);
    }
    expect(p.text).toContain("Questions Maud couldn't answer");
    // the PayPal question is newest; the two tracker questions are one group, counted twice
    const paypal = p.text.indexOf("Can I pay with &lt;b&gt;PayPal&lt;/b&gt;?");
    const tracker = p.text.indexOf("how do i EXPORT my tracker");   // the newest wording of the two
    expect(paypal).toBeGreaterThan(0);
    expect(tracker).toBeGreaterThan(paypal);
    expect(p.text).not.toContain("<b>PayPal</b>");
    expect(p.text).not.toContain("How do I export my tracker?");      // one row for both
    const row = p.text.slice(tracker, p.text.indexOf("</tr>", tracker));
    expect(row).toContain("<td>2</td>");
    expect(row).toContain("Not helpful, No article");
    expect(row).toContain("your-memory, tracker-overview");     // newest report first
    expect(row).toContain(`<summary class="muted small">Show answer</summary>`);
    expect(row).toContain("I don&#39;t have that answer.");
    expect(row).toContain(`<input type="hidden" name="key" value="how do i export my tracker">`);
    expect(row).toContain(">Mark fixed</button>");
  });

  it("Mark fixed handles every report of the question, needs the dashboard's origin, and is written to the audit log", async () => {
    const a = await newAccount();
    await rate(a.token, DOWN);
    await rate(a.token, { ...DOWN, question: "How do I export my TRACKER" });
    await rate(a.token, { ...DOWN, question: "Something else" });
    const key = "how do i export my tracker";
    expect((await admin("/support/help/fixed", { method: "POST", form: { key }, origin: false })).status).toBe(403);
    const r = await admin("/support/help/fixed", { method: "POST", form: { key } });
    expect(r.status).toBe(303);
    expect(decodeURIComponent(r.location ?? "")).toContain("Marked fixed (2 reports).");
    const open = (await gaps()).filter((g: any) => g.handled_at === null).map((g: any) => g.question);
    expect(open).toEqual(["Something else"]);
    const log = await env.DB.prepare("SELECT admin, target, detail, reason FROM admin_actions WHERE action = 'help_gap_fixed' ORDER BY id DESC LIMIT 1").first();
    expect(log).toEqual({ admin: ADMIN, target: "", detail: key, reason: "2 reports" });
    const again = await admin("/support/help/fixed", { method: "POST", form: { key } });
    expect(decodeURIComponent(again.location ?? "")).toContain("err=That question is already handled.");
    const p = await admin("/support/help");
    expect(p.text).not.toContain("export my tracker");
    expect(p.text).toContain("Something else");
  });

  it("with nothing to look at: one quiet line", async () => {
    const p = await admin("/support/help");
    expect(p.text).toContain(`<p class="muted">Nothing to look at. Maud answered every rated question.</p>`);
    expect(p.text).not.toContain("Mark fixed");
  });
});
