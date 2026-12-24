// The founder's private admin dashboard at https://admin.sponsorjobs.ai, built to ByeWind's
// Dashboard UI Kit (see src/admin_ui.ts).
//
// People are accounts with an e-mail (src/admin_data.ts statusSql): an install that never signed in is
// neither listed nor counted, and every page shows a person's whole e-mail.
//
// Pages (GET): / overview (range and chart tabs in the query), /revenue, /usage, /users (filters,
// search, sort), /users/<id>, /health, /feed (job feed and GitHub jobs), /audit, /alerts, /crashes
// (crash reports from the app, src/admin_crashes.ts; the sidebar counts the new ones), and
// /admin/api/stats (the overview numbers as JSON). /prefs sets the dashboard's own cookie (theme,
// sidebar and right sidebar shown or hidden, Favorites / Recently tab, starred pages) and returns.
// The pages are in src/admin_pages.ts, the extra reads in src/admin_data.ts. How close the
// Cloudflare account is to the free plan (the Health card, and the "Time to switch to Workers Paid"
// banner on every page) is src/admin_cf.ts.
//
// Actions (POST, src/admin_actions.ts): give a month of a plan, add interviews, suspend or restore an
// account, delete it, change or pause the trial AI limit, send a test alert; on /testers (src/testers.ts)
// invite testers, remove an invite, and change the Tester allowance and the live interview budget. Each needs
// this host's own origin (Origin, or Sec-Fetch-Site: same-origin), a typed reason, and writes an
// admin_actions row. Maud's bubble on every page (src/admin_maud.ts) answers support cases with the
// same functions and rows as the Support page, keeps messages between admins (admin_messages), and
// notes who has the dashboard open (admin_seen, at most every 5 minutes). Every request is checked by
// src/access.ts first. Output never contains a token, a token hash, a code hash, a salt, or a
// forwarded mail's code or link: the queries select only the columns they show.

import { CreditError, creditView, setCredit } from "./ai_credit";
import { verifyAccess } from "./access";
import { type Env, intVar } from "./env";
import { type AiState, aiStatus, describeAi } from "./outage";
import { dayOf, INTERVIEW_SECONDS, PASSES, periodOf, PLANS, priceCents, SUBSCRIPTION_PLANS } from "./metering";
import { FREE_POOL_CAP_KEY, FREE_POOL_USER, poolCapOverride } from "./store";
import { ActionError, accountAction, formOf, publishAnyway, publishState, sameOrigin, setFreePool, setMailLimit, testAlert } from "./admin_actions";
import { mailDailyLimit, mailLimitSetting } from "./mail_budget";
import {
  aiCostSeries, aiStatusRow, auditCounts, auditLog, recentAlerts, emailDays, emailDomains, feed, githubRuns, HAS_EMAIL, listUsers, monthly, poolDays, poolSetting,
  RANGES, type RangeKey, rangeBounds, rangeCounts, recentActivity, revenue, revenueSeries, signupNetworks, spend, statusSql, totalUsersSeries,
  userDetail, type UserFilter, USER_STATUSES, type UserStatus,
} from "./admin_data";
import {
  type Attention, alertsPage, attention, auditPage, type ChartKey, feedBanner, feedPage, healthPage, notFound, overviewPage, rail, revenuePage, stopsPage,
  usagePage, userPage, usersPage,
} from "./admin_pages";
import { cfBanner, cfUsage, cfVerdict } from "./admin_cf";
import { feedAlert, feedHistory, feedRuns } from "./feed_health";
import { EVENT_TYPES, runOutcomes, stopGroups, stopHosts, stopTypes, stopWrites } from "./stoplog";
import { BRAND, BRAND_LINKS, DEFAULT_FAVS, esc, KEY_SCRIPT, type PageId, type Prefs, type Shell, shell, USER_FILTERS } from "./admin_ui";
import { ICON_16_SVG, ICON_PNG_B64, ICON_SVG } from "./admin_brand";
import { blendedPerToken, INPUT_SHARE, RATES, round2, TAVUS_PER_MINUTE } from "./admin_data";
import { handleSupport, SUPPORT_PATH } from "./admin_support";
import { PROFILE_SCRIPT } from "./team_profiles";
import { waitingCount } from "./support";
import { setSiteCeiling, SiteChatError, siteChatStats } from "./site_chat";
import { handleMaud, MAUD_PATH, MAUD_SCRIPT, maudBubble, touchSeen } from "./admin_maud";
import { addInvites, interviewMinutes, inviteOnly, listTesters, removeInvite, saveTesterSettings, TesterError, testerConfig } from "./testers";
import { testersPage } from "./admin_testers";
import { handleCrashes } from "./admin_crashes";
import { newCrashCount } from "./crashes";

export const ADMIN_HOST_DEFAULT = "admin.sponsorjobs.ai";

// Cost assumptions (estimates; the real bills are in the Anthropic and Tavus consoles) live in
// src/admin_data.ts: Anthropic list prices blended at 80% input, Tavus at $0.35 a minute.
export { INPUT_SHARE, RATES, TAVUS_PER_MINUTE } from "./admin_data";

// The e-mail plan's daily limit is one number (src/mail_budget.ts mailDailyLimit): 100 on Resend's
// free plan (resend.com/pricing: 100 a day, 3,000 a month), or what an admin set on the Health page.
// The month counts as 30 days of it. The dashboard turns amber at 70% of the day and red at 90%.
export const MAIL_MONTH_DAYS = 30;
export const MAIL_AMBER_SHARE = 0.7;
export const MAIL_RED_SHARE = 0.9;
export const mailAdvice = (limit: number) =>
  `Daily e-mail limit: ${limit.toLocaleString("en-US")}. Upgrade the e-mail plan before this fills, then set the new limit on the Health page.`;


/** A person who arrived lately (the right sidebar's Contacts). */
export interface RecentUser {
  email: string;
  account_id: string;
  email_at: number | null;     // unix seconds the account got its e-mail
  status: UserStatus;          // src/admin_data.ts statusSql
}

/** The renewing plans (src/subscriptions.ts), from our own table: how many are running and the
 * monthly recurring revenue they stand for (a 3-month plan counts a third of its price a month). */
export interface SubscriptionStats {
  active: number;                          // running: paid up, or in a failed-payment retry
  renewing: number;                        // will renew at the period end
  canceling: number;                       // set to end at the period end
  past_due: number;                        // a renewal payment failed, Stripe is retrying
  mrr_usd: number;                         // paid-up plans only (past_due excluded)
  by_plan: Record<string, { active: number; renewing: number; canceling: number; past_due: number; mrr_usd: number }>;
}

/** Fold the per-plan subscription counts into SubscriptionStats. */
export function subscriptionStats(rows: Array<{ plan: string; status: string; canceling: number; n: number }>): SubscriptionStats {
  const out: SubscriptionStats = { active: 0, renewing: 0, canceling: 0, past_due: 0, mrr_usd: 0, by_plan: {} };
  for (const id of SUBSCRIPTION_PLANS) out.by_plan[id] = { active: 0, renewing: 0, canceling: 0, past_due: 0, mrr_usd: 0 };
  for (const r of rows) {
    const b = out.by_plan[r.plan];
    const plan = PLANS[r.plan];
    if (!b || !plan) continue;
    const n = Number(r.n) || 0;
    b.active += n; out.active += n;
    if (r.canceling) { b.canceling += n; out.canceling += n; } else { b.renewing += n; out.renewing += n; }
    if (r.status === "past_due") { b.past_due += n; out.past_due += n; continue; }
    const monthly = priceCents(plan) / 100 / (plan.months ?? 1);
    b.mrr_usd = Math.round((b.mrr_usd + n * monthly) * 100) / 100;
  }
  out.mrr_usd = Math.round(Object.values(out.by_plan).reduce((a, b) => a + b.mrr_usd, 0) * 100) / 100;
  return out;
}

export interface Stats {
  generated_at: number;
  // Whether model calls on the company key are going through (src/outage.ts): the same line
  // /health shows, plus the cause and when the owner was last messaged.
  ai: {
    state: AiState;
    summary: string;                       // "ok" | "company_outage since <time>" | "transient"
    since: number | null;                  // unix seconds the state began; null when ok
    last_alert_at: number | null;          // unix seconds the owner was last messaged
    note: string;                          // the short upstream cause (empty when ok)
  };
  // People: accounts with an e-mail. An install that never signed in is not counted.
  accounts: {
    total: number;
    new_this_week: number;                 // got their e-mail in the last 7 days
    new_per_day: Array<{ day: string; count: number }>;   // last 30 UTC days, oldest first, by e-mail date
  };
  plans: {
    by_status: Record<UserStatus, number>; // where each person is now (Trial, Student, ..., Cancelled)
    checkout_purchases: number;            // Stripe payments granted: plan periods, credit and old passes together
    extra_interview_credits: { seconds: number; interviews: number };
    active_by_plan: Record<string, number>; // every paid plan with access right now, by name
    subscriptions: SubscriptionStats;
  };
  usage_month: {
    period: string;
    active_accounts: number;
    packages: { free: number; pass: number; total: number };
    ai_tokens: { free: number; pass: number; total: number };
    ai_cost_usd: { free: number; pass: number; total: number };
    interviews: { count: number; minutes: number; cost_usd: number };
  };
  free_pool_today: { day: string; tokens: number; cap: number; percent: number };
  sign_in_emails: {
    day: string; today: number; daily_cap: number;
    month: number; monthly_cap: number;
    level: "ok" | "amber" | "red";         // amber from 70% of the day's limit, red from 90% (or the month at 90%)
    advice: string;
  };
  recent_users: RecentUser[];
  assumptions: {
    rates_per_million: typeof RATES;
    input_share: number;
    tavus_per_minute: number;
    note: string;
  };
}

type N = { n: number | null };

export async function collectStats(env: Env, nowMs: number): Promise<Stats> {
  const db = env.DB;
  const now = Math.floor(nowMs / 1000);
  const period = periodOf(nowMs);
  const today = dayOf(nowMs);
  const monthStart = Math.floor(Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), 1) / 1000);
  const todayStart = Math.floor(Date.parse(`${today}T00:00:00Z`) / 1000);
  const chartStart = todayStart - 29 * 86_400;
  const passList = PASSES.map(() => "?").join(", ");

  const res = await db.batch([
    /* 0 */ db.prepare(`SELECT COUNT(*) AS n FROM accounts a WHERE ${HAS_EMAIL} AND a.account_id != ?`).bind(FREE_POOL_USER),
    /* 1 */ db.prepare(`SELECT ${statusSql(now)} AS status, COUNT(*) AS n FROM accounts a LEFT JOIN users u ON u.user = a.account_id ` +
                       `WHERE ${HAS_EMAIL} AND a.account_id != ? GROUP BY status`).bind(FREE_POOL_USER),
    /* 2 */ db.prepare(`SELECT COUNT(*) AS n FROM accounts a WHERE ${HAS_EMAIL} AND a.email_at >= ?`).bind(now - 7 * 86_400),
    /* 3 */ db.prepare(`SELECT date(a.email_at, 'unixepoch') AS day, COUNT(*) AS n FROM accounts a ` +
                       `WHERE ${HAS_EMAIL} AND a.email_at >= ? GROUP BY day`).bind(chartStart),
    /* 4 */ db.prepare(`SELECT plan, COUNT(*) AS n FROM users WHERE user != ? AND plan IN (${passList}) ` +
                       "AND pass_until > ? GROUP BY plan").bind(FREE_POOL_USER, ...PASSES, now),
    /* 5 */ db.prepare("SELECT COUNT(*) AS n FROM processed_events WHERE key LIKE 'checkout:%' OR key LIKE 'invoice:%'"),
    /* 6 */ db.prepare("SELECT COALESCE(SUM(MAX(credit_seconds, 0)), 0) AS n FROM users WHERE user != ?")
                .bind(FREE_POOL_USER),
    /* 7 */ db.prepare("SELECT COUNT(*) AS n FROM (SELECT user FROM usage WHERE period = ? AND user != ? " +
                       "UNION SELECT user FROM avatar_sessions WHERE started >= ?)")
                .bind(period, FREE_POOL_USER, monthStart),
    /* 8 */ db.prepare("SELECT COALESCE(SUM(packages), 0) AS free, COALESCE(SUM(pass_packages), 0) AS pass, " +
                        "COALESCE(SUM(llm_tokens), 0) AS tokens FROM usage WHERE period = ? AND user != ?")
                 .bind(period, FREE_POOL_USER),
    /* 9 */ db.prepare("SELECT COALESCE(SUM(llm_tokens), 0) AS n FROM usage WHERE user = ? AND period LIKE ?")
                 .bind(FREE_POOL_USER, `${period}-%`),
    /* 10 */ db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(used), 0) AS used FROM avatar_sessions " +
                        "WHERE started >= ?").bind(monthStart),
    /* 11 */ db.prepare("SELECT COALESCE(SUM(llm_tokens), 0) AS n FROM usage WHERE user = ? AND period = ?")
                 .bind(FREE_POOL_USER, today),
    /* 12 */ db.prepare(
      `SELECT a.account_id, a.email, a.email_at, ${statusSql(now)} AS status ` +
      "FROM accounts a LEFT JOIN users u ON u.user = a.account_id " +
      `WHERE ${HAS_EMAIL} ` +
      "ORDER BY COALESCE(a.email_at, a.created_at, 0) DESC, a.rowid DESC LIMIT 20"),
    // Resend's own count (team_n, team_month) includes support replies sent from Gmail, so the
    // higher of it and the broker's count is the real usage.
    /* 13 */ db.prepare("SELECT COALESCE(MAX(n, team_n), 0) AS n FROM email_sends WHERE day = ?").bind(today),
    /* 14 */ db.prepare("SELECT MAX(COALESCE(SUM(n), 0), COALESCE(MAX(team_month), 0)) AS n FROM email_sends WHERE day LIKE ?").bind(`${period}-%`),
    /* 15 */ db.prepare("SELECT value FROM admin_settings WHERE key = ?").bind(FREE_POOL_CAP_KEY),
    /* 16 */ db.prepare("SELECT plan, status, cancel_at_period_end AS canceling, COUNT(*) AS n FROM subscriptions " +
                        "WHERE status IN ('active', 'trialing', 'past_due') AND current_period_end > ? " +
                        "GROUP BY plan, status, cancel_at_period_end").bind(now),
  ]);
  const one = (i: number) => Number((res[i]!.results[0] as N | undefined)?.n ?? 0);
  const rows = <T>(i: number) => res[i]!.results as T[];

  const total = one(0);
  const perDay = new Map(rows<{ day: string; n: number }>(3).map((r) => [r.day, r.n]));
  const new_per_day = Array.from({ length: 30 }, (_, i) => {
    const day = new Date((chartStart + i * 86_400) * 1000).toISOString().slice(0, 10);
    return { day, count: perDay.get(day) ?? 0 };
  });

  const active = Object.fromEntries(rows<{ plan: string; n: number }>(4).map((r) => [r.plan, r.n]));
  const byStatus = Object.fromEntries(USER_STATUSES.map((k) => [k, 0])) as Record<UserStatus, number>;
  for (const r of rows<{ status: UserStatus; n: number }>(1)) if (r.status in byStatus) byStatus[r.status] = Number(r.n) || 0;
  const creditSeconds = one(6);

  const u = rows<{ free: number; pass: number; tokens: number }>(8)[0] ?? { free: 0, pass: 0, tokens: 0 };
  // Every trial completion is also charged to the shared pool, so the pool's days this month ARE the
  // trial's tokens; whatever else was spent was on a plan or credit.
  const freeTokens = Math.min(one(9), u.tokens);
  const passTokens = Math.max(0, u.tokens - freeTokens);
  const freeCost = freeTokens * blendedPerToken(RATES.free);
  const passCost = passTokens * blendedPerToken(RATES.pass);
  const av = rows<{ count: number; used: number }>(10)[0] ?? { count: 0, used: 0 };
  const minutes = av.used / 60;

  const cap = poolCapOverride((res[15]!.results[0] as { value: string } | undefined)?.value)
    ?? intVar(env.FREE_POOL_DAILY_TOKENS, 5_000_000);
  const poolToday = one(11);

  const mailsToday = one(13);
  const mailsMonth = one(14);
  const mailCap = await mailDailyLimit(env);
  const mailMonthCap = mailCap * MAIL_MONTH_DAYS;
  const mailLevel = mailsToday >= MAIL_RED_SHARE * mailCap || mailsMonth >= MAIL_RED_SHARE * mailMonthCap ? "red"
    : mailsToday >= MAIL_AMBER_SHARE * mailCap || mailsMonth >= MAIL_AMBER_SHARE * mailMonthCap ? "amber" : "ok";

  const recent = rows<{ account_id: string; email: string; email_at: number | null; status: UserStatus }>(12)
    .map((r): RecentUser => ({ email: r.email, account_id: r.account_id, email_at: r.email_at ?? null, status: r.status }));

  const ai = await aiStatus(db);

  return {
    generated_at: now,
    ai: { state: ai.state, summary: describeAi(ai), since: ai.state === "ok" ? null : ai.since,
          last_alert_at: ai.last_alert_at, note: ai.note },
    accounts: { total, new_this_week: one(2), new_per_day },
    plans: {
      by_status: byStatus,
      checkout_purchases: one(5),
      extra_interview_credits: { seconds: creditSeconds, interviews: round2(creditSeconds / INTERVIEW_SECONDS) },
      active_by_plan: Object.fromEntries(PASSES.map((p) => [p, active[p] ?? 0])),
      subscriptions: subscriptionStats(rows<{ plan: string; status: string; canceling: number; n: number }>(16)),
    },
    usage_month: {
      period,
      active_accounts: one(7),
      packages: { free: u.free, pass: u.pass, total: u.free + u.pass },
      ai_tokens: { free: freeTokens, pass: passTokens, total: u.tokens },
      ai_cost_usd: { free: round2(freeCost), pass: round2(passCost), total: round2(freeCost + passCost) },
      interviews: { count: av.count, minutes: round2(minutes), cost_usd: round2(minutes * TAVUS_PER_MINUTE) },
    },
    free_pool_today: { day: today, tokens: poolToday, cap,
                       percent: cap > 0 ? round2((100 * poolToday) / cap) : 0 },
    sign_in_emails: { day: today, today: mailsToday, daily_cap: mailCap, month: mailsMonth,
                      monthly_cap: mailMonthCap, level: mailLevel, advice: mailAdvice(mailCap) },
    recent_users: recent,
    assumptions: {
      rates_per_million: RATES, input_share: INPUT_SHARE, tavus_per_minute: TAVUS_PER_MINUTE,
      note: "Costs are estimates from token counts at list prices. People are accounts with an e-mail, " +
            "dated from when they got it.",
    },
  };
}


// ---- routing ----------------------------------------------------------------------------------- //

const security = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
};

// Inter comes from Google Fonts (the kit's typeface); the three scripts are the kit's ⌘K shortcut,
// Maud's bubble (src/admin_maud.ts) and the Support page's chat photo resizer (src/team_profiles.ts),
// each allowed by its hash. The bubble's polls and forms go to this
// host only (connect-src 'self'). Nothing else loads from anywhere.
let scriptHashes = "";
const sha256 = async (s: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))));
async function pageCsp(): Promise<string> {
  if (!scriptHashes) scriptHashes = `'sha256-${await sha256(KEY_SCRIPT)}' 'sha256-${await sha256(MAUD_SCRIPT)}' 'sha256-${await sha256(PROFILE_SCRIPT)}'`;
  return "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
    `script-src ${scriptHashes}; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "content-type": "text/plain", ...security } });
async function html(body: string, status = 200, cookie?: string): Promise<Response> {
  const h = new Headers({ "content-type": "text/html; charset=utf-8", ...security, "content-security-policy": await pageCsp() });
  if (cookie) h.append("set-cookie", cookie);
  return new Response(body, { status, headers: h });
}
const back = (to: string, cookie?: string) => {
  const h = new Headers({ location: to, ...security });
  if (cookie) h.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers: h });
};

/** A flash line carried on a redirect: our own messages only, so a crafted link cannot put
 * arbitrary words on the page (it is escaped either way). */
const FLASH_OK = /^[A-Za-z0-9 .,'"()%-]{1,200}$/;
function flashOf(url: URL): Shell["flash"] {
  const ok = url.searchParams.get("ok"), err = url.searchParams.get("err");
  if (ok && FLASH_OK.test(ok)) return { kind: "ok", text: ok };
  if (err && FLASH_OK.test(err)) return { kind: "bad", text: err };
  return null;
}
const withFlash = (path: string, kind: "ok" | "err", msg: string) => `${path}?${kind}=${encodeURIComponent(msg)}`;

// ---- the dashboard's own preferences (one cookie, nothing in the database) ----------------------- //

const PREFS_COOKIE = "sj_admin";
const LOCAL = /^\/(?![\/\\])[^\s\\\x00-\x1f\x7f]{0,300}$/;   // a path on this host: never "//other.host", "/\other.host" or a control character
function readPrefs(req: Request): Prefs {
  const base: Prefs = { theme: "", sideHidden: false, railHidden: false, tab: "favorites", favs: DEFAULT_FAVS, recent: [] };
  const raw = (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${PREFS_COOKIE}=`))?.slice(PREFS_COOKIE.length + 1);
  if (!raw) return base;
  try {
    const j = JSON.parse(decodeURIComponent(atob(raw.replace(/-/g, "+").replace(/_/g, "/"))));
    const links = (v: unknown) => Array.isArray(v) ? v.filter((x): x is { href: string; label: string } =>
      x && typeof x.href === "string" && LOCAL.test(x.href) && typeof x.label === "string").map((x) => ({ href: x.href, label: x.label.slice(0, 40) })) : [];
    return { theme: j.theme === "dark" || j.theme === "light" ? j.theme : "", sideHidden: j.side === 1, railHidden: j.rail === 1,
             tab: j.tab === "recently" ? "recently" : "favorites", favs: Array.isArray(j.favs) ? links(j.favs).slice(0, 8) : DEFAULT_FAVS,
             recent: links(j.recent).slice(0, 6) };
  } catch { return base; }
}
function prefsCookie(p: Prefs): string {
  const j = JSON.stringify({ theme: p.theme, side: p.sideHidden ? 1 : 0, rail: p.railHidden ? 1 : 0, tab: p.tab, favs: p.favs, recent: p.recent });
  const v = btoa(encodeURIComponent(j)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${PREFS_COOKIE}=${v}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`;
}
/** Remember a page in "Recently" (newest first, six at most), by its title. */
function visited(p: Prefs, href: string, label: string): Prefs {
  return { ...p, recent: [{ href, label: label.slice(0, 40) }, ...p.recent.filter((r) => r.href !== href)].slice(0, 6) };
}
/** GET /prefs?...&back=/path : change one preference and go back. Only the cookie changes. */
function prefsResponse(url: URL, p: Prefs): Response {
  const q = url.searchParams;
  const to = LOCAL.test(q.get("back") ?? "") ? q.get("back")! : "/";
  let n: Prefs = { ...p };
  if (q.get("toggle") === "side") n.sideHidden = !p.sideHidden;
  if (q.get("toggle") === "rail") n.railHidden = !p.railHidden;
  const t = q.get("theme");
  if (t === "dark" || t === "light") n.theme = t;
  if (t === "system") n.theme = "";
  const tab = q.get("tab");
  if (tab === "favorites" || tab === "recently") n.tab = tab;
  if (q.get("fav") === "1") n = { ...n, tab: "favorites", favs: [{ href: to, label: (q.get("label") ?? to).slice(0, 40) }, ...p.favs.filter((f) => f.href !== to)].slice(0, 8) };
  if (q.get("unfav") === "1") n.favs = p.favs.filter((f) => f.href !== to);
  return back(to, prefsCookie(n));
}

/** The page after "Send test alert": what happened, and the way back. */
function renderTestResult(result: string): string {
  const ok = result === "noted";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Test alert</title>${BRAND_LINKS}<style>body{font:15px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px}</style></head><body>
<h1>${ok ? "Test alert sent" : "Test alert not sent"}</h1>
<p>${ok ? "It shows under Notifications for ten minutes, and on the Alerts page." : `Reason: ${esc(result)}`}</p>
<p><a href="/alerts">Back to the dashboard</a></p></body></html>`;
}

/** Is this request for the admin host? (Only routes it here; the JWT is what lets it in.) */
export function isAdminHost(req: Request, env: Env): boolean {
  const want = (env.ADMIN_HOST || ADMIN_HOST_DEFAULT).toLowerCase();
  return new URL(req.url).hostname.toLowerCase() === want;
}

const USER_PATH = /^\/users\/([^/]{1,200})(?:\/(give-plan|add-interviews|suspend|unsuspend|delete))?$/;
/** The account id in a /users/<id> path, or "" when the escape is malformed (then nothing matches). */
const idOf = (raw: string) => { try { return decodeURIComponent(raw); } catch { return ""; } };

/** What every page's right sidebar and badges need. Stripe, the feed and GitHub are cached. */
async function railData(env: Env, nowMs: number, stats?: Stats) {
  const now = Math.floor(nowMs / 1000);
  const [st, pool, rev, fd, runs, activity, suspended, cfu, alerts, support] = await Promise.all([
    stats ? Promise.resolve(stats) : collectStats(env, nowMs), poolSetting(env), revenue(env, nowMs), feed(nowMs), githubRuns(env, nowMs),
    recentActivity(env.DB, 6), suspendedCount(env.DB), cfUsage(env, nowMs), recentAlerts(env.DB, now).catch(() => [] as AuditRowT[]),
    waitingCount(env.DB).catch(() => 0)]);
  const credit = await creditView(env.DB).catch(() => undefined);
  const siteChat = await siteChatStats(env.DB, nowMs).catch(() => undefined);
  const fa = await feedAlert(env.DB);
  const cf = { usage: cfu, verdict: cfVerdict(cfu) };
  const att = attention({ stats: st, pool, revenue: rev, feed: fd, runs, env, now, suspended, cf: cf.verdict, alerts, credit, siteChat, feedAlert: fa });
  const contacts = st.recent_users.map((r) => ({ account_id: r.account_id, email: r.email }));
  return { stats: st, pool, revenue: rev, feed: fd, runs, att, cf, alerts, credit, notice: cfBanner(cf.verdict), support, feedAlert: fa,
           rail: rail({ attention: att, activity, contacts, now }) };
}

export async function handleAdmin(req: Request, env: Env, nowMs: number): Promise<Response> {
  const who = await verifyAccess(req, env, Math.floor(nowMs / 1000));
  if (!who) return text("Forbidden", 403);
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const now = Math.floor(nowMs / 1000);
  const admin = who.email;
  const prefs = readPrefs(req);
  await touchSeen(env.DB, admin, now);          // at most one write every 5 minutes an admin (src/admin_maud.ts)

  const here = path + url.search.replace(/([?&])(ok|err)=[^&]*/g, "$1").replace(/[?&]+$/, "");
  /** Render a page with the right sidebar, remember it in "Recently", and keep the flash. */
  const page = async (id: PageId, ttl: string, body: string, o: Partial<Shell> & { stats?: Stats; rd?: Awaited<ReturnType<typeof railData>>; status?: number } = {}) => {
    const { status: code, ...rest } = o;
    const [rd, crashes] = await Promise.all([o.rd ?? railData(env, nowMs, o.stats), newCrashCount(env.DB, admin).catch(() => 0)]);
    const p2 = visited(prefs, here, ttl);
    return html(shell({ page: id, title: ttl, body, viewer: admin, generatedAt: now, flash: flashOf(url), prefs: p2, here, rail: rd.rail,
      badges: badgesFor(rd.att, rd.support, crashes), notice: rd.notice, maud: maudBubble({ me: admin, waiting: rd.support }), ...rest }), code ?? 200, prefsCookie(p2));
  };
  // The logo (src/admin_brand.ts): the sidebar's icon, the tab's icon, the apple-touch-icon.
  if (req.method === "GET" || req.method === "HEAD") {
    const brand = brandResponse(path);
    if (brand) return brand;
  }
  // Maud's bubble (src/admin_maud.ts): its polls and its forms, JSON; a POST needs this host's origin.
  if (MAUD_PATH.test(path)) {
    const r = await handleMaud(req, env, url, path, admin, now, sameOrigin(req));
    if (r) return r;
  }
  // The Support page (src/admin_support.ts): its forms answer here too, after the same origin check.
  if (SUPPORT_PATH.test(path) && (req.method === "GET" || req.method === "HEAD" || (req.method === "POST" && sameOrigin(req)))) {
    const r = await handleSupport(req, env, url, path, admin, now);
    if (r && "response" in r) return r.response;
    if (r && "redirect" in r) return back((r.flash ? withFlash(r.redirect, r.flash.kind === "bad" ? "err" : "ok", r.flash.text) : r.redirect) + (r.hash ?? ""));
    if (r) return page("support", r.title, r.body, { crumbs: r.crumbs, sub: r.sub, status: r.status, ...(r.flash ? { flash: r.flash } : {}) });
  }

  if (req.method === "POST") {
    if (!sameOrigin(req)) return text("Forbidden", 403);
    if (path === "/admin/test-alert") return html(renderTestResult(await testAlert(env, admin, now)));
    if (path === "/testers/add" || path === "/testers/remove" || path === "/testers/settings") {
      const f = await formOf(req, 24_000);
      const hash = path === "/testers/settings" ? "#settings" : "";
      try {
        const done = path === "/testers/add" ? await addInvites(env.DB, admin, f.get("emails") ?? "", f.get("note") ?? "", now)
          : path === "/testers/remove" ? await removeInvite(env.DB, admin, f.get("email") ?? "", now)
          : await saveTesterSettings(env.DB, admin, f, now);
        return back(withFlash("/testers", "ok", done) + hash);
      } catch (e) {
        if (e instanceof TesterError) return back(withFlash("/testers", "err", e.message) + hash);
        throw e;
      }
    }
    if (path === "/settings/ai-credit") {
      try {
        return back(withFlash("/alerts", "ok", await setCredit(env, admin, await formOf(req), now)) + "#ai-credit");
      } catch (e) {
        if (e instanceof CreditError) return back(withFlash("/alerts", "err", e.message) + "#ai-credit");
        throw e;
      }
    }
    if (path === "/settings/site-chat-ceiling") {
      try {
        return back(withFlash("/support", "ok", await setSiteCeiling(env, admin, await formOf(req), now)) + "#site-chat");
      } catch (e) {
        if (e instanceof SiteChatError) return back(withFlash("/support", "err", e.message) + "#site-chat");
        throw e;
      }
    }
    if (path === "/settings/mail-limit") {
      try {
        return back(withFlash("/health", "ok", await setMailLimit(env, admin, await formOf(req), now)) + "#mail-limit");
      } catch (e) {
        if (e instanceof ActionError) return back(withFlash("/health", "err", e.message) + "#mail-limit");
        throw e;
      }
    }
    if (path === "/feed/publish-anyway") {
      try {
        return back(withFlash("/feed", "ok", await publishAnyway(env, admin, await formOf(req), now)) + "#publish");
      } catch (e) {
        if (e instanceof ActionError) return back(withFlash("/feed", "err", e.message) + "#publish");
        throw e;
      }
    }
    if (path === "/settings/free-pool") {
      try {
        return back(withFlash("/usage", "ok", await setFreePool(env, admin, await formOf(req), now)));
      } catch (e) {
        if (e instanceof ActionError) return back(withFlash("/usage", "err", e.message));
        throw e;
      }
    }
    const m = USER_PATH.exec(path);
    if (m && m[2]) {
      const id = idOf(m[1]!);
      const home = `/users/${encodeURIComponent(id)}`;
      try {
        const done = await accountAction(env, admin, id, m[2], await formOf(req), now);
        // A deleted account has no page any more: back to the list.
        return back(withFlash(m[2] === "delete" ? "/users" : home, "ok", done));
      } catch (e) {
        if (e instanceof ActionError) return back(withFlash(home, "err", e.message));
        throw e;
      }
    }
    return text("Method not allowed", 405);
  }
  if (req.method !== "GET" && req.method !== "HEAD") return text("Method not allowed", 405);

  // The Crashes page (src/admin_crashes.ts): read-only. Opening the list marks every report seen.
  const cr = await handleCrashes(env, url, path, admin, now);
  if (cr && "response" in cr) return cr.response;
  if (cr) return page("crashes", cr.title, cr.body, { crumbs: cr.crumbs, sub: cr.sub, status: cr.status });

  if (path === "/admin/api/stats") {
    return new Response(JSON.stringify(await collectStats(env, nowMs)), { headers: { "content-type": "application/json", ...security } });
  }
  if (path === "/prefs") return prefsResponse(url, prefs);


  if (path === "/" || path === "/admin") {
    const range = (RANGES.find((r) => r.key === url.searchParams.get("range"))?.key ?? "30d") as RangeKey;
    const chart = (["users", "revenue", "ai"] as const).find((c) => c === url.searchParams.get("chart")) ?? "users" as ChartKey;
    const today = dayOf(nowMs);
    const todayStart = Math.floor(Date.parse(`${today}T00:00:00Z`) / 1000);
    const bounds = rangeBounds(range, nowMs);
    const rd = await railData(env, nowMs);
    // All three charts are in the page so the tabs switch in place (no page load).
    const [counts, sp, pDays, users, ai, minutes] = await Promise.all([
      rangeCounts(env.DB, bounds), spend(env.DB, periodOf(nowMs), now, 6), poolDays(env.DB, todayStart, 12),
      totalUsersSeries(env.DB, nowMs), aiCostSeries(env.DB, nowMs), interviewMinutes(env.DB, nowMs)]);
    const series = { users, ai, revenue: revenueSeries(rd.revenue, nowMs) };
    const body = overviewPage({ stats: rd.stats, pool: rd.pool, revenue: rd.revenue, now, range, counts, bounds, chart, series,
      spend: sp, poolDays: pDays, minutes });
    // (2026-12-24) an open job feed incident sits on top of the Overview (src/feed_health.ts)
    return page("overview", "Overview", body, { rd, notice: feedBanner(rd.feedAlert, now) + rd.notice });
  }
  if (path === "/users") {
    const filter: UserFilter = USER_FILTERS.find((f) => f.key === url.searchParams.get("filter"))?.key ?? "all";
    const sort = (["newest", "oldest", "tokens"] as const).find((s) => s === url.searchParams.get("sort")) ?? "newest";
    const pg = Math.max(1, Math.min(10_000, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1));
    const q = (url.searchParams.get("q") ?? "").slice(0, 120);
    const { rows, total } = await listUsers(env.DB, { q, filter, sort, page: pg, period: periodOf(nowMs), now });
    return page("users", "Users", usersPage({ rows, total, q, filter, sort, page: pg, now }), { query: q, sub: filter });
  }
  const um = USER_PATH.exec(path);
  if (um && !um[2]) return userResponse(env, idOf(um[1]!), nowMs, admin, prefs, here, { flash: flashOf(url), act: url.searchParams.get("act") });
  if (path === "/testers") {
    const [rd, list, config, minutes] = await Promise.all([railData(env, nowMs), listTesters(env.DB, nowMs), testerConfig(env.DB),
      interviewMinutes(env.DB, nowMs)]);
    return page("testers", "Testers", testersPage({ rows: list.rows, config, minutes, inviteOnly: inviteOnly(env), now }), { rd });
  }
  if (path === "/revenue") {
    const [rd, granted30] = await Promise.all([railData(env, nowMs), grantedSince(env.DB, now - 30 * 86_400)]);
    return page("revenue", "Revenue", revenuePage({ revenue: rd.revenue, granted30, now, subs: rd.stats.plans.subscriptions }), { rd });
  }
  if (path === "/usage") {
    const today = dayOf(nowMs);
    const todayStart = Math.floor(Date.parse(`${today}T00:00:00Z`) / 1000);
    const [rd, days, sp, months, networks, domains] = await Promise.all([
      railData(env, nowMs), poolDays(env.DB, todayStart), spend(env.DB, periodOf(nowMs), now),
      monthly(env.DB, nowMs), signupNetworks(env.DB, today, env), emailDomains(env.DB)]);
    const act = (["limit", "default", "pause"] as const).find((k) => k === url.searchParams.get("act")) ?? "limit";
    return page("usage", "Usage & costs", usagePage({ stats: rd.stats, pool: rd.pool, poolDays: days, spend: sp, months, networks, domains, now, act }), { rd });
  }
  if (path === "/health") {
    const todayStart = Math.floor(Date.parse(`${dayOf(nowMs)}T00:00:00Z`) / 1000);
    const [rd, eDays, sw, mail] = await Promise.all([railData(env, nowMs), emailDays(env.DB, todayStart, 7),
      stopWrites(env.DB, dayOf(nowMs), dayOf(nowMs - 6 * 86_400_000)).catch(() => undefined), mailLimitSetting(env)]);
    return page("health", "Health", healthPage({ stats: rd.stats, revenue: rd.revenue, env, now, emailDays: eDays, cf: rd.cf, stops: sw, mail }), { rd });
  }
  if (path === "/stops") {
    const type = (EVENT_TYPES as readonly string[]).find((t) => t === url.searchParams.get("type")) ?? "";
    const [rd, types, groups, hosts, writes, runs] = await Promise.all([railData(env, nowMs), stopTypes(env.DB, now),
      stopGroups(env.DB, now, { type: type || undefined }), stopHosts(env.DB, now),
      stopWrites(env.DB, dayOf(nowMs), dayOf(nowMs - 6 * 86_400_000)), runOutcomes(env.DB, now).catch(() => undefined)]);
    return page("stops", "Autofill stops", stopsPage({ types, groups, hosts, type, now, writes, runs }), { rd, sub: type || undefined });
  }
  if (path === "/feed") {
    const [rd, runs, publish] = await Promise.all([railData(env, nowMs),
      feedRuns(env, { sinceIso: new Date((now - 31 * 86_400) * 1000).toISOString(), limit: 400 }), publishState(env)]);
    const hist = runs && runs.length ? feedHistory(runs, now, { live: rd.feed.ok ? rd.feed.jobs : null }) : null;
    return page("feed", "Job list", feedPage({ feed: rd.feed, runs: rd.runs, now, hist, alert: rd.feedAlert, publish }), { rd });
  }
  if (path === "/alerts") {
    const [rd, ai] = await Promise.all([railData(env, nowMs), aiStatusRow(env.DB)]);
    return page("alerts", "Alerts", alertsPage({ stats: rd.stats, env, ai, alerts: rd.alerts, now, credit: rd.credit }), { rd });
  }
  if (path === "/audit") {
    const before = Number.parseInt(url.searchParams.get("before") ?? "", 10);
    const [rows, counts] = await Promise.all([auditLog(env.DB, { limit: 51, before: Number.isFinite(before) && before > 0 ? before : undefined }),
      auditCounts(env.DB, now - 30 * 86_400)]);
    return page("audit", "Audit log", auditPage({ rows: rows.slice(0, 50), more: rows.length > 50, now, counts }));
  }
  const [rd, crashes] = await Promise.all([railData(env, nowMs), newCrashCount(env.DB, admin).catch(() => 0)]);
  return html(shell({ page: "overview", title: "Not found", body: notFound(), viewer: admin, generatedAt: now, prefs, here, rail: rd.rail,
    badges: badgesFor(rd.att, rd.support, crashes), notice: rd.notice, maud: maudBubble({ me: admin, waiting: rd.support }) }), 404);
}

type AuditRowT = { id: number; at: number; admin: string; action: string; target: string; detail: string; reason: string };

async function userResponse(env: Env, id: string, nowMs: number, admin: string, prefs: Prefs, here: string,
                            o: { flash?: Shell["flash"]; act?: string | null }): Promise<Response> {
  const now = Math.floor(nowMs / 1000);
  const [u, history, rd, crashes] = await Promise.all([userDetail(env.DB, id, now), auditLog(env.DB, { target: id, limit: 20 }), railData(env, nowMs),
    newCrashCount(env.DB, admin).catch(() => 0)]);
  const base = { viewer: admin, generatedAt: now, flash: o.flash ?? null, rail: rd.rail, badges: badgesFor(rd.att, rd.support, crashes), notice: rd.notice, here,
                 maud: maudBubble({ me: admin, waiting: rd.support }) };
  if (!u) return html(shell({ ...base, prefs, page: "users", title: "Not found", crumbs: [{ label: "Users", href: "/users" }], body: notFound() }), 404);
  const name = u.email || u.account_id;
  const p2 = visited(prefs, `/users/${encodeURIComponent(id)}`, name);
  return html(shell({ ...base, prefs: p2, page: "users", title: name,
    crumbs: [{ label: "Users", href: "/users" }], body: userPage({ u, history, now,
      act: (["plan", "interviews", "suspend", "delete"] as const).find((k) => k === o.act) ?? "plan" }) }), 200, prefsCookie(p2));
}

/** The logo's three routes. They sit behind Access like every page; the browser may keep them a day. */
function brandResponse(path: string): Response | null {
  const svg = path === BRAND.icon ? ICON_SVG : path === BRAND.favicon ? ICON_16_SVG : null;
  const head = { ...security, "cache-control": "private, max-age=86400" };
  if (svg) return new Response(svg, { headers: { ...head, "content-type": "image/svg+xml" } });
  if (path === BRAND.touch) return new Response(pngBytes(), { headers: { ...head, "content-type": "image/png" } });
  return null;
}
let png: Uint8Array | null = null;
const pngBytes = () => (png ??= Uint8Array.from(atob(ICON_PNG_B64), (c) => c.charCodeAt(0)));

const suspendedCount = async (db: D1Database) =>
  Number((await db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE suspended_at IS NOT NULL").first<{ n: number }>())?.n ?? 0);
const grantedSince = async (db: D1Database, since: number) =>
  Number((await db.prepare("SELECT COUNT(*) AS n FROM processed_events WHERE (key LIKE 'checkout:%' OR key LIKE 'invoice:%') AND at >= ?").bind(since)
    .first<{ n: number }>())?.n ?? 0);
const badgesFor = (att: Attention[], support = 0, crashes = 0): Shell["badges"] => {
  const bad = att.filter((a) => a.level === "bad").length;
  return { ...(bad ? { health: String(bad) } : {}), ...(support > 0 ? { support: String(support) } : {}),
           ...(crashes > 0 ? { crashes: crashes > 99 ? "99+" : String(crashes) } : {}) };
};
