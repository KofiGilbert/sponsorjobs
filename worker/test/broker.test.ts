// Route-level parity with tests/test_broker.py and tests/test_accounts.py (phase-1 routes),
// against the local D1 with Anthropic stubbed. No network, no real key.
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../src/accounts";
import { FREE_POOL_USER } from "../src/store";

/** Tokens the free trial already used (they count over the whole trial, not the month). */
const addTrialTokens = (id: string, n: number) =>
  env.DB.prepare("UPDATE accounts SET trial_tokens = trial_tokens + ? WHERE account_id = ?").bind(n, id).run();
import { dayOf, monthResets, periodOf } from "../src/metering";
import { call, env, freshIp, givePass, newAccount, okReply, stubAnthropic } from "./helpers";
import { networkKey } from "../src/limits";
import { RESUME_CHAT_TOOLS } from "../src/tools";

afterEach(() => vi.restoreAllMocks());

const period = () => periodOf(Date.now());

describe("health", () => {
  it("reports a real provider only when the Anthropic key is set", async () => {
    expect((await call("/health")).data).toMatchObject({ ok: true, real_providers: true, ai: "ok" });
    expect((await call("/health", { env: { ANTHROPIC_API_KEY: "" } })).data)
      .toMatchObject({ ok: true, real_providers: false });
  });

  it("carries the Orb's remote switch: on unless ORB_OFF is 1", async () => {
    expect((await call("/health")).data).toMatchObject({ features: { orb: true } });
    expect((await call("/health", { env: { ORB_OFF: "1" } })).data).toMatchObject({ features: { orb: false } });
  });
});

describe("accounts", () => {
  it("register issues an account id and a token, and stores only the token's hash", async () => {
    const { id, token } = await newAccount();
    expect(id).toMatch(/^acct_[0-9a-f]{16}$/);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);           // token_urlsafe(32)
    const rows = await env.DB.prepare("SELECT token_hash FROM tokens WHERE account_id = ?").bind(id).all();
    expect(rows.results).toEqual([{ token_hash: await sha256Hex(token) }]);
    const raw = await env.DB.prepare("SELECT COUNT(*) AS n FROM tokens WHERE token_hash = ?").bind(token).first();
    expect(raw).toEqual({ n: 0 });
  });

  it("two registrations are distinct accounts", async () => {
    const a = await newAccount();
    const b = await newAccount();
    expect(a.id).not.toBe(b.id);
    expect(a.token).not.toBe(b.token);
  });

  it("limits new accounts per network per day (429 register_limit), other networks unaffected", async () => {
    const ip = freshIp();
    const reg = (from: string) => call("/account/register",
      { method: "POST", headers: { "CF-Connecting-IP": from }, env: { REGISTER_PER_IP_PER_DAY: "2" } });
    expect((await reg(ip)).status).toBe(200);
    expect((await reg(ip)).status).toBe(200);
    const r = await reg(ip);
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("register_limit");
    expect((await reg(freshIp())).status).toBe(200);
  });

  it("counts one IPv6 /64 as one network", async () => {
    const reg = (from: string) => call("/account/register",
      { method: "POST", headers: { "CF-Connecting-IP": from }, env: { REGISTER_PER_IP_PER_DAY: "2" } });
    const net = `2001:db8:77:${(Date.now() % 0xffff).toString(16)}`;
    expect((await reg(`${net}::1`)).status).toBe(200);
    expect((await reg(`${net}:0:0:0:2`)).status).toBe(200);
    expect((await reg(`${net}:ffff:1:2:3`)).status).toBe(429);
    expect(networkKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(networkKey("2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:0:1::/64");
    expect(networkKey("::ffff:198.51.100.7")).toBe("198.51.100.7");
    expect(networkKey("198.51.100.7")).toBe("198.51.100.7");
  });

  it("the default limit is 50 a day (a campus shares one address)", async () => {
    const ip = freshIp();
    for (let i = 0; i < 50; i++) {
      expect((await call("/account/register", { method: "POST", headers: { "CF-Connecting-IP": ip } })).status).toBe(200);
    }
    expect((await call("/account/register", { method: "POST", headers: { "CF-Connecting-IP": ip } })).status).toBe(429);
  });

  it("/account/me returns the id and a null email for an anonymous account", async () => {
    const { id, token } = await newAccount();
    expect((await call("/account/me", { token })).data).toEqual({ account_id: id, email: null });
    expect((await call("/account/me")).status).toBe(401);
  });

  it("bearer auth: a wrong token is no user; the dev header works only with DEV_HEADER_AUTH=1", async () => {
    expect((await call("/me/usage", { token: "not-a-real-token" })).status).toBe(401);
    expect((await call("/me/usage", { headers: { "X-Tailor-User": "dev" } })).status).toBe(401);
    const dev = await call("/me/usage", { headers: { "X-Tailor-User": "dev" }, env: { DEV_HEADER_AUTH: "1" } });
    expect(dev.status).toBe(200);
    // a valid token still wins over the header
    const { id, token } = await newAccount();
    const me = await call("/account/me", { token, headers: { "X-Tailor-User": "dev" }, env: { DEV_HEADER_AUTH: "1" } });
    expect(me.data.account_id).toBe(id);
  });

  it("two accounts have separate plans", async () => {
    const a = await newAccount();
    const b = await newAccount();
    await givePass(a.id, "pass90");
    expect((await call("/me/usage", { token: a.token })).data.plan).toBe("pass90");
    expect((await call("/me/usage", { token: b.token })).data.plan).toBe("free");
  });
});

describe("/me/usage", () => {
  it("reports tier, pass and balances (the free trial, then a pass)", async () => {
    const { id, token } = await newAccount();
    expect((await call("/me/usage", { token })).data).toEqual({
      plan: "free", tier: "free", pass_until: null, interviews_left: 0, packages_left: 3, recorded_left: 1,
      recorded_total: 1, builds_left: 1, builds_total: 1, month_reset: monthResets(Date.now()),
      finishes_left: 0, finishes_limit: 0, finishes_reset: monthResets(Date.now()),
      avatar_seconds_left: 0, trial_interview_seconds: 300, llm_model: "claude-haiku-4-5", subscription: null,
      access: "trial", preview_size: 10,
      trial: { state: "active", ends_at: expect.any(Number), resumes_left: 3, resumes_total: 3, ended_reason: null },
      credit: { balance_cents: 0, next_expiry: null, resume_cents: 150, interview_cents: 1200, recorded_cents: 100 } });
    await givePass(id, "pass90");
    const b = (await call("/me/usage", { token })).data;
    expect(b.plan).toBe("pass90");
    expect(b.access).toBe("paid");
    expect(b.tier).toBe("pass90");
    expect(b.pass_until).toBeGreaterThan(Date.now() / 1000);
    expect(b.avatar_seconds_left).toBe(10800);
    expect(b.interviews_left).toBe(9);
    expect(b.trial_interview_seconds).toBe(0);                     // paid: the trial's interview is not offered
    expect(b.packages_left).toBe(150);
    expect(b.llm_model).toBe("claude-sonnet-5-5");
  });

  it("an expired pass reads as free", async () => {
    const { id, token } = await newAccount();
    const { setPass } = await import("../src/store");
    await setPass(env.DB, id, "pass30", Math.floor(Date.now() / 1000) - 1, 2700, 60);
    const b = (await call("/me/usage", { token })).data;
    expect(b.tier).toBe("free");
    expect(b.pass_until).toBeNull();
    expect(b.packages_left).toBe(3);
  });
});

describe("/llm/complete", () => {
  it("free user: Haiku, no effort sent, tokens metered, free pool charged", async () => {
    const { id, token } = await newAccount();
    const { sent } = stubAnthropic(okReply("hello", 30, 12));
    const poolBefore = await env.DB.prepare("SELECT llm_tokens FROM usage WHERE user = ? AND period = ?")
      .bind(FREE_POOL_USER, dayOf(Date.now())).first<{ llm_tokens: number }>();
    const r = await call("/llm/complete", { token, body: { prompt: "hi", effort: "low" } });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ text: "hello", model: "claude-haiku-4-5",
                             tokens: { used: 42, cap: 400_000, over_cap: false },
                             stop_reason: null, usage: { input_tokens: 30, output_tokens: 12 },
                             blocks: ["text"] });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(sent[0]!.headers["x-api-key"]).toBe("sk-test-not-real");
    expect(sent[0]!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(sent[0]!.headers["content-type"]).toBe("application/json");
    expect(sent[0]!.body).toEqual({ model: "claude-haiku-4-5", max_tokens: 1024,
                                    messages: [{ role: "user", content: "hi" }] });
    const pool = await env.DB.prepare("SELECT llm_tokens FROM usage WHERE user = ? AND period = ?")
      .bind(FREE_POOL_USER, dayOf(Date.now())).first<{ llm_tokens: number }>();
    expect(pool!.llm_tokens - (poolBefore?.llm_tokens ?? 0)).toBe(42);
    const mine = await env.DB.prepare("SELECT llm_tokens FROM usage WHERE user = ? AND period = ?")
      .bind(id, period()).first<{ llm_tokens: number }>();
    expect(mine!.llm_tokens).toBe(42);
  });

  it("forwards system, history, max_tokens and effort; a pass runs on Sonnet; no temperature/thinking", async () => {
    const { id, token } = await newAccount();
    await givePass(id);
    const { sent } = stubAnthropic(okReply("ok", 1, 1));
    const msgs = [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }, { role: "user", content: "go" }];
    const r = await call("/llm/complete",
      { token, body: { system: "Be terse", messages: msgs, max_tokens: 321, effort: "low", temperature: 0.9 } });
    expect(r.status).toBe(200);
    expect(r.data.model).toBe("claude-sonnet-5-5");
    expect(r.data.tokens).toEqual({ used: 2, cap: 8_000_000, over_cap: false });
    expect(sent[0]!.body).toEqual({ model: "claude-sonnet-5-5", max_tokens: 321, messages: msgs,
                                    system: "Be terse", output_config: { effort: "low" } });
  });

  it("the model per plan honours TAILOR_FREE_MODEL / TAILOR_PASS_MODEL", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(okReply());
    const r = await call("/llm/complete", { token, body: { prompt: "hi" }, env: { TAILOR_FREE_MODEL: "claude-haiku-x" } });
    expect(r.data.model).toBe("claude-haiku-x");
    expect(sent[0]!.body.model).toBe("claude-haiku-x");
  });

  it("retries once without effort when the model rejects it", async () => {
    const { id, token } = await newAccount();
    await givePass(id);
    const { sent } = stubAnthropic(
      { status: 400, body: { type: "error", error: { type: "invalid_request_error",
        message: "This model does not support the effort parameter." } } },
      okReply("after retry"));
    const r = await call("/llm/complete", { token, body: { prompt: "hi", effort: "high" } });
    expect(r.status).toBe(200);
    expect(r.data.text).toBe("after retry");
    expect(sent).toHaveLength(2);
    expect(sent[0]!.body.output_config).toEqual({ effort: "high" });
    expect(sent[1]!.body).not.toHaveProperty("output_config");
  });

  it("a 400 that is not about effort is not retried, and fails clean", async () => {
    const { id, token } = await newAccount();
    await givePass(id);
    const { sent } = stubAnthropic({ status: 400, body: { error: { message: "messages: bad role" } } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await call("/llm/complete", { token, body: { prompt: "hi", effort: "high" } });
    expect(r.status).toBe(502);
    expect(sent).toHaveLength(1);
  });

  it("an invalid key is a company outage (503 ai_unavailable) that leaks nothing; nothing is metered", async () => {
    // The full outage behaviour (the owner's alert, /health) is in outage.test.ts.
    const { id, token } = await newAccount();
    await env.DB.prepare("DELETE FROM ai_status").run();
    stubAnthropic({ status: 401, body: { error: { message: "invalid x-api-key sk-ant-leak" } } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await call("/llm/complete", { token, body: { prompt: "hi" } });
    expect(r.status).toBe(503);
    expect(r.data).toEqual({ error: "ai_unavailable", reason: "company" });
    expect(r.text).not.toContain("sk-ant");
    expect(log).toHaveBeenCalled();                          // logged for the operator
    const mine = await env.DB.prepare("SELECT llm_tokens FROM usage WHERE user = ?").bind(id).first();
    expect(mine).toBeNull();
    await env.DB.prepare("DELETE FROM ai_status").run();
  });

  it("retries an overloaded upstream (like the SDK) before giving up", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic({ status: 529, body: { error: { message: "overloaded" } } }, okReply("fine"));
    const r = await call("/llm/complete", { token, body: { prompt: "hi" } });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(2);
  });

  it("a trial over its token cap gets 402 token_cap; a pass has a far higher cap", async () => {
    const { id, token } = await newAccount();
    await addTrialTokens(id, 400_001);
    const { sent } = stubAnthropic(okReply());
    const r = await call("/llm/complete", { token, body: { prompt: "hi" } });
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("token_cap");
    expect(r.data.tier).toBe("free");
    expect(sent).toHaveLength(0);
    await givePass(id);
    expect((await call("/llm/complete", { token, body: { prompt: "tailor my resume" } })).status).toBe(200);
  });

  it("an oversized single prompt is refused before the model is called", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(okReply());
    const r = await call("/llm/complete", { token, body: { prompt: "x".repeat(2_000_000) } });
    expect(r.status).toBe(402);
    expect(sent).toHaveLength(0);
  });

  it("a big history counts against the cap the same as a big prompt", async () => {
    const { id, token } = await newAccount();
    await addTrialTokens(id, 300_000);
    stubAnthropic(okReply());
    const huge = [{ role: "user", content: "x".repeat(800_000) }];       // ~200k tokens
    expect((await call("/llm/complete", { token, body: { messages: huge } })).status).toBe(402);
  });

  it("the whole free tier shares a daily budget (503 free_busy); passes are untouched", async () => {
    await env.DB.prepare("DELETE FROM usage WHERE user = ?").bind(FREE_POOL_USER).run();
    const a = await newAccount();
    const b = await newAccount();
    const paid = await newAccount();
    await givePass(paid.id);
    stubAnthropic(okReply());
    // Room for one call's hold (1 + 1024 tokens), not for a second after it settles at 42.
    const pool = { FREE_POOL_DAILY_TOKENS: "1030" };
    expect((await call("/llm/complete", { token: a.token, body: { prompt: "hi" }, env: pool })).status).toBe(200);
    const r = await call("/llm/complete", { token: b.token, body: { prompt: "hi" }, env: pool });
    expect(r.status).toBe(503);
    expect(r.data.reason).toBe("free_busy");
    expect(r.data.tier).toBe("free");
    expect((await call("/llm/complete", { token: paid.token, body: { prompt: "hi" }, env: pool })).status).toBe(200);
    await env.DB.prepare("DELETE FROM usage WHERE user = ?").bind(FREE_POOL_USER).run();
  });

  it("no key configured: 503 not configured, never placeholder text", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(okReply());
    const r = await call("/llm/complete", { token, body: { prompt: "hi" }, env: { ANTHROPIC_API_KEY: "" } });
    expect(r.status).toBe(503);
    expect(sent).toHaveLength(0);
  });

  it("a malformed body is read as empty, and no user is a 401", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(okReply());
    const r = await call("/llm/complete", { token, rawBody: "{not json", method: "POST" });
    expect(r.status).toBe(200);
    expect(sent[0]!.body.messages).toEqual([{ role: "user", content: "" }]);
    expect((await call("/llm/complete", { body: { prompt: "hi" } })).status).toBe(401);
  });
});

describe("/llm/complete tool use (the resume chat agent)", () => {
  const TOOL = { name: "github_status", description: "Is GitHub connected?",
                 input_schema: { type: "object", properties: {} } };
  const toolReply = (input_tokens = 20, output_tokens = 5, usage: Record<string, number> = {}) => ({
    body: { content: [{ type: "text", text: "Let me look." },
                      { type: "tool_use", id: "tu_1", name: "github_status", input: {} }],
            stop_reason: "tool_use", usage: { input_tokens, output_tokens, ...usage } },
  });

  it("passes tools, tool_choice and cache_control through and returns content and stop_reason", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(toolReply());
    const system = [{ type: "text", text: "You help.", cache_control: { type: "ephemeral" } }];
    const tools = [{ ...TOOL, cache_control: { type: "ephemeral" }, extra: "dropped" }];
    const msgs = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
    const r = await call("/llm/complete", { token, body: { system, messages: msgs, tools,
      tool_choice: { type: "auto" }, max_tokens: 900, effort: "low" } });
    expect(r.status).toBe(200);
    expect(r.data.text).toBe("Let me look.");
    expect(r.data.stop_reason).toBe("tool_use");
    expect(r.data.content).toEqual(toolReply().body.content);
    expect(sent[0]!.body).toEqual({ model: "claude-haiku-4-5", max_tokens: 900, messages: msgs, system,
      tools: [{ ...TOOL, cache_control: { type: "ephemeral" } }], tool_choice: { type: "auto" } });
  });

  it("a caller with no tools gets exactly the old request and answer", async () => {
    const { token } = await newAccount();
    const { sent } = stubAnthropic(toolReply());
    const r = await call("/llm/complete", { token, body: { prompt: "hi" } });
    // The answer, plus why the model stopped and what it spent; never the content blocks.
    expect(Object.keys(r.data).sort()).toEqual(["blocks", "model", "stop_reason", "text", "tokens", "usage"]);
    expect(r.data.content).toBeUndefined();
    expect(sent[0]!.body).toEqual({ model: "claude-haiku-4-5", max_tokens: 1024,
                                    messages: [{ role: "user", content: "hi" }] });
  });

  it("refuses bad tool requests with a 400 before metering or any model call", async () => {
    const { id, token } = await newAccount();
    const { sent } = stubAnthropic(toolReply());
    const many = Array.from({ length: 17 }, (_, i) => ({ ...TOOL, name: `t${i}` }));
    const bad: unknown[] = [
      { tools: many },                                                       // over 16
      { tools: [{ ...TOOL, description: "x".repeat(40_000) }] },             // over the size cap
      { tools: [{ type: "web_search_20250305", name: "web_search" }] },      // a server tool
      { tools: [{ name: "has space", input_schema: {} }] },
      { tools: [{ name: "no_schema" }] },
      { tools: [TOOL, TOOL] },
      { tools: "github_status" },
      { tool_choice: { type: "auto" } },                                     // no tools
      { tools: [TOOL], tool_choice: { type: "tool", name: "other" } },
      { tools: [TOOL], tool_choice: { type: "sometimes" } },
      { tools: [{ ...TOOL, cache_control: { type: "forever" } }] },
      { system: [{ type: "image", source: {} }] },
      { system: Array.from({ length: 5 }, () => ({ type: "text", text: "s" })) },
    ];
    for (const extra of bad) {
      const r = await call("/llm/complete", { token, body: { prompt: "hi", ...(extra as object) } });
      expect(r.status, JSON.stringify(extra).slice(0, 80)).toBe(400);
      expect(typeof r.data.error).toBe("string");
    }
    expect(sent).toHaveLength(0);
    const row = await env.DB.prepare("SELECT llm_tokens FROM usage WHERE user = ? AND period = ?")
      .bind(id, period()).first();
    expect(row).toBeNull();
  });

  it("the tool definitions count in the up-front estimate", async () => {
    const { id, token } = await newAccount();
    await addTrialTokens(id, 399_000);                                    // 1k under the trial's cap
    const { sent } = stubAnthropic(toolReply());
    const tools = ["github_status", "list_repos", "resume_snapshot", "fill_page"]
      .map((name) => ({ ...TOOL, name, description: "d".repeat(7_000) }));
    expect((await call("/llm/complete", { token, body: { prompt: "hi", tools } })).status).toBe(402);
    expect(sent).toHaveLength(0);
    // the same tools on a fresh account go through
    const fresh = await newAccount();
    expect((await call("/llm/complete", { token: fresh.token, body: { prompt: "hi", tools } })).status).toBe(200);
  });

  it("without a paid plan only the resume chat's own tools run, whatever the call says it is for", async () => {
    const { token } = await newAccount();                                 // on the free trial
    const { sent } = stubAnthropic(toolReply());
    const step = { ...TOOL, name: "click" };
    for (const label of [{}, { purpose: "" }, { purpose: "tailor" }, { purpose: "orb" }, { purpose: "autofill" }, { purpose: "agent" }]) {
      for (const tools of [[step], [TOOL, step]]) {
        const r = await call("/llm/complete", { token, body: { prompt: "hi", tools, ...label } });
        expect(r.status, JSON.stringify(label)).toBe(402);
        expect(r.data.reason, JSON.stringify(label)).toBe("paid_only");
      }
    }
    expect(sent).toHaveLength(0);
    // the resume chat sends no label
    expect((await call("/llm/complete", { token, body: { prompt: "hi", tools: [TOOL] } })).status).toBe(200);
    // a paid plan runs any of the app's tools
    const paid = await newAccount({ trial: false });
    await givePass(paid.id);
    expect((await call("/llm/complete", { token: paid.token, body: { prompt: "hi", tools: [step], purpose: "agent" } })).status).toBe(200);
    expect((await call("/llm/complete", { token: paid.token, body: { prompt: "hi", tools: [step] } })).status).toBe(200);
  });

  it("the resume chat's tool names are the app's (agent/resume_chat.py TOOLS)", () => {
    expect(env.TEST_CHAT_TOOLS.length).toBeGreaterThan(5);
    expect([...RESUME_CHAT_TOOLS].sort()).toEqual([...env.TEST_CHAT_TOOLS].sort());
  });

  it("meters cache writes and reads as input", async () => {
    const { id, token } = await newAccount();
    stubAnthropic(toolReply(10, 5, { cache_creation_input_tokens: 100, cache_read_input_tokens: 50 }));
    const r = await call("/llm/complete", { token, body: { prompt: "hi", tools: [TOOL] } });
    expect(r.data.tokens.used).toBe(165);
    const mine = await env.DB.prepare("SELECT llm_tokens FROM usage WHERE user = ? AND period = ?")
      .bind(id, period()).first<{ llm_tokens: number }>();
    expect(mine!.llm_tokens).toBe(165);
  });

  it("never logs the prompt or the tool input on a failure", async () => {
    const { token } = await newAccount();
    stubAnthropic({ status: 400, body: { error: { message: "bad request" } } });
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
    const r = await call("/llm/complete", { token, body: {
      messages: [{ role: "user", content: "SECRET-PROMPT" }],
      tools: [{ ...TOOL, description: "SECRET-TOOL" }] } });
    expect(r.status).toBe(502);
    expect(logged.join("\n")).not.toMatch(/SECRET-/);
  });
});

describe("/llm/package", () => {
  it("counts runs and stops at the trial's three; a pass draws from its own balance", async () => {
    const { id, token } = await newAccount();
    for (const left of [2, 1, 0]) {
      const r = await call("/llm/package", { token, method: "POST" });
      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({ model: "claude-haiku-4-5", packages_left: left, tier: "free",
                                     access: left > 0 ? "trial" : "preview" });
      expect(r.data.trial.resumes_left).toBe(left);
    }
    const r = await call("/llm/package", { token, method: "POST" });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ error: "Your free trial has ended. Choose a plan to keep going.",
                                   reason: "trial_ended", tier: "free", access: "preview", packages_left: 0 });
    expect(r.data.trial).toMatchObject({ state: "ended", ended_reason: "resumes", resumes_left: 0 });
    await givePass(id);
    const p = await call("/llm/package", { token, method: "POST" });
    expect(p.status).toBe(200);
    expect(p.data).toMatchObject({ model: "claude-sonnet-5-5", packages_left: 59, tier: "pass30", access: "paid" });
    expect((await call("/llm/package", { method: "POST" })).status).toBe(401);
  });

  it("free: 1 scored recorded practice interview a month, then 402 trial_recorded_used; it resets with the month", async () => {
    const { id, token } = await newAccount();
    expect((await call("/interview/recorded", { method: "POST" })).status).toBe(401);
    const first = await call("/interview/recorded", { token, method: "POST" });
    expect(first.status).toBe(200);
    expect(first.data).toEqual({ recorded_left: 0, tier: "free" });
    expect((await call("/me/usage", { token })).data.recorded_left).toBe(0);
    const again = await call("/interview/recorded", { token, method: "POST" });
    expect(again.status).toBe(402);
    // No e-mail (it cannot buy credit): the answer it got before credit paid for these, with the cause.
    expect(again.data).toEqual({ error: "this month's free recorded practice interview is used",
                                 reason: "trial_recorded_used", access: "trial", tier: "free", recorded_left: 0 });
    // The free tailored packages are a separate count: using the interview does not touch them.
    expect((await call("/me/usage", { token })).data.packages_left).toBe(3);
    // A new calendar month is a new row: move this month's count to last month and it is back.
    await env.DB.prepare("UPDATE usage SET period = '2000-01' WHERE user = ?").bind(id).run();
    expect((await call("/me/usage", { token })).data.recorded_left).toBe(1);
    expect((await call("/interview/recorded", { token, method: "POST" })).status).toBe(200);
  });

  it("two scores landing at once cannot both take the free recorded interview", async () => {
    const { token } = await newAccount();
    const rs = await Promise.all([1, 2, 3].map(() => call("/interview/recorded", { token, method: "POST" })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 402, 402]);
  });

  it("the retired passes: recorded practice interviews are unlimited and never counted", async () => {
    const { id, token } = await newAccount();
    expect((await call("/interview/recorded", { token, method: "POST" })).status).toBe(200);   // the free one
    await givePass(id, "pass30");
    expect((await call("/me/usage", { token })).data.recorded_left).toBeNull();
    for (let i = 0; i < 4; i++) {
      const r = await call("/interview/recorded", { token, method: "POST" });
      expect(r.status).toBe(200);
      expect(r.data).toEqual({ recorded_left: null, tier: "pass30" });
    }
    const row = await env.DB.prepare("SELECT recorded_interviews AS n FROM usage WHERE user = ?").bind(id).first<{ n: number }>();
    expect(row!.n).toBe(1);
  });

  it("a pass's packages run out with 402 package_limit", async () => {
    const { id, token } = await newAccount();
    await givePass(id, "pass30", 1);
    expect((await call("/llm/package", { token, method: "POST" })).data.packages_left).toBe(0);
    const r = await call("/llm/package", { token, method: "POST" });
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("package_limit");
    expect(r.data.tier).toBe("pass30");
    expect(r.data.error).toBe("this pass's tailored packages are used up");
  });

  it("parallel package starts never overspend the trial's allowance", async () => {
    const { token } = await newAccount();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => call("/llm/package", { token, method: "POST" })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(results.filter((r) => r.status === 402)).toHaveLength(3);
  });
});

describe("routing", () => {
  it("unknown routes are a JSON 404; a wrong method is a 405", async () => {
    const r = await call("/nope");
    expect(r.status).toBe(404);
    expect(r.data).toEqual({ error: "not found" });
    expect((await call("/llm/complete")).status).toBe(405);
  });

  it("phase-2 routes answer 503 not configured, so the app degrades cleanly", async () => {
    const cases: Array<[string, string]> = [
      ["POST", "/billing/passes/pass30/checkout"], ["POST", "/billing/packs/pack_1/checkout"],
      ["POST", "/billing/webhook"], ["POST", "/account/signup"], ["POST", "/account/login"],
      ["POST", "/account/claim"], ["GET", "/account/google/start"], ["GET", "/account/google/callback"],
      ["POST", "/avatar/session/start"], ["POST", "/avatar/heartbeat"],
    ];
    for (const [method, path] of cases) {
      const r = await call(path, { method });
      expect(r.status, `${method} ${path}`).toBe(503);
      expect(r.data.error, path).toMatch(/not.configured/);
    }
  });

  it("billing reads mirror Python with billing off; the free-pass dev stubs are closed", async () => {
    const { token } = await newAccount();
    expect((await call("/billing/offers", { token })).data).toMatchObject({
      plans: [], passes: [], packs: [], subscription: null,
      current: { tier: "free", pass_until: null, interviews_left: 0, packages_left: 3 } });
    expect((await call("/billing/offers")).data).toEqual({
      plans: [], price_tier: "standard", student: null, subscription: null, passes: [], packs: [], credit_packs: [],
      current: null });
    expect((await call("/billing/packs")).data).toEqual({ packs: [] });
    expect((await call("/billing/plan", { token, body: { plan: "pass90" } })).status).toBe(403);
    expect((await call("/billing/credits", { token, body: { seconds: 900 } })).status).toBe(403);
  });
});
