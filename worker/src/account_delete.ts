// Delete an account (2026-12-16): the person's own "Delete account" in the app's Settings
// (POST /account/delete) and the admin dashboard's "Delete user" share this one function.
//
// What happens, in order:
//  1. Every subscription of the account that has not ended is cancelled on Stripe at once (not at
//     the period end). If that fails, nothing is deleted and the caller says "try again": deleting
//     first would leave a plan that keeps charging a card with no account behind it. Stripe keeps
//     its own customer, invoice and payment records (it must, for tax and disputes); we do not
//     delete the Stripe customer.
//  2. A live interview room still open is ended (best effort), so it does not run on.
//  3. In ONE batch (one transaction): every row keyed to the account goes, from every table that
//     can hold one (the list below follows worker/migrations/*.sql; test/account_delete.test.ts
//     scans every table and column to prove nothing is left), and its tokens with it (signed out
//     everywhere). Two things stay, neither naming the person:
//       - trial_claims keeps its hashed e-mail and device keys with the account id blanked, so a
//         deleted and re-made account cannot start a second free trial;
//       - deleted_accounts (migrations/0031) keeps the sha256 of the random account id, so a late
//         Stripe webhook for it is ignored instead of writing new rows;
//     and one admin_actions row records that the account was deleted, by whom ("self" or the admin's
//     Access e-mail), with no e-mail or name in it. Earlier admin_actions rows stay too: that log is
//     never edited (migrations/0011), and it holds only the random id.

import { sha256Hex } from "./accounts";
import { billingFrom, StripeError, stripeCall } from "./billing";
import type { Env } from "./env";
import { endConversation } from "./tavus";

/** The plan could not be cancelled, so nothing was deleted. */
export class DeleteBlocked extends Error {}

export interface DeleteResult { subscriptions_cancelled: number; tokens_revoked: number }

/** Subscription statuses that are already over: nothing to cancel. */
const ENDED = new Set(["canceled", "incomplete_expired"]);

/** Every table with a column that holds the account id, and that column. Keep in step with
 * worker/migrations (the test fails when a new table holds an account id and is not here). */
export const ACCOUNT_TABLES: ReadonlyArray<readonly [table: string, column: string]> = [
  ["usage", "user"], ["users", "user"], ["avatar_sessions", "user"],
  ["mail_aliases", "user"], ["mail_events", "user"], ["mail_messages", "user"], ["alias_retired", "user"],
  ["sign_limits", "user"], ["sign_sites", "user"], ["agent_runs", "user"],
  ["subscriptions", "user"], ["student_verifications", "user"], ["student_codes", "user"],
  ["credit_lots", "user"], ["paid_grants", "user"], ["build_claims", "user"],
  ["telegram_links", "account"], ["telegram_chats", "account"], ["telegram_events", "account"],
  ["telegram_sends", "account"], ["telegram_files", "account"], ["autofill_events", "account"],
  ["oauth_states", "account_id"], ["preview_reads", "account_id"], ["support_cases", "account_id"],
  // Maud's help questions and feedback reports counted a day (0030, 0033); help_gaps holds no account id
  ["help_usage", "user"],
  // crash reports the person sent signed in (0044); one sent with no account holds no account id
  ["crash_reports", "account_id"],
  ["tokens", "account_id"], ["accounts", "account_id"],
];

/** Whether this account id was deleted (a late webhook for it is then ignored). */
export async function wasDeleted(db: D1Database, accountId: string): Promise<boolean> {
  if (!accountId) return false;
  return Boolean(await db.prepare("SELECT 1 AS x FROM deleted_accounts WHERE id_hash = ?")
    .bind(await sha256Hex(accountId)).first());
}

/** Cancel one Stripe subscription now. A subscription Stripe no longer has, or one already ended,
 * counts as cancelled. */
async function cancelNow(env: Env, id: string): Promise<boolean> {
  const b = billingFrom(env);
  if (!b) throw new DeleteBlocked("billing is not configured, so the plan cannot be cancelled");
  const path = `/subscriptions/${encodeURIComponent(id)}`;
  try {
    await stripeCall(b, "DELETE", path);
    return true;
  } catch (err) {
    if (err instanceof StripeError && err.status === 404) return false;
    // Stripe refuses to cancel a subscription that already ended: check before giving up.
    try {
      const cur = await stripeCall(b, "GET", path);
      if (ENDED.has(String(cur.status ?? ""))) return false;
    } catch (again) {
      if (again instanceof StripeError && again.status === 404) return false;
    }
    console.error(`account delete: cancelling a subscription failed:`, err instanceof Error ? err.message : err);
    throw new DeleteBlocked("the plan could not be cancelled");
  }
}

/** Delete an account and everything keyed to it (see the file header). `by` is "self" or the
 * admin's Access e-mail; `reason` is the admin's typed reason ("" for self). Returns null when there
 * is no such account. Throws DeleteBlocked, with nothing deleted, when a plan cannot be cancelled. */
export async function deleteAccount(env: Env, accountId: string, now: number,
                                    by: { who: string; reason?: string }): Promise<DeleteResult | null> {
  const db = env.DB;
  const acct = await db.prepare("SELECT email FROM accounts WHERE account_id = ?").bind(accountId)
    .first<{ email: string | null }>();
  if (!acct) return null;

  // 1. Plans first: a failure here stops everything.
  const subs = (await db.prepare("SELECT id, status FROM subscriptions WHERE user = ?").bind(accountId)
    .all<{ id: string; status: string }>()).results.filter((s) => !ENDED.has(s.status));
  let cancelled = 0;
  for (const s of subs) if (await cancelNow(env, s.id)) cancelled++;

  // 2. An open live interview room: end it on Tavus, best effort.
  const key = env.TAVUS_API_KEY;
  if (key) {
    const open = (await db.prepare("SELECT conversation_id FROM avatar_sessions WHERE user = ? AND ended = 0 AND settled = 0")
      .bind(accountId).all<{ conversation_id: string }>()).results;
    for (const r of open) {
      try { await endConversation(key, r.conversation_id); } catch { /* already over */ }
    }
  }

  // 2b. The minidumps of the crash reports the account sent (src/crashes.ts), best effort.
  if (env.CRASH_BUCKET) {
    const dumps = (await db.prepare("SELECT dump_key FROM crash_reports WHERE account_id = ? AND dump_key IS NOT NULL")
      .bind(accountId).all<{ dump_key: string }>()).results.map((r) => r.dump_key);
    try { if (dumps.length) await env.CRASH_BUCKET.delete(dumps); } catch { /* the rows still go */ }
  }

  // 3. The rows. Hashed keys the account's e-mail, school e-mail and id were counted under.
  const email = acct.email ?? "";
  const eh = email ? await sha256Hex(email) : "";
  const uh = await sha256Hex(accountId);
  const school = (await db.prepare(
    "SELECT email_hash FROM student_verifications WHERE user = ?1 UNION SELECT email_hash FROM student_codes WHERE user = ?1")
    .bind(accountId).all<{ email_hash: string }>()).results.map((r) => `se:${r.email_hash}`);
  const tokens = await db.prepare("SELECT COUNT(*) AS n FROM tokens WHERE account_id = ?").bind(accountId)
    .first<{ n: number }>();

  const stmts: D1PreparedStatement[] = [
    // a support case's messages go with it (they are keyed by the case, not the account)
    db.prepare("DELETE FROM support_messages WHERE case_id IN (SELECT id FROM support_cases WHERE account_id = ?)").bind(accountId),
    ...ACCOUNT_TABLES.map(([t, c]) => db.prepare(`DELETE FROM ${t} WHERE ${c} = ?`).bind(accountId)),
    // Counters keyed by the id ("u:" signatures a day, "r:" apply runs a day) or its hash.
    db.prepare("DELETE FROM sign_daily WHERE key IN (?, ?)").bind(`u:${accountId}`, `r:${accountId}`),
    db.prepare("DELETE FROM send_limits WHERE key = ?").bind(`su:${uh}`),
    // Keep the trial claim (hashed e-mail / device) so a re-made account gets no second trial.
    db.prepare("UPDATE trial_claims SET account_id = '' WHERE account_id = ?").bind(accountId),
    db.prepare("INSERT OR IGNORE INTO deleted_accounts(id_hash, at) VALUES(?, ?)").bind(uh, now),
    db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, 'delete_account', ?, ?, ?)")
      .bind(now, by.who, accountId, cancelled ? `plan cancelled (${cancelled})` : "", (by.reason ?? "").slice(0, 300)),
  ];
  for (const k of school) stmts.push(db.prepare("DELETE FROM send_limits WHERE key = ?").bind(k));
  // the day's document count (src/documents.ts): a number, but it names the account
  stmts.push(db.prepare("DELETE FROM limit_counts WHERE key = ?").bind(`doc:${accountId}`));
  // the student code's daily counts (src/student.ts) and the day's help answers, keyed by the id's hash
  stmts.push(db.prepare("DELETE FROM limit_counts WHERE key IN (?, ?, ?)").bind(`stusend:${uh}`, `stufail:${uh}`, `helpacct:${uh}`));
  if (email) {
    stmts.push(
      db.prepare("DELETE FROM signin_codes WHERE email = ?").bind(email),
      db.prepare("DELETE FROM email_codes WHERE email = ?").bind(email),
      // By prefix (D1 refuses a LIKE pattern this long): the per-network keys end in a network hash.
      db.prepare("DELETE FROM send_limits WHERE key = ?1 OR substr(key, 1, length(?2)) = ?2").bind(`e:${eh}`, `ei:${eh}:`),
      db.prepare("DELETE FROM limit_counts WHERE key = ?1 OR substr(key, 1, length(?2)) = ?2").bind(`codefail:${eh}`, `codefailnet:${eh}:`),
      db.prepare("DELETE FROM limit_counts WHERE key IN (?, ?)").bind(`codesend:${eh}`, `codesendmore:${eh}`),
      db.prepare("DELETE FROM limit_counts WHERE substr(key, 1, length(?1)) = ?1 OR substr(key, 1, length(?2)) = ?2")
        .bind(`codesendfrom:${eh}:`, `signedfrom:${eh}:`),
    );
  }
  await db.batch(stmts);
  return { subscriptions_cancelled: cancelled, tokens_revoked: tokens?.n ?? 0 };
}
