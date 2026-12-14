"""Intuit's Avature applicant flow (2026-12-03, live): JobApplication -> RegistrationMethods -> Register,
in real headless Chromium with the shell's own file-chooser path (tests/js/test_avature_flow.js)."""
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
def test_the_first_time_way_through_avature():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_avature_flow.js")], capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_avature_register_rows_are_each_their_own_entry():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_avature_register.js")], capture_output=True, text=True, timeout=240)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]


def test_home_country_is_the_profile_country():
    from autoapply.planner import contact_key
    assert contact_key("Home country *") == "country" and contact_key("Country of residence") == "country"
