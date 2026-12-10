"""The fill engine runs in the app's own world in the Browser pane (shell-electron/page_world.js):
a job page can neither reach it nor speak for it (tests/js/test_fill_world.js, headless Chromium,
and tests/js/e2e_fill_world_electron.js in a real Electron when one is installed)."""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


def _electron() -> Path | None:
    for c in (os.environ.get("SJ_ELECTRON_BIN"),
              ROOT / "shell-electron" / "node_modules" / ".bin" / "electron",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / ".bin" / "electron"):
        if c and Path(c).exists():
            return Path(c)
    return None


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_a_job_page_cannot_reach_or_speak_for_the_fill_engine():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_fill_world.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-3000:]


@pytest.mark.skipif(_electron() is None or os.environ.get("SJ_SKIP_ELECTRON") == "1",
                    reason="needs Electron (shell-electron devDependency)")
def test_in_a_real_electron_the_engine_world_is_its_own():
    out = subprocess.run([str(_electron()), str(ROOT / "tests" / "js" / "e2e_fill_world_electron.js")],
                         capture_output=True, text=True, timeout=180,
                         env=dict(os.environ, ELECTRON_ENABLE_LOGGING="0"))
    assert out.returncode == 0 and "fill world ok" in out.stdout, out.stdout[-3000:] + out.stderr[-3000:]


def test_the_pane_is_bound_to_the_app_world_when_it_is_made():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    start = main.index("function ensurePane()")
    assert "pageWorld.bind(wc)" in main[start:main.index("wc.setWindowOpenHandler(", start)]
