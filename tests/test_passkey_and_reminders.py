"""Site pages never offer a passkey the app cannot ask for, and Maud's reminders wait while a site's
page is on screen (2027-01-01)."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def test_the_pane_and_a_sites_own_window_use_the_site_settings():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert 'preload: path.join(__dirname, "pane_preload.js") }, browserIdentity.sitePrefs())' in main
    assert 'require("./browser_identity").sitePrefs()' in (ROOT / "shell-electron" / "popup_policy.js").read_text(encoding="utf-8")


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_reminders_wait_while_a_site_is_on_screen():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_reminder_on_site.js")], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip() == "ok", out.stdout + out.stderr
