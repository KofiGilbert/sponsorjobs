"""The desktop shell's origin checks (shell-electron/origin_guard.js, under node) and how
main.js uses them: exact origin comparison wherever the app's own address is checked, no child
windows, the IPC sender check on every handler, the session cookie set before the app loads, and
no debugging port in a release build unless asked for."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_origin_guard_under_node():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_origin_guard.js")],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
    assert "origin_guard ok" in out.stdout


def test_main_js_never_compares_the_app_address_by_prefix():
    assert not re.search(r"startsWith\(\s*SERVER", MAIN)
    assert not re.search(r"startsWith\(`\$\{SERVER", MAIN)


def test_main_js_never_allows_a_child_window():
    """No child windows, with ONE scoped exception (2026-11-27, audit case 9): a job site's own window
    over an application the person is filling (Dropbox, Google Drive) opens from the PANE (which has
    no preload) as a sandboxed window with no node, so the form is not replaced. Never from the app
    window, never while the app drives the page, and it never loads the app's own address."""
    assert "action: 'allow'" not in MAIN
    assert MAIN.count('action: "allow"') == 1
    pane = MAIN[MAIN.index("function ensurePane()"):]
    pane = pane[:pane.index("\n}\n")]
    assert 'action: "allow", overrideBrowserWindowOptions: popupPolicy.childOptions(win)' in pane
    assert 'if (act === "child")' in pane and "appDriving: appDriving()" in pane
    assert "originGuard.sameOrigin(url, SERVER)" in pane and '"will-redirect"' in pane
    # a page in the pane never opens the app's own address: a new window, a link, a redirect, a frame
    assert "valid: originGuard.pageMayOpen(url, SERVER, wc.getURL())" in pane
    for ev in ("will-navigate", "will-redirect"):
        assert f'wc.on("{ev}", (e, url) => {{ onReturn(e, url); keepOut(e, url); }});' in pane
    assert 'wc.on("will-frame-navigate", (e) => { if (!e.isMainFrame) keepOut(e, e.url); });' in pane
    app_win = MAIN[MAIN.index("win.webContents.setWindowOpenHandler("):]
    assert 'action: "allow"' not in app_win[:app_win.index("});")]
    pol = (ROOT / "shell-electron" / "popup_policy.js").read_text(encoding="utf-8")
    assert "sandbox: true" in pol and "nodeIntegration: false" in pol and "contextIsolation: true" in pol
    assert "preload" not in pol.split("function childOptions", 1)[1]


def test_main_js_guards_ipc_before_any_handler():
    guard = MAIN.index("originGuard.guardIpc(ipcMain, SERVER")
    first = min(MAIN.index("ipcMain.handle("), MAIN.index("ipcMain.on("))
    assert guard < first


def test_main_js_debugging_port_only_when_the_decision_says_so():
    assert "originGuard.debugPort({ isPackaged: app.isPackaged, env: process.env })" in MAIN
    lines = [ln for ln in MAIN.splitlines() if "remote-debugging-port" in ln and "appendSwitch" in ln]
    assert lines and all(ln.strip().startswith("if (CDP_PORT)") for ln in lines)


def test_main_js_sets_the_session_cookie_before_loading_the_app():
    body = MAIN[MAIN.index("async function createWindow()"):]
    body = body[:body.index("\n}\n")]
    assert body.index("cookies.set(originGuard.sessionCookie(") < body.index("await win.loadURL(SERVER")
    assert 'crypto.randomBytes(32).toString("hex")' in MAIN
    assert "TAILOR_SESSION_TOKEN: SESSION_TOKEN" in MAIN          # handed to the spawned engine


def test_main_js_sends_the_session_header_on_its_own_engine_calls():
    for call in re.findall(r"net\.fetch\(SERVER[^;]*", MAIN, flags=re.S):
        assert "SESSION_HEADER" in call, call[:160]


def test_main_js_never_passes_a_sign_in_token_from_the_pane():
    assert '"signin:return", { token' not in MAIN
    assert "decodeURIComponent(acc[1])" not in MAIN


def test_the_open_reroute_acts_only_for_the_app_window():
    """A /api/open request from a page in the pane is cancelled and opens nothing."""
    hook = MAIN[MAIN.index('{ urls: [SERVER + "/api/open*"] }'):]
    hook = hook[:hook.index("callback({ cancel: true });")]
    assert "details.webContentsId === win.webContents.id" in hook and "if (u && fromApp)" in hook


def test_pane_windows_to_the_persons_browser_need_their_click():
    pane = MAIN[MAIN.index("function ensurePane()"):]
    pane = pane[:pane.index("\n}\n")]
    assert 'wc.on("input-event"' in pane
    assert "gesture: now - personInputAt < popupPolicy.GESTURE_MS, externalRecent: externalAt.length" in pane


def test_pane_media_grant_is_set_by_the_app_window_and_cleared_on_navigation():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert 'ipcMain.on("pane:open", (e, url) => { if (fromApp(e)) paneMedia.openedByApp(url); openInPane(url); });' in main
    assert 'wc.on("did-navigate", (_e, url) => paneMedia.navigated(url));' in main
    reap = main.split("function destroyPane()", 1)[1].split("\n}\n", 1)[0]
    assert "paneMedia.clear();" in reap
    assert "paneOrigin: paneMedia.origin()" in main and "paneTop: fromPaneView(wc) ? wcUrl(wc)" in main
