"""(2026-12-02, Kofi) The Orb stays awake while the person is at the computer and sleeps only after
5 minutes without keyboard or mouse input (or a locked screen). The behaviour runs under node
(tests/js/test_orb_awake.js); here, that it passes and that the shell feeds it."""
import pathlib
import shutil
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_orb_sleeps_only_after_five_minutes_without_input():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_orb_awake.js")], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr or out.stdout
    assert out.stdout.strip().endswith("ok")


def test_the_shell_reports_the_persons_activity_to_the_orb():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    view = (ROOT / "shell-electron" / "orb_view.js").read_text(encoding="utf-8")
    preload = (ROOT / "shell-electron" / "orb_preload.js").read_text(encoding="utf-8")
    orb = (ROOT / "ui" / "static" / "orb.js").read_text(encoding="utf-8")
    # main: powerMonitor's idle time (and the lock state) once a second, started with the Orb
    assert "powerMonitor.getSystemIdleTime()" in main and 'getSystemIdleState(60) === "locked"' in main
    assert "setInterval(orbIdleTick, 1000)" in main and "orbIdleWatch();" in main
    assert '"lock-screen"' in main and '"unlock-screen"' in main
    # the view passes it on (and again when its page reloads); the preload exposes it
    assert 'view.webContents.send("orb:idle", idle)' in view and "sendIdle();" in view
    assert 'onIdle: (cb) => ipcRenderer.on("orb:idle"' in preload
    # the page: 5 minutes, a test hook, no more 90 s in-app doze timer
    assert "window.__orbIdleSleepS" in orb and ": 300;" in orb
    assert "DOZE_MS" not in orb and "__orbDozeMs" not in orb and "armDoze" not in orb
