"""(2026-12-14, C.H. Robinson on Workday) After the finish hands back, the person answers and presses
the site's Save and Continue: the page watch follows the run to the page it ended on, so the next
page fills by itself (never Back, never after Review). Runs tests/js/test_watch_follows_finish.js."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_page_watch_follows_the_finish():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_watch_follows_finish.js")], capture_output=True,
                         text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
