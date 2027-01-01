"""sponsorjobs.ai/get/<file> sends the browser straight to the newest installer, whatever GitHub's
state (site-worker/src/download.js, 2026-12-26: the button used to open GitHub's release page until
GitHub's API answered). Runs the Worker in node with GitHub and the cache faked."""
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "site-worker" / "src" / "index.js"

SCRIPT = r"""
const mod = await import(process.argv[1]);
const R = "https://github.com/KofiGilbert/sponsorjobs/releases";
const kept = new Map(); let asked = [], gh = {}, jobs = [];
globalThis.caches = { default: { match: async (r) => kept.get(r.url)?.clone(), put: async (r, v) => { kept.set(r.url, v); } } };
globalThis.fetch = async (u, o) => {
  asked.push(u);
  if (gh.down) throw new Error("no answer");
  if (u === "https://raw.githubusercontent.com/KofiGilbert/sponsorjobs/latest-version/VERSION")
    return gh.version ? new Response(gh.version) : new Response("404: Not Found", { status: 404 });
  if (gh.limited) return new Response("", { status: 429 });
  if (u === R + "/latest") return new Response(null, { status: 302, headers: { Location: R + "/tag/" + gh.tag } });
  return new Response(null, { status: gh.files ? 302 : 404 });
};
const env = { ASSETS: { fetch: async () => new Response("not found", { status: 404 }) } };
const get = async (k) => { asked = []; const r = await mod.default.fetch(new Request("https://sponsorjobs.ai/get/" + k), env, { waitUntil: (p) => jobs.push(p) });
  await Promise.all(jobs); return { s: r.status, to: r.headers.get("Location"), cc: r.headers.get("Cache-Control"), asked: asked.length }; };
const out = {}, now = Date.now;
gh = { down: true }; out.first_down = await get("mac-arm64");
gh = { tag: "v2.3.4", files: true };
for (const k of ["win-x64", "mac-arm64", "mac-x64", "linux-deb", "linux-appimage"]) out[k] = await get(k);
out.again = await get("mac-arm64");
Date.now = () => now() + 6 * 60 * 1000;
gh = { limited: true }; out.limited = await get("mac-arm64");
gh = { tag: "v2.3.5", files: false }; out.no_files_yet = await get("mac-arm64");
gh = { tag: "v2.3.5", files: true }; out.newer = await get("mac-arm64");
// the version file answers even while github.com refuses; a file with anything else in it is not used
Date.now = () => now() + 12 * 60 * 1000;
gh = { limited: true, version: "2.3.6\n" }; out.file = await get("linux-deb"); out.file_again = await get("linux-deb");
Date.now = () => now() + 18 * 60 * 1000;
gh = { limited: true, version: "../../evil/2.3.7" }; out.file_bad = await get("linux-deb");
out.other = await get("../../etc"); out.proto = await get("constructor");
console.log(JSON.stringify(out));
"""


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_the_button_goes_straight_to_the_newest_file():
    out = subprocess.run(["node", "--input-type=module", "-e", SCRIPT, WORKER.as_uri()],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    r = json.loads(out.stdout.strip().splitlines()[-1])
    base = "https://github.com/KofiGilbert/sponsorjobs/releases/download/"
    for key, name in {"win-x64": "SponsorJobs-Setup-2.3.4.exe", "mac-arm64": "SponsorJobs-2.3.4-arm64.dmg",
                      "mac-x64": "SponsorJobs-2.3.4-x64.dmg", "linux-deb": "SponsorJobs-2.3.4-amd64.deb",
                      "linux-appimage": "SponsorJobs-2.3.4-x86_64.AppImage"}.items():
        assert r[key]["s"] == 302 and r[key]["to"] == f"{base}v2.3.4/{name}" and r[key]["cc"] == "no-store"
    assert r["again"]["asked"] == 0                                       # remembered
    for bad in ("limited", "no_files_yet"):                               # the last good one still downloads
        assert r[bad]["to"] == f"{base}v2.3.4/SponsorJobs-2.3.4-arm64.dmg", bad
    assert r["newer"]["to"] == f"{base}v2.3.5/SponsorJobs-2.3.5-arm64.dmg"
    for got in ("file", "file_bad"):
        assert r[got]["to"] == f"{base}v2.3.6/SponsorJobs-2.3.6-amd64.deb", got
    assert r["file"]["asked"] == 1 and r["file_again"]["asked"] == 0
    assert re.fullmatch(re.escape(base) + r"v(\d+\.\d+\.\d+)/SponsorJobs-\1-arm64\.dmg", r["first_down"]["to"])
    assert r["other"]["s"] == 404 and r["proto"]["s"] == 404
