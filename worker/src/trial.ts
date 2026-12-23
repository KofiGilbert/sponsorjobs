// The free trial (owner decision 2026-12-08): who starts one, who may read the whole job list, and
// the "ends tomorrow" reminder. The allowance rules themselves are in src/metering.ts.
//
// One trial per person: it starts when an e-mail is confirmed (the e-mail code or Google,
// src/signin.ts), for an account with no paid plan and no trial yet, unless that e-mail or that
// computer already had one. Who had one is kept in `trial_claims` under hashed keys only
// (migrations/0020_trial.sql): sha256 of the canonical e-mail, and the app's device hash.
//
// The device hash is the X-SJ-Device header: 64 hex characters, a salted sha256 of the machine id
// made on the person's machine (the raw id never leaves it). It is client supplied, and the app is
// open source, so it only stops an ordinary second account on the same computer; the e-mail is the
// real guard (a confirmed inbox per trial). A request without a valid header starts a trial on the
// e-mail alone, so an older app version is not locked out.

import { sha256Hex } from "./accounts";
import type { Env } from "./env";
import { intVar } from "./env";
import { emailHtml } from "./email_layout";
import { countSend, type Mail, mailerFrom } from "./mailer";
import { type Access, accessOf, DAY_SECONDS, EMPTY_STATE, PASSES, TRIAL_RESUMES, TRIAL_SECONDS } from "./metering";
import { TRIAL_COLUMNS, testerCapsFrom, testerSettingsStmt, trialFields } from "./store";
import { isInvited } from "./testers";

export const DEVICE_HEADER = "X-SJ-Device";

/** A device hash passed as a query parameter (`device=<64 hex>`): Google sign-in opens
 * /account/google/start in the system browser, which cannot send the header. Lowercase hex only. */
export function deviceFromQuery(req: Request): string | null {
  const v = new URL(req.url).searchParams.get("device") ?? "";
  return /^[0-9a-f]{64}$/.test(v) ? v : null;
}

/** The request's device hash (lowercase hex), or null when the header is missing or malformed. */
export function deviceFrom(req: Request): string | null {
  const v = (req.headers.get(DEVICE_HEADER) ?? "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(v) ? v : null;
}

/** The e-mail as one person's inbox, for the one-trial-per-e-mail rule only (the account keeps the
 * address as typed): lowercased, a "+tag" dropped (most providers deliver name+anything to name),
 * and for Gmail the dots dropped and googlemail.com read as gmail.com (Gmail ignores both). */
export function canonicalTrialEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at <= 0) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  local = local.split("+")[0] || local;
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "") || local;
  return `${local}@${domain}`;
}

const COMPANY_DOMAIN = "sponsorjobs.ai";

/** An address on the company's own mail domain: a staff address, never a trial. */
export function onCompanyDomain(email: string): boolean {
  const domain = email.trim().toLowerCase().slice(email.trim().lastIndexOf("@") + 1).replace(/\.+$/, "");
  return domain === COMPANY_DOMAIN || domain.endsWith(`.${COMPANY_DOMAIN}`);
}

const passList = () => PASSES.map((n) => `'${n}'`).join(", ");   // our own constants, not input

/** Start the account's trial if it may have one: it has a confirmed e-mail, has never had a paid
 * plan or pass, no trial yet, and neither its e-mail nor this device ever had one. When the e-mail
 * or the device did, the account is marked (trial_ended_reason 'email' or 'device') and never starts
 * one. An account that has had a plan or pass (now or before; trials are for new customers) is
 * marked 'paid_before', and its e-mail is claimed, so another account on the same inbox gets no
 * trial either.
 *
 * One D1 batch (a transaction): both claims are written only if NEITHER key belongs to another
 * account, then the trial starts only if both keys are this account's. Two accounts racing for the
 * same e-mail or computer cannot both start. Returns what happened. */
export async function startTrialIfEligible(db: D1Database, accountId: string, now: number, device: string | null):
    Promise<"started" | "email" | "device" | "paid_before" | "skipped"> {
  const row = await db.prepare(
    "SELECT a.email, a.trial_started_at, a.trial_ended_reason, u.plan, u.pass_until FROM accounts a " +
    "LEFT JOIN users u ON u.user = a.account_id WHERE a.account_id = ?")
    .bind(accountId).first<{ email: string | null; trial_started_at: number | null; trial_ended_reason: string | null;
                             plan: string | null; pass_until: number | null }>();
  if (!row || !row.email || row.trial_started_at !== null || row.trial_ended_reason) return "skipped";
  const e = `e:${await sha256Hex(canonicalTrialEmail(row.email))}`;
  // An invited tester (src/testers.ts, 2026-12-17) gets the Tester allowance instead of the trial,
  // whatever this computer or a company address would say: the owner chose them by e-mail. Not on a
  // plan or after one. The e-mail is claimed, so it never gets a free trial afterwards.
  // Once per invited e-mail, not per account: the allowance starts only when the e-mail's claim is
  // new or already this account's. The claim outlives the account (src/account_delete.ts blanks its
  // account id), so deleting the account and signing in again with the same inbox gives no second
  // Tester allowance; that account is marked 'email', like a second free trial.
  if (!(row.plan && PASSES.includes(row.plan)) && await isInvited(db, row.email)) {
    const [, started] = await db.batch([
      db.prepare("INSERT OR IGNORE INTO trial_claims(key, account_id, at) VALUES(?1, ?2, ?3)").bind(e, accountId, now),
      db.prepare("UPDATE accounts SET trial_started_at = ?3, tester = 1 WHERE account_id = ?2 " +
                 "AND trial_started_at IS NULL AND trial_ended_reason IS NULL " +
                 "AND EXISTS (SELECT 1 FROM trial_claims WHERE key = ?1 AND account_id = ?2)").bind(e, accountId, now),
      db.prepare("UPDATE accounts SET trial_ended_reason = 'email' WHERE account_id = ?2 " +
                 "AND trial_started_at IS NULL AND trial_ended_reason IS NULL " +
                 "AND EXISTS (SELECT 1 FROM trial_claims WHERE key = ?1 AND account_id != ?2)").bind(e, accountId),
    ]);
    if ((started!.meta.changes ?? 0) > 0) return "started";
    const after = await db.prepare("SELECT trial_ended_reason FROM accounts WHERE account_id = ?")
      .bind(accountId).first<{ trial_ended_reason: string | null }>();
    return after?.trial_ended_reason === "email" ? "email" : "skipped";
  }
  if (onCompanyDomain(row.email)) {
    // A company address is staff, not a person trying the app.
    await db.prepare("UPDATE accounts SET trial_ended_reason = 'email' WHERE account_id = ? " +
                     "AND trial_started_at IS NULL AND trial_ended_reason IS NULL").bind(accountId).run();
    return "email";
  }
  if (row.plan && PASSES.includes(row.plan)) {           // a plan or pass, running or ended
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO trial_claims(key, account_id, at) VALUES(?, ?, ?)").bind(e, accountId, now),
      db.prepare("UPDATE accounts SET trial_ended_reason = 'paid_before' WHERE account_id = ? " +
                 "AND trial_started_at IS NULL AND trial_ended_reason IS NULL").bind(accountId),
    ]);
    return "paid_before";
  }
  const d = device ? `d:${device}` : null;
  const [, started] = await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO trial_claims(key, account_id, at) " +
      "SELECT k, ?3, ?4 FROM (SELECT ?1 AS k UNION ALL SELECT ?2 AS k) WHERE k IS NOT NULL " +
      "AND NOT EXISTS (SELECT 1 FROM trial_claims WHERE key IN (?1, ?2) AND account_id != ?3)",
    ).bind(e, d, accountId, now),
    db.prepare(
      "UPDATE accounts SET trial_started_at = ?4 WHERE account_id = ?3 " +
      "AND trial_started_at IS NULL AND trial_ended_reason IS NULL " +
      "AND EXISTS (SELECT 1 FROM trial_claims WHERE key = ?1 AND account_id = ?3) " +
      "AND (?2 IS NULL OR EXISTS (SELECT 1 FROM trial_claims WHERE key = ?2 AND account_id = ?3))",
    ).bind(e, d, accountId, now),
    db.prepare(
      "UPDATE accounts SET trial_ended_reason = CASE " +
      "WHEN EXISTS (SELECT 1 FROM trial_claims WHERE key = ?1 AND account_id != ?3) THEN 'email' " +
      "WHEN EXISTS (SELECT 1 FROM trial_claims WHERE key = ?2 AND account_id != ?3) THEN 'device' END " +
      "WHERE account_id = ?3 AND trial_started_at IS NULL AND trial_ended_reason IS NULL",
    ).bind(e, d, accountId),
  ]);
  if ((started!.meta.changes ?? 0) > 0) return "started";
  const after = await db.prepare("SELECT trial_ended_reason FROM accounts WHERE account_id = ?")
    .bind(accountId).first<{ trial_ended_reason: string | null }>();
  return after?.trial_ended_reason === "email" ? "email" : after?.trial_ended_reason === "device" ? "device" : "skipped";
}

/** startTrialIfEligible for the sign-in routes: a failure here is logged, never a failed sign-in
 * (the next /me/usage call tries again). */
export async function startTrialAfterSignIn(db: D1Database, accountId: string, now: number, device: string | null): Promise<void> {
  try {
    await startTrialIfEligible(db, accountId, now, device);
  } catch (err) {
    console.error("trial start failed:", err instanceof Error ? err.message : err);
  }
}

// ---- who may read the whole job list (src/feed.ts, src/search.ts) ----------------------------- //

export const ACCESS_CACHE_MS = 60_000;
const ACCESS_CACHE_MAX = 5_000;
const accessCache = new Map<string, { access: Access; until: number }>();

/** Tests: forget every cached answer. */
export function forgetAccess(): void {
  accessCache.clear();
}

/** paid, trial or preview for an account, read in one batch. A paid or trial answer is kept in
 * this isolate for a minute, so a burst of feed files costs one lookup; a PREVIEW answer is never
 * kept, so a trial that just started (or a plan just bought) opens the whole list at once. The
 * cost: a trial that ends inside that minute reads the list for at most a minute more. */
export async function accessFor(db: D1Database, accountId: string, nowMs: number): Promise<Access> {
  const hit = accessCache.get(accountId);
  if (hit && hit.until > nowMs) return hit.access;
  if (hit) accessCache.delete(accountId);
  const [u, a, t] = await db.batch([
    db.prepare("SELECT plan, pass_until FROM users WHERE user = ?").bind(accountId),
    db.prepare(`SELECT ${TRIAL_COLUMNS} FROM accounts WHERE account_id = ?`).bind(accountId),
    testerSettingsStmt(db),
  ]);
  const ur = u!.results[0] as { plan: string; pass_until: number } | undefined;
  const trial = trialFields(a!.results[0] as Parameters<typeof trialFields>[0]);
  if (trial.tester) trial.testerCaps = testerCapsFrom(t!.results);
  const state = { ...EMPTY_STATE, plan: ur?.plan ?? EMPTY_STATE.plan, passUntil: ur?.pass_until ?? 0, ...trial };
  const access = accessOf(state, Math.floor(nowMs / 1000));
  if (access !== "preview") {
    if (accessCache.size >= ACCESS_CACHE_MAX) {
      const oldest = accessCache.keys().next().value;
      if (oldest !== undefined) accessCache.delete(oldest);
    }
    accessCache.set(accountId, { access, until: nowMs + ACCESS_CACHE_MS });
  }
  return access;
}

/** Description shards a preview account may read a day (it needs only the 10 shown jobs'). */
export const PREVIEW_JD_PER_DAY = 30;

/** Count one description shard for a preview account today; false at the day's limit. One guarded
 * upsert (no read-then-write); older days are dropped in the same batch. */
export async function allowPreviewRead(db: D1Database, env: Env, accountId: string, nowMs: number): Promise<boolean> {
  const limit = intVar(env.PREVIEW_JD_PER_DAY, PREVIEW_JD_PER_DAY);
  if (limit <= 0) return false;
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const [, counted] = await db.batch([
    db.prepare("DELETE FROM preview_reads WHERE day < ?").bind(day),
    db.prepare(
      "INSERT INTO preview_reads(account_id, day, n) VALUES(?, ?, 1) " +
      "ON CONFLICT(account_id, day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n")
      .bind(accountId, day, limit),
  ]);
  return counted!.results.length > 0;
}

// ---- the reminder (the scheduled handler, wrangler.jsonc "triggers") ------------------------- //

export const PLANS_URL = "https://sponsorjobs.ai/pricing.html";
export const SUPPORT_EMAIL = "support@sponsorjobs.ai";
/** The cheapest plan, as the plans page shows it (metering.ts PLANS: the student month). */
export const FROM_PRICE = "Plans start at $29 a month for students and recent grads.";
/** At most this many reminders a run (hourly), well inside Resend's free 100 e-mails a day. */
export const REMINDERS_PER_RUN = 50;

/** The two reminders: three days before the end, and the day before. `column` marks it sent. */
export type Reminder = "early" | "last";
const LEAD: Record<Reminder, { seconds: number; column: string }> = {
  early: { seconds: 3 * DAY_SECONDS, column: "trial_early_reminded_at" },
  last: { seconds: DAY_SECONDS, column: "trial_reminded_at" },
};

/** The day the trial ends, as "Wednesday, December 16". Read on the Pacific clock, the latest
 * of the US time zones, so the day we name is never later than the day it really ends wherever
 * the reader is: anyone east of California is told the same day or one day early, never late. */
export function endDay(endsAt: number): { weekday: string; full: string } {
  const d = new Date(endsAt * 1000);
  const tz = "America/Los_Angeles";
  return {
    weekday: d.toLocaleDateString("en-US", { weekday: "long", timeZone: tz }),
    full: d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: tz }),
  };
}

/** The sponsoring jobs on the board, rounded down to the thousand ("249,000"), from the search
 * index's own count; null when it cannot be read (the copy then says "every job"). */
export async function sponsorJobCount(env: Env): Promise<string | null> {
  try {
    const r = await env.SEARCH_DB?.prepare("SELECT v FROM search_meta WHERE k = 'sponsor_rows'")
      .first<{ v: string }>();
    const n = Math.floor(Number(r?.v) / 1000) * 1000;
    return n >= 1000 ? n.toLocaleString("en-US") : null;
  } catch {
    return null;
  }
}

/** A reminder e-mail. What the guides agree on (Postmark, Userlist, Copyhackers; no published
 * A/B test settles it, 2026-12-08): the exact day with its weekday, what they did with the
 * trial, the specific thing they lose, that their data is safe, the price, one button that names
 * the outcome, and replies that reach someone. Sent from the company, like Zapier's and Airtable's. Someone who has not
 * tailored a resume yet gets the nudge to try it instead of the loss. */
export function reminderMail(to: string, used: number, endsAt: number, which: Reminder,
                             jobs: string | null): Mail {
  const day = endDay(endsAt);
  const subject = which === "last" ? "Your SponsorJobs trial ends tomorrow"
                                   : `Your SponsorJobs trial ends ${day.weekday}`;
  const all = jobs ? `all ${jobs}` : "every job";
  const left = TRIAL_RESUMES - used;
  const heading = used > 0 ? `Your trial ends ${day.full}`
                           : `${left} free resumes left until ${day.weekday}`;
  const lines = used > 0
    ? [`You tailored ${used} ${used === 1 ? "resume" : "resumes"} for jobs that sponsor visas.`,
       `After that you see 10 jobs instead of ${all}, and you can no longer tailor resumes.`,
       FROM_PRICE]
    : ["Pick a job in SponsorJobs and click Tailor to get a resume made for it.",
       `After ${day.weekday} you see 10 jobs instead of ${all}. ${FROM_PRICE}`];
  const ask = "Questions? Just reply to this email.";
  const why = "You got this because you started a SponsorJobs trial with this email.";
  const button = { label: "Keep full access", url: PLANS_URL };
  return {
    to, subject, reply_to: SUPPORT_EMAIL,
    text: `${heading}\n\n${lines.join("\n\n")}\n\n${button.label}: ${PLANS_URL}\n\n${ask}\n\n` +
          `${why}\n`,
    html: emailHtml({ preheader: lines[0]!, heading, lines, button, after: [ask],
                      footnote: why }),
  };
}

/** The trials due a reminder now: ending within the day after `lead` (early: 2 to 3 days left;
 * last: under a day left), not yet sent that one, resumes left, an e-mail, and no paid plan. A
 * tester's allowance is not a trial and gets no "choose a plan" reminders. */
export async function trialsToRemind(db: D1Database, now: number, which: Reminder = "last",
                                     limit = REMINDERS_PER_RUN):
    Promise<Array<{ account_id: string; email: string; used: number; started: number }>> {
  const { seconds, column } = LEAD[which];
  const r = await db.prepare(
    "SELECT a.account_id, a.email, a.trial_resumes_used AS used, a.trial_started_at AS started " +
    "FROM accounts a LEFT JOIN users u ON u.user = a.account_id " +
    `WHERE a.trial_started_at IS NOT NULL AND a.${column} IS NULL AND a.email IS NOT NULL AND a.tester = 0 ` +
    "AND a.trial_started_at > ?1 - ?2 + (?3 - ?6) AND a.trial_started_at <= ?1 - ?2 + ?3 " +
    "AND a.trial_resumes_used < ?4 " +
    `AND NOT (COALESCE(u.plan, 'free') IN (${passList()}) AND COALESCE(u.pass_until, 0) > ?1) ` +
    "ORDER BY a.trial_started_at LIMIT ?5",
  ).bind(now, TRIAL_SECONDS, seconds, TRIAL_RESUMES, limit, DAY_SECONDS)
    .all<{ account_id: string; email: string; used: number; started: number }>();
  return r.results;
}

/** Send each trial its reminders. The account is marked BEFORE the e-mail goes out (a guarded
 * UPDATE, so two runs at once never send twice); a send that fails is unmarked, so the next
 * hourly run tries again while the window lasts. */
export async function sendTrialReminders(env: Env, now: number): Promise<{ sent: number; failed: number }> {
  const mailer = mailerFrom(env);
  if (!mailer) {
    console.log("trial reminders: no mailer configured");
    return { sent: 0, failed: 0 };
  }
  let sent = 0, failed = 0, jobs: string | null | undefined;
  for (const which of ["last", "early"] as const) {
    const { column } = LEAD[which];
    for (const t of await trialsToRemind(env.DB, now, which)) {
      const mine = await env.DB.prepare(
        `UPDATE accounts SET ${column} = ? WHERE account_id = ? AND ${column} IS NULL RETURNING account_id`)
        .bind(now, t.account_id).first();
      if (!mine) continue;
      if (jobs === undefined) jobs = await sponsorJobCount(env);
      try {
        const usage = await mailer.send(reminderMail(t.email, Number(t.used) || 0, Number(t.started) + TRIAL_SECONDS,
                                                     which, jobs));
        sent++;
        await countSend(env, now, usage);
      } catch (err) {
        failed++;
        console.error(`trial reminder failed (${mailer.name}):`, err instanceof Error ? err.message : err);
        await env.DB.prepare(`UPDATE accounts SET ${column} = NULL WHERE account_id = ?`).bind(t.account_id).run();
      }
    }
  }
  if (sent || failed) console.log(`trial reminders: ${sent} sent, ${failed} failed`);
  return { sent, failed };
}
