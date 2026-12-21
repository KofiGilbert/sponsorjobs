// The company AI credit countdown (src/ai_credit.ts): Anthropic has no balance API, so an admin types
// the Console balance and a warning amount, and the broker counts each model call's list-price cost.
// Under the warning amount it is logged once (an admin_actions row by "system"). No network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addSpend, costMicro, creditView, MICRO, priceOf, setCredit } from "../src/ai_credit";
import { call, env, newAccount, okReply, stubAnthropic } from "./helpers";

const lowRows = async () => (await env.DB.prepare(
  "SELECT admin, detail FROM admin_actions WHERE action = 'ai_credit_low' ORDER BY id").all<{ admin: string; detail: string }>()).results;
const form = (o: Record<string, string>) => new URLSearchParams(o);

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM ai_credit").run();
  await env.DB.prepare("DELETE FROM admin_actions").run();
});
afterEach(() => vi.restoreAllMocks());

describe("pricing", () => {
  it("prices by model family, longest prefix wins, unknown models at a safe high price", () => {
    expect(priceOf("claude-sonnet-4-6")).toEqual([3, 15]);
    expect(priceOf("claude-sonnet-5-5")).toEqual([2, 10]);
    expect(priceOf("claude-opus-5-5")).toEqual([4, 20]);
    expect(priceOf("claude-opus-5")).toEqual([5, 25]);
    expect(priceOf("claude-haiku-5-5")).toEqual([0.1, 0.5]);
    expect(priceOf("something-new")).toEqual([5, 25]);
  });
  it("counts cache writes at 1.25x and reads at 0.1x, rounded up", () => {
    // 1000 in + 100 out on Sonnet 4.6 = 3000 + 1500 micro-dollars
    expect(costMicro("claude-sonnet-4-6", { input_tokens: 1000, output_tokens: 100 })).toBe(4500);
    expect(costMicro("claude-sonnet-4-6", { cache_creation_input_tokens: 1000, cache_read_input_tokens: 1000 })).toBe(3750 + 300);
    expect(costMicro("claude-haiku-5-5", { input_tokens: 1 })).toBe(1);
    expect(costMicro("claude-haiku-5-5", { input_tokens: 200_000 })).toBe(100_000);   // long prompt price
    expect(costMicro("x", { input_tokens: "bad", output_tokens: -5 } as never)).toBe(0);
  });
});

describe("the countdown", () => {
  it("does nothing until a balance is typed in", async () => {
    await addSpend(env, 5 * MICRO, 100);
    expect((await creditView(env.DB)).set).toBe(false);
    expect(await lowRows()).toEqual([]);
  });

  it("logs the crossing once, then stays quiet until the balance is typed again", async () => {
    expect(await setCredit(env, "kofi@example.com", form({ balance: "$12.50", warn: "10" }), 100)).toContain("warned when about $10.00");
    await addSpend(env, 2 * MICRO, 101);
    expect((await creditView(env.DB)).low).toBe(false);
    await addSpend(env, 1 * MICRO, 102);                 // 9.50 left: crosses
    await addSpend(env, 1 * MICRO, 103);                 // 8.50 left: already warned
    const v = await creditView(env.DB);
    expect(v).toMatchObject({ set: true, balance: 12.5, spent: 4, left: 8.5, warn: 10, low: true, warned_at: 102 });
    const rows = await lowRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ admin: "system" });
    expect(rows[0]!.detail).toContain("about $9.50 left");
    await setCredit(env, "kofi@example.com", form({ balance: "100", warn: "" }), 200);   // top-up resets
    expect(await creditView(env.DB)).toMatchObject({ balance: 100, spent: 0, warn: 10, low: false, warned_at: null });
  });

  it("refuses a missing or bad balance and a bad warning amount", async () => {
    await expect(setCredit(env, "a", form({ balance: "" }), 1)).rejects.toThrow("Type the balance");
    await expect(setCredit(env, "a", form({ balance: "abc" }), 1)).rejects.toThrow("Type the balance");
    await expect(setCredit(env, "a", form({ balance: "-1" }), 1)).rejects.toThrow("Type the balance");
    await expect(setCredit(env, "a", form({ balance: "5", warn: "x" }), 1)).rejects.toThrow("warning amount");
    expect(await setCredit(env, "a", form({ balance: "5", warn: "10" }), 1)).toContain("already under");
  });

  it("every /llm/complete call is counted", async () => {
    await setCredit(env, "kofi@example.com", form({ balance: "10.01", warn: "10" }), 100);
    const a = await newAccount();
    stubAnthropic({ body: { ...okReply("x", 10_000, 1_000).body, model: "claude-sonnet-4-6" } });
    expect((await call("/llm/complete", { token: a.token, body: { prompt: "hi" } })).status).toBe(200);
    const v = await creditView(env.DB);
    expect(v.spent).toBeCloseTo(0.045, 6);               // 10k in x $3 + 1k out x $15, per million
    expect(v.low).toBe(true);
    expect(await lowRows()).toHaveLength(1);
  });
});
