"""The resume workspace's Versions and Saved tabs, the ... menu and the zoom, checked statically
(the engine side is tests/test_ws_versions.py; every ws.* word is checked in every language by
tests/test_resume_workspace.py)."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WS_JS = (ROOT / "ui" / "static" / "resume_workspace.js").read_text(encoding="utf-8")
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")


def _tag(el_id: str) -> str:
    return re.search(r'<[^>]*id="%s"[^>]*>' % el_id, INDEX).group(0)


def test_the_more_menu_is_a_real_menu_next_to_download():
    more, menu = _tag("rwMore"), _tag("rwMoreMenu")
    assert 'aria-haspopup="menu"' in more and 'aria-expanded="false"' in more
    assert 'aria-controls="rwMoreMenu"' in more and 'data-i18n-aria="ws.more"' in more
    assert 'role="menu"' in menu and "hidden" in menu
    # Download, then the menu, then Apply (the one primary)
    assert INDEX.index('id="rwDownload"') < INDEX.index('id="rwMore"') < INDEX.index('id="rwApply"')
    # items are menuitems; the arrow keys move, Escape closes and gives focus back, a click
    # outside closes it
    assert 'role="menuitem"' in WS_JS
    assert re.search(r'e\.key === "Escape"\) \{[^}]*toggleMore\(false\); \$\("#rwMore"\)\.focus\(\)', WS_JS)
    assert '"ArrowDown"' in WS_JS and '"ArrowUp"' in WS_JS
    assert 'document.addEventListener("mousedown"' in WS_JS
    # it opens the template picker
    assert re.search(r'k === "template"\)[^\n]*B\(\)\.changeTemplate', WS_JS)
    # names, dates, titles and places are edited on the page itself: the old side-by-side editor
    # is not offered from the workspace, and the template picker's Back returns to the page
    assert "openOldEditor" not in WS_JS and '"ws.names"' not in WS_JS
    assert 'changeTemplate: () => openTemplates("resume")' in APP_JS
    assert 'if (TPL_ORIGIN === "resume" && window.SJWorkspace) window.SJWorkspace.open();' in APP_JS
    assert "Custom mode" not in WS_JS, "Custom mode is a later PR"


def test_the_zoom_steps_and_its_default():
    zoom = _tag("rwZoom")
    assert 'role="group"' in zoom and 'data-i18n-aria="ws.zoom"' in zoom
    # minus, the percent (a click fits the whole page), plus
    assert INDEX.index('id="rwZoomOut"') < INDEX.index('id="rwZoomPct"') < INDEX.index('id="rwZoomIn"')
    assert 'data-i18n-aria="ws.zoomOut"' in INDEX and 'data-i18n-aria="ws.zoomIn"' in INDEX
    assert "const PAGE_W = 816, ZOOMS = [" in WS_JS
    assert '$("#rwZoomPct")?.addEventListener("click", () => setZoom(fitPct("page")))' in WS_JS
    # it starts as large as shows the whole page: never under 100%, never wider than its column
    assert 'W.zoom = Math.min(fitPct("width"), Math.max(100, Math.min(150, fitPct("page"))));' in WS_JS
    # the page is sized from the stage and the page's own shape, and the boxes are placed again
    # after any resize
    assert "pg.h_pt" in WS_JS
    assert "new ResizeObserver(() => { applyZoom(); placeBoxes();" in WS_JS
    # the strip under the page: zoom, the page's status, the legend; zoom is outside the live region
    strip = INDEX[INDEX.index('class="rw-strip"'):INDEX.index('id="rwLegend"')]
    assert strip.index('id="rwZoom"') < strip.index('id="rwMeter"')
    assert ".rw-page { position: relative; width: 816px;" in CSS


def test_versions_use_the_engine_routes():
    for route in ("/api/session/versions", "/api/session/version_restore", "/api/session/version_compare?id="):
        assert route in WS_JS, route
    # only this resume's versions (no other jobs in the editor); Compare and Restore per row
    body = WS_JS[WS_JS.index("function versionsHTML"):WS_JS.index("async function loadVersions")]
    assert "otherJobs" not in body and "data-open-session" not in body
    assert "data-vcompare" in WS_JS and "data-vrestore" in WS_JS and "is-cur" in WS_JS
    # compare marks the lines on the page and has a way back (the button and Escape)
    assert '"is-cmp"' in WS_JS and 'id="rwCmpBack"' in WS_JS and "endCompare()" in WS_JS
    assert ".rw-line.is-cmp .rw-lbox" in CSS


def test_the_saved_tab_better_project_and_upload():
    assert "st.better_project" in WS_JS
    assert '"/api/session/better_keep"' in WS_JS
    assert '"/api/session/action", { token: bp.token, choice: "swap" }' in WS_JS
    assert 'T("ws.notOn"' in WS_JS and 'T("ws.uploadDoc"' in WS_JS and "data-upload" in WS_JS
    # the upload reuses the chat's own file picker and route
    assert 'upload: () => $("#uploadFile")?.click()' in APP_JS
    # what the one-page fit cut comes back through the existing put-back route
    assert '"/api/cv/live/trim/restore"' in WS_JS


def test_hidden_lines_sit_in_not_on_this_resume_above_upload():
    """The lines Hide took off (the line-actions branch) are rows of the same list, before Upload."""
    body = WS_JS[WS_JS.index("  function savedHTML() {"):WS_JS.index("  function savedPane()")]
    assert "W.layout.hidden" in body and "data-unhide" in body
    assert body.index("data-unhide") < body.index("data-upload")
    assert "function savedPane() { return savedHTML(); }" in WS_JS
    # a hide, a move or an unhide asks the Versions list again
    lc = WS_JS[WS_JS.index("async function lineChange("):]
    assert "W.versions = null" in lc[:lc.index("\n  }\n")]
