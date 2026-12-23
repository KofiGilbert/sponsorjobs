// The admin dashboard's pages and its few write actions: give a month of a plan, add interviews,
// suspend and restore, delete, change or pause the trial AI limit. Each action needs the admin host's
// own origin and a reason, and leaves an audit row; the pages read Stripe, the feed manifest and
// GitHub through stubbed fetches and keep rendering when those fail. No network.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { resetAccessCertCache } from "../src/access";
import { resetAdminCache, productFor } from "../src/admin_data";
import { INTERVIEW_SECONDS } from "../src/metering";
import { FREE_POOL_USER } from "../src/store";
import { dayOf } from "../src/metering";
import { call, env, newAccount, okReply, signedInAccount } from "./helpers";

const TEAM = "sjteam";
const ISS = "https://sjteam.cloudflareaccess.com";
const AUD = "aud-tag-0123456789abcdef";
const ADMIN = "kofi@example.com";
const CFG: Partial<Env> = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: ADMIN };
const HOST = "https://admin.sponsorjobs.ai";

const enc = new TextEncoder();
const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
let good: CryptoKeyPair;
let jwks: unknown;
beforeAll(async () => {
  good = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", good.publicKey)) as JsonWebKey;
  jwks = { keys: [{ kid: "kid-1", kty: "RSA", alg: "RS256", use: "sig", n: pub.n, e: pub.e }] };
});
async function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "kid-1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: ISS, email: ADMIN, iat: now, nbf: now - 5, exp: now + 600, sub: "u1" }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", good.privateKey, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}

// The outside world, stubbed: Access certs, Stripe charges, the feed manifests, GitHub runs, Anthropic.
let stripeCharges: unknown[] = [];
let feedAt = new Date().toISOString();
let ghRuns: unknown[] = [];
let outside: { stripe: number; feed: number; github: number } = { stripe: 0, feed: 0, github: 0 };
function stubWorld() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    const u = req.url;
    if (u === `${ISS}/cdn-cgi/access/certs`) return Response.json(jwks);
    if (u.startsWith("https://api.stripe.com/v1/charges")) { outside.stripe++; return Response.json({ data: stripeCharges }); }
    if (u === "https://feed.sponsorjobs.ai/feed/manifest.json") { outside.feed++; return Response.json({ generated_at: feedAt, count: 248256 }); }
    if (u === "https://feed.sponsorjobs.ai/feed/sponsors/manifest.json") return Response.json({ employers: 578979, generated_at: feedAt });
    if (u.startsWith("https://api.github.com/")) { outside.github++; return Response.json({ workflow_runs: ghRuns }); }
    if (u.startsWith("https://api.anthropic.com/")) return Response.json(okReply().body);
    throw new Error(`unexpected fetch ${u}`);
  });
}

async function get(path: string, extra: Partial<Env> = {}) {
  const res = await worker.fetch(new Request(`${HOST}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await jwt() } }),
    { ...env, ...CFG, ...extra } as Env);
  return { status: res.status, text: await res.text(), headers: res.headers };
}
async function post(path: string, form: Record<string, string>, o: { origin?: string | null } = {}) {
  const headers: Record<string, string> = { "Cf-Access-Jwt-Assertion": await jwt(), "content-type": "application/x-www-form-urlencoded" };
  if (o.origin !== null) headers.Origin = o.origin ?? HOST;
  const res = await worker.fetch(new Request(`${HOST}${path}`, { method: "POST", headers, body: new URLSearchParams(form).toString() }),
    { ...env, ...CFG } as Env);
  return { status: res.status, location: res.headers.get("location") ?? "", text: await res.text() };
}
const flashOf = (location: string) => {
  const u = new URL(location, HOST);
  return { ok: u.searchParams.get("ok"), err: u.searchParams.get("err"), path: u.pathname };
};
/** The page's main table only (the right sidebar's Contacts also link to people). */
const tbody = (html: string) => html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
const auditRows = async (target: string) =>
  (await env.DB.prepare("SELECT admin, action, detail, reason FROM admin_actions WHERE target = ? ORDER BY id").bind(target)
    .all<{ admin: string; action: string; detail: string; reason: string }>()).results;

beforeEach(() => {
  resetAccessCertCache(); resetAdminCache();
  stripeCharges = []; ghRuns = []; feedAt = new Date().toISOString(); outside = { stripe: 0, feed: 0, github: 0 };
  stubWorld();
});
afterEach(() => vi.restoreAllMocks());

describe("every page renders behind Access", () => {
  it("overview, users, a person, revenue, usage, health and audit all answer 200, and nothing without a token", async () => {
    const a = await signedInAccount();
    for (const path of ["/", "/users", `/users/${a.id}`, "/revenue", "/usage", "/health", "/feed", "/alerts", "/audit", "/stops", "/stops?type=captcha"]) {
      const r = await get(path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(r.text).toContain("ByeWind");                         // the CC BY 4.0 credit
      const anon = await worker.fetch(new Request(`${HOST}${path}`), { ...env, ...CFG } as Env);
      expect(anon.status).toBe(403);
    }
    expect((await get("/users/acct_does_not_exist")).status).toBe(404);
    expect((await get("/nope")).status).toBe(404);
    expect((await get("/users/%E0%A4%A")).status).toBe(404);       // a malformed escape is not a crash
  });

  it("keeps rendering when Stripe, the feed and GitHub all fail", async () => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const u = new Request(input as RequestInfo).url;
      if (u === `${ISS}/cdn-cgi/access/certs`) return Response.json(jwks);
      return new Response("down", { status: 500 });
    });
    for (const path of ["/", "/revenue", "/health"]) expect((await get(path, { STRIPE_TEST_SECRET_KEY: "sk_test_x" })).status).toBe(200);
    expect((await get("/feed")).text).toContain("Unreadable");
  });
});

describe("users", () => {
  it("lists people with their whole e-mail, searches, filters and never shows the pool row or an install", async () => {
    const a = await signedInAccount("zoe.findme@example.com");
    const install = await newAccount();                             // never signed in: not a person
    const all = await get("/users");
    expect(all.text).toContain("zoe.findme@example.com");
    expect(all.text).not.toContain(FREE_POOL_USER);
    expect(all.text).not.toContain(`/users/${install.id}`);
    const found = await get("/users?q=findme");
    expect(found.text).toContain(`/users/${a.id}`);
    expect(found.text).toContain("All users: &quot;findme&quot;");
    const byId = await get(`/users?q=${a.id.slice(0, 10)}`);
    expect(byId.text).toContain(`/users/${a.id}`);
    expect(tbody((await get("/users?filter=trial")).text)).toContain(`/users/${a.id}`);
    expect(tbody((await get("/users?filter=standard")).text)).not.toContain(`/users/${a.id}`);
    expect(tbody((await get("/users?filter=suspended")).text)).not.toContain(`/users/${a.id}`);
    expect(tbody((await get("/users?filter=email")).text)).toContain(`/users/${a.id}`);   // an old link: All users
  });

  it("a person's page shows the whole e-mail at once; there is no reveal step", async () => {
    const a = await signedInAccount("show.me@example.com");
    const page = await get(`/users/${a.id}`);
    expect(page.text).toContain("<h1>show.me@example.com</h1>");
    expect(page.text).not.toContain("Show full e-mail");
    expect((await post(`/users/${a.id}/reveal`, {})).status).toBe(405);
    expect(await auditRows(a.id)).toEqual([]);
  });
});

describe("support actions", () => {
  it("shows one action at a time behind the kit's tabs", async () => {
    const a = await newAccount();
    const plan = await get(`/users/${a.id}`);
    expect(plan.text).toContain(`action="/users/${a.id}/give-plan"`);
    expect(plan.text).toContain('<option value="standard_monthly">Standard, 30 days</option>');
    expect(plan.text).not.toContain("Pass");
    // Every action's form is in the page (the tabs switch in place); only the chosen one shows.
    expect(plan.text).toContain(`<div data-pane="suspend" hidden><form class="act" method="post" action="/users/${a.id}/suspend"`);
    expect(plan.text).toContain(`<div data-pane="plan"><form`);
    const sus = await get(`/users/${a.id}?act=suspend`);
    expect(sus.text).toContain(`<div data-pane="suspend"><form class="act" method="post" action="/users/${a.id}/suspend"`);
    expect(sus.text).toContain('<a class="ltab on" data-tab="suspend" href="/users/' + a.id + '?act=suspend">Suspend</a>');
  });

  it("give a plan: 30 days of it, says so, logs it, and is not counted as a Stripe purchase", async () => {
    const a = await signedInAccount();
    expect(flashOf((await post(`/users/${a.id}/give-plan`, { plan: "pass90", reason: "old pass" })).location).err).toBe("Pick a plan.");
    const r = await post(`/users/${a.id}/give-plan`, { plan: "pro_monthly", reason: "beta tester" });
    expect(r.status).toBe(303);
    expect(flashOf(r.location)).toEqual({ ok: "Pro given for 30 days.", err: null, path: `/users/${a.id}` });
    const u = await env.DB.prepare("SELECT plan, pass_until FROM users WHERE user = ?").bind(a.id).first<{ plan: string; pass_until: number }>();
    expect(u!.plan).toBe("pro_monthly");
    expect(u!.pass_until).toBeGreaterThan(Math.floor(Date.now() / 1000) + 29 * 86_400);
    expect(await auditRows(a.id)).toEqual([{ admin: ADMIN, action: "give_plan", detail: "pro_monthly", reason: "beta tester" }]);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM processed_events WHERE key LIKE 'checkout:%' AND key LIKE '%' || ? || '%'").bind(a.id).first<{ n: number }>();
    expect(n!.n).toBe(0);
    const page = await get(r.location);
    expect(page.text).toContain("Pro given for 30 days.");
    expect(page.text).toContain("beta tester");                    // in the person's admin history
    expect(page.text).toContain('<span class="dot ok"></span>Pro</span>');
    expect(tbody((await get("/users?filter=pro")).text)).toContain(`/users/${a.id}`);
    expect((await get("/audit")).text).toContain("Give plan");
  });

  it("add interviews: 1 to 10, as never-expiring credit", async () => {
    const a = await newAccount();
    const r = await post(`/users/${a.id}/add-interviews`, { interviews: "2", reason: "bad call" });
    expect(flashOf(r.location).ok).toBe("2 interviews added.");
    const u = await env.DB.prepare("SELECT credit_seconds FROM users WHERE user = ?").bind(a.id).first<{ credit_seconds: number }>();
    expect(u!.credit_seconds).toBe(2 * INTERVIEW_SECONDS);
    expect(flashOf((await post(`/users/${a.id}/add-interviews`, { interviews: "11", reason: "too many" })).location).err)
      .toBe("Pick 1 to 10 interviews.");
  });

  it("every action needs a reason, and nothing changes without one", async () => {
    const a = await newAccount();
    const r = await post(`/users/${a.id}/give-plan`, { plan: "standard_monthly", reason: " " });
    expect(flashOf(r.location).err).toBe("Type a short reason first.");
    expect(await env.DB.prepare("SELECT plan FROM users WHERE user = ?").bind(a.id).first()).toBeNull();
    expect(await auditRows(a.id)).toEqual([]);
  });

  it("suspend signs the account out everywhere until restored; it needs SUSPEND typed", async () => {
    const a = await newAccount();
    expect((await call("/account/me", { token: a.token })).status).toBe(200);
    const unconfirmed = await post(`/users/${a.id}/suspend`, { reason: "abuse", confirm: "yes" });
    expect(flashOf(unconfirmed.location).err).toBe("Type SUSPEND to confirm.");
    expect((await call("/account/me", { token: a.token })).status).toBe(200);

    const r = await post(`/users/${a.id}/suspend`, { reason: "scripted sign-ups", confirm: "SUSPEND" });
    expect(flashOf(r.location).ok).toContain("Account suspended.");
    expect((await call("/account/me", { token: a.token })).status).toBe(401);
    expect((await call("/llm/complete", { token: a.token, body: { prompt: "hi" } })).status).toBe(401);
    expect((await get("/users?filter=suspended")).text).toContain(`/users/${a.id}`);
    expect(flashOf((await post(`/users/${a.id}/suspend`, { reason: "again", confirm: "SUSPEND" })).location).err)
      .toBe("That account is already suspended.");

    const back = await post(`/users/${a.id}/unsuspend`, { reason: "appeal accepted" });
    expect(flashOf(back.location).ok).toBe("Account restored.");
    expect((await call("/account/me", { token: a.token })).status).toBe(200);
    expect((await auditRows(a.id)).map((x) => x.action)).toEqual(["suspend", "unsuspend"]);
  });

  it("delete user: needs DELETE typed, removes the account through the same deletion, logs it, and goes back to the list", async () => {
    const a = await signedInAccount("gone.soon@example.com");
    const tab = await get(`/users/${a.id}?act=delete`);
    expect(tab.text).toContain(`action="/users/${a.id}/delete"`);
    expect(tab.text).toContain('<a class="ltab on" data-tab="delete" href="/users/' + a.id + '?act=delete">Delete</a>');
    const unconfirmed = await post(`/users/${a.id}/delete`, { reason: "asked by e-mail", confirm: "delete" });
    expect(flashOf(unconfirmed.location).err).toBe("Type DELETE to confirm.");
    expect((await call("/account/me", { token: a.token })).status).toBe(200);
    expect(flashOf((await post(`/users/${a.id}/delete`, { reason: "", confirm: "DELETE" })).location).err).toBe("Type a short reason first.");

    const r = await post(`/users/${a.id}/delete`, { reason: "asked by e-mail", confirm: "DELETE" });
    expect(r.status).toBe(303);
    expect(flashOf(r.location)).toEqual({ ok: "Account deleted.", err: null, path: "/users" });
    expect((await call("/account/me", { token: a.token })).status).toBe(401);
    expect(await env.DB.prepare("SELECT 1 FROM accounts WHERE account_id = ?").bind(a.id).first()).toBeNull();
    expect(await auditRows(a.id)).toEqual([{ admin: ADMIN, action: "delete_account", detail: "", reason: "asked by e-mail" }]);
    expect((await get(`/users/${a.id}`)).status).toBe(404);
    expect((await get("/audit")).text).toContain("Delete user");
    expect(flashOf((await post(`/users/${a.id}/delete`, { reason: "again", confirm: "DELETE" })).location).err).toBe("No account with that id.");
  });

  it("refuses a write from another site, with no origin at all, or for an unknown account", async () => {
    const a = await newAccount();
    expect((await post(`/users/${a.id}/give-plan`, { plan: "standard_monthly", reason: "x y z" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(`/users/${a.id}/give-plan`, { plan: "standard_monthly", reason: "x y z" }, { origin: null })).status).toBe(403);
    expect(flashOf((await post("/users/acct_nobody/give-plan", { plan: "standard_monthly", reason: "x y z" })).location).err).toBe("No account with that id.");
    expect(await env.DB.prepare("SELECT plan FROM users WHERE user = ?").bind(a.id).first()).toBeNull();
  });
});

describe("the trial AI limit (kill switch)", () => {
  async function freeCall() {
    const a = await newAccount();
    return call("/llm/complete", { token: a.token, body: { prompt: "hi" } });
  }

  it("pause needs PAUSE typed; once paused, free AI answers 503 free_busy; 'default' brings it back", async () => {
    await env.DB.prepare("DELETE FROM admin_settings").run();
    expect((await freeCall()).status).toBe(200);
    expect(flashOf((await post("/settings/free-pool", { mode: "paused", reason: "bill spike" })).location).err).toBe("Type PAUSE to confirm.");
    const r = await post("/settings/free-pool", { mode: "paused", reason: "bill spike", confirm: "PAUSE" });
    expect(flashOf(r.location)).toEqual({ ok: "The trial AI is paused. Paid plans are not affected.", err: null, path: "/usage" });
    const busy = await freeCall();
    expect(busy.status).toBe(503);
    expect(busy.data.reason).toBe("free_busy");
    expect((await get("/")).text).toContain("The trial AI is paused");
    expect((await get("/usage")).text).toContain("Paused, Just now");
    await post("/settings/free-pool", { mode: "default", reason: "back to normal" });
    expect((await freeCall()).status).toBe(200);
    const log = (await env.DB.prepare("SELECT action, detail FROM admin_actions WHERE action = 'set_free_pool' ORDER BY id").all()).results;
    expect(log.slice(-2)).toEqual([{ action: "set_free_pool", detail: "paused" }, { action: "set_free_pool", detail: "default" }]);
  });

  it("a custom limit applies to today's spend; bad numbers are refused", async () => {
    await env.DB.prepare("DELETE FROM admin_settings").run();
    await env.DB.prepare("INSERT INTO usage(user, period, llm_tokens) VALUES(?, ?, 5000) ON CONFLICT(user, period) DO UPDATE SET llm_tokens = 5000")
      .bind(FREE_POOL_USER, dayOf(Date.now())).run();
    expect(flashOf((await post("/settings/free-pool", { mode: "custom", tokens: "abc", reason: "test it" })).location).err).toContain("Enter a daily limit");
    await post("/settings/free-pool", { mode: "custom", tokens: "4,000", reason: "test it" });
    expect((await freeCall()).status).toBe(503);
    await post("/settings/free-pool", { mode: "custom", tokens: "1000000", reason: "test it" });
    expect((await freeCall()).status).toBe(200);
    const stats = JSON.parse((await get("/admin/api/stats")).text);
    expect(stats.free_pool_today.cap).toBe(1_000_000);
    await env.DB.prepare("DELETE FROM admin_settings").run();
  });
});

describe("the daily e-mail limit (Health page)", () => {
  const mailRow = () => env.DB.prepare("SELECT value, updated_by FROM admin_settings WHERE key = 'mail_daily_limit'").first();

  it("saves a whole number, logs who and why, and every mail number follows it", async () => {
    await env.DB.prepare("DELETE FROM admin_settings").run();
    expect((await get("/health")).text).toContain("This must match the e-mail plan's daily limit.");
    const r = await post("/settings/mail-limit", { limit: "3,000", reason: "plan upgrade" });
    expect(r.location.endsWith("#mail-limit")).toBe(true);
    expect(flashOf(r.location)).toEqual({ ok: "The daily e-mail limit is now 3,000.", err: null, path: "/health" });
    expect(await mailRow()).toEqual({ value: "3000", updated_by: ADMIN });
    const log = (await env.DB.prepare("SELECT admin, action, target, detail, reason FROM admin_actions WHERE action = 'set_mail_limit' ORDER BY id DESC LIMIT 1").first());
    expect(log).toEqual({ admin: ADMIN, action: "set_mail_limit", target: "", detail: "3000", reason: "plan upgrade" });
    const page = (await get("/health")).text;
    expect(page).toContain("<b>3,000</b>");
    expect(page).toContain(ADMIN);
    const stats = JSON.parse((await get("/admin/api/stats")).text);
    expect(stats.sign_in_emails).toMatchObject({ daily_cap: 3000, monthly_cap: 90_000 });
    expect((await get("/audit")).text).toContain("Daily e-mail limit");
    await env.DB.prepare("DELETE FROM admin_settings").run();
  });

  it("refuses bad numbers, a missing reason and another site, and changes nothing", async () => {
    await env.DB.prepare("DELETE FROM admin_settings").run();
    const logged = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_actions WHERE action = 'set_mail_limit'").first<{ n: number }>())?.n ?? 0;
    const before = await logged();
    for (const limit of ["abc", "9", "1000001", "12.5", "-50", ""]) {
      expect(flashOf((await post("/settings/mail-limit", { limit, reason: "test it" })).location).err, limit)
        .toBe("Enter a whole number from 10 to 1,000,000.");
    }
    expect(flashOf((await post("/settings/mail-limit", { limit: "500", reason: "" })).location).err).toBe("Type a short reason first.");
    expect((await post("/settings/mail-limit", { limit: "500", reason: "test it" }, { origin: "https://evil.example" })).status).toBe(403);
    expect(await mailRow()).toBeNull();
    expect(await logged()).toBe(before);
    expect((await get("/health")).text).toContain("<b>100</b>");
  });
});

describe("revenue (Stripe)", () => {
  it("nets out refunds, labels products by price, shows buyers' e-mails, flags disputes, and checks the webhook count", async () => {
    const now = Math.floor(Date.now() / 1000);
    stripeCharges = [
      { id: "ch_1", created: now - 3600, amount: 2900, amount_refunded: 0, currency: "usd", paid: true, status: "succeeded", billing_details: { email: "buyer.one@example.com" } },
      { id: "ch_2", created: now - 10 * 86_400, amount: 6900, amount_refunded: 6900, currency: "usd", paid: true, status: "succeeded", receipt_email: "buyer.two@example.com" },
      { id: "ch_3", created: now - 2 * 86_400, amount: 2400, amount_refunded: 0, currency: "usd", paid: true, status: "succeeded", disputed: true },
    ];
    const r = await get("/revenue", { STRIPE_TEST_SECRET_KEY: "sk_test_x" });
    expect(r.text).toContain("$53.00");                            // 30 days: 29 + (69 - 69) + 24
    expect(r.text).toContain("Old pass, 30 days");
    expect(r.text).toContain("Old pack of 3 interviews");
    expect(r.text).toContain("buyer.one@example.com");
    expect(r.text).not.toContain("Job Hunt Pass");
    expect(r.text).toContain("Disputed");
    expect(r.text).toContain("Test mode");
    expect(r.text).toContain("https://dashboard.stripe.com/test/payments/ch_1");
    expect(r.text).toContain('<span class="dot bad"></span>No');   // 3 paid, 0 granted by the webhook here
    expect((await get("/", { STRIPE_TEST_SECRET_KEY: "sk_test_x" })).text).toContain("1 payment is disputed");
    expect(outside.stripe).toBe(1);                                 // cached for 5 minutes
  });

  it("maps our price labels back to products", () => {
    expect(productFor(2900)).toBe("pass30");
    expect(productFor(6900)).toBe("pass90");
    expect(productFor(1200)).toBe("pack_1");
    expect(productFor(3300)).toBe("pack_3");
    // Packs bought at the prices before 2026-11-25 are still named.
    expect(productFor(900)).toBe("pack_1");
    expect(productFor(2400)).toBe("pack_3");
    expect(productFor(3900)).toBe("pack_5");
    expect(productFor(1234)).toBe("other");
    // A charge that paid an invoice is a renewing plan: $29 is then the Student plan, not the pass.
    expect(productFor(2900, true)).toBe("student_monthly");
    expect(productFor(6900, true)).toBe("student_quarterly");
    expect(productFor(4900, true)).toBe("standard_monthly");
    // $119 an invoice is Pro (monthly, on sale since 2026-12-09), not the unsold every-3-months Standard.
    expect(productFor(11900, true)).toBe("pro_monthly");
    expect(productFor(1234, true)).toBe("plan_other");
    // Credit (2026-12-09) is a one-time charge of its own amount.
    expect(productFor(1500)).toBe("credit_15");
    expect(productFor(3000)).toBe("credit_30");
    expect(productFor(6000)).toBe("credit_60");
  });

  it("counts renewing plans and their monthly recurring revenue", async () => {
    stubWorld();
    const t = Math.floor(Date.now() / 1000);
    const add = (id: string, plan: string, status: string, canceling: number, end = t + 86_400) =>
      env.DB.prepare("INSERT INTO subscriptions(id, user, plan, status, current_period_end, cancel_at_period_end, created_at) " +
                     "VALUES(?, ?, ?, ?, ?, ?, ?)").bind(id, `acct_${id}`, plan, status, end, canceling, t).run();
    await env.DB.prepare("DELETE FROM subscriptions").run();
    await add("s1", "student_monthly", "active", 0);           // $29
    await add("s2", "standard_quarterly", "active", 1);        // $119 / 3, canceling but paid up
    await add("s3", "standard_monthly", "past_due", 0);        // payment failed: not in MRR
    await add("s4", "standard_monthly", "canceled", 0);        // ended: not counted
    await add("s5", "standard_monthly", "active", 0, t - 10);  // period over: not counted
    const { subscriptionStats } = await import("../src/admin");
    const rows = (await env.DB.prepare("SELECT plan, status, cancel_at_period_end AS canceling, COUNT(*) AS n FROM subscriptions " +
      "WHERE status IN ('active', 'trialing', 'past_due') AND current_period_end > ? GROUP BY plan, status, cancel_at_period_end")
      .bind(t).all<{ plan: string; status: string; canceling: number; n: number }>()).results;
    const s = subscriptionStats(rows);
    expect(s).toMatchObject({ active: 3, renewing: 2, canceling: 1, past_due: 1, mrr_usd: 68.67 });
    expect(s.by_plan.student_monthly).toMatchObject({ active: 1, mrr_usd: 29 });
    const r = await get("/revenue", { STRIPE_TEST_SECRET_KEY: "sk_test_x" });
    expect(r.text).toContain("Plans");
    expect(r.text).toContain("Student, monthly");
    expect(r.text).toContain("$68.67");
    await env.DB.prepare("DELETE FROM subscriptions").run();
  });

  it("with only the monthly plans sold, MRR is the plain sum and the 3-month rows read zero", async () => {
    const { subscriptionStats } = await import("../src/admin");
    const s = subscriptionStats([
      { plan: "student_monthly", status: "active", canceling: 0, n: 3 },     // 3 x $29
      { plan: "standard_monthly", status: "active", canceling: 0, n: 2 },    // 2 x $49
      { plan: "standard_monthly", status: "active", canceling: 1, n: 1 },    // canceling, still paid up
      { plan: "standard_monthly", status: "past_due", canceling: 0, n: 1 },  // failed payment: not in MRR
    ]);
    expect(s).toMatchObject({ active: 7, renewing: 6, canceling: 1, past_due: 1, mrr_usd: 3 * 29 + 3 * 49 });
    expect(s.by_plan.student_monthly).toMatchObject({ active: 3, mrr_usd: 87 });
    expect(s.by_plan.standard_monthly).toMatchObject({ active: 4, past_due: 1, mrr_usd: 147 });
    for (const q of ["student_quarterly", "standard_quarterly"]) {
      expect(s.by_plan[q]).toEqual({ active: 0, renewing: 0, canceling: 0, past_due: 0, mrr_usd: 0 });
    }
  });
});

describe("health", () => {
  it("shows the feed's age and a failed GitHub run, and raises both on the overview", async () => {
    feedAt = new Date(Date.now() - 20 * 3600_000).toISOString();
    ghRuns = [
      { name: "grow-boards", conclusion: "failure", status: "completed", updated_at: new Date().toISOString(), html_url: "https://github.com/x/1", head_branch: "main" },
      { name: "tests", conclusion: "success", status: "completed", updated_at: new Date().toISOString(), html_url: "https://github.com/x/2", head_branch: "main" },
    ];
    const h = await get("/feed");
    expect(h.text).toContain("248,256");
    expect(h.text).toContain("Stale");
    expect(h.text).toContain("578,979");
    expect(h.text).toContain("grow-boards");
    const o = await get("/");
    expect(o.text).toContain("The job feed is out of date");
    expect(o.text).toContain('GitHub &quot;grow-boards&quot; failed');
    expect(o.text).toContain('class="nbadge"');                  // a count beside Health
  });

  it("the test alert is logged as a dashboard alert", async () => {
    const r = await post("/admin/test-alert", {});
    expect(r.status).toBe(200);
    const row = await env.DB.prepare("SELECT action, detail FROM admin_actions WHERE action = 'test_alert' ORDER BY id DESC LIMIT 1").first();
    expect(row).toEqual({ action: "test_alert", detail: "Test alert: outage alerts show here." });
  });
});

describe("audit log", () => {
  it("lists every action with who, what and why, and offers older pages", async () => {
    const a = await newAccount();
    await post(`/users/${a.id}/add-interviews`, { interviews: "1", reason: "goodwill <b>gesture</b>" });
    const r = await get("/audit");
    expect(r.text).toContain("Add interviews");
    expect(r.text).toContain(ADMIN);
    expect(r.text).toContain("goodwill &lt;b&gt;gesture&lt;/b&gt;");
    expect(r.text).not.toContain("<b>gesture</b>");
  });
});

describe("the kit's controls", () => {
  async function getWith(path: string, cookie: string) {
    const res = await worker.fetch(new Request(`${HOST}${path}`, { headers: { "Cf-Access-Jwt-Assertion": await jwt(), cookie } }), { ...env, ...CFG } as Env);
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  const cookieOf = (h: Headers) => (h.get("set-cookie") ?? "").split(";")[0]!;

  it("the header's sun, sidebar and star buttons set a cookie and come back; the page follows it", async () => {
    const theme = await getWith("/prefs?theme=dark&back=%2Fusage", "");
    expect(theme.status).toBe(303);
    expect(theme.headers.get("location")).toBe("/usage");
    expect(theme.headers.get("set-cookie")).toContain("HttpOnly");
    const c1 = cookieOf(theme.headers);
    expect((await getWith("/usage", c1)).text).toContain('<html lang="en" data-theme="dark">');
    const side = await getWith("/prefs?toggle=side&back=%2F", c1);
    const c2 = cookieOf(side.headers);
    expect((await getWith("/", c2)).text).toContain('class="app withrail noside"');
    const rail = await getWith("/prefs?toggle=rail&back=%2F", c2);
    expect((await getWith("/", cookieOf(rail.headers))).text).not.toContain('<aside class="rail">');
    const fav = await getWith("/prefs?fav=1&label=Job%20feed&back=%2Ffeed", "");
    const page = await getWith("/", cookieOf(fav.headers));
    expect(page.text).toContain('<a class="nav fav" href="/feed">');
  });

  it("never sends you to another site, and Recently remembers a person by their e-mail", async () => {
    const evil = await getWith("/prefs?theme=dark&back=%2F%2Fevil.example", "");
    expect(evil.headers.get("location")).toBe("/");
    for (const bad of ["%2F%5Cevil.example", "%2F%5C%5Cevil.example", "%2Fa%01b"]) {
      expect((await getWith(`/prefs?theme=dark&back=${bad}`, "")).headers.get("location"), bad).toBe("/");
    }
    const a = await signedInAccount("recent.person@example.com");
    const visit = await getWith(`/users/${a.id}`, "");
    const tabbed = await getWith("/prefs?tab=recently&back=%2F", cookieOf(visit.headers));
    const home = await getWith("/", cookieOf(tabbed.headers));
    expect(home.text).toContain('<a class="nav fav" href="/users/' + a.id + '"><span class="slot"><span class="fdot"></span></span><span>recent.person@example.com</span></a>');
  });

  it("the overview's Today menu and chart tabs are links that change the page", async () => {
    const r = await get("/?range=7d&chart=revenue");
    expect(r.text).toContain('<summary class="tbtn">Last 7 days');
    expect(r.text).toContain('<a class="ltab on" data-tab="revenue" href="/?range=7d&amp;chart=revenue">Revenue</a>');
    // all three charts are in the page, the chosen one shown, so the tabs switch without a page load
    expect(r.text).toContain('<div class="lchart" data-pane="revenue">');
    expect(r.text).toContain('<div class="lchart" data-pane="users" hidden>');
    expect(r.text).toContain('<div class="lchart" data-pane="ai" hidden>');
    expect(r.text).toContain("This year");
    expect(r.headers.get("content-security-policy")).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/);
    expect(r.text.match(/<script>/g)).toHaveLength(2);                // the ⌘K shortcut and Maud's bubble
    // three hashes: those two, and the Support page's chat photo resizer (src/team_profiles.ts)
    expect(r.headers.get("content-security-policy")).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+' 'sha256-[A-Za-z0-9+/=]+' 'sha256-[A-Za-z0-9+/=]+';/);
  });
});

describe("Cloudflare free plan (src/admin_cf.ts)", () => {
  const db = env.SEARCH_DB!;
  const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const clear = () => db.exec("DELETE FROM cf_usage; DELETE FROM search_budget_days; DELETE FROM search_usage;");

  it("no snapshot: the Health card says so and no page has the banner", async () => {
    await clear();
    const h = await get("/health");
    expect(h.text).toContain("Cloudflare Free Plan");
    expect(h.text).toContain("No snapshot yet");
    expect((await get("/")).text).not.toContain("Time to switch to Workers Paid");
  });

  it("a limit at 72%: the banner on top of every page, the card, and a notification", async () => {
    await clear();
    await db.prepare("INSERT INTO cf_usage (day, taken_at, worker_requests, d1_rows_read, d1_rows_written, d1_storage_bytes, " +
      "d1_largest_bytes, load_rows, load_total, load_per_day, load_ready) VALUES (?, ?, 72000, 1000, 1000, 1000, 1000, 10, 100, 30, 0)")
      .bind(yesterday(), new Date().toISOString()).run();
    for (const path of ["/", "/users", "/feed", "/audit"]) {
      const r = await get(path);
      expect(r.text, path).toContain("Time to switch to Workers Paid ($5 a month)");
      expect(r.text, path).toContain("Workers requests reached 72% of the free 100,000 a day");
      expect(r.text, path).toContain("https://www.cloudflare.com/plans/developer-platform/");
    }
    const h = await get("/health");
    expect(h.text).toContain("72,000 (72%)");
    expect(h.text).toContain("10 of 100 jobs loaded, about 3 days left");
    expect(h.text).toContain('class="nbadge"');                  // a count beside Health
    await db.prepare("UPDATE cf_usage SET worker_requests = 55000").run();
    const close = await get("/");
    expect(close.text).not.toContain("Time to switch");
    expect(close.text).toContain("Getting close to the Cloudflare free plan");
    await clear();
  });
});

describe("AI credit warning", () => {
  const clear = async () => { await env.DB.prepare("DELETE FROM ai_credit").run(); };

  it("asks for the balance, saves it, and warns on Home and Alerts once it runs low", async () => {
    await clear();
    expect((await get("/")).text).toContain("Type the AI credit balance");
    const alerts = await get("/alerts");
    expect(alerts.text).toContain('id="ai-credit"');
    expect(alerts.text).toContain('action="/settings/ai-credit"');
    expect(flashOf((await post("/settings/ai-credit", { balance: "abc", warn: "10" })).location).err).toContain("Type the balance");
    const r = await post("/settings/ai-credit", { balance: "50", warn: "10" });
    expect(flashOf(r.location)).toMatchObject({ ok: "Saved. You'll be warned when about $10.00 is left.", path: "/alerts" });
    expect((await get("/")).text).not.toContain("AI credit is low");
    await env.DB.prepare("UPDATE ai_credit SET spent_micro = 45000000").run();
    expect((await get("/")).text).toContain("AI credit is low: about $5.00 left");
    expect((await get("/alerts")).text).toContain("Low");
    const log = (await env.DB.prepare("SELECT action, detail FROM admin_actions WHERE action = 'set_ai_credit' ORDER BY id DESC").first<{ detail: string }>());
    expect(log?.detail).toBe("Balance $50.00, warn under $10.00");
    expect(flashOf((await post("/settings/ai-credit", { balance: "50" }, { origin: "https://evil.example" })).location).path).not.toBe("/alerts");
    await clear();
  });
});
