"""Three Autofill leftovers from the trust fixes' real-job re-runs (2026-12-24). Made-up values only.

A choice group is one item named by its question (PayPal's race boxes, a Yes/No pair); a box is
named by its whole question, cut only at a word (TMEIC); a location box takes the suggestion that
says the answer, on either try, and is read back as holding it (Smarsh). The checks run in a real
Chromium on made-up pages (tests/js/test_autofill_leftovers.js).
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _playwright_dir() -> Path:
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"), ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return Path(c)
    pytest.skip("playwright not installed")


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_choice_groups_whole_names_and_the_location_suggestion():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_autofill_leftovers.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
