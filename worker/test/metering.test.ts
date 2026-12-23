// The allowance rules from tests/test_metering.py that phase 1 uses (tiers, models, pass expiry,
// packages, token cap), checked on the pure functions and the D1 store with a fixed clock.
import { describe, expect, it } from "vitest";
import {
  AccountState, DAY_SECONDS, DEFAULT_PLAN, EMPTY_STATE, INTERVIEW_SECONDS, PLANS, QuotaExceeded, modelFor,
  packagesLeft, passActive, periodOf, planFor, requireLlm, status, tierFor,
} from "../src/metering";
import { loadState, recordLlm, setPass, takeFreePackage, takePassPackage } from "../src/store";
import { supportsEffort } from "../src/anthropic";
import { env } from "./helpers";

const T0 = 1_780_000_000;
const P = "2026-07";
const Q = "2026-08";
const D = "2026-07-15";
const NO_ENV = {};

const onPass = (name: "pass30" | "pass90", at = T0): AccountState => ({
  ...EMPTY_STATE, plan: name, passUntil: at + PLANS[name]!.days * DAY_SECONDS,
  passSeconds: PLANS[name]!.avatarSecondsIncluded, passPackages: PLANS[name]!.packages,
});

describe("plans", () => {
  it("the tiers as decided (renewing plans 2026-11-20; the one-time passes kept for their holders)", () => {
    expect(INTERVIEW_SECONDS).toBe(1200);
    expect(Object.keys(PLANS).sort()).toEqual(["free", "pass30", "pass90", "pro_monthly", "standard_monthly", "standard_quarterly",
                                               "student_monthly", "student_quarterly"]);
    const shape = Object.fromEntries(Object.entries(PLANS).map(([k, p]) =>
      [k, [p.days, Math.floor(p.avatarSecondsIncluded / INTERVIEW_SECONDS), p.packages, p.llmModel, p.priceLabel, p.llmTokenCap,
           p.months ?? 0]]));
    expect(shape).toEqual({
      free: [0, 0, 3, "claude-haiku-4-5", "", 400_000, 0],
      pass30: [30, 3, 60, "claude-sonnet-5-5", "$29", 8_000_000, 0],
      pass90: [90, 9, 150, "claude-sonnet-5-5", "$69", 8_000_000, 0],
      student_monthly: [30, 3, 40, "claude-sonnet-5-5", "$29", 8_000_000, 1],
      student_quarterly: [90, 9, 100, "claude-sonnet-5-5", "$69", 8_000_000, 3],
      standard_monthly: [30, 3, 60, "claude-sonnet-5-5", "$49", 8_000_000, 1],
      standard_quarterly: [90, 9, 150, "claude-sonnet-5-5", "$119", 8_000_000, 3],
      // Pro (owner decision 2026-12-09): 5 interviews, 100 resumes, the same model as Standard.
      pro_monthly: [30, 5, 100, "claude-sonnet-5-5", "$119", 13_500_000, 1],
    });
    expect(PLANS.pro_monthly).toMatchObject({ name: "pro_monthly", tier: "pro", interval: "monthly", agentFinishes: 100,
                                              avatarSecondsIncluded: 5 * INTERVIEW_SECONDS });
  });

  it("a new user is free on the cheap model, with no resumes until the trial starts; the trial has 3", () => {
    expect(tierFor(EMPTY_STATE, T0)).toBe(DEFAULT_PLAN);
    expect(modelFor(planFor(EMPTY_STATE, T0), NO_ENV)).toBe("claude-haiku-4-5");
    expect(packagesLeft(EMPTY_STATE, T0)).toBe(0);
    expect(packagesLeft({ ...EMPTY_STATE, trialStartedAt: T0 }, T0)).toBe(3);
  });

  it("a pass gives its allowances and the better model", () => {
    const st = status(onPass("pass30"), T0, NO_ENV);
    expect(st).toEqual({ tier: "pass30", pass_until: T0 + 30 * DAY_SECONDS, interviews_left: 3,
                         packages_left: 60, recorded_left: null, recorded_total: null, builds_left: null, builds_total: null,
                         month_reset: "2026-06-01", avatar_seconds_left: 3600, trial_interview_seconds: 0,
                         finishes_left: 60, finishes_limit: 60, finishes_reset: "2026-06-01",
                         llm_model: "claude-sonnet-5-5", access: "paid", preview_size: 10,
                         trial: { state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "paid_before" },
                         credit: { balance_cents: 0, next_expiry: null, resume_cents: 150, interview_cents: 1200, recorded_cents: 100 } });
    expect(status(onPass("pass90"), T0, NO_ENV).interviews_left).toBe(9);
  });

  it("model per tier honours env overrides; an empty override means the default", () => {
    const env = { TAILOR_FREE_MODEL: "claude-haiku-x", TAILOR_PASS_MODEL: "claude-opus-x" };
    expect(modelFor(planFor(EMPTY_STATE, T0), env)).toBe("claude-haiku-x");
    expect(modelFor(planFor(onPass("pass30"), T0), env)).toBe("claude-opus-x");
    expect(modelFor(PLANS.free!, { TAILOR_FREE_MODEL: "" })).toBe("claude-haiku-4-5");
  });

  it("a pass expires exactly at pass_until and the account is free again", () => {
    const s = onPass("pass30");
    const end = T0 + 30 * DAY_SECONDS;
    expect(tierFor(s, end - 1)).toBe("pass30");
    expect(tierFor(s, end)).toBe("free");
    expect(status(s, end, NO_ENV)).toMatchObject({ pass_until: null, packages_left: 0, avatar_seconds_left: 0,
                                                    llm_model: "claude-haiku-4-5", access: "preview" });
  });

  it("retired or unknown plan names read as free", () => {
    for (const plan of ["pro", "student", "trial", "browse", "platinum"]) {
      expect(passActive({ ...EMPTY_STATE, plan, passUntil: T0 + 999 }, T0)).toBe(false);
    }
  });

  it("the trial's token cap is a safety net over the whole trial that includes the request's estimate", () => {
    const cap = PLANS.free!.llmTokenCap!;
    const trial = { ...EMPTY_STATE, trialStartedAt: T0 };
    expect(() => requireLlm(trial, T0, cap)).not.toThrow();
    expect(() => requireLlm(trial, T0, cap + 1)).toThrow(QuotaExceeded);
    let reason = "";
    try { requireLlm({ ...trial, trialTokens: cap }, T0, 1); } catch (e) { reason = (e as QuotaExceeded).reason; }
    expect(reason).toBe("token_cap");
    // the monthly counter no longer limits the trial (a trial can cross a month end)
    expect(() => requireLlm({ ...trial, llmTokens: cap }, T0, 1)).not.toThrow();
    expect(() => requireLlm({ ...onPass("pass30"), llmTokens: cap }, T0, 1_000_000)).not.toThrow();
    expect(() => requireLlm({ ...onPass("pass30"), llmTokens: 8_000_000 }, T0, 1)).toThrow(QuotaExceeded);
  });

  it("periods are UTC calendar months", () => {
    expect(periodOf(Date.UTC(2026, 6, 31, 23, 59))).toBe("2026-07");
    expect(periodOf(Date.UTC(2026, 7, 1, 0, 0))).toBe("2026-08");
  });

  it("effort is only sent to models that accept it (same list as provider_anthropic.py)", () => {
    expect(supportsEffort("claude-sonnet-5-5")).toBe(true);
    expect(supportsEffort("claude-opus-4-8")).toBe(true);
    expect(supportsEffort("claude-haiku-4-5")).toBe(false);
    expect(supportsEffort("claude-sonnet-4-5")).toBe(false);
    expect(supportsEffort("some-future-model")).toBe(false);
  });
});

describe("D1 store", () => {
  it("free packages: 3 a month, then refused, and a new month resets", async () => {
    const u = "store-free";
    expect(await takeFreePackage(env.DB, u, P)).toBe(1);
    expect(await takeFreePackage(env.DB, u, P)).toBe(2);
    expect(await takeFreePackage(env.DB, u, P)).toBe(3);
    expect(await takeFreePackage(env.DB, u, P)).toBeNull();
    expect(await takeFreePackage(env.DB, u, Q)).toBe(1);
  });

  it("pass packages come from the pass, not the free monthly count, and run out", async () => {
    const u = "store-pass";
    for (let i = 0; i < 3; i++) await takeFreePackage(env.DB, u, P);
    await setPass(env.DB, u, "pass30", T0 + 30 * DAY_SECONDS, 2700, 2);
    expect(await takePassPackage(env.DB, u, T0)).toBe(1);
    expect(await takePassPackage(env.DB, u, T0)).toBe(0);
    expect(await takePassPackage(env.DB, u, T0)).toBeNull();
    const { state } = await loadState(env.DB, u, P, D);
    expect(state.packagesUsed).toBe(3);                       // the free counter did not move
    expect(packagesLeft(state, T0)).toBe(0);
  });

  it("an expired pass cannot hand out packages", async () => {
    const u = "store-expired";
    await setPass(env.DB, u, "pass30", T0, 2700, 60);
    expect(await takePassPackage(env.DB, u, T0)).toBeNull();
  });

  it("llm tokens are counted per period and the pool only when asked", async () => {
    const u = "store-tokens";
    expect(await recordLlm(env.DB, u, P, 40_000, null)).toBe(40_000);
    expect(await recordLlm(env.DB, u, P, 10_000, D)).toBe(50_000);
    expect(await recordLlm(env.DB, u, Q, 1_000, null)).toBe(1_000);
    const { state, freePoolTokens } = await loadState(env.DB, u, P, D);
    expect(state.llmTokens).toBe(50_000);
    expect(freePoolTokens).toBe(10_000);
  });

  it("setPass clamps negative balances at zero", async () => {
    await setPass(env.DB, "store-clamp", "pass90", T0 + 10, -5, -1);
    const { state } = await loadState(env.DB, "store-clamp", P, D);
    expect(state.passSeconds).toBe(0);
    expect(state.passPackages).toBe(0);
  });
});
