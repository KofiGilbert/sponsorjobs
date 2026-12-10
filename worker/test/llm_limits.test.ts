// /llm/complete: max_tokens is capped per purpose, and the most a call can cost is held against the
// balance that pays for it before the model is called, then settled to the real usage. Calls running
// at the same moment therefore cannot together spend past a trial, plan or credit balance.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_OUTPUT_TOKENS_DEFAULT, PLANS } from "../src/metering";
import { call, env, givePass, newAccount, okReply, stubAnthropic } from "./helpers";

afterEach(() => vi.restoreAllMocks());

// 40 characters: the broker estimates 10 input tokens, what slowAnthropic reports.
const P = "x".repeat(40);

const trialTokens = async (id: string) => (await env.DB.prepare("SELECT trial_tokens FROM accounts WHERE account_id = ?")
  .bind(id).first<{ trial_tokens: number }>())!.trial_tokens;
const creditTokens = async (id: string) => (await env.DB.prepare("SELECT credit_tokens FROM users WHERE user = ?")
  .bind(id).first<{ credit_tokens: number }>())?.credit_tokens ?? 0;

/** An Anthropic stub that answers after a short wait, so parallel calls are all in flight together.
 * Each answer spends what the call asked for as output (the worst case). */
function slowAnthropic(ms = 30) {
  const sent: any[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const body = JSON.parse(String((init as RequestInit).body));
    sent.push(body);
    await new Promise((r) => setTimeout(r, ms));
    return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }],
                                         usage: { input_tokens: 10, output_tokens: body.max_tokens } }),
                        { status: 200, headers: { "content-type": "application/json" } });
  });
  return sent;
}

describe("max_tokens", () => {
  it("is lowered to the server maximum for the purpose", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(okReply());
    expect((await call("/llm/complete", { token, body: { prompt: "hi", max_tokens: 10_000_000 } })).status).toBe(200);
    expect(sent[0]!.body.max_tokens).toBe(MAX_OUTPUT_TOKENS_DEFAULT);
    expect((await call("/llm/complete", { token, body: { prompt: "hi", max_tokens: 50_000, purpose: "orb" } })).status).toBe(200);
    expect(sent[1]!.body.max_tokens).toBe(8_000);
    // What the app really asks for passes unchanged.
    expect((await call("/llm/complete", { token, body: { prompt: "hi", max_tokens: 24_000 } })).status).toBe(200);
    expect(sent[2]!.body.max_tokens).toBe(24_000);
  });

  it("a value that is not a whole number is a 400 and reaches no model", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(okReply());
    const r = await call("/llm/complete", { token, body: { prompt: "hi", max_tokens: "lots" } });
    expect(r.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("near the end of the trial the output is lowered to what is left, not past it", async () => {
    const { id, token } = await newAccount();
    const cap = PLANS.free!.llmTokenCap!;
    // A trial resume being made (the server counted it): its tailoring may use the pool's last tokens.
    await env.DB.prepare("UPDATE accounts SET trial_tokens = ?, trial_last_package = ? WHERE account_id = ?")
      .bind(cap - 2_000, Math.floor(Date.now() / 1000), id).run();
    const sent = slowAnthropic(0);
    const r = await call("/llm/complete", { token, body: { prompt: P, max_tokens: 20_000 } });
    expect(r.status).toBe(200);
    expect(sent[0].max_tokens).toBeLessThan(2_000);
    expect(await trialTokens(id)).toBeLessThanOrEqual(cap);
  });
});

describe("holds against the balance", () => {
  it("parallel trial calls cannot together spend past the trial's cap", async () => {
    const { id, token } = await newAccount();
    const cap = PLANS.free!.llmTokenCap!;
    await env.DB.prepare("UPDATE accounts SET trial_tokens = ?, trial_last_package = ? WHERE account_id = ?")
      .bind(cap - 10_000, Math.floor(Date.now() / 1000), id).run();
    const sent = slowAnthropic();
    const rs = await Promise.all(Array.from({ length: 8 }, () =>
      call("/llm/complete", { token, body: { prompt: P, max_tokens: 6_000 } })));
    expect(rs.filter((r) => r.status === 200).length).toBeLessThan(8);
    expect(rs.every((r) => r.status === 200 || r.status === 402)).toBe(true);
    const asked = sent.reduce((n, b) => n + b.max_tokens + 10, 0);
    expect(asked).toBeLessThanOrEqual(10_000);
    expect(await trialTokens(id)).toBeLessThanOrEqual(cap);
  });

  it("parallel calls on a plan cannot pass the plan's monthly cap", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "standard_monthly");
    const cap = PLANS.standard_monthly!.llmTokenCap!;
    const period = new Date().toISOString().slice(0, 7);
    await env.DB.prepare("INSERT INTO usage(user, period, llm_tokens) VALUES(?, ?, ?)").bind(id, period, cap - 9_000).run();
    const sent = slowAnthropic();
    const rs = await Promise.all(Array.from({ length: 6 }, () =>
      call("/llm/complete", { token, body: { prompt: P, max_tokens: 6_000 } })));
    expect(rs.some((r) => r.status === 402)).toBe(true);
    expect(sent.reduce((n, b) => n + b.max_tokens + 10, 0)).toBeLessThanOrEqual(9_000);
    const used = await env.DB.prepare("SELECT llm_tokens FROM usage WHERE user = ? AND period = ?").bind(id, period)
      .first<{ llm_tokens: number }>();
    expect(used!.llm_tokens).toBeLessThanOrEqual(cap);
  });

  it("parallel calls on credit tokens never take more than the balance", async () => {
    const { id, token } = await newAccount({ trial: false });
    await env.DB.prepare("INSERT INTO users(user, credit_tokens) VALUES(?, 5000)").bind(id).run();
    const sent = slowAnthropic();
    const rs = await Promise.all(Array.from({ length: 6 }, () =>
      call("/llm/complete", { token, body: { prompt: P, max_tokens: 2_000 } })));
    expect(rs.some((r) => r.status === 402 && r.data.reason === "credit_tokens_used")).toBe(true);
    expect(sent.reduce((n, b) => n + b.max_tokens + 10, 0)).toBeLessThanOrEqual(5_000);
    expect(await creditTokens(id)).toBeGreaterThanOrEqual(0);
  });

  it("a settled call counts what it really spent, and a failed call gives the whole hold back", async () => {
    const { id, token } = await newAccount();
    stubAnthropic(okReply("x", 30, 12));
    await call("/llm/complete", { token, body: { prompt: "hi", max_tokens: 20_000 } });
    expect(await trialTokens(id)).toBe(42);
    vi.restoreAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubAnthropic({ status: 400, body: { error: { message: "bad request" } } });
    const r = await call("/llm/complete", { token, body: { prompt: "hi", max_tokens: 20_000 } });
    expect(r.status).toBe(502);
    expect(await trialTokens(id)).toBe(42);
  });
});
