// Plans and allowance decisions, ported from backend/metering.py.
//
// The Python Meter reads the store on every question it answers. Here each request loads the
// account's state ONCE (store.loadState, a single D1 round trip) and these pure functions answer
// from it, which keeps a request to a handful of database calls and well inside the CPU budget.
// The rules themselves are the Python ones, unchanged.

export const INTERVIEW_SECONDS = 1200;   // one live interview: 20 minutes (2026-10-10)
// The interviewer wraps up at 20:00 and never cuts a person off mid-answer, so Tavus's own hard
// stop sits one minute later as a safety net against a call left running by mistake.
export const CALL_SAFETY_SECONDS = 1260;
// The free trial's one live interview (owner decision 2026-12-08): 5 minutes, and Tavus's hard
// stop one minute later so the interviewer has room to say goodbye.
export const TRIAL_INTERVIEW_SECONDS = 300;
export const TRIAL_CALL_SAFETY_SECONDS = 360;
// A trial interview that counted under a minute (camera trouble, closed by mistake, the
// interviewer never appeared) is given back, at most twice per account (owner decision 2026-12-08).
export const TRIAL_INTERVIEW_GIVE_BACK_SECONDS = 60;
export const TRIAL_INTERVIEW_GIVE_BACKS = 2;
// The server's own clock for a live interview. A room is made with INTERVIEW_SECONDS held from the
// balance; when it ends, what it did not use goes back. Its length is measured from when the room was
// made to when it ended (the end route, or the server ending it), less AVATAR_JOIN_SECONDS for
// joining (the app counts only from when the interviewer is on screen); heartbeats can only add.
// A room whose heartbeats stopped for AVATAR_QUIET_SECONDS (or that never sent one within
// AVATAR_FIRST_BEAT_SECONDS) is ended by the server (store.sweepAvatarRooms).
export const AVATAR_JOIN_SECONDS = 60;
export const AVATAR_QUIET_SECONDS = 90;
export const AVATAR_FIRST_BEAT_SECONDS = 420;
// A trial call is given back only when the app ended it (not the server) within this long of the
// room being made: a minute of talking plus two to join.
export const TRIAL_INTERVIEW_GIVE_BACK_ROOM_SECONDS = 180;
export const DAY_SECONDS = 86_400;

export const FREE_MODEL = "claude-haiku-4-5";
export const PASS_MODEL = "claude-sonnet-5-5";

/** The price tiers of the renewing plans. Pro (owner decision 2026-12-09) is never student-priced. */
export type Tier = "student" | "standard" | "pro";
export const TIERS: readonly Tier[] = ["student", "standard", "pro"];

export interface Plan {
  name: string;
  avatarSecondsIncluded: number;
  llmModel: string;
  llmTokenCap: number | null;
  packages: number;
  days: number; // 0 = not a pass (free); a plan's nominal period otherwise
  // Scored recorded practice interviews per calendar month. The free trial 1 (2026-11-25); the
  // renewing plans since 2026-12-10 (owner decision): Student and Standard 20, Pro 40. Absent =
  // unlimited (only the retired one-time passes, which keep what was bought).
  recordedInterviews?: number;
  // Projects the AI builds per calendar month (Projects tab, owner decision 2026-12-10): Student
  // and Standard 3, Pro 6, counted by POST /projects/build when a build starts. The free trial 1
  // of its own (2026-12-10), apart from its 3 tailored resumes, on the same counter. Absent = not
  // counted here: on pay as you go and the retired passes a build is one tailored resume
  // (/llm/package), as before.
  projectBuilds?: number;
  // Applications the apply agent finishes per calendar month (2026-11-26, owner decision): when the
  // fast Autofill leaves required fields, more pages, or a job page, the agent steps in, and that
  // application counts once. The same number as the plan's tailored resumes a month. When it is
  // used up, Autofill still works, fast only. Extra packs hold live interviews only, so they add
  // none (PACKS).
  agentFinishes: number;
  priceLabel: string; // display only; the real price lives in Stripe
  // Plans that renew (2026-11-20): which price tier and how often. Absent on free and on the
  // retired one-time passes.
  tier?: Tier;
  interval?: "monthly" | "quarterly";
  months?: number; // the renewal interval in calendar months (Stripe interval=month, interval_count)
}

export const PLANS: Record<string, Plan> = {
  // "free" is every account WITHOUT a paid plan (owner decision 2026-12-08). There is no monthly free
  // allowance any more: these numbers are the FREE TRIAL's (TRIAL_* below), counted once over the
  // whole trial, not a month: 3 tailored resumes, a 400k token safety net shared by everything the
  // trial does (TRIAL_RESUME_RESERVE_TOKENS keeps the resumes' share from Maud), the cheap model, 1
  // scored recorded interview, 1 live interview of 5 minutes (TRIAL_INTERVIEW_SECONDS, not counted
  // in avatarSecondsIncluded), 1 project build of its own (not one of the 3 resumes, 2026-12-10), and
  // no apply agent (paid only). Outside a trial (the preview) there is no AI at all (requireLlm).
  free: { name: "free", avatarSecondsIncluded: 0, llmModel: FREE_MODEL,
          llmTokenCap: 400_000, packages: 3, days: 0, priceLabel: "", recordedInterviews: 1, projectBuilds: 1,
          agentFinishes: 0 },
  pass30: { name: "pass30", avatarSecondsIncluded: 3 * INTERVIEW_SECONDS, llmModel: PASS_MODEL,
            llmTokenCap: 8_000_000, packages: 60, days: 30, priceLabel: "$29", agentFinishes: 60 },
  pass90: { name: "pass90", avatarSecondsIncluded: 9 * INTERVIEW_SECONDS, llmModel: PASS_MODEL,
            llmTokenCap: 8_000_000, packages: 150, days: 90, priceLabel: "$69", agentFinishes: 50 },
  // WHAT IS SOLD (owner decision 2026-11-25): only the two MONTHLY plans, Student $29 and Standard
  // $49, each with 3 live interviews of 20 minutes a period. Student includes 40 tailored
  // applications a month, Standard 60 (owner decision 2026-11-25, later the same day). The
  // every-3-months plans stay defined here so a subscription already on one keeps working until it
  // ends, and so they can be sold again with one switch: SELL_QUARTERLY=1 (see sellsQuarterly).
  //
  // The plans that renew automatically (owner decision 2026-11-20), Stripe subscriptions. A plan
  // grants the same allowances as the pass it replaces, refilled at the start of every paid
  // period; the period end comes from Stripe (current_period_end), not from `days`. Student and
  // Standard differ in price and in tailored applications (40 against 60 a month; the hidden
  // every-3-months plans keep the same proportion, 100 against 150); who may pay the student
  // price is decided server-side (src/student.ts).
  student_monthly: { name: "student_monthly", avatarSecondsIncluded: 3 * INTERVIEW_SECONDS, llmModel: PASS_MODEL,
                     llmTokenCap: 8_000_000, packages: 40, days: 30, priceLabel: "$29", agentFinishes: 40,
                     recordedInterviews: 20, projectBuilds: 3, tier: "student", interval: "monthly", months: 1 },
  student_quarterly: { name: "student_quarterly", avatarSecondsIncluded: 9 * INTERVIEW_SECONDS, llmModel: PASS_MODEL,
                       llmTokenCap: 8_000_000, packages: 100, days: 90, priceLabel: "$69", agentFinishes: 40,
                       recordedInterviews: 20, projectBuilds: 3, tier: "student", interval: "quarterly", months: 3 },
  standard_monthly: { name: "standard_monthly", avatarSecondsIncluded: 3 * INTERVIEW_SECONDS, llmModel: PASS_MODEL,
                      llmTokenCap: 8_000_000, packages: 60, days: 30, priceLabel: "$49", agentFinishes: 60,
                      recordedInterviews: 20, projectBuilds: 3, tier: "standard", interval: "monthly", months: 1 },
  standard_quarterly: { name: "standard_quarterly", avatarSecondsIncluded: 9 * INTERVIEW_SECONDS, llmModel: PASS_MODEL,
                        llmTokenCap: 8_000_000, packages: 150, days: 90, priceLabel: "$119", agentFinishes: 60,
                        recordedInterviews: 20, projectBuilds: 3, tier: "standard", interval: "quarterly", months: 3 },
  // Pro (owner decision 2026-12-09): $119 a month, 5 live interviews of 20 minutes and 100 tailored
  // resumes a month, the same model as Standard, the apply agent finishes 100, everything else as
  // Standard. Monthly only. The token safety net scales with the resumes (Standard: 8M for 60).
  // 40 recorded practice interviews and 6 project builds a month (2026-12-10).
  pro_monthly: { name: "pro_monthly", avatarSecondsIncluded: 5 * INTERVIEW_SECONDS, llmModel: PASS_MODEL,
                 llmTokenCap: 13_500_000, packages: 100, days: 30, priceLabel: "$119", agentFinishes: 100,
                 recordedInterviews: 40, projectBuilds: 6, tier: "pro", interval: "monthly", months: 1 },
};
export const DEFAULT_PLAN = "free";

/** Every paid plan name, one-time passes and renewing plans alike (backend/metering.py PASSES). A
 * renewing plan is stored on the account exactly like a pass (plan, pass_until = the end of the
 * paid period, and the period's balances), so every allowance rule reads both the same way. */
export const PASSES: readonly string[] = Object.values(PLANS).filter((p) => p.days > 0).map((p) => p.name);

/** The retired one-time passes. No longer sold to new app versions; holders keep them until they end. */
export const ONE_TIME_PASSES: readonly string[] = Object.values(PLANS).filter((p) => p.days > 0 && !p.tier).map((p) => p.name);

/** The renewing plans, in offer order (Student, Standard, Pro). */
export const SUBSCRIPTION_PLANS: readonly string[] = Object.values(PLANS).filter((p) => p.tier).map((p) => p.name);

export type Interval = "monthly" | "quarterly";
export const INTERVALS: readonly Interval[] = ["monthly", "quarterly"];

// ---- what is on sale (owner decision 2026-11-25) ---------------------------------------------- //
//
// Two switches, both plain Worker vars, both OFF unless set to "1":
//   SELL_QUARTERLY  sell the every-3-months plans again (offers, the plans panel, checkout).
//   SELL_PASSES     sell the retired one-time passes again (their STRIPE_PRICE_PASS* must be set too).
// Off only stops NEW sales. Renewals, cancellations and everything else the webhook does for a plan
// or pass that someone already holds are untouched, so nobody loses what they paid for.

type SaleEnv = { SELL_QUARTERLY?: string; SELL_PASSES?: string };
const on = (v: string | undefined): boolean => String(v ?? "").trim() === "1";

export const sellsQuarterly = (env: SaleEnv): boolean => on(env.SELL_QUARTERLY);
export const sellsPasses = (env: SaleEnv): boolean => on(env.SELL_PASSES);

/** The intervals a new plan can be bought on right now. */
export const soldIntervals = (env: SaleEnv): readonly Interval[] =>
  sellsQuarterly(env) ? INTERVALS : ["monthly"];

/** The renewing plans on sale right now, in offer order. */
export const soldPlans = (env: SaleEnv): readonly string[] =>
  SUBSCRIPTION_PLANS.filter((id) => soldIntervals(env).includes(PLANS[id]!.interval!));

/** The renewing plan for a tier and an interval ("student", "monthly" -> "student_monthly"). Pro is
 * monthly only: "pro_quarterly" names no plan, so it is never on sale and never priced. */
export const subscriptionPlan = (tier: Tier, interval: Interval): string => `${tier}_${interval}`;

/** A plan's price in whole cents, from its display label ("$119" -> 11900). */
export const priceCents = (p: Plan): number => Math.round(Number(p.priceLabel.replace(/[^0-9.]/g, "") || 0) * 100);

/** Whole live interviews a plan includes. Plans and packs are both counted in INTERVIEW_SECONDS,
 * so changing that one constant changes every allowance and every pack consistently. */
export const interviewsIn = (p: Plan): number => Math.floor(p.avatarSecondsIncluded / INTERVIEW_SECONDS);

/** Extra live-interview packs (backend/billing.py PACKS): id -> whole interviews. Sold only while a
 * pass is active; prepaid seconds that never expire. The labels are display copy only: the real
 * price is the Stripe price id configured for each pack. */
export const PACKS: Record<string, number> = { pack_1: 1, pack_3: 3, pack_5: 5 };
export const PACK_PRICE_LABEL: Record<string, string> = { pack_1: "$12", pack_3: "$33", pack_5: "$39" };
/** The packs on sale: none since 2026-12-09 (owner decision): credit (CREDIT_PACKS) replaces them.
 * Every pack stays in PACKS so one already paid for is still granted by the webhook, and seconds
 * already granted keep working. Before that, 1 for $12 and 3 for $33 (2026-11-25). */
export const SOLD_PACKS: readonly string[] = [];
/** What the packs cost before 2026-11-25, so the admin dashboard still names an old charge. */
export const OLD_PACK_PRICE_LABEL: Record<string, string> = { "$9": "pack_1", "$24": "pack_3" };
export const packSeconds = (pack: string): number => (PACKS[pack] ?? 0) * INTERVIEW_SECONDS;

export const isPass = (p: Plan): boolean => p.days > 0;

// ---- pay as you go: a dollar credit balance (owner decision 2026-12-09) ----------------------- //
//
// Credit pays for AI actions only: a tailored resume (CREDIT_RESUME_CENTS, about $0.45 of AI at
// 78k to 103k tokens on the Standard model), a live interview of 20 minutes
// (CREDIT_INTERVIEW_CENTS, about $7.40 of Tavus) and a scored recorded practice interview
// (CREDIT_RECORDED_CENTS, owner decision 2026-12-23: question writing, scoring and the report card,
// about $0.40 of AI on the Standard model). It is spent only when the plan's or the trial's
// allowance has none left, so a subscriber can buy it as a top-up. A purchase expires CREDIT_DAYS
// after it was granted (migrations/0023_credit_wallet.sql). Credit never unlocks the full job board,
// daily alerts, Autofill or the apply agent: those stay with a plan or the trial.

export const CREDIT_RESUME_CENTS = 150;
export const CREDIT_INTERVIEW_CENTS = 1200;
/** AI tokens one tailored resume paid from credit buys: the run (about 75k), rebuilds after edits,
 * and chat with Maud about it. Drawn down by any model call no plan or trial covers. */
export const CREDIT_RESUME_TOKENS = 200_000;
export const CREDIT_RECORDED_CENTS = 100;
/** AI tokens one recorded practice interview paid from credit buys: writing its questions, scoring
 * the answers and the report card. Spent when it STARTS, before the first model call. */
export const CREDIT_RECORDED_TOKENS = 120_000;
export const CREDIT_DAYS = 365;
/** Credit products on sale: id -> cents. Each is sold when its STRIPE_PRICE_CREDIT_* is set. */
export const CREDIT_PACKS: Record<string, number> = { credit_15: 1500, credit_30: 3000, credit_60: 6000 };
/** "$15" for 1500. */
export const centsLabel = (cents: number): string => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

export class QuotaExceeded extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
  }
}

// ---- the free trial (owner decision 2026-12-08) ---------------------------------------------- //
//
// One free trial per person: 3 tailored resumes or 7 days, whichever comes first (a resume counts
// when it STARTS, finished or not). It starts when the person confirms an e-mail (src/trial.ts),
// once per e-mail and once per computer. Access is one of three:
//   paid     an active pass or renewing plan (unchanged)
//   trial    started, under 7 days old, fewer than 3 resumes started
//   preview  everything else: a 10 job preview of the board (enforced in src/feed.ts and
//            src/search.ts) and no AI at all.
// During an ACTIVE trial the person gets the whole app, with caps (owner decision 2026-12-08, later
// the same day): Maud (the Orb chat), Autofill and assisted apply work; Maud cannot spend the AI
// kept for the resumes left (requireTrialChat); one live interview of 5 minutes. The apply agent
// stays paid only.

export const TRIAL_DAYS = 7;
export const TRIAL_SECONDS = TRIAL_DAYS * DAY_SECONDS;
export const TRIAL_RESUMES = 3;
/** Jobs a preview account sees (the search cap and the preview.json.gz fallback). */
export const PREVIEW_SIZE = 10;
/** A resume started in the trial may finish: its AI calls keep working this long after it started,
 * even when that start used the trial's last resume or the 7 days end meanwhile. */
export const TRIAL_FINISH_GRACE = 2 * 3600;

/** What one trial allows, over the whole trial: its length, tailored resumes, live interviews and
 * each one's length, scored recorded interviews (a calendar month, like before), and the AI token
 * safety net (a reserve per resume plus Maud's share: the trial's 3 x 100k + 100k = 400k). */
export interface TrialCaps {
  seconds: number; resumes: number; interviews: number; interviewSeconds: number; recorded: number; tokens: number;
  tester: boolean;
}

// ---- invite-only testers (owner decision 2026-12-17, src/testers.ts) ------------------------- //
//
// An invited e-mail gets the Tester allowance instead of the free trial: the trial's rules and
// counters with these caps, which the admin dashboard can change (admin_settings, applied to new
// and existing testers). The defaults: 14 days, 10 tailored resumes, 1 live interview of 5 minutes
// (with the trial's one-minute hard stop and give-backs), 3 scored recorded interviews; Maud and
// Autofill as in the trial; help questions free as for everyone.
export interface TesterSettings { days: number; resumes: number; interviews: number; interviewMinutes: number; recorded: number }
export const TESTER_DEFAULTS: TesterSettings = { days: 14, resumes: 10, interviews: 1, interviewMinutes: 5, recorded: 3 };
/** The range each setting may take (the dashboard refuses others). A live interview is at most 20
 * minutes, a paid interview's length, so the room sweep's hard stop still covers it. */
export const TESTER_LIMITS: Record<keyof TesterSettings, [number, number]> = {
  days: [1, 90], resumes: [1, 100], interviews: [0, 10], interviewMinutes: [1, 20], recorded: [0, 50],
};
/** admin_settings keys of the five numbers. */
export const TESTER_KEYS: Record<keyof TesterSettings, string> = {
  days: "tester_days", resumes: "tester_resumes", interviews: "tester_interviews",
  interviewMinutes: "tester_interview_minutes", recorded: "tester_recorded",
};

/** The tester settings from admin_settings rows ({key, value}); a missing or out-of-range value is
 * the default. */
export function testerSettingsOf(rows: ReadonlyArray<{ key: string; value: string }>): TesterSettings {
  const out = { ...TESTER_DEFAULTS };
  for (const k of Object.keys(TESTER_KEYS) as Array<keyof TesterSettings>) {
    const raw = rows.find((r) => r.key === TESTER_KEYS[k])?.value;
    const n = raw === undefined ? NaN : Number.parseInt(raw, 10);
    const [lo, hi] = TESTER_LIMITS[k];
    if (Number.isInteger(n) && n >= lo && n <= hi) out[k] = n;
  }
  return out;
}

const capsTokens = (resumes: number) => resumes * TRIAL_RESUME_RESERVE_TOKENS + TRIAL_CHAT_TOKENS;

export function testerCaps(t: TesterSettings = TESTER_DEFAULTS): TrialCaps {
  return { seconds: t.days * DAY_SECONDS, resumes: t.resumes, interviews: t.interviews,
           interviewSeconds: t.interviewMinutes * 60, recorded: t.recorded, tokens: capsTokens(t.resumes), tester: true };
}

/** The caps of this account's trial: the Tester allowance's for a tester, else the free trial's. */
export function trialCaps(s: AccountState): TrialCaps {
  if (s.tester) return s.testerCaps ?? testerCaps();
  return { seconds: TRIAL_SECONDS, resumes: TRIAL_RESUMES, interviews: 1, interviewSeconds: TRIAL_INTERVIEW_SECONDS,
           recorded: PLANS[DEFAULT_PLAN]!.recordedInterviews ?? 0, tokens: PLANS[DEFAULT_PLAN]!.llmTokenCap ?? capsTokens(TRIAL_RESUMES),
           tester: false };
}

/** Tavus's hard stop for a trial or test room made for `interviewSeconds`: one minute later. */
export const trialCallSafety = (interviewSeconds: number): number =>
  Math.max(0, interviewSeconds) + (TRIAL_CALL_SAFETY_SECONDS - TRIAL_INTERVIEW_SECONDS);

/** Live interviews this trial has claimed (an account from before the count: 1 once it had one). */
export const trialInterviewsUsed = (s: AccountState): number =>
  Math.max(s.trialInterviews ?? 0, (s.trialInterviewAt ?? null) !== null ? 1 : 0);

export type Access = "preview" | "trial" | "paid";
export type TrialState = "none" | "active" | "ended";
// "paid_before": the account has had a paid plan or pass at some time (trials are for new
// customers, owner decision 2026-12-08), so it gets no trial.
export type TrialEndedReason = "time" | "resumes" | "email" | "device" | "paid_before";

/** What one request needs to know about an account, read in one go. */
export interface AccountState {
  plan: string; // stored plan name (may be a stale pass, or a retired tier)
  passUntil: number; // unix seconds
  passSeconds: number;
  passPackages: number;
  creditSeconds: number;
  llmTokens: number; // this calendar month
  packagesUsed: number; // free packages this calendar month
  recordedUsed: number; // scored recorded practice interviews this calendar month (trial and plans)
  buildsUsed?: number; // projects built on a paid plan this calendar month (absent = 0)
  finishesUsed: number; // applications the apply agent finished this calendar month (every plan)
  // The free trial (migrations/0020_trial.sql). Absent in an older caller's object = no trial.
  hasEmail?: boolean; // a confirmed e-mail is attached to the account
  trialStartedAt?: number | null; // unix seconds, null = never started
  trialResumesUsed?: number;
  trialTokens?: number; // over the whole trial
  trialLastPackage?: number | null; // unix seconds the last trial resume started
  trialEndedReason?: string | null; // "email" | "device" | "paid_before": this account can never start a trial
  trialInterviewAt?: number | null; // unix seconds the trial's one live interview started; null = unused
  trialInterviewRetries?: number; // times the trial's interview was given back (short calls)
  trialInterviews?: number; // live interviews claimed in the trial or test (absent: 1 once trialInterviewAt is set)
  // Invite-only testers (migrations/0035_testers.sql): the trial's columns with the Tester caps.
  tester?: boolean;
  testerCaps?: TrialCaps; // the caps in force (admin_settings), loaded with the state; absent = the defaults
  // Pay as you go (migrations/0023_credit_wallet.sql). Absent in an older caller's object = none.
  creditCents?: number; // the wallet: cents left over the lots that have not expired
  creditNextExpiry?: number | null; // unix seconds the soonest lot with cents left expires
  creditTokens?: number; // AI tokens bought with credit (users.credit_tokens)
}

/** The account's latest trial interview room (avatar_sessions with trial = 1). */
export interface TrialSession { started: number; ended: number; used: number; end_by?: string | null }

export const EMPTY_STATE: AccountState = {
  plan: DEFAULT_PLAN, passUntil: 0, passSeconds: 0, passPackages: 0, creditSeconds: 0,
  llmTokens: 0, packagesUsed: 0, recordedUsed: 0, finishesUsed: 0, buildsUsed: 0,
  hasEmail: false, trialStartedAt: null, trialResumesUsed: 0, trialTokens: 0, trialLastPackage: null,
  trialEndedReason: null, trialInterviewAt: null, trialInterviewRetries: 0, trialInterviews: 0, tester: false,
  creditCents: 0, creditNextExpiry: null, creditTokens: 0,
};

/** A pass counts only while its end time is in the future; an unknown or retired plan name is
 * never active, so it reads as free (same as the Python Meter.pass_state). */
export function passActive(s: AccountState, now: number): boolean {
  const plan = PLANS[s.plan];
  return Boolean(plan && isPass(plan) && s.passUntil > now);
}

export function tierFor(s: AccountState, now: number): string {
  return passActive(s, now) ? s.plan : DEFAULT_PLAN;
}

export function planFor(s: AccountState, now: number): Plan {
  return PLANS[tierFor(s, now)]!;
}

/** The model a tier is served on; overridable per deployment without a code change. */
export function modelFor(plan: Plan, env: { TAILOR_FREE_MODEL?: string; TAILOR_PASS_MODEL?: string }): string {
  const override = isPass(plan) ? env.TAILOR_PASS_MODEL : env.TAILOR_FREE_MODEL;
  return override || plan.llmModel;
}

/** The trial is running: started, under 7 days old, and fewer than 3 resumes started. */
export function trialActive(s: AccountState, now: number): boolean {
  const start = s.trialStartedAt ?? null;
  const c = trialCaps(s);
  return start !== null && now < start + c.seconds && (s.trialResumesUsed ?? 0) < c.resumes;
}

/** paid, trial or preview (see above). */
export function accessOf(s: AccountState, now: number): Access {
  if (passActive(s, now)) return "paid";
  return trialActive(s, now) ? "trial" : "preview";
}

/** The trial as the app shows it (/me/usage `trial`). `tester`: the Tester allowance (the app
 * then says "Tester" and, at the end, thanks the person instead of offering plans). */
export function trialView(s: AccountState, now: number): {
  state: TrialState; ends_at: number | null; resumes_left: number; resumes_total: number;
  ended_reason: TrialEndedReason | null; tester?: true;
} {
  const start = s.trialStartedAt ?? null;
  const used = s.trialResumesUsed ?? 0;
  const c = trialCaps(s);
  // `tester` only for a tester, so the free trial's answer stays exactly as it was
  const base = { resumes_total: c.resumes, ...(c.tester ? { tester: true as const } : {}) };
  if (start === null) {
    // A plan or pass at some time (the stored plan keeps its name after it ends) means no trial.
    const why: TrialEndedReason | null = PASSES.includes(s.plan) || s.trialEndedReason === "paid_before" ? "paid_before"
      : s.trialEndedReason === "email" || s.trialEndedReason === "device" ? s.trialEndedReason : null;
    if (why) return { ...base, state: "ended", ends_at: null, resumes_left: 0, ended_reason: why };
    return { ...base, state: "none", ends_at: null, resumes_left: c.resumes, ended_reason: null };
  }
  const ends = start + c.seconds;
  if (trialActive(s, now)) {
    return { ...base, state: "active", ends_at: ends, resumes_left: Math.max(0, c.resumes - used), ended_reason: null };
  }
  return { ...base, state: "ended", ends_at: ends, resumes_left: 0,
           ended_reason: used >= c.resumes ? "resumes" : "time" };
}

/** May this non-paid account still have AI calls served? The running trial, or a trial resume that
 * started less than TRIAL_FINISH_GRACE ago (so the last resume can finish). */
function trialAiOpen(s: AccountState, now: number): boolean {
  if (trialActive(s, now)) return true;
  const last = s.trialLastPackage ?? null;
  return (s.trialStartedAt ?? null) !== null && last !== null && now - last < TRIAL_FINISH_GRACE;
}

/** The refusal for an account with no AI (the preview), in plain words. The reason is
 * "trial_not_started" before a trial and "trial_ended" after one (or when this e-mail or computer
 * already had one: /me/usage `trial.ended_reason` says which). */
export function previewRefusal(s: AccountState, now: number): QuotaExceeded {
  const t = trialView(s, now);
  if (t.state === "none") return new QuotaExceeded("Start your free trial to tailor resumes.", "trial_not_started");
  if (t.tester && t.state === "ended" && (t.ended_reason === "time" || t.ended_reason === "resumes")) {
    return new QuotaExceeded("Your test is complete. Thank you!", "trial_ended");
  }
  if (t.ended_reason === "paid_before") {
    return new QuotaExceeded("Your subscription was cancelled. Renew to keep going.", "trial_ended");
  }
  if (t.ended_reason === "email") {
    return new QuotaExceeded("This email already had a free trial. Choose a plan to keep going.", "trial_ended");
  }
  if (t.ended_reason === "device") {
    return new QuotaExceeded("This computer already had a free trial. Choose a plan to keep going.", "trial_ended");
  }
  return new QuotaExceeded("Your free trial has ended. Choose a plan to keep going.", "trial_ended");
}

/** The refusal for something only a paid plan includes (the apply agent always; Maud, Autofill and
 * assisted apply outside a running trial). */
export const PAID_ONLY_MESSAGE = "This comes with a paid plan.";

/** The trial's live interview, in seconds, while it can still be started: TRIAL_INTERVIEW_SECONDS
 * during an active trial whose interview is unused, else 0 (also 0 on a paid plan, whose own
 * interviews are in avatarSecondsLeft). Kept apart from avatarSecondsLeft on purpose: older app
 * installs read avatar_seconds_left >= INTERVIEW_SECONDS as "on a paid plan". */
export function trialInterviewSeconds(s: AccountState, now: number, last: TrialSession | null = null): number {
  if (passActive(s, now) || !trialActive(s, now)) return 0;
  const c = trialCaps(s);
  return trialInterviewsUsed(s) < c.interviews || trialInterviewGiveBack(s, last, now) ? c.interviewSeconds : 0;
}

/** May the trial's used interview be given back? Its latest room belongs to the current claim
 * (started at or after it), was ENDED by the app (the end route) within
 * TRIAL_INTERVIEW_GIVE_BACK_ROOM_SECONDS of being made by the server's clock, counted under a
 * minute, and the account has had fewer than TRIAL_INTERVIEW_GIVE_BACKS give-backs. A room still
 * running, one the server ended, or one that ran to Tavus's hard stop never qualifies.
 * store.retakeTrialInterview makes the same check in its guarded UPDATE; this is the read-only view
 * (/me/usage and the start's pre-check). */
export function trialInterviewGiveBack(s: AccountState, last: TrialSession | null, now: number): boolean {
  const at = s.trialInterviewAt ?? null;
  if (at === null || !last || !trialActive(s, now)) return false;
  if ((s.trialInterviewRetries ?? 0) >= TRIAL_INTERVIEW_GIVE_BACKS) return false;
  const short = last.ended > 0 && last.end_by !== "server" &&
    last.ended - last.started < TRIAL_INTERVIEW_GIVE_BACK_ROOM_SECONDS;
  return last.started >= at && short && last.used < TRIAL_INTERVIEW_GIVE_BACK_SECONDS;
}

export function avatarSecondsLeft(s: AccountState, now: number): number {
  const fromPass = passActive(s, now) ? Math.max(0, s.passSeconds) : 0;
  // Purchased seconds may sit below zero while a refund's take-back waits on a room (src/refunds.ts).
  return fromPass + Math.max(0, s.creditSeconds);
}

/** Tailored resumes left: the paid period's balance, the trial's (3 in all, not a month), or none. */
export function packagesLeft(s: AccountState, now: number): number {
  if (passActive(s, now)) return Math.max(0, s.passPackages);
  if (trialActive(s, now)) return Math.max(0, trialCaps(s).resumes - (s.trialResumesUsed ?? 0));
  return 0;
}

/** Scored recorded practice interviews left this calendar month, or null for unlimited (only the
 * retired one-time passes). A renewing plan includes its own number (Student and Standard 20, Pro
 * 40, 2026-12-10); the trial 1 (counted in the calendar month, like before); the preview none
 * (scoring needs AI). */
export function recordedLeft(s: AccountState, now: number): number | null {
  const allowance = recordedAllowance(s, now);
  if (allowance === undefined) return null;
  if (!passActive(s, now) && !trialActive(s, now)) return 0;
  return Math.max(0, allowance - s.recordedUsed);
}

/** Scored recorded interviews a calendar month: the plan's, or the trial's (a tester's own number),
 * or undefined for unlimited (only the retired one-time passes). */
export function recordedAllowance(s: AccountState, now: number): number | undefined {
  if (!passActive(s, now) && s.tester) return trialCaps(s).recorded;
  return planFor(s, now).recordedInterviews;
}

/** Project builds left this calendar month on a paid plan (Student and Standard 3, Pro 6,
 * 2026-12-10) or during the free trial (1 of its own, not one of its resumes), or null where builds
 * are not counted here: pay as you go, the preview and the retired passes, where a build is one
 * tailored resume (/llm/package), as before. */
export function buildsLeft(s: AccountState, now: number): number | null {
  if (!passActive(s, now) && !trialActive(s, now)) return null;
  const allowance = planFor(s, now).projectBuilds;
  if (allowance === undefined) return null;
  return Math.max(0, allowance - (s.buildsUsed ?? 0));
}

/** Applications the apply agent may still finish this calendar month: paid plans only. */
export function finishesLeft(s: AccountState, now: number): number {
  return Math.max(0, planFor(s, now).agentFinishes - s.finishesUsed);
}

/** When the monthly counters start again: the first day of next calendar month, UTC, "YYYY-MM-DD". */
export function monthResets(nowMs: number): string {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

/** What pays for one model call: the paid plan's monthly allowance, the trial's pool, or the AI
 * tokens bought with credit (users.credit_tokens). */
export type LlmFunding = "plan" | "trial" | "credit";

/** The most output tokens one /llm/complete call may ask for, by `purpose`. The app's largest call
 * (a tailoring run's retry) asks 24,000; Maud's calls ask a few hundred. A larger max_tokens is
 * lowered to this; an unknown purpose gets the default. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
export const MAX_OUTPUT_TOKENS_DEFAULT = 32_000;
const MAX_OUTPUT_TOKENS: Record<string, number> = { orb: 8_000, chat: 8_000, help: 2_000 };
export const maxOutputTokens = (purpose: string): number => MAX_OUTPUT_TOKENS[purpose] ?? MAX_OUTPUT_TOKENS_DEFAULT;

/** The tokens left in what pays for a call (the plan's month, the trial, or the credit tokens), as
 * the request's state saw them; Infinity when that allowance has no cap. And the cap itself, for
 * the guarded hold (store.reserveLlm; credit is guarded by its own balance). */
export function llmRoom(s: AccountState, now: number, funding: LlmFunding): { left: number; cap: number | null } {
  if (funding === "credit") return { left: Math.max(0, s.creditTokens ?? 0), cap: null };
  if (funding === "trial") {
    const cap = trialCaps(s).tokens;
    return { left: Math.max(0, cap - (s.trialTokens ?? 0)), cap };
  }
  const cap = planFor(s, now).llmTokenCap;
  return { left: cap === null ? Infinity : Math.max(0, cap - s.llmTokens), cap };
}

/** The refusal for an account whose credit tokens are used up while its wallet still has cents:
 * more AI comes with the next tailored resume it starts (which spends credit), not with a chat. */
export const CREDIT_TOKENS_USED_MESSAGE =
  "The AI that came with your last tailored resume is used. Start a new tailored resume to use your credit.";

/** The pre-check before a model call, and what will pay for it. A paid plan: its monthly token
 * safety net. The trial: the trial's token safety net over the whole trial (and, for Maud, the
 * resumes' reserve: requireTrialChat). Both include the estimated size of THIS request, so one
 * oversized prompt cannot overshoot a capped plan on the company key. When the plan or the trial
 * cannot cover the call, the credit tokens do, if there are enough (owner decision 2026-12-09:
 * a plan whose monthly cap is reached falls back to them before refusing, and an account with
 * neither a plan nor a running trial may call the model on them alone). `noTrial`: the trial's pool
 * may not pay (a trial-only purpose such as Maud outside a running trial). Otherwise the refusal:
 * token_cap, trial_chat_used, credit_tokens_used, or the preview's (previewRefusal). */
export function requireLlm(s: AccountState, now: number, estTokens: number,
                           o: { chat?: boolean; noTrial?: boolean; tailoring?: boolean } = {}): LlmFunding {
  const est = Math.max(0, estTokens);
  const credit = (s.creditTokens ?? 0) >= Math.max(1, est);
  if (passActive(s, now)) {
    const cap = planFor(s, now).llmTokenCap;
    if (cap !== null && s.llmTokens + est > cap) {
      if (credit) return "credit";
      throw new QuotaExceeded("This month's AI limit is reached. It starts again next month.", "token_cap");
    }
    return "plan";
  }
  // A RUNNING trial pays first. Its grace window (the last trial resume finishing) pays only when
  // there are no credit tokens: a resume paid from credit right after the trial's last one runs on
  // the credit it bought, on the Standard model, not on the trial's pool.
  const trialPays = trialActive(s, now) || (!credit && trialAiOpen(s, now));
  if (!o.noTrial && trialPays) {
    const cap = trialCaps(s).tokens;
    if ((s.trialTokens ?? 0) + est > cap) {
      if (credit) return "credit";
      throw new QuotaExceeded(s.tester ? "This test's AI limit is reached." : "Your free trial's AI limit is reached. Choose a plan to keep going.",
                              "token_cap");
    }
    // Maud, and a call with no named part outside a trial resume being made (the last resume the
    // server counted started within TRIAL_FINISH_GRACE), may not eat into the reserve the resumes
    // left need. Which resume is being made is the server's record, not the call's label. Which part a call is for is the server's own record (the package), not the label.
    const inResume = (s.trialLastPackage ?? null) !== null && now - (s.trialLastPackage ?? 0) < TRIAL_FINISH_GRACE;
    if (o.chat || (o.tailoring && !inResume)) {
      try {
        requireTrialChat(s, now, o.chat ? undefined : s.tester ? TESTER_OTHER_USED_MESSAGE : TRIAL_OTHER_USED_MESSAGE);
      } catch (e) {
        if (credit) return "credit";
        throw e;
      }
    }
    return "trial";
  }
  if (credit) return "credit";
  if ((s.creditTokens ?? 0) > 0 || (s.creditCents ?? 0) > 0) {
    throw new QuotaExceeded(CREDIT_TOKENS_USED_MESSAGE, "credit_tokens_used");
  }
  throw previewRefusal(s, now);
}

// What one tailored resume can use, kept back from Maud during a trial. Measured from the app's
// own prompts (PR notes, 2026-12-08): a typical first run is about 58k input + 17k output = 75k
// tokens, and a rebuild after a keyword or template change about 27k more, so one run plus one
// rebuild is about 102k. 3 x 100k = 300k of the 400k pool, leaving Maud about 100k at the start.
export const TRIAL_RESUME_RESERVE_TOKENS = 100_000;
/** Maud's share of a trial's token safety net, on top of the resumes' reserve (400k - 3 x 100k). */
export const TRIAL_CHAT_TOKENS = 100_000;
/** Purposes that are Maud: during a trial they may not eat into the resumes' reserve. */
export const CHAT_PURPOSES: ReadonlySet<string> = new Set(["orb", "chat"]);

/** In a trial, the small calls that read a file a person adds (two for each file) and may use the
 * resumes' share: how many a day, and how large. The app's reader sends 16,000 characters and asks
 * for 3,000 tokens (llm/anthropic_client.py extract_profile). */
export const READ_FILE_CALLS_PER_DAY = 12;
export const READ_FILE_MAX_OUTPUT = 3_000;
export const READ_FILE_MAX_INPUT = 20_000;

/** During a trial, Maud may use the trial's token pool only above what the resumes left need:
 * refused (trial_chat_used) when the tokens left are under resumes left x the reserve. A paid plan
 * is never checked here (its monthly safety net is requireLlm's). */
export const TRIAL_OTHER_USED_MESSAGE =
  "Your free trial's AI for this is used. Your resumes still have their AI. Choose a plan to keep going.";
/** The same for an invited tester: no plan offered. */
export const TESTER_OTHER_USED_MESSAGE = "This test's AI for this is used. Your resumes still have their AI.";

export function requireTrialChat(s: AccountState, now: number, message?: string): void {
  if (passActive(s, now) || !trialActive(s, now)) return;
  const c = trialCaps(s);
  const tokensLeft = c.tokens - (s.trialTokens ?? 0);
  const resumesLeft = Math.max(0, c.resumes - (s.trialResumesUsed ?? 0));
  if (tokensLeft < resumesLeft * TRIAL_RESUME_RESERVE_TOKENS) {
    throw new QuotaExceeded(message ?? (s.tester ? "Maud has used the chat this test includes. Your resumes still have their AI."
                                       : "Maud has used the chat your free trial includes. Your resumes still have their AI."),
                            "trial_chat_used");
  }
}

/** The /me/usage summary, same keys as Meter.status. */
export function status(s: AccountState, now: number, env: { TAILOR_FREE_MODEL?: string; TAILOR_PASS_MODEL?: string },
                       lastTrialSession: TrialSession | null = null) {
  const active = passActive(s, now);
  const secs = avatarSecondsLeft(s, now);
  return {
    tier: active ? s.plan : DEFAULT_PLAN,
    pass_until: active ? s.passUntil : null,
    interviews_left: Math.floor(secs / INTERVIEW_SECONDS),
    packages_left: packagesLeft(s, now),
    recorded_left: recordedLeft(s, now),   // null = unlimited (only the retired passes)
    recorded_total: recordedAllowance(s, now) ?? null,
    // project builds this month on a paid plan or the trial (1); null = a build is one tailored resume (credit)
    builds_left: buildsLeft(s, now),
    builds_total: buildsLeft(s, now) === null ? null : planFor(s, now).projectBuilds ?? null,
    // the day the monthly counters (recorded, builds, finishes) start again
    month_reset: monthResets(now * 1000),
    // the apply agent's finishes this month: "N of M left", and the day they start again
    finishes_left: finishesLeft(s, now),
    finishes_limit: planFor(s, now).agentFinishes,
    finishes_reset: monthResets(now * 1000),
    avatar_seconds_left: secs,
    // The trial's one live interview (300 while it can be started, or given back after a call
    // under a minute, else 0): never folded into avatar_seconds_left or interviews_left, which
    // older apps read as "on a paid plan".
    trial_interview_seconds: trialInterviewSeconds(s, now, lastTrialSession),
    llm_model: modelFor(planFor(s, now), env),
    // The free trial (2026-12-08): what the account may use now, the trial's state, and how many
    // jobs a preview shows.
    access: accessOf(s, now),
    trial: trialView(s, now),
    preview_size: PREVIEW_SIZE,
    // Pay as you go (2026-12-09): the wallet and what one action costs.
    credit: creditView(s),
  };
}

/** The wallet as the app shows it (/me/usage and /billing/offers `current.credit`). */
export function creditView(s: AccountState) {
  return { balance_cents: Math.max(0, s.creditCents ?? 0), next_expiry: s.creditNextExpiry ?? null,
           resume_cents: CREDIT_RESUME_CENTS, interview_cents: CREDIT_INTERVIEW_CENTS,
           recorded_cents: CREDIT_RECORDED_CENTS };
}

/** Calendar-month key for the free monthly counters, in UTC like the Python broker. */
export function periodOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

/** UTC day key for the daily limits (free pool, registrations). */
export function dayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

// ---- Maud's help answers (2026-12-16) ---- //
// Questions about how the app works, answered from the help articles (orb/kb in the app). Free for
// every account whatever its plan or trial state: never a paywall, never counted against the
// trial's resumes, a plan's AI or credit. Capped per account per Chicago day instead.

/** The help model. TAILOR_HELP_MODEL overrides it (to compare with claude-sonnet-5-5 for a while). */
export const HELP_MODEL = "claude-haiku-5-5";
export const HELP_DAILY_LIMIT = 20;
/** (2026-12-21) a paying account (an active plan or pay-as-you-go credit) gets more help answers a day. */
export const HELP_DAILY_LIMIT_PAID = 50;
export const HELP_MAX_OUTPUT_TOKENS = 2_000;   // 2026-12-17: 800 cut off answers in other languages (thinking counts)
/** The most input one help call may carry (~1 token / 4 chars): the articles are about 12k tokens,
 * so this leaves room for a few turns of the conversation and keeps the free route from being a
 * free model for anything else. */
export const HELP_MAX_INPUT_CHARS = 160_000;
export const HELP_PURPOSE = "help";
/** (security batch 2, 2026-12-22) The most input plus output tokens every account's help answers
 * together may use in one Chicago day (help_pool, migration 0040), cache reads included; past it
 * every help question gets the per-account limit's answer until the next day. HELP_POOL_DAILY_TOKENS
 * overrides it. About 500 answers a day (each holds ~16k tokens of articles plus up to 2k out); on
 * Claude Haiku 5.5 at most a few dollars a day, whoever is asking. */
export const HELP_POOL_DAILY_TOKENS = 10_000_000;
/** Shares of that pool, in percent, for accounts that are not paying (helpShares): one client
 * network's, one account's, and that of all accounts with no e-mail together. So no one of them can
 * use up the day for everyone. At the default pool a network has about 80 answers a day and an
 * account more than its HELP_DAILY_LIMIT questions of the usual size. */
export const HELP_NETWORK_SHARE = 20;
export const HELP_ACCOUNT_SHARE = 8;
export const HELP_NO_EMAIL_SHARE = 20;
/** (2026-12-21) never names a count or a limit: past the day's answers the app brings in the team. */
export const HELP_LIMIT_MESSAGE = "Let me bring in someone from our team so you get the right answer.";

export function helpModel(env: { TAILOR_HELP_MODEL?: string }): string {
  return (env.TAILOR_HELP_MODEL || "").trim() || HELP_MODEL;
}

/** The day on the Chicago clock (America/Chicago, so CST or CDT as the date says), "YYYY-MM-DD".
 * The owner is in Chicago, so "20 a day" turns over at his midnight. */
export function chicagoDayOf(nowMs: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(nowMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
