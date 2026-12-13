"""Thermo Fisher on Phenom (2026-12-12, live): "creates a profile with your email" on a plain job page.
The job alert, the save tick and the framed chat are widgets beside the job (tests/js/test_thermo_job_page.js)."""
from __future__ import annotations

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
def test_a_job_page_with_a_chat_and_a_job_alert_is_no_email_step():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_thermo_job_page.js")], capture_output=True, text=True, timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
