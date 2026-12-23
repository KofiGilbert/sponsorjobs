// The shared daily e-mail budget (security batch 1, 2026-12-22).
//
// The e-mail plan sends at most a set number of e-mails a UTC day for the whole service (Resend's
// free plan: 100), and at the limit it refuses everything until midnight UTC, sign-in codes included. Sign-in codes are
// the mail that matters most, so nothing else may starve them:
//
// That daily limit is ONE number (2026-12-23): the deploy's MAIL_DAILY_LIMIT (100 when unset), or
// the one an admin sets on the dashboard's Health page (admin_settings "mail_daily_limit"), so a
// plan upgrade needs no code change or deploy. Every budget below is a share of it (mailBudgets):
//
//   * Every budgeted e-mail takes a slot on "mail:all" (the whole limit) before it is sent.
//   * Everything that is not a sign-in code (student codes, support alerts to the team, website
//     hand-off alerts, the team's e-mailed replies to website visitors) also takes a slot on
//     "mail:other" (40%, together) and on its own kind (15/15/10/15%).
//   * A sign-in code to an address that has no account yet also takes a slot on "mail:signin_new"
//     (30%), so made-up addresses cannot use up what people with an account need.
//
// Each share is rounded down and is at least 1. So at least the limit less "other" less
// "signin_new" sends a day (30 of 100) stay for sign-in codes to existing accounts. The slots are taken all-or-nothing in one batch (limits.ts
// takeAll), on the UTC day because that is the day Resend counts (and src/mailer.ts countSend).
// A budget that is used up fails closed for that kind only; callers answer with their usual
// generic words and never tell anyone about counts or limits.
//
// Not budgeted: the plan renewal notice (src/subscriptions.ts, one per paid renewal, required),
// the trial reminder (src/trial.ts, one per verified sign-in) and the once-a-day quota alert.
// None of them can be set off by a stranger.

import type { Env } from "./env";
import { intVar } from "./env";
import { giveBack, type Slot, takeAll } from "./limits";

export type MailKind = "signin" | "student" | "support_alert" | "site_alert" | "visitor_reply";
type OtherKind = Exclude<MailKind, "signin">;

/** The daily limit when neither the deploy nor an admin sets one: Resend's free plan. */
export const DEFAULT_MAIL_DAILY_LIMIT = 100;
/** The range an admin may set (admin_actions.ts setMailLimit). */
export const MIN_MAIL_DAILY_LIMIT = 10;
export const MAX_MAIL_DAILY_LIMIT = 1_000_000;
/** The admin_settings row that holds an admin's daily limit. */
export const MAIL_LIMIT_KEY = "mail_daily_limit";

/** Shares of the daily limit, in percent. */
const OTHER_SHARE = 40;
const NEW_ADDRESS_SIGNIN_SHARE = 30;
const KIND_SHARE: Record<OtherKind, number> = {
  student: 15,          // student-price codes
  support_alert: 15,    // "new case" / "new message" alerts to support@ from app accounts
  site_alert: 10,       // the same alerts for website hand-offs
  visitor_reply: 15,    // the team's reply to a website visitor, by e-mail
};

export interface MailBudgets {
  total: number;                      // "mail:all"
  other: number;                      // "mail:other"
  signinNew: number;                  // "mail:signin_new"
  kind: Record<OtherKind, number>;    // "mail:<kind>"
}

/** Every daily budget for a daily limit of `limit` e-mails. At 100: 100, 40, 30, 15/15/10/15. */
export function mailBudgets(limit: number): MailBudgets {
  const total = Math.max(1, Math.floor(limit));
  const share = (pct: number) => Math.max(1, Math.floor((total * pct) / 100));
  return {
    total, other: share(OTHER_SHARE), signinNew: share(NEW_ADDRESS_SIGNIN_SHARE),
    kind: { student: share(KIND_SHARE.student), support_alert: share(KIND_SHARE.support_alert),
            site_alert: share(KIND_SHARE.site_alert), visitor_reply: share(KIND_SHARE.visitor_reply) },
  };
}

/** An admin's stored limit, or null when there is none or it is not a whole number in range. */
export function mailLimitOverride(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= MIN_MAIL_DAILY_LIMIT && n <= MAX_MAIL_DAILY_LIMIT ? n : null;
}

/** The deploy's limit (MAIL_DAILY_LIMIT), 100 when unset or not a sensible number. */
export function deployMailLimit(env: Env): number {
  const n = intVar(env.MAIL_DAILY_LIMIT, DEFAULT_MAIL_DAILY_LIMIT);
  return n >= MIN_MAIL_DAILY_LIMIT && n <= MAX_MAIL_DAILY_LIMIT ? n : DEFAULT_MAIL_DAILY_LIMIT;
}

export interface MailLimitSetting { limit: number; override: number | null; deployLimit: number; updated_at: number | null; updated_by: string | null }

/** The daily limit in force, with who set it and when (the Health page). One D1 read. */
export async function mailLimitSetting(env: Env): Promise<MailLimitSetting> {
  const deployLimit = deployMailLimit(env);
  const row = await env.DB.prepare("SELECT value, updated_at, updated_by FROM admin_settings WHERE key = ?")
    .bind(MAIL_LIMIT_KEY).first<{ value: string; updated_at: number; updated_by: string }>();
  const override = mailLimitOverride(row?.value);
  return { limit: override ?? deployLimit, override, deployLimit,
           updated_at: override === null ? null : row?.updated_at ?? null, updated_by: override === null ? null : row?.updated_by ?? null };
}

/** The daily limit in force: one D1 read. A read that fails falls back to the deploy's limit, so a
 * D1 hiccup never stops a sign-in code on its own. */
export async function mailDailyLimit(env: Env): Promise<number> {
  try {
    return (await mailLimitSetting(env)).limit;
  } catch (err) {
    console.error("mail limit read failed:", err instanceof Error ? err.message : err);
    return deployMailLimit(env);
  }
}

/** The budget slots one e-mail of `kind` takes under a daily limit of `limit`. */
export function mailSlots(kind: MailKind, limit: number, o: { newAddress?: boolean } = {}): Slot[] {
  const b = mailBudgets(limit);
  const slots: Slot[] = [{ key: "mail:all", cap: b.total }];
  if (kind === "signin") {
    if (o.newAddress) slots.push({ key: "mail:signin_new", cap: b.signinNew });
  } else {
    slots.push({ key: "mail:other", cap: b.other }, { key: `mail:${kind}`, cap: b.kind[kind] });
  }
  return slots;
}

/** Take today's slots for one e-mail of `kind`; false (nothing taken) when any is used up. */
export async function takeMail(env: Env, kind: MailKind, now: number, o: { newAddress?: boolean } = {}): Promise<boolean> {
  return takeAll(env.DB, mailSlots(kind, await mailDailyLimit(env), o), now);
}

/** Give the slots back when the e-mail did not go out (only the keys matter, not the caps). */
export async function giveMailBack(db: D1Database, kind: MailKind, now: number, o: { newAddress?: boolean } = {}): Promise<void> {
  try {
    await giveBack(db, mailSlots(kind, DEFAULT_MAIL_DAILY_LIMIT, o), now);
  } catch (err) {
    console.error("mail budget give-back failed:", err instanceof Error ? err.message : err);
  }
}
