// Talk to a person through Maud (src/support.ts, src/admin_support.ts, migration 0032): the app's
// case routes, the team's alert e-mail, expiry, rating, and the dashboard's Support page (queue,
// case, reply, Tell Maud, close) behind the same Cloudflare Access check as the rest of admin.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { resetAccessCertCache } from "../src/access";
import { RESEND_API } from "../src/mailer";
import { chicagoDayOf } from "../src/metering";
import { ALERT_GAP_SECONDS, EXPIRE_SECONDS, MAX_MESSAGE, MAX_SUMMARY, MESSAGES_PER_CASE_PER_DAY, SUPPORT_ALERT_TO, TEAM_ONLINE_SECONDS, teamOnline } from "../src/support";
import { DEFAULT_MAIL_DAILY_LIMIT, mailBudgets } from "../src/mail_budget";
const BUDGET = mailBudgets(DEFAULT_MAIL_DAILY_LIMIT);
import { call, env, newAccount, signedInAccount, resetMailBudget } from "./helpers";

// ---- a fetch stub for Resend, Anthropic and the Access certs ------------------------------------ //

const TEAM = "sjteam";
const ISS = "https://sjteam.cloudflareaccess.com";
const AUD = "aud-support-0123456789";
const ADMIN = "kofi@example.com";
const ADMIN_ENV: Partial<Env> = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: ADMIN };
const MAIL_ENV: Partial<Env> = { RESEND_API_KEY: "re_test_not_real" };

interface Mail { to: string[]; subject: string; text: string }
let mails: Mail[] = [];
let anthropic: any[] = [];
let anthropicReply = "Refunds take 5 to 10 days to reach your card.";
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

beforeEach(resetMailBudget);
beforeEach(() => {
  mails = []; anthropic = []; anthropicReply = "Refunds take 5 to 10 days to reach your card.";
  resetAccessCertCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url === RESEND_API) {
      mails.push(await req.json());
      return new Response(JSON.stringify({ id: "m1" }), { status: 200 });
    }
    if (req.url.startsWith("https://api.anthropic.com/")) {
      anthropic.push(await req.json());
      return new Response(JSON.stringify({ content: [{ type: "text", text: anthropicReply }], stop_reason: "end_turn",
                                           usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
    }
    if (req.url === `${ISS}/cdn-cgi/access/certs`) return new Response(JSON.stringify(jwks), { status: 200 });
    throw new Error(`unexpected fetch ${req.url}`);
  });
});
afterEach(() => vi.restoreAllMocks());

// ---- helpers ------------------------------------------------------------------------------------- //

const send = (token: string, extra: Record<string, unknown> = {}) => call("/support/cases", { token, env: MAIL_ENV, body: {
  reason: "billing", summary: "The person was charged twice for the Standard plan this month and wants one charge refunded.",
  app_version: "0.4.2", os: "macOS 15.2",
  messages: [{ sender: "user", text: "I was charged twice" }, { sender: "maud", text: "A person on the team can look into this for you." }],
  ...extra } });
const say = (token: string, text: string) => call("/support/cases/message", { token, env: MAIL_ENV, body: { text } });
const read = (token: string, since = 0) => call(`/support/case?since=${since}`, { token });
const row = (ref: string) => env.DB.prepare("SELECT * FROM support_cases WHERE ref = ?").bind(ref).first<any>();
const age = (ref: string, col: "updated_at" | "alerted_at" | "created_at", seconds: number) =>
  env.DB.prepare(`UPDATE support_cases SET ${col} = ${col} - ? WHERE ref = ?`).bind(seconds, ref).run();

async function admin(path: string, o: { method?: string; form?: Record<string, string>; origin?: boolean } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await jwt() };
  let body: string | undefined;
  if (o.form) { body = new URLSearchParams(o.form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  if (o.origin !== false && (o.method ?? "GET") === "POST") headers.origin = "https://admin.sponsorjobs.ai";
  const res = await worker.fetch(new Request(`https://admin.sponsorjobs.ai${path}`, { method: o.method ?? "GET", headers, body }),
    { ...env, ...ADMIN_ENV, ...MAIL_ENV } as Env);
  return { status: res.status, text: await res.text(), location: res.headers.get("location") };
}

// ---- the app's routes ---------------------------------------------------------------------------- //

describe("sending a case", () => {
  it("makes a case with an SJ number, the account's e-mail and Maud's earlier chat, and e-mails only the team", async () => {
    const a = await signedInAccount("ada@example.com");
    const r = await send(a.token);
    expect(r.status, r.text).toBe(200);
    expect(r.data.added).toBe(false);
    expect(r.data.case.ref).toMatch(/^SJ-\d{4}$/);
    expect(r.data.case.status).toBe("waiting");
    const c = await row(r.data.case.ref);
    expect(c).toMatchObject({ account_id: a.id, email: "ada@example.com", reason: "billing", app_version: "0.4.2", os: "macOS 15.2" });
    const ctx = await env.DB.prepare("SELECT sender, text, context FROM support_messages WHERE case_id = ? ORDER BY id").bind(c.id).all();
    expect(ctx.results).toEqual([
      { sender: "user", text: "I was charged twice", context: 1 },
      { sender: "maud", text: "A person on the team can look into this for you.", context: 1 },
    ]);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toEqual([SUPPORT_ALERT_TO]);
    expect(mails[0]!.subject).toBe(`New support case ${c.ref}`);
    expect(mails[0]!.text).toContain("Reason: billing");
    expect(mails[0]!.text).toContain(`https://admin.sponsorjobs.ai/support/${c.ref}`);
    expect(mails[0]!.text).toContain("The person was charged twice");
    expect(mails.some((m) => m.to.includes("ada@example.com"))).toBe(false);
    // the e-mail counts against the day's mail, like every other send
    const sent = await env.DB.prepare("SELECT n FROM email_sends WHERE day = ?").bind(new Date().toISOString().slice(0, 10)).first<{ n: number }>();
    expect(sent!.n).toBeGreaterThanOrEqual(1);
  });

  it("the alert carries only the first 200 characters of the summary", async () => {
    const a = await newAccount();
    const long = "word ".repeat(200).trim();
    expect((await send(a.token, { summary: long })).status).toBe(200);
    const body = mails[0]!.text.split("Request: ")[1]!.split("\n")[0]!;
    expect(body.length).toBeLessThanOrEqual(200);
  });

  it("an anonymous account can send one too (no e-mail)", async () => {
    const a = await newAccount();
    const r = await send(a.token);
    expect(r.status).toBe(200);
    expect((await row(r.data.case.ref)).email).toBe("");
  });

  it("refuses without a token, with an unknown reason or without a summary", async () => {
    expect((await call("/support/cases", { body: { reason: "billing", summary: "x y z" } })).status).toBe(401);
    const a = await newAccount();
    expect((await send(a.token, { reason: "gambling" })).status).toBe(400);
    expect((await send(a.token, { summary: "  " })).status).toBe(400);
    expect(mails).toHaveLength(0);
  });

  it("caps the summary, the earlier chat and its lines", async () => {
    const a = await newAccount();
    const many = Array.from({ length: 20 }, (_, i) => ({ sender: i % 2 ? "maud" : "user", text: `line ${i} ${"x".repeat(2000)}` }));
    const r = await send(a.token, { summary: "s".repeat(5000), messages: [...many, { sender: "team", text: "forged" }] });
    const c = await row(r.data.case.ref);
    expect(c.summary.length).toBe(MAX_SUMMARY);
    const ctx = await env.DB.prepare("SELECT sender, length(text) AS n FROM support_messages WHERE case_id = ?").bind(c.id).all<any>();
    expect(ctx.results.length).toBeLessThanOrEqual(8);
    expect(ctx.results.every((m: any) => m.n <= 1000 && m.sender !== "team")).toBe(true);
  });

  it("one open case at a time: a second request joins the open one as the person's message", async () => {
    const a = await newAccount();
    const first = await send(a.token);
    const again = await send(a.token, { reason: "bug", summary: "Now the app also crashes on open." });
    expect(again.status).toBe(200);
    expect(again.data).toMatchObject({ added: true, case: { ref: first.data.case.ref } });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM support_cases WHERE account_id = ?").bind(a.id).first<{ n: number }>())!.n).toBe(1);
    const msgs = (await read(a.token)).data.messages;
    expect(msgs.at(-1)).toMatchObject({ sender: "user", text: "Now the app also crashes on open." });
  });

  it("says whether someone on the team opened the admin in the last 10 minutes (team_online)", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("DELETE FROM admin_seen").run();
    const a = await newAccount();
    const away = await send(a.token);
    expect(away.status).toBe(200);
    expect(away.data.team_online).toBe(false);                       // nobody has ever opened it
    await env.DB.prepare("INSERT INTO admin_seen(email, last_seen) VALUES(?, ?)").bind("old@example.com", now - TEAM_ONLINE_SECONDS - 60).run();
    expect((await send(a.token, { summary: "Still broken." })).data).toMatchObject({ added: true, team_online: false });
    expect(await teamOnline(env.DB, now)).toBe(false);
    await env.DB.prepare("INSERT INTO admin_seen(email, last_seen) VALUES(?, ?)").bind(ADMIN, now - 120).run();
    expect(await teamOnline(env.DB, now)).toBe(true);
    const b = await newAccount();
    const here = await send(b.token);
    expect(here.data).toMatchObject({ added: false, team_online: true });
    expect((await send(b.token, { summary: "One more thing." })).data).toMatchObject({ added: true, team_online: true });
  });

  it("at most 3 new cases an account per Chicago day", async () => {
    const a = await newAccount();
    for (let i = 0; i < 3; i++) {
      const r = await send(a.token);
      expect(r.status).toBe(200);
      await env.DB.prepare("UPDATE support_cases SET status = 'closed', closed_at = ? WHERE ref = ?").bind(Math.floor(Date.now() / 1000), r.data.case.ref).run();
    }
    const over = await send(a.token);
    expect(over.status).toBe(429);
    expect(over.data.reason).toBe("support_daily_limit");
    // another account is not touched
    expect((await send((await newAccount()).token)).status).toBe(200);
    // a case from yesterday (Chicago) does not count
    await env.DB.prepare("UPDATE support_cases SET created_at = created_at - 86400 WHERE account_id = ?").bind(a.id).run();
    expect(chicagoDayOf(Date.now() - 86_400_000)).not.toBe(chicagoDayOf(Date.now()));
    expect((await send(a.token)).status).toBe(200);
  });
});

describe("messages on the open case", () => {
  it("adds the person's message; none without an open case", async () => {
    const a = await newAccount();
    expect((await say(a.token, "hello")).status).toBe(404);
    const c = await send(a.token);
    const r = await say(a.token, "  It was on December 3.  ");
    expect(r.status).toBe(200);
    expect(r.data.message).toMatchObject({ sender: "user", text: "It was on December 3." });
    expect((await say(a.token, "")).status).toBe(400);
    expect((await say(a.token, "x".repeat(MAX_MESSAGE + 1))).status).toBe(413);
    expect((await row(c.data.case.ref)).status).toBe("waiting");
  });

  it("a follow-up on a waiting case does not e-mail the team again within an hour", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    expect(mails).toHaveLength(1);
    await say(a.token, "one more thing");
    await say(a.token, "and another");
    expect(mails).toHaveLength(1);
    await age(c.data.case.ref, "alerted_at", ALERT_GAP_SECONDS + 1);
    await say(a.token, "still waiting");
    expect(mails).toHaveLength(2);
    expect(mails[1]!.subject).toBe(`New message on support case ${c.data.case.ref}`);
  });

  it("a reply after the team answered goes back to waiting and e-mails the team", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    expect((await admin(`/support/${c.data.case.ref}/reply`, { method: "POST", form: { text: "Can you send the date?" } })).status).toBe(303);
    expect((await row(c.data.case.ref)).status).toBe("answered");
    await say(a.token, "December 3");
    expect((await row(c.data.case.ref)).status).toBe("waiting");
    expect(mails).toHaveLength(2);
  });
});

describe("limits on support mail and messages (security batch 1)", () => {
  const day = () => new Date().toISOString().slice(0, 10);

  it("past the day's support-alert share, a case is still saved but no alert e-mail goes (finding 5)", async () => {
    await env.DB.prepare("INSERT INTO limit_counts(key, day, n) VALUES('mail:support_alert', ?, ?)").bind(day(), BUDGET.kind.support_alert).run();
    const a = await signedInAccount();
    const r = await send(a.token);
    expect(r.status).toBe(200);
    expect(await row(r.data.case.ref)).toBeTruthy();
    expect(mails).toHaveLength(0);
  });

  it("all non-sign-in mail together stops at its share of the day", async () => {
    await env.DB.prepare("INSERT INTO limit_counts(key, day, n) VALUES('mail:other', ?, ?)").bind(day(), BUDGET.other).run();
    const a = await signedInAccount();
    expect((await send(a.token)).status).toBe(200);
    expect(mails).toHaveLength(0);
  });

  it(`at most ${MESSAGES_PER_CASE_PER_DAY} messages a day on one case (finding 20)`, async () => {
    const a = await signedInAccount();
    const r = await send(a.token);
    for (let i = 0; i < MESSAGES_PER_CASE_PER_DAY; i++) expect((await say(a.token, `message ${i}`)).status).toBe(200);
    const over = await say(a.token, "one more");
    expect(over.status).toBe(429);
    expect(over.text).not.toMatch(/\d/);                          // no counts in the words
    // joining the open case through POST /support/cases is the same budget
    expect((await send(a.token)).status).toBe(429);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM support_messages m JOIN support_cases c ON c.id = m.case_id " +
                                   "WHERE c.ref = ? AND m.context = 0").bind(r.data.case.ref).first<{ n: number }>();
    expect(n!.n).toBe(MESSAGES_PER_CASE_PER_DAY);
  });

  it("a long case shows its newest messages, so a team reply is never hidden", async () => {
    const a = await signedInAccount();
    const r = await send(a.token);
    const c = await row(r.data.case.ref);
    await env.DB.batch(Array.from({ length: 210 }, (_, i) =>
      env.DB.prepare("INSERT INTO support_messages(case_id, sender, text, created_at) VALUES(?, 'user', ?, 1)").bind(c.id, `old ${i}`)));
    await env.DB.prepare("INSERT INTO support_messages(case_id, sender, text, created_at) VALUES(?, 'team', 'the newest reply', 2)").bind(c.id).run();
    const got = await read(a.token);
    expect(got.data.messages).toHaveLength(200);
    expect(got.data.messages.at(-1).text).toBe("the newest reply");
  });
});

describe("reading the case", () => {
  it("returns the case and its messages after the cursor, never Maud's earlier chat", async () => {
    const a = await newAccount();
    expect((await read(a.token)).data).toEqual({ case: null, messages: [] });
    const c = await send(a.token);
    expect((await read(a.token)).data.messages).toEqual([]);
    await admin(`/support/${c.data.case.ref}/reply`, { method: "POST", form: { text: "We are on it." } });
    const r1 = await read(a.token);
    expect(r1.data.case).toMatchObject({ ref: c.data.case.ref, status: "answered" });
    expect(r1.data.messages).toHaveLength(1);
    expect(r1.data.messages[0]).toMatchObject({ sender: "team", text: "We are on it." });
    const cursor = r1.data.messages[0].id;
    expect((await read(a.token, cursor)).data.messages).toEqual([]);
    await say(a.token, "thanks");
    expect((await read(a.token, cursor)).data.messages.map((m: any) => m.text)).toEqual(["thanks"]);
    // another account sees nothing of it
    expect((await read((await newAccount()).token)).data.case).toBeNull();
  });

  it("an answered case with no reply for 7 days closes as no reply", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    await admin(`/support/${c.data.case.ref}/reply`, { method: "POST", form: { text: "Is it fixed now?" } });
    await age(c.data.case.ref, "updated_at", EXPIRE_SECONDS - 60);
    expect((await read(a.token)).data.case.status).toBe("answered");
    await age(c.data.case.ref, "updated_at", 120);
    const r = await read(a.token);
    expect(r.data.case).toMatchObject({ status: "closed", close_reason: "no_reply" });
    // a waiting case never expires this way
    const b = await newAccount();
    const w = await send(b.token);
    await age(w.data.case.ref, "updated_at", EXPIRE_SECONDS * 3);
    expect((await read(b.token)).data.case.status).toBe("waiting");
  });

  it("the hourly cron closes them too", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    await admin(`/support/${c.data.case.ref}/reply`, { method: "POST", form: { text: "Done?" } });
    await age(c.data.case.ref, "updated_at", EXPIRE_SECONDS + 10);
    const waits: Promise<unknown>[] = [];
    await worker.scheduled!({ cron: "17 * * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController,
      env as Env, { waitUntil: (p: Promise<unknown>) => { waits.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext);
    await Promise.allSettled(waits);
    expect((await row(c.data.case.ref)).close_reason).toBe("no_reply");
  });
});

describe("rating", () => {
  it("rates a closed case once, 1 to 5, with an optional note", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    const ref = c.data.case.ref;
    const rate = (b: Record<string, unknown>, token = a.token) => call("/support/rate", { token, body: { ref, ...b } });
    expect((await rate({ rating: 5 })).status).toBe(409);                 // still open
    await admin(`/support/${ref}/close`, { method: "POST", form: { reason: "solved" } });
    expect((await rate({ rating: 0 })).status).toBe(400);
    expect((await rate({ rating: 6 })).status).toBe(400);
    expect((await rate({ rating: 4 }, (await newAccount()).token)).status).toBe(404);   // not theirs
    expect((await rate({ rating: 4, note: "Quick and kind." })).status).toBe(200);
    expect((await rate({ rating: 1 })).status).toBe(409);                 // once
    expect(await row(ref)).toMatchObject({ rating: 4, rating_note: "Quick and kind." });
    // a closed case still shows (so the app can ask for the rating), with its rating
    expect((await read(a.token)).data.case).toMatchObject({ ref, status: "closed", rating: 4 });
  });
});

// ---- the dashboard ------------------------------------------------------------------------------- //

describe("the Support page", () => {
  it("needs Cloudflare Access like the rest of admin", async () => {
    const res = await worker.fetch(new Request("https://admin.sponsorjobs.ai/support"), { ...env, ...ADMIN_ENV } as Env);
    expect(res.status).toBe(403);
  });

  it("lists Waiting first, oldest first, then Answered; Closed behind the filter; a badge counts Waiting", async () => {
    await env.DB.prepare("DELETE FROM support_cases").run();
    const [a, b, c, d] = [await signedInAccount("first@example.com"), await newAccount(), await newAccount(), await newAccount()];
    const ca = await send(a.token), cb = await send(b.token), cc = await send(c.token), cd = await send(d.token);
    await age(ca.data.case.ref, "updated_at", 3600);                     // the oldest waiting
    await admin(`/support/${cc.data.case.ref}/reply`, { method: "POST", form: { text: "Answered." } });
    await admin(`/support/${cd.data.case.ref}/close`, { method: "POST", form: { reason: "duplicate" } });
    const q = await admin("/support");
    expect(q.status).toBe(200);
    expect(q.text).toContain("Support · SponsorJobs Admin");
    const order = [ca, cb, cc].map((x) => q.text.indexOf(x.data.case.ref));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order[0]).toBeLessThan(order[1]!);
    expect(order[1]).toBeLessThan(order[2]!);
    expect(q.text).not.toContain(cd.data.case.ref);
    expect(q.text).toContain("first@example.com");                      // the whole e-mail, as every admin page shows it
    // b, c and d never signed in (no e-mail): the account id, muted, and never "Anonymous"
    expect(q.text).toContain(`<span class="muted mono">${b.id}</span>`);
    expect(q.text).not.toContain("Anonymous");
    expect(q.text).toMatch(/href="\/support"[^>]*>.*?Support<\/span><\/span><span class="nbadge">2<\/span>/s);
    const closed = await admin("/support?filter=closed");
    expect(closed.text).toContain(cd.data.case.ref);
    expect(closed.text).not.toContain(ca.data.case.ref);
  });

  it("the case page shows Maud's earlier chat, the request, the messages, the plan and the app version", async () => {
    const a = await signedInAccount("grace@example.com");
    const c = await send(a.token);
    await say(a.token, "It happened again <script>alert(1)</script>");
    const p = await admin(`/support/${c.data.case.ref}`);
    expect(p.status).toBe(200);
    expect(p.text).toContain("I was charged twice");
    expect(p.text).toContain('class="tm user ctx"');
    expect(p.text).toContain(">Request</span>");
    expect(p.text).toContain("grace@example.com");                       // the whole e-mail
    expect(p.text).toContain("<dt>Plan</dt><dd>Trial</dd>");
    expect(p.text).toContain("It happened again &lt;script&gt;");
    expect(p.text).not.toContain("<script>alert(1)");
    expect(p.text).toContain("0.4.2, macOS 15.2");
    expect(p.text).toContain("Tell Maud");
    expect(p.text).toContain('action="/support/' + c.data.case.ref + '/reply"');
    expect((await admin("/support/SJ-0000")).status).toBe(404);
  });

  it("a reply needs the dashboard's own origin, shows to the person and is written to the audit log", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    const ref = c.data.case.ref;
    expect((await admin(`/support/${ref}/reply`, { method: "POST", form: { text: "Hi" }, origin: false })).status).toBe(403);
    const r = await admin(`/support/${ref}/reply`, { method: "POST", form: { text: "We refunded the second charge." } });
    expect(r.status).toBe(303);
    expect(r.location).toBe(`/support/${ref}?ok=${encodeURIComponent("Sent. It shows in their Maud.")}`);
    expect((await read(a.token)).data.messages.at(-1)).toMatchObject({ sender: "team", text: "We refunded the second charge." });
    const log = await env.DB.prepare("SELECT admin, action, target, detail FROM admin_actions WHERE action = 'support_reply' AND detail = ?")
      .bind(ref).first();
    expect(log).toEqual({ admin: ADMIN, action: "support_reply", target: a.id, detail: ref });
    const empty = await admin(`/support/${ref}/reply`, { method: "POST", form: { text: "  " } });
    expect(decodeURIComponent(empty.location ?? "")).toContain("err=Type a reply first.");
  });

  it("Tell Maud drafts a reply in Maud's voice into the reply box, and sends nothing", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    const ref = c.data.case.ref;
    anthropicReply = "\"Refunds take 5 — 10 days to reach your card.\"";
    const r = await admin(`/support/${ref}/coach`, { method: "POST", form: { note: "tell them refunds take 5 to 10 days" } });
    expect(r.status).toBe(200);
    expect(r.text).toContain("Maud drafted a reply. Edit it, then send.");
    expect(r.text).toMatch(/<textarea name="text"[^>]*>Refunds take 5, 10 days to reach your card\.<\/textarea>/);
    expect(anthropic).toHaveLength(1);
    expect(anthropic[0].model).toBe("claude-haiku-5-5");
    expect(JSON.stringify(anthropic[0].system)).toContain("You are Maud");
    expect(JSON.stringify(anthropic[0].system)).not.toContain("KNOWLEDGE BASE");
    expect(anthropic[0].messages[0].content).toContain("TEAM NOTE: tell them refunds take 5 to 10 days");
    expect(anthropic[0].messages[0].content).toContain("Person: I was charged twice");
    expect((await read(a.token)).data.messages).toEqual([]);              // never sent by itself
    expect((await row(ref)).status).toBe("waiting");
    const short = await admin(`/support/${ref}/coach`, { method: "POST", form: { note: "x" } });
    expect(short.text).toContain("Type what Maud should tell them first.");
  });

  it("Close takes a reason and is written to the audit log", async () => {
    const a = await newAccount();
    const c = await send(a.token);
    const ref = c.data.case.ref;
    expect(decodeURIComponent((await admin(`/support/${ref}/close`, { method: "POST", form: { reason: "lol" } })).location ?? "")).toContain("err=Pick a reason.");
    const r = await admin(`/support/${ref}/close`, { method: "POST", form: { reason: "solved", note: "refund done" } });
    expect(r.status).toBe(303);
    expect(await row(ref)).toMatchObject({ status: "closed", close_reason: "solved" });
    const log = await env.DB.prepare("SELECT reason FROM admin_actions WHERE action = 'support_close' AND detail = ?").bind(`${ref} solved`).first();
    expect(log).toEqual({ reason: "refund done" });
    const p = await admin(`/support/${ref}`);
    expect(p.text).not.toContain(`${ref}?act=coach`);                     // nothing to do on a closed case
    expect((await admin(`/support/${ref}/reply`, { method: "POST", form: { text: "late" } })).location).toContain("err=");
  });
});
