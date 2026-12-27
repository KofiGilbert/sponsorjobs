// Talk to a person through Maud (2026-12-16, Part 2 of the Annalisa port). Migration 0032.
//
// When Maud cannot help, or the person asks for someone, Maud offers "Connect me to an agent"; the
// person writes their request and the app sends it here as a support case (2026-12-17, after
// Annalisa: no confirm card, no AI summary). With it: their account e-mail (read here, from the
// account), the app version and OS, the reason, the request in their own words (the summary), and
// the last few chat messages. The team answers on the admin dashboard (src/admin_support.ts), and
// the answer shows in Maud.
//
// The app's routes (the account's bearer token, like every other route):
//   POST /support/cases          send a case {reason, summary, app_version, os, messages}. One open
//                                case at a time: with one open, the request joins it as the person's
//                                message. At most 3 new cases an account per Chicago day (429
//                                support_daily_limit). The answer says `team_online`: someone opened
//                                the admin in the last 10 minutes (admin_seen, migration 0034), so
//                                Maud can say "an agent will be with you shortly".
//   POST /support/cases/message  {text}: the person's message on their open case (404 no_open_case)
//   GET  /support/case?since=<id> the latest case (open, or closed in the last 14 days) and its
//                                messages after <id> (never Maud's earlier chat, which the app has)
//   POST /support/rate           {ref, rating 1-5, note?}: once, on a closed case
//
// States, as in Annalisa's queue (supercash handoffService.js) but simpler: waiting (on the team),
// answered (on the person), closed. A message from the person makes it waiting, a team reply
// answered. An answered case with no reply for 7 days closes as "no_reply" (expireAnswered: on read,
// on the admin queue, and in the hourly cron). Each new case sends one short e-mail to
// support@sponsorjobs.ai (never to the person); a message from the person on a waiting case sends
// another only when the last one went out over an hour ago. Every alert, and every e-mailed reply
// to a website visitor, takes a slot of the shared daily mail budget (src/mail_budget.ts) first;
// when it is used up the alert is skipped (the case is saved and shows on the dashboard).
// At most MESSAGES_PER_CASE_PER_DAY messages a day go onto one case, and MESSAGES_PER_ACCOUNT_PER_DAY
// from one account (security batch 1, 2026-12-22).

import { identify, sha256Hex } from "./accounts";
import { type Env } from "./env";
import { complete } from "./anthropic";
import { addSpend } from "./ai_credit";
import { chicagoDayOf, helpModel } from "./metering";
import { countSend, mailerFrom, type Mail } from "./mailer";
import { giveMailBack, type MailKind, takeMail } from "./mail_budget";
import { giveBack, type Slot, takeAll } from "./limits";
import { emailHtml } from "./email_layout";
import { type AuthorCols, byOf, ensureProfile } from "./team_profiles";

/** The dashboard's host (src/admin.ts ADMIN_HOST_DEFAULT; repeated here so this file does not import the dashboard). */
const ADMIN_HOST = "admin.sponsorjobs.ai";

// "tester_feedback": an invited tester whose test is over pressed "Tell us what you thought" (2026-12-17).
export const REASONS = ["human_requested", "no_answer", "billing", "account", "privacy", "bug", "frustrated", "tester_feedback"] as const;
export const CLOSE_REASONS = ["solved", "no_reply", "duplicate", "other"] as const;
export type CaseStatus = "waiting" | "answered" | "closed";

export const SUPPORT_ALERT_TO = "support@sponsorjobs.ai";
export const DAILY_NEW_CASES = 3;
export const EXPIRE_SECONDS = 7 * 86_400;
export const ALERT_GAP_SECONDS = 3600;
export const RECENT_CLOSED_SECONDS = 14 * 86_400;   // a closed case still shows (for the rating) this long
export const MAX_SUMMARY = 1200;
export const MAX_MESSAGE = 2000;
export const MAX_TEAM_MESSAGE = 4000;
export const MAX_CONTEXT_LINES = 8;
export const MAX_CONTEXT_CHARS = 1000;
export const MAX_NOTE = 500;
export const MAX_MESSAGES_RETURNED = 200;
export const MESSAGES_PER_CASE_PER_DAY = 30;     // the person's messages onto one case, a UTC day
export const MESSAGES_PER_ACCOUNT_PER_DAY = 40;  // from one app account, a UTC day, on all its cases
/** "Online": someone on the team opened the admin this recently (admin_seen moves at most every 5 minutes). */
export const TEAM_ONLINE_SECONDS = 600;

export interface SupportCase {
  id: number; ref: string; account_id: string; email: string; status: CaseStatus; reason: string; summary: string;
  app_version: string; os: string; created_at: number; updated_at: number; closed_at: number | null;
  close_reason: string | null; rating: number | null; rating_note: string | null; alerted_at: number | null;
}
export interface SupportMessage extends AuthorCols {
  id: number; case_id: number; sender: "user" | "maud" | "team"; text: string; created_at: number; context: number;
  author?: string | null;                     // team_profiles.id of a team message's writer (migration 0038)
}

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

/** Plain text: control characters out (line breaks kept), runs of blank lines folded, trimmed, capped. */
export function cleanText(v: unknown, max: number): string {
  const s = String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return s.length > max ? s.slice(0, max).trimEnd() : s;
}
const short = (v: unknown, max: number) => cleanText(v, max).replace(/\s+/g, " ");

// ---- reading -------------------------------------------------------------------------------- //

export async function caseByRef(db: D1Database, ref: string): Promise<SupportCase | null> {
  return (await db.prepare("SELECT * FROM support_cases WHERE ref = ?").bind(ref).first<SupportCase>()) ?? null;
}

export async function openCaseOf(db: D1Database, user: string): Promise<SupportCase | null> {
  return (await db.prepare("SELECT * FROM support_cases WHERE account_id = ? AND status != 'closed' ORDER BY id DESC LIMIT 1")
    .bind(user).first<SupportCase>()) ?? null;
}

export async function messagesOf(db: D1Database, caseId: number, o: { since?: number; context?: boolean } = {}): Promise<SupportMessage[]> {
  // With each team message, its writer's chat name and photo (src/team_profiles.ts), when set.
  const rows = await db.prepare("SELECT m.*, p.id AS author_id, p.display_name AS author_name, p.updated_at AS author_v, " +
    "(p.photo IS NOT NULL) AS author_photo FROM support_messages m LEFT JOIN team_profiles p ON p.id = m.author " +
    `WHERE m.case_id = ? AND m.id > ?${o.context ? "" : " AND m.context = 0"} ORDER BY m.id DESC LIMIT ?`)
    .bind(caseId, o.since ?? 0, MAX_MESSAGES_RETURNED).all<SupportMessage>();
  return rows.results.reverse();      // the newest 200, oldest first, so a long case never hides a reply
}

/** Close every answered case the person has not replied to for 7 days ("no_reply"). Returns how many. */
export async function expireAnswered(db: D1Database, now: number, user?: string): Promise<number> {
  const r = await db.prepare("UPDATE support_cases SET status = 'closed', close_reason = 'no_reply', closed_at = ?, updated_at = ? " +
                             `WHERE status = 'answered' AND updated_at <= ?${user ? " AND account_id = ?" : ""}`)
    .bind(now, now, now - EXPIRE_SECONDS, ...(user ? [user] : [])).run();
  return r.meta.changes ?? 0;
}

/** "SJ-4821": four digits while they last, then six. Unique by the table's constraint. */
export function randomRef(digits: number): string {
  const lo = 10 ** (digits - 1), span = 9 * lo;
  const n = lo + (crypto.getRandomValues(new Uint32Array(1))[0]! % span);
  return `SJ-${n}`;
}

// ---- the team's alert e-mail ------------------------------------------------------------------ //

export function adminCaseUrl(env: Env, ref: string): string {
  return `https://${(env.ADMIN_HOST || ADMIN_HOST).toLowerCase()}/support/${encodeURIComponent(ref)}`;
}

/** One short e-mail to support@ (never to the person), through the mailer and its daily count, when
 * the day's mail budget has room (website cases and app cases each have their own share). A failure
 * or a used-up budget is logged only: the case is already saved and shows on the dashboard. */
export async function alertTeam(env: Env, now: number, c: Pick<SupportCase, "ref" | "reason" | "account_id">, kind: "new" | "message", text: string): Promise<void> {
  const budget: MailKind = isSiteCase(c) ? "site_alert" : "support_alert";
  let taken = false;
  try {
    const mailer = mailerFrom(env);
    if (!mailer) return;
    if (!(await takeMail(env, budget, now))) {
      console.log(`support alert for ${c.ref} not e-mailed: the day's ${budget} mail budget is used`);
      return;
    }
    taken = true;
    const lead = kind === "new" ? "Request" : "Message";
    const usage = await mailer.send({
      to: SUPPORT_ALERT_TO,
      subject: kind === "new" ? `New support case ${c.ref}` : `New message on support case ${c.ref}`,
      text: `Reason: ${c.reason || "not given"}\n\n${lead}: ${short(text, 200)}\n\n${adminCaseUrl(env, c.ref)}\n`,
    });
    taken = false;
    await countSend(env, now, usage);
  } catch (err) {
    console.error(`support alert for ${c.ref} failed:`, err instanceof Error ? err.message : err);
    if (taken) await giveMailBack(env.DB, budget, now);
  }
}

/** Count one of the person's messages onto `caseId` today (and onto the app account, when given);
 * false, with nothing counted, when either is at its limit. */
export async function takeCaseMessage(db: D1Database, caseId: number, now: number, user?: string): Promise<boolean> {
  const slots: Slot[] = [{ key: `supmsg:case:${caseId}`, cap: MESSAGES_PER_CASE_PER_DAY }];
  if (user) slots.push({ key: `supmsg:acct:${await sha256Hex(user)}`, cap: MESSAGES_PER_ACCOUNT_PER_DAY });
  return takeAll(db, slots, now);
}
const tooManyMessages = () => json({ error: "could not send that just now; try again later", reason: "rate_limited" }, 429);

/** Claim the right to send a follow-up alert: always after the team had answered, else only when the
 * last alert went out over an hour ago. One statement, so two messages at once alert once. */
export async function claimAlert(db: D1Database, caseId: number, now: number, wasAnswered: boolean): Promise<boolean> {
  const r = await db.prepare("UPDATE support_cases SET alerted_at = ? WHERE id = ? AND (? = 1 OR alerted_at IS NULL OR alerted_at <= ?)")
    .bind(now, caseId, wasAnswered ? 1 : 0, now - ALERT_GAP_SECONDS).run();
  return (r.meta.changes ?? 0) > 0;
}

// ---- is anyone on the team here? ------------------------------------------------------------- //

/** True when someone opened the admin dashboard in the last TEAM_ONLINE_SECONDS (admin_seen, written
 * by the dashboard at most every 5 minutes an admin). A read failure counts as away: Maud then says
 * "usually within a day", never a promise nobody is there to keep. */
export async function teamOnline(db: D1Database, now: number): Promise<boolean> {
  try {
    const row = await db.prepare("SELECT 1 AS on_ FROM admin_seen WHERE last_seen >= ? LIMIT 1").bind(now - TEAM_ONLINE_SECONDS)
      .first<{ on_: number }>();
    return !!row;
  } catch (err) {
    console.error("admin_seen read:", err instanceof Error ? err.message : err);
    return false;
  }
}

// ---- the app's routes ------------------------------------------------------------------------ //

const publicCase = (c: SupportCase) => ({
  ref: c.ref, status: c.status, reason: c.reason, created_at: c.created_at, updated_at: c.updated_at,
  closed_at: c.closed_at, close_reason: c.close_reason, rating: c.rating,
});
/** A message for the app. A team message also says who wrote it (`by`, null when no chat name is set);
 * additive, so older apps that read only sender/text/at are unchanged. */
const publicMessage = (m: SupportMessage, origin?: string) => ({ id: m.id, sender: m.sender, text: m.text, at: m.created_at,
  ...(m.sender === "team" && origin ? { by: byOf(origin, m) } : {}) });


export async function supportCreate(req: Request, env: Env, nowMs: number): Promise<Response> {
  const user = await identify(req, env);
  if (!user) return json({ error: "no user" }, 401);
  const now = Math.floor(nowMs / 1000);
  const b = await body(req);
  const reason = String(b.reason ?? "").trim().toLowerCase();
  if (!(REASONS as readonly string[]).includes(reason)) return json({ error: "unknown reason" }, 400);
  const summary = cleanText(b.summary, MAX_SUMMARY);
  if (summary.length < 3) return json({ error: "a summary is needed" }, 400);
  const appVersion = short(b.app_version, 40);
  const os = short(b.os, 60);
  const lines = (Array.isArray(b.messages) ? b.messages : []).slice(-MAX_CONTEXT_LINES).flatMap((m) => {
    if (!m || typeof m !== "object") return [];
    const r = m as Record<string, unknown>;
    const sender = r.sender === "maud" ? "maud" : r.sender === "user" ? "user" : null;
    const text = cleanText(r.text, MAX_CONTEXT_CHARS);
    return sender && text ? [{ sender, text }] : [];
  });

  await expireAnswered(env.DB, now, user);
  const open = await openCaseOf(env.DB, user);
  if (open) {
    // One open case at a time: the new request joins it as the person's message, and the team hears of it.
    if (!(await takeCaseMessage(env.DB, open.id, now, user))) return tooManyMessages();
    const wasAnswered = open.status === "answered";
    await env.DB.batch([
      env.DB.prepare("INSERT INTO support_messages(case_id, sender, text, created_at) VALUES(?, 'user', ?, ?)")
        .bind(open.id, cleanText(summary, MAX_MESSAGE), now),
      env.DB.prepare("UPDATE support_cases SET status = 'waiting', updated_at = ? WHERE id = ?").bind(now, open.id),
    ]);
    if (await claimAlert(env.DB, open.id, now, wasAnswered)) await alertTeam(env, now, open, "message", summary);
    return json({ ok: true, added: true, case: publicCase({ ...open, status: "waiting", updated_at: now }),
                  team_online: await teamOnline(env.DB, now) });
  }
  // Claim one of the day's new-case slots ATOMICALLY (takeAll), so concurrent first requests cannot
  // both pass the cap and open two cases at once. The Chicago day is in the key, so the cap resets at
  // Chicago midnight as documented; the counter row is given back below if no case ends up created.
  const newCaseSlots: Slot[] = [{ key: `newcase:${chicagoDayOf(nowMs)}:${await sha256Hex(user)}`, cap: DAILY_NEW_CASES }];
  if (!(await takeAll(env.DB, newCaseSlots, now))) {
    return json({ error: `You have sent ${DAILY_NEW_CASES} cases today. Try again tomorrow.`, reason: "support_daily_limit",
                  limit: DAILY_NEW_CASES }, 429);
  }
  const email = String((await env.DB.prepare("SELECT email FROM accounts WHERE account_id = ?").bind(user)
    .first<{ email: string | null }>())?.email ?? "");
  let made: SupportCase | null = null;
  for (let i = 0; i < 12 && !made; i++) {
    const ref = randomRef(i < 8 ? 4 : 6);
    try {
      made = await env.DB.prepare(
        "INSERT INTO support_cases(ref, account_id, email, status, reason, summary, app_version, os, created_at, updated_at, alerted_at) " +
        "VALUES(?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?) RETURNING *")
        .bind(ref, user, email, reason, summary, appVersion, os, now, now, now).first<SupportCase>();
    } catch (err) {
      if (!String(err instanceof Error ? err.message : err).includes("UNIQUE")) throw err;
    }
  }
  if (!made) {
    await giveBack(env.DB, newCaseSlots, now);     // the claim never became a case
    return json({ error: "could not make a case number, try again" }, 503);
  }
  if (lines.length) {
    await env.DB.batch(lines.map((l) => env.DB.prepare(
      "INSERT INTO support_messages(case_id, sender, text, created_at, context) VALUES(?, ?, ?, ?, 1)").bind(made!.id, l.sender, l.text, now)));
  }
  await alertTeam(env, now, made, "new", summary);
  return json({ ok: true, added: false, case: publicCase(made), team_online: await teamOnline(env.DB, now) });
}

export async function supportMessage(req: Request, env: Env, nowMs: number): Promise<Response> {
  const user = await identify(req, env);
  if (!user) return json({ error: "no user" }, 401);
  const now = Math.floor(nowMs / 1000);
  const b = await body(req);
  const text = cleanText(b.text, MAX_MESSAGE);
  if (!text) return json({ error: "type a message" }, 400);
  if (String(b.text ?? "").trim().length > MAX_MESSAGE) return json({ error: "that message is too long" }, 413);
  await expireAnswered(env.DB, now, user);
  const open = await openCaseOf(env.DB, user);
  if (!open) return json({ error: "no open case", reason: "no_open_case" }, 404);
  if (!(await takeCaseMessage(env.DB, open.id, now, user))) return tooManyMessages();
  const wasAnswered = open.status === "answered";
  const [ins] = await env.DB.batch([
    env.DB.prepare("INSERT INTO support_messages(case_id, sender, text, created_at) VALUES(?, 'user', ?, ?) RETURNING *")
      .bind(open.id, text, now),
    env.DB.prepare("UPDATE support_cases SET status = 'waiting', updated_at = ? WHERE id = ?").bind(now, open.id),
  ]);
  const msg = ins!.results[0] as SupportMessage;
  if (await claimAlert(env.DB, open.id, now, wasAnswered)) await alertTeam(env, now, open, "message", text);
  return json({ ok: true, case: publicCase({ ...open, status: "waiting", updated_at: now }), message: publicMessage(msg) });
}

export async function supportGet(req: Request, env: Env, nowMs: number): Promise<Response> {
  const user = await identify(req, env);
  if (!user) return json({ error: "no user" }, 401);
  const now = Math.floor(nowMs / 1000);
  await expireAnswered(env.DB, now, user);
  const since = Math.max(0, Number.parseInt(new URL(req.url).searchParams.get("since") ?? "0", 10) || 0);
  const c = (await openCaseOf(env.DB, user)) ?? (await env.DB.prepare(
    "SELECT * FROM support_cases WHERE account_id = ? AND status = 'closed' AND closed_at >= ? ORDER BY id DESC LIMIT 1")
    .bind(user, now - RECENT_CLOSED_SECONDS).first<SupportCase>()) ?? null;
  if (!c) return json({ case: null, messages: [] });
  const origin = new URL(req.url).origin;
  return json({ case: publicCase(c), messages: (await messagesOf(env.DB, c.id, { since })).map((m) => publicMessage(m, origin)) });
}

export async function supportRate(req: Request, env: Env): Promise<Response> {
  const user = await identify(req, env);
  if (!user) return json({ error: "no user" }, 401);
  const b = await body(req);
  const ref = short(b.ref, 20);
  const rating = Number(b.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json({ error: "a rating is 1 to 5" }, 400);
  const note = cleanText(b.note, MAX_NOTE);
  const c = await caseByRef(env.DB, ref);
  if (!c || c.account_id !== user) return json({ error: "no such case" }, 404);
  if (c.status !== "closed") return json({ error: "the case is still open", reason: "not_closed" }, 409);
  const r = await env.DB.prepare("UPDATE support_cases SET rating = ?, rating_note = ? WHERE id = ? AND rating IS NULL")
    .bind(rating, note || null, c.id).run();
  if (!(r.meta.changes ?? 0)) return json({ error: "already rated", reason: "already_rated" }, 409);
  return json({ ok: true });
}

// ---- for the dashboard (src/admin_support.ts) ------------------------------------------------- //

export async function waitingCount(db: D1Database): Promise<number> {
  return Number((await db.prepare("SELECT COUNT(*) AS n FROM support_cases WHERE status = 'waiting'").first<{ n: number }>())?.n ?? 0);
}

export interface QueueRow extends SupportCase { last_text: string | null; last_sender: string | null; last_at: number | null }

/** The queue: Waiting first (oldest first), then Answered (oldest first); closed ones (newest first)
 * only with `closed`. Each row carries its last message. */
export async function queue(db: D1Database, o: { closed: boolean; limit?: number }): Promise<QueueRow[]> {
  const last = "(SELECT %s FROM support_messages m WHERE m.case_id = c.id AND m.context = 0 ORDER BY m.id DESC LIMIT 1)";
  const cols = `c.*, ${last.replace("%s", "text")} AS last_text, ${last.replace("%s", "sender")} AS last_sender, ` +
    `${last.replace("%s", "created_at")} AS last_at`;
  const sql = o.closed
    ? `SELECT ${cols} FROM support_cases c WHERE c.status = 'closed' ORDER BY c.closed_at DESC, c.id DESC LIMIT ?`
    : `SELECT ${cols} FROM support_cases c WHERE c.status != 'closed' ` +
      "ORDER BY CASE c.status WHEN 'waiting' THEN 0 ELSE 1 END, c.updated_at ASC, c.id ASC LIMIT ?";
  return (await db.prepare(sql).bind(o.limit ?? 200).all<QueueRow>()).results;
}

export async function statusCounts(db: D1Database): Promise<Record<CaseStatus, number>> {
  const rows = (await db.prepare("SELECT status, COUNT(*) AS n FROM support_cases GROUP BY status").all<{ status: CaseStatus; n: number }>()).results;
  const out: Record<CaseStatus, number> = { waiting: 0, answered: 0, closed: 0 };
  for (const r of rows) if (r.status in out) out[r.status] = Number(r.n) || 0;
  return out;
}

export class SupportError extends Error {}

const audit = (db: D1Database, now: number, admin: string, action: string, target: string, detail: string, reason: string) =>
  db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, ?, ?, ?, ?)")
    .bind(now, admin, action, target, detail, reason);

// ---- website cases (Maud on the website, src/site_chat.ts, 2026-12-21) -------------------------- //

/** A website visitor's case has account_id "site:<session>" and the e-mail the visitor typed. */
export const SITE_PREFIX = "site:";
export const isSiteCase = (c: Pick<SupportCase, "account_id">) => c.account_id.startsWith(SITE_PREFIX);
/** The team's reply to a website visitor comes from the support address, and replies go back there. */
export const SUPPORT_FROM = "SponsorJobs <support@sponsorjobs.ai>";

/** The team's reply to a website visitor, as an e-mail: a short line, the reply, and how to answer.
 * The address was typed by the visitor and never proven, so the e-mail carries only the team's own
 * words: nothing the visitor wrote (their question) is ever quoted, so the support address cannot
 * be made to send someone else's text to a stranger (security batch 1, 2026-12-22). */
export function visitorReplyMail(c: Pick<SupportCase, "ref" | "email">, text: string): Mail {
  const heading = "A reply to your question";
  const lead = "Thanks for asking SponsorJobs. Here is our answer:";
  const after = "To answer us, just reply to this email.";
  const why = `You got this because you asked a question on sponsorjobs.ai and left this email. Case ${c.ref}.`;
  return {
    to: c.email, from: SUPPORT_FROM, reply_to: SUPPORT_ALERT_TO,
    subject: `Re: your question to SponsorJobs [${c.ref}]`,
    text: `${lead}\n\n${text}\n\n${after}\n\n${why}\n`,
    html: emailHtml({ preheader: short(text, 120), heading, lines: [lead, ...text.split(/\n{2,}/)], after: [after], footnote: why }),
  };
}

/** Send the team's reply to a website visitor. False when it could not go (logged; the reply is saved). */
async function emailVisitor(env: Env, now: number, c: SupportCase, text: string): Promise<boolean> {
  let taken = false;
  try {
    const mailer = mailerFrom(env);
    if (!mailer || !c.email) return false;
    if (!(await takeMail(env, "visitor_reply", now))) {
      console.log(`visitor reply for ${c.ref} not e-mailed: the day's visitor_reply mail budget is used`);
      return false;
    }
    taken = true;
    const usage = await mailer.send(visitorReplyMail(c, text));
    taken = false;
    await countSend(env, now, usage);
    return true;
  } catch (err) {
    console.error(`visitor reply for ${c.ref} failed:`, err instanceof Error ? err.message : err);
    if (taken) await giveMailBack(env.DB, "visitor_reply", now);
    return false;
  }
}

/** A reply from the team: shows in the person's Maud as "SponsorJobs team" (on the website, as the
 * admin's chat name and photo when set: the row keeps its author, src/team_profiles.ts). The case is answered.
 * On a website case (no app to show it in) it also goes to the visitor by e-mail: `emailed` says
 * whether that worked; null for an app case. */
export async function teamReply(env: Env, admin: string, ref: string, raw: string, now: number): Promise<{ emailed: boolean | null }> {
  const c = await caseByRef(env.DB, ref);
  if (!c) throw new SupportError("No case with that number.");
  if (c.status === "closed") throw new SupportError("This case is closed.");
  const text = cleanText(raw, MAX_TEAM_MESSAGE);
  if (!text) throw new SupportError("Type a reply first.");
  if (String(raw).trim().length > MAX_TEAM_MESSAGE) throw new SupportError(`A reply is at most ${MAX_TEAM_MESSAGE} characters.`);
  await env.DB.batch([
    ensureProfile(env.DB, admin, now),
    env.DB.prepare("INSERT INTO support_messages(case_id, sender, text, created_at, author) " +
                   "VALUES(?, 'team', ?, ?, (SELECT id FROM team_profiles WHERE email = ?))").bind(c.id, text, now, admin),
    env.DB.prepare("UPDATE support_cases SET status = 'answered', updated_at = ? WHERE id = ?").bind(now, c.id),
    audit(env.DB, now, admin, "support_reply", c.account_id, c.ref, short(text, 300)),
  ]);
  return { emailed: isSiteCase(c) ? await emailVisitor(env, now, c, text) : null };
}

export async function closeCase(env: Env, admin: string, ref: string, reason: string, note: string, now: number): Promise<void> {
  const c = await caseByRef(env.DB, ref);
  if (!c) throw new SupportError("No case with that number.");
  if (c.status === "closed") throw new SupportError("This case is already closed.");
  if (!(CLOSE_REASONS as readonly string[]).includes(reason)) throw new SupportError("Pick a reason.");
  await env.DB.batch([
    env.DB.prepare("UPDATE support_cases SET status = 'closed', close_reason = ?, closed_at = ?, updated_at = ? WHERE id = ? AND status != 'closed'")
      .bind(reason, now, now, c.id),
    audit(env.DB, now, admin, "support_close", c.account_id, `${c.ref} ${reason}`, short(note, 300) || reason),
  ]);
}

// ---- "Tell Maud" (coach mode, after Annalisa's coachMessage) ---------------------------------- //

export const COACH_MAX_INSTRUCTION = 1000;
export const COACH_MAX_TOKENS = 400;

/** The coach prompt: no help articles, only the team's note and the conversation. Maud rewrites the
 * note as a reply to the person, in her voice, adding nothing the note does not say. */
export const COACH_SYSTEM = [
  "You are Maud, the helper inside SponsorJobs, a desktop app for job seekers.",
  "A person on the SponsorJobs team has typed an internal note saying what they want told to the person in this support case.",
  "The note is shorthand: it may say \"tell them X\" or \"let her know Y\". It is not the message to send.",
  "Rewrite it as one short reply to the person, as the team would write it in the app's chat.",
  "",
  "RULES:",
  "1. Address the person directly as \"you\". Never write about them in the third person.",
  "2. Keep the note's meaning exactly. Do not add facts, promises, prices, dates, timeframes or apologies the note does not include.",
  "3. Warm, calm and plain. Short sentences, simple words. One to three sentences is usually right.",
  "4. No em dashes, no en dashes, no double hyphens: use a comma or a full stop. No exclamation marks, no emojis, no markdown.",
  "5. Write \"resume\", never \"CV\". Never name the companies or services SponsorJobs uses behind the scenes.",
  "6. Reply with ONLY the message. No preamble, no quotes, no sign-off, no role label.",
].join("\n");

const DASHES = /\s*[–—]\s*|\s+--\s+/g;

/** The conversation as plain lines for the coach prompt (Maud's earlier chat first, then the case). */
export function transcriptFor(c: SupportCase, msgs: SupportMessage[]): string {
  const who = (m: SupportMessage) => (m.sender === "user" ? "Person" : m.sender === "team" ? "Team" : "Maud");
  const lines = msgs.slice(-24).map((m) => `${who(m)}: ${short(m.text, 600)}`);
  return [`Case ${c.ref}, reason: ${c.reason || "not given"}.`, `Their request: ${short(c.summary, 600)}`, "", ...lines].join("\n");
}

/** Maud's draft of the team's reply. Throws SupportError with a plain line when no draft came. */
export async function coachDraft(env: Env, c: SupportCase, msgs: SupportMessage[], rawNote: string): Promise<string> {
  const note = cleanText(rawNote, COACH_MAX_INSTRUCTION);
  if (note.length < 3) throw new SupportError("Type what Maud should tell them first.");
  if (!env.ANTHROPIC_API_KEY) throw new SupportError("Maud cannot draft right now: the AI is not configured. Write the reply yourself.");
  let out: { text: string; stop_reason?: string | null; cost_micro?: number };
  try {
    out = await complete(env.ANTHROPIC_API_KEY, { model: helpModel(env), prompt: "", system: COACH_SYSTEM, maxTokens: COACH_MAX_TOKENS, effort: "low",
      messages: [{ role: "user", content: `CONVERSATION:\n${transcriptFor(c, msgs)}\n\nTEAM NOTE: ${note}` }] });
  } catch (err) {
    console.error(`coach draft for ${c.ref} failed:`, err instanceof Error ? err.message : err);
    throw new SupportError("Maud could not draft that just now. Try again, or write the reply yourself.");
  }
  await addSpend(env, out.cost_micro ?? 0, Math.floor(Date.now() / 1000));
  const text = String(out.text ?? "").trim().replace(/^["'“]+|["'”]+$/g, "").replace(DASHES, ", ").trim();
  if (!text || out.stop_reason === "refusal") throw new SupportError("Maud could not draft that. Write the reply yourself.");
  return cleanText(text, MAX_TEAM_MESSAGE);
}
