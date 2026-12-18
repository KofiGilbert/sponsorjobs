"""Card dates (Resumes "Applied {d}", Tracker) are the person's local calendar day, not UTC."""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_card_dates_are_local_days():
    env = dict(os.environ, TZ="America/Chicago", LANG="en_US.UTF-8")
    r = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_local_day.js")],
                       capture_output=True, text=True, env=env, timeout=60)
    assert r.returncode == 0, r.stdout + r.stderr
