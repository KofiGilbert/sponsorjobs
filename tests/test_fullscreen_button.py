"""(2026-12-17) After leaving full screen once, the app started with `fullscreen: false`, which
Electron reads on macOS as "disable the full-screen button": the green button showed "+" and the
window could never cover the screen again. The main window always keeps `fullscreenable: true`."""
from pathlib import Path

MAIN = (Path(__file__).resolve().parents[1] / "shell-electron" / "main.js").read_text(encoding="utf-8")


def test_main_window_stays_fullscreenable():
    i = MAIN.index("win = new BrowserWindow({")
    opts = MAIN[i:MAIN.index("});", i)]
    assert "fullscreen: startFullscreen," in opts
    assert "fullscreenable: true," in opts
