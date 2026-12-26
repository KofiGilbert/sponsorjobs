// The message history a /llm/complete body may carry, checked before anything is metered or sent
// (security batch 2, 2026-12-22). The app only ever sends content as a string, or as blocks of
// three kinds (llm/agent_protocol.py, llm/broker_client.py): "text", "tool_use" and "tool_result"
// (whose own content is a string or text blocks). Anything else is refused with a 400, above all
// "image" and "document" blocks: one with a URL or file source is fetched and billed upstream as
// thousands of input tokens while it is only a few dozen characters here, so it would get past the
// size limits and the up-front token hold. Each block is rebuilt from the fields the app uses, so a
// stray field (a `source`, `citations`) never reaches the model either.
//
// estimateTokens is the up-front input estimate the holds are made from: about 4 characters a
// token for ASCII, but a token for every other character (2 for one outside the BMP, such as an
// emoji), because Chinese, Japanese, Korean and most non-Latin scripts cost about one token a
// character, and the old characters / 4 let such a prompt spend about four times its hold.

import { BadRequest, cacheControl, type CacheControl } from "./tools";

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

type Block =
  | { type: "text"; text: string; cache_control?: CacheControl }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown>; cache_control?: CacheControl }
  | { type: "tool_result"; tool_use_id: string; content?: string | Array<{ type: "text"; text: string }>;
      is_error?: boolean; cache_control?: CacheControl };

export interface Message { role: "user" | "assistant"; content: string | Block[] }

function withCache<T extends Record<string, unknown>>(out: T, v: unknown): T {
  const cc = cacheControl(v);
  return cc ? { ...out, cache_control: cc } : out;
}

function textBlock(b: Record<string, unknown>): { type: "text"; text: string } {
  if (typeof b.text !== "string") throw new BadRequest("a text block needs text");
  return { type: "text", text: b.text };
}

function block(b: unknown): Block {
  if (!isObj(b)) throw new BadRequest("each content block must be an object");
  if (b.type === "text") return withCache(textBlock(b), b.cache_control);
  if (b.type === "tool_use") {
    if (typeof b.id !== "string" || typeof b.name !== "string" || !isObj(b.input)) {
      throw new BadRequest("a tool_use block needs an id, a name and an input object");
    }
    return withCache({ type: "tool_use" as const, id: b.id, name: b.name, input: b.input }, b.cache_control);
  }
  if (b.type === "tool_result") {
    if (typeof b.tool_use_id !== "string") throw new BadRequest("a tool_result block needs a tool_use_id");
    const out: Extract<Block, { type: "tool_result" }> = { type: "tool_result", tool_use_id: b.tool_use_id };
    if (typeof b.content === "string") out.content = b.content;
    else if (Array.isArray(b.content)) {
      out.content = b.content.map((x) => {
        if (!isObj(x) || x.type !== "text") throw new BadRequest("a tool_result may hold only text");
        return textBlock(x);
      });
    } else if (b.content !== undefined && b.content !== null) {
      throw new BadRequest("a tool_result's content must be text");
    }
    if (typeof b.is_error === "boolean") out.is_error = b.is_error;
    return withCache(out, b.cache_control);
  }
  throw new BadRequest("only text, tool_use and tool_result content blocks are allowed");
}

/** Check and clean body.messages: null when there are none (the caller sends `prompt` instead).
 * Throws BadRequest for anything the app never sends. */
export function checkMessages(v: unknown): Message[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) throw new BadRequest("messages must be a list");
  return v.map((m) => {
    if (!isObj(m) || (m.role !== "user" && m.role !== "assistant")) {
      throw new BadRequest("each message needs a role of user or assistant");
    }
    if (typeof m.content === "string") return { role: m.role, content: m.content };
    if (!Array.isArray(m.content)) throw new BadRequest("a message's content must be text or a list of blocks");
    return { role: m.role, content: m.content.map(block) };
  });
}

/** The up-front input token estimate for some text, never much under what the model will count.
 * Checked against real counts in test/ai_spend.test.ts: normal English, resumes and LaTeX come out
 * at 1.1 to 1.2 times the real count, digits and symbols at the real count or above.
 *   a word           1, plus 0.1 per letter past the 4th and 0.6 past the 12th (no real word is that long)
 *   capitals         1, plus 0.6 per letter past the first
 *   digit, symbol    1 each; the same symbol, new line or space again 0.5; a single space is free
 *   other characters 1 each, 2 outside the BMP
 * and never less than a quarter token per character. Fractional; sum, then round. */
export function estimateTokens(s: string): number {
  let n = 0;
  let kind = "", letters = 0, prev = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 97 && c <= 122) {                              // a-z: goes on from a-z or one capital
      letters = kind === "a" || (kind === "A" && letters === 1) ? letters + 1 : 1;
      kind = "a";
      n += letters === 1 ? 1 : letters > 12 ? 0.6 : letters > 4 ? 0.1 : 0;
    } else if (c >= 65 && c <= 90) {                        // A-Z
      letters = kind === "A" ? letters + 1 : 1;
      kind = "A";
      n += letters === 1 ? 1 : 0.6;
    } else {
      kind = "";
      if (c >= 0xd800 && c <= 0xdbff) { n += 2; i++; }      // a surrogate pair: one character
      else if (c >= 0x80 || c < 9 || (c > 13 && c < 32) || c === 127 || (c >= 48 && c <= 57)) n += 1;
      else if (c === prev) n += 0.5;
      else if (c !== 32) n += 1;
    }
    prev = c;
  }
  return Math.max(n, s.length / 4);
}

/** What the messages add to the estimate: every block counted as its JSON, as before. */
export function messagesTokens(messages: Message[] | null): number {
  let n = 0;
  for (const m of messages ?? []) n += estimateTokens(typeof m.content === "string" ? m.content : JSON.stringify(m.content));
  return n;
}

/** The characters the messages add, for the help route's size limit. */
export function messagesChars(messages: Message[] | null): number {
  let n = 0;
  for (const m of messages ?? []) n += typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length;
  return n;
}
