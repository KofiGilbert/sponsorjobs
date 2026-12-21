"""The site's videos answer byte ranges (Safari needs 206 to play; every browser needs it to seek).

Workers static assets always reply 200 with the whole file, so site-worker/src/index.js runs for
/img/*.mp4 only and slices the asset. These tests run that Worker in node with a fake ASSETS binding.
"""
import json, re, shutil, subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "site-worker" / "src" / "index.js"

SCRIPT = r"""
const mod = await import(process.argv[1]);
const body = new Uint8Array(1000).map((_, i) => i % 256);
const env = { ASSETS: { fetch: async (req) => {
  if (req.headers.get("Range")) throw new Error("Range must not reach the assets layer");
  return new Response(body, { status: 200, headers: { "Content-Type": "video/mp4" } });
} } };
const go = async (h, method = "GET") => {
  const r = await mod.default.fetch(new Request("https://sponsorjobs.ai/img/x.mp4", { method, headers: h }), env);
  const b = method === "HEAD" ? new Uint8Array() : new Uint8Array(await r.arrayBuffer());
  return { s: r.status, cr: r.headers.get("Content-Range"), cl: r.headers.get("Content-Length"),
           ar: r.headers.get("Accept-Ranges"), cc: r.headers.get("Cache-Control"), n: b.length, first: b[0] };
};
console.log(JSON.stringify({
  full: await go({}), mid: await go({ Range: "bytes=10-19" }), open: await go({ Range: "bytes=990-" }),
  suffix: await go({ Range: "bytes=-5" }), past: await go({ Range: "bytes=5000-" }), junk: await go({ Range: "pages=1" }),
  head: await go({ Range: "bytes=0-9" }, "HEAD"),
}));
"""


@pytest.mark.skipif(not shutil.which("node"), reason="node not installed")
def test_worker_slices_ranges():
    out = subprocess.run(["node", "--input-type=module", "-e", SCRIPT, WORKER.as_uri()],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    r = json.loads(out.stdout.strip().splitlines()[-1])
    assert r["full"]["s"] == 200 and r["full"]["n"] == 1000 and r["full"]["ar"] == "bytes"
    assert r["full"]["cc"] == "public, max-age=31536000, immutable"
    assert r["mid"] == {**r["mid"], "s": 206, "cr": "bytes 10-19/1000", "cl": "10", "n": 10, "first": 10}
    assert r["open"]["s"] == 206 and r["open"]["cr"] == "bytes 990-999/1000" and r["open"]["n"] == 10
    assert r["suffix"]["s"] == 206 and r["suffix"]["cr"] == "bytes 995-999/1000" and r["suffix"]["n"] == 5
    assert r["past"]["s"] == 416 and r["past"]["cr"] == "bytes */1000"
    assert r["junk"]["s"] == 416
    assert r["head"]["s"] == 206 and r["head"]["n"] == 0


def test_worker_runs_only_for_videos():
    cfg = (ROOT / "site-worker" / "wrangler.jsonc").read_text()
    cfg = re.sub(r"^\s*//.*$", "", cfg, flags=re.M)
    data = json.loads(cfg)
    assert data["main"] == "src/index.js"
    assert data["assets"]["binding"] == "ASSETS"
    assert data["assets"]["run_worker_first"] == ["/img/*.mp4"]
    for v in (ROOT / "site" / "index.html").read_text().split('src="')[1:]:
        if ".mp4" in v.split('"')[0]:
            assert v.startswith("img/") or v.startswith("/img/"), v.split('"')[0]
