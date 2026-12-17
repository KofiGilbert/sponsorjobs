// Was Maud's help answer helpful? (2026-12-17, Part 3 of the Annalisa port). Migration 0033.
//
// Industry pattern: Intercom Fin's "That helped" and the gap reports Zendesk and Intercom give their
// support teams. Under each help answer the app shows a thumbs up and a thumbs down; it also reports,
// with no click, an answer Maud handed off because no help article had it.
//
// The app's route (the account's bearer token, the same auth as the help answers themselves):
//   POST /help/feedback  {rating: "up" | "down" | "no_answer", question?, answer?, sources?, model?}
//
// What is kept, and nothing more:
//   up         a count on the Chicago day (help_daily.up). No words.
//   down       a count, and one help_gaps row: the question, Maud's answer, the articles used, the model.
//   no_answer  the same as down, counted apart.
// help_gaps never holds the account id. At most FEEDBACK_DAILY_CAP reports an account a Chicago day
// are kept (counted on its help_usage row); past it the answer is still 200 ok and nothing is stored.
// Rows older than GAP_KEEP_DAYS are deleted whenever a new one is written.
//
// The dashboard's "Help answers" tab on the Support page (src/admin_support.ts) reads helpStats and
// gapGroups, and "Mark fixed" is markFixed (logged to admin_actions like the other Support actions).

import { identify } from "./accounts";
import type { Env } from "./env";
import { chicagoDayOf } from "./metering";

export const FEEDBACK_DAILY_CAP = 40;
export const GAP_KEEP_DAYS = 90;
export const MAX_GAP_QUESTION = 500;
export const MAX_GAP_ANSWER = 1000;
export const MAX_SOURCES = 10;
export const RATINGS = ["up", "down", "no_answer"] as const;
export type Rating = (typeof RATINGS)[number];

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Plain text on one line: control characters out, spaces folded, trimmed, capped. */
const line = (v: unknown, max: number): string => {
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max).trimEnd() : s;
};

/** The article ids Maud used: short slugs only, once each, at most MAX_SOURCES. */
export function cleanSources(v: unknown): string[] {
  const out: string[] = [];
  for (const s of Array.isArray(v) ? v : []) {
    const id = String(s ?? "").trim().toLowerCase();
    if (/^[a-z0-9][a-z0-9-]{0,59}$/.test(id) && !out.includes(id)) out.push(id);
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

/** The same question asked twice reads the same: lower case, no punctuation, single spaces. */
export function normQuestion(q: string): string {
  return String(q ?? "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

/** Count one report for this account today unless FEEDBACK_DAILY_CAP are already counted (one
 * guarded statement). True when this one may be stored. */
async function takeFeedback(db: D1Database, user: string, day: string): Promise<boolean> {
  const row = await db.prepare(
    "INSERT INTO help_usage(user, day, n, feedback) VALUES(?, ?, 0, 1) " +
    "ON CONFLICT(user, day) DO UPDATE SET feedback = feedback + 1 WHERE feedback < ? RETURNING feedback")
    .bind(user, day, FEEDBACK_DAILY_CAP).first<{ feedback: number }>();
  return !!row;
}

export async function helpFeedback(req: Request, env: Env, nowMs: number): Promise<Response> {
  const user = await identify(req, env);
  if (!user) return json({ error: "no user" }, 401);
  const b = await body(req);
  const rating = String(b.rating ?? "").trim().toLowerCase() as Rating;
  if (!(RATINGS as readonly string[]).includes(rating)) return json({ error: "rating is up, down or no_answer" }, 400);
  const now = Math.floor(nowMs / 1000);
  const day = chicagoDayOf(nowMs);
  if (!(await takeFeedback(env.DB, user, day))) return json({ ok: true, stored: false });
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(`INSERT INTO help_daily(day, ${rating}) VALUES(?, 1) ON CONFLICT(day) DO UPDATE SET ${rating} = ${rating} + 1`).bind(day),
  ];
  if (rating !== "up") {
    stmts.push(
      env.DB.prepare("INSERT INTO help_gaps(day, created_at, kind, question, answer, sources, model) VALUES(?, ?, ?, ?, ?, ?, ?)")
        .bind(day, now, rating, line(b.question, MAX_GAP_QUESTION), String(b.answer ?? "").trim().slice(0, MAX_GAP_ANSWER),
              JSON.stringify(cleanSources(b.sources)), line(b.model, 60)),
      env.DB.prepare("DELETE FROM help_gaps WHERE created_at < ?").bind(now - GAP_KEEP_DAYS * 86_400),
    );
  }
  await env.DB.batch(stmts);
  return json({ ok: true, stored: true });
}

// ---- for the dashboard (src/admin_support.ts) ------------------------------------------------- //

export interface HelpStats { answers: number; up: number; down: number; no_answer: number }

/** The last `days` Chicago days, today first. */
export function lastDays(nowMs: number, days: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < days && i < days + 2; i++) {
    const d = chicagoDayOf(nowMs - i * 86_400_000);
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/** Answers (help_usage), Helpful, Not helpful and No article over the last `days` Chicago days. */
export async function helpStats(db: D1Database, nowMs: number, days = 7): Promise<HelpStats> {
  const list = JSON.stringify(lastDays(nowMs, days));
  const [a, f] = await db.batch([
    db.prepare("SELECT COALESCE(SUM(n), 0) AS answers FROM help_usage WHERE day IN (SELECT value FROM json_each(?))").bind(list),
    db.prepare("SELECT COALESCE(SUM(up), 0) AS up, COALESCE(SUM(down), 0) AS down, COALESCE(SUM(no_answer), 0) AS no_answer " +
               "FROM help_daily WHERE day IN (SELECT value FROM json_each(?))").bind(list),
  ]);
  const ar = (a!.results[0] ?? {}) as Record<string, number>;
  const fr = (f!.results[0] ?? {}) as Record<string, number>;
  return { answers: Number(ar.answers) || 0, up: Number(fr.up) || 0, down: Number(fr.down) || 0, no_answer: Number(fr.no_answer) || 0 };
}

export interface GapRow { id: number; day: string; created_at: number; kind: "down" | "no_answer"; question: string; answer: string; sources: string; model: string }
export interface GapGroup {
  key: string; question: string; count: number; kinds: Array<"down" | "no_answer">; sources: string[]; last: number; answer: string;
}

const GAP_READ_LIMIT = 1000;

/** The open gaps grouped by question (normQuestion), newest first. Each group: the newest wording,
 * how many times, why (Not helpful, No article), every article Maud used, the last date and Maud's
 * newest answer. */
export async function gapGroups(db: D1Database): Promise<GapGroup[]> {
  const rows = (await db.prepare("SELECT * FROM help_gaps WHERE handled_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?")
    .bind(GAP_READ_LIMIT).all<GapRow>()).results;
  const groups = new Map<string, GapGroup>();
  for (const r of rows) {
    const key = normQuestion(r.question);
    let g = groups.get(key);
    if (!g) {
      g = { key, question: r.question, count: 0, kinds: [], sources: [], last: r.created_at, answer: r.answer };
      groups.set(key, g);
    }
    g.count++;
    if (!g.kinds.includes(r.kind)) g.kinds.push(r.kind);
    let src: unknown = [];
    try { src = JSON.parse(r.sources || "[]"); } catch { /* left out */ }
    for (const s of cleanSources(src)) if (!g.sources.includes(s)) g.sources.push(s);
  }
  for (const g of groups.values()) g.kinds.sort((a, b) => RATINGS.indexOf(a) - RATINGS.indexOf(b));
  return [...groups.values()];
}

/** "Mark fixed": every open gap with this question is handled now. Returns how many rows. */
export async function markFixed(db: D1Database, admin: string, key: string, now: number): Promise<number> {
  const want = normQuestion(key);
  const rows = (await db.prepare("SELECT id, question FROM help_gaps WHERE handled_at IS NULL")
    .all<{ id: number; question: string }>()).results;
  const ids = rows.filter((r) => normQuestion(r.question) === want).map((r) => r.id);
  if (!ids.length) return 0;
  await db.batch([
    db.prepare("UPDATE help_gaps SET handled_at = ? WHERE handled_at IS NULL AND id IN (SELECT value FROM json_each(?))")
      .bind(now, JSON.stringify(ids)),
    db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, 'help_gap_fixed', '', ?, ?)")
      .bind(now, admin, line(want, 300), `${ids.length} ${ids.length === 1 ? "report" : "reports"}`),
  ]);
  return ids.length;
}
