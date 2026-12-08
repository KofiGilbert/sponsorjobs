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
import { TRIAL_COLUMNS, trialFields } from "./store";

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
  const [u, a] = await db.batch([
    db.prepare("SELECT plan, pass_until FROM users WHERE user = ?").bind(accountId),
    db.prepare(`SELECT ${TRIAL_COLUMNS} FROM accounts WHERE account_id = ?`).bind(accountId),
  ]);
  const ur = u!.results[0] as { plan: string; pass_until: number } | undefined;
  const state = { ...EMPTY_STATE, plan: ur?.plan ?? EMPTY_STATE.plan, passUntil: ur?.pass_until ?? 0,
                  ...trialFields(a!.results[0] as Parameters<typeof trialFields>[0]) };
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

export const REMINDER_SUBJECT = "Your SponsorJobs free trial ends tomorrow";
export const PLANS_URL = "https://sponsorjobs.ai/pricing.html";

/** The reminder: what they did with the trial, what they keep, what a plan opens, one button
 * (the shape of Zapier's and Airtable's "trial ends tomorrow" e-mails; src/email_layout.ts). */
export function reminderMail(to: string, used: number): Mail {
  const did = used > 0
    ? `You have tailored ${used} of your ${TRIAL_RESUMES} trial resumes.`
    : "You have not tailored a resume yet. There is still a day to try it.";
  const keep = "After tomorrow you keep your resumes and a preview of 10 jobs. " +
               "A plan opens every job and lets you keep tailoring.";
  const why = "You got this because you started a SponsorJobs trial with this email.";
  return {
    to, subject: REMINDER_SUBJECT,
    text: `Your trial ends tomorrow.\n\n${did}\n\n${keep}\n\nSee plans: ${PLANS_URL}\n\n${why}\n`,
    html: emailHtml({ preheader: "Pick a plan to keep tailoring resumes and see every job.",
                      heading: "Your trial ends tomorrow", lines: [did, keep],
                      button: { label: "See plans", url: PLANS_URL }, footnote: why }),
  };
}
/** At most this many reminders a run (hourly), well inside Resend's free 100 e-mails a day. */
export const REMINDERS_PER_RUN = 50;

/** The trials that end in the next day and have not been reminded: started between 7 and 6 days
 * ago, resumes left, an e-mail, and no paid plan running. */
export async function trialsToRemind(db: D1Database, now: number, limit = REMINDERS_PER_RUN):
    Promise<Array<{ account_id: string; email: string; used: number }>> {
  const r = await db.prepare(
    "SELECT a.account_id, a.email, a.trial_resumes_used AS used FROM accounts a LEFT JOIN users u ON u.user = a.account_id " +
    "WHERE a.trial_started_at IS NOT NULL AND a.trial_reminded_at IS NULL AND a.email IS NOT NULL " +
    "AND a.trial_started_at > ?1 - ?2 AND a.trial_started_at <= ?1 - (?2 - ?3) AND a.trial_resumes_used < ?4 " +
    `AND NOT (COALESCE(u.plan, 'free') IN (${passList()}) AND COALESCE(u.pass_until, 0) > ?1) ` +
    "ORDER BY a.trial_started_at LIMIT ?5",
  ).bind(now, TRIAL_SECONDS, DAY_SECONDS, TRIAL_RESUMES, limit).all<{ account_id: string; email: string; used: number }>();
  return r.results;
}

/** Send each trial ending tomorrow its one reminder. The account is marked BEFORE the e-mail goes
 * out (a guarded UPDATE, so two runs at once never send twice); a send that fails is unmarked, so
 * the next hourly run tries again while the trial still has a day left. */
export async function sendTrialReminders(env: Env, now: number): Promise<{ sent: number; failed: number }> {
  const mailer = mailerFrom(env);
  if (!mailer) {
    console.log("trial reminders: no mailer configured");
    return { sent: 0, failed: 0 };
  }
  let sent = 0, failed = 0;
  for (const t of await trialsToRemind(env.DB, now)) {
    const mine = await env.DB.prepare(
      "UPDATE accounts SET trial_reminded_at = ? WHERE account_id = ? AND trial_reminded_at IS NULL RETURNING account_id")
      .bind(now, t.account_id).first();
    if (!mine) continue;
    try {
      await mailer.send(reminderMail(t.email, Number(t.used) || 0));
      sent++;
      await countSend(env.DB, now);
    } catch (err) {
      failed++;
      console.error(`trial reminder failed (${mailer.name}):`, err instanceof Error ? err.message : err);
      await env.DB.prepare("UPDATE accounts SET trial_reminded_at = NULL WHERE account_id = ?").bind(t.account_id).run();
    }
  }
  if (sent || failed) console.log(`trial reminders: ${sent} sent, ${failed} failed`);
  return { sent, failed };
}
