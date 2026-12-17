// The admin dashboard brought up to date with the product (2026-12-17): the real logo on every page
// (sidebar, favicon, apple-touch-icon), every person's whole e-mail (escaped), no "Anonymous": an
// account without an e-mail is an install that never signed in, never listed or counted, and the
// Users filters follow the plans sold now (Trial, Trial ended, Pay as you go, Student, Standard, Pro,
// Cancelled, Suspended). Maud's faces show her whole head on a light blue tint. No network.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { resetAccessCertCache } from "../src/access";
import { resetAdminCache } from "../src/admin_data";
import { BRAND, NAV } from "../src/admin_ui";
import { ICON_16_SVG, ICON_SVG } from "../src/admin_brand";
import { call, env, newAccount, signedInAccount } from "./helpers";

const ISS = "https://sjteam.cloudflareaccess.com";
const AUD = "aud-tag-0123456789abcdef";
const ADMIN = "kofi@example.com";
const CFG: Partial<Env> = { ACCESS_TEAM_DOMAIN: "sjteam", ACCESS_AUD: AUD, ADMIN_EMAILS: ADMIN };
const HOST = "https://admin.sponsorjobs.ai";
const DAY = 86_400;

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
  key = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", key.publicKey)) as JsonWebKey;
  jwks = { keys: [{ kid: "kid-1", kty: "RSA", alg: "RS256", use: "sig", n: pub.n, e: pub.e }] };
});
async function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "kid-1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: ISS, email: ADMIN, iat: now, nbf: now - 5, exp: now + 600, sub: "u1" }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}
async function get(path: string, o: { access?: boolean } = {}) {
  const headers: Record<string, string> = o.access === false ? {} : { "Cf-Access-Jwt-Assertion": await jwt() };
  const res = await worker.fetch(new Request(`${HOST}${path}`, { headers }), { ...env, ...CFG } as Env);
  return { status: res.status, headers: res.headers, res };
}
const page = async (path: string) => { const r = await get(path); return { ...r, text: await r.res.text() }; };
const tbody = (html: string) => html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));

beforeEach(() => {
  resetAccessCertCache(); resetAdminCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const u = new Request(input as RequestInfo, init as RequestInit).url;
    if (u === `${ISS}/cdn-cgi/access/certs`) return Response.json(jwks);
    if (u.startsWith("https://api.stripe.com/")) return Response.json({ data: [] });
    if (u.startsWith("https://feed.sponsorjobs.ai/")) return Response.json({ generated_at: new Date().toISOString(), count: 1 });
    if (u.startsWith("https://api.github.com/")) return Response.json({ workflow_runs: [] });
    throw new Error(`unexpected fetch ${u}`);
  });
});
afterEach(() => vi.restoreAllMocks());

async function supportCase(token: string) {
  const r = await call("/support/cases", { token, body: { reason: "billing", summary: "Charged twice.", app_version: "0.4.2", os: "macOS 15.2",
    messages: [{ sender: "user", text: "I was charged twice" }] } });
  expect(r.status, r.text).toBe(200);
  return r.data.case.ref as string;
}

describe("the logo", () => {
  it("every page carries the favicon and apple-touch-icon, the CSP allows them, and the sidebar shows the icon, not a letter", async () => {
    const a = await signedInAccount();
    const ref = await supportCase(a.token);
    for (const path of ["/", "/users", `/users/${a.id}`, "/revenue", "/usage", "/health", "/feed", "/alerts", "/audit", "/stops",
                        "/support", `/support/${ref}`, "/support/help", "/nope"]) {
      const r = await page(path);
      expect(r.text, path).toContain(`<link rel="icon" href="${BRAND.favicon}" type="image/svg+xml">`);
      expect(r.text, path).toContain(`<link rel="apple-touch-icon" href="${BRAND.touch}">`);
      expect(r.headers.get("content-security-policy"), path).toContain("img-src 'self'");
      expect(r.text, path).toContain(`<a class="brand" href="/"><img class="logo" src="${BRAND.icon}" alt="" width="24" height="24"><span>SponsorJobs</span></a>`);
      expect(r.text, path).not.toContain('<span class="logo">S</span>');
    }
  });

  it("serves the logo files as they are, behind Access", async () => {
    const icon = await get(BRAND.icon);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(await icon.res.text()).toBe(ICON_SVG);
    expect(ICON_SVG).toContain('fill="#1E5BFF"');                    // the blue tile of docs/design/logo/sponsorjobs-icon.svg
    expect(await (await get(BRAND.favicon)).res.text()).toBe(ICON_16_SVG);
    const png = await get(BRAND.touch);
    expect(png.headers.get("content-type")).toBe("image/png");
    const b = new Uint8Array(await png.res.arrayBuffer());
    expect([...b.slice(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
    for (const p of [BRAND.icon, BRAND.favicon, BRAND.touch]) expect((await get(p, { access: false })).status).toBe(403);
  });
});

describe("people, not installs", () => {
  it("an account without an e-mail is never listed, counted or called Anonymous; a support case from one shows its id, muted", async () => {
    const person = await signedInAccount(`o'neil+${Date.now()}@example.com`);
    const install = await newAccount();                               // registered on first launch, never signed in
    const ref = await supportCase(install.token);
    const users = await page("/users");
    expect(tbody(users.text)).toContain(`/users/${person.id}`);
    expect(users.text).not.toContain(`/users/${install.id}`);
    const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE email IS NOT NULL AND email != ''").first<{ n: number }>())!.n;
    const stats = JSON.parse(await (await get("/admin/api/stats")).res.text());
    expect(stats.accounts.total).toBe(total);
    const support = await page("/support");
    expect(support.text).toContain(`<span class="muted mono">${install.id}</span>`);
    const one = await page(`/support/${ref}`);
    expect(one.text).toContain(`<span class="muted mono">${install.id}</span>`);
    const overview = await page("/");
    for (const [path, html] of [["/users", users.text], ["/support", support.text], [`/support/${ref}`, one.text], ["/", overview.text],
                                [`/users/${person.id}`, (await page(`/users/${person.id}`)).text]]) {
      expect(html, path).not.toMatch(/anonymous/i);
      expect(html, path).not.toContain("E-mail sign-in");
    }
  });

  it("every e-mail shows whole and escaped: Users, a person's page, Contacts, Activities, Support", async () => {
    const email = `o'neil+${Date.now()}@example.com`;
    const shown = email.replace("'", "&#39;");
    const a = await signedInAccount(email);
    await env.DB.prepare("UPDATE accounts SET email_at = ? WHERE account_id = ?").bind(Math.floor(Date.now() / 1000), a.id).run();
    const ref = await supportCase(a.token);
    expect(tbody((await page("/users")).text)).toContain(`>${shown}</a>`);
    expect((await page(`/users/${a.id}`)).text).toContain(`<h1>${shown}</h1>`);
    const home = await page("/");
    const railShown = shown.replace("@", "<wbr>@");                   // the rail lets a long address wrap at the @
    expect(home.text).toContain(`>${railShown}</a>`);                 // Contacts
    expect(home.text).toContain(`New account: ${railShown}`);         // Activities: when the account got its e-mail
    expect((await page("/support")).text).toContain(shown);
    expect((await page(`/support/${ref}`)).text).toContain(`>${shown}</a>`);
    for (const html of [home.text, (await page("/users")).text]) expect(html).not.toContain(`>${email}<`);   // never unescaped
  });
});

describe("Users follow the plans sold now", () => {
  it("the sidebar's filters and the table's columns name today's plans", async () => {
    const users = NAV.flatMap((g) => g.items).find((i) => i.id === "users")!;
    expect(users.children!.map((c) => c.label)).toEqual(
      ["Overview", "Trial", "Trial ended", "Pay as you go", "Student", "Standard", "Pro", "Cancelled", "Suspended"]);
    const html = (await page("/users")).text;
    for (const h of ["Person", "Plan", "Renews / ends", "AI tokens", "Resumes", "Interviews left", "Joined"]) expect(html).toContain(`<th>${h}</th>`);
    for (const old of ["On a pass", "Pass ends", "Packages", "Job Hunt Pass", "Season Pass", ">Free<"]) expect(html).not.toContain(old);
  });

  it("each person lands in one filter, with the right badge and renewal", async () => {
    const now = Math.floor(Date.now() / 1000);
    const mk = async (tag: string) => signedInAccount(`${tag}-${now}-${Math.random().toString(36).slice(2, 7)}@example.com`);
    const trial = await mk("trial");                                  // signedInAccount starts a trial now
    const ended = await mk("ended");
    await env.DB.prepare("UPDATE accounts SET trial_started_at = ? WHERE account_id = ?").bind(now - 8 * DAY, ended.id).run();
    const payg = await mk("payg");
    await env.DB.prepare("UPDATE accounts SET trial_started_at = ? WHERE account_id = ?").bind(now - 8 * DAY, payg.id).run();
    await env.DB.prepare("INSERT INTO credit_lots(user, cents_granted, cents_left, granted_at, expires_at, source) VALUES(?, 1500, 1500, ?, ?, ?)")
      .bind(payg.id, now, now + 365 * DAY, `test:${payg.id}`).run();
    const plan = async (id: string, name: string, until: number) =>
      env.DB.prepare("INSERT INTO users(user, plan, pass_until) VALUES(?, ?, ?) ON CONFLICT(user) DO UPDATE SET plan = excluded.plan, pass_until = excluded.pass_until")
        .bind(id, name, until).run();
    const student = await mk("student"); await plan(student.id, "student_monthly", now + 10 * DAY);
    const standard = await mk("standard"); await plan(standard.id, "standard_monthly", now + 10 * DAY);
    await env.DB.prepare("INSERT INTO subscriptions(id, user, plan, status, current_period_end, cancel_at_period_end, created_at) VALUES(?, ?, 'standard_monthly', 'active', ?, 0, ?)")
      .bind(`sub_${standard.id}`, standard.id, now + 10 * DAY, now).run();
    const pro = await mk("pro"); await plan(pro.id, "pro_monthly", now + 10 * DAY);
    const cancelled = await mk("cancelled"); await plan(cancelled.id, "standard_monthly", now - DAY);
    // Had a plan, so never a trial (src/trial.ts paid_before)
    await env.DB.prepare("UPDATE accounts SET trial_started_at = NULL, trial_ended_reason = 'paid_before' WHERE account_id = ?").bind(cancelled.id).run();
    const want: Record<string, { id: string; label: string }> = {
      trial: { id: trial.id, label: "Trial" }, trial_ended: { id: ended.id, label: "Trial ended" }, payg: { id: payg.id, label: "Pay as you go" },
      student: { id: student.id, label: "Student" }, standard: { id: standard.id, label: "Standard" }, pro: { id: pro.id, label: "Pro" },
      cancelled: { id: cancelled.id, label: "Cancelled" },
    };
    for (const [filter, w] of Object.entries(want)) {
      const html = (await page(`/users?filter=${filter}`)).text;
      expect(html, filter).toContain(`<h2>${w.label}</h2>`);
      for (const [other, o] of Object.entries(want)) {
        expect(tbody(html).includes(`/users/${o.id}`), `${o.label} under ${filter}`).toBe(other === filter);
      }
      const row = tbody(html).split("<tr>").find((r) => r.includes(`/users/${w.id}`))!;
      expect(row, filter).toContain(`</span>${w.label}</span>`);
    }
    const rowOf = async (filter: string, id: string) => tbody((await page(`/users?filter=${filter}`)).text).split("<tr>").find((r) => r.includes(id))!;
    expect(await rowOf("standard", standard.id)).toContain("Renews ");     // a running subscription
    expect(await rowOf("pro", pro.id)).toContain("Ends ");                 // no subscription: a given month
    expect(await rowOf("cancelled", cancelled.id)).toContain("Ended ");
    expect(await rowOf("trial", trial.id)).toContain("0 of 3");
    const p = (await page(`/users/${payg.id}`)).text;
    expect(p).toContain("$15.00");                                    // the credit, on the person's page
  });
});

describe("Maud's faces", () => {
  it("show her whole head centred on a light blue tint, in the bubble and the panel header", async () => {
    const html = (await page("/")).text;
    expect(html).toContain(".maud-root{--maud-tint:#DCE5FF}");
    expect(html).toContain(':root[data-theme="dark"] .maud-root{--maud-tint:#324066}');
    expect(html).toContain("background:var(--maud-tint)");
    expect(html).toContain(".maud-face img{position:absolute;left:-11.25px;top:-10.95px;width:78px;height:auto;");
    expect(html).toContain(".maud-hface img{position:absolute;left:-5px;top:-4.87px;width:34.67px;height:auto}");
  });
});

describe("leftovers after going live (2026-12-17)", () => {
  it("an old give_pass row reads Give plan, and Top AI Users lists only people with an e-mail", async () => {
    const now = Math.floor(Date.now() / 1000);
    const period = new Date().toISOString().slice(0, 7);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO accounts(account_id, email, created_at, email_at) VALUES('acct_topmail', 'top.person@example.com', ?, ?)").bind(now, now),
      env.DB.prepare("INSERT INTO accounts(account_id, created_at) VALUES('acct_nomailspender', ?)").bind(now),
      env.DB.prepare("INSERT INTO usage(user, period, llm_tokens) VALUES('acct_topmail', ?, 1000), ('acct_nomailspender', ?, 900000)").bind(period, period),
      env.DB.prepare("INSERT INTO admin_actions(at, admin, action, target) VALUES(?, ?, 'give_pass', 'acct_topmail')").bind(now, ADMIN),
    ]);
    for (const path of ["/", "/usage"]) {
      const r = await page(path);
      expect(r.text, path).toContain("top.person@example.com");
      expect(r.text, path).not.toContain("acct_nomailspender");
    }
    const home = await page("/");
    expect(home.text).not.toContain("give_pass");
    expect(home.text).toContain("Give plan");
    const audit = await page("/audit");
    expect(tbody(audit.text)).not.toContain("give_pass");
  });
});
