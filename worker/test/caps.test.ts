// Monthly caps on the renewing plans (owner decision 2026-12-10).
//
// Scored recorded practice interviews: Student and Standard 20 a month, Pro 40 (the free trial
// keeps its 1; the retired one-time passes stay unlimited). Project builds: Student and Standard 3
// a month, Pro 6, counted by POST /projects/build when a build starts, with a claim so a build that
// fails before making files is given back once (POST /projects/build/return). The free trial and
// pay as you go are not counted there: a build is one tailored resume (/llm/package), as before.
import { describe, expect, it } from "vitest";
import { buildsLeft, EMPTY_STATE, monthResets, PLANS, recordedLeft, status } from "../src/metering";
import { BUILD_RETURN_SECONDS } from "../src/store";
import { call, env, givePass, newAccount } from "./helpers";

const T0 = 1_780_000_000;              // 2026-05-28 UTC
const NO_ENV = {};
const month = () => new Date().toISOString().slice(0, 7);
const onPlan = (plan: string) => ({ ...EMPTY_STATE, plan, passUntil: T0 + 99 });

describe("the plans' monthly caps", () => {
  it("recorded practice interviews: Student and Standard 20, Pro 40, the trial 1, the old passes unlimited", () => {
    for (const id of ["student_monthly", "student_quarterly", "standard_monthly", "standard_quarterly"]) {
      expect(PLANS[id]!.recordedInterviews).toBe(20);
    }
    expect(PLANS.pro_monthly!.recordedInterviews).toBe(40);
    expect(PLANS.free!.recordedInterviews).toBe(1);
    expect(PLANS.pass30!.recordedInterviews).toBeUndefined();
    expect(PLANS.pass90!.recordedInterviews).toBeUndefined();
  });

  it("project builds: Student and Standard 3, Pro 6; the trial and the old passes are not counted by the month", () => {
    for (const id of ["student_monthly", "student_quarterly", "standard_monthly", "standard_quarterly"]) {
      expect(PLANS[id]!.projectBuilds).toBe(3);
    }
    expect(PLANS.pro_monthly!.projectBuilds).toBe(6);
    expect(PLANS.free!.projectBuilds).toBeUndefined();
    expect(PLANS.pass30!.projectBuilds).toBeUndefined();
  });

  it("left on the summary, with the totals and the day they start again", () => {
    expect(recordedLeft({ ...onPlan("standard_monthly"), recordedUsed: 5 }, T0)).toBe(15);
    expect(recordedLeft({ ...onPlan("pro_monthly"), recordedUsed: 99 }, T0)).toBe(0);
    expect(recordedLeft(onPlan("pass30"), T0)).toBeNull();
    expect(buildsLeft({ ...onPlan("pro_monthly"), buildsUsed: 2 }, T0)).toBe(4);
    expect(buildsLeft({ ...EMPTY_STATE, trialStartedAt: T0 }, T0)).toBeNull();
    expect(buildsLeft(EMPTY_STATE, T0)).toBeNull();                       // pay as you go, the preview
    expect(buildsLeft({ ...onPlan("standard_monthly"), passUntil: T0 - 1 }, T0)).toBeNull();   // ended
    const st = status({ ...onPlan("student_monthly"), recordedUsed: 1, buildsUsed: 1 }, T0, NO_ENV);
    expect([st.recorded_left, st.recorded_total, st.builds_left, st.builds_total, st.month_reset])
      .toEqual([19, 20, 2, 3, "2026-06-01"]);
    const trial = status({ ...EMPTY_STATE, trialStartedAt: T0 }, T0, NO_ENV);
    expect([trial.recorded_left, trial.recorded_total, trial.builds_left, trial.builds_total]).toEqual([1, 1, null, null]);
  });
});

describe("POST /interview/recorded on a plan", () => {
  it("Standard: 20 a month, then 402 recorded_limit with the total and the reset day; back with the month", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "standard_monthly");
    const reset = monthResets(Date.now());
    expect((await call("/me/usage", { token })).data).toMatchObject({ recorded_left: 20, recorded_total: 20, month_reset: reset });
    await env.DB.prepare("INSERT INTO usage(user, period, recorded_interviews) VALUES(?, ?, 19)").bind(id, month()).run();
    const last = await call("/interview/recorded", { token, method: "POST" });
    expect(last.status).toBe(200);
    expect(last.data).toEqual({ recorded_left: 0, tier: "standard_monthly", recorded_total: 20, month_reset: reset });
    const over = await call("/interview/recorded", { token, method: "POST" });
    expect(over.status).toBe(402);
    expect(over.data).toEqual({ error: "this month's recorded practice interviews are used", reason: "recorded_limit",
                                tier: "standard_monthly", recorded_left: 0, recorded_total: 20, month_reset: reset });
    await env.DB.prepare("UPDATE usage SET period = '2000-01' WHERE user = ?").bind(id).run();
    expect((await call("/me/usage", { token })).data.recorded_left).toBe(20);
  });

  it("Pro: 40 a month", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "pro_monthly");
    expect((await call("/me/usage", { token })).data.recorded_left).toBe(40);
    await env.DB.prepare("INSERT INTO usage(user, period, recorded_interviews) VALUES(?, ?, 40)").bind(id, month()).run();
    const r = await call("/interview/recorded", { token, method: "POST" });
    expect(r.status).toBe(402);
    expect(r.data.recorded_total).toBe(40);
  });

  it("two scores landing at once cannot both take the last one", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "student_monthly");
    await env.DB.prepare("INSERT INTO usage(user, period, recorded_interviews) VALUES(?, ?, 19)").bind(id, month()).run();
    const rs = await Promise.all([1, 2, 3].map(() => call("/interview/recorded", { token, method: "POST" })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 402, 402]);
  });
});

describe("POST /projects/build", () => {
  it("needs an account", async () => {
    expect((await call("/projects/build", { method: "POST" })).status).toBe(401);
    expect((await call("/projects/build/return", { method: "POST", body: {} })).status).toBe(401);
  });

  it("the free trial and pay as you go: not counted here (a build is a tailored resume, as before)", async () => {
    for (const a of [await newAccount(), await newAccount({ trial: false })]) {
      const r = await call("/projects/build", { token: a.token, method: "POST" });
      expect(r.status).toBe(200);
      expect(r.data).toEqual({ counted: false, builds_left: null, tier: "free" });
      expect((await call("/me/usage", { token: a.token })).data.builds_left).toBeNull();
    }
  });

  it("Standard: 3 a month with a claim each, then 402 build_limit; it resets with the month", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "standard_monthly");
    const reset = monthResets(Date.now());
    const claims: string[] = [];
    for (const left of [2, 1, 0]) {
      const r = await call("/projects/build", { token, method: "POST" });
      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({ counted: true, builds_left: left, builds_total: 3, month_reset: reset,
                                     tier: "standard_monthly" });
      claims.push(r.data.claim);
    }
    expect(new Set(claims).size).toBe(3);
    const over = await call("/projects/build", { token, method: "POST" });
    expect(over.status).toBe(402);
    expect(over.data).toEqual({ error: "this month's project builds are used", reason: "build_limit",
                                tier: "standard_monthly", builds_left: 0, builds_total: 3, month_reset: reset });
    // a build is not a tailored resume on a plan
    expect((await call("/me/usage", { token })).data.packages_left).toBe(60);
    await env.DB.prepare("UPDATE usage SET period = '2000-01' WHERE user = ?").bind(id).run();
    expect((await call("/me/usage", { token })).data.builds_left).toBe(3);
  });

  it("Pro: 6 a month", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "pro_monthly");
    expect((await call("/me/usage", { token })).data).toMatchObject({ builds_left: 6, builds_total: 6 });
    await env.DB.prepare("INSERT INTO usage(user, period, project_builds) VALUES(?, ?, 6)").bind(id, month()).run();
    expect((await call("/projects/build", { token, method: "POST" })).status).toBe(402);
  });

  it("two builds starting at once cannot both take the last one", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "student_monthly");
    await env.DB.prepare("INSERT INTO usage(user, period, project_builds) VALUES(?, ?, 2)").bind(id, month()).run();
    const rs = await Promise.all([1, 2, 3].map(() => call("/projects/build", { token, method: "POST" })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 402, 402]);
  });

  it("a failed build is given back once, only by its own account, and only while it is recent", async () => {
    const { id, token } = await newAccount();
    const other = await newAccount();
    await givePass(id, "standard_monthly");
    await givePass(other.id, "standard_monthly");
    const { claim } = (await call("/projects/build", { token, method: "POST" })).data;
    // someone else's claim, or a made-up one, gives nothing back
    expect((await call("/projects/build/return", { token: other.token, method: "POST", body: { claim } })).data.returned).toBe(false);
    expect((await call("/projects/build/return", { token, method: "POST", body: { claim: "nope" } })).data.returned).toBe(false);
    const back = await call("/projects/build/return", { token, method: "POST", body: { claim } });
    expect(back.status).toBe(200);
    expect(back.data).toEqual({ returned: true, builds_left: 3 });
    // once only
    expect((await call("/projects/build/return", { token, method: "POST", body: { claim } })).data)
      .toEqual({ returned: false, builds_left: 3 });
    // an old claim is not given back
    const old = (await call("/projects/build", { token, method: "POST" })).data.claim;
    await env.DB.prepare("UPDATE build_claims SET created = created - ? WHERE id = ?").bind(BUILD_RETURN_SECONDS + 5, old).run();
    expect((await call("/projects/build/return", { token, method: "POST", body: { claim: old } })).data.returned).toBe(false);
    expect((await call("/me/usage", { token })).data.builds_left).toBe(2);
  });

  it("a give-back goes into the month it was counted in and never below zero", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "standard_monthly");
    const { claim } = (await call("/projects/build", { token, method: "POST" })).data;
    await env.DB.prepare("UPDATE usage SET period = '2000-01' WHERE user = ?").bind(id).run();
    await env.DB.prepare("UPDATE build_claims SET period = '2000-01' WHERE id = ?").bind(claim).run();
    expect((await call("/projects/build/return", { token, method: "POST", body: { claim } })).data).toEqual({ returned: true, builds_left: 3 });
    const row = await env.DB.prepare("SELECT project_builds AS n FROM usage WHERE user = ? AND period = '2000-01'")
      .bind(id).first<{ n: number }>();
    expect(row!.n).toBe(0);
  });

  it("the migration adds the counter at 0 for every existing row", async () => {
    const cols = await env.DB.prepare("PRAGMA table_info(usage)").all<{ name: string; dflt_value: string; notnull: number }>();
    const c = cols.results.find((x) => x.name === "project_builds");
    expect(c).toBeTruthy();
    expect(c!.notnull).toBe(1);
    expect(String(c!.dflt_value)).toBe("0");
  });
});
