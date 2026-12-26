// Runs first for every /img/* and /get/* request (run_worker_first in wrangler.jsonc); every other
// file is served by the assets layer as before.
//
// 0. /get/<file> sends the browser straight to the newest installer (2026-12-26, download.js).
// 1. Byte ranges for the site's videos (2026-12-21). Workers static assets answer every request with
//    the whole file (200, no Accept-Ranges), but Safari will not play a video without 206 replies and
//    no browser can seek into one. /img/*.mp4 is sliced here.
// 2. Only real files are cached for a year. site/_headers gives /img/* "immutable" for a year, and
//    that would also stick to a 404 (a picture fetched mid-deploy could stay broken in a browser for
//    a year). Any reply that is not 200, 206 or 304 goes out with Cache-Control: no-store.
import { download } from "./download.js";

const SAME_AS_HEADERS_FILE = {
  "Cache-Control": "public, max-age=31536000, immutable",   // /img/* in site/_headers
  "X-Content-Type-Options": "nosniff",
};
const CACHEABLE = new Set([200, 206, 304]);

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname.startsWith("/get/")) return download(request, env, ctx);
    const video = new URL(request.url).pathname.toLowerCase().endsWith(".mp4");
    const asset = await env.ASSETS.fetch(video
      ? new Request(request.url, { method: "GET", headers: stripRange(request.headers) })
      : request);
    if (!CACHEABLE.has(asset.status)) {
      const headers = new Headers(asset.headers);
      headers.set("Cache-Control", "no-store");
      return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
    }
    if (asset.status !== 200 || (request.method !== "GET" && request.method !== "HEAD")) return asset;
    const headers = new Headers(asset.headers);
    for (const [k, v] of Object.entries(SAME_AS_HEADERS_FILE)) headers.set(k, v);
    if (!video) return new Response(request.method === "HEAD" ? null : asset.body, { status: 200, headers });

    headers.set("Accept-Ranges", "bytes");
    const range = request.headers.get("Range");
    if (!range) return new Response(request.method === "HEAD" ? null : asset.body, { status: 200, headers });

    const buf = await asset.arrayBuffer();
    const size = buf.byteLength;
    const span = parseRange(range, size);
    if (!span) {
      headers.set("Content-Range", `bytes */${size}`);
      headers.delete("Content-Length");
      return new Response(null, { status: 416, headers });
    }
    const [start, end] = span;
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(request.method === "HEAD" ? null : buf.slice(start, end + 1), { status: 206, headers });
  },
};

function stripRange(h) {
  const out = new Headers(h);
  out.delete("Range"); out.delete("If-Range");
  return out;
}

// One range only ("bytes=a-b", "bytes=a-", "bytes=-n"); anything else is unsatisfiable.
export function parseRange(value, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(value).trim());
  if (!m || (m[1] === "" && m[2] === "") || size === 0) return null;
  let start, end;
  if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (!(start <= end) || start >= size) return null;
  return [start, end];
}
