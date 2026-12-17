// Invite-only testers (owner decision 2026-12-17; migrations/0035_testers.sql).
//
// The download stays public. While INVITE_ONLY is "1" (wrangler.jsonc) only an e-mail the owner put
// on the invite list (admin dashboard, Testers) can CREATE an account, by the e-mail code or Google
// (src/signin.ts). An account that already has its e-mail signs in as before, invited or not, so
// nobody already in is ever locked out. The refusal comes only after the e-mail is proven (a right
// code, or Google's verified e-mail): asking for a code answers the same for every address, so the
// list cannot be read by trying addresses.
//
// An invited e-mail gets the Tester allowance instead of the free trial (src/trial.ts
// startTrialIfEligible; the caps are src/metering.ts testerCaps, editable on the Testers page).
//
// Also here: the dashboard's "Live interview minutes this month", from the broker's own room
// records (avatar_sessions), never from Tavus's billing. A month is a calendar month on the Chicago
// clock (the owner is in Chicago).

import type { Env } from "./env";
import {
  CALL_SAFETY_SECONDS, DAY_SECONDS, TESTER_DEFAULTS, TESTER_KEYS, TESTER_LIMITS, type TesterSettings, testerSettingsOf,
  trialCallSafety, TRIAL_INTERVIEW_SECONDS,
} from "./metering";
import { testerSettingsStmt } from "./store";

/** The switch: "1" = only invited e-mails can create an account. Anything else = open sign-up. */
export const inviteOnly = (env: Pick<Env, "INVITE_ONLY">): boolean => String(env.INVITE_ONLY ?? "").trim() === "1";

export const INVITE_REQUIRED = "invite_required";
export const INVITE_MESSAGE = "SponsorJobs is invite-only right now. Ask us for an invite at support@sponsorjobs.ai.";

/** An e-mail as the invite list and accounts.email keep it (trimmed, lowercased), or null when it
 * is not a plausible address (the same rule as src/signin.ts normaliseEmail). */
export function inviteEmail(v: unknown): string | null {
  const e = String(v ?? "").trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(e)) return null;
  return e;
}

export async function isInvited(db: D1Database, email: string): Promise<boolean> {
  const e = inviteEmail(email);
  if (!e) return false;
  return Boolean(await db.prepare("SELECT 1 AS ok FROM tester_invites WHERE email = ?").bind(e).first());
}

/** May this proven e-mail sign in? Always when an account already has it, or the switch is off;
 * otherwise only when it is invited. A failed lookup refuses (the switch is on, so closed is the
 * safe side), and an existing account never gets that far. */
export async function maySignIn(env: Env, email: string): Promise<boolean> {
  const db = env.DB;
  if (await db.prepare("SELECT 1 AS ok FROM accounts WHERE email = ?").bind(email).first()) return true;
  if (!inviteOnly(env)) return true;
  try {
    return await isInvited(db, email);
  } catch (err) {
    console.error("invite check failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

// ---- the dashboard's writes (src/admin.ts, POST /testers/*) ---------------------------------- //

export class TesterError extends Error {}

export const MAX_INVITES_AT_ONCE = 100;
export const NOTE_MAX = 200;
/** E-mails per INSERT: 4 bound values each, inside D1's 100 bound values a statement. */
const INVITES_PER_STATEMENT = 20;

/** The e-mails in a pasted list (commas, semicolons, spaces or new lines between them): the valid
 * ones, each once, and what was not an e-mail. */
export function parseEmails(text: string): { emails: string[]; bad: string[] } {
  const emails: string[] = [], bad: string[] = [];
  for (const part of String(text ?? "").split(/[\s,;]+/)) {
    if (!part) continue;
    const e = inviteEmail(part.replace(/^<|>$/g, ""));
    if (!e) bad.push(part.slice(0, 80));
    else if (!emails.includes(e)) emails.push(e);
  }
  return { emails, bad };
}

const audit = (db: D1Database, now: number, admin: string, action: string, target: string, detail: string) =>
  db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, ?, ?, ?, '')")
    .bind(now, admin, action, target, detail.slice(0, 300));

/** Invite every e-mail in `text` (a few statements, however many e-mails: D1 counts each one). An
 * e-mail already invited keeps its first row. Returns the line shown on the page. */
export async function addInvites(db: D1Database, admin: string, text: string, note: string, now: number): Promise<string> {
  const { emails, bad } = parseEmails(text);
  if (!emails.length) throw new TesterError(bad.length ? "No valid e-mail in that list." : "Paste one or more e-mails first.");
  if (emails.length > MAX_INVITES_AT_ONCE) throw new TesterError(`At most ${MAX_INVITES_AT_ONCE} e-mails at once.`);
  const n = note.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < emails.length; i += INVITES_PER_STATEMENT) {
    const chunk = emails.slice(i, i + INVITES_PER_STATEMENT);
    stmts.push(db.prepare(`INSERT OR IGNORE INTO tester_invites(email, added_by, added_at, note) VALUES ${
      chunk.map(() => "(?, ?, ?, ?)").join(", ")} RETURNING email`).bind(...chunk.flatMap((e) => [e, admin, now, n])));
  }
  const res = await db.batch<{ email: string }>(stmts);
  const added = res.flatMap((r) => r.results.map((x) => x.email));
  if (added.length) await audit(db, now, admin, "invite_add", "", `${added.length} invited: ${added.join(", ")}`).run();
  const already = emails.length - added.length;
  const parts = [`${added.length} invited`];
  if (already) parts.push(`${already} already on the list`);
  if (bad.length) parts.push(`${bad.length} not an e-mail`);
  return `${parts.join(", ")}.`;
}

/** Take an e-mail off the invite list. Its account, if it has one, is untouched. */
export async function removeInvite(db: D1Database, admin: string, raw: string, now: number): Promise<string> {
  const e = inviteEmail(raw);
  if (!e) throw new TesterError("That is not an e-mail.");
  const [del] = await db.batch([
    db.prepare("DELETE FROM tester_invites WHERE email = ?").bind(e),
    db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) SELECT ?, ?, 'invite_remove', '', ?, '' WHERE changes() > 0")
      .bind(now, admin, e),
  ]);
  if (!(del!.meta.changes ?? 0)) throw new TesterError("That e-mail was not on the list.");
  return "Invite removed. An account it already made keeps working.";
}

// ---- settings: the five Tester numbers and the live interview budget -------------------------- //

/** admin_settings key of the monthly live interview budget, in minutes (the Tavus plan's minutes). */
export const INTERVIEW_BUDGET_KEY = "interview_budget_minutes";
export const INTERVIEW_BUDGET_DEFAULT = 20;
export const INTERVIEW_BUDGET_MAX = 100_000;
/** Under this many minutes left, the card turns to its warning style. */
export const INTERVIEW_WARN_MINUTES = 10;

export const SETTING_LABEL: Record<keyof TesterSettings, string> = {
  days: "Days", resumes: "Tailored resumes", interviews: "Live interviews", interviewMinutes: "Minutes per live interview",
  recorded: "Recorded interviews",
};

export interface TesterConfig { settings: TesterSettings; budget: number; updated_at: number | null; updated_by: string | null }

export async function testerConfig(db: D1Database): Promise<TesterConfig> {
  const [rows, b] = await db.batch([
    testerSettingsStmt(db),
    db.prepare("SELECT value, updated_at, updated_by FROM admin_settings WHERE key = ?").bind(INTERVIEW_BUDGET_KEY),
  ]);
  const set = (rows!.results ?? []) as Array<{ key: string; value: string }>;
  const br = b!.results[0] as { value: string; updated_at: number; updated_by: string } | undefined;
  const last = await db.prepare(
    `SELECT updated_at, updated_by FROM admin_settings WHERE key IN (${[...Object.values(TESTER_KEYS), INTERVIEW_BUDGET_KEY]
      .map((k) => `'${k}'`).join(", ")}) ORDER BY updated_at DESC LIMIT 1`).first<{ updated_at: number; updated_by: string }>();
  return { settings: testerSettingsOf(set), budget: budgetOf(br?.value), updated_at: last?.updated_at ?? null,
           updated_by: last?.updated_by ?? null };
}

export function budgetOf(raw: string | null | undefined): number {
  const n = raw === undefined || raw === null ? NaN : Number.parseInt(raw, 10);
  return Number.isInteger(n) && n >= 0 && n <= INTERVIEW_BUDGET_MAX ? n : INTERVIEW_BUDGET_DEFAULT;
}

export async function interviewBudget(db: D1Database): Promise<number> {
  const r = await db.prepare("SELECT value FROM admin_settings WHERE key = ?").bind(INTERVIEW_BUDGET_KEY).first<{ value: string }>();
  return budgetOf(r?.value);
}

/** Save the settings form: each of the five numbers in its range, and the budget. One batch with
 * one audit row naming what changed. */
export async function saveTesterSettings(db: D1Database, admin: string, f: URLSearchParams, now: number): Promise<string> {
  const before = await testerConfig(db);
  const next: TesterSettings = { ...TESTER_DEFAULTS };
  for (const k of Object.keys(TESTER_KEYS) as Array<keyof TesterSettings>) {
    const raw = (f.get(k) ?? "").trim();
    const n = Number.parseInt(raw, 10);
    const [lo, hi] = TESTER_LIMITS[k];
    if (!/^\d+$/.test(raw) || n < lo || n > hi) throw new TesterError(`${SETTING_LABEL[k]} must be ${lo} to ${hi}.`);
    next[k] = n;
  }
  const rawBudget = (f.get("budget") ?? "").replace(/[,_\s]/g, "");
  const budget = Number.parseInt(rawBudget, 10);
  if (!/^\d+$/.test(rawBudget) || budget > INTERVIEW_BUDGET_MAX) {
    throw new TesterError(`Live interview minutes a month must be 0 to ${INTERVIEW_BUDGET_MAX.toLocaleString("en-US")}.`);
  }
  const changed = (Object.keys(TESTER_KEYS) as Array<keyof TesterSettings>).filter((k) => next[k] !== before.settings[k])
    .map((k) => `${SETTING_LABEL[k]} ${before.settings[k]} to ${next[k]}`);
  if (budget !== before.budget) changed.push(`Budget ${before.budget} to ${budget} minutes`);
  if (!changed.length) return "Nothing changed.";
  const put = (key: string, value: number) =>
    db.prepare("INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?) " +
               "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
      .bind(key, String(value), now, admin);
  await db.batch([
    ...(Object.keys(TESTER_KEYS) as Array<keyof TesterSettings>).map((k) => put(TESTER_KEYS[k], next[k])),
    put(INTERVIEW_BUDGET_KEY, budget),
    audit(db, now, admin, "tester_settings", "", changed.join("; ").slice(0, 300)),
  ]);
  return "Settings saved. They apply to every tester now.";
}

// ---- live interview minutes this month ---------------------------------------------------------- //

const CHICAGO = "America/Chicago";

/** The Chicago calendar month `nowMs` falls in, as "YYYY-MM", with its first instant and the next
 * month's (unix seconds). */
export function chicagoMonth(nowMs: number): { key: string; start: number; end: number; label: string } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: CHICAGO, year: "numeric", month: "2-digit" }).formatToParts(new Date(nowMs));
  const y = Number(parts.find((p) => p.type === "year")!.value), m = Number(parts.find((p) => p.type === "month")!.value);
  const start = chicagoMidnight(y, m, 1);
  const end = m === 12 ? chicagoMidnight(y + 1, 1, 1) : chicagoMidnight(y, m + 1, 1);
  const label = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return { key: `${y}-${String(m).padStart(2, "0")}`, start, end, label };
}

/** Unix seconds of midnight on y-m-d on the Chicago clock (CST UTC-6 or CDT UTC-5). */
export function chicagoMidnight(y: number, m: number, d: number): number {
  const utc = Date.UTC(y, m - 1, d);
  const offsetAt = (ms: number) => {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: CHICAGO, hourCycle: "h23", year: "numeric", month: "2-digit",
                                                 day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(ms));
    const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - ms;
  };
  let ms = utc - offsetAt(utc);
  ms = utc - offsetAt(ms);                     // once more at the answer, in case the offset differs there
  return Math.floor(ms / 1000);
}

/** A room's seconds as the broker's own clock has them: from when it was made to when it ended (or
 * now, while it is open), never past its hard stop. It includes the minute to join, so it reads a
 * little above what Tavus counts: the budget is used up early rather than late. (alias s) */
export const roomSecondsSql = (now: number) =>
  `MAX(0, MIN((CASE WHEN s.ended > 0 THEN s.ended ELSE ${Math.floor(now)} END) - s.started, ` +
  `CASE WHEN s.trial = 1 THEN COALESCE(NULLIF(s.max_seconds, 0), ${TRIAL_INTERVIEW_SECONDS}) + ` +
  `${trialCallSafety(0)} ELSE ${CALL_SAFETY_SECONDS} END))`;

export interface InterviewMinutes {
  month: string; label: string; used_seconds: number; used_minutes: number; budget: number; left_minutes: number;
  rooms: number; level: "ok" | "warn" | "bad";
}

/** The card's numbers: minutes used this Chicago month (rounded up), the budget, what is left, and
 * the level (warn under INTERVIEW_WARN_MINUTES left, bad at none). */
export function minutesView(usedSeconds: number, rooms: number, budget: number, month: { key: string; label: string }): InterviewMinutes {
  const used = Math.ceil(Math.max(0, usedSeconds) / 60);
  const left = Math.max(0, budget - used);
  const level = left <= 0 ? "bad" : left < INTERVIEW_WARN_MINUTES ? "warn" : "ok";
  return { month: month.key, label: month.label, used_seconds: Math.max(0, usedSeconds), used_minutes: used, budget,
           left_minutes: left, rooms, level };
}

export async function interviewMinutes(db: D1Database, nowMs: number): Promise<InterviewMinutes> {
  const now = Math.floor(nowMs / 1000);
  const m = chicagoMonth(nowMs);
  const [row, budget] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS rooms, COALESCE(SUM(${roomSecondsSql(now)}), 0) AS secs FROM avatar_sessions s ` +
               "WHERE s.started >= ? AND s.started < ?").bind(m.start, m.end).first<{ rooms: number; secs: number }>(),
    interviewBudget(db),
  ]);
  return minutesView(Number(row?.secs ?? 0), Number(row?.rooms ?? 0), budget, m);
}

// ---- the list ------------------------------------------------------------------------------------ //

export type TesterStatus = "invited" | "signed_up" | "active" | "ended" | "not_tester";

export interface TesterRow {
  email: string;
  invited: boolean;                 // still on the invite list (false: removed after the account was made)
  added_at: number | null;
  added_by: string | null;
  note: string;
  account_id: string | null;
  status: TesterStatus;
  resumes_used: number;
  interviews_used: number;          // live interviews claimed
  live_seconds: number;             // their rooms' seconds (roomSecondsSql)
  recorded_used: number;            // scored recorded interviews since the test started
  ends_at: number | null;           // when the test ends by time
  days_left: number | null;         // while it runs
}

interface RawRow {
  email: string; invited: number; added_at: number | null; added_by: string | null; note: string | null;
  account_id: string | null; tester: number | null; started: number | null; resumes: number | null; interviews: number | null;
  interview_at: number | null; live: number | null; recorded: number | null;
}

/** Every invite (newest first), and every tester account whose invite was removed since. */
export async function listTesters(db: D1Database, nowMs: number): Promise<{ rows: TesterRow[]; settings: TesterSettings }> {
  const now = Math.floor(nowMs / 1000);
  const cols = "a.account_id, a.tester, a.trial_started_at AS started, a.trial_resumes_used AS resumes, " +
    "a.trial_interviews AS interviews, a.trial_interview_at AS interview_at, " +
    `(SELECT COALESCE(SUM(${roomSecondsSql(now)}), 0) FROM avatar_sessions s WHERE s.user = a.account_id AND s.trial = 1) AS live, ` +
    "(SELECT COALESCE(SUM(g.recorded_interviews), 0) FROM usage g WHERE g.user = a.account_id " +
    "AND g.period >= strftime('%Y-%m', a.trial_started_at, 'unixepoch')) AS recorded";
  const [list, set] = await db.batch([
    db.prepare(
      `SELECT * FROM (SELECT i.email, 1 AS invited, i.added_at, i.added_by, i.note, ${cols} FROM tester_invites i ` +
      "LEFT JOIN accounts a ON a.email = i.email " +
      `UNION ALL SELECT a.email, 0 AS invited, NULL AS added_at, NULL AS added_by, '' AS note, ${cols} FROM accounts a ` +
      "WHERE a.tester = 1 AND a.email IS NOT NULL AND a.email NOT IN (SELECT email FROM tester_invites)) " +
      "ORDER BY added_at IS NULL, added_at DESC, email LIMIT 1000"),
    testerSettingsStmt(db),
  ]);
  const settings = testerSettingsOf((set!.results ?? []) as Array<{ key: string; value: string }>);
  const len = settings.days * DAY_SECONDS;
  const rows = ((list!.results ?? []) as unknown as RawRow[]).map((r): TesterRow => {
    const used = Number(r.resumes ?? 0);
    const interviews = Math.max(Number(r.interviews ?? 0), r.interview_at !== null && r.interview_at !== undefined ? 1 : 0);
    const recorded = Number(r.recorded ?? 0);
    const started = r.started ?? null;
    const isTester = (r.tester ?? 0) === 1;
    const endsAt = isTester && started !== null ? started + len : null;
    const running = endsAt !== null && now < endsAt && used < settings.resumes;
    const status: TesterStatus = !r.account_id ? "invited" : !isTester ? "not_tester"
      : running ? (used || interviews || recorded ? "active" : "signed_up") : started === null ? "signed_up" : "ended";
    return {
      email: r.email, invited: r.invited === 1, added_at: r.added_at ?? null, added_by: r.added_by ?? null, note: r.note ?? "",
      account_id: r.account_id ?? null, status, resumes_used: used, interviews_used: interviews,
      live_seconds: Number(r.live ?? 0), recorded_used: recorded, ends_at: endsAt,
      days_left: running && endsAt !== null ? Math.max(0, Math.ceil((endsAt - now) / DAY_SECONDS)) : null,
    };
  });
  return { rows, settings };
}
