"""Oracle's folded Education and Experience cards and Workday's drawn-over dates are filled, and never
read as a finished page (2026-12-31). In a real page: tests/js/test_folded_cards.js."""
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


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_folded_cards_and_drawn_over_dates():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_folded_cards.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and "all passed" in out.stdout, out.stdout[-4000:] + out.stderr[-2000:]
