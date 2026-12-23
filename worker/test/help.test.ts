// Maud's help answers (purpose "help", 2026-12-16): any account, whatever its plan or trial state,
// up to 20 a Chicago day, on Claude Haiku 5.5 (TAILOR_HELP_MODEL overrides it), at low effort, with
// no temperature and the server's cached help prompt. Anthropic is stubbed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { chicagoDayOf, HELP_DAILY_LIMIT, HELP_DAILY_LIMIT_PAID, HELP_MODEL } from "../src/metering";
import { HELP_SYSTEM_PROMPT } from "../src/help_prompt";
import { call, env, givePass, newAccount, okReply, previewAccount, startTrial, stubAnthropic } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const SYSTEM = [{ type: "text", text: "You are Maud. ARTICLES ...", cache_control: { type: "ephemeral" } }];
const ask = (token: string, extra: Record<string, unknown> = {}, o: { env?: Record<string, string> } = {}) =>
  call("/llm/complete", { token, env: o.env, body: {
    purpose: "help", system: SYSTEM, messages: [{ role: "user", content: "QUESTION: is there a free trial?" }],
    max_tokens: 2000, ...extra } });

const helpRow = (id: string) => env.DB.prepare("SELECT n, input_tokens, output_tokens FROM help_usage WHERE user = ? AND day = ?")
  .bind(id, chicagoDayOf(Date.now())).first<{ n: number; input_tokens: number; output_tokens: number }>();

describe("help answers", () => {
  it("any account can ask: the preview, a running trial, an ended trial and a paid plan", async () => {
    const preview = await previewAccount();
    const trial = await newAccount();
    const ended = await newAccount({ trial: false });
    await startTrial(ended.id, 8 * 86_400);                    // started 8 days ago: over
    const paid = await newAccount({ trial: false });
    await givePass(paid.id, "standard_monthly");
    stubAnthropic(okReply('{"message": "Yes.", "escalate": false}', 900, 40));
    for (const a of [preview, trial, ended, paid]) {
      const r = await ask(a.token);
      expect(r.status, r.text).toBe(200);
      const limit = a === paid ? HELP_DAILY_LIMIT_PAID : HELP_DAILY_LIMIT;
      expect(r.data).toMatchObject({ text: '{"message": "Yes.", "escalate": false}', model: HELP_MODEL,
                                     help: { used: 1, limit, left: limit - 1 } });
    }
  });

  it("takes nothing from the trial, the plan's AI or credit, and records only counts", async () => {
    const a = await newAccount();
    stubAnthropic(okReply("answer", 1200, 60));
    expect((await ask(a.token)).status).toBe(200);
    const acct = await env.DB.prepare("SELECT trial_tokens, trial_resumes_used FROM accounts WHERE account_id = ?")
      .bind(a.id).first<{ trial_tokens: number; trial_resumes_used: number }>();
    expect(acct).toEqual({ trial_tokens: 0, trial_resumes_used: 0 });
    const usage = await env.DB.prepare("SELECT COALESCE(SUM(llm_tokens), 0) AS t FROM usage WHERE user = ?").bind(a.id)
      .first<{ t: number }>();
    expect(usage!.t).toBe(0);
    expect(await helpRow(a.id)).toEqual({ n: 1, input_tokens: 1200, output_tokens: 60 });
  });

  it("20 a day per account: the 21st is a 429 help_daily_limit, other accounts are not touched", async () => {
    const a = await newAccount();
    const b = await newAccount();
    stubAnthropic(okReply("answer"));
    for (let i = 1; i <= HELP_DAILY_LIMIT; i++) {
      const r = await ask(a.token);
      expect(r.status).toBe(200);
      expect(r.data.help).toEqual({ used: i, limit: 20, left: 20 - i });
    }
    const over = await ask(a.token);
    expect(over.status).toBe(429);
    expect(over.data).toMatchObject({ reason: "help_daily_limit", limit: 20, left: 0,
                                      error: "Let me bring in someone from our team so you get the right answer." });
    expect((await ask(b.token)).status).toBe(200);
    expect((await helpRow(a.id))!.n).toBe(20);
  }, 20_000);

  it("a paying account (a plan or pay-as-you-go credit) gets 50 a day; the reply never names a count", async () => {
    const a = await newAccount();
    await givePass(a.id, "pass30");
    stubAnthropic(okReply("answer"));
    for (let i = 1; i <= HELP_DAILY_LIMIT_PAID; i++) expect((await ask(a.token)).status).toBe(200);
    const over = await ask(a.token);
    expect(over.status).toBe(429);
    expect(over.data.limit).toBe(50);
    expect(over.data.error).not.toMatch(/\d/);
    const c = await newAccount();
    await env.DB.prepare("INSERT INTO credit_lots(user, cents_granted, cents_left, granted_at, expires_at, source) VALUES(?, 1500, 1500, 0, 9999999999, ?)")
      .bind(c.id, `t-${c.id}`).run();
    for (let i = 1; i <= HELP_DAILY_LIMIT + 1; i++) expect((await ask(c.token)).status).toBe(200);
  }, 40_000);

  it("an account in HELP_UNLIMITED_ACCOUNTS (the eval's) is counted but never limited", async () => {
    const a = await newAccount();
    stubAnthropic(okReply("answer"));
    const o = { env: { HELP_UNLIMITED_ACCOUNTS: `acct_other, ${a.id}` } };
    for (let i = 0; i < HELP_DAILY_LIMIT + 3; i++) expect((await ask(a.token, {}, o)).status).toBe(200);
    expect((await helpRow(a.id))!.n).toBe(HELP_DAILY_LIMIT + 3);
    expect((await ask(a.token)).status).toBe(429);              // without the var: the limit again
  }, 20_000);

  it("HELP_DAILY_LIMIT raises the daily limit (an eval run), and the answer reports it", async () => {
    const a = await newAccount();
    stubAnthropic(okReply("answer"));
    const o = { env: { HELP_DAILY_LIMIT: "3" } };
    for (let i = 1; i <= 3; i++) expect((await ask(a.token, {}, o)).data.help).toEqual({ used: i, limit: 3, left: 3 - i });
    const over = await ask(a.token, {}, o);
    expect(over.status).toBe(429);
    expect(over.data).toMatchObject({ reason: "help_daily_limit", limit: 3, left: 0 });
  });

  it("a failed call gives the question back", async () => {
    const a = await newAccount();
    stubAnthropic({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad" } } });
    expect((await ask(a.token)).status).toBe(502);
    expect((await helpRow(a.id))!.n).toBe(0);
  });

  it("sends no temperature, top_p or top_k; low effort; at most 2000 tokens; the cached system blocks", async () => {
    const a = await newAccount();
    const { sent } = stubAnthropic(okReply("answer"));
    expect((await ask(a.token, { max_tokens: 5000, temperature: 0.2, top_p: 0.5, top_k: 3, effort: "high" })).status).toBe(200);
    const body = sent[0]!.body;
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("top_p");
    expect(body).not.toHaveProperty("top_k");
    expect(body).not.toHaveProperty("thinking");
    expect(body.model).toBe("claude-haiku-5-5");
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.max_tokens).toBe(2000);
    // The server's copy of the help prompt, whatever the client sends (security batch 2).
    expect(body.system).toEqual([{ type: "text", text: HELP_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }]);
    expect(body.messages).toEqual([{ role: "user", content: "QUESTION: is there a free trial?" }]);
  });

  it("TAILOR_HELP_MODEL overrides the model, and the answer names it", async () => {
    const a = await newAccount();
    const { sent } = stubAnthropic(okReply("answer"));
    const r = await ask(a.token, {}, { env: { TAILOR_HELP_MODEL: "claude-sonnet-5-5" } });
    expect(r.status).toBe(200);
    expect(r.data.model).toBe("claude-sonnet-5-5");
    expect(sent[0]!.body.model).toBe("claude-sonnet-5-5");
    expect(sent[0]!.body).not.toHaveProperty("temperature");
  });

  it("a refusal comes back as stop_reason refusal with no text", async () => {
    const a = await newAccount();
    stubAnthropic({ body: { content: [], stop_reason: "refusal", usage: { input_tokens: 10, output_tokens: 0 } } });
    const r = await ask(a.token);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ text: "", stop_reason: "refusal", model: HELP_MODEL });
  });

  it("needs an account, a question, no tools and a sane size", async () => {
    expect((await call("/llm/complete", { body: { purpose: "help", prompt: "hi" } })).status).toBe(401);
    const a = await newAccount();
    stubAnthropic(okReply("answer"));
    expect((await ask(a.token, { messages: [], prompt: "" })).status).toBe(400);
    expect((await ask(a.token, { tools: [{ name: "x", input_schema: { type: "object" } }] })).status).toBe(400);
    expect((await ask(a.token, { prompt: "x".repeat(170_000), messages: undefined })).status).toBe(413);
    expect(await helpRow(a.id)).toBeNull();
  });

  it("the day turns over at midnight in Chicago, not UTC", () => {
    expect(chicagoDayOf(Date.parse("2026-12-17T05:59:00Z"))).toBe("2026-12-16");   // 11:59 PM CST
    expect(chicagoDayOf(Date.parse("2026-12-17T06:00:00Z"))).toBe("2026-12-17");
    expect(chicagoDayOf(Date.parse("2026-07-04T04:59:00Z"))).toBe("2026-07-03");   // 11:59 PM CDT
    expect(chicagoDayOf(Date.parse("2026-07-04T05:00:00Z"))).toBe("2026-07-04");
  });
});
