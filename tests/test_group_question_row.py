"""Thermo Fisher on Phenom (2026-12-12, live): a fieldset around the whole questionnaire named every box
group by the form's internal title. The row's own question wins (tests/js/test_group_question_row.js)."""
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
def test_a_questionnaire_legend_never_names_a_group_with_its_own_question():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_group_question_row.js")], capture_output=True, text=True, timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
