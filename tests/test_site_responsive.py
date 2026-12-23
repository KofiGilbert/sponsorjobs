"""Every page fits every common screen: no sideways scroll; the tour pop-up, Maud's chat and the
download menu stay fully on screen (2026-12-23, after a tester's laptop hid the tour's close button)."""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _playwright_dir():
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"), ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return c
    return None


def test_tour_popup_is_sized_by_height_too():
    css = (ROOT / "site" / "tour-demo.css").read_text(encoding="utf-8")
    assert "(100dvh - 136px) * 1.6" in css and "@media (max-height:520px)" in css


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_every_page_fits_every_screen():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_site_responsive.js")],
                         capture_output=True, text=True, timeout=900)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-2000:]
