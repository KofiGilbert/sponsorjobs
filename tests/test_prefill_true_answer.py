"""A value the site kept from an earlier application yields to the plan's answer (2026-12-14, Capital
One's Workday: "How Did You Hear About Us?" kept "Capital One Event" because the plan's answer is on no
row): the list is walked like an empty one for the closest true row, else handed to the person by
name. tests/js/test_prefill_true_answer.js, real headless Chromium on
tests/fixtures/forms/workday_source_select.html.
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
def test_a_stale_prefill_yields_to_the_true_answer():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_prefill_true_answer.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0 and summary.endswith(", 0 failed"), out.stdout[-4000:] + out.stderr[-2000:]
