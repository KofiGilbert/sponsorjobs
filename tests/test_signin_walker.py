"""The sign-in screen's art panel (2026-12-15, the owner, Rive's login): the walking character on
the left half, the existing card on the right. Decoration only, it plays only while the screen
shows, never under reduced motion, and the panel is gone below 900px wide."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def _screen():
    return INDEX.split('id="signinScreen"', 1)[1].split('<div class="signin-card">', 1)[0]


def test_the_video_ships_and_sits_before_the_card():
    assert (ROOT / "ui" / "static" / "media" / "signin-walker.mp4").stat().st_size > 100_000
    s = _screen()
    assert '<div class="signin-art" aria-hidden="true">' in s
    assert "filename='media/signin-walker.mp4'" in s


def test_the_video_is_decoration_only():
    tag = re.search(r"<video[^>]*>", _screen()).group(0)
    for attr in ("muted", "loop", "playsinline", 'tabindex="-1"'):
        assert attr in tag
    # JS starts it (only while the screen shows, never under reduced motion), so no autoplay; no controls
    assert "autoplay" not in tag and "controls" not in tag


def test_layout_two_halves_and_narrow_fallback():
    assert ".signin-art { display: none; }" in CSS
    block = CSS.split("@media (min-width: 900px) {", 1)[1].split("\n}", 1)[0]
    assert "grid-template-columns: 1fr 1fr" in block
    assert "object-fit: contain; object-position: 50% 100%" in block
    assert "background: #fff" in block


def test_plays_only_while_shown():
    js = APP_JS.split("(function signinWalker() {", 1)[1].split("})();", 1)[0]
    assert 'attributeFilter: ["hidden"]' in js
    assert "prefers-reduced-motion: reduce" in js
    assert "!signinEl.hidden && wide() && !still()" in js
    assert "v.pause()" in js
