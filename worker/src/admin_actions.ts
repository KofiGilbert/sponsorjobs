// The admin dashboard's few write actions. Everything else on admin.sponsorjobs.ai is read-only.
//
// Every action is a POST from the dashboard's own pages (same origin, checked), carries a typed
// reason, and writes one admin_actions row in the same batch as the change, so nothing changes
// without a record of who, what, to whom and why. The two that hurt if pressed by mistake
// (suspending an account, pausing the trial AI) also need a typed confirmation word.
//
//   give_plan        a month of Student, Standard or Pro, free: the plan's allowances for 30 days
//                    (grantPassOnce, the same grant a one-time purchase used). It never renews and
//                    nothing is charged; a running period is extended by 30 days.
//   add_interviews   add 1 to 10 live interviews as never-expiring credit (addCreditOnce)
//   suspend          the account's tokens stop resolving (signed out everywhere) until restored
//   unsuspend        restore it; the same tokens work again
//   delete           delete the account for good (src/account_delete.ts, the same function the
//                    person's own "Delete account" uses): any plan is cancelled on Stripe at once,
//                    every row keyed to it goes, signed out everywhere. Needs DELETE typed.
//   set_free_pool    the free trial's shared daily token limit: the deploy's value, a number, or 0 (paused)
//   set_mail_limit   the e-mail plan's daily limit (src/mail_budget.ts), which every mail budget is a share of
//   test_alert       a test row the Notifications column shows for ten minutes (src/outage.ts)
//
// Refunds and disputes stay in Stripe: the dashboard links there and never moves money.

import type { Env } from "./env";
import { DeleteBlocked, deleteAccount } from "./account_delete";
import { INTERVIEW_SECONDS, PLANS, SUBSCRIPTION_PLANS } from "./metering";
import { sendTestAlert } from "./outage";
import { addCreditOnce, FREE_POOL_CAP_KEY, grantPassOnce } from "./store";
import { MAIL_LIMIT_KEY, MAX_MAIL_DAILY_LIMIT, MIN_MAIL_DAILY_LIMIT } from "./mail_budget";

export const REASON_MAX = 300;
export const MAX_INTERVIEWS = 10;
export const MAX_POOL_TOKENS = 100_000_000;
/** The plans a month can be given of: the monthly ones on sale (Student, Standard, Pro). */
export const GIFT_PLANS: readonly string[] = SUBSCRIPTION_PLANS.filter((p) => PLANS[p]!.interval === "monthly");
export const GIFT_LABEL: Record<string, string> = { student_monthly: "Student", standard_monthly: "Standard", pro_monthly: "Pro" };

/** A POST counts only when the browser says it came from this host (see admin.ts). */
export function sameOrigin(req: Request): boolean {
  const url = new URL(req.url);
  return req.headers.get("origin") === url.origin || req.headers.get("sec-fetch-site") === "same-origin";
}

/** The posted form; a body over `max` characters reads as empty (4,000; the Testers page's pasted
 * e-mail list may be longer). */
export async function formOf(req: Request, max = 4000): Promise<URLSearchParams> {
  const text = await req.text();
  return new URLSearchParams(text.length > max ? "" : text);
}

export class ActionError extends Error {}

function reasonOf(f: URLSearchParams): string {
  const r = (f.get("reason") ?? "").replace(/\s+/g, " ").trim();
  if (r.length < 3) throw new ActionError("Type a short reason first.");
  return r.slice(0, REASON_MAX);
}

const audit = (db: D1Database, now: number, admin: string, action: string, target: string, detail: string, reason: string) =>
  db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, ?, ?, ?, ?)")
    .bind(now, admin, action, target, detail, reason);
/** The audit row for the statement just before it in the same batch, written only when that
 * statement changed something (a batch is one transaction, so changes() is that statement's). */
const auditIfChanged = (db: D1Database, now: number, admin: string, action: string, target: string, reason: string) =>
  db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) SELECT ?, ?, ?, ?, '', ? WHERE changes() > 0")
    .bind(now, admin, action, target, reason);

async function mustExist(db: D1Database, id: string): Promise<void> {
  const row = await db.prepare("SELECT 1 AS ok FROM accounts WHERE account_id = ?").bind(id).first();
  if (!row) throw new ActionError("No account with that id.");
}

/** Run one account action; returns the line shown on the person's page afterwards. */
export async function accountAction(env: Env, admin: string, id: string, action: string, f: URLSearchParams,
                                    now: number): Promise<string> {
  const db = env.DB;
  await mustExist(db, id);
  if (action === "give-plan") {
    const plan = f.get("plan") ?? "";
    if (!GIFT_PLANS.includes(plan)) throw new ActionError("Pick a plan.");
    const reason = reasonOf(f);
    const ok = await grantPassOnce(db, `admin:${crypto.randomUUID()}`, id, plan, now);
    if (!ok) throw new ActionError("The plan was not given. Try again.");
    await audit(db, now, admin, "give_plan", id, plan, reason).run();
    return `${GIFT_LABEL[plan] ?? plan} given for 30 days.`;
  }
  if (action === "add-interviews") {
    const n = Number.parseInt(f.get("interviews") ?? "", 10);
    if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVIEWS) throw new ActionError(`Pick 1 to ${MAX_INTERVIEWS} interviews.`);
    const reason = reasonOf(f);
    const ok = await addCreditOnce(db, `admin:${crypto.randomUUID()}`, id, n * INTERVIEW_SECONDS, now);
    if (!ok) throw new ActionError("The interviews were not added. Try again.");
    await audit(db, now, admin, "add_interviews", id, `${n} interview${n === 1 ? "" : "s"}`, reason).run();
    return `${n} interview${n === 1 ? "" : "s"} added.`;
  }
  if (action === "suspend") {
    const reason = reasonOf(f);
    if ((f.get("confirm") ?? "").trim() !== "SUSPEND") throw new ActionError('Type SUSPEND to confirm.');
    const [upd] = await db.batch([
      db.prepare("UPDATE accounts SET suspended_at = ? WHERE account_id = ? AND suspended_at IS NULL").bind(now, id),
      auditIfChanged(db, now, admin, "suspend", id, reason),
    ]);
    if (!(upd!.meta.changes ?? 0)) throw new ActionError("That account is already suspended.");
    return "Account suspended. It is signed out everywhere until you restore it.";
  }
  if (action === "unsuspend") {
    const reason = reasonOf(f);
    const [upd] = await db.batch([
      db.prepare("UPDATE accounts SET suspended_at = NULL WHERE account_id = ? AND suspended_at IS NOT NULL").bind(id),
      auditIfChanged(db, now, admin, "unsuspend", id, reason),
    ]);
    if (!(upd!.meta.changes ?? 0)) throw new ActionError("That account is not suspended.");
    return "Account restored.";
  }
  if (action === "delete") {
    const reason = reasonOf(f);
    if ((f.get("confirm") ?? "").trim() !== "DELETE") throw new ActionError("Type DELETE to confirm.");
    let r;
    try {
      r = await deleteAccount(env, id, now, { who: admin, reason });
    } catch (e) {
      if (e instanceof DeleteBlocked) throw new ActionError("The plan could not be cancelled, so nothing was deleted. Try again.");
      throw e;
    }
    if (!r) throw new ActionError("No account with that id.");
    return r.subscriptions_cancelled ? "Account deleted. Its plan was cancelled." : "Account deleted.";
  }
  throw new ActionError("Unknown action.");
}

/** The trial AI's shared daily limit: mode "default" (the deploy's value), "custom" (a number) or
 * "paused" (0, needs PAUSE typed). */
export async function setFreePool(env: Env, admin: string, f: URLSearchParams, now: number): Promise<string> {
  const db = env.DB;
  const mode = f.get("mode") ?? "";
  const reason = reasonOf(f);
  if (mode === "default") {
    await db.batch([
      db.prepare("DELETE FROM admin_settings WHERE key = ?").bind(FREE_POOL_CAP_KEY),
      audit(db, now, admin, "set_free_pool", "", "default", reason),
    ]);
    return "The trial AI limit is back to the deploy's value.";
  }
  let value: number;
  if (mode === "paused") {
    if ((f.get("confirm") ?? "").trim() !== "PAUSE") throw new ActionError("Type PAUSE to confirm.");
    value = 0;
  } else if (mode === "custom") {
    value = Number.parseInt((f.get("tokens") ?? "").replace(/[,_\s]/g, ""), 10);
    if (!Number.isInteger(value) || value < 1 || value > MAX_POOL_TOKENS) {
      throw new ActionError(`Enter a daily limit from 1 to ${MAX_POOL_TOKENS.toLocaleString("en-US")} tokens.`);
    }
  } else {
    throw new ActionError("Pick a setting.");
  }
  await db.batch([
    db.prepare("INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?) " +
               "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
      .bind(FREE_POOL_CAP_KEY, String(value), now, admin),
    audit(db, now, admin, "set_free_pool", "", value === 0 ? "paused" : String(value), reason),
  ]);
  return value === 0 ? "The trial AI is paused. Paid plans are not affected." : "The trial AI limit is changed.";
}

/** The e-mail plan's daily limit (Health page): a whole number from 10 to 1,000,000. Every daily
 * mail budget and the 80% alert follow it at once, with no deploy. */
export async function setMailLimit(env: Env, admin: string, f: URLSearchParams, now: number): Promise<string> {
  const db = env.DB;
  const raw = (f.get("limit") ?? "").replace(/[,_\s]/g, "");
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const range = `${MIN_MAIL_DAILY_LIMIT.toLocaleString("en-US")} to ${MAX_MAIL_DAILY_LIMIT.toLocaleString("en-US")}`;
  if (!Number.isInteger(value) || value < MIN_MAIL_DAILY_LIMIT || value > MAX_MAIL_DAILY_LIMIT) {
    throw new ActionError(`Enter a whole number from ${range}.`);
  }
  const reason = reasonOf(f);
  await db.batch([
    db.prepare("INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?) " +
               "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
      .bind(MAIL_LIMIT_KEY, String(value), now, admin),
    audit(db, now, admin, "set_mail_limit", "", String(value), reason),
  ]);
  return `The daily e-mail limit is now ${value.toLocaleString("en-US")}.`;
}

/** The Health page's test alert, logged with what happened. */
export async function testAlert(env: Env, admin: string, now: number): Promise<string> {
  const result = sendTestAlert(now);
  if (result === "noted") await audit(env.DB, now, admin, "test_alert", "", "Test alert: outage alerts show here.", "").run();
  return result;
}

// ---- the Job list page's "Publish anyway" (2026-12-24) ----------------------------------------- //

export const FEED_WORKFLOW = "feed.yml";
const FEED_REPO = "KofiGilbert/sponsorjobs";
const DISPATCH_DENIED_KEY = "feed_dispatch_denied";   // admin_settings: {"hash", "at", "status"} of a token GitHub refused
const OVERRIDE_REASON_MAX = 200;
const OVERRIDE_GAP_SECONDS = 600;                      // one start per 10 minutes (a double click queues no second run)

/** The first 12 hex of the token's SHA-256: tells a refused token from a new one without keeping it. */
async function tokenHash(token: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return Array.from(d.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function deniedFor(db: D1Database, hash: string): Promise<{ at: number; status: number } | null> {
  const row = await db.prepare("SELECT value FROM admin_settings WHERE key = ?").bind(DISPATCH_DENIED_KEY).first<{ value: string }>().catch(() => null);
  if (!row) return null;
  try {
    const v = JSON.parse(row.value) as { hash?: string; at?: number; status?: number };
    return v.hash === hash ? { at: Number(v.at ?? 0), status: Number(v.status ?? 0) } : null;
  } catch { return null; }
}

export interface PublishView { can: boolean; note: string; last: { at: number; admin: string; action: string; target: string; detail: string; reason: string; id: number } | null }

/** Whether the button can start the workflow: a token is set and GitHub has not refused that token. */
export async function publishState(env: Env): Promise<PublishView> {
  const last = await env.DB.prepare("SELECT id, at, admin, action, target, detail, reason FROM admin_actions WHERE action = 'feed_publish_anyway' ORDER BY at DESC, id DESC LIMIT 1")
    .first<PublishView["last"] & object>().catch(() => null);
  const token = (env.GITHUB_TOKEN ?? "").trim();
  if (!token) return { can: false, last, note: "Off: the Worker has no GitHub token. Add GITHUB_TOKEN with Actions read and write on " + FEED_REPO + "." };
  const denied = await deniedFor(env.DB, await tokenHash(token));
  if (denied) {
    return { can: false, last, note: `Off: GitHub refused the Worker's token on ${new Date(denied.at * 1000).toISOString().slice(0, 10)} ` +
      `(HTTP ${denied.status}). It needs Actions read and write on ${FEED_REPO}.` };
  }
  return { can: true, note: "", last };
}

/** Start the feed workflow with allow_drop and the typed reason. Every try is in the audit log,
 * started or not. Returns the flash line; throws ActionError with what went wrong. */
export async function publishAnyway(env: Env, admin: string, f: URLSearchParams, now: number,
                                    doFetch: typeof fetch = fetch): Promise<string> {
  const db = env.DB;
  const reason = reasonOf(f).slice(0, OVERRIDE_REASON_MAX);
  const token = (env.GITHUB_TOKEN ?? "").trim();
  if (!token) throw new ActionError("The Worker has no GitHub token, so the feed cannot be started from here.");
  const hash = await tokenHash(token);
  if (await deniedFor(db, hash)) throw new ActionError("GitHub refused this token before. It needs Actions read and write.");
  const recent = await db.prepare("SELECT at FROM admin_actions WHERE action = 'feed_publish_anyway' AND target = 'started' AND at > ? ORDER BY at DESC LIMIT 1")
    .bind(now - OVERRIDE_GAP_SECONDS).first<{ at: number }>();
  if (recent) throw new ActionError(`A run was started ${Math.max(1, Math.round((now - recent.at) / 60))} min ago. Wait for it first.`);
  let status = 0;
  try {
    const res = await doFetch(`https://api.github.com/repos/${FEED_REPO}/actions/workflows/${FEED_WORKFLOW}/dispatches`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28",
                 "user-agent": "sponsorjobs-admin", "content-type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs: { allow_drop: true, reason } }),
    });
    status = res.status;
  } catch { status = 0; }
  if (status === 204 || status === 200) {
    await audit(db, now, admin, "feed_publish_anyway", "started", "Started the feed workflow with allow_drop", reason).run();
    return "The feed is running with the override. The new list shows here when the run ends.";
  }
  const refused = status === 401 || status === 403 || status === 404;
  const stmts = [audit(db, now, admin, "feed_publish_anyway", "not_started",
    refused ? `GitHub refused the token (HTTP ${status})` : `GitHub did not start the run (${status ? `HTTP ${status}` : "no answer"})`, reason)];
  if (refused) {
    stmts.push(db.prepare("INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
      .bind(DISPATCH_DENIED_KEY, JSON.stringify({ hash, at: now, status }), now, admin));
  }
  await db.batch(stmts);
  throw new ActionError(refused ? "GitHub refused the token. It needs Actions read and write on the repository."
    : `GitHub did not start the run (${status ? `HTTP ${status}` : "no answer"}). Try again later.`);
}
