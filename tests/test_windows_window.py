"""(2026-12-17, Kofi on Windows) The installed app covered the whole screen with no minimize or
close button: it opened in full screen with the Mac's hidden title bar, and Windows has no traffic
lights or green button to leave either. The desktop icon also showed an old logo, because the
build never wrote our icon into the program file. These pin the fix."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
PKG = json.loads((ROOT / "shell-electron" / "package.json").read_text(encoding="utf-8"))


def _window_opts():
    i = MAIN.index("win = new BrowserWindow({")
    return MAIN[i:MAIN.index("});", i)]


def test_full_screen_only_on_the_mac():
    assert 'const isMac = process.platform === "darwin";' in MAIN
    assert "const startFullscreen = isMac && prefs.fullscreen !== false;" in MAIN


def test_hidden_title_bar_only_on_the_mac():
    opts = _window_opts()
    assert '...(isMac ? { titleBarStyle: "hiddenInset"' in opts
    # no unconditional hidden title bar left anywhere in the window's options
    assert '\n    titleBarStyle: "hiddenInset",' not in opts


def test_windows_opens_maximized_the_first_time():
    assert "(!isMac && prefs.maximized === undefined)" in MAIN


def test_window_icon_on_windows_and_linux():
    opts = _window_opts()
    assert "icon: path.join(app.isPackaged ? process.resourcesPath" in opts
    extra = {e["to"]: e["from"] for e in PKG["build"]["extraResources"]}
    assert extra.get("icon.ico") == "../ui/static/icon.ico"
    assert extra.get("icon.png") == "../ui/static/icon.png"


def test_build_writes_the_icon_into_the_windows_program():
    win = PKG["build"]["win"]
    assert win.get("signAndEditExecutable") is True
    assert PKG["build"]["icon"] == "../ui/static/icon.ico"
    assert (ROOT / "ui" / "static" / "icon.ico").is_file()
