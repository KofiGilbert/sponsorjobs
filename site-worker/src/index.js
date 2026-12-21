// Byte ranges for the site's videos (2026-12-21). Workers static assets answer every request with
// the whole file (200, no Accept-Ranges), but Safari will not play a video without 206 replies and
// no browser can seek into one. This Worker runs ONLY for /img/*.mp4 (run_worker_first in
// wrangler.jsonc); every other file is served by the assets layer as before.
const SAME_AS_HEADERS_FILE = {
  "Cache-Control": "public, max-age=31536000, immutable",   // /img/* in site/_headers
  "X-Content-Type-Options": "nosniff",
  "Accept-Ranges": "bytes",
};

export default {
  async fetch(request, env) {
    const asset = await env.ASSETS.fetch(new Request(request.url, { method: "GET", headers: stripRange(request.headers) }));
    if (asset.status !== 200 || (request.method !== "GET" && request.method !== "HEAD")) return asset;
    const headers = new Headers(asset.headers);
    for (const [k, v] of Object.entries(SAME_AS_HEADERS_FILE)) headers.set(k, v);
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
