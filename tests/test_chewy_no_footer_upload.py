"""Chewy on Phenom (2026-12-11, live): "press Browse Categories". A footer link is never an upload
control (tests/js/test_chewy_no_footer_upload.js, the saved page in real headless Chromium)."""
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
def test_a_footer_link_is_never_the_upload_button():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_chewy_no_footer_upload.js")], capture_output=True, text=True, timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
