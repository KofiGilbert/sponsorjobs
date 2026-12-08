"""Apply mode (2026-12-02, the owner): "the job board [should] cover the whole app screen when the
user clicks Apply rather than keep the chat screen on the left side and the application window on
the right, such that we can keep the orb on the application screen".

The rules and the pane's geometry run under node (tests/js/test_apply_mode.js, with the real
pane_view.js). The wiring in the page is pinned here: every Apply path enters Apply mode, Back is a
named back link that returns to the split, the Resume drawer insets the native pane, Escape only
closes the drawer, the Orb docks to the visible site and its pick-up lands back in Apply mode.
Everything here is made up."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")


def _fn(name: str, size: int = 4000) -> str:
    i = APP.index(name)
    return APP[i:i + size]


def test_rules_and_geometry_under_node():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_apply_mode.js")],
                         capture_output=True, text=True)
    assert out.returncode == 0, out.stderr or out.stdout
    assert "ok 10 apply mode checks" in out.stdout


def test_every_apply_path_enters_apply_mode():
    # the resume chat's Apply, the Tracker's Apply and the Orb's Apply all run aaFill
    assert "await aaFill(r.record_id, { item: r.item" in _fn("async function builderApply(url)", 2400)
    assert "await aaFill(id, { item });" in _fn("async function orbApplyRecord(id)", 600)
    body = _fn("async function aaFill(id, opts)", 4200)
    i = body.index("Panel.enterApply({ origin: view, sid: ctx.sid })")
    assert "if (!here && window.Panel && Panel.enterApply)" in body[:i]
    # before the fill starts (the agent's run and the one-page fill alike)
    assert i < body.index("if (AA_HAS_AGENT() && !here) {") < body.index("await applyInPane(")
    # Autofill on the page already open ("here") enters it from bbFillHere (fillFullWidth)
    assert "if (!here && window.Panel" in body


def test_apply_mode_gives_the_pane_the_whole_content_area():
    rule = re.search(r"body\.apply-mode\.panel-open \.side-panel \{([^}]*)\}", CSS).group(1)
    for want in ("left: 104px", "right: 0", "width: auto", "max-width: none"):
        assert want in rule, want
    # the split's chrome steps aside: one bar, no tabs, no close, no grip, no right rail
    assert re.search(r"body\.apply-mode\.panel-open \.panel-rail,\s*body\.apply-mode\.panel-open \.sp-head,\s*"
                     r"body\.apply-mode\.panel-open \.sp-resize \{ display: none; \}", CSS)
    # the page underneath is not re-laid out (Back finds the chat where it was), only made inert
    assert "body.apply-mode .app" not in CSS
    assert "if (amMain) amMain.inert = am.on;" in APP


def test_the_drawer_insets_the_native_pane():
    body = _fn("function paneRectNow()", 700)
    # from the drawer's laid-out width, never its rect mid slide-in (at 76% zoom that left the pane
    # 18 points over the drawer)
    assert "AM.paneRect(rect, { x: r.x + r.width - amDrawer.offsetWidth" in body
    assert "getBoundingClientRect()" not in body[body.index("if (am.drawer"):]
    assert "const rect = paneRectNow();" in _fn("function sendBounds()", 500)
    # never a modal: aria-modal would hide the pane altogether (overlayOpen) and the Orb with it
    drawer = HTML[HTML.index('id="amDrawer"') - 60:HTML.index('id="amDrawerPdf"')]
    assert 'role="dialog"' in drawer and "aria-modal" not in drawer


def test_back_is_a_named_back_link_that_returns_to_the_split():
    assert 'id="bbLeave"' in HTML and "&#10005;" not in HTML[HTML.index('id="bbLeave"'):HTML.index('id="bbBack"')]
    assert 'amLeave.addEventListener("click", () => amSet({ type: "back" }))' in APP
    # (2026-12-08, the owner: no side by side) Back, or another page opened, closes the Browser with
    # Apply mode, so the site is never left beside the page
    body = _fn("function amSet(ev)", 2000)
    assert 'ev.type !== "view" && AM) AM.remember(amStore, was.sid, false)' in body
    assert '(ev.type === "back" || ev.type === "view")' in body and 'tab === "browser") close();' in body


def test_the_browser_never_opens_beside_a_page():
    # opening the Browser by any route (the rail, a link, Autofill this page) is Apply mode
    for name in ("function open(name)", "function setTab(name)"):
        assert "amFull();" in _fn(name, 700), name
    full = _fn("function amFull()", 500)
    assert 'tab === "browser"' in full and 'amSet({ type: "enter", origin' in full
    assert "fillFullWidth();" in _fn("async function bbFillHere(o)", 600)
    assert "Panel.enterApply({ origin: view, sid: ctx.sid })" in _fn("function fillFullWidth()", 500)


def test_escape_only_closes_the_drawer():
    i = APP.index('if (e.key !== "Escape" || !am.drawer) return;')
    assert 'amSet({ type: "escape" })' in APP[i:i + 200]
    assert "}, true);" in APP[i:i + 200]          # capture: nothing behind it reacts


def test_click_outside_closes_the_drawer_on_the_bar_and_on_the_site():
    i = APP.index('document.addEventListener("pointerdown", (e) => {\n      if (!am.drawer) return;')
    assert "amDrawer.contains(t) || amResBtn.contains(t)" in APP[i:i + 300]
    j = APP.index('window.addEventListener("blur", () => {\n      if (!am.drawer) return;')
    blur = APP[j:j + 500]
    assert "shell.isFocused" in blur and "amDrawer.contains(document.activeElement)" in blur


def test_the_orb_docks_to_the_visible_site_and_picks_up_in_apply_mode():
    send = _fn("function orbSend()", 2400)
    assert "window.Panel.paneRect ? window.Panel.paneRect()" in send
    assert 'applyOn ? [".toast"] : ["#composer", ".toast"]' in _fn("function orbSend()", 5000)
    back = _fn("async function orbBackToApplication()", 1200)
    assert back.index("Panel.applyOn()) return true;") < back.index("getState")
    assert "Panel.applyWasOn(sid)) Panel.enterApply({ origin: \"builder\", sid })" in back


def test_the_split_can_go_full_again_and_a_view_change_returns_to_it():
    assert 'id="bbExpand"' in HTML
    assert 'amExpand.addEventListener("click", () => enterApply({ origin: amView() }))' in APP
    assert "if (window.Panel && Panel.viewShown) Panel.viewShown(name);" in _fn("function showView(name)", 900)


def test_strings_exist_in_every_language():
    keys = set(re.findall(r'applyMode\.[A-Za-z]+', HTML + (ROOT / "ui/static/apply_mode.js").read_text()))
    assert len(keys) >= 10
    for p in sorted((ROOT / "ui/static/locales").glob("*.json")):
        d = json.loads(p.read_text(encoding="utf-8"))
        missing = keys - set(d)
        assert not missing, (p.name, missing)


def test_the_script_loads_before_app_js():
    assert HTML.index("apply_mode.js") < HTML.index("filename='app.js'")
