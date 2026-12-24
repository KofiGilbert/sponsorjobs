// The admin dashboard's pages. Each takes already-loaded data and returns the page body; admin.ts
// loads the data, adds the right sidebar and wraps it all in the shell. The overview is the kit's
// "Dashboard Overview" block for block; the other pages reuse its blocks.

import type { Stats, SubscriptionStats } from "./admin";
import {
  ACTION_LABEL, type Activity, isPaid, lastMonths, type AuditRow, type Feed, FEED_STALE_HOURS, type PoolSetting, RANGES, type RangeKey, type Revenue,
  type Runs, type Spender, STATUS_LABEL, type UserDetail, type UserFilter, type UserRow, type UserSort, type UserStatus, USERS_PER_PAGE, netSince,
} from "./admin_data";
import { GIFT_LABEL, GIFT_PLANS, MAX_INTERVIEWS } from "./admin_actions";
import { type CfUsage, type CfVerdict, cfCard } from "./admin_cf";
import type { Env } from "./env";
import { type MailLimitSetting, MAX_MAIL_DAILY_LIMIT, MIN_MAIL_DAILY_LIMIT } from "./mail_budget";
import { type CreditView, usd2 } from "./ai_credit";
import type { SiteChatStats } from "./site_chat";
import { BILLING_URL } from "./outage";
import { alertProblems, type FeedAlert, type FeedHistory, isoSeconds } from "./feed_health";
import type { RunOutcomes, StopGroup } from "./stoplog";
import { minutesCard } from "./admin_testers";
import type { InterviewMinutes } from "./testers";
import { CREDIT_RESUME_CENTS, EMPTY_STATE, INTERVIEW_SECONDS, SUBSCRIPTION_PLANS, TESTER_DEFAULTS, testerCaps, TRIAL_RESUMES, TRIAL_SECONDS, trialView } from "./metering";
import {
  ago, badge, barChart, card, day, donut, esc, kpi, lineBlock, actionTabs, menu, mini, multiBars, num,
  PLAN_LABEL, pageTitle, railList, shortNum, siteBars, table, USER_FILTERS, usd, when,
} from "./admin_ui";

const userHref = (id: string) => `/users/${encodeURIComponent(id)}`;
const STATUS_TONE: Record<UserStatus, "ok" | "warn" | "plain"> = {
  student: "ok", standard: "ok", pro: "ok", old_pass: "ok", payg: "ok", trial: "warn", tester: "warn", cancelled: "plain", trial_ended: "plain", no_trial: "plain",
};
export const statusBadge = (s: UserStatus) => badge(STATUS_LABEL[s] ?? s, STATUS_TONE[s] ?? "plain");
/** "student_monthly" -> "Student, monthly", "pack_3" -> "Old pack of 3 interviews". */
const productLabel = (k: string) => PLAN_LABEL[k] ?? (k.startsWith("pack_") ? `Old pack of ${k.slice(5)} interviews` : "Other");
const title = pageTitle;
const pct = (a: number, b: number) => (b > 0 ? (100 * (a - b)) / b : null);
/** A person's whole e-mail; an account without one (an install that never signed in) by its id. */
const nameOf = (email: string | null | undefined, id: string) => email || id;
/** The same as HTML: the e-mail escaped, or the account id muted. */
export const personHtml = (email: string | null | undefined, id: string) =>
  email ? esc(email) : `<span class="muted mono">${esc(id)}</span>`;

// ---- the right sidebar (every page) ------------------------------------------------------------- //

export interface Attention { level: "bad" | "warn" | "ok"; text: string; sub?: string; href?: string; icon?: string }

export function attention(o: { stats: Stats; pool: PoolSetting; revenue: Revenue; feed: Feed; runs: Runs; env: Env;
                               now: number; suspended: number; cf?: CfVerdict; alerts?: AuditRow[]; credit?: CreditView;
                               siteChat?: SiteChatStats; feedAlert?: FeedAlert | null }): Attention[] {
  const out: Attention[] = [];
  const { stats: s, now } = o;
  // (2026-12-24) the job feed's open incident (src/feed_health.ts), one line per problem, first
  const feedNow = alertProblems(o.feedAlert);
  for (const p of feedNow) out.push({ level: p.level, icon: "broadcast", text: p.text, sub: o.feedAlert?.since ? ago(o.feedAlert.since, now) : undefined, href: "/feed" });
  if (o.cf?.level === "pay") out.push({ level: "bad", icon: "card", text: "Time to switch to Workers Paid ($5 a month)", sub: o.cf.reasons[0], href: "/health#cloudflare" });
  else if (o.cf?.level === "close") out.push({ level: "warn", icon: "card", text: "Getting close to the Cloudflare free plan", sub: o.cf.reasons[0], href: "/health#cloudflare" });
  if (s.ai.state === "company_outage") out.push({ level: "bad", icon: "bug", text: "The company AI key is failing", sub: ago(s.ai.since, now), href: "/alerts" });
  else if (s.ai.state === "transient") out.push({ level: "warn", icon: "bug", text: "The last AI call was rate limited", sub: ago(s.ai.since, now), href: "/alerts" });
  // (2026-12-21) the company AI credit, counted down (src/ai_credit.ts): under the warning amount it
  // says so here until the balance is typed in again; never typed in, it asks for it once set up
  const cr = o.credit;
  if (cr?.set && cr.low) {
    out.push({ level: "bad", icon: "card", text: cr.left <= 0 ? "AI credit may be used up: top up now" : `AI credit is low: about ${usd2(cr.left)} left`,
               sub: `Warning set at ${usd2(cr.warn)}`, href: "/alerts#ai-credit" });
  } else if (cr && !cr.set) {
    out.push({ level: "warn", icon: "card", text: "Type the AI credit balance to get low-credit warnings", href: "/alerts#ai-credit" });
  }
  // (2026-12-10) outage alerts live here, not on Telegram: an outage that came and went in the last
  // day, and a test alert for ten minutes
  const back = (o.alerts ?? []).find((a) => a.action === "ai_recovered");
  if (s.ai.state !== "company_outage" && back && now - back.at < 86_400) {
    out.push({ level: "warn", icon: "bug", text: "The company AI key failed, and works again", sub: ago(back.at, now), href: "/alerts" });
  }
  const test = (o.alerts ?? []).find((a) => a.action === "test_alert");
  if (test && now - test.at < 600) out.push({ level: "ok", icon: "broadcast", text: "Test alert: outage alerts show here", sub: ago(test.at, now), href: "/alerts" });
  if (!o.feed.ok) out.push({ level: "bad", icon: "broadcast", text: "The job feed could not be read", href: "/feed" });
  else if (!feedNow.length && o.feed.generated_at && now - o.feed.generated_at > FEED_STALE_HOURS * 3600) {
    out.push({ level: "warn", icon: "broadcast", text: "The job feed is out of date", sub: `Built ${ago(o.feed.generated_at, now)}`, href: "/feed" });
  }
  for (const r of o.runs.latest) {
    if (r.conclusion === "failure" && ((r.workflow === "feed" && !feedNow.length) || r.workflow === "grow-boards" || r.workflow === "tests")) {
      out.push({ level: "bad", icon: "bug", text: `GitHub "${r.workflow}" failed`, sub: ago(r.at, now), href: "/feed" });
    }
  }
  // (2026-12-21) Maud on the website (src/site_chat.ts): at the site-wide ceiling, new questions go to the team
  if (o.siteChat?.atCeiling) {
    out.push({ level: "bad", icon: "broadcast", text: "Website chat reached its daily ceiling; new questions go to the team",
               sub: `${o.siteChat.today.questions} of ${o.siteChat.ceiling} questions today`, href: "/support#site-chat" });
  }
  if (o.pool.cap === 0) out.push({ level: "warn", icon: "broadcast", text: "The trial AI is paused", href: "/usage#free-ai" });
  else if (s.free_pool_today.tokens >= o.pool.cap) out.push({ level: "bad", icon: "broadcast", text: "The trial AI limit is used up today", href: "/usage#free-ai" });
  else if (s.free_pool_today.tokens >= 0.75 * o.pool.cap) out.push({ level: "warn", icon: "broadcast", text: "The trial AI limit is 75% used", href: "/usage#free-ai" });
  if (s.sign_in_emails.level !== "ok") {
    out.push({ level: s.sign_in_emails.level === "red" ? "bad" : "warn", icon: "broadcast", text: "E-mails are near Resend's free limit",
               sub: `${s.sign_in_emails.today} of ${s.sign_in_emails.daily_cap} today`, href: "/alerts" });
  }
  const disputes = o.revenue.payments.filter((p) => p.disputed).length;
  if (disputes) out.push({ level: "bad", icon: "card", text: `${disputes} payment${disputes === 1 ? " is" : "s are"} disputed`, href: "/revenue#payments" });
  if (!o.revenue.ok && o.revenue.mode !== "off") out.push({ level: "warn", icon: "card", text: "Stripe could not be read", href: "/revenue" });
  if (o.revenue.mode === "test") out.push({ level: "warn", icon: "card", text: "Stripe is in test mode", href: "/revenue" });
  if (o.suspended) out.push({ level: "ok", icon: "user", text: `${o.suspended} account${o.suspended === 1 ? " is" : "s are"} suspended`, href: "/users?filter=suspended" });
  return out;
}

/** (2026-12-24) The open job feed incident on top of the Overview, in the Cloudflare banner's style. */
export function feedBanner(a: FeedAlert | null | undefined, now: number, o: { link?: boolean } = {}): string {
  const ps = alertProblems(a);
  if (!ps.length) return "";
  const bad = ps.some((p) => p.level === "bad");
  const head = ps[0]!.text;
  const rest = ps.slice(1).map((p) => p.text);
  const mailed = a?.mailed_at ? `E-mailed ${ago(a.mailed_at, now).toLowerCase()}` : a?.mail_note ? `Not e-mailed: ${a.mail_note}` : "";
  return `<div class="flash notice ${bad ? "bad" : "warn"}" role="${bad ? "alert" : "status"}"><span class="dot ${bad ? "bad" : "warn"}"></span>` +
    `<span class="nt">${esc(head)}</span>` + (rest.length || mailed ? `<span class="muted">${esc([...rest, mailed].filter(Boolean).join(". "))}.</span>` : "") +
    (o.link === false ? "" : `<span class="nlinks"><a class="btn" href="/feed">Job list</a></span>`) + `</div>`;
}

const ACTIVITY_ICON: Record<Activity["kind"], string> = { signup: "signup", purchase: "card", admin: "admin" };

/** The kit's right sidebar: Notifications, Activities, Contacts. */
export function rail(o: { attention: Attention[]; activity: Activity[]; contacts: Array<{ account_id: string; email: string }>; now: number }): string {
  const notes = o.attention.length ? o.attention : [{ level: "ok" as const, icon: "ok", text: "All clear" }];
  return railList("Notifications", notes.map((n, i) => ({ icon: n.icon ?? "bug", text: n.text, sub: n.sub, href: n.href,
      tone: i % 2 ? "b" as const : "a" as const })),
    { kind: "notifications", id: "notifications" }) +
    railList("Activities", o.activity.map((a) => ({ icon: ACTIVITY_ICON[a.kind], text: a.text, sub: ago(a.at, o.now), href: a.href })),
      { kind: "activities", empty: "Nothing yet" }) +
    railList("Contacts", o.contacts.slice(0, 6).map((c) => ({ initial: c.email.slice(0, 1).toUpperCase(), text: c.email, href: userHref(c.account_id) })),
      { kind: "contacts", empty: "No users yet" });
}

// ---- Overview (the kit's frame, block for block) ------------------------------------------------ //

export type ChartKey = "users" | "revenue" | "ai";

export function overviewPage(o: {
  stats: Stats; pool: PoolSetting; revenue: Revenue; now: number; range: RangeKey;
  counts: { signups: readonly [number, number]; trials: readonly [number, number]; checkouts: readonly [number, number] };
  bounds: { start: number; prevStart: number };
  chart: ChartKey; series: Record<ChartKey, { labels: string[]; series: number[]; compare: number[] }>;
  spend: { top: Spender[] }; poolDays: Array<{ label: string; value: number }>;
  minutes?: InterviewMinutes;
}): string {
  const { stats: s, now } = o;
  const m = s.usage_month;
  const inRange = (a: number, b: number) => o.revenue.payments.filter((p) => p.created >= a && p.created < b).reduce((x, p) => x + p.amount - p.refunded, 0) / 100;
  const rev = inRange(o.bounds.start, now + 1), revPrev = inRange(o.bounds.prevStart, o.bounds.start);
  const thisMonth = o.revenue.payments.filter((p) => new Date(p.created * 1000).toISOString().slice(0, 7) === m.period);
  const revMonth = thisMonth.reduce((a, p) => a + p.amount - p.refunded, 0) / 100;
  const refundsMonth = thisMonth.reduce((a, p) => a + p.refunded, 0) / 100;
  const margin = revMonth - m.ai_cost_usd.total - m.interviews.cost_usd;
  const rangeLabel = RANGES.find((r) => r.key === o.range)?.label ?? "Last 30 days";
  const link = (q: Record<string, string>) => {
    const u = new URLSearchParams({ range: o.range, chart: o.chart, ...q });
    if (u.get("range") === "30d") u.delete("range");
    if (u.get("chart") === "users") u.delete("chart");
    const qs = u.toString();
    return `/${qs ? `?${qs}` : ""}`;
  };
  const C = o.counts;
  const tabs: Array<{ key: ChartKey; label: string }> = [{ key: "users", label: "Total Users" }, { key: "revenue", label: "Revenue" }, { key: "ai", label: "AI Cost" }];
  const by = s.plans.by_status;
  const plans = [
    { label: "Trial", value: by.trial }, ...(by.tester ? [{ label: "Tester", value: by.tester }] : []), { label: "Student", value: by.student }, { label: "Standard", value: by.standard },
    { label: "Pro", value: by.pro }, { label: "Pay as you go", value: by.payg },
    { label: "Ended", value: by.trial_ended + by.cancelled + by.no_trial },
    ...(by.old_pass ? [{ label: "Old pass", value: by.old_pass }] : []),
  ];

  return title("Overview", menu(rangeLabel, RANGES.map((r) => ({ label: r.label, href: link({ range: r.key }) })))) +
    kpi("Revenue", o.revenue.ok ? usd(rev) : "n/a", { tone: "a", delta: o.revenue.ok ? pct(rev, revPrev) : null }) +
    kpi("New Users", num(C.signups[0]), { tone: "b", delta: pct(C.signups[0], C.signups[1]) }) +
    kpi("Trials Started", num(C.trials[0]), { tone: "a", delta: pct(C.trials[0], C.trials[1]) }) +
    kpi("Purchases", num(C.checkouts[0]), { tone: "b", delta: pct(C.checkouts[0], C.checkouts[1]) }) +
    lineBlock({ charts: tabs.map((t) => ({ key: t.key, label: t.label, href: link({ chart: t.key }), on: t.key === o.chart,
      ...o.series[t.key], unit: t.key === "users" ? "" as const : "$" as const, aria: `${t.label} by month, this year and last year` })),
      legend: ["This year", "Last year"], span: 3 }) +
    card("Top AI Users", siteBars(o.spend.top.filter((t) => t.email).slice(0, 6).map((t) => ({ label: nameOf(t.email, t.account_id), value: t.cost, display: usd(t.cost), href: userHref(t.account_id) })), "None yet", { wide: true }),
      { span: 1 }) +
    card("Costs This Month", barChart([
      { label: "Revenue", value: revMonth, display: usd(revMonth) },
      { label: "Trial AI", value: m.ai_cost_usd.free, display: usd(m.ai_cost_usd.free) },
      { label: "Paid AI", value: m.ai_cost_usd.pass, display: usd(m.ai_cost_usd.pass) },
      { label: "Tavus", value: m.interviews.cost_usd, display: usd(m.interviews.cost_usd) },
      { label: "Refunds", value: refundsMonth, display: usd(refundsMonth) },
      { label: "Margin", value: Math.max(0, margin), display: usd(margin) },
    ], { aria: "Revenue, costs and margin this month, in dollars", unit: "$" }), { span: 2 }) +
    card("Users by Plan", donut(plans, { aria: "People by plan" }), { span: 2 }) +
    card("Trial AI", barChart(o.poolDays.map((d) => ({ label: d.label.slice(5), value: d.value, display: shortNum(d.value) })),
      { aria: "Trial AI tokens per day, last 14 days", single: true }), { span: o.minutes ? 3 : 4 }) +
    (o.minutes ? minutesCard(o.minutes, { span: 1, link: true }) : "");
}

// ---- Users -------------------------------------------------------------------------------------- //

/** The "Renews / ends" cell: a running plan's next renewal or its end, the trial's end, or when a
 * plan ended. */
function renewsCell(r: UserRow, now: number): string {
  if (isPaid(r.status)) return esc(`${r.canceling === 0 ? "Renews" : "Ends"} ${when(r.pass_until, now)}`);
  if (r.status === "trial" && r.trial_started_at) return esc(`Ends ${when(r.trial_started_at + TRIAL_SECONDS, now)}`);
  if (r.status === "cancelled" && r.pass_until) return `<span class="muted">${esc(`Ended ${when(r.pass_until, now)}`)}</span>`;
  return `<span class="muted">none</span>`;
}

/** Resumes: on a plan, those taken from it this month; otherwise the free trial's, "2 of 3". */
const resumesCell = (r: UserRow) => isPaid(r.status) ? num(r.resumes_month)
  : r.trial_started_at ? `${num(r.trial_resumes_used)} of ${num(TRIAL_RESUMES)}` : `<span class="muted">0</span>`;

export function usersPage(o: { rows: UserRow[]; total: number; q: string; filter: UserFilter; sort: UserSort; page: number; now: number }): string {
  const link = (p: Partial<{ q: string; filter: string; sort: string; page: number }>) => {
    const u = new URLSearchParams();
    const q = p.q ?? o.q, f = p.filter ?? o.filter, s = p.sort ?? o.sort, pg = p.page ?? 1;
    if (q) u.set("q", q);
    if (f !== "all") u.set("filter", f);
    if (s !== "newest") u.set("sort", s);
    if (pg > 1) u.set("page", String(pg));
    const qs = u.toString();
    return `/users${qs ? `?${qs}` : ""}`;
  };
  const sortMenu = menu(({ newest: "Newest", oldest: "Oldest", tokens: "AI use this month" } as const)[o.sort],
    ([["newest", "Newest"], ["oldest", "Oldest"], ["tokens", "AI use this month"]] as const).map(([k, l]) => ({ label: l, href: link({ sort: k }) })));
  const rows = o.rows.map((r) => [
    `<a href="${userHref(r.account_id)}">${esc(r.email)}</a>`,
    r.suspended_at ? badge("Suspended", "bad") : statusBadge(r.status),
    renewsCell(r, o.now),
    num(r.tokens_month), resumesCell(r),
    r.interview_seconds > 0 ? num(r.interview_seconds / INTERVIEW_SECONDS) : `<span class="muted">0</span>`,
    esc(when(r.joined, o.now)),
  ]);
  const pages = Math.max(1, Math.ceil(o.total / USERS_PER_PAGE));
  const pager = pages <= 1 ? "" : `<div class="pager"><span class="muted small">Page ${o.page} of ${pages}</span>` +
    (o.page > 1 ? `<a class="btn" href="${esc(link({ page: o.page - 1 }))}">Previous</a>` : "") +
    (o.page < pages ? `<a class="btn" href="${esc(link({ page: o.page + 1 }))}">Next</a>` : "") + `</div>`;
  const name = o.filter === "all" ? "All users" : USER_FILTERS.find((f) => f.key === o.filter)?.label ?? "All users";
  return title("Users", sortMenu) +
    card(o.q ? `${name}: "${o.q}"` : name, table(["Person", "Plan", "Renews / ends", "AI tokens", "Resumes", "Interviews left", "Joined"], rows,
        o.q ? "No match" : "None yet") + pager);
}

// ---- one person --------------------------------------------------------------------------------- //

/** The free trial in one line: "None", "Active, 1 of 3 resumes, ends 12-15", "Ended (time)". */
type TrialCols = Pick<UserDetail, "trial_started_at" | "trial_resumes_used" | "trial_ended_reason"> &
  Partial<Pick<UserDetail, "tester" | "tester_settings">>;
/** The trial (or, for an invited tester, the Tester allowance with the caps in force). */
const trialOf = (u: TrialCols, now: number) =>
  trialView({ ...EMPTY_STATE, trialStartedAt: u.trial_started_at ?? null, trialResumesUsed: u.trial_resumes_used ?? 0,
              trialEndedReason: u.trial_ended_reason ?? null, tester: u.tester === 1,
              ...(u.tester === 1 ? { testerCaps: testerCaps(u.tester_settings ?? TESTER_DEFAULTS) } : {}) }, now);

export function trialLine(u: TrialCols, now: number): string {
  const t = trialOf(u, now);
  if (t.state === "none") return "None";
  if (t.state === "ended") return `Ended (${(t.ended_reason ?? "").replace("_", " ")})`;
  return `Active, ${t.resumes_total - t.resumes_left} of ${t.resumes_total} resumes, ends ${day(t.ends_at!).slice(5)}`;
}

export type UserAct = "plan" | "interviews" | "suspend" | "delete";

/** One person, in the kit's grammar: four number cards, a chart, a short details list, one action
 * at a time behind the kit's tabs, then tables. */
export function userPage(o: { u: UserDetail; history: AuditRow[]; now: number; act: UserAct }): string {
  const { u, now } = o;
  const id = userHref(u.account_id);
  const paid = isPaid(u.status);
  const daysLeftN = paid ? Math.max(0, Math.ceil((u.pass_until - now) / 86_400)) : 0;
  const interviewsLeft = (paid ? u.pass_seconds : 0) / INTERVIEW_SECONDS + u.credit_seconds / INTERVIEW_SECONDS;
  // No free plan since 2026-12-08: without a plan the numbers are the free trial's, or what the
  // Pay as you go credit buys.
  const trialUsed = u.trial_resumes_used ?? 0;
  const trialLeft = trialOf(u, now).resumes_left;
  // An invited tester: the Tester caps in force (admin_settings), not the trial's.
  const ts = u.tester === 1 ? (u.tester_settings ?? TESTER_DEFAULTS) : null;
  const resumesLeft = paid ? u.pass_packages : u.status === "payg" ? Math.floor(u.credit_cents / CREDIT_RESUME_CENTS) : trialLeft;
  const head = title(nameOf(u.email, u.account_id),
    `<span class="filters">${statusBadge(u.status)}<span class="fsep"></span>${u.suspended_at ? badge("Suspended", "bad") : badge("Active", "ok")}</span>`);

  const months = lastMonths(now * 1000, 6).map((m) => ({ label: m.label, value: u.months.find((x) => x.period === m.period)?.tokens ?? 0 }));
  const details = mini([
    ["Account", `<span class="mono">${esc(u.account_id.slice(0, 13))}</span>`],
    ["Joined", esc(day(u.email_at ?? u.created_at))],
    ...(paid ? [[u.canceling === 0 ? "Renews" : "Ends", esc(day(u.pass_until))] as [string, string]] : []),
    ...(u.credit_cents > 0 ? [["Credit", esc(usd(u.credit_cents / 100))] as [string, string]] : []),
    ["Devices", num(u.sessions)],
    [ts ? "Tester" : "Trial", esc(trialLine(u, now))],
    ...(ts ? [["Live interviews", esc(`${num(u.trial_interviews)} of ${num(ts.interviews)}, ${num(ts.interviewMinutes)} min each`)] as [string, string],
              ["Recorded", esc(`${num(u.tester_recorded ?? 0)} of ${num(ts.recorded)}`)] as [string, string]] : []),
  ]);

  const reason = `<input type="text" name="reason" required minlength="3" maxlength="300" placeholder="Reason" aria-label="Reason">`;
  const forms: Record<UserAct, string> = {
    plan: `<form class="act" method="post" action="${id}/give-plan"><div class="row">` +
      `<select name="plan" aria-label="Plan">${GIFT_PLANS.map((p) => `<option value="${p}">${esc(GIFT_LABEL[p] ?? p)}, 30 days</option>`).join("")}</select>` +
      `${reason}<button class="btn primary" type="submit">Give plan</button></div></form>` +
      `<p class="muted small">Free for 30 days. It does not renew and nothing is charged.</p>`,
    interviews: `<form class="act" method="post" action="${id}/add-interviews"><div class="row">` +
      `<select name="interviews" aria-label="Interviews">${Array.from({ length: MAX_INTERVIEWS }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}</select>` +
      `${reason}<button class="btn primary" type="submit">Add</button></div></form>`,
    suspend: u.suspended_at
      ? `<form class="act" method="post" action="${id}/unsuspend"><div class="row">${reason}<button class="btn primary" type="submit">Restore</button></div></form>`
      : `<form class="act" method="post" action="${id}/suspend"><div class="row">${reason}` +
        `<input type="text" name="confirm" required placeholder="Type SUSPEND" aria-label="Type SUSPEND to confirm" style="flex:0 1 130px">` +
        `<button class="btn danger" type="submit">Suspend</button></div></form>`,
    // The same deletion as the person's own "Delete account" (src/account_delete.ts).
    delete: `<form class="act" method="post" action="${id}/delete"><div class="row">${reason}` +
      `<input type="text" name="confirm" required placeholder="Type DELETE" aria-label="Type DELETE to confirm" style="flex:0 1 130px">` +
      `<button class="btn danger" type="submit">Delete user</button></div></form>` +
      `<p class="muted small">Cancels any plan now and removes the account and its data. It cannot be undone.</p>`,
  };
  const tabs = [["plan", "Give Plan"], ["interviews", "Add Interviews"], ["suspend", u.suspended_at ? "Restore" : "Suspend"], ["delete", "Delete"]] as const;

  return head +
    kpi("Plan", STATUS_LABEL[u.status] ?? u.status, { tone: "a" }) +
    (paid ? kpi("Days Left", num(daysLeftN), { tone: "b" })
      : u.status === "payg" ? kpi("Credit", usd(u.credit_cents / 100), { tone: "b" })
      : ts ? kpi("Tester Resumes", `${num(trialUsed)} / ${num(ts.resumes)}`, { tone: "b" })
      : kpi("Trial Resumes", `${num(trialUsed)} / ${num(TRIAL_RESUMES)}`, { tone: "b" })) +
    kpi("Resumes Left", num(resumesLeft), { tone: "a" }) +
    kpi("Interviews Left", num(ts && !paid ? Math.max(0, ts.interviews - u.trial_interviews) : interviewsLeft), { tone: "b" }) +
    card("AI Use", barChart(months.map((m) => ({ label: m.label, value: m.value, display: `${num(m.value)} tokens` })),
      { aria: "AI tokens per month, last 6 months", single: true }), { span: 3 }) +
    card("Details", details, { span: 1 }) +
    actionTabs({ tabs, on: o.act, href: (k) => `${id}?act=${k}`, panes: forms, span: 2 }) +
    card("Live Interviews", table(["Date", "Minutes", "Ended"],
      u.interviews.map((r) => [esc(when(r.started, now)), num(r.used / 60), r.ended ? badge("Yes", "ok") : badge("Open", "plain")]), "None yet"), { span: 2 }) +
    card("History", auditTable(o.history, false, now), { aside: `<a class="muted small" href="/audit">Audit log</a>` });
}

// ---- Revenue ------------------------------------------------------------------------------------ //

/** The renewing plans: running, renewing, canceling, failed payments and MRR per plan. Read from
 * our own subscriptions table, so it shows even when Stripe cannot be read. */
function plansCard(subs: SubscriptionStats | undefined): string {
  if (!subs) return "";
  const rows = SUBSCRIPTION_PLANS.map((id) => {
    const b = subs.by_plan[id] ?? { active: 0, renewing: 0, canceling: 0, past_due: 0, mrr_usd: 0 };
    return [esc(PLAN_LABEL[id] ?? id), num(b.active), num(b.renewing), num(b.canceling),
            b.past_due ? badge(num(b.past_due), "warn") : `<span class="muted">0</span>`, usd(b.mrr_usd)];
  });
  rows.push([`<b>All plans</b>`, num(subs.active), num(subs.renewing), num(subs.canceling), num(subs.past_due), `<b>${usd(subs.mrr_usd)}</b>`]);
  return card("Plans", table(["Plan", "Running", "Renewing", "Canceling", "Payment failed", "MRR"], rows, ""),
    { span: 4, id: "plans", aside: `<span class="muted small">MRR counts a 3-month plan as a third of its price a month</span>` });
}

export function revenuePage(o: { revenue: Revenue; granted30: number; now: number; subs?: SubscriptionStats }): string {
  const r = o.revenue, now = o.now;
  const mode = r.mode === "live" ? badge("Live", "ok") : r.mode === "test" ? badge("Test mode", "warn") : badge("Not configured", "bad");
  if (!r.ok) return title("Revenue", mode) + card("Stripe", `<p class="small">${esc(r.why ?? "Stripe could not be read.")} <a href="${esc(r.dashboard)}">Open Stripe</a></p>`) + plansCard(o.subs);
  const p90 = r.payments.filter((p) => p.created >= now - 90 * 86_400);
  const refunds90 = p90.reduce((a, p) => a + p.refunded, 0) / 100;
  const paid30 = p90.filter((p) => p.created >= now - 30 * 86_400).length;
  const byProduct = [...SUBSCRIPTION_PLANS, "plan_other", "credit_15", "credit_30", "credit_60", "pass30", "pass90", "pack_1", "pack_3",
                     "pack_5", "other"].map((k) => ({
    label: productLabel(k), value: p90.filter((p) => p.product === k).length,
  })).filter((x) => x.value > 0);
  const buyers = new Map<string, number>();
  for (const p of p90) if (p.email) buyers.set(p.email.toLowerCase(), (buyers.get(p.email.toLowerCase()) ?? 0) + 1);
  const repeat = [...buyers.values()].filter((n) => n > 1).length;
  const link = (id: string) => `${r.dashboard}/${encodeURIComponent(id)}`;
  const n30 = netSince(r, now, 30), n90 = netSince(r, now, 90);
  const prev30 = r.payments.filter((p) => p.created >= now - 60 * 86_400 && p.created < now - 30 * 86_400).reduce((a, p) => a + p.amount - p.refunded, 0) / 100;
  return title("Revenue", mode) +
    kpi("MRR", usd(o.subs?.mrr_usd ?? 0), { tone: "a" }) +
    kpi("Net, 30 Days", usd(n30), { tone: "b", delta: pct(n30, prev30) }) +
    kpi("Net, 90 Days", usd(n90), { tone: "a" }) +
    kpi("Refunded, 90 Days", usd(refunds90), { tone: "b" }) +
    plansCard(o.subs) +
    card("Payments", table(["Date", "Product", "Amount", "Refunded", "Buyer", ""],
      p90.map((p) => [esc(when(p.created, now)), esc(productLabel(p.product)),
        usd(p.amount / 100), p.refunded ? usd(p.refunded / 100) : `<span class="muted">0</span>`, p.email ? esc(p.email) : `<span class="muted">none</span>`,
        (p.disputed ? badge("Disputed", "bad") + " " : "") + `<a href="${esc(link(p.id))}">Stripe</a>`]),
      "None in 90 days."), { span: 4, id: "payments", aside: `<a class="muted small" href="${esc(r.dashboard)}">Open Stripe</a>` }) +
    card("Products", donut(byProduct, { aria: "Payments by product, last 90 days" }), { span: 2, id: "products" }) +
    card("Checks", mini([["Stripe, 30 days", num(paid30)], ["Webhook, 30 days", num(o.granted30)],
      ["Match", paid30 === o.granted30 ? badge("Yes", "ok") : badge("No", "bad")], ["Repeat buyers", num(repeat)]]), { span: 2, id: "checks" });
}

// ---- Usage & costs ------------------------------------------------------------------------------ //

export type PoolAct = "limit" | "default" | "pause";

export function usagePage(o: { stats: Stats; pool: PoolSetting; poolDays: Array<{ label: string; value: number }>;
                               spend: { top: Spender[]; accounts: number; mean: number; p95: number; total: number };
                               months: Array<{ period: string; tokens: number; packages: number; minutes: number }>;
                               networks: { rows: Array<{ net: string; n: number }>; limit: number };
                               domains: Array<{ domain: string; n: number }>; now: number; act: PoolAct }): string {
  const s = o.stats, m = s.usage_month;
  const hoursIntoDay = ((o.now % 86_400) / 3600) || 0.01;
  const burnPerHour = s.free_pool_today.tokens / hoursIntoDay;
  const left = o.pool.cap - s.free_pool_today.tokens;
  const pace = o.pool.cap === 0 ? badge("Paused", "warn") : left <= 0 ? badge("Used up", "bad")
    : burnPerHour > 0 && left / burnPerHour < 24 - hoursIntoDay ? badge(`Runs out in ${Math.max(1, Math.round(left / burnPerHour))} h`, "warn") : badge("On pace", "ok");
  const reason = `<input type="text" name="reason" required minlength="3" maxlength="300" placeholder="Reason" aria-label="Reason">`;
  const forms: Record<PoolAct, string> = {
    limit: `<form class="act" method="post" action="/settings/free-pool"><input type="hidden" name="mode" value="custom"><div class="row">` +
      `<input type="text" name="tokens" inputmode="numeric" placeholder="Tokens a day" aria-label="Tokens a day" style="flex:0 1 140px">${reason}` +
      `<button class="btn primary" type="submit">Apply</button></div></form>`,
    default: `<form class="act" method="post" action="/settings/free-pool"><input type="hidden" name="mode" value="default"><div class="row">${reason}` +
      `<button class="btn primary" type="submit">Use ${shortNum(o.pool.deployCap)}</button></div></form>`,
    pause: `<form class="act" method="post" action="/settings/free-pool"><input type="hidden" name="mode" value="paused"><div class="row">${reason}` +
      `<input type="text" name="confirm" required placeholder="Type PAUSE" aria-label="Type PAUSE to confirm" style="flex:0 1 120px">` +
      `<button class="btn danger" type="submit">Pause</button></div></form>`,
  };
  const tabs = [["limit", "Set Limit"], ["default", "Default"], ["pause", "Pause"]] as const;
  const set = o.pool.override !== null ? `<span class="muted small">${o.pool.override === 0 ? "Paused" : `${shortNum(o.pool.override)} a day`}, ${esc(ago(o.pool.updated_at, o.now))}</span>` : "";
  const prev = o.months[o.months.length - 2], cur = o.months[o.months.length - 1];
  return title("Usage & costs") +
    kpi("AI Cost", usd(m.ai_cost_usd.total), { tone: "a", delta: prev && cur ? pct(cur.tokens, prev.tokens) : null }) +
    kpi("Interview Cost", usd(m.interviews.cost_usd), { tone: "b", delta: prev && cur ? pct(cur.minutes, prev.minutes) : null }) +
    kpi("Cost per User", usd(o.spend.accounts ? o.spend.total / o.spend.accounts : 0), { tone: "a" }) +
    kpi("Top User Cost", usd(o.spend.p95), { tone: "b" }) +
    card("Trial AI", barChart(o.poolDays.map((d) => ({ label: d.label.slice(5), value: d.value, display: shortNum(d.value) })),
      { aria: "Trial AI tokens per day, last 14 days", single: true }), { span: 3, aside: pace }) +
    card("Top AI Users", siteBars(o.spend.top.filter((t) => t.email).slice(0, 6).map((t) => ({ label: nameOf(t.email, t.account_id), value: t.cost, display: usd(t.cost), href: userHref(t.account_id) })), "None yet", { wide: true }),
      { span: 1, id: "top" }) +
    `<section class="block s2" id="free-ai" data-tabs><div class="bhead"><div class="ltabs">` +
      tabs.map(([k, l]) => `<a class="ltab${o.act === k ? " on" : ""}" data-tab="${k}" href="/usage?act=${k}#free-ai">${l}</a>`).join("") +
      `</div>${set}</div>${tabs.map(([k]) => `<div data-pane="${k}"${o.act === k ? "" : " hidden"}>${forms[k]}</div>`).join("")}</section>` +
    card("New Installs Today", siteBars(o.networks.rows.map((r) => ({ label: r.net.slice(0, 6), value: r.n, display: `${num(r.n)} of ${num(o.networks.limit)}` })), "None yet"),
      { span: 1, id: "signups" }) +
    card("E-mail Domains", siteBars(o.domains.map((d) => ({ label: d.domain.split(".")[0]!, value: d.n, display: `${esc(d.domain)}: ${num(d.n)}` })), "None yet"), { span: 1 }) +
    card("Monthly Totals", table(["Month", "AI tokens", "Plan resumes", "Interview min"],
      o.months.slice().reverse().map((x) => [esc(x.period), num(x.tokens), num(x.packages), num(x.minutes)]), ""), { span: 4 });
}

// ---- Health ------------------------------------------------------------------------------------- //

export function healthPage(o: { stats: Stats; revenue: Revenue; env: Env; now: number; emailDays: Array<{ label: string; value: number }>;
                                cf?: { usage: CfUsage; verdict: CfVerdict }; stops?: { today: number; peak: number };
                                mail?: MailLimitSetting }): string {
  const { stats: s, env } = o;
  const e = s.sign_in_emails;
  const ok = (v: unknown) => (v ? badge("On", "ok") : badge("Off", "bad"));
  const rows: string[][] = [
    ["AI key", s.ai.state === "ok" ? badge("Working", "ok") : s.ai.state === "transient" ? badge("Busy", "warn") : badge("Down", "bad")],
    ["Stripe", o.revenue.mode === "live" ? badge("Live", "ok") : o.revenue.mode === "test" ? badge("Test", "warn") : badge("Off", "bad")],
    ["E-mails", e.level === "ok" ? badge("OK", "ok") : badge(e.level === "red" ? "Full" : "Busy", e.level === "red" ? "bad" : "warn")],
    ["Tavus", ok(env.TAVUS_API_KEY)],
    ["Google sign-in", ok(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)],
    ["Signing key", ok(env.AGENT_SIGNING_KEY)],
  ];
  return title("Health") +
    kpi("AI Key", s.ai.state === "ok" ? "Working" : s.ai.state === "transient" ? "Busy" : "Down", { tone: "a" }) +
    kpi("Stripe", o.revenue.mode === "live" ? "Live" : o.revenue.mode === "test" ? "Test" : "Off", { tone: "b" }) +
    kpi("E-mails Today", `${num(e.today)} / ${num(e.daily_cap)}`, { tone: "a" }) +
    kpi("Interview Min", num(s.usage_month.interviews.minutes), { tone: "b" }) +
    card("Services", table(["Service", "Status"], rows, ""), { span: 2 }) +
    card("Sign-in E-mails", barChart(o.emailDays.map((d) => ({ label: d.label.slice(5), value: d.value })),
      { aria: "E-mails sent per day, last 14 days", single: true }), { span: 2, aside: `<span class="muted small">limit ${num(e.daily_cap)} a day</span>` }) +
    mailLimitCard(o.mail, o.now) +
    (o.cf ? cfCard(o.cf.usage, o.cf.verdict, o.now, o.stops) : "");
}

/** The e-mail plan's daily limit (src/mail_budget.ts): the number in force, who set it and when, and
 * the form to change it. Every daily mail budget is a share of it. */
function mailLimitCard(m: MailLimitSetting | undefined, now: number): string {
  if (!m) return "";
  const rows: Array<[string, string]> = [
    ["Daily limit", `<b>${num(m.limit)}</b>`],
    ["Set by", m.override !== null && m.updated_by ? esc(m.updated_by) : "Default"],
    ["Changed", m.override !== null && m.updated_at ? esc(when(m.updated_at, now)) : "Never"],
  ];
  const form = `<form class="act" method="post" action="/settings/mail-limit"><div class="row">` +
    `<input type="text" name="limit" inputmode="numeric" required placeholder="E-mails a day" aria-label="E-mails a day" ` +
    `value="${esc(String(m.limit))}" style="flex:0 1 140px">` +
    `<input type="text" name="reason" required minlength="3" maxlength="300" placeholder="Reason" aria-label="Reason">` +
    `<button class="btn primary" type="submit">Save</button></div>` +
    `<p class="muted small">This must match the e-mail plan's daily limit. ` +
    `Whole number, ${num(MIN_MAIL_DAILY_LIMIT)} to ${num(MAX_MAIL_DAILY_LIMIT)}.</p></form>`;
  return card("Daily E-mail Limit", mini(rows) + form, { span: 2, id: "mail-limit" });
}

// ---- Job feed ----------------------------------------------------------------------------------- //

/** Whether "Publish anyway" can start the feed workflow, and why not (src/admin_actions.ts publishAnyway). */
export interface PublishState { can: boolean; note: string; last: AuditRow | null }

const signed = (v: number | null | undefined) => v === null || v === undefined ? "n/a" : `${v > 0 ? "+" : v < 0 ? "-" : ""}${num(Math.abs(v))}`;
const RESULT_BADGE: Record<string, [string, "ok" | "warn" | "bad" | "plain"]> = {
  published: ["Published", "ok"], warn: ["Published, held", "warn"], override: ["Published anyway", "warn"],
  refused: ["Refused", "bad"], failed: ["Failed", "bad"],
};
const resultBadge = (r: string) => badge(...(RESULT_BADGE[r] ?? [r || "unknown", "plain"] as [string, "plain"]));
const SOURCE_BADGE: Record<string, [string, "ok" | "warn" | "bad" | "plain"]> = {
  ok: ["Healthy", "ok"], expected: ["Aged out", "warn"], held: ["Held", "bad"],
};
const SOURCE_PALETTE = ["p3", "p4", "p1", "p2", "p5", "p0"];
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** Labels for a day axis: every column a day, only every few named so they never crowd. */
const dayLabels = (days: string[]) => {
  const step = Math.max(1, Math.ceil(days.length / 8));
  return days.map((d, i) => ((days.length - 1 - i) % step === 0 ? shortDay(d) : ""));
};

/** The admin's Job list page (2026-12-24): what is live, what came in and went out, how fresh it is,
 * each source, progress to the goal, the run history (feed_run, src/feed_health.ts) and "Publish
 * anyway". Admin only: nothing here reaches a customer. */
export function feedPage(o: { feed: Feed; runs: Runs; now: number; hist: FeedHistory | null; alert: FeedAlert | null;
                              publish: PublishState }): string {
  const f = o.feed, now = o.now, h = o.hist;
  const age = f.generated_at ? now - f.generated_at : null;
  const status = !f.ok ? badge("Unreadable", "bad") : age !== null && age > FEED_STALE_HOURS * 3600 ? badge("Stale", "warn") : badge("Fresh", "ok");
  const github = card("GitHub Jobs", table(["Job", "Result", "When", "Run"], o.runs.latest.map((r) => [esc(r.workflow),
      r.status !== "completed" ? badge("Running", "plain") : r.conclusion === "success" ? badge("Passed", "ok") : badge(r.conclusion || "unknown", "bad"),
      esc(when(r.at, now)), `<a href="${esc(r.url)}">Open</a>`]),
      o.runs.ok ? "No runs found." : `GitHub could not be read: ${o.runs.why ?? ""}`), { span: 2 });
  const files = mini([
    ["Sponsors (employers)", f.employers !== null ? num(f.employers) : "n/a"],
    ["List built", f.generated_at ? esc(ago(f.generated_at, now)) : "n/a"],
    ["Sponsor index built", f.sponsors_at ? esc(ago(f.sponsors_at, now)) : "n/a"],
  ]);
  const publish = publishCard(o.publish, h, now);
  if (!h) {
    // No run history yet (search migration 0003 not applied, or no run has written a row).
    return title("Job list", status) + feedBanner(o.alert, now, { link: false }) +
      kpi("Live Jobs", f.ok ? num(f.jobs) : "n/a", { tone: "a" }) +
      kpi("Sponsors", f.employers !== null ? num(f.employers) : "n/a", { tone: "b" }) +
      kpi("List Built", f.generated_at ? ago(f.generated_at, now) : "n/a", { tone: "a" }) +
      kpi("Index Built", f.sponsors_at ? ago(f.sponsors_at, now) : "n/a", { tone: "b" }) +
      card("Run History", `<p class="muted small">No feed runs recorded yet. They appear after the next feed run once the search database has the feed_run table.</p>`, { span: 2 }) +
      card("Feed Files", files, { span: 2 }) + publish + github;
  }
  const live = h.live ?? (f.ok ? f.jobs : null);
  const goodAt = h.lastGood ? isoSeconds(h.lastGood.finished_at) : 0;
  const days = h.days;
  const labels = dayLabels(days.map((d) => d.day));
  const series = days.map((d) => d.live ?? 0), sponsors = days.map((d) => d.sponsor ?? 0);
  const marks = days.flatMap((d, i) => d.refused || d.failed ? [{ i, title: `${shortDay(d.day)}: ${[d.refused ? `${d.refused} refused` : "", d.failed ? `${d.failed} failed` : ""].filter(Boolean).join(", ")}` }] : []);
  const chart = lineBlock({ charts: [{ key: "live", label: "Live Jobs", href: "/feed", on: true, labels, series, compare: sponsors, cap: h.goal,
      aria: `Live jobs per day for the last ${days.length} days, with the ${num(h.goal)} goal`, marks }],
    legend: ["All jobs", "Sponsor jobs"], extra: [["capk", `Goal ${shortNum(h.goal)}`], ["bad", "Refused or failed run"]], span: 3 });
  const toGo = live !== null ? Math.max(0, h.goal - live) : null;
  const goal = card(`Goal ${num(h.goal)}`, `<div class="goal"><span class="mbig">${h.goalPct.toFixed(1)}%</span>` +
      `${meterHtml(h.goalPct)}</div>` + mini([
      ["Live now", live !== null ? num(live) : "n/a"],
      ["Still to go", toGo !== null ? num(toGo) : "n/a"],
      ["Net per day", h.netPerDay !== null ? signed(Math.round(h.netPerDay)) : "n/a"],
      ["Reached by", h.goalAt ? esc(new Date(h.goalAt * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })) : badge("Not on track", "bad")],
    ]), { span: 1 });
  const inOut = card("Jobs In and Out", multiBars({ labels, titles: days.map((d) => shortDay(d.day)), aria: "Jobs added and removed per day",
    series: [{ label: "In (new)", values: days.map((d) => d.inflow), cls: "p6" }, { label: "Out (aged out or unlisted)", values: days.map((d) => d.outflow), cls: "p1" }] }), { span: 2 });
  const top = h.topSources;
  const bySource = card("Jobs by Source", multiBars({ labels, titles: days.map((d) => shortDay(d.day)), stack: true, aria: "Live jobs per source per day",
    series: [...top.map((name, i) => ({ label: name, values: days.map((d) => d.sources[name] ?? 0), cls: SOURCE_PALETTE[i]! })),
      ...(h.sources.length > top.length ? [{ label: "Other", cls: "p0", values: days.map((d) =>
        Object.entries(d.sources).filter(([k]) => !top.includes(k)).reduce((a, [, v]) => a + v, 0)) }] : [])] }), { span: 2 });
  const change = card("Change", mini([
    ["All jobs vs yesterday", signed(h.liveVsDay)], ["All jobs vs 7 days ago", signed(h.liveVs7d)],
    ["Sponsor jobs vs yesterday", signed(h.sponsorVsDay)], ["Sponsor jobs vs 7 days ago", signed(h.sponsorVs7d)],
    ["Out, 24h: aged out", num(h.out24Aged)], ["Out, 24h: unlisted", num(h.out24Unlisted)],
    ["Median age", h.medianAge !== null ? `${h.medianAge.toFixed(1)} days` : "n/a"],
    ["Newest job", h.newestAt ? esc(ago(h.newestAt, now)) : "n/a"],
    ["Sponsors (employers)", f.employers !== null ? num(f.employers) : "n/a"],
    ["List built", f.generated_at ? esc(ago(f.generated_at, now)) : "n/a"],
    ["Sponsor index built", f.sponsors_at ? esc(ago(f.sponsors_at, now)) : "n/a"],
  ]), { span: 2 });
  const sources = card("Sources", table(["Source", "Jobs", "State", "Note"], h.sources.slice().sort((a, b) =>
      (a.status === "held" ? 0 : a.status === "expected" ? 1 : 2) - (b.status === "held" ? 0 : b.status === "expected" ? 1 : 2) || b.count - a.count)
    .map((s) => [esc(s.name), num(s.count), badge(...(SOURCE_BADGE[s.status] ?? [s.status, "plain"] as [string, "plain"])),
      `<span class="wrapc">${esc(s.note || "")}</span>`]), "No source report yet."), { span: 2 });
  const runs = card("Recent Runs", table(["When", "Result", "Live After", "In", "Out", "Note", "Run"], h.recent.map((r) => [
      esc(when(isoSeconds(r.finished_at), now)), resultBadge(r.result),
      r.published && r.published_total !== null ? num(r.published_total) : `<span class="muted">${r.built_total !== null ? `${num(r.built_total)} built` : "n/a"}</span>`,
      r.published ? num(r.inflow ?? 0) : "", r.published ? num(r.outflow ?? 0) : "",
      `<span class="wrapc">${esc((r.override_reason ? `Reason: ${r.override_reason}` : r.failed_step ? `Failed at ${r.failed_step}` : (r.guard_message ?? "").split("\n")[0] ?? "").slice(0, 160))}</span>`,
      r.run_url ? `<a href="${esc(r.run_url)}">Open</a>` : ""]), "No runs yet."), { span: 4 });
  const recentDots = h.recent.slice(0, 5).map((r) => `<span class="dot ${r.result === "refused" || r.result === "failed" ? "bad" : r.result === "published" ? "ok" : "warn"}" title="${esc(r.result)}"></span>`).join("");
  return title("Job list", status) + feedBanner(o.alert, now, { link: false }) +
    kpi("Live Jobs", live !== null ? num(live) : "n/a", { tone: "a", delta: live !== null && h.liveVsDay !== null ? pct(live, live - h.liveVsDay) : null }) +
    kpi("Sponsor Jobs", h.sponsor !== null ? num(h.sponsor) : "n/a", { tone: "b", delta: h.sponsor !== null && h.sponsorVsDay !== null ? pct(h.sponsor, h.sponsor - h.sponsorVsDay) : null }) +
    kpi("Jobs In, 24h", num(h.in24), { tone: "a" }) +
    kpi("Jobs Out, 24h", num(h.out24), { tone: "b" }) +
    kpi("Net per Day", h.netPerDay !== null ? signed(Math.round(h.netPerDay)) : "n/a", { tone: "a", delta: h.growthPct }) +
    kpi("New in 7 Days", h.fresh7d !== null ? `${h.fresh7d.toFixed(1)}%` : "n/a", { tone: "b" }) +
    kpiHtml("Last Good Publish", goodAt ? ago(goodAt, now) : "Never", `<span class="runs" title="Last 5 runs, newest first">${recentDots}</span>`, "a") +
    kpi("Sources Healthy", h.sources.length ? `${h.healthy} of ${h.sources.length}` : "n/a", { tone: "b" }) +
    chart + goal + inOut + bySource + sources + change + runs + publish + github;
}

/** A KPI card with something after the value instead of the change (the last runs' dots). */
const kpiHtml = (label: string, value: string, after: string, tone: "a" | "b") =>
  `<div class="kpi ${tone}"><div class="klabel">${esc(label)}</div><div class="krow"><span class="kvalue">${esc(value)}</span>${after}</div></div>`;
const meterHtml = (p: number) => `<div class="meter" role="img" aria-label="${p.toFixed(0)} percent"><span style="width:${Math.max(0, Math.min(100, p)).toFixed(1)}%"></span></div>`;

/** "Publish anyway": a typed reason, then the feed workflow runs with allow_drop (the guard's
 * override) through GitHub. Disabled, with the reason, when the Worker's token cannot start it. */
function publishCard(p: PublishState, h: FeedHistory | null, now: number): string {
  const lastRun = h?.recent[0];
  const why = lastRun?.result === "refused" ? `The last run was refused: ${(lastRun.guard_message ?? "").split("\n")[0]!.slice(0, 160)}` :
    "The last run was not refused, so this is not needed now.";
  const last = p.last ? `<p class="muted small">Last used ${esc(when(p.last.at, now))} by ${esc(p.last.admin)}: ${esc(p.last.detail.slice(0, 120))}. Reason: ${esc(p.last.reason.slice(0, 120))}</p>` : "";
  const form = `<form class="act" method="post" action="/feed/publish-anyway"><div class="row">` +
    `<input type="text" name="reason" required minlength="3" maxlength="200" autocomplete="off" placeholder="Why the smaller list is right, e.g. Workday jobs aged out"${p.can ? "" : " disabled"}>` +
    `<button class="btn primary" type="submit"${p.can ? "" : " disabled"}>Publish anyway</button></div>` +
    `<p class="muted small">${p.can ? "Runs the feed now and publishes even if the guard refuses. The reason is kept in the run history and the audit log." : esc(p.note)}</p></form>`;
  return card("Publish Anyway", `<p class="small">${esc(why)}</p>` + form + last, { span: 2, id: "publish" });
}

// ---- Alerts ------------------------------------------------------------------------------------- //

/** One short line per alert row: the cause and the billing link for an outage, how long it lasted
 * for a recovery. The full text stays in the audit log. */
function alertDetail(a: AuditRow): string {
  if (a.action === "ai_outage") {
    const cause = /^Cause: (.*)$/m.exec(a.detail)?.[1] ?? "unknown";
    return `${esc(cause.slice(0, 90))} <a href="${BILLING_URL}" target="_blank" rel="noopener noreferrer">Check billing</a>`;
  }
  if (a.action === "ai_credit_low") {
    const left = /about (-?\$[\d.]+) left/.exec(a.detail)?.[1];
    return `${left ? `About ${esc(left)} left. ` : ""}<a href="${BILLING_URL}" target="_blank" rel="noopener noreferrer">Top up</a>`;
  }
  if (a.action === "feed_alert") return esc(a.detail.split("\n")[0]!.slice(0, 120)) + ` <a href="/feed">Job list</a>`;
  if (a.action === "feed_ok") return esc(a.detail.slice(0, 120));
  if (a.action === "ai_recovered") {
    const down = /\(down (\d+) min/.exec(a.detail)?.[1];
    return down ? `Calls go through again after ${esc(down)} min` : "Calls go through again";
  }
  return "Test alert";
}

/** The company AI credit (src/ai_credit.ts): what is left by our count, and the form to type the
 * balance the Anthropic Console shows and the amount to be warned under. */
function creditCard(c: CreditView | undefined, now: number): string {
  if (!c) return "";
  const state = !c.set ? badge("Not set", "warn") : c.low ? badge("Low", "bad") : badge("OK", "ok");
  const rows: Array<[string, string]> = c.set ? [
    ["Left (our count)", `<b>${esc(usd2(c.left))}</b>`],
    ["Balance typed in", `${esc(usd2(c.balance))}, ${esc(ago(c.set_at ?? now, now))}`],
    ["Spent since", esc(usd2(c.spent))],
    ["Warn under", esc(usd2(c.warn))],
  ] : [["Left (our count)", "Not set yet"], ["Warn under", esc(usd2(c.warn))]];
  const form = `<form class="act" method="post" action="/settings/ai-credit"><div class="row">` +
    `<label class="muted small" style="display:grid;gap:4px;flex:0 1 150px">Balance now, $<input type="text" name="balance" inputmode="decimal" required placeholder="52.40"></label>` +
    `<label class="muted small" style="display:grid;gap:4px;flex:0 1 150px">Warn me under, $<input type="text" name="warn" inputmode="decimal" value="${esc(String(c.warn))}"></label>` +
    `<button class="btn primary" type="submit" style="align-self:end">Save</button></div>` +
    `<p class="muted small">Type the balance the <a href="${BILLING_URL}" target="_blank" rel="noopener noreferrer">Anthropic Console</a> shows after each top-up. ` +
    `Only calls made by SponsorJobs are counted, so the real balance can be a little lower.</p></form>`;
  return card("AI Credit", mini(rows) + form, { span: 2, id: "ai-credit", aside: state });
}

export function alertsPage(o: { stats: Stats; env: Env; ai: { state: string; since: number; last_seen: number; last_alert_at: number | null; note: string } | null;
                                alerts: AuditRow[]; now: number; credit?: CreditView }): string {
  const { stats: s, now } = o;
  const e = s.sign_in_emails;
  const stateBadge = s.ai.state === "ok" ? badge("Working", "ok") : s.ai.state === "transient" ? badge("Busy", "warn") : badge("Down", "bad");
  const kind = (a: AuditRow) => a.action === "ai_outage" ? badge("Outage", "bad") : a.action === "ai_recovered" ? badge("Back", "ok")
    : a.action === "ai_credit_low" ? badge("Low credit", "bad") : a.action === "feed_alert" ? badge("Job feed", "bad")
    : a.action === "feed_ok" ? badge("Feed back", "ok") : badge("Test", "warn");
  return title("Alerts") +
    kpi("AI Key", s.ai.state === "ok" ? "Working" : s.ai.state === "transient" ? "Busy" : "Down", { tone: "a" }) +
    kpi("Last Alert", o.alerts[0] ? ago(o.alerts[0].at, now) : "None", { tone: "b" }) +
    kpi("E-mails Today", `${num(e.today)} / ${num(e.daily_cap)}`, { tone: "a" }) +
    kpi("Outages, 7 Days", num(o.alerts.filter((a) => a.action === "ai_outage").length), { tone: "b" }) +
    card("Company AI Key", mini([
      ["State", stateBadge],
      ["Since", o.ai ? esc(when(o.ai.since, now)) : "Unknown"], ["Last failure", o.ai && o.ai.state !== "ok" ? esc(when(o.ai.last_seen, now)) : "None"],
      ["Cause", o.ai?.note ? esc(o.ai.note.slice(0, 40)) : "None"],
      ["Alerted", o.ai?.last_alert_at ? esc(when(o.ai.last_alert_at, now)) : "Never"],
    ]), { span: 2 }) +
    creditCard(o.credit, now) +
    card("Recent Alerts", table(["When", "Kind", "Detail"], o.alerts.map((a) => [esc(when(a.at, now)), kind(a),
      `<span class="wrapc">${alertDetail(a)}</span>`]), "None in the last 7 days"),
      { span: 2, aside: `<form method="post" action="/admin/test-alert"><button class="btn primary" type="submit">Send test alert</button></form>` });
}

// ---- Audit log ---------------------------------------------------------------------------------- //

function auditTable(rows: AuditRow[], withTarget: boolean, now: number): string {
  return table(["When", "Who", "Action", ...(withTarget ? ["Account"] : []), "Detail", "Reason"], rows.map((r) => [
    esc(when(r.at, now)), esc(r.admin.split("@")[0]!), esc(ACTION_LABEL[r.action] ?? r.action),
    ...(withTarget ? [r.target ? `<a class="mono" href="${userHref(r.target)}">${esc(r.target.slice(5, 11))}</a>` : `<span class="muted">none</span>`] : []),
    esc(r.detail), `<span class="wrapc">${esc(r.reason)}</span>`]), "None yet");
}

export function auditPage(o: { rows: AuditRow[]; more: boolean; now: number;
                               counts: { total: number; plans: number; suspends: number; last: number | null } }): string {
  const last = o.rows[o.rows.length - 1];
  return title("Audit log") +
    kpi("Actions, 30 Days", num(o.counts.total), { tone: "a" }) +
    kpi("Plans Given", num(o.counts.plans), { tone: "b" }) +
    kpi("Suspensions", num(o.counts.suspends), { tone: "a" }) +
    kpi("Last Action", o.counts.last ? when(o.counts.last, o.now) : "None", { tone: "b" }) +
    card("Actions", auditTable(o.rows, true, o.now) +
      (o.more && last ? `<div class="pager"><a class="btn" href="/audit?before=${last.id}">Older</a></div>` : ""));
}

export const notFound = () => title("Not found") + `<p><a href="/">Overview</a></p>`;

// ---- Autofill stops (src/stoplog.ts) ------------------------------------------------------------ //

const STOP_WORDS: Record<string, string> = {
  asked_person: "Asked the person", stuck_loop: "Stuck in a loop", cost_cap: "Cost cap", captcha: "Captcha",
  sign_in_wall: "Sign-in wall", required_left_empty: "Required left empty", site_error: "Site error",
  closed_posting: "Closed posting", other: "Other", popup_stop: "Site pop-up",
};
const OUTCOME_WORDS: Record<string, string> = {
  ready_to_submit: "Ready to submit", next_page: "Next page is the person's", needs_person: "Needs the person", assessment: "Assessment",
  job_page: "Still on the job page", no_form: "No form", popup: "Site pop-up", sign_in: "Sign-in", captcha: "Captcha", email_step: "Email step",
  closed_posting: "Closed posting", already_applied: "Already applied", cost_cap: "Cost cap", submitted: "Submitted",
  handed_back: "Not filled here", stopped: "Stopped by the person", superseded: "A newer Autofill", page_gone: "Page left",
  stalled: "Page stopped answering", error: "Error", other: "Other",
};

/** Where Autofill and the agent stop: by type over 7 and 30 days, then every stop grouped by its
 * question (else its host), seen most first, with the newest example and the agent's reason. */
export function stopsPage(o: { types: Array<{ type: string; n7: number; n30: number }>; groups: StopGroup[];
                               hosts: Array<{ ats: string; host: string; n30: number }>; type: string; now: number;
                               writes: { today: number; peak: number }; runs?: RunOutcomes }): string {
  const t7 = o.types.reduce((a, t) => a + t.n7, 0), t30 = o.types.reduce((a, t) => a + t.n30, 0);
  const top = o.types[0];
  const typeRows = o.types.map((t) => [`<a href="/stops?type=${encodeURIComponent(t.type)}">${esc(STOP_WORDS[t.type] ?? t.type)}</a>`,
    num(t.n7), num(t.n30)]);
  const opts = (raw: string) => { try { return (JSON.parse(raw) as string[]).slice(0, 4).join(" | "); } catch { return ""; } };
  const groupRows = o.groups.map((g) => [
    esc(STOP_WORDS[g.type] ?? g.type),
    g.question ? esc(g.question) + (opts(g.options) ? `<div class="muted small">${esc(opts(g.options))}</div>` : "") : `<span class="muted">no question</span>`,
    esc([g.ats, g.host].filter(Boolean).join(", ")),
    `<b>${num(g.n30)}</b>` + (g.n7 ? `<span class="muted small"> (${num(g.n7)} in 7 days)</span>` : ""),
    esc(g.reason) || `<span class="muted">none</span>`,
    when(g.last, o.now)]);
  const hostRows = o.hosts.map((h) => [esc(h.ats || "careersite"), esc(h.host), num(h.n30)]);
  return title("Autofill stops") +
    kpi("Stops, 7 Days", num(t7), { tone: "a" }) +
    kpi("Stops, 30 Days", num(t30), { tone: "b" }) +
    kpi("Most Common", top ? (STOP_WORDS[top.type] ?? top.type) : "None", { tone: "a" }) +
    kpi("Rows Written Today", `${num(o.writes.today)}`, { tone: "b" }) +
    card("By type", table(["Type", "7 days", "30 days"], typeRows, "No stops yet."), { span: 2 }) +
    card("By hiring system", table(["System", "Host", "30 days"], hostRows, "No stops yet."), { span: 2 }) +
    card(o.type ? `Seen most: ${STOP_WORDS[o.type] ?? o.type}` : "Seen most",
      table(["Type", "Question", "Where", "Seen", "Reason", "Last"], groupRows, "No stops yet.") +
      (o.type ? `<div class="pager"><a class="btn" href="/stops">All types</a></div>` : ""), { span: 4 }) +
    (o.runs ? runsCards(o.runs) : "");
}

/** (2026-12-10) Autofill runs: how each run ended (its last part), the share that ended ready to
 * submit with nothing left, and the labels left empty most often. */
function runsCards(r: RunOutcomes): string {
  const rate = r.runs30 ? `${Math.round((r.complete30 / r.runs30) * 100)}%` : "None";
  const rows = r.outcomes.map((x) => [esc(OUTCOME_WORDS[x.outcome] ?? x.outcome), num(x.n7), num(x.n30)]);
  const left = r.topLeft.map((x) => [esc(x.label), num(x.n)]);
  return card(`Autofill runs, 30 days: ${num(r.runs30)}, ready with nothing left ${rate}`,
      table(["How it ended", "7 days", "30 days"], rows, "No runs yet."), { span: 2 }) +
    card("Left empty most", table(["Field", "Runs"], left, "Nothing left empty yet."), { span: 2 });
}
