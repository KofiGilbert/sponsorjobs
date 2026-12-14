"""A site's own pop-up while the app drives the pane (2026-12-12, Chewy): a notice gets OK, a question
stays the person's (tests/js/test_site_dialog.js, real headless Chromium over the protocol)."""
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
def test_a_site_notice_gets_ok_and_a_question_stays_the_persons():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_site_dialog.js")], capture_output=True, text=True, timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
