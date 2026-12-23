// D1 access for the meter, ported from backend/store_sqlite.py.
//
// Every counter change is ONE SQL statement (an upsert, or a guarded UPDATE ... RETURNING), never
// read-then-write in JavaScript: two requests from the same account can run on different
// isolates at the same moment, and a read-modify-write would lose one of the updates.

import {
  AccountState, CREDIT_DAYS, DAY_SECONDS, DEFAULT_PLAN, EMPTY_STATE, ONE_TIME_PASSES, PASSES, PLANS, SUBSCRIPTION_PLANS,
  AVATAR_FIRST_BEAT_SECONDS, AVATAR_JOIN_SECONDS, AVATAR_QUIET_SECONDS, CALL_SAFETY_SECONDS, TRIAL_CALL_SAFETY_SECONDS,
  TRIAL_INTERVIEW_GIVE_BACK_ROOM_SECONDS, TRIAL_INTERVIEW_GIVE_BACK_SECONDS, TRIAL_INTERVIEW_GIVE_BACKS, TRIAL_RESUMES,
  TRIAL_SECONDS, type TrialCaps, trialCallSafety, TRIAL_INTERVIEW_SECONDS, type TrialSession, testerCaps, TESTER_KEYS,
  testerSettingsOf,
} from "./metering";

export const FREE_POOL_USER = "__free_pool__"; // the free tier's shared daily budget lives here

interface UserRow {
  plan: string; pass_until: number; pass_seconds: number; pass_packages: number; credit_seconds: number; credit_tokens: number;
}
interface WalletRow { cents: number | null; next: number | null }
interface UsageRow { llm_tokens: number; packages: number; recorded_interviews?: number; agent_finishes?: number; project_builds?: number }
interface TrialRow {
  email: string | null; trial_started_at: number | null; trial_resumes_used: number; trial_tokens: number;
  trial_last_package: number | null; trial_ended_reason: string | null; trial_interview_at?: number | null;
  trial_interview_retries?: number; tester?: number; trial_interviews?: number;
}

/** The admin dashboard's free-pool override (admin_settings "free_pool_cap"): a token count, or
 * null for the deploy's FREE_POOL_DAILY_TOKENS. 0 pauses the free AI. */
export const FREE_POOL_CAP_KEY = "free_pool_cap";
export function poolCapOverride(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The trial columns of an accounts row, as AccountState fields (migrations/0020_trial.sql). */
export function trialFields(tr: TrialRow | undefined): Partial<AccountState> {
  return {
    hasEmail: Boolean(tr?.email), trialStartedAt: tr?.trial_started_at ?? null,
    trialResumesUsed: tr?.trial_resumes_used ?? 0, trialTokens: tr?.trial_tokens ?? 0,
    trialLastPackage: tr?.trial_last_package ?? null, trialEndedReason: tr?.trial_ended_reason ?? null,
    trialInterviewAt: tr?.trial_interview_at ?? null, trialInterviewRetries: tr?.trial_interview_retries ?? 0,
    trialInterviews: tr?.trial_interviews ?? 0, tester: (tr?.tester ?? 0) === 1,
  };
}

/** The tester settings rows (admin_settings "tester_*"), for testerCapsFrom. */
export const testerSettingsStmt = (db: D1Database) =>
  db.prepare(`SELECT key, value FROM admin_settings WHERE key IN (${Object.values(TESTER_KEYS).map((k) => `'${k}'`).join(", ")})`);
/** The Tester caps from those rows (the defaults for a missing one). */
export const testerCapsFrom = (rows: unknown[] | undefined): TrialCaps =>
  testerCaps(testerSettingsOf((rows ?? []) as Array<{ key: string; value: string }>));

export const TRIAL_COLUMNS =
  "email, trial_started_at, trial_resumes_used, trial_tokens, trial_last_package, trial_ended_reason, trial_interview_at, " +
  "trial_interview_retries, tester, trial_interviews";

/** Everything one request needs about an account, plus today's free-pool spend and the pool's
 * override, in one batch (one round trip to D1 instead of six). `now` decides which credit lots
 * have expired. */
export async function loadState(db: D1Database, user: string, period: string, day: string,
                                now: number = Math.floor(Date.now() / 1000)):
    Promise<{ state: AccountState; freePoolTokens: number; freePoolCap: number | null }> {
  const [u, use, pool, cap, acct, wallet, tset] = await db.batch([
    db.prepare("SELECT plan, pass_until, pass_seconds, pass_packages, credit_seconds, credit_tokens FROM users WHERE user = ?")
      .bind(user),
    db.prepare("SELECT llm_tokens, packages, recorded_interviews, agent_finishes, project_builds FROM usage WHERE user = ? AND period = ?")
      .bind(user, period),
    db.prepare("SELECT llm_tokens, packages FROM usage WHERE user = ? AND period = ?").bind(FREE_POOL_USER, day),
    db.prepare("SELECT value FROM admin_settings WHERE key = ?").bind(FREE_POOL_CAP_KEY),
    db.prepare(`SELECT ${TRIAL_COLUMNS} FROM accounts WHERE account_id = ?`).bind(user),
    db.prepare("SELECT SUM(cents_left) AS cents, MIN(expires_at) AS next FROM credit_lots " +
               "WHERE user = ? AND expires_at > ? AND cents_left > 0").bind(user, now),
    testerSettingsStmt(db),
  ]);
  const ur = (u!.results[0] as UserRow | undefined);
  const us = (use!.results[0] as UsageRow | undefined);
  const pr = (pool!.results[0] as UsageRow | undefined);
  const trial = trialFields(acct!.results[0] as TrialRow | undefined);
  if (trial.tester) trial.testerCaps = testerCapsFrom(tset!.results);
  const w = (wallet!.results[0] as WalletRow | undefined);
  const credit = { creditCents: w?.cents ?? 0, creditNextExpiry: w?.next ?? null, creditTokens: ur?.credit_tokens ?? 0 };
  const state: AccountState = ur
    ? { plan: ur.plan, passUntil: ur.pass_until, passSeconds: ur.pass_seconds,
        passPackages: ur.pass_packages, creditSeconds: ur.credit_seconds,
        llmTokens: us?.llm_tokens ?? 0, packagesUsed: us?.packages ?? 0,
        recordedUsed: us?.recorded_interviews ?? 0, finishesUsed: us?.agent_finishes ?? 0,
        buildsUsed: us?.project_builds ?? 0, ...trial, ...credit }
    : { ...EMPTY_STATE, llmTokens: us?.llm_tokens ?? 0, packagesUsed: us?.packages ?? 0,
        recordedUsed: us?.recorded_interviews ?? 0, finishesUsed: us?.agent_finishes ?? 0,
        buildsUsed: us?.project_builds ?? 0, ...trial, ...credit };
  const capRow = (cap!.results[0] as { value: string } | undefined);
  return { state, freePoolTokens: pr?.llm_tokens ?? 0, freePoolCap: poolCapOverride(capRow?.value) };
}

/** Add the tokens a completion spent; returns the account's new monthly total, or, with `trial`,
 * the new total over the whole trial (accounts.trial_tokens, the trial's safety net), or, with
 * `credit`, the credit tokens LEFT (users.credit_tokens, never below zero: two calls that passed the
 * pre-check at once can together spend a little more than was left, like a plan's monthly cap).
 * The free pool is charged in the same batch when the trial pays. The monthly counter always counts,
 * for reporting, and so a plan over its cap stays over it and keeps drawing on credit. */
export async function recordLlm(db: D1Database, user: string, period: string, tokens: number,
                                poolDay: string | null, trial = false, credit = false): Promise<number> {
  const add = (who: string, per: string) => db.prepare(
    "INSERT INTO usage(user, period, llm_tokens) VALUES(?, ?, ?) " +
    "ON CONFLICT(user, period) DO UPDATE SET llm_tokens = llm_tokens + excluded.llm_tokens " +
    "RETURNING llm_tokens").bind(who, per, tokens);
  const stmts = [add(user, period)];
  if (poolDay) stmts.push(add(FREE_POOL_USER, poolDay));
  if (trial) {
    stmts.push(db.prepare("UPDATE accounts SET trial_tokens = trial_tokens + ? WHERE account_id = ? RETURNING trial_tokens")
      .bind(tokens, user));
  }
  if (credit) {
    stmts.push(db.prepare("UPDATE users SET credit_tokens = MAX(0, credit_tokens - ?) WHERE user = ? RETURNING credit_tokens")
      .bind(tokens, user));
  }
  const res = await db.batch<{ llm_tokens?: number; trial_tokens?: number; credit_tokens?: number }>(stmts);
  if (credit) return res[res.length - 1]!.results[0]?.credit_tokens ?? 0;
  if (trial) {
    const t = res[res.length - 1]!.results[0]?.trial_tokens;
    if (t !== undefined) return t;
  }
  return res[0]!.results[0]!.llm_tokens!;
}

/** Which counter pays for one model call (metering.requireLlm decides). */
export type LlmBucket = "plan" | "trial" | "credit";

/** Hold `tokens` against the bucket that pays, BEFORE the model is called: one guarded statement,
 * so two calls at once cannot both pass on the same balance. `cap` is the bucket's limit (the plan's
 * monthly cap, or the trial's whole-trial cap; null = none). The trial's hold also counts in the
 * free pool for the day (`poolDay`), guarded by `poolCap` (the free tier's daily budget) in the same
 * atomic batch, so parallel trial calls cannot together pass the pool either (security batch 2:
 * the pool used to be checked from a value read before any hold). Returns "ok", "cap" when the
 * balance cannot cover the hold any more, or "pool" when the free pool for the day cannot.
 * settleLlm turns the hold into the real spend afterwards. */
export async function reserveLlm(db: D1Database, user: string, bucket: LlmBucket, period: string,
                                 poolDay: string | null, tokens: number, cap: number | null,
                                 poolCap: number | null = null): Promise<"ok" | "cap" | "pool"> {
  const n = Math.max(0, Math.ceil(tokens));
  if (bucket === "credit") {
    const row = await db.prepare(
      "UPDATE users SET credit_tokens = credit_tokens - ?1 WHERE user = ?2 AND credit_tokens >= ?1 RETURNING credit_tokens")
      .bind(n, user).first();
    return row ? "ok" : "cap";
  }
  if (bucket === "trial") {
    if (!poolDay) {
      const row = await db.prepare(
        "UPDATE accounts SET trial_tokens = trial_tokens + ?1 WHERE account_id = ?2 " +
        "AND (?3 IS NULL OR trial_tokens + ?1 <= ?3) RETURNING trial_tokens")
        .bind(n, user, cap).first();
      return row ? "ok" : "cap";
    }
    // One batch (one transaction): the trial's hold is taken only when the pool for the day has room
    // for it too, and the pool is charged only when that guarded UPDATE changed the row (changes()).
    const [trial] = await db.batch([
      db.prepare(
        "UPDATE accounts SET trial_tokens = trial_tokens + ?1 WHERE account_id = ?2 " +
        "AND (?3 IS NULL OR trial_tokens + ?1 <= ?3) " +
        "AND (?6 IS NULL OR COALESCE((SELECT llm_tokens FROM usage WHERE user = ?4 AND period = ?5), 0) + ?1 <= ?6) " +
        "RETURNING trial_tokens").bind(n, user, cap, FREE_POOL_USER, poolDay, poolCap),
      db.prepare(
        "INSERT INTO usage(user, period, llm_tokens) SELECT ?1, ?2, ?3 WHERE changes() = 1 " +
        "ON CONFLICT(user, period) DO UPDATE SET llm_tokens = llm_tokens + excluded.llm_tokens")
        .bind(FREE_POOL_USER, poolDay, n),
    ]);
    if (trial!.results.length) return "ok";
    // Refused: say which guard did it, so the caller can answer "busy" rather than "limit reached".
    if (poolCap !== null) {
      const pool = await db.prepare("SELECT llm_tokens FROM usage WHERE user = ? AND period = ?")
        .bind(FREE_POOL_USER, poolDay).first<{ llm_tokens: number }>();
      if ((pool?.llm_tokens ?? 0) + n > poolCap) return "pool";
    }
    return "cap";
  }
  const row = await db.prepare(
    "INSERT INTO usage(user, period, llm_tokens) SELECT ?1, ?2, ?3 WHERE ?4 IS NULL OR ?3 <= ?4 " +
    "ON CONFLICT(user, period) DO UPDATE SET llm_tokens = llm_tokens + excluded.llm_tokens " +
    "WHERE ?4 IS NULL OR llm_tokens + excluded.llm_tokens <= ?4 RETURNING llm_tokens")
    .bind(user, period, n, cap).first();
  return row ? "ok" : "cap";
}

/** Replace a hold made by reserveLlm with what the call really spent (`spent`; 0 when the call
 * failed, which gives the whole hold back). Returns what recordLlm returns: the plan's monthly
 * total, the trial's total, or the credit tokens left. The monthly counter counts every call, for
 * reporting, as recordLlm does. */
export async function settleLlm(db: D1Database, user: string, bucket: LlmBucket, period: string,
                                poolDay: string | null, reserved: number, spent: number): Promise<number> {
  const held = Math.max(0, Math.ceil(reserved));
  const real = Math.max(0, Math.floor(spent));
  const delta = real - held;
  if (bucket === "plan") {
    const row = await db.prepare(
      "INSERT INTO usage(user, period, llm_tokens) VALUES(?1, ?2, ?3) " +
      "ON CONFLICT(user, period) DO UPDATE SET llm_tokens = MAX(0, llm_tokens + ?4) RETURNING llm_tokens")
      .bind(user, period, real, delta).first<{ llm_tokens: number }>();
    if (real === 0) {
      // A failed call: drop the row the hold created if nothing else is counted on it.
      await db.prepare(
        "DELETE FROM usage WHERE user = ? AND period = ? AND llm_tokens = 0 AND avatar_used = 0 AND packages = 0 " +
        "AND pass_packages = 0 AND recorded_interviews = 0 AND agent_finishes = 0 AND project_builds = 0 " +
        "AND build_returns = 0").bind(user, period).run();
    }
    return row?.llm_tokens ?? 0;
  }
  const stmts: D1PreparedStatement[] = [];
  if (real > 0) {
    stmts.push(db.prepare(
      "INSERT INTO usage(user, period, llm_tokens) VALUES(?, ?, ?) " +
      "ON CONFLICT(user, period) DO UPDATE SET llm_tokens = llm_tokens + excluded.llm_tokens").bind(user, period, real));
  }
  if (bucket === "trial") {
    if (poolDay) {
      stmts.push(db.prepare("UPDATE usage SET llm_tokens = MAX(0, llm_tokens + ?) WHERE user = ? AND period = ?")
        .bind(delta, FREE_POOL_USER, poolDay));
    }
    stmts.push(db.prepare(
      "UPDATE accounts SET trial_tokens = MAX(0, trial_tokens + ?) WHERE account_id = ? RETURNING trial_tokens")
      .bind(delta, user));
  } else {
    stmts.push(db.prepare(
      "UPDATE users SET credit_tokens = MAX(0, credit_tokens - ?) WHERE user = ? RETURNING credit_tokens")
      .bind(delta, user));
  }
  const res = await db.batch<{ trial_tokens?: number; credit_tokens?: number }>(stmts);
  const last = res[res.length - 1]!.results[0];
  return (bucket === "trial" ? last?.trial_tokens : last?.credit_tokens) ?? 0;
}

/** Start one tailored resume of the free trial: one guarded UPDATE, so the check (trial running,
 * under 3 resumes) and the count are one atomic step and two starts at once cannot both take the
 * last one. Also notes when it started (TRIAL_FINISH_GRACE). Returns the resumes used now, or null
 * when the trial had none left (or is over). */
export async function takeTrialPackage(db: D1Database, user: string, now: number,
                                       caps: Pick<TrialCaps, "seconds" | "resumes"> = { seconds: TRIAL_SECONDS, resumes: TRIAL_RESUMES }):
    Promise<number | null> {
  const row = await db.prepare(
    "UPDATE accounts SET trial_resumes_used = trial_resumes_used + 1, trial_last_package = ?1 " +
    "WHERE account_id = ?2 AND trial_started_at IS NOT NULL AND trial_started_at > ?1 - ?3 " +
    "AND trial_resumes_used < ?4 RETURNING trial_resumes_used")
    .bind(now, user, caps.seconds, caps.resumes).first<{ trial_resumes_used: number }>();
  return row ? row.trial_resumes_used : null;
}

/** Claim one of the trial's live interviews (the free trial has 1; a tester the settings' number):
 * one guarded UPDATE, so the check (trial running, an interview left) and the claim are one atomic
 * step and two starts at once cannot both get the last room. An account from before the count
 * (trial_interview_at set, trial_interviews 0) has used its one. True when this call claimed one. */
export async function takeTrialInterview(db: D1Database, user: string, now: number,
                                         caps: Pick<TrialCaps, "seconds" | "resumes" | "interviews"> =
                                           { seconds: TRIAL_SECONDS, resumes: TRIAL_RESUMES, interviews: 1 }): Promise<boolean> {
  const row = await db.prepare(
    "UPDATE accounts SET trial_interview_at = ?1, " +
    "trial_interviews = MAX(trial_interviews, CASE WHEN trial_interview_at IS NULL THEN 0 ELSE 1 END) + 1 " +
    "WHERE account_id = ?2 AND trial_started_at IS NOT NULL " +
    "AND MAX(trial_interviews, CASE WHEN trial_interview_at IS NULL THEN 0 ELSE 1 END) < ?5 " +
    "AND trial_started_at > ?1 - ?3 AND trial_resumes_used < ?4 RETURNING trial_interview_at")
    .bind(now, user, caps.seconds, caps.resumes, caps.interviews).first<{ trial_interview_at: number }>();
  return Boolean(row);
}

/** The latest room of the account's trial interview, or null when it never had one. */
export async function latestTrialSession(db: D1Database, user: string): Promise<TrialSession | null> {
  return await db.prepare(
    "SELECT started, ended, used, end_by FROM avatar_sessions WHERE user = ? AND trial = 1 ORDER BY started DESC, rowid DESC LIMIT 1")
    .bind(user).first<TrialSession>();
}

/** Claim the trial's interview AGAIN after a call that counted under a minute (a give-back). One
 * guarded UPDATE: the claim must still be the one this request read (`prevAt`, `prevRetries`), the
 * trial running, fewer than TRIAL_INTERVIEW_GIVE_BACKS give-backs, and the claim's latest room over
 * (ended, or past Tavus's hard stop) with under TRIAL_INTERVIEW_GIVE_BACK_SECONDS counted. Two
 * re-claims at once: the first moves trial_interview_at, so the second matches nothing. True when
 * this call re-claimed it. */
export async function retakeTrialInterview(db: D1Database, user: string, now: number, prevAt: number,
                                           prevRetries: number,
                                           caps: Pick<TrialCaps, "seconds" | "resumes"> = { seconds: TRIAL_SECONDS, resumes: TRIAL_RESUMES }):
    Promise<boolean> {
  const row = await db.prepare(
    `UPDATE accounts SET trial_interview_at = ?1, trial_interview_retries = trial_interview_retries + 1
     WHERE account_id = ?2 AND trial_interview_at = ?3 AND trial_interview_retries = ?4
       AND trial_interview_retries < ?5
       AND trial_started_at IS NOT NULL AND trial_started_at > ?1 - ?6 AND trial_resumes_used < ?7
       AND (SELECT s.started >= accounts.trial_interview_at AND s.used < ?8
                   AND s.ended > 0 AND COALESCE(s.end_by, '') <> 'server' AND s.ended - s.started < ?9
            FROM avatar_sessions s WHERE s.user = ?2 AND s.trial = 1
            ORDER BY s.started DESC, s.rowid DESC LIMIT 1) = 1
     RETURNING trial_interview_at`,
  ).bind(now, user, prevAt, prevRetries, TRIAL_INTERVIEW_GIVE_BACKS, caps.seconds, caps.resumes,
         TRIAL_INTERVIEW_GIVE_BACK_SECONDS, TRIAL_INTERVIEW_GIVE_BACK_ROOM_SECONDS).first<{ trial_interview_at: number }>();
  return Boolean(row);
}

/** Undo a claim when its room could not be made (Tavus failed): only the claim made at `at`, so a
 * later successful claim is never undone. A new claim (`fresh`) goes back to the claim before it
 * (none: unused) and gives its interview back to the count; a re-claim goes back to the previous
 * claim and gives its give-back back too. */
export async function releaseTrialInterview(db: D1Database, user: string, at: number,
                                            prev: { at: number | null; retries: number; fresh?: boolean } | null = null):
    Promise<void> {
  if (!prev || prev.fresh) {
    await db.prepare(
      "UPDATE accounts SET trial_interview_at = ?, trial_interviews = MAX(0, trial_interviews - 1) " +
      "WHERE account_id = ? AND trial_interview_at = ?")
      .bind(prev ? prev.at : null, user, at).run();
    return;
  }
  await db.prepare(
    "UPDATE accounts SET trial_interview_at = ?, trial_interview_retries = ? " +
    "WHERE account_id = ? AND trial_interview_at = ?")
    .bind(prev.at, prev.retries, user, at).run();
}

/** Take one package from the active pass's balance. The WHERE clause is the allowance check, so
 * the check and the decrement are one atomic step. Returns the balance left, or null when none
 * was left (or the pass ended in the meantime). */
export async function takePassPackage(db: D1Database, user: string, now: number,
                                      period?: string): Promise<number | null> {
  const row = await db.prepare(
    "UPDATE users SET pass_packages = pass_packages - 1 " +
    "WHERE user = ? AND pass_packages > 0 AND pass_until > ? RETURNING pass_packages")
    .bind(user, now).first<{ pass_packages: number }>();
  if (!row) return null;
  // Reporting only (the admin dashboard's "packages this month"); never part of the allowance.
  if (period) {
    await db.prepare(
      "INSERT INTO usage(user, period, pass_packages) VALUES(?, ?, 1) " +
      "ON CONFLICT(user, period) DO UPDATE SET pass_packages = pass_packages + 1")
      .bind(user, period).run();
  }
  return row.pass_packages;
}

/** Count one free package this month, unless the free allowance is already used up (the
 * conflict UPDATE is skipped then and RETURNING yields no row). Returns packages used, or null. */
export async function takeFreePackage(db: D1Database, user: string, period: string): Promise<number | null> {
  const allowance = PLANS[DEFAULT_PLAN]!.packages;
  const row = await db.prepare(
    "INSERT INTO usage(user, period, packages) VALUES(?, ?, 1) " +
    "ON CONFLICT(user, period) DO UPDATE SET packages = packages + 1 WHERE packages < ? " +
    "RETURNING packages")
    .bind(user, period, allowance).first<{ packages: number }>();
  return row ? row.packages : null;
}

/** Count one scored recorded practice interview this month, unless the allowance (the trial's 1,
 * or a plan's 20 or 40) is already used up (the conflict UPDATE is skipped then and RETURNING
 * yields no row). One statement, so two scores landing at once cannot both take the last one.
 * Returns how many are used this month, or null when none was left. */
export async function takeRecorded(db: D1Database, user: string, period: string,
                                   allowance: number = PLANS[DEFAULT_PLAN]!.recordedInterviews ?? 0): Promise<number | null> {
  if (allowance <= 0) return null;
  const row = await db.prepare(
    "INSERT INTO usage(user, period, recorded_interviews) VALUES(?, ?, 1) " +
    "ON CONFLICT(user, period) DO UPDATE SET recorded_interviews = recorded_interviews + 1 " +
    "WHERE recorded_interviews < ? RETURNING recorded_interviews")
    .bind(user, period, allowance).first<{ recorded_interviews: number }>();
  return row ? row.recorded_interviews : null;
}

/** How long after it started a counted project build may be given back (it failed before making
 * any files). A build that fails before making files fails in its first minutes. */
export const BUILD_RETURN_SECONDS = 30 * 60;

/** How many counted builds an account may be given back in one calendar month. The server cannot
 * see whether a build failed (the app says so), so give-backs are capped: the month's allowance
 * can grow by at most this many, however often the app asks. */
export const BUILD_RETURNS_PER_MONTH = 2;

/** Count one project build on a paid plan this month, unless the plan's allowance is used up
 * (one guarded statement, like takeFinish), and record a claim for it so it can be given back
 * once if it fails before making any files. Returns {used, claim}, or null when none was left. */
export async function takeBuild(db: D1Database, user: string, period: string, allowance: number,
                                now: number): Promise<{ used: number; claim: string } | null> {
  if (allowance <= 0) return null;
  const row = await db.prepare(
    "INSERT INTO usage(user, period, project_builds) VALUES(?, ?, 1) " +
    "ON CONFLICT(user, period) DO UPDATE SET project_builds = project_builds + 1 " +
    "WHERE project_builds < ? RETURNING project_builds")
    .bind(user, period, allowance).first<{ project_builds: number }>();
  if (!row) return null;
  const claim = crypto.randomUUID();
  await db.batch([
    db.prepare("DELETE FROM build_claims WHERE created < ?").bind(now - 7 * 86_400),
    db.prepare("INSERT INTO build_claims(id, user, period, created) VALUES(?, ?, ?, ?)").bind(claim, user, period, now),
  ]);
  return { used: row.project_builds, claim };
}

/** Give back one counted project build: only the account that started it, only once, only within
 * BUILD_RETURN_SECONDS, at most BUILD_RETURNS_PER_MONTH in a month, and into the month it was
 * counted in (never below zero). One batch: the claim is marked only when that month's row has a
 * give-back left, and the row changes only when the claim was marked. Returns whether it was given
 * back. */
export async function returnBuild(db: D1Database, user: string, claim: string, now: number): Promise<boolean> {
  if (!claim) return false;
  const c = await db.prepare("SELECT period FROM build_claims WHERE id = ? AND user = ? AND returned_at IS NULL AND created >= ?")
    .bind(claim, user, now - BUILD_RETURN_SECONDS).first<{ period: string }>();
  if (!c) return false;
  const [marked] = await db.batch([
    db.prepare(
      "UPDATE build_claims SET returned_at = ?1 WHERE id = ?2 AND user = ?3 AND returned_at IS NULL AND created >= ?4 " +
      "AND EXISTS (SELECT 1 FROM usage WHERE user = ?3 AND period = ?5 AND project_builds > 0 AND build_returns < ?6)")
      .bind(now, claim, user, now - BUILD_RETURN_SECONDS, c.period, BUILD_RETURNS_PER_MONTH),
    db.prepare(
      "UPDATE usage SET project_builds = project_builds - 1, build_returns = build_returns + 1 " +
      "WHERE user = ? AND period = ? AND changes() = 1").bind(user, c.period),
  ]);
  return (marked!.meta.changes ?? 0) > 0;
}

/** Count one application the apply agent finishes this month, unless the plan's allowance is
 * already used up (the conflict UPDATE is skipped then and RETURNING yields no row). One
 * statement, so two applications starting at once cannot both take the last one. Returns how many
 * are used this month, or null when none was left. */
export async function takeFinish(db: D1Database, user: string, period: string, allowance: number): Promise<number | null> {
  if (allowance <= 0) return null;
  const row = await db.prepare(
    "INSERT INTO usage(user, period, agent_finishes) VALUES(?, ?, 1) " +
    "ON CONFLICT(user, period) DO UPDATE SET agent_finishes = agent_finishes + 1 " +
    "WHERE agent_finishes < ? RETURNING agent_finishes")
    .bind(user, period, allowance).first<{ agent_finishes: number }>();
  return row ? row.agent_finishes : null;
}

/** Store a pass on an account (the same contract as UsageStore.set_pass). A purchase goes through
 * grantPassOnce; tests and an operator use this directly. */
export async function setPass(db: D1Database, user: string, name: string, until: number,
                              seconds: number, packages: number): Promise<void> {
  await db.prepare(
    "INSERT INTO users(user, plan, pass_until, pass_seconds, pass_packages) " +
    "VALUES(?, ?, ?, MAX(0, ?), MAX(0, ?)) ON CONFLICT(user) DO UPDATE SET " +
    "plan = excluded.plan, pass_until = excluded.pass_until, " +
    "pass_seconds = excluded.pass_seconds, pass_packages = excluded.pass_packages")
    .bind(user, name, Math.trunc(until), Math.trunc(seconds), Math.trunc(packages)).run();
}

/** Add tokens to a monthly counter without a model call (tests and an operator use this). */
export async function addLlmTokens(db: D1Database, user: string, period: string, tokens: number): Promise<void> {
  await recordLlm(db, user, period, tokens, null);
}

/** Deduct up to `seconds` of live-interview time, the active pass first, then purchased credits,
 * never below zero, and return the seconds LEFT afterwards. One statement: in an UPDATE every SET
 * expression reads the row's OLD values, so the pass share and the credit share come from the same
 * snapshot, atomically, even if two heartbeats land on different isolates at once. */
export async function consumeAvatar(db: D1Database, user: string, seconds: number,
                                    now: number): Promise<number> {
  const take = Math.max(0, Math.floor(seconds));
  const fromPass = "(CASE WHEN pass_until > ?2 THEN MIN(?1, MAX(pass_seconds, 0)) ELSE 0 END)";
  const row = await db.prepare(
    `UPDATE users SET
       pass_seconds = pass_seconds - ${fromPass},
       credit_seconds = credit_seconds - MIN(?1 - ${fromPass}, MAX(credit_seconds, 0))
     WHERE user = ?3
     RETURNING pass_seconds, credit_seconds, pass_until`,
  ).bind(take, now, user).first<{ pass_seconds: number; credit_seconds: number; pass_until: number }>();
  if (!row) return 0;                                  // no account row: no balance at all
  return (row.pass_until > now ? Math.max(0, row.pass_seconds) : 0) + Math.max(0, row.credit_seconds);
}

/** Seconds held for one paid interview: how many came from the plan (the rest from purchased
 * seconds), the plan's pass_until at that moment, and the balance left after the hold. */
export interface AvatarHold { held: number; fromPass: number; until: number; left: number }

/** Take `seconds` of live-interview time from the balance when a room is made, the plan's seconds
 * first, then purchased ones, or nothing when the two together cannot cover it. The UPDATE only
 * applies to the balance this request read, so two starts at once cannot both take the same
 * seconds (a lost race reads again, a few times). null when the balance does not cover it. */
export async function holdAvatar(db: D1Database, user: string, seconds: number, now: number): Promise<AvatarHold | null> {
  const need = Math.max(0, Math.floor(seconds));
  for (let i = 0; i < 4; i++) {
    const u = await db.prepare("SELECT pass_seconds, credit_seconds, pass_until FROM users WHERE user = ?")
      .bind(user).first<{ pass_seconds: number; credit_seconds: number; pass_until: number }>();
    if (!u) return null;
    const pass = u.pass_until > now ? Math.max(0, u.pass_seconds) : 0;
    const credit = Math.max(0, u.credit_seconds);
    if (pass + credit < need) return null;
    const fromPass = Math.min(need, pass);
    const row = await db.prepare(
      "UPDATE users SET pass_seconds = pass_seconds - ?1, credit_seconds = credit_seconds - ?2 " +
      "WHERE user = ?3 AND pass_seconds = ?4 AND credit_seconds = ?5 AND pass_until = ?6 RETURNING user")
      .bind(fromPass, need - fromPass, user, u.pass_seconds, u.credit_seconds, u.pass_until).first();
    if (row) return { held: need, fromPass, until: u.pass_until, left: pass + credit - need };
  }
  return null;
}

/** Give back seconds held for a room: the plan's share only into the same paid period. */
async function returnHeld(db: D1Database, user: string, toPass: number, toCredit: number, until: number) {
  if (toPass <= 0 && toCredit <= 0) return;
  await db.prepare(
    "UPDATE users SET pass_seconds = pass_seconds + (CASE WHEN pass_until = ?1 THEN ?2 ELSE 0 END), " +
    "credit_seconds = credit_seconds + ?3 WHERE user = ?4")
    .bind(until, Math.max(0, toPass), Math.max(0, toCredit), user).run();
}

/** Undo a hold whose room could not be made. */
export async function releaseAvatarHold(db: D1Database, user: string, h: AvatarHold): Promise<void> {
  await returnHeld(db, user, h.fromPass, h.held - h.fromPass, h.until);
}

/** Remember which account started a conversation, so only that account can end it and read it,
 * and what was held for it. */
export async function recordAvatarSession(db: D1Database, id: string, user: string, now: number, trial = false,
                                          hold: AvatarHold | null = null, maxSeconds = 0) {
  await db.prepare(
    "INSERT OR REPLACE INTO avatar_sessions(conversation_id, user, started, trial, held, held_pass, held_until, max_seconds) " +
    "VALUES(?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, user, now, trial ? 1 : 0, hold?.held ?? 0, hold?.fromPass ?? 0, hold?.until ?? 0,
          trial ? Math.max(0, Math.floor(maxSeconds)) : 0).run();
}

/** Whether a conversation's seconds were held at the start (rooms made since holds exist). null
 * when the conversation is not this account's. */
export async function sessionHold(db: D1Database, id: string, user: string):
    Promise<{ held: number; used: number; settled: number } | null> {
  return await db.prepare("SELECT held, used, settled FROM avatar_sessions WHERE conversation_id = ? AND user = ?")
    .bind(id, user).first<{ held: number; used: number; settled: number }>();
}

/** The live-interview seconds the account has now (the plan's, while it runs, and purchased). */
export async function avatarBalance(db: D1Database, user: string, now: number): Promise<number> {
  const u = await db.prepare("SELECT pass_seconds, credit_seconds, pass_until FROM users WHERE user = ?")
    .bind(user).first<{ pass_seconds: number; credit_seconds: number; pass_until: number }>();
  if (!u) return 0;
  return (u.pass_until > now ? Math.max(0, u.pass_seconds) : 0) + Math.max(0, u.credit_seconds);
}

/** End and settle one room, once: mark it ended (at `endAt`, unless the end route already did) and
 * by whom, then charge the server-measured length (less the time to join), or what the heartbeats
 * counted if that is more, never more than was held, and give the rest back. True when this call
 * settled it. */
export async function settleAvatar(db: D1Database, id: string, endAt: number, by: "app" | "server"): Promise<boolean> {
  const row = await db.prepare(
    "UPDATE avatar_sessions SET settled = 1, ended = CASE WHEN ended > 0 THEN ended ELSE ?1 END, " +
    "end_by = COALESCE(end_by, ?2) WHERE conversation_id = ?3 AND settled = 0 " +
    "RETURNING user, started, ended, used, held, held_pass, held_until")
    .bind(endAt, by, id).first<{ user: string; started: number; ended: number; used: number; held: number;
                                 held_pass: number; held_until: number }>();
  if (!row) return false;
  if (row.held > 0) {
    const measured = Math.max(0, row.ended - row.started - AVATAR_JOIN_SECONDS);
    const charge = Math.min(row.held, Math.max(row.used, measured));
    const fromPass = Math.min(charge, row.held_pass);
    await returnHeld(db, row.user, row.held_pass - fromPass, (row.held - row.held_pass) - (charge - fromPass), row.held_until);
  }
  return true;
}

/** End the rooms that have gone quiet: no heartbeat for AVATAR_QUIET_SECONDS (none at all within
 * AVATAR_FIRST_BEAT_SECONDS), or past their hard stop, and not ended by the app. Each is ended on
 * Tavus (`end`, best effort) and settled at the moment it went quiet, at most its hard stop. Runs
 * from the cron, a batch at a time. Returns how many it settled. */
export async function sweepAvatarRooms(db: D1Database, now: number,
                                       end: ((id: string) => Promise<void>) | null, limit = 50): Promise<number> {
  const { results } = await db.prepare(
    "SELECT conversation_id, started, last_beat, trial, max_seconds FROM avatar_sessions " +
    "WHERE settled = 0 AND ended = 0 AND (held > 0 OR trial = 1) AND (" +
    " (last_beat > 0 AND last_beat < ?1 - ?2) OR (last_beat = 0 AND started < ?1 - ?3) OR started < ?1 - ?4) " +
    "ORDER BY started LIMIT ?5")
    .bind(now, AVATAR_QUIET_SECONDS, AVATAR_FIRST_BEAT_SECONDS, CALL_SAFETY_SECONDS, limit)
    .all<{ conversation_id: string; started: number; last_beat: number; trial: number; max_seconds: number }>();
  let n = 0;
  for (const r of results) {
    const stop = r.started + (r.trial ? trialCallSafety(r.max_seconds || TRIAL_INTERVIEW_SECONDS) : CALL_SAFETY_SECONDS);
    const quiet = r.last_beat > 0 ? r.last_beat + AVATAR_QUIET_SECONDS : r.started + AVATAR_FIRST_BEAT_SECONDS;
    if (end && now < stop) {
      try { await end(r.conversation_id); } catch { /* already over */ }
    }
    if (await settleAvatar(db, r.conversation_id, Math.min(now, quiet, stop), "server")) n++;
  }
  return n;
}

/** Whether a conversation is the free trial's interview (its heartbeats draw down no balance).
 * null when the conversation is not this account's. */
export async function sessionIsTrial(db: D1Database, id: string, user: string): Promise<boolean | null> {
  const r = await sessionTrial(db, id, user);
  return r ? r.trial : null;
}

/** The same, with the length a trial or test room was made for (seconds; 300 for an older row). */
export async function sessionTrial(db: D1Database, id: string, user: string):
    Promise<{ trial: boolean; maxSeconds: number } | null> {
  const r = await db.prepare("SELECT trial, max_seconds FROM avatar_sessions WHERE conversation_id = ? AND user = ?")
    .bind(id, user).first<{ trial: number; max_seconds: number }>();
  return r ? { trial: r.trial === 1, maxSeconds: r.max_seconds || TRIAL_INTERVIEW_SECONDS } : null;
}

export async function avatarSessionOwner(db: D1Database, id: string): Promise<string | null> {
  const r = await db.prepare("SELECT user FROM avatar_sessions WHERE conversation_id = ?").bind(id)
    .first<{ user: string }>();
  return r?.user ?? null;
}

export async function markAvatarEnded(db: D1Database, id: string, now: number) {
  await db.prepare("UPDATE avatar_sessions SET ended = ? WHERE conversation_id = ? AND ended = 0")
    .bind(now, id).run();
}

/** Reserve up to `seconds` of charge against one interview, never past `cap` in total, and return
 * how many seconds may actually be charged. Only the account that started the interview counts. */
export async function chargeableSeconds(db: D1Database, id: string, user: string, seconds: number,
                                        cap: number): Promise<number> {
  const row = await db.prepare(
    `UPDATE avatar_sessions SET used = CASE WHEN settled = 0 THEN MIN(?1, used + ?2) ELSE used END,
       last_beat = CASE WHEN settled = 0 THEN ?5 ELSE last_beat END
     WHERE conversation_id = ?3 AND user = ?4
     RETURNING used`,
  ).bind(cap, Math.max(0, Math.floor(seconds)), id, user, Math.floor(Date.now() / 1000)).first<{ used: number }>();
  return row ? row.used : -1;
}

export async function sessionUsed(db: D1Database, id: string, user: string): Promise<number> {
  const r = await db.prepare("SELECT used FROM avatar_sessions WHERE conversation_id = ? AND user = ?")
    .bind(id, user).first<{ used: number }>();
  return r ? r.used : -1;
}

// ---- Stripe purchases (backend/billing.py Billing._apply_payment + Meter.grant_pass) ----------- //
//
// Each grant is ONE D1 batch (a transaction): the grant is guarded by "this key is not in
// processed_events yet" and the key is recorded in the same batch. Stripe redelivering an event,
// or two deliveries landing on different isolates at once, therefore grants exactly once.

const notProcessed = "NOT EXISTS (SELECT 1 FROM processed_events WHERE key = ?1)";
const markProcessed = (db: D1Database, key: string, now: number) =>
  db.prepare("INSERT OR IGNORE INTO processed_events(key, at) VALUES(?, ?)").bind(key, now);

/** Start or extend a pass, once per `key`; returns false when the key was already applied.
 * Same rules as Meter.grant_pass: while a pass is active the end date moves out by the new pass's
 * days and its allowances are ADDED (stacking; the longer pass's name is kept as the label);
 * otherwise a fresh period starts now (leftovers of an expired pass are not revived), in a new
 * users.grant_epoch. `grantId` (the payment, for a purchase) records what this grant gave in
 * paid_grants in the same batch, so a refund or a dispute of that payment can find it
 * (src/refunds.ts); an admin's gift passes none. */
export async function grantPassOnce(db: D1Database, key: string, user: string, passName: string,
                                    now: number, grantId: string | null = null): Promise<boolean> {
  const plan = PLANS[passName];
  if (!plan || plan.days <= 0) throw new Error(`unknown pass: ${passName}`);
  const passList = PASSES.map((n) => `'${n}'`).join(", ");      // our own constants, not input
  const curDays = `(CASE users.plan ${PASSES.map((n) => `WHEN '${n}' THEN ${PLANS[n]!.days}`).join(" ")} ELSE 0 END)`;
  const activeOf = (t: string) => `(${t}.plan IN (${passList}) AND ${t}.pass_until > ?4)`;
  const active = activeOf("users");
  const stmts = [
    db.prepare(
      `INSERT INTO users(user, plan, pass_until, pass_seconds, pass_packages, grant_epoch)
       SELECT ?2, ?3, ?4 + ?5, ?6, ?7, 1 WHERE ${notProcessed}
       ON CONFLICT(user) DO UPDATE SET
         plan = CASE WHEN ${active} AND ${curDays} >= ?8 THEN users.plan ELSE excluded.plan END,
         pass_until = CASE WHEN ${active} THEN users.pass_until + ?5 ELSE excluded.pass_until END,
         pass_seconds = CASE WHEN ${active} THEN MAX(0, users.pass_seconds + ?6) ELSE ?6 END,
         pass_packages = CASE WHEN ${active} THEN MAX(0, users.pass_packages + ?7) ELSE ?7 END,
         grant_epoch = CASE WHEN ${active} THEN users.grant_epoch ELSE users.grant_epoch + 1 END`,
    ).bind(key, user, passName, now, plan.days * DAY_SECONDS, plan.avatarSecondsIncluded,
           plan.packages, plan.days),
    markProcessed(db, key, now),
  ];
  if (grantId) {
    // Before the account row changes, from the same snapshot: the epoch this grant lands in.
    stmts.unshift(db.prepare(
      `INSERT INTO paid_grants(payment_intent, user, kind, plan, seconds, packages, days, period_end, chain, at)
       SELECT ?9, ?2, 'pass', ?3, ?6, ?7, ?8, 0,
              CASE WHEN u.user IS NOT NULL AND ${activeOf("u")} THEN u.grant_epoch ELSE COALESCE(u.grant_epoch, 0) + 1 END, ?4
       FROM (SELECT 1) LEFT JOIN users u ON u.user = ?2 WHERE ${notProcessed}
       ON CONFLICT(payment_intent) DO NOTHING`,
    ).bind(key, user, passName, now, plan.days * DAY_SECONDS, plan.avatarSecondsIncluded, plan.packages, plan.days, grantId));
  }
  const res = await db.batch(stmts);
  return (res[grantId ? 1 : 0]!.meta.changes ?? 0) > 0;
}

/** Add purchased interview seconds (a pack), once per `key`; they never expire. Returns false when
 * the key was already applied. `grantId` (the payment) records the grant for refunds, as above. A
 * balance below zero (seconds a refund took back while they were held in a room, then used) is
 * paid off first. */
export async function addCreditOnce(db: D1Database, key: string, user: string, seconds: number,
                                    now: number, grantId: string | null = null): Promise<boolean> {
  const stmts = [
    db.prepare(
      `INSERT INTO users(user, credit_seconds) SELECT ?2, MAX(0, ?3) WHERE ${notProcessed}
       ON CONFLICT(user) DO UPDATE SET credit_seconds = users.credit_seconds + MAX(0, ?3)`,
    ).bind(key, user, Math.trunc(seconds)),
    markProcessed(db, key, now),
  ];
  if (grantId) {
    stmts.unshift(db.prepare(
      `INSERT INTO paid_grants(payment_intent, user, kind, plan, seconds, packages, days, period_end, chain, at)
       SELECT ?4, ?2, 'pack', '', MAX(0, ?3), 0, 0, 0, 0, ?5 WHERE ${notProcessed}
       ON CONFLICT(payment_intent) DO NOTHING`).bind(key, user, Math.trunc(seconds), grantId, now));
  }
  const res = await db.batch(stmts);
  return (res[grantId ? 1 : 0]!.meta.changes ?? 0) > 0;
}

/** Start the paid period of a renewing plan, once per `key` (the Stripe invoice id); returns false
 * when the key was already applied. The period ends at `periodEnd` (Stripe's period end for that
 * invoice) and its allowances are the plan's, refilled: nothing rolls over from the last period,
 * and it starts a new users.grant_epoch. users.paid_until records the period's end. Exceptions, all
 * in the same single statement:
 *   - a one-time pass still running is not lost: its remaining interviews and packages are added
 *     to the first period, and access runs to whichever ends later (the same epoch);
 *   - access the account has beyond the last paid period (an admin's gifted month, a pass bought on
 *     top of the plan) is kept on top: the new period's access runs that much past `periodEnd`;
 *   - an invoice for a period that does not end after the last one granted (users.paid_until; a late
 *     or older delivery) changes nothing, so an old event can never shorten or refill a newer
 *     period. Before 2026-12-23 this compared pass_until, which a gift moves out, so a gifted
 *     subscriber's next real renewal (a month of 30 days or fewer) was skipped as stale.
 * `grantId` (the payment, or "invoice:<id>" when the invoice does not name it) records what the
 * period gave in paid_grants in the same batch; a late delivery records nothing (it gave nothing). */
export async function grantSubscriptionPeriodOnce(db: D1Database, key: string, user: string, planName: string,
                                                  periodEnd: number, now: number,
                                                  grantId: string | null = null): Promise<boolean> {
  const plan = PLANS[planName];
  if (!plan || !SUBSCRIPTION_PLANS.includes(planName)) throw new Error(`unknown plan: ${planName}`);
  const subs = SUBSCRIPTION_PLANS.map((n) => `'${n}'`).join(", ");     // our own constants, not input
  const passes = ONE_TIME_PASSES.map((n) => `'${n}'`).join(", ");
  const staleOf = (t: string) => `(${t}.paid_until >= ?4)`;
  const carryOf = (t: string) => `(${t}.plan IN (${passes}) AND ${t}.pass_until > ?7)`;
  const stale = staleOf("users"), carry = carryOf("users");
  // What is left of the account's access beyond the last paid period (a gift, a pass on top of the
  // plan): it runs after the new period instead of alongside it.
  const onTop = `(CASE WHEN users.plan IN (${subs}) THEN MAX(0, users.pass_until - MAX(users.paid_until, ?7)) ELSE 0 END)`;
  const stmts = [
    db.prepare(
      `INSERT INTO users(user, plan, pass_until, pass_seconds, pass_packages, grant_epoch, paid_until)
       SELECT ?2, ?3, ?4, ?5, ?6, 1, ?4 WHERE ${notProcessed}
       ON CONFLICT(user) DO UPDATE SET
         plan = CASE WHEN ${stale} THEN users.plan ELSE excluded.plan END,
         pass_until = CASE WHEN ${stale} THEN users.pass_until
                           WHEN ${carry} THEN MAX(users.pass_until, ?4) ELSE ?4 + ${onTop} END,
         pass_seconds = CASE WHEN ${stale} THEN users.pass_seconds
                             WHEN ${carry} THEN MAX(0, users.pass_seconds) + ?5 ELSE ?5 END,
         pass_packages = CASE WHEN ${stale} THEN users.pass_packages
                              WHEN ${carry} THEN MAX(0, users.pass_packages) + ?6 ELSE ?6 END,
         grant_epoch = CASE WHEN ${stale} OR ${carry} THEN users.grant_epoch ELSE users.grant_epoch + 1 END,
         paid_until = CASE WHEN ${stale} THEN users.paid_until ELSE ?4 END`,
    ).bind(key, user, planName, Math.trunc(periodEnd), plan.avatarSecondsIncluded, plan.packages, now),
    markProcessed(db, key, now),
  ];
  if (grantId) {
    stmts.unshift(db.prepare(
      `INSERT INTO paid_grants(payment_intent, user, kind, plan, seconds, packages, days, period_end, chain, at)
       SELECT ?8, ?2, 'period', ?3, ?5, ?6, 0, ?4,
              CASE WHEN u.user IS NOT NULL AND ${carryOf("u")} THEN u.grant_epoch ELSE COALESCE(u.grant_epoch, 0) + 1 END, ?7
       FROM (SELECT 1) LEFT JOIN users u ON u.user = ?2
       WHERE ${notProcessed} AND NOT (u.user IS NOT NULL AND ${staleOf("u")})
       ON CONFLICT(payment_intent) DO NOTHING`,
    ).bind(key, user, planName, Math.trunc(periodEnd), plan.avatarSecondsIncluded, plan.packages, now, grantId));
  }
  const res = await db.batch(stmts);
  return (res[grantId ? 1 : 0]!.meta.changes ?? 0) > 0;
}

/** End a renewing plan's access now (a subscription that was cancelled immediately, or ended
 * unpaid), unless the account has another live subscription. A period that already ended is left
 * as it is. Access beyond the last paid period (an admin's gifted month, a pass bought on top) is
 * not the subscription's to end: that much still runs from now. The paid period ends now too
 * (users.paid_until), so a new subscription's first period is never taken for a stale one. */
export async function endSubscriptionAccess(db: D1Database, user: string, subId: string, now: number): Promise<void> {
  const subs = SUBSCRIPTION_PLANS.map((n) => `'${n}'`).join(", ");
  await db.prepare(
    `UPDATE users SET pass_until = MIN(pass_until, ?1 + MAX(0, pass_until - MAX(paid_until, ?1))),
       paid_until = MIN(paid_until, ?1)
     WHERE user = ?2 AND plan IN (${subs})
     AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE user = ?2 AND id != ?3
                     AND status IN ('active', 'trialing', 'past_due'))`,
  ).bind(now, user, subId).run();
}

// ---- pay as you go: the credit wallet (owner decision 2026-12-09) ------------------------------ //

/** Grant a credit purchase once per `source` (the Stripe checkout session): a lot of `cents` that
 * expires CREDIT_DAYS after now. credit_lots.source is UNIQUE, so a webhook delivered twice, or two
 * deliveries at once, add one lot. `paymentIntent` (the session's pi_...) is what a later refund or
 * dispute finds the lot by. Returns false when the source was already granted. */
export async function addCreditLotOnce(db: D1Database, source: string, user: string, cents: number,
                                       now: number, paymentIntent: string | null = null): Promise<boolean> {
  const c = Math.max(0, Math.trunc(cents));
  if (c <= 0) return false;
  const r = await db.prepare(
    "INSERT INTO credit_lots(user, cents_granted, cents_left, granted_at, expires_at, source, payment_intent) " +
    "VALUES(?1, ?2, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(source) DO NOTHING")
    .bind(user, c, now, now + CREDIT_DAYS * DAY_SECONDS, source, paymentIntent || null).run();
  return (r.meta.changes ?? 0) > 0;
}

// ---- refunds and disputes take credit back (2026-12-09; what spends bought, security batch 4) ---- //
//
// Each acts on the one lot the refunded or disputed payment granted, never on the person's other
// lots. Besides the lot's cents, it takes back what spends from that lot bought and is still unused
// (users.credit_tokens and credit_seconds, as recorded on the lot by spendCredit), as far as the
// balance has it: interview seconds held by an open room count, so they cannot escape by sitting
// in a room while the refund lands (the balance then goes below zero and the room's unused seconds
// pay it off when it ends). A dispute records what it really removed, and a won dispute gives back
// exactly that.
//
// Each step is planned from one read of the lot and the balance, then applied in ONE batch (one
// transaction) whose first statement changes the lot only if neither has moved since (the lot's
// `step`, its cents and what it bought; the balance), and whose second changes the balance only if
// the first did (the new `step`). A spend, a model call or another step racing with it makes it
// read again. So the cents taken, held and short and the balance taken all come from the same
// snapshot, and the same cents are never both spent and taken back.

/** The lot a Stripe payment granted, by its PaymentIntent, or null (not a credit purchase). */
export async function creditLotByPayment(db: D1Database, paymentIntent: string): Promise<CreditLotRow | null> {
  if (!paymentIntent) return null;
  return db.prepare("SELECT id, user, cents_granted, cents_left, refunded_cents, shortfall_cents, disputed_cents, " +
                    "dispute_status FROM credit_lots WHERE payment_intent = ?").bind(paymentIntent).first<CreditLotRow>();
}

export interface CreditLotRow {
  id: number; user: string; cents_granted: number; cents_left: number; refunded_cents: number;
  shortfall_cents: number; disputed_cents: number; dispute_status: string | null;
}

interface LotLedger extends CreditLotRow {
  spent_cents: number; bought_tokens: number; bought_seconds: number; rev_tokens: number; rev_seconds: number;
  hold_rev_tokens: number; hold_rev_seconds: number; held_tokens: number; held_seconds: number; step: string;
}
const LOT_ROW = "id, user, cents_granted, cents_left, refunded_cents, shortfall_cents, disputed_cents, dispute_status";
const LOT_LEDGER = `${LOT_ROW}, spent_cents, bought_tokens, bought_seconds, rev_tokens, rev_seconds, ` +
  "hold_rev_tokens, hold_rev_seconds, held_tokens, held_seconds, step";

/** Live-interview seconds bought with credit or a pack that open rooms hold right now (SQL, for
 * the guard; `?N` is the account). */
export const roomCreditSql = (n: number) =>
  `(SELECT COALESCE(SUM(held - held_pass), 0) FROM avatar_sessions WHERE user = ?${n} AND settled = 0 AND held > held_pass)`;

/** The same, read now. */
export async function roomCredit(db: D1Database, user: string): Promise<number> {
  const r = await db.prepare(`SELECT ${roomCreditSql(1)} AS n`).bind(user).first<{ n: number }>();
  return r?.n ?? 0;
}

type LotStep = { kind: "refund"; total: number } | { kind: "dispute"; step: "created" | "won" | "lost" };

/** One step's new lot columns and the change to the balance, from one snapshot; null when the step
 * changes nothing (a replay, a late event, a smaller cumulative refund). */
function planLotStep(l: LotLedger, s: LotStep, tokens: number, seconds: number) {
  const n = { ...l };
  let dTokens = 0, dSeconds = 0;
  const unaccounted = () => ({ t: Math.max(0, l.bought_tokens - l.rev_tokens), s: Math.max(0, l.bought_seconds - l.rev_seconds) });
  if (s.kind === "refund") {
    const d = s.total - l.refunded_cents;
    if (d <= 0) return null;
    // Out of what is left in the lot first, then out of credit held by a dispute; any rest was
    // already spent (shortfall_cents), so what that spending bought and is still unused goes too.
    const fromLeft = Math.min(d, l.cents_left);
    const fromHeld = Math.min(d - fromLeft, l.disputed_cents);
    const short = d - fromLeft - fromHeld;
    n.cents_left -= fromLeft; n.disputed_cents -= fromHeld; n.shortfall_cents += short; n.refunded_cents = s.total;
    if (short > 0) {
      const q = Math.min(1, short / Math.max(1, l.spent_cents - l.shortfall_cents));
      const u = unaccounted();
      const accT = Math.round(u.t * q), accS = Math.round(u.s * q);
      n.rev_tokens += accT; n.rev_seconds += accS;
      dTokens = -Math.min(accT, tokens); dSeconds = -Math.min(accS, seconds);
    }
    return { n, dTokens, dSeconds };
  }
  const open = l.dispute_status === "open";
  if (s.step === "created") {
    if (l.dispute_status !== null) return null;                 // one hold per purchase
    const u = unaccounted();
    n.disputed_cents += l.cents_left; n.cents_left = 0; n.dispute_status = "open";
    n.rev_tokens += u.t; n.rev_seconds += u.s; n.hold_rev_tokens = u.t; n.hold_rev_seconds = u.s;
    n.held_tokens = Math.min(u.t, tokens); n.held_seconds = Math.min(u.s, seconds);
    return { n, dTokens: -n.held_tokens, dSeconds: -n.held_seconds };
  }
  if (l.dispute_status !== null && !open) return null;          // already closed
  if (s.step === "won") {
    // Give back exactly what the hold removed.
    n.cents_left += l.disputed_cents; n.disputed_cents = 0; n.dispute_status = "won";
    n.rev_tokens -= l.hold_rev_tokens; n.rev_seconds -= l.hold_rev_seconds;
    dTokens = l.held_tokens; dSeconds = l.held_seconds;
  } else {
    // Lost: the hold stays taken. A close that arrives before its open takes it all now.
    n.disputed_cents += l.cents_left; n.cents_left = 0; n.dispute_status = "lost";
    if (!open) {
      const u = unaccounted();
      n.rev_tokens += u.t; n.rev_seconds += u.s;
      dTokens = -Math.min(u.t, tokens); dSeconds = -Math.min(u.s, seconds);
    }
  }
  n.hold_rev_tokens = 0; n.hold_rev_seconds = 0; n.held_tokens = 0; n.held_seconds = 0;
  return { n, dTokens, dSeconds };
}

async function reverseCreditLot(db: D1Database, lotId: number, s: LotStep, attempts = 8): Promise<CreditLotRow | null> {
  for (let i = 0; i < attempts; i++) {
    const l = await db.prepare(`SELECT ${LOT_LEDGER} FROM credit_lots WHERE id = ?`).bind(lotId).first<LotLedger>();
    if (!l) return null;
    const u = await db.prepare("SELECT credit_tokens, credit_seconds FROM users WHERE user = ?").bind(l.user)
      .first<{ credit_tokens: number; credit_seconds: number }>();
    const room = await roomCredit(db, l.user);
    const tokens = Math.max(0, u?.credit_tokens ?? 0);
    const seconds = Math.max(0, (u?.credit_seconds ?? 0) + room);
    const plan = planLotStep(l, s, tokens, seconds);
    if (!plan) return null;
    const { n, dTokens, dSeconds } = plan;
    const ledgerMoves = n.rev_tokens !== l.rev_tokens || n.rev_seconds !== l.rev_seconds || dTokens !== 0 || dSeconds !== 0;
    const step = crypto.randomUUID();
    // The balance guard: only when this step takes or gives something from it.
    const guarded = ledgerMoves && Boolean(u);
    const guard = guarded
      ? ` AND EXISTS (SELECT 1 FROM users WHERE user = ?19 AND credit_tokens = ?20 AND credit_seconds = ?21) AND ${roomCreditSql(19)} = ?22`
      : "";
    const binds: unknown[] = [n.cents_left, n.refunded_cents, n.shortfall_cents, n.disputed_cents, n.dispute_status, n.rev_tokens,
                              n.rev_seconds, n.hold_rev_tokens, n.hold_rev_seconds, n.held_tokens, n.held_seconds, step,
                              l.id, l.step, l.cents_left, l.spent_cents, l.bought_tokens, l.bought_seconds];
    if (guarded) binds.push(l.user, u!.credit_tokens, u!.credit_seconds, room);
    const stmts = [db.prepare(
      "UPDATE credit_lots SET cents_left = ?1, refunded_cents = ?2, shortfall_cents = ?3, disputed_cents = ?4, " +
      "dispute_status = ?5, rev_tokens = ?6, rev_seconds = ?7, hold_rev_tokens = ?8, hold_rev_seconds = ?9, " +
      "held_tokens = ?10, held_seconds = ?11, step = ?12 " +
      `WHERE id = ?13 AND step = ?14 AND cents_left = ?15 AND spent_cents = ?16 AND bought_tokens = ?17 AND bought_seconds = ?18${guard} ` +
      `RETURNING ${LOT_ROW}`,
    ).bind(...binds)];
    if (u && (dTokens !== 0 || dSeconds !== 0)) {
      stmts.push(db.prepare(
        "UPDATE users SET credit_tokens = credit_tokens + ?1, credit_seconds = credit_seconds + ?2 " +
        "WHERE user = ?3 AND EXISTS (SELECT 1 FROM credit_lots WHERE id = ?4 AND step = ?5)")
        .bind(dTokens, dSeconds, l.user, l.id, step));
    }
    const [res] = await db.batch<CreditLotRow>(stmts);
    if (res!.results.length) return res!.results[0]!;
  }
  throw new Error(`credit lot ${lotId}: the reversal lost ${attempts} races`);
}

/** True while any lot bought by checkout predates payment_intent (migration 0024): only then can a
 * refund's payment intent belong to a lot that does not record it yet. */
export async function hasLotsWithoutPayment(db: D1Database): Promise<boolean> {
  return Boolean(await db.prepare("SELECT 1 FROM credit_lots WHERE payment_intent IS NULL AND source LIKE 'checkout:%' LIMIT 1").first());
}

/** Record the payment intent on an older lot found through its checkout session; never overwrites. */
export async function setLotPayment(db: D1Database, source: string, paymentIntent: string): Promise<void> {
  await db.prepare("UPDATE credit_lots SET payment_intent = ?2 WHERE source = ?1 AND payment_intent IS NULL")
    .bind(source, paymentIntent).run();
}

/** A refund of the payment that granted `lot`: `chargeCents` is what the charge was for and
 * `refundedCents` Stripe's CUMULATIVE amount refunded on it. The credit to take back in total is
 * the same share of the lot (a full refund is the whole lot), and only the difference from what
 * earlier refunds already took is taken now, so a replayed event, or one that arrives after a later
 * refund, takes nothing more. It comes out of what is left in the lot first, then out of credit
 * held by a dispute; any rest was already spent and is recorded as shortfall_cents, and what that
 * spent part bought (tokens, interview seconds) is taken back in the same share, as far as unused.
 * Returns the lot after the change, or null when nothing changed. */
export async function refundCreditLot(db: D1Database, lotId: number, centsGranted: number, chargeCents: number,
                                      refundedCents: number): Promise<CreditLotRow | null> {
  if (!(chargeCents > 0) || !(refundedCents > 0)) return null;
  const total = Math.min(centsGranted, Math.round(centsGranted * Math.min(refundedCents, chargeCents) / chargeCents));
  if (total <= 0) return null;
  return reverseCreditLot(db, lotId, { kind: "refund", total });
}

/** A dispute (chargeback) on the payment that granted `lot`. `created`: the money is held, so what
 * is left in the lot is held too (moved to disputed_cents), with what its spends bought that is
 * still unused, once per lot. `won`: exactly what the hold removed is given back. `lost`: the hold
 * stays removed (and anything still left is removed, for a close that arrives before its open). A
 * close only acts on a lot that is open or never saw the open, so a replay, or an open that arrives
 * after its close, changes nothing. Returns the lot after the change, or null when nothing changed. */
export async function disputeCreditLot(db: D1Database, lotId: number,
                                       step: "created" | "won" | "lost"): Promise<CreditLotRow | null> {
  return reverseCreditLot(db, lotId, { kind: "dispute", step });
}

/** The wallet now: cents left over the lots that have not expired, and when the soonest of them
 * expires (null when empty). */
export async function walletOf(db: D1Database, user: string, now: number): Promise<{ cents: number; next: number | null }> {
  const r = await db.prepare("SELECT SUM(cents_left) AS cents, MIN(expires_at) AS next FROM credit_lots " +
                             "WHERE user = ? AND expires_at > ? AND cents_left > 0").bind(user, now).first<WalletRow>();
  return { cents: r?.cents ?? 0, next: r?.next ?? null };
}

/** What a credit spend buys, granted in the same batch as the spend: AI tokens (a tailored resume)
 * and/or live-interview seconds (an interview, users.credit_seconds, which the heartbeat draws down
 * after the plan's own seconds). */
export interface CreditBuys { tokens?: number; seconds?: number }

/** Spend `cents` from the wallet, the soonest-expiring lot first, and grant what it buys, all or
 * nothing. D1 has no transaction that spans an await, so: read the lots, then ONE batch (a D1 batch
 * is one transaction) of per-lot UPDATEs plus the grant. Each UPDATE subtracts what this spend
 * planned to take; if another spend took those cents in between, or the lot expired meanwhile (the
 * CASE sets -1), the lot goes below zero, credit_lots' CHECK (cents_left >= 0) fails and D1 rolls
 * the whole batch back, so the same cents can never be spent twice and nothing is granted without
 * being paid for. Then read again and retry. Returns the balance left, or null when the wallet
 * holds less than `cents`. */
export async function spendCredit(db: D1Database, user: string, cents: number, now: number,
                                  buys: CreditBuys, attempts = 4): Promise<number | null> {
  const need = Math.max(0, Math.trunc(cents));
  for (let i = 0; i < attempts; i++) {
    const lots = (await db.prepare(
      "SELECT id, cents_left FROM credit_lots WHERE user = ? AND expires_at > ? AND cents_left > 0 " +
      "ORDER BY expires_at, id").bind(user, now).all<{ id: number; cents_left: number }>()).results;
    const balance = lots.reduce((t, l) => t + l.cents_left, 0);
    if (balance < need) return null;
    const stmts: D1PreparedStatement[] = [];
    const tokens = Math.max(0, Math.trunc(buys.tokens ?? 0)), seconds = Math.max(0, Math.trunc(buys.seconds ?? 0));
    let rest = need, tokensLeft = tokens, secondsLeft = seconds;
    for (const l of lots) {
      if (rest <= 0) break;
      const take = Math.min(rest, l.cents_left);
      rest -= take;
      // What this lot's share of the spend bought (the last lot takes the remainder, so the shares
      // add up), recorded on the lot so a refund or dispute of that purchase can take it back.
      const t = rest <= 0 ? tokensLeft : Math.floor((tokens * take) / need);
      const sec = rest <= 0 ? secondsLeft : Math.floor((seconds * take) / need);
      tokensLeft -= t; secondsLeft -= sec;
      stmts.push(db.prepare(
        "UPDATE credit_lots SET cents_left = CASE WHEN expires_at > ?3 THEN cents_left - ?2 ELSE -1 END, " +
        "spent_cents = spent_cents + ?2, bought_tokens = bought_tokens + ?5, bought_seconds = bought_seconds + ?6 " +
        "WHERE id = ?1 AND user = ?4").bind(l.id, take, now, user, t, sec));
    }
    // A balance below zero (seconds a refund took back while a room held them, then used) is paid
    // off first: it is not reset to zero.
    stmts.push(db.prepare(
      "INSERT INTO users(user, credit_tokens, credit_seconds) VALUES(?1, ?2, ?3) ON CONFLICT(user) DO UPDATE SET " +
      "credit_tokens = users.credit_tokens + excluded.credit_tokens, " +
      "credit_seconds = users.credit_seconds + excluded.credit_seconds")
      .bind(user, tokens, seconds));
    try {
      await db.batch(stmts);
      return balance - need;
    } catch (err) {
      // Only a lost race (the CHECK) is retried; anything else is a real failure.
      if (!/CHECK constraint failed/i.test(err instanceof Error ? err.message : String(err))) throw err;
    }
  }
  // Lost every race while the balance still looked enough: an error (the app may retry), never an
  // "out of credit" the wallet does not show.
  throw new Error(`credit spend for ${user} lost ${attempts} races`);
}

// ---- Maud's help answers (2026-12-16) ---- //

/** Count one help question for this account on this (Chicago) day, unless `limit` are already
 * counted: one guarded statement, so questions asked at the same moment cannot pass the limit
 * together. Returns the day's count after this one, or null when the limit was already reached. */
export async function takeHelp(db: D1Database, user: string, day: string, limit: number): Promise<number | null> {
  if (limit <= 0) return null;
  const row = await db.prepare(
    "INSERT INTO help_usage(user, day, n) VALUES(?, ?, 1) " +
    "ON CONFLICT(user, day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n")
    .bind(user, day, limit).first<{ n: number }>();
  return row ? row.n : null;
}

/** Give a counted help question back (the model call failed, so nothing was answered). */
export async function returnHelp(db: D1Database, user: string, day: string): Promise<void> {
  await db.prepare("UPDATE help_usage SET n = MAX(0, n - 1) WHERE user = ? AND day = ?").bind(user, day).run();
}

/** Hold `tokens` of today's help budget for every account together (help_pool, migration 0040),
 * unless that would pass `cap`: one guarded statement, so parallel help calls cannot pass the
 * ceiling together. True when held. settleHelpPool turns the hold into the real spend. */
export async function reserveHelpPool(db: D1Database, day: string, tokens: number, cap: number): Promise<boolean> {
  const n = Math.max(0, Math.ceil(tokens));
  const row = await db.prepare(
    "INSERT INTO help_pool(day, tokens) SELECT ?1, ?2 WHERE ?2 <= ?3 " +
    "ON CONFLICT(day) DO UPDATE SET tokens = tokens + excluded.tokens WHERE tokens + excluded.tokens <= ?3 " +
    "RETURNING tokens").bind(day, n, cap).first();
  return Boolean(row);
}

/** Replace a reserveHelpPool hold with what the call really spent (0 gives it all back). */
export async function settleHelpPool(db: D1Database, day: string, reserved: number, spent: number): Promise<void> {
  const delta = Math.max(0, Math.floor(spent)) - Math.max(0, Math.ceil(reserved));
  await db.prepare("UPDATE help_pool SET tokens = MAX(0, tokens + ?) WHERE day = ?").bind(delta, day).run();
}

/** Add what one answered help question used, for the owner's cost view (counts only). */
export async function addHelpTokens(db: D1Database, user: string, day: string,
                                    input: number, output: number): Promise<void> {
  await db.prepare("UPDATE help_usage SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ? " +
                   "WHERE user = ? AND day = ?").bind(input, output, user, day).run();
}
