// Maud's eyes (2026-12-24, src/images.ts): one PNG of one stubborn form box next to an Autofill
// prompt. Only for Autofill, only with a plain prompt, a real PNG within size, counted per day,
// its tokens held up front, and the reply says it read the picture (the app believes only that).
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkImage } from "../src/images";
import { BadRequest } from "../src/tools";
import { call, newAccount, okReply, previewAccount, stubAnthropic } from "./helpers";

afterEach(() => vi.restoreAllMocks());

// a real 1 x 1 PNG, and one whose header says 600 x 400
const PNG1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
function pngOf(w: number, h: number): string {
  const b = Uint8Array.from(atob(PNG1), (c) => c.charCodeAt(0));
  const v = new DataView(b.buffer);
  v.setUint32(16, w); v.setUint32(20, h);
  return btoa(String.fromCharCode(...b));
}
const look = (token: string, extra: Record<string, unknown> = {}, e?: Record<string, string>) =>
  call("/llm/complete", { token, env: e, body: { purpose: "autofill", system: "eyes", prompt: "Question: How did you hear about us?",
    max_tokens: 300, image: { media_type: "image/png", data: pngOf(600, 400) }, ...extra } });

describe("a picture with an Autofill prompt", () => {
  it("reads the PNG's size and estimates its tokens", () => {
    const img = checkImage({ media_type: "image/png", data: pngOf(600, 400) }, { purpose: "autofill", messages: false, tools: false })!;
    expect(img).toMatchObject({ width: 600, height: 400, tokens: 320 });
    expect(checkImage(undefined, { purpose: "chat", messages: false, tools: false })).toBeNull();
    const bad = (v: unknown, o: Partial<{ purpose: string; messages: boolean; tools: boolean }> = {}) =>
      () => checkImage(v, { purpose: "autofill", messages: false, tools: false, ...o });
    expect(bad({ media_type: "image/png", data: pngOf(600, 400) }, { purpose: "chat" })).toThrow(BadRequest);
    expect(bad({ media_type: "image/png", data: pngOf(600, 400) }, { messages: true })).toThrow(BadRequest);
    expect(bad({ media_type: "image/png", data: pngOf(600, 400) }, { tools: true })).toThrow(BadRequest);
    expect(bad({ media_type: "image/jpeg", data: pngOf(10, 10) })).toThrow(BadRequest);
    expect(bad({ media_type: "image/png", data: "/9j/4AAQSkZJRg==" })).toThrow(BadRequest);
    expect(bad({ media_type: "image/png", data: pngOf(4000, 400) })).toThrow(BadRequest);
    expect(bad({ media_type: "image/png", data: "iVBORw0KGgo" + "A".repeat(1_600_000) })).toThrow(BadRequest);
  });

  it("sends the picture beside the prompt and says it read it", async () => {
    const a = await newAccount();
    const f = stubAnthropic(okReply('{"do": "click", "x": 10, "y": 20}', 400, 20));
    const log = vi.spyOn(console, "log");
    const r = await look(a.token);
    expect(r.status, r.text).toBe(200);
    expect(r.data).toMatchObject({ image: true, text: '{"do": "click", "x": 10, "y": 20}' });
    const content = f.sent[0]!.body.messages[0].content;
    expect(content[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png" } });
    expect(content[1]).toMatchObject({ type: "text", text: "Question: How did you hear about us?" });
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes("llm_image"));
    expect(JSON.parse(line!)).toMatchObject({ ev: "llm_image", width: 600, height: 400 });
    expect(log.mock.calls.map((c) => String(c[0])).join("\n")).not.toContain(pngOf(600, 400).slice(40, 80));
  });

  it("is refused for any other purpose, and a call without one is unchanged", async () => {
    const a = await newAccount();
    const f = stubAnthropic(okReply("x"));
    const r = await look(a.token, { purpose: "chat" });
    expect(r.status).toBe(400);
    expect(f.sent).toHaveLength(0);
    const plain = await call("/llm/complete", { token: a.token, body: { purpose: "autofill", prompt: "hi", max_tokens: 50 } });
    expect(plain.status).toBe(200);
    expect(plain.data.image).toBeUndefined();
    expect(f.sent[0]!.body.messages[0].content).toBe("hi");
  });

  it("has a daily count per account", async () => {
    const a = await newAccount();
    stubAnthropic(okReply("x"));
    const e = { IMAGE_DAILY: "2" };
    expect((await look(a.token, {}, e)).status).toBe(200);
    expect((await look(a.token, {}, e)).status).toBe(200);
    const over = await look(a.token, {}, e);
    expect(over.status).toBe(429);
    expect(over.data).toMatchObject({ reason: "image_daily_limit" });
    expect(String((over.data as { error?: string }).error)).not.toMatch(/limit|day|tomorrow|\d/i);
  });

  it("follows Autofill's plan rule: a preview account is refused before anything is counted", async () => {
    const a = await previewAccount();
    const f = stubAnthropic(okReply("x"));
    const r = await look(a.token);
    expect(r.status).toBe(402);
    expect(f.sent).toHaveLength(0);
  });
});
