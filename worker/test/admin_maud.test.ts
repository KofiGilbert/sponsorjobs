// Maud in the admin dashboard, phase A (src/admin_maud.ts, migration 0034): the bubble on every admin
// page, its poll (counts, the open view, no writes but admin_seen every 5 minutes), the support case
// actions from the bubble (logged like the Support page), and 1:1 messages between admins.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { resetAccessCertCache } from "../src/access";
import { resetAdminCache } from "../src/admin_data";
import { DM_MAX, MAUD_SCRIPT, maudBubble, ONLINE_SECONDS, resetSeenMemo, SEEN_EVERY } from "../src/admin_maud";
import { KEY_SCRIPT } from "../src/admin_ui";
import { call, env, okReply, signedInAccount } from "./helpers";

const TEAM = "sjteam";
const ISS = "https://sjteam.cloudflareaccess.com";
const AUD = "aud-maud-0123456789";
const KOFI = "kofi@example.com";
const AMA = "ama@example.com";
const CFG: Partial<Env> = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: `${KOFI}, ${AMA}` };
const HOST = "https://admin.sponsorjobs.ai";

const enc = new TextEncoder();
const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
let key: CryptoKeyPair;
let jwks: unknown;
beforeAll(async () => {
  key = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", key.publicKey)) as JsonWebKey;
  jwks = { keys: [{ kid: "k1", kty: "RSA", alg: "RS256", use: "sig", n: pub.n, e: pub.e }] };
});
async function jwt(email: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: ISS, email, iat: now, nbf: now - 5, exp: now + 600, sub: email }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}

let anthropic = 0;
beforeEach(async () => {
  anthropic = 0;
  resetAccessCertCache(); resetAdminCache(); resetSeenMemo();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    const u = req.url;
    if (u === `${ISS}/cdn-cgi/access/certs`) return Response.json(jwks);
    if (u.startsWith("https://api.anthropic.com/")) { anthropic++; return Response.json(okReply("Refunds take 5 to 10 days to reach your card.").body); }
    if (u.startsWith("https://api.stripe.com/")) return Response.json({ data: [] });
    if (u.startsWith("https://feed.sponsorjobs.ai/")) return Response.json({ generated_at: new Date().toISOString(), count: 1, employers: 1 });
    if (u.startsWith("https://api.github.com/")) return Response.json({ workflow_runs: [] });
    throw new Error(`unexpected fetch ${u}`);
  });
  await env.DB.batch(["admin_messages", "admin_seen", "support_messages", "support_cases", "admin_actions"]
    .map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});
afterEach(() => vi.restoreAllMocks());

/** The database, with every statement the Worker prepares written down. */
function recordingDb(log: string[]): D1Database {
  const db = env.DB;
  return { prepare: (sql: string) => { log.push(sql); return db.prepare(sql); }, batch: (s: D1PreparedStatement[]) => db.batch(s),
           exec: (sql: string) => { log.push(sql); return db.exec(sql); }, dump: () => db.dump(), withSession: (...a: any[]) => (db as any).withSession(...a) } as unknown as D1Database;
}

async function req(path: string, o: { as?: string; method?: string; form?: Record<string, string>; origin?: string | null; db?: D1Database; jwt?: boolean } = {}) {
  const headers: Record<string, string> = {};
  if (o.jwt !== false) headers["Cf-Access-Jwt-Assertion"] = await jwt(o.as ?? KOFI);
  let body: string | undefined;
  if (o.form) { body = new URLSearchParams(o.form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  if ((o.method ?? "GET") === "POST" && o.origin !== null) headers.origin = o.origin ?? HOST;
  const res = await worker.fetch(new Request(`${HOST}${path}`, { method: o.method ?? "GET", headers, body }),
    { ...env, ...CFG, ...(o.db ? { DB: o.db } : {}) } as Env);
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, text, data, headers: res.headers };
}
const post = (path: string, form: Record<string, string>, o: { as?: string; origin?: string | null } = {}) => req(path, { ...o, method: "POST", form });

/** A support case the way the app sends one. */
let seq = 0;
async function newCase(name = "ada", summary = "The person was charged twice and wants one charge refunded.") {
  const a = await signedInAccount(`${name}${++seq}-${Date.now()}@example.com`);
  const r = await call("/support/cases", { token: a.token, body: { reason: "billing", summary, app_version: "0.4.2", os: "macOS 15.2",
    messages: [{ sender: "user", text: "I was charged twice" }, { sender: "maud", text: "A person on the team can look into this." }] } });
  expect(r.status, r.text).toBe(200);
  return { account: a, ref: r.data.case.ref as string };
}
const sha256 = async (s: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
const audit = (action: string) => env.DB.prepare("SELECT admin, action, target, detail, reason FROM admin_actions WHERE action = ? ORDER BY id").bind(action).all<any>().then((r) => r.results);

describe("the bubble on every admin page", () => {
  it("is on the overview, users, support, health and a 404, with its script allowed by hash and fetches to this host only", async () => {
    await newCase();
    for (const path of ["/", "/users", "/support", "/health", "/no-such-page"]) {
      const r = await req(path);
      expect([200, 404]).toContain(r.status);
      expect(r.text, path).toContain('<div id="maud" class="maud-root"');
      expect(r.text).toContain('src="/maud/avatar.webp"');
      expect(r.text).toContain('aria-label="Cases"');
      expect(r.text).toContain('aria-label="Team"');
      expect(r.text).toContain('data-waiting="1"');
      const csp = r.headers.get("content-security-policy") ?? "";
      expect(csp).toContain(`'sha256-${await sha256(MAUD_SCRIPT)}'`);
      expect(csp).toContain(`'sha256-${await sha256(KEY_SCRIPT)}'`);
      expect(csp).toContain("connect-src 'self'");
      expect(r.text).toContain(`<script>${MAUD_SCRIPT}</script>`);
    }
  });

  it("escapes what it is given, and its script only ever writes text, never HTML", () => {
    const html = maudBubble({ me: `x"><img src=x onerror=alert(1)>@example.com`, waiting: 2 });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("x&quot;&gt;&lt;img src=x onerror=alert(1)&gt;@example.com");
    expect(MAUD_SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(html).toContain('<option value="solved">Solved</option>');
  });

  it("serves Maud's face, behind Access like every admin route", async () => {
    const r = await worker.fetch(new Request(`${HOST}/maud/avatar.webp`, { headers: { "Cf-Access-Jwt-Assertion": await jwt(KOFI) } }), { ...env, ...CFG } as Env);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/webp");
    const b = new Uint8Array(await r.arrayBuffer());
    expect(b.length).toBe(22020);
    expect(String.fromCharCode(...b.slice(0, 4), ...b.slice(8, 12))).toBe("RIFFWEBP");
    expect((await req("/maud/avatar.webp", { jwt: false })).status).toBe(403);
    expect((await req("/maud/poll", { jwt: false })).status).toBe(403);
    expect((await req("/maud/poll", { as: "eve@example.com" })).status).toBe(403);
  });
});

describe("the poll", () => {
  it("counts the waiting cases and my unread messages, and lists open cases waiting first", async () => {
    const a = await newCase("ada");
    const b = await newCase("bo");
    expect((await post(`/maud/case/${a.ref}/reply`, { text: "We are on it." })).status).toBe(200);   // a is answered now
    const closed = await req("/maud/poll");
    expect(closed.status).toBe(200);
    expect(closed.data).toMatchObject({ me: KOFI, waiting: 1, unread: 0 });
    expect(closed.data.cases).toBeUndefined();                        // closed panel: counts only
    const list = await req("/maud/poll?view=cases");
    expect(list.data.cases.map((c: any) => [c.ref, c.status])).toEqual([[b.ref, "waiting"], [a.ref, "answered"]]);
    expect(list.data.cases[0].person).toBe(b.account.email);           // the whole e-mail
    expect(list.data.cases[1]).toMatchObject({ last: "We are on it.", last_team: true });
  });

  it("opens a case: the request, the earlier chat, the person's whole e-mail and their plan; then only what is new", async () => {
    const { ref, account } = await newCase("ada");
    const first = await req(`/maud/poll?view=case&ref=${ref}&since=0`);
    expect(first.data.case).toMatchObject({ ref, status: "waiting", person: account.email, plan: "Trial", reason: "Billing",
                                            app: "0.4.2, macOS 15.2", href: `/support/${ref}` });
    expect(first.data.case.summary).toContain("charged twice");
    expect(first.data.messages.map((m: any) => [m.sender, m.context])).toEqual([["user", 1], ["maud", 1]]);
    const last = first.data.messages.at(-1).id;
    await post(`/maud/case/${ref}/reply`, { text: "Refund sent." });
    const next = await req(`/maud/poll?view=case&ref=${ref}&since=${last}`);
    expect(next.data.messages.map((m: any) => [m.sender, m.text])).toEqual([["team", "Refund sent."]]);
    expect(next.data.case.person).toBeUndefined();                    // the person is sent once
    expect((await req("/maud/poll?view=case&ref=SJ-0000")).status).toBe(404);
    expect((await req("/maud/poll?view=case&ref=nope")).status).toBe(404);
  });

  it("never writes, except admin_seen at most once every 5 minutes", async () => {
    const { ref } = await newCase();
    await env.DB.prepare("INSERT INTO admin_messages(at, from_email, to_email, body) VALUES(?, ?, ?, 'hi')").bind(1, AMA, KOFI).run();
    const log: string[] = [];
    const db = recordingDb(log);
    for (const q of ["", "?view=cases", `?view=case&ref=${ref}`, "?view=team", `?view=dm&with=${AMA}`]) {
      expect((await req(`/maud/poll${q}`, { db })).status).toBe(200);
    }
    const writes = log.filter((s) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)/i.test(s));
    expect(writes).toHaveLength(1);                                   // the first request's admin_seen, then the isolate skips it
    expect(writes[0]).toMatch(/^INSERT INTO admin_seen/);
    expect((await env.DB.prepare("SELECT read_at FROM admin_messages").first<any>()).read_at).toBeNull();   // reading is not marking read

    // In another isolate (memo empty) within 5 minutes, the statement changes nothing.
    const seen = async () => (await env.DB.prepare("SELECT last_seen FROM admin_seen WHERE email = ?").bind(KOFI).first<any>()).last_seen;
    await env.DB.prepare("UPDATE admin_seen SET last_seen = last_seen - ? WHERE email = ?").bind(SEEN_EVERY - 30, KOFI).run();
    const before = await seen();
    resetSeenMemo();
    await req("/maud/poll");
    expect(await seen()).toBe(before);
    // Past 5 minutes it moves.
    await env.DB.prepare("UPDATE admin_seen SET last_seen = last_seen - 60 WHERE email = ?").bind(KOFI).run();
    resetSeenMemo();
    await req("/maud/poll");
    expect(await seen()).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) - 5);
  });
});

describe("a case from the bubble", () => {
  it("Reply sends to the person and is logged like the Support page; a closed or missing case refuses", async () => {
    const { account, ref } = await newCase();
    expect((await post(`/maud/case/${ref}/reply`, { text: "Hi" }, { origin: null })).status).toBe(403);
    expect((await post(`/maud/case/${ref}/reply`, { text: "Hi" }, { origin: "https://evil.example" })).status).toBe(403);
    const r = await post(`/maud/case/${ref}/reply`, { text: "We refunded the second charge." });
    expect(r.status).toBe(200);
    expect(r.data.text).toBe("Sent. It shows in their Maud.");
    expect(await audit("support_reply")).toEqual([{ admin: KOFI, action: "support_reply", target: account.id, detail: ref, reason: "We refunded the second charge." }]);
    const app = await call("/support/case", { token: account.token });
    expect(app.data.messages.at(-1)).toMatchObject({ sender: "team", text: "We refunded the second charge." });
    expect((await post(`/maud/case/${ref}/reply`, { text: "  " })).data.error).toBe("Type a reply first.");
    expect((await post("/maud/case/SJ-0000/reply", { text: "Hello" })).data.error).toBe("No case with that number.");
    await post(`/maud/case/${ref}/close`, { reason: "solved" });
    const late = await post(`/maud/case/${ref}/reply`, { text: "late" });
    expect([late.status, late.data.error]).toEqual([400, "This case is closed."]);
  });

  it("Close takes one of the reasons and is logged; closing twice refuses", async () => {
    const { account, ref } = await newCase();
    expect((await post(`/maud/case/${ref}/close`, { reason: "lol" })).data.error).toBe("Pick a reason.");
    const r = await post(`/maud/case/${ref}/close`, { reason: "duplicate", note: "same as the other" });
    expect(r.status).toBe(200);
    expect(await audit("support_close")).toEqual([{ admin: KOFI, action: "support_close", target: account.id, detail: `${ref} duplicate`, reason: "same as the other" }]);
    expect((await env.DB.prepare("SELECT status, close_reason FROM support_cases WHERE ref = ?").bind(ref).first())).toEqual({ status: "closed", close_reason: "duplicate" });
    expect((await post(`/maud/case/${ref}/close`, { reason: "solved" })).data.error).toBe("This case is already closed.");
  });

  it("Tell Maud returns a draft for the box and sends or stores nothing", async () => {
    const { ref } = await newCase();
    const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM support_messages").first<any>()).n;
    const n = await count();
    const r = await post(`/maud/case/${ref}/coach`, { note: "tell them refunds take 5 to 10 days" });
    expect(r.status).toBe(200);
    expect(r.data.draft).toBe("Refunds take 5 to 10 days to reach your card.");
    expect(anthropic).toBe(1);
    expect(await count()).toBe(n);
    expect(await audit("support_reply")).toEqual([]);
    expect((await post(`/maud/case/${ref}/coach`, { note: "x" })).data.error).toBe("Type what Maud should tell them first.");
  });
});

describe("team messages", () => {
  it("go only between admin e-mails, at most 2000 characters, and are marked read only when the thread is read", async () => {
    await req("/", { as: AMA });                                     // Ama has opened the admin
    const solo = await req("/maud/poll?view=team");
    expect(solo.data.admins.map((x: any) => x.email)).toEqual([AMA]);
    expect(solo.data.admins[0]).toMatchObject({ online: true, unread: 0 });

    const sent = await post("/maud/team/send", { to: "Ama@Example.com", body: "Can you take SJ-1234? <b>thanks</b>" });
    expect(sent.status).toBe(200);
    expect(sent.data.message).toMatchObject({ mine: true, body: "Can you take SJ-1234? <b>thanks</b>" });
    expect((await post("/maud/team/send", { to: "eve@example.com", body: "hi" })).data.error).toBe("You can only write to another admin.");
    expect((await post("/maud/team/send", { to: KOFI, body: "hi" })).data.error).toBe("You can only write to another admin.");
    expect((await post("/maud/team/send", { to: AMA, body: "   " })).data.error).toBe("Type a message first.");
    expect((await post("/maud/team/send", { to: AMA, body: "x".repeat(DM_MAX + 1) })).data.error).toBe(`A message is at most ${DM_MAX} characters.`);
    expect((await post("/maud/team/send", { to: AMA, body: "hi" }, { origin: null })).status).toBe(403);

    const ama = await req("/maud/poll?view=team", { as: AMA });
    expect(ama.data.unread).toBe(1);
    expect(ama.data.admins).toEqual([expect.objectContaining({ email: KOFI, unread: 1, online: true })]);
    const thread = await req(`/maud/poll?view=dm&with=${KOFI}&since=0`, { as: AMA });
    expect(thread.data.messages).toEqual([expect.objectContaining({ mine: false, body: "Can you take SJ-1234? <b>thanks</b>", read: false })]);
    expect((await req("/maud/poll", { as: AMA })).data.unread).toBe(1);   // reading the thread did not mark it
    expect((await post("/maud/team/read", { with: KOFI }, { as: AMA })).data.marked).toBe(1);
    expect((await req("/maud/poll", { as: AMA })).data.unread).toBe(0);
    const mine = await req(`/maud/poll?view=dm&with=${AMA}&since=0`);
    expect(mine.data.messages[0]).toMatchObject({ mine: true, read: true });
    expect((await req("/maud/poll?view=dm&with=eve@example.com")).status).toBe(404);
    expect((await post("/maud/team/read", { with: "eve@example.com" })).data.marked).toBe(0);
  });

  it("with one admin, the Team view is empty; an admin away longer than the window has no dot", async () => {
    const one = await req("/maud/poll?view=team", { as: KOFI });
    expect(one.data.admins).toEqual([]);                             // Ama never opened the admin
    await env.DB.prepare("INSERT INTO admin_seen(email, last_seen) VALUES(?, ?)").bind(AMA, Math.floor(Date.now() / 1000) - ONLINE_SECONDS - 60).run();
    expect((await req("/maud/poll?view=team")).data.admins).toEqual([expect.objectContaining({ email: AMA, online: false })]);
  });
});
