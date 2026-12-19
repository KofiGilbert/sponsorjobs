"""A logo that fills its tile edge to edge must not show a light rim in dark mode (Kofi,
2026-12-18: Gap's navy logo had a white edge). Once a logo paints, the tile hides the pastel
monogram underneath and takes the logo's own edge colour; the Tracker head keeps its framed
white tile."""
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text()
CSS = (ROOT / "ui/static/styles.css").read_text()


def _rule(sel):
    i = CSS.index("\n" + sel + " {")
    return CSS[i:CSS.index("}", i)]


def test_loaded_logo_settles_its_tile():
    load = JS[JS.index('document.addEventListener("load"'):]
    load = load[:load.index("}, true);")]
    assert 'classList.contains("av-img")' in load and "logoSettle(t)" in load
    settle = JS[JS.index("function logoSettle(img)"):]
    settle = settle[:settle.index("\n  }\n")]
    assert '"--logo-bg"' in settle and 'classList.add("has-logo")' in settle


def test_edge_colour_ignores_corners_and_falls_back_to_white():
    edge = JS[JS.index("function logoEdge(img)"):JS.index("function logoSettle(img)")]
    assert "i = 3; i < n - 3" in edge                  # rounded logo corners are not read
    assert edge.count('return "#fff"') >= 2            # clear or busy edges keep the white tile
    assert "getImageData" in edge and "catch" in edge   # a failed read never breaks the board


def test_css_hides_the_monogram_and_paints_the_edge():
    assert "background: var(--logo-bg, #fff)" in _rule(".av-img")
    assert "background: var(--logo-bg, #fff)" in _rule(".fr-logo.has-logo")
    assert "visibility: hidden" in _rule(".fr-logo.has-logo .av-none")
    assert "background: #fff" in _rule(".tc-head .fr-logo.has-logo")
