// sponsorjobs.ai/get/<file>: the download buttons (2026-12-26). The page used to ask GitHub's API for
// the file from the visitor's own browser, and until it answered (or when GitHub refused: 60 questions
// an hour for everybody on one connection) a click opened the GitHub release page instead of
// downloading. Now the button is a fixed address of ours, and this finds the newest version's file.
//
// The version comes from VERSION on the latest-version branch, which the release workflow writes once
// the installers are uploaded. GitHub's text files answer every time; github.com itself refuses some of
// our asks (429) because Cloudflare's addresses are shared, which left the buttons on an old version
// after v0.1.17 (2027-01-01). Where releases/latest redirects is the second way to ask. The answer is
// remembered for five minutes, and the last good one is kept for a month, so a bad moment at GitHub
// still downloads the app. FALLBACK is only for a start with nothing remembered.
const VERSION = "https://raw.githubusercontent.com/KofiGilbert/sponsorjobs/latest-version/VERSION";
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
const ask = (url, method = "HEAD") => fetch(url, { method, redirect: "manual", headers: { "User-Agent": "sponsorjobs.ai" }, signal: AbortSignal.timeout(4000) });

// The newest version that has this file, or "" when GitHub can't say.
async function newest(key) {
  try {
    const r = await ask(VERSION, "GET");
    const v = r.status === 200 ? (await r.text()).trim() : "";
    if (/^\d+\.\d+\.\d+$/.test(v)) return v;
  } catch (e) { /* the second way */ }
  try {
    const to = (await ask(`${RELEASES}/latest`)).headers.get("Location") || "";
    const v = (/\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(to) || [])[1];
    if (!v) return "";
    const s = (await ask(fileUrl(key, v))).status;
    return s === 200 || s === 302 ? v : "";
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
    const now = await newest(key);
    if (now) {
      v = now;
      const keep = new Response(JSON.stringify({ v, at: Date.now() }), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=2592000" } });
      ctx.waitUntil(store.put(slot, keep).catch(() => {}));
    }
  }
  return new Response(null, { status: 302, headers: { Location: fileUrl(key, v || FALLBACK), "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
