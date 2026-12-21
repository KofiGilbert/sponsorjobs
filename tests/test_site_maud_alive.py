"""The footer's Maud comes alive on the website (site/maud-alive.js, 2026-12-21).

The app's idle life (ui/static/orb.js) on every page's footer: rest, eyes on the pointer, a head
scratch now and then, a doze into sleep after a minute without input, awake again on any input.
Never the work clips (board, pen, computer, typing). The end to end run is
tests/js/test_site_maud_alive.js; the checks here guard the files and the wiring.
"""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
MAUD = SITE / "img" / "maud"
JS = (SITE / "maud-alive.js").read_text(encoding="utf-8")
CSS = (SITE / "styles.css").read_text(encoding="utf-8")
CLIPS = ("rest", "scratch", "doze", "sleep", "wake")
LOOKS = ("c", "u", "d", "l", "r", "ul", "ur", "dl", "dr")
WORK = re.compile(r"getwork|putaway|getcomp|putcomp|\btype\.|writ|desk", re.I)
try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


def test_every_clip_in_both_formats_and_every_gaze_still():
    for c in CLIPS:
        webm, mov = (MAUD / f"{c}.webm").read_bytes(), (MAUD / f"{c}.mov").read_bytes()
        assert webm[:4] == b"\x1a\x45\xdf\xa3", f"{c}.webm is Matroska"
        assert b"ALPHA_MODE" in webm, f"{c}.webm keeps its alpha"
        assert b"ftypqt" in mov[:16] and b"hvc1" in mov, f"{c}.mov is HEVC (hvc1) in QuickTime"
    for k in LOOKS:
        assert (MAUD / f"look-{k}.webp").read_bytes()[8:12] == b"WEBP", k


def test_only_idle_clips_ship_or_are_referenced():
    names = {p.stem.split("-")[0] for p in MAUD.iterdir() if not p.name.startswith(".")}
    assert names == set(CLIPS) | {"look"}, names
    assert not WORK.search(JS), "no work clips in the footer"


def test_weight_stays_reasonable():
    kb = lambda pat: sum(p.stat().st_size for p in MAUD.glob(pat)) / 1024   # noqa: E731
    assert kb("*.webm") + kb("*.webp") < 600, "Chrome/Firefox download"
    assert kb("*.mov") + kb("*.webp") < 800, "Safari download"


def test_hevc_first_then_vp9_and_a_still_fallback():
    assert JS.index('".mov"') < JS.index('".webm"'), "the HEVC source comes first (Apple's pattern)"
    assert "'video/mp4; codecs=\"hvc1\"'" in JS and '"video/webm"' in JS
    assert "function toStill" in JS and "alphaWorks" in JS


def test_manners():
    assert "prefers-reduced-motion: reduce" in JS
    assert "@media (prefers-reduced-motion: reduce) { .fm-look.is-on, .fm-look.is-leaving { transition: none; } }" in CSS
    assert JS.count("new IntersectionObserver") == 2 and 'rootMargin: "400px 0px"' in JS
    assert "visibilitychange" in JS and "document.hidden" in JS
    assert 'e.pointerType === "mouse" || e.pointerType === "pen"' in JS, "a finger has no pointer to follow"
    for hook in ("__maudSleepMs", "__maudScratchMs", "__maudIdleLookMs"):
        assert hook in JS
    assert "innerHTML" not in JS and "eval(" not in JS


def test_every_footer_has_the_living_maud():
    footer = (ROOT / "scripts" / "site_partials" / "footer.html").read_text(encoding="utf-8")
    assert '<div class="foot-maud"><img src="img/maud-look-c.webp" width="778" height="740" alt=""' in footer
    assert '<script src="maud-alive.js" defer></script>' in footer
    for page in SITE.glob("*.html"):
        html = page.read_text(encoding="utf-8")
        if "<!-- partial:footer -->" in html:
            assert "maud-alive.js" in html and '<div class="foot-maud">' in html, page.name


def test_media_stays_same_origin():
    headers = (SITE / "_headers").read_text(encoding="utf-8")
    csp = next(line for line in headers.splitlines() if "Content-Security-Policy" in line)
    # images: the site, data: URLs, and the website chat's team photos on the API host (2026-12-21)
    assert "media-src 'self';" in csp and "img-src 'self' data: https://api.sponsorjobs.ai;" in csp
    assert re.search(r'DIR = "/img/maud/"', JS)


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_footer_maud_end_to_end():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_site_maud_alive.js")],
                         capture_output=True, text=True, timeout=240)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
