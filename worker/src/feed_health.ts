// The job feed's health, for the admin only (2026-12-24).
//
// On 2026-12-22 the feed's publish guard refused every run for two days (one source, Workday, had
// aged out) and nobody was told: the admin page showed it only to someone who opened it. Now:
//
//   * the feed workflow writes one `feed_run` row per run to the SEARCH database
//     (migrations-search/0003_feed_run.sql, scripts/feed_run_record.py), refused and failed runs too;
//   * the hourly cron (src/index.ts scheduled) reads the newest rows here (checkFeed) and opens an
//     incident when the last run was refused or failed, nothing has published for NO_PUBLISH_HOURS,
//     a source is held, or the published list shrank two runs in a row;
//   * an open incident is ONE row in the broker database (migrations/0045_feed_alert.sql): the admin
//     Overview shows it at the top and in Notifications, ONE e-mail goes to the admin's own address
//     when it opens (FEED_ALERT_TO, else the first of ADMIN_EMAILS; through the usual sender,
//     src/mailer.ts, inside the day's e-mail limit), and the admin log gets one row when it opens
//     and one when it closes. A good publish closes it.
//
// Nothing here is ever shown to a customer.

import type { Env } from "./env";
import { countSend, mailerFrom } from "./mailer";
import { mailDailyLimit } from "./mail_budget";

/** Hours with no published list before the admin is alerted (the workflow runs every 3 hours). */
export const NO_PUBLISH_HOURS = 8;
export const ADMIN_HOST_DEFAULT = "admin.sponsorjobs.ai";

export interface FeedRun {
  run_id: string; attempt: number; started_at: string | null; finished_at: string; result: string; published: number;
  built_total: number | null; built_sponsor: number | null; published_total: number | null; published_sponsor: number | null;
  previous_total: number | null; previous_sponsor: number | null; inflow: number | null; inflow_db: number | null;
  outflow: number | null; outflow_aged: number | null; outflow_not_listed: number | null; outflow_unexplained: number | null;
  pruned_stale: number | null; pruned_unlisted: number | null; held_rows: number | null; sources: string | null;
  funnel: string | null; newest_at: string | null; fresh_7d_pct: number | null; median_age_days: number | null;
  guard_result: string | null; guard_message: string | null; override_reason: string | null; failed_step: string | null;
  run_url: string | null;
}
export const FEED_RUN_COLUMNS = "run_id, attempt, started_at, finished_at, result, published, built_total, built_sponsor, " +
  "published_total, published_sponsor, previous_total, previous_sponsor, inflow, inflow_db, outflow, outflow_aged, " +
  "outflow_not_listed, outflow_unexplained, pruned_stale, pruned_unlisted, held_rows, sources, funnel, newest_at, " +
  "fresh_7d_pct, median_age_days, guard_result, guard_message, override_reason, failed_step, run_url";

export interface SourceReport { prev?: number; built?: number; published?: number; added?: number; removed?: number;
  aged_out?: number; not_listed?: number; unexplained?: number; status?: string; note?: string }

/** Unix seconds of an ISO time, or 0. */
export const isoSeconds = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
};

/** The per-source report of a run ({} when it has none or it is unreadable). */
export function sourcesOf(r: Pick<FeedRun, "sources"> | null | undefined): Record<string, SourceReport> {
  if (!r?.sources) return {};
  try {
    const v = JSON.parse(r.sources) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, SourceReport> : {};
  } catch { return {}; }
}

/** The newest runs (newest first) since `sinceIso` when given, at most `limit`; null when the
 * search database is not bound or the table is missing (migration 0003 not applied). */
export async function feedRuns(env: Env, o: { limit?: number; sinceIso?: string } = {}): Promise<FeedRun[] | null> {
  const db = env.SEARCH_DB;
  if (!db) return null;
  try {
    const where = o.sinceIso ? " WHERE finished_at >= ?" : "";
    const stmt = db.prepare(`SELECT ${FEED_RUN_COLUMNS} FROM feed_run${where} ORDER BY finished_at DESC, attempt DESC LIMIT ?`);
    const res = await (o.sinceIso ? stmt.bind(o.sinceIso, o.limit ?? 400) : stmt.bind(o.limit ?? 12)).all<FeedRun>();
    return res.results;
  } catch {
    return null;
  }
}

export type FeedProblemKind = "refused" | "failed" | "stale" | "held" | "shrink";
export interface FeedProblem { kind: FeedProblemKind; level: "bad" | "warn"; text: string }

const n = (v: number | null | undefined) => Math.round(Number(v ?? 0)).toLocaleString("en-US");
const hoursAgo = (s: number, now: number) => Math.max(0, Math.floor((now - s) / 3600));

/** What is wrong with the feed now, judged on its newest runs (newest first). Empty = all well. */
export function feedProblems(runs: FeedRun[], now: number): FeedProblem[] {
  const out: FeedProblem[] = [];
  const last = runs[0];
  if (!last) return out;
  if (last.result === "refused") {
    out.push({ kind: "refused", level: "bad", text: "The last feed run was refused, so nothing was published" +
      (last.guard_message ? `: ${last.guard_message.slice(0, 160)}` : "") });
  } else if (last.result === "failed") {
    out.push({ kind: "failed", level: "bad", text: `The last feed run failed${last.failed_step ? ` at "${last.failed_step}"` : ""}` });
  }
  const good = runs.find((r) => r.published === 1);
  const goodAt = good ? isoSeconds(good.finished_at) : 0;
  const oldest = isoSeconds(runs[runs.length - 1]!.finished_at);
  if (good && now - goodAt > NO_PUBLISH_HOURS * 3600) {
    out.push({ kind: "stale", level: "bad", text: `No new job list published for ${hoursAgo(goodAt, now)} hours` });
  } else if (!good && now - oldest > NO_PUBLISH_HOURS * 3600) {
    out.push({ kind: "stale", level: "bad", text: `No job list published in the last ${runs.length} runs (${hoursAgo(oldest, now)} hours)` });
  }
  if (good === last) {
    const held = Object.entries(sourcesOf(last)).filter(([, s]) => s.status === "held").map(([k]) => k).sort();
    if (held.length) {
      out.push({ kind: "held", level: "warn", text: `Held from the last list: ${held.join(", ")} (fell more than 20% with no reason)` });
    }
  }
  const pub = runs.filter((r) => r.published === 1 && r.published_total !== null).slice(0, 3);
  if (pub.length === 3 && pub[0]!.published_total! < pub[1]!.published_total! && pub[1]!.published_total! < pub[2]!.published_total!) {
    out.push({ kind: "shrink", level: "warn", text: `The job list shrank two runs in a row: ${n(pub[2]!.published_total)}, ` +
      `${n(pub[1]!.published_total)}, then ${n(pub[0]!.published_total)}` });
  }
  return out;
}

export interface FeedAlert { active: number; since: number | null; kinds: string; detail: string; run_id: string | null;
  mailed_at: number | null; mail_note: string; updated_at: number | null; cleared_at: number | null }

export async function feedAlert(db: D1Database): Promise<FeedAlert | null> {
  try {
    return await db.prepare("SELECT active, since, kinds, detail, run_id, mailed_at, mail_note, updated_at, cleared_at FROM feed_alert WHERE key = 'feed'")
      .first<FeedAlert>();
  } catch {
    return null;                       // migration 0045 not applied yet
  }
}

/** The open incident's problems, for the dashboard ([] when none is open). */
export function alertProblems(a: FeedAlert | null | undefined): FeedProblem[] {
  if (!a?.active) return [];
  try {
    const v = JSON.parse(a.detail) as FeedProblem[];
    return Array.isArray(v) ? v.filter((p) => p && typeof p.text === "string") : [];
  } catch { return []; }
}

/** Who gets the incident's e-mail: FEED_ALERT_TO, else the first admin in ADMIN_EMAILS. Never anyone else. */
export function feedAlertTo(env: Env): string {
  const set = (env.FEED_ALERT_TO ?? "").trim();
  if (set) return set;
  return (env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim()).find((s) => s.includes("@")) ?? "";
}

export function alertMail(problems: FeedProblem[], since: number, adminHost: string): { subject: string; text: string } {
  const first = problems[0]?.text ?? "The job feed needs a look";
  return {
    subject: `Job feed: ${first.length > 90 ? `${first.slice(0, 87)}...` : first}`,
    text: "The SponsorJobs job feed needs a look.\n\n" + problems.map((p) => `- ${p.text}`).join("\n") +
      `\n\nSince: ${new Date(since * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")}\n` +
      "The app keeps the last published job list until a run publishes again.\n" +
      `Run history and Publish anyway: https://${adminHost}/feed\n\n` +
      "This is the only e-mail for this problem. The admin Overview shows it until a good publish clears it.\n",
  };
}

async function logAlert(env: Env, now: number, action: "feed_alert" | "feed_ok", text: string): Promise<void> {
  try {
    await env.DB.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?1, 'system', ?2, '', ?3, '')")
      .bind(now, action, text.slice(0, 600)).run();
  } catch (err) {
    console.error("feed alert log failed:", err instanceof Error ? err.message : err);
  }
}

/** Send the incident's one e-mail. "sent", or why not (then the next hourly check tries again). */
async function sendAlertMail(env: Env, now: number, problems: FeedProblem[], since: number): Promise<string> {
  const to = feedAlertTo(env);
  if (!to) return "no admin address (set ADMIN_EMAILS or FEED_ALERT_TO)";
  const mailer = mailerFrom(env);
  if (!mailer) return "e-mail is not configured";
  // Inside the day's e-mail limit (the admin's setting on the Health page): never the e-mail that
  // tips the plan over, so sign-in codes keep going out.
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  const used = await env.DB.prepare("SELECT MAX(n, team_n) AS used FROM email_sends WHERE day = ?").bind(day)
    .first<{ used: number }>().catch(() => null);
  const limit = await mailDailyLimit(env);
  if (Number(used?.used ?? 0) >= limit) return `today's e-mail limit (${limit}) is used up`;
  const m = alertMail(problems, since, (env.ADMIN_HOST || ADMIN_HOST_DEFAULT).toLowerCase());
  try {
    const usage = await mailer.send({ to, subject: m.subject, text: m.text });
    await countSend(env, now, usage);
    return "sent";
  } catch (err) {
    return `not sent: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`;
  }
}

/** The hourly feed check (src/index.ts scheduled). Returns what it did, for the log. */
export async function checkFeed(env: Env, now: number): Promise<string> {
  const runs = await feedRuns(env, { limit: 12 });
  if (runs === null) return "no feed run history (search database or migration 0003 missing)";
  if (!runs.length) return "no feed runs recorded yet";
  const problems = feedProblems(runs, now);
  const before = await feedAlert(env.DB);
  const detail = JSON.stringify(problems);
  const kinds = problems.map((p) => p.kind).join(",");
  const runId = runs[0]!.run_id;
  if (!problems.length) {
    if (!before?.active) return "feed ok";
    const closed = await env.DB.prepare("UPDATE feed_alert SET active = 0, cleared_at = ?1, updated_at = ?1, run_id = ?2 " +
      "WHERE key = 'feed' AND active = 1 RETURNING since").bind(now, runId).first<{ since: number }>();
    if (closed) {
      const hours = Math.max(1, Math.round((now - Number(closed.since)) / 3600));
      await logAlert(env, now, "feed_ok", `The job feed is publishing again (problem open ${hours} h, since ` +
        `${new Date(Number(closed.since) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC).`);
    }
    return "feed ok again: incident closed";
  }
  // Open (only the call whose upsert flips it gets the row back) or refresh the incident.
  const opened = await env.DB.prepare(
    "INSERT INTO feed_alert(key, active, since, kinds, detail, run_id, mailed_at, mail_note, updated_at) " +
    "VALUES('feed', 1, ?1, ?2, ?3, ?4, NULL, '', ?1) ON CONFLICT(key) DO UPDATE SET active = 1, since = ?1, kinds = ?2, " +
    "detail = ?3, run_id = ?4, mailed_at = NULL, mail_note = '', updated_at = ?1 WHERE feed_alert.active = 0 RETURNING key")
    .bind(now, kinds, detail, runId).first();
  if (opened) await logAlert(env, now, "feed_alert", problems.map((p) => p.text).join("\n"));
  else {
    await env.DB.prepare("UPDATE feed_alert SET kinds = ?1, detail = ?2, run_id = ?3, updated_at = ?4 WHERE key = 'feed'")
      .bind(kinds, detail, runId, now).run();
  }
  // The incident's one e-mail: claimed first, so a parallel check never sends a second.
  const claim = await env.DB.prepare("UPDATE feed_alert SET mailed_at = ?1 WHERE key = 'feed' AND active = 1 AND mailed_at IS NULL RETURNING since")
    .bind(now).first<{ since: number }>();
  if (!claim) return `feed incident open (${kinds}); already e-mailed`;
  const sent = await sendAlertMail(env, now, problems, Number(claim.since));
  if (sent !== "sent") {
    await env.DB.prepare("UPDATE feed_alert SET mailed_at = NULL, mail_note = ?1 WHERE key = 'feed'").bind(sent).run();
    console.error(`feed alert e-mail ${sent}`);
  } else {
    await env.DB.prepare("UPDATE feed_alert SET mail_note = '' WHERE key = 'feed'").run();
  }
  return `feed incident ${opened ? "opened" : "open"} (${kinds}); e-mail ${sent}`;
}

// ---- the admin Job list page (2026-12-24) ------------------------------------------------------- //

/** The job-count goal the Job list page measures progress against. */
export const FEED_GOAL = 500_000;
const DAY = 86_400;

export interface FeedDay { day: string; live: number | null; sponsor: number | null; inflow: number; outflow: number;
  refused: number; failed: number; sources: Record<string, number> }
export interface FeedHistory {
  live: number | null; sponsor: number | null;
  liveVsDay: number | null; liveVs7d: number | null; sponsorVsDay: number | null; sponsorVs7d: number | null;
  in24: number; out24: number; out24Aged: number; out24Unlisted: number;
  netPerDay: number | null; growthPct: number | null;
  fresh7d: number | null; medianAge: number | null; newestAt: number;
  lastGood: FeedRun | null; recent: FeedRun[];
  sources: Array<{ name: string; count: number; status: string; note: string }>; healthy: number;
  goal: number; goalPct: number; goalAt: number | null;
  days: FeedDay[]; topSources: string[];
}

const at = (r: FeedRun) => isoSeconds(r.finished_at);
const utcDay = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

/** Everything the Job list page shows, from the runs of the last 30 days (newest first). `live`
 * and `sponsorLive` are the published manifest's counts when it could be read (what is live now). */
export function feedHistory(runs: FeedRun[], now: number, o: { live?: number | null; days?: number } = {}): FeedHistory {
  const pub = runs.filter((r) => r.published === 1 && r.published_total !== null);
  const lastGood = pub[0] ?? null;
  const live = o.live ?? lastGood?.published_total ?? null;
  const sponsor = lastGood?.published_sponsor ?? null;
  // The list that was live at a moment: the newest publish at or before it.
  const liveAt = (t: number) => pub.find((r) => at(r) <= t) ?? null;
  const diff = (a: number | null, r: FeedRun | null, k: "published_total" | "published_sponsor") =>
    a !== null && r && r[k] !== null ? a - r[k]! : null;
  const day1 = liveAt(now - DAY), day7 = liveAt(now - 7 * DAY);
  const last24 = pub.filter((r) => at(r) > now - DAY);
  const sum = (rs: FeedRun[], k: keyof FeedRun) => rs.reduce((a, r) => a + Number(r[k] ?? 0), 0);

  // Net change per day over (up to) the last 7 days of publishes; at least a day apart to mean anything.
  const base = day7 ?? pub[pub.length - 1] ?? null;
  // Measured up to now, not to the last publish: days with nothing published count as no growth.
  const span = base && lastGood ? (now - at(base)) / DAY : 0;
  const netPerDay = base && lastGood && span >= 1 ? (lastGood.published_total! - base.published_total!) / span : null;
  const growthPct = netPerDay !== null && base?.published_total ? (100 * netPerDay) / base.published_total : null;

  const withSources = runs.find((r) => r.sources) ?? null;
  const sources = Object.entries(sourcesOf(withSources)).map(([name, s]) => ({
    name, count: Number(s.published ?? s.built ?? 0), status: s.status ?? "ok", note: s.note ?? "" }))
    .sort((a, b) => b.count - a.count);
  const healthy = sources.filter((s) => s.status !== "held" && s.count > 0).length;

  // No date while the list is stuck: with nothing published for a day, the 7-day trend is not
  // growth that is still happening, so the page says "Not on track" (Kofi, 2026-12-24).
  const stuck = !lastGood || now - at(lastGood) > DAY;
  const goalAt = live !== null && live >= FEED_GOAL ? now : stuck ? null
    : live !== null && netPerDay !== null && netPerDay > 0
    ? Math.round(now + ((FEED_GOAL - live) / netPerDay) * DAY) : null;

  // One point a day, oldest first: the list live at the end of the day (carried over a day with no
  // publish), what came in and went out, refused and failed runs, and each source's count.
  const n = o.days ?? 30;
  const first = runs.length ? Math.max(at(runs[runs.length - 1]!), now - (n - 1) * DAY) : now;
  const days: FeedDay[] = [];
  let carry: FeedRun | null = liveAt(first - DAY);
  for (let t = Math.floor(first / DAY) * DAY; t <= now; t += DAY) {
    const d = utcDay(t);
    const today = runs.filter((r) => utcDay(at(r)) === d);
    const pubToday = today.filter((r) => r.published === 1 && r.published_total !== null);
    if (pubToday[0]) carry = pubToday[0];
    const src = sourcesOf(carry);
    days.push({ day: d, live: carry?.published_total ?? null, sponsor: carry?.published_sponsor ?? null,
      inflow: sum(pubToday, "inflow"), outflow: sum(pubToday, "outflow"),
      refused: today.filter((r) => r.result === "refused").length, failed: today.filter((r) => r.result === "failed").length,
      sources: Object.fromEntries(Object.entries(src).map(([k, s]) => [k, Number(s.published ?? s.built ?? 0)])) });
  }
  // The chart's sources: the biggest in the last published list (a held source still shows there).
  const topSources = Object.entries(sourcesOf(lastGood)).map(([k, s]) => [k, Number(s.published ?? s.built ?? 0)] as const)
    .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);

  return {
    live, sponsor,
    liveVsDay: diff(live, day1, "published_total"), liveVs7d: diff(live, day7, "published_total"),
    sponsorVsDay: diff(sponsor, day1, "published_sponsor"), sponsorVs7d: diff(sponsor, day7, "published_sponsor"),
    in24: sum(last24, "inflow"), out24: sum(last24, "outflow"),
    out24Aged: sum(last24, "outflow_aged"), out24Unlisted: sum(last24, "outflow_not_listed"),
    netPerDay, growthPct,
    fresh7d: lastGood?.fresh_7d_pct ?? null, medianAge: lastGood?.median_age_days ?? null, newestAt: isoSeconds(lastGood?.newest_at),
    lastGood, recent: runs.slice(0, 8), sources, healthy,
    goal: FEED_GOAL, goalPct: live !== null ? Math.min(100, (100 * live) / FEED_GOAL) : 0, goalAt,
    days, topSources,
  };
}
