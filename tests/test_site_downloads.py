"""The website's download control: Apple Silicon and Intel Macs, Windows, and Linux (.deb, .AppImage),
with no install steps page (Kofi, 2026-12-21). The end to end run is tests/js/test_site_downloads.js."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


def test_no_install_steps_left():
    for page in SITE.glob("*.html"):
        html = page.read_text(encoding="utf-8")
        assert "steps-h" not in html and "Install steps" not in html and "install steps" not in html, page.name
    assert "Install steps" not in (SITE / "script.js").read_text(encoding="utf-8")


def test_every_platform_is_offered():
    js = (SITE / "script.js").read_text(encoding="utf-8")
    for key in ('"mac-arm64"', '"mac-x64"', '"win-x64"', '"linux-deb"', '"linux-appimage"'):
        assert key in js, key
    for page in ("index.html", "download.html"):
        assert 'data-os="linux"' in (SITE / page).read_text(encoding="utf-8"), page


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_downloads_end_to_end():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_site_downloads.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
