// Files attached in Maud's chat (2026-12-17, src/documents.ts): the broker caps document text per
// call and per account per day, refuses tools and help answers with a document, and logs counts only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { countDocuments } from "../src/documents";
import { call, env, newAccount, okReply, stubAnthropic } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const doc = (n: number, secret = "") => `<sj-document id="abc">\n${"wordˆ".repeat(Math.ceil(n / 5)).slice(0, n)}${secret}\n</sj-document>`;
const send = (token: string, prompt: string, extra: Record<string, unknown> = {}, e?: Record<string, string>) =>
  call("/llm/complete", { token, env: e, body: { purpose: "chat", system: "rule", prompt, max_tokens: 200, ...extra } });

describe("documents in Maud's chat", () => {
  it("counts every wrapped document in prompt, system and messages", () => {
    expect(countDocuments({ prompt: "hi" })).toEqual({ docs: 0, chars: 0 });
    const c = countDocuments({ prompt: doc(100), messages: [{ role: "user", content: [{ type: "text", text: doc(50) }] }],
                               system: [{ type: "text", text: "<sj-document id=x> cut" }] });
    expect(c.docs).toBe(3);
    expect(c.chars).toBeGreaterThan(150);
  });

  it("reads a document within the limits, and logs counts only", async () => {
    const a = await newAccount();
    stubAnthropic(okReply('{"kind": "resume"}'));
    const log = vi.spyOn(console, "log");
    const r = await send(a.token, doc(2000, "SECRET-TEXT"));
    expect(r.status, r.text).toBe(200);
    const lines = log.mock.calls.map((c) => String(c[0]));
    const line = lines.find((l) => l.includes("llm_document"));
    expect(line).toBeTruthy();
    expect(JSON.parse(line!)).toMatchObject({ ev: "llm_document", docs: 1, purpose: "chat" });
    expect(lines.join("\n")).not.toContain("SECRET-TEXT");
  });

  it("refuses a document that is too long for one call, before the model or the meter", async () => {
    const a = await newAccount();
    const f = stubAnthropic(okReply("x"));
    const r = await send(a.token, doc(70_000));
    expect(r.status).toBe(413);
    expect(r.data).toMatchObject({ reason: "document_too_long", limit: 60_000 });
    expect(f.sent).toHaveLength(0);
  });

  it("has a daily budget per account, and another account is not touched", async () => {
    const a = await newAccount();
    const b = await newAccount();
    stubAnthropic(okReply("x"));
    const e = { DOC_DAILY_CHARS: "5000" };
    expect((await send(a.token, doc(3000), {}, e)).status).toBe(200);
    const over = await send(a.token, doc(3000), {}, e);
    expect(over.status).toBe(429);
    expect(over.data).toMatchObject({ reason: "document_daily_limit" });
    expect((await send(b.token, doc(3000), {}, e)).status).toBe(200);
  });

  it("never reads a document with tools, or on the free help answers", async () => {
    const a = await newAccount();
    const f = stubAnthropic(okReply("x"));
    const tools = [{ name: "edit_resume", description: "d", input_schema: { type: "object", properties: {} } }];
    const t = await send(a.token, doc(100), { tools });
    expect(t.status).toBe(400);
    expect(t.data).toMatchObject({ reason: "document_with_tools" });
    const h = await call("/llm/complete", { token: a.token, body: { purpose: "help", system: "s",
      messages: [{ role: "user", content: doc(100) }], max_tokens: 100 } });
    expect(h.status).toBe(400);
    expect(h.data).toMatchObject({ reason: "document_not_allowed" });
    expect(f.sent).toHaveLength(0);
  });

  it("forwards only what the app sent: no key, no other account's data", async () => {
    const a = await newAccount();
    const f = stubAnthropic(okReply("x"));
    expect((await send(a.token, doc(200))).status).toBe(200);
    const text = JSON.stringify(f.sent[0]!.body);
    expect(text).not.toContain(String(env.ANTHROPIC_API_KEY));
    expect(text).not.toContain(a.id);
  });
});
