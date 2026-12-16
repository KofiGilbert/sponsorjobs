"""The shared slide-in sheet (2026-12-16, ui/static/slide_sheet.js).

Kofi: the Tracker drawer "just appears" instead of sliding, and narrow job panes need a button
that slides the At a glance column in. The Tracker panel only flipped `hidden` (no transform, no
transition), so it showed in one frame. Now the Tracker panel, the Applications drawer and the
job pane's At a glance sheet all go through one helper that unhides, then adds `.is-in` two frames
later so the transition plays, and hides only once the slide has ended.
"""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "ui" / "static"
CSS = (STATIC / "styles.css").read_text(encoding="utf-8")
APP = (STATIC / "app.js").read_text(encoding="utf-8")
PANE = (STATIC / "job_pane.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")


def _rule(selector: str) -> str:
    """The body of the first top-level CSS rule whose selector is exactly `selector`."""
    m = re.search(r"(?m)^" + re.escape(selector) + r"\s*\{([^}]*)\}", CSS)
    assert m, selector
    return m.group(1)


def _fn(name: str) -> str:
    i = APP.index(f"function {name}(")
    return APP[i:APP.index("\n  }\n", i)]


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_slide_sheet_js():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_slide_sheet.js")], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr


def test_loaded_before_its_users():
    i = HTML.index("filename='slide_sheet.js'")
    assert i < HTML.index("filename='job_pane.js'") < HTML.index("filename='app.js'")


def test_tracker_panel_slides():
    panel = _rule(".trk-panel")
    assert "translateX(100%)" in panel and "transition: transform" in panel
    assert "transform: none" in _rule(".trk-panel.is-in")
    assert "opacity: 0" in _rule(".trk-scrim") and "transition: opacity" in _rule(".trk-scrim")
    opener, closer = _fn("openTrackerPanel"), _fn("closeTrackerPanel")
    assert "SJSlide.slide(panel, scrim, true)" in opener
    assert "SJSlide.slide(panel, scrim, false" in closer
    # the old one-frame toggles are gone: nothing unhides or hides the panel by hand
    assert "panel.hidden = false" not in opener and "panel.hidden = true" not in closer
    # focusing the main button must not scroll the panel into place mid-slide
    assert 'focus({ preventScroll: true })' in opener


def test_applications_drawer_shares_it():
    assert "SJSlide.slide(dr, sc, open)" in _fn("aaSheet")


def test_glance_sheet_on_folded_panes_only():
    # the sheet slides from the pane's right edge and cross-fades under reduced motion
    assert "translateX(100%)" in _rule(".pz-sheet") and "transform: none" in _rule(".pz-sheet.is-in")
    assert "min(320px, 90%)" in _rule(".pz-sheet")
    assert "overflow: hidden" in _rule(".pz-dock-in")      # the waiting sheet never widens the pane
    # say a thing once: skills and benefits no longer repeat under the ad
    assert "pz-nar-bot" not in PANE and "pz-nar-bot" not in CSS
    # Esc, the scrim and the X close it; a new job and a wider pane close it at once
    assert 'e.key === "Escape"' in PANE and 'closest(".pz-scrim")' in PANE and 'data-act="glance-close"' in PANE
    assert "glanceShut(el, true);   // a new job" in PANE and "if (!folded(el)) glanceShut(el, true)" in PANE


def test_glance_edge_tab():
    """Kofi found the header button easy to miss (2026-12-16) and picked a drawer handle: a tab on the
    job pane's outer right edge that opens the sheet and rides on its left edge while it is open."""
    # the header button is gone everywhere
    for src in (PANE, CSS, HTML, APP):
        assert "pz-glb" not in src and 'data-act="glance"' not in src
    # one real button, outside the clipped list-and-pane box, hidden until the pane folds
    i = HTML.index('id="glanceTab"')
    tag = HTML[HTML.rindex("<button", 0, i):HTML.index(">", i)]
    for attr in ('class="pz-tab"', 'type="button"', 'aria-expanded="false"', 'aria-controls="pzGlance"', 'aria-haspopup="dialog"', "hidden"):
        assert attr in tag, attr
    assert HTML.index('id="feed"') < i < HTML.index("</section>", HTML.index('id="feed"'))
    assert 'data-i18n="jobs.atGlance">At a glance</span>' in HTML
    assert 'id="pzGlance" role="dialog"' in PANE
    assert 'tab: $("#glanceTab")' in APP
    # shown only on a folded pane with a job in it; placed from the measured edges
    assert 'const show = !!el.querySelector(".pz") && folded(el);' in PANE
    # the look: the pane's surface, a strong border open on the pane's side, vertical words
    tab = _rule(".pz-tab")
    for want in ("width: 30px", "background: var(--surface)", "border: 1px solid var(--border-strong)", "border-left-color: transparent",
                 "border-radius: 0 10px 10px 0", "font-size: 12.5px", "font-weight: 600", "transition: transform 340ms var(--ease)"):
        assert want in tab, want
    assert "display: none" in _rule(".pz-tab[hidden]")
    assert "writing-mode: vertical-rl" in _rule(".pz-tab span")
    # open (2026-12-16, Kofi): the tab steps away while the sheet is out, and a press anywhere outside
    # the sheet closes it; the tab fades back after the slide
    open_ = _rule(".pz-tab.is-in")
    assert "opacity: 0" in open_ and "visibility: hidden" in open_ and "pointer-events: none" in open_
    assert "ride: [p.tab]" in PANE and PANE.count("ride: [p.tab]") == 2
    assert 'document.addEventListener("pointerdown", el._gOut, true)' in PANE
    assert "!p.sheet.contains(e.target)" in PANE
    assert PANE.count('document.removeEventListener("pointerdown", el._gOut, true)') == 2
    # reduced motion: same states, no slide
    rm = CSS[CSS.index("@media (prefers-reduced-motion: reduce) {\n  /* Gentler, not dead"):]
    assert ".pz-tab, .pz-tab .pz-ic { transition: none !important; }" in rm[:rm.index("\n}\n")]
    # its label in every language
    import json
    for lang in ("en", "de", "fr", "es", "pt"):
        d = json.loads((STATIC / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        assert d.get("jobs.atGlance"), lang
