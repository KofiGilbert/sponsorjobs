// Files attached in Maud's chat reach the model as text the app wraps as DATA (2026-12-17,
// intake/doc_safety.py as_data): `<sj-document id="...">` ... `</sj-document>`. The app has already
// read the file on the person's computer, taken out hidden text and instruction lines, and masked
// private numbers; the file itself never comes here and nothing about it is stored.
//
// What this side enforces for every /llm/complete call that carries one, whatever the app sends:
//   * at most DOC_MAX_CHARS characters of document text in one request (413 document_too_long);
//   * at most DOC_DAILY_CHARS characters of document text per account per day (429
//     document_daily_limit), counted in limit_counts (migrations/0025_limits.sql; no new table);
//   * no tools in the same call (400): a document turn can only ever be read, never act;
//   * never on Maud's free help answers (400).
// The log line has counts only: how many documents, how many characters, the purpose. Never text.

import { intVar } from "./env";
import { takeDaily } from "./limits";

export const DOC_OPEN = "<sj-document";
export const DOC_CLOSE = "</sj-document>";
export const DOC_MAX_CHARS = 60_000;
export const DOC_DAILY_CHARS = 1_500_000;

export interface DocCount { docs: number; chars: number }

/** Every string in a request's prompt, system and messages (string content or text blocks). */
function texts(b: Record<string, unknown>): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) for (const x of v) push(x);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.text === "string") out.push(o.text);
      if ("content" in o) push(o.content);
    }
  };
  push(b.prompt);
  push(b.system);
  push(b.messages);
  return out;
}

/** How many documents a request carries and how many characters of document text. An open
 * marker with no close counts to the end of its string (a cut-off wrapper is still a document). */
export function countDocuments(b: Record<string, unknown>): DocCount {
  let docs = 0;
  let chars = 0;
  for (const s of texts(b)) {
    let at = 0;
    for (;;) {
      const i = s.indexOf(DOC_OPEN, at);
      if (i < 0) break;
      const j = s.indexOf(DOC_CLOSE, i);
      const end = j < 0 ? s.length : j;
      docs += 1;
      chars += end - i;
      at = j < 0 ? s.length : j + DOC_CLOSE.length;
    }
  }
  return { docs, chars };
}

/** null when the call may go on; else the refusal to send. */
export async function checkDocuments(db: D1Database, env: { DOC_MAX_CHARS?: string; DOC_DAILY_CHARS?: string },
                                     user: string, now: number, b: Record<string, unknown>,
                                     o: { help: boolean; tools: boolean; purpose: string }):
    Promise<{ status: number; body: Record<string, unknown> } | null> {
  const d = countDocuments(b);
  if (!d.docs) return null;
  if (o.help) return { status: 400, body: { error: "help answers do not read documents", reason: "document_not_allowed" } };
  if (o.tools) return { status: 400, body: { error: "a document is read without tools", reason: "document_with_tools" } };
  const max = intVar(env.DOC_MAX_CHARS, DOC_MAX_CHARS);
  if (d.chars > max) {
    return { status: 413, body: { error: "that document is too long to read at once", reason: "document_too_long", limit: max } };
  }
  const daily = intVar(env.DOC_DAILY_CHARS, DOC_DAILY_CHARS);
  if (!(await takeDaily(db, `doc:${user}`, now, daily, d.chars))) {
    return { status: 429, body: { error: "you have read as many documents as one day allows; try again tomorrow",
                                  reason: "document_daily_limit" } };
  }
  console.log(JSON.stringify({ ev: "llm_document", docs: d.docs, chars: d.chars, purpose: o.purpose || "none" }));
  return null;
}
