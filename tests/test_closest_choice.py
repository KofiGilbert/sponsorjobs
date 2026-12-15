"""A Workday list with no row for the planned answer takes the engine's closest true row (2026-12-14,
Primerica's "How Did You Hear About Us?", no "Other"): tests/js/test_closest_choice.js, real headless
Chromium on tests/fixtures/forms/workday_source_select.html. The engine's side is
tests/test_closest_true.py.
"""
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
def test_the_closest_true_row_on_a_real_page():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_closest_choice.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0 and summary.endswith(", 0 failed"), out.stdout[-4000:] + out.stderr[-2000:]


def test_the_shell_asks_the_engine_through_the_shared_picker():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert "wdInput.planPicker((fields) => planFieldsFor(url, recordId, fields))" in main
