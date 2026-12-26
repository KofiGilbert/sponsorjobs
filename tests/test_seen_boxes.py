"""Autofill fills what the person can see (2026-12-25): boxes, choices, lists and frames kept out of
sight are left alone, and ordinary designs are still filled. In a real page: tests/js/test_seen_boxes.js."""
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
def test_boxes_out_of_sight_are_left_and_ordinary_ones_filled():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_seen_boxes.js")], capture_output=True,
                         text=True, timeout=180, env=env)
    assert out.returncode == 0 and out.stdout.startswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_next_framed_application_is_found_too():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_next_framed_form.js")], capture_output=True,
                         text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip() == "ok", out.stdout + out.stderr
