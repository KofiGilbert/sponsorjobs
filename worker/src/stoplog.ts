// Where Autofill and the apply agent stop (2026-11-26, the app's autoapply/stoplog.py): the app sends
// small batches of events to POST /v1/autofill/events, the admin's "Autofill stops" page groups them
// so a stop seen many times is fixed in the brain in general, not one site at a time.
//
// Where and why, never who. The app keeps only public words; this side keeps only the listed
// fields, cuts every text, and takes out anything that looks like an email address, a link or a
// long digit run, whatever arrives. Capped: 50 events a request, 300 rows an account a UTC day (each
// row's INSERT checks the count), and 20,000 rows a UTC day from everyone together, so the free plan's
// 100,000 rows written a day stay safe; kept 90 days.
//
// (2026-12-10, migration 0028) Run logging: every event of one Autofill run carries the same run_id
// (random, made by the app, never linked to the person), and three types join the stops:
// run_finished (one a run end: outcome, pages, filled, the labels left empty), finish_decision
// (whether the agent was sent in after the fast fill, and why) and popup_stop (a stop). The two run
// types count against the same caps (a run is about 2 rows plus its stops) and stay off the stop
// counts below; runOutcomes reads them.

import { takeDaily } from "./limits";

export const EVENT_TYPES = ["asked_person", "stuck_loop", "cost_cap", "captcha", "sign_in_wall", "required_left_empty",
  "site_error", "closed_posting", "other", "popup_stop", "run_finished", "finish_decision"] as const;
/** The types that are not a stop (kept off the stop counts and groups). */
export const RUN_TYPES = ["run_finished", "finish_decision"] as const;
const NOT_RUN = "type NOT IN ('run_finished', 'finish_decision')";
// the same lists as autoapply/stoplog.py
export const OUTCOMES = ["ready_to_submit", "next_page", "needs_person", "assessment", "job_page", "no_form", "popup", "sign_in", "captcha",
  "email_step", "closed_posting", "already_applied", "cost_cap", "submitted", "handed_back", "stopped", "superseded", "page_gone",
  "stalled", "error", "other"] as const;
export const DECISIONS = ["sent", "skipped", "refused"] as const;
const FINISH_WHYS = ["job-page", "empty", "invalid", "pages", "handed", "review", ""];
const REFUSALS = ["paid_only", "used_up", "no_answer", ""];
export const MAX_LEFT = 20;
export const MAX_LABEL = 120;
// the app's random run id (letters): never a number that could be a phone or an ID
const RUN_ID = /^(?=.*[A-Za-z])(?!.*\d{7})[A-Za-z0-9_-]{6,40}$/;
export const PAGE_KINDS = ["job_page", "form", "review", "sign_in", "other"] as const;
export const MAX_BATCH = 50;
export const DAILY_CAP = 300;
export const GLOBAL_DAILY_CAP = 20_000;     // rows a UTC day from all accounts together
export const KEEP_DAYS = 90;
export const PRUNE_EVERY = 50;        // about one request in this many prunes rows past KEEP_DAYS

const EMAIL = /[\w.%+-]+@[\w-]+(\.[\w-]+)+/g;
const URL_RE = /https?:\/\/\S+|www\.\S+/gi;
const DIGITS = /\+?\(?\d[\d\s().-]{5,}\d/g;

/** A text as it may be stored: whitespace folded, no email, link or long digit run, cut to `max`. */
export function clean(v: unknown, max: number): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().replace(EMAIL, "[x]").replace(URL_RE, "[link]").replace(DIGITS, "[x]")
    .slice(0, max).trim();
}

/** The question's grouping key: lowercased, digits and punctuation folded, at most 120 chars. */
export function qnorm(q: string): string {
  return String(q || "").toLowerCase().replace(/\[x\]|\d+/g, " ").replace(/[^\p{L}\s]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

export interface StopEvent {
  type: string; ats: string; host: string; page_kind: string; question: string; qnorm: string; options: string[];
  reason: string; steps: number; cost: number; version: string;
  run_id: string; outcome: string; pages: number; filled: number; left: string[]; detail: Record<string, unknown>;
}

// (2026-12-10) a run's "What I did" lines and what the site showed after each forward press, cleaned
export const MAX_DID = 30;
export const MAX_REPLIES = 12;
const SITE_REPLIES = ["code", "error", "changed", "nothing"] as const;
function didOf(v: unknown): string[] {
  const out: string[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    const t = typeof x === "string" ? clean(x, 160) : "";
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= MAX_DID) break;
  }
  return out;
}
function repliesOf(v: unknown): { button: string; saw: string; text: string; page: number }[] {
  const out: { button: string; saw: string; text: string; page: number }[] = [];
  for (const y of Array.isArray(v) ? v : []) {
    const o = (y && typeof y === "object" ? y : {}) as Record<string, unknown>;
    if (!(SITE_REPLIES as readonly string[]).includes(String(o.saw ?? ""))) continue;
    out.push({ button: clean(o.button, 40), saw: String(o.saw), text: clean(o.text, 160), page: int(o.page, 99) });
    if (out.length >= MAX_REPLIES) break;
  }
  return out;
}
const int = (v: unknown, top: number) => Math.max(0, Math.min(top, Math.trunc(Number(v) || 0)));
const pick = (v: unknown, list: readonly string[], dflt: string) => (list.includes(String(v ?? "")) ? String(v ?? "") : dflt);

/** One event as stored, or null when it is not one (an unknown type). Every other field is dropped. */
export function sanitize(raw: unknown): StopEvent | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const type = String(r.type ?? "");
  if (!(EVENT_TYPES as readonly string[]).includes(type)) return null;
  const pk = String(r.page_kind ?? "other");
  const question = clean(r.question, 200);
  const steps = Math.max(0, Math.min(999, Math.trunc(Number(r.steps) || 0)));
  const cost = Math.max(0, Math.min(99, Number(r.cost) || 0));
  const rid = typeof r.run_id === "string" ? r.run_id : "";
  const d = (r.detail && typeof r.detail === "object" && !Array.isArray(r.detail) ? r.detail : {}) as Record<string, unknown>;
  let run = { outcome: "", pages: 0, filled: 0, left: [] as string[], detail: {} as Record<string, unknown> };
  if (type === "run_finished") {
    run = { outcome: pick(r.outcome, OUTCOMES, "other"), pages: int(r.pages, 99), filled: int(r.filled, 999),
            left: (Array.isArray(r.left) ? r.left : []).filter((x) => typeof x === "string").map((x) => clean(x, MAX_LABEL)).filter(Boolean).slice(0, MAX_LEFT),
            detail: { part: Math.max(1, int(d.part, 99)), agent: pick(d.agent, [...DECISIONS, ""], ""),
                      did: didOf(d.did), replies: repliesOf(d.replies) } };
  } else if (type === "finish_decision") {
    run.outcome = pick(r.outcome, DECISIONS, "skipped");
    run.detail = { why: pick(d.why, FINISH_WHYS, ""), refused: pick(d.refused, REFUSALS, ""), left: int(d.left, 999),
                   handed: int(d.handed, 999), invalid: int(d.invalid, 999), next: d.next === true, modal: d.modal === true };
  }
  return {
    type, ats: clean(r.ats, 32).toLowerCase(), host: clean(r.host, 120).toLowerCase(),
    page_kind: (PAGE_KINDS as readonly string[]).includes(pk) ? pk : "other",
    question, qnorm: qnorm(question),
    options: (Array.isArray(r.options) ? r.options : []).slice(0, 8).map((o) => clean(o, 60)).filter(Boolean),
    reason: clean(r.reason, 160), steps, cost: Math.round(cost * 10_000) / 10_000, version: clean(r.version, 24),
    run_id: RUN_ID.test(rid) ? rid : "", ...run,
  };
}

/** Store a batch for one account. Returns how many were kept and how many the daily cap turned away. */
export async function storeEvents(db: D1Database, account: string, raw: unknown[], nowS: number, day: string,
                                  rand: () => number = Math.random): Promise<{ kept: number; capped: number; dropped: number }> {
  const events = raw.slice(0, MAX_BATCH).map(sanitize).filter((e): e is StopEvent => e !== null);
  const dropped = Math.min(raw.length, MAX_BATCH) - events.length;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM autofill_events WHERE account = ? AND day = ?").bind(account, day).first<{ n: number }>();
  const room = Math.max(0, DAILY_CAP - (row?.n ?? 0));
  let take = events.slice(0, room);
  // The day's budget for everyone: a batch that would pass it is not stored at all.
  if (take.length && !(await takeDaily(db, "stoplog:*", nowS, GLOBAL_DAILY_CAP, take.length))) take = [];
  // Each row's INSERT checks the day's count itself, so parallel batches cannot pass DAILY_CAP
  // together (a batch runs as one transaction, and D1 runs one at a time).
  const stmts = take.map((e) => db.prepare(
    "INSERT INTO autofill_events(account, at, day, type, ats, host, page_kind, question, qnorm, options, reason, steps, cost, version, " +
    "run_id, outcome, pages, filled, left_labels, detail) " +
    "SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?16, ?17, ?18, ?19, ?20, ?21 " +
    "WHERE (SELECT COUNT(*) FROM autofill_events WHERE account = ?1 AND day = ?3) < ?15")
    .bind(account, nowS, day, e.type, e.ats, e.host, e.page_kind, e.question, e.qnorm, JSON.stringify(e.options), e.reason,
          e.steps, e.cost, e.version, DAILY_CAP, e.run_id, e.outcome, e.pages, e.filled, JSON.stringify(e.left), JSON.stringify(e.detail)));
  const inserts = stmts.length;
  if (rand() < 1 / PRUNE_EVERY) stmts.push(db.prepare("DELETE FROM autofill_events WHERE at < ?").bind(nowS - KEEP_DAYS * 86_400));
  let kept = 0;
  if (stmts.length) {
    const res = await db.batch(stmts);
    for (let i = 0; i < inserts; i++) kept += res[i]!.meta.changes ?? 0;
  }
  return { kept, capped: events.length - kept, dropped };
}

// ---- the admin page's numbers ----------------------------------------------------------------- //

export interface StopGroup { type: string; qnorm: string; question: string; ats: string; host: string; n7: number; n30: number;
  last: number; reason: string; options: string }

/** Counts by type over 7 and 30 days. */
export async function stopTypes(db: D1Database, nowS: number): Promise<Array<{ type: string; n7: number; n30: number }>> {
  const r = await db.prepare(
    "SELECT type, SUM(CASE WHEN at >= ?1 THEN 1 ELSE 0 END) AS n7, COUNT(*) AS n30 FROM autofill_events WHERE at >= ?2 " +
    `AND ${NOT_RUN} GROUP BY type ORDER BY n30 DESC`).bind(nowS - 7 * 86_400, nowS - 30 * 86_400).all<{ type: string; n7: number; n30: number }>();
  return r.results;
}

/** The stops grouped by type and question (else by host when there is no question), seen most
 * first, each with its newest example (question, choices, reason, host). */
export async function stopGroups(db: D1Database, nowS: number, o: { type?: string; limit?: number } = {}): Promise<StopGroup[]> {
  const lim = Math.max(1, Math.min(200, o.limit ?? 60));
  const where = o.type ? " AND type = ?3" : "";
  const st = db.prepare(
    "SELECT type, CASE WHEN qnorm != '' THEN qnorm ELSE 'host:' || host END AS gkey, MAX(id) AS last_id, MAX(at) AS last, " +
    "SUM(CASE WHEN at >= ?1 THEN 1 ELSE 0 END) AS n7, COUNT(*) AS n30 " +
    `FROM autofill_events WHERE at >= ?2 AND ${NOT_RUN}${where} GROUP BY type, gkey ORDER BY n30 DESC, last DESC LIMIT ${lim}`);
  const g = await (o.type ? st.bind(nowS - 7 * 86_400, nowS - 30 * 86_400, o.type) : st.bind(nowS - 7 * 86_400, nowS - 30 * 86_400))
    .all<{ type: string; gkey: string; last_id: number; last: number; n7: number; n30: number }>();
  if (!g.results.length) return [];
  const ids = g.results.map((x) => x.last_id);
  const ex = await db.prepare(`SELECT id, question, qnorm, options, reason, ats, host FROM autofill_events WHERE id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids).all<{ id: number; question: string; qnorm: string; options: string; reason: string; ats: string; host: string }>();
  const by = new Map(ex.results.map((r) => [r.id, r]));
  return g.results.map((x) => {
    const r = by.get(x.last_id);
    return { type: x.type, qnorm: r?.qnorm ?? "", question: r?.question ?? "", ats: r?.ats ?? "", host: r?.host ?? "",
             n7: x.n7, n30: x.n30, last: x.last, reason: r?.reason ?? "", options: r?.options ?? "[]" };
  });
}

/** Counts by hiring system over 30 days. */
export async function stopHosts(db: D1Database, nowS: number): Promise<Array<{ ats: string; host: string; n30: number }>> {
  const r = await db.prepare(`SELECT ats, host, COUNT(*) AS n30 FROM autofill_events WHERE at >= ? AND ${NOT_RUN} GROUP BY ats, host ORDER BY n30 DESC LIMIT 20`)
    .bind(nowS - 30 * 86_400).all<{ ats: string; host: string; n30: number }>();
  return r.results;
}

/** Rows written today and the most on one day of the last 7 (the free plan card's own line). */
export async function stopWrites(db: D1Database, today: string, since: string): Promise<{ today: number; peak: number }> {
  const r = await db.prepare("SELECT day, COUNT(*) AS n FROM autofill_events WHERE day >= ? GROUP BY day").bind(since).all<{ day: string; n: number }>();
  const t = r.results.find((x) => x.day === today)?.n ?? 0;
  return { today: t, peak: Math.max(0, ...r.results.map((x) => x.n)) };
}

export interface RunOutcomes { outcomes: Array<{ outcome: string; n7: number; n30: number }>; runs30: number; complete30: number;
  topLeft: Array<{ label: string; n: number }> }

// each run's last run_finished (a run the app went on filling after the person's Next has several)
const LAST_PARTS = "SELECT MAX(id) FROM autofill_events WHERE type = 'run_finished' AND at >= ?2 " +
  "GROUP BY CASE WHEN run_id != '' THEN run_id ELSE 'row:' || id END";

/** Autofill runs over 7 and 30 days, by how each run ended (its last part), how many of the 30 days'
 * ended ready to submit with no field left empty, and the labels left empty most often. */
export async function runOutcomes(db: D1Database, nowS: number): Promise<RunOutcomes> {
  const o = await db.prepare(
    "SELECT outcome, SUM(CASE WHEN at >= ?1 THEN 1 ELSE 0 END) AS n7, COUNT(*) AS n30, " +
    "SUM(CASE WHEN outcome = 'ready_to_submit' AND left_labels = '[]' THEN 1 ELSE 0 END) AS done " +
    `FROM autofill_events WHERE id IN (${LAST_PARTS}) GROUP BY outcome ORDER BY n30 DESC`)
    .bind(nowS - 7 * 86_400, nowS - 30 * 86_400).all<{ outcome: string; n7: number; n30: number; done: number }>();
  const l = await db.prepare(
    "SELECT j.value AS label, COUNT(*) AS n FROM autofill_events AS e, json_each(e.left_labels) AS j " +
    "WHERE e.type = 'run_finished' AND e.at >= ? GROUP BY j.value ORDER BY n DESC LIMIT 15").bind(nowS - 30 * 86_400)
    .all<{ label: string; n: number }>();
  return { outcomes: o.results.map((x) => ({ outcome: x.outcome, n7: x.n7, n30: x.n30 })), runs30: o.results.reduce((a, x) => a + x.n30, 0),
           complete30: o.results.reduce((a, x) => a + (x.done || 0), 0), topLeft: l.results };
}
