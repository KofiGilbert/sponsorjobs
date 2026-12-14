"""(2026-12-12, Walmart's "Add work experience") A site window that is a piece of the form is filled,
inside it only; a notice still stops the walk. The walk runs in a real Chromium:
tests/js/test_form_window.js."""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _playwright_dir() -> Path:
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"), ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return Path(c)
    pytest.skip("playwright not installed")


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_a_form_window_is_filled_inside_and_a_notice_still_stops():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_form_window.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
