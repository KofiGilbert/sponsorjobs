"""The app's window opens inside the screen's usable area and remembers where it was left
(2026-12-16: on a 1440 x 900 MacBook a fixed 1560 x 980 window sat under the Dock), and the
Resumes templates strip stays one row on a narrower window."""
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def test_fit_inside_the_usable_area():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_window_fit.js")],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


def test_the_window_uses_it_and_remembers_its_place():
    assert "windowFit.fit(prefs.bounds, areas)" in MAIN
    assert ".map((d) => d.workArea)" in MAIN
    assert "width: 1560," not in MAIN
    assert "bounds: win.getBounds()" in MAIN


def test_templates_strip_is_one_row():
    assert "function cvsTplOneRow()" in APP
    assert "c.hidden = i >= fits" in APP
