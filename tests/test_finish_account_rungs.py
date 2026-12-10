"""(2026-12-10) In an Autofill run the recovery ladder never works a site account.

A stuck Autofill run on a page offering "Create account" (no password box, so no sign-in wall)
had the ladder click it: the "create account" rung had no Autofill guard. Now the account rungs
(create account, reset password, sign in again, wait for the site's email) are off in every
Autofill run; the apply agent's ladder keeps them. tests/js/test_finish_account_rungs.js.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def test_finish_account_rungs_js():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_finish_account_rungs.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
