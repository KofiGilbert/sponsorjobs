"""(2026-12-23, the owner) The tour holds the app: from Maud's hello to Done a new person cannot
click, scroll or type into the app; only the tour's bubble (Start the tour, Back, Next or Done,
Maud's mute button) works. The behaviour runs under node: tests/js/test_tour_lock.js (the pure
parts and the shell's clear layer over the Browser pane, on stand-ins) and
tests/js/tour_lock_browser.js (the real mechanism in headless Chromium with real, trusted clicks and
keys). Here: that both pass, and that the app page, Maud's page and the shell are wired to them."""
import pathlib
import re
import shutil
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
ORB = (ROOT / "ui/static/orb.js").read_text(encoding="utf-8")
LOCK = (ROOT / "ui/static/tour_lock.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")
ORB_CSS = (ROOT / "ui/static/orb.css").read_text(encoding="utf-8")
HTML = (ROOT / "ui/templates/index.html").read_text(encoding="utf-8")
ORB_HTML = (ROOT / "ui/templates/orb.html").read_text(encoding="utf-8")
MAIN = (ROOT / "shell-electron/main.js").read_text(encoding="utf-8")
SHIELD = (ROOT / "shell-electron/tour_shield.js").read_text(encoding="utf-8")
VIEW = (ROOT / "shell-electron/orb_view.js").read_text(encoding="utf-8")
PRELOAD = (ROOT / "shell-electron/preload.js").read_text(encoding="utf-8")
ORB_PRELOAD = (ROOT / "shell-electron/orb_preload.js").read_text(encoding="utf-8")


def _fn(name, src=JS):
    m = re.search(r"(?:async )?function " + name + r"\(([^)]*)\) \{(.*?)\n  \}\n", src, re.S)
    assert m, name
    return m.group(2)


def _playwright():
    for c in (ROOT / "shell-electron/node_modules/playwright",
              pathlib.Path.home() / "sponsorjobs/shell-electron/node_modules/playwright"):
        if (c / "package.json").exists():
            return c
    return None


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_lock_parts_and_the_pane_layer():
    out = subprocess.run(["node", str(ROOT / "tests/js/test_tour_lock.js")], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr or out.stdout
    assert out.stdout.strip().endswith("ok")


@pytest.mark.skipif(not shutil.which("node") or _playwright() is None, reason="needs node + playwright")
def test_real_clicks_and_keys_are_held_and_the_tours_own_pass():
    out = subprocess.run(["node", str(ROOT / "tests/js/tour_lock_browser.js")], capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr[-2000:] or out.stdout
    assert out.stdout.strip().endswith("ok")


def test_the_lock_is_on_from_the_hello_to_done():
    # wanted while the hello shows or the tour runs, with Maud on (Maud off: the tour is gone too)
    assert "function tourLockWanted() { return !!(ORB.on && (ORB.welcomeOn || ORB.tour)); }" in JS
    sync = _fn("tourLockSync")
    assert "TourLock.install(window, { pass: tourLockPass, nudge: tourLockNudge, focus: tourLockFocus })" in sync
    assert "TourLock.decide({ want, bubble: want && tourLockBubble()" in sync and "grace: TOUR_LOCK_GRACE_MS" in sync
    # a watch while it is wanted (a bubble that comes back locks again), the shell's layer renewed
    assert "setInterval(tourLockSync, 1000)" in sync and "TOUR_LOCK_BEAT_MS" in sync
    # every repaint of Maud looks at it, so it follows the hello, each step and the bubble at once
    push = _fn("orbPush")
    assert push.index("tourLockSync();") < push.index("if (!ORB_SHELL || ORB.queued) return;")
    # it lifts the moment the tour ends: Done (orbTourClear(true)), and any other end
    clear = _fn("orbTourClear")
    assert clear.index("ORB.tour = null;") < clear.index("tourLockSync();") < clear.index("if (!done) return;")
    hide = _fn("orbHideMsg")
    assert hide.index("ORB.welcomeOn = false") < hide.index("tourLockSync();")
    # var: no TDZ when orbPush runs before the lines are reached
    assert "var TOUR_LOCK = {" in JS and "var TOUR_LOCK_GRACE_MS = 4000" in JS


def test_never_locked_out():
    # the bubble must be up here AND shown by Maud's page with buttons, else the lock lifts after the grace
    bub = _fn("tourLockBubble")
    assert '!box.hidden && box.querySelector("button:not([disabled])")' in bub and "ORB.bubbleButtons" in bub
    assert 'd.kind === "bubble"' in JS and "ORB.bubbleButtons = Math.max(0, Number(d.buttons) || 0);" in JS
    # her page reloaded: it says again (no stale "shown")
    ready = JS[JS.index('if (d.kind === "ready") {'):][:200]
    assert "ORB.bubbleButtons = 0;" in ready
    # a system pop-up over the tour keeps its own clicks and keys
    passf = _fn("tourLockPass")
    assert "n.closest(ORB_OVERLAYS)" in passf and "getClientRects().length > 0" in passf
    assert "TOUR_LOCK.ctl.set(r.on, r.on && tourLockOverlay())" in _fn("tourLockSync")
    # the shell's layer lets go by itself when the page stops renewing it, and on a reload
    assert "const TTL_MS = 5000;" in SHIELD and "timer = setTimeout(() => layout(), TTL_MS + 50)" in SHIELD
    assert "if (main && !same && tourShield) tourShield.lock(false);" in MAIN


def test_the_tours_own_moves_need_no_click_from_the_person():
    # Next moves the tour to the step's page itself: the pointer presses the tab and the tour clicks it
    paint = _fn("orbTourPaint")
    assert "tab.click();" in paint and "navTo(step.nav)" in paint
    # the bubble's buttons are played on the app page as the app's own click (isTrusted false)
    act = _fn("orbAct")
    assert "node.click();" in act
    # the lock lets the app's own events through and stops the person's
    assert "if (!e || !s.on || !e.isTrusted) return \"let\";" in LOCK
    assert "win.addEventListener(t, gate, { capture: true, passive: false })" in LOCK
    assert "e.stopImmediatePropagation();" in LOCK


def test_the_page_layer_is_clear_and_on_top():
    rule = re.search(r"\.tour-shield \{([^}]*)\}", CSS).group(1)
    assert "position: fixed" in rule and "inset: 0" in rule and "background: transparent" in rule
    assert "rgba(" not in rule                       # no dim: the tour shows the page under it
    assert ".tour-shield.is-pass { pointer-events: none; }" in CSS
    # loaded before the app and Maud's page
    assert HTML.index("filename='tour_lock.js'") < HTML.index("filename='app.js'")
    assert ORB_HTML.index("filename='tour_lock.js'") < ORB_HTML.index("filename='orb.js'")


def test_maud_waits_and_tab_stays_in_the_bubble():
    payload = JS[JS.index("const payload = {"):][:3000]
    assert "lock: !!(TOUR_LOCK && TOUR_LOCK.on)" in payload and "nudge: TOUR_LOCK && TOUR_LOCK.on ? (ORB.tourNudge || 0) : 0" in payload
    # Maud: no drag, no chat, no menu while locked; a press on her shows Next
    assert 'if (data.lock) { e.preventDefault(); return; }          // the tour: Maud is not dragged' in ORB
    assert "if (data.lock) { e.preventDefault(); nudgeNext(); return; }" in ORB
    assert "if (data.lock) { nudgeNext(); return; } menu.hidden ? openMenu() : closeMenu();" in ORB
    # Tab and Shift+Tab go round the bubble's buttons; the app page's Tab brings the keyboard there
    assert "window.addEventListener(\"keydown\", (e) => {\n    if (!data.lock || e.key !== \"Tab\") return;" in ORB and "TL.trap(bs.length, i, e.shiftKey)" in ORB
    assert "S.onFocusBubble(() => { const b = nextButton(); if (b) b.focus(); })" in ORB
    assert 'onFocusBubble: (cb) => ipcRenderer.on("orb:focus-bubble"' in ORB_PRELOAD
    assert 'view.webContents.focus(); view.webContents.send("orb:focus-bubble");' in VIEW
    assert 'orbFocusBubble: () => ipcRenderer.send("orb:focus-bubble")' in PRELOAD
    assert "window.tailorShell?.orbFocusBubble?.()" in _fn("tourLockFocus")
    # the page tells Maud how many buttons it shows; the nudge is a short pulse, still under reduced motion a ring
    assert 'S.event({ kind: "bubble", buttons: n })' in ORB
    assert ".btn.is-nudge { animation: orbNudge" in ORB_CSS and "prefers-reduced-motion: reduce" in ORB_CSS
    # Maud's chat already waits for the whole hello and tour
    assert "if (ORB.tour || ORB.welcomeOn) return;" in _fn("miniOpen")


def test_the_shell_holds_the_browser_pane_too():
    assert 'tourLock: (on) => ipcRenderer.send("tour:lock", !!on)' in PRELOAD
    assert 'ipcMain.on("tour:lock", (e, on) => { if (fromApp(e) && ensureTourShield()) tourShield.lock(!!on); });' in MAIN
    through = MAIN[MAIN.index('ipcMain.on("orb:through"'):][:300]
    assert "if (tourShield && tourShield.locked()) return;" in through
    # the layer follows the pane (every layout) and stays above a pane made later, under Maud
    assert "if (pane) pane.setVisible(!!v); if (tourShield) tourShield.layout();" in MAIN
    made = MAIN[MAIN.index("win.contentView.addChildView(pane);"):][:300]
    assert made.index("tourShield.raise()") < made.index("orb.raise()")
    assert 'view.setBackgroundColor("#00000000")' in SHIELD and "sandbox: true" in SHIELD
