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
    # the button exists in the header, hidden until the pane folds (under 760px)
    assert 'data-act="glance"' in PANE and 'aria-haspopup="dialog"' in PANE
    assert "display: none" in _rule(".pz-glb")
    folded = CSS[CSS.index("@container pane (max-width: 759px)"):]
    folded = folded[:folded.index("\n}\n")]
    assert ".pz-glb { display: inline-flex; }" in folded
    # the sheet slides from the pane's right edge and cross-fades under reduced motion
    assert "translateX(100%)" in _rule(".pz-sheet") and "transform: none" in _rule(".pz-sheet.is-in")
    assert "min(320px, 90%)" in _rule(".pz-sheet")
    assert "overflow: hidden" in _rule(".pz-dock-in")      # the waiting sheet never widens the pane
    # say a thing once: skills and benefits no longer repeat under the ad
    assert "pz-nar-bot" not in PANE and "pz-nar-bot" not in CSS
    # Esc, the scrim and the X close it; a new job and a wider pane close it at once
    assert 'e.key === "Escape"' in PANE and 'closest(".pz-scrim")' in PANE and 'data-act="glance-close"' in PANE
    assert "glanceShut(el, true);   // a new job" in PANE and "if (!folded(el)) glanceShut(el, true)" in PANE
