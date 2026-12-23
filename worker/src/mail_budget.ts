// The shared daily e-mail budget (security batch 1, 2026-12-22).
//
// Resend's free plan sends at most 100 e-mails a UTC day for the whole service (src/mailer.ts), and
// at the limit it refuses everything until midnight UTC, sign-in codes included. Sign-in codes are
// the mail that matters most, so nothing else may starve them:
//
//   * Every budgeted e-mail takes a slot on "mail:all" (MAIL_DAILY_TOTAL) before it is sent.
//   * Everything that is not a sign-in code (student codes, support alerts to the team, website
//     hand-off alerts, the team's e-mailed replies to website visitors) also takes a slot on
//     "mail:other" (OTHER_MAIL_DAILY, together) and on its own kind (KIND_DAILY).
//   * A sign-in code to an address that has no account yet also takes a slot on "mail:signin_new"
//     (NEW_ADDRESS_SIGNIN_DAILY), so made-up addresses cannot use up what people with an account need.
//
// So at least MAIL_DAILY_TOTAL - OTHER_MAIL_DAILY - NEW_ADDRESS_SIGNIN_DAILY sends a day stay for
// sign-in codes to existing accounts. The slots are taken all-or-nothing in one batch (limits.ts
// takeAll), on the UTC day because that is the day Resend counts (and src/mailer.ts countSend).
// A budget that is used up fails closed for that kind only; callers answer with their usual
// generic words and never tell anyone about counts or limits.
//
// Not budgeted: the plan renewal notice (src/subscriptions.ts, one per paid renewal, required),
// the trial reminder (src/trial.ts, one per verified sign-in) and the once-a-day quota alert.
// None of them can be set off by a stranger.

import { giveBack, type Slot, takeAll } from "./limits";
import { RESEND_DAILY_LIMIT } from "./mailer";

export type MailKind = "signin" | "student" | "support_alert" | "site_alert" | "visitor_reply";
type OtherKind = Exclude<MailKind, "signin">;

export const MAIL_DAILY_TOTAL = RESEND_DAILY_LIMIT;
export const OTHER_MAIL_DAILY = 40;
export const NEW_ADDRESS_SIGNIN_DAILY = 30;
export const KIND_DAILY: Record<OtherKind, number> = {
  student: 15,          // student-price codes
  support_alert: 15,    // "new case" / "new message" alerts to support@ from app accounts
  site_alert: 10,       // the same alerts for website hand-offs
  visitor_reply: 15,    // the team's reply to a website visitor, by e-mail
};

/** The budget slots one e-mail of `kind` takes. */
export function mailSlots(kind: MailKind, o: { newAddress?: boolean } = {}): Slot[] {
  const slots: Slot[] = [{ key: "mail:all", cap: MAIL_DAILY_TOTAL }];
  if (kind === "signin") {
    if (o.newAddress) slots.push({ key: "mail:signin_new", cap: NEW_ADDRESS_SIGNIN_DAILY });
  } else {
    slots.push({ key: "mail:other", cap: OTHER_MAIL_DAILY }, { key: `mail:${kind}`, cap: KIND_DAILY[kind] });
  }
  return slots;
}

/** Take today's slots for one e-mail of `kind`; false (nothing taken) when any is used up. */
export async function takeMail(db: D1Database, kind: MailKind, now: number, o: { newAddress?: boolean } = {}): Promise<boolean> {
  return takeAll(db, mailSlots(kind, o), now);
}

/** Give the slots back when the e-mail did not go out. */
export async function giveMailBack(db: D1Database, kind: MailKind, now: number, o: { newAddress?: boolean } = {}): Promise<void> {
  try {
    await giveBack(db, mailSlots(kind, o), now);
  } catch (err) {
    console.error("mail budget give-back failed:", err instanceof Error ? err.message : err);
  }
}
