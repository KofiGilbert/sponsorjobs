"""(2026-12-12, Amazon atoz.amazon, Hyatt careers.hyatt.com) a finish run starts where Autofill left the
pane, even when the job link is on the site that handed it on; banned boards and sign-in providers
still stop. Runs tests/js/test_finish_start_page.js."""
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
def test_a_finish_starts_where_autofill_left_the_pane():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_finish_start_page.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]

