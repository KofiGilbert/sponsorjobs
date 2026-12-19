"""A logo that loads but barely shows on its white tile counts as no logo (2026-12-18, the owner).

The check is the app's own logoInkStats (ui/static/app.js), run in node on each fixture laid out
as the tile shows it: 64 px, object-fit cover. Gap, Deloitte and UTOPIA show; Second Avenue's small
pale wordmark does not.
"""
import json
import re
import subprocess
from pathlib import Path

import pytest
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
JS = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
LOGOS = ROOT / "tests/fixtures/logos"


def _tile(path: Path, n: int = 64) -> list:
    im = Image.open(path).convert("RGBA")
    s = max(n / im.width, n / im.height)
    w, h = max(1, round(im.width * s)), max(1, round(im.height * s))
    big = im.resize((w, h), Image.LANCZOS)
    tile = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    tile.paste(big, ((n - w) // 2, (n - h) // 2))
    return list(tile.tobytes())


def _stats(path: Path) -> dict:
    consts = re.search(r"const LOGO_TILE = .*?;\n", JS).group(0)
    fn = re.search(r"  function logoInkStats\(px, n\) \{.*?\n  \}\n", JS, re.S).group(0)
    ok = re.search(r"  const logoInkOk = .*?;\n", JS).group(0)
    src = consts + fn + ok + (
        "const px = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
        "const st = logoInkStats(px, LOGO_TILE); st.ok = logoInkOk(st); console.log(JSON.stringify(st));")
    out = subprocess.run(["node", "-e", src], input=json.dumps(_tile(path)), capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.parametrize("name", ["gap", "deloitte", "utopia"])
def test_a_logo_that_shows_is_kept(name):
    st = _stats(LOGOS / f"{name}.png")
    assert st["ok"], st


def test_a_tiny_pale_logo_counts_as_no_logo():
    st = _stats(LOGOS / "second_avenue.png")
    assert not st["ok"] and st["cover"] < 0.12, st


def test_home_and_the_tour_samples_use_it():
    with_logos = re.search(r"  function withLogos\(rows, want = 12, minPx = 0, sizes = null, again = 0\) \{.*?\n  \}\n", JS, re.S).group(0)
    assert "im.naturalWidth > 0 && Math.min(im.naturalWidth, im.naturalHeight) >= minPx && logoShows(im)" in with_logos
    # a logo the engine was still looking up is asked once more, and the wait grows to match
    assert 'im.src = logoSrc(j) + "&again=1"' in with_logos and "HOME_LOGO_WAIT + (again ? again + 3000 : 0)" in with_logos
    assert "tourPool()" in re.search(r"function trkTourSamplesPrep\(\) \{.*?\n  \}\n", JS, re.S).group(0)
    assert "tourTopJobs(" in re.search(r"function tourPool\(\) \{.*?\n  \}\n", JS, re.S).group(0)
    assert "withLogos(" in re.search(r"async function tourTopJobs\(.*?\n  \}\n", JS, re.S).group(0)
