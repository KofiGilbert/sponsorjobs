"""Interview round cards: on hover a line traces the drawing once, in ink (Kofi, 2026-12-18)."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_each_card_has_a_base_and_a_drawn_copy():
    h = (ROOT / "ui/templates/index.html").read_text()
    assert h.count('<g class="art-base">') == 2 and h.count('<g class="art-draw">') == 2
    assert h.count('pathLength="1"') >= 7


def test_draw_is_ink_once_and_respects_reduced_motion():
    css = (ROOT / "ui/static/styles.css").read_text()
    assert "@keyframes art-draw" in css and "animation: art-draw .6s" in css
    block = css[css.index(".prep-tile-art .art-draw {"):css.index("@keyframes art-dot")]
    assert "#1E5BFF" not in block and "var(--accent" not in block
    assert "prefers-reduced-motion: reduce" in css[css.index("@keyframes art-dot"):][:400]
