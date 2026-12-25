// One picture next to a /llm/complete prompt (2026-12-24, Maud's eyes: shell-electron/eyes.js,
// autoapply/eyes.py). The app sends it only for Autofill's look at ONE stubborn form box: a PNG of
// that box, never the page, never stored. Checked before anything is metered or sent:
//   * only for the "autofill" purpose, only with a plain prompt (no message history, no tools);
//   * a base64 PNG (its header read here), at most IMAGE_MAX_CHARS and IMAGE_MAX_SIDE a side;
//   * at most IMAGE_DAILY pictures per account per day (limit_counts, no new table);
//   * its input tokens are estimated up front (width x height / 750, the model's own rule) so the
//     hold covers what the picture costs.
// The log line has counts only (the picture's size), never its pixels.

import { intVar } from "./env";
import { takeDaily } from "./limits";
import { BadRequest } from "./tools";

export const IMAGE_PURPOSES = new Set(["autofill"]);
export const IMAGE_MAX_CHARS = 1_500_000;
export const IMAGE_MAX_SIDE = 1600;
export const IMAGE_DAILY = 600;

export interface CheckedImage { media_type: "image/png"; data: string; width: number; height: number; tokens: number }

// the PNG's first 24 bytes (its signature and the IHDR width and height): 32 base64 characters
function head24(s: string): Uint8Array {
  const bin = atob(s.slice(0, 32));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** null when the body carries no picture; else the checked picture. Throws BadRequest for a bad one. */
export function checkImage(v: unknown, o: { purpose: string; messages: boolean; tools: boolean }): CheckedImage | null {
  if (v === undefined || v === null) return null;
  if (!IMAGE_PURPOSES.has(o.purpose)) throw new BadRequest("a picture is read only for Autofill");
  if (o.messages || o.tools) throw new BadRequest("a picture goes with a plain prompt only");
  const img = v as Record<string, unknown>;
  if (!img || typeof img !== "object" || img.media_type !== "image/png" || typeof img.data !== "string") {
    throw new BadRequest("a picture must be a base64 PNG");
  }
  const data = img.data;
  if (data.length > IMAGE_MAX_CHARS) throw new BadRequest("the picture is too big");
  if (!/^[A-Za-z0-9+/]+=*$/.test(data) || !data.startsWith("iVBORw0KGgo")) throw new BadRequest("a picture must be a base64 PNG");
  let head: Uint8Array;
  try { head = head24(data); } catch { throw new BadRequest("a picture must be a base64 PNG"); }
  if (head.length < 24) throw new BadRequest("a picture must be a base64 PNG");
  const u32 = (i: number) => new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(i);
  const width = u32(16), height = u32(20);
  if (!width || !height || width > IMAGE_MAX_SIDE || height > IMAGE_MAX_SIDE) throw new BadRequest("the picture is too big");
  return { media_type: "image/png", data, width, height, tokens: Math.ceil((width * height) / 750) };
}

/** The daily count of pictures for an account: null when it may go on, else the refusal. */
export async function takeImage(db: D1Database, env: { IMAGE_DAILY?: string }, user: string, now: number, img: CheckedImage):
    Promise<{ status: number; body: Record<string, unknown> } | null> {
  const cap = intVar(env.IMAGE_DAILY, IMAGE_DAILY);
  if (!(await takeDaily(db, `img:${user}`, now, cap, 1))) {
    return { status: 429, body: { error: "Autofill has looked at as many boxes as one day allows; try again tomorrow", reason: "image_daily_limit" } };
  }
  console.log(JSON.stringify({ ev: "llm_image", width: img.width, height: img.height, tokens: img.tokens }));
  return null;
}
