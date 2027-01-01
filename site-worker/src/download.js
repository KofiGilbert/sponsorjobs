// sponsorjobs.ai/get/<file>: the download buttons (2026-12-26). The page used to ask GitHub's API for
// the file from the visitor's own browser, and until it answered (or when GitHub refused: 60 questions
// an hour for everybody on one connection) a click opened the GitHub release page instead of
// downloading. Now the button is a fixed address of ours, and this finds the newest version's file.
//
// The version comes from where github.com/<repo>/releases/latest redirects. GitHub sometimes refuses
// that question (429), because Cloudflare's addresses are shared with other sites: measured 2027-01-01,
// about a quarter of the asks, while asks about a release's own file were never refused. So a refusal
// is answered by looking for the next version's file instead. A version is used only once its file is
// really there (a release can show up minutes before its files), remembered for five minutes, and the
// last good one is kept for a month, so a bad moment at GitHub still downloads the app. FALLBACK is
// only for a start with nothing remembered.
const RELEASES = "https://github.com/KofiGilbert/sponsorjobs/releases";
const FALLBACK = "0.1.17";
const FRESH_MS = 5 * 60 * 1000;
export const FILES = {
  "win-x64": (v) => `SponsorJobs-Setup-${v}.exe`,
  "mac-arm64": (v) => `SponsorJobs-${v}-arm64.dmg`,
  "mac-x64": (v) => `SponsorJobs-${v}-x64.dmg`,
  "linux-deb": (v) => `SponsorJobs-${v}-amd64.deb`,
  "linux-appimage": (v) => `SponsorJobs-${v}-x86_64.AppImage`,
};
const fileUrl = (key, v) => `${RELEASES}/download/v${v}/${FILES[key](v)}`;
const ask = (url) => fetch(url, { method: "HEAD", redirect: "manual", headers: { "User-Agent": "sponsorjobs.ai" }, signal: AbortSignal.timeout(4000) });

const has = async (key, v) => [200, 302].includes((await ask(fileUrl(key, v))).status);
const after = (v) => { const [a, b, c] = v.split(".").map(Number); return [`${a + 1}.0.0`, `${a}.${b + 1}.0`, `${a}.${b}.${c + 1}`]; };

// The newest version that has this file, or "" when GitHub can't say. `from` is the last one known.
async function newest(key, from) {
  try {
    const r = await ask(`${RELEASES}/latest`);
    const v = (/\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(r.headers.get("Location") || "") || [])[1];
    if (v) return (await has(key, v)) ? v : "";
    if (r.status !== 429 && r.status !== 403) return "";
    // refused: step from the version known to the next one that has its file, until there is none
    let found = (await has(key, from)) ? from : "";
    for (let i = 0; i < 12; i++) {
      const next = after(found || from), there = await Promise.all(next.map((n) => has(key, n)));
      const at = there.indexOf(true);
      if (at < 0) break;
      found = next[at];
    }
    return found;
  } catch (e) {
    return "";
  }
}

export async function download(request, env, ctx) {
  const url = new URL(request.url);
  const key = url.pathname.slice("/get/".length);
  // anything else under /get/ is a page we don't have
  if (!Object.prototype.hasOwnProperty.call(FILES, key)) return env.ASSETS.fetch(request);
  const store = caches.default, slot = new Request(`${url.origin}/get/.last/${key}`);
  let last = null;
  try { const hit = await store.match(slot); if (hit) last = await hit.json(); } catch (e) { /* asked again */ }
  let v = last && last.v;
  if (!v || Date.now() - last.at > FRESH_MS) {
    const now = await newest(key, v || FALLBACK);
    if (now) {
      v = now;
      const keep = new Response(JSON.stringify({ v, at: Date.now() }), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=2592000" } });
      ctx.waitUntil(store.put(slot, keep).catch(() => {}));
    }
  }
  return new Response(null, { status: 302, headers: { Location: fileUrl(key, v || FALLBACK), "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
