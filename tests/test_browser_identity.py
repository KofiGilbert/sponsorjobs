"""The in-app browser's user agent reads as Chrome (2026-12-11, the owner).

Hyatt refused the app's browser by name ("The Electron browser is not supported"). Site pages get
Chrome's user agent string for the engine's version; Google's sign-in page keeps the app's own. No
debugger, no client-hint override, no automation disguise."""
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
MOD = (ROOT / "shell-electron" / "browser_identity.js").read_text(encoding="utf-8")


def test_user_agent_and_google_exception():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_browser_identity.js")],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


def test_the_pane_and_site_windows_get_it():
    assert "siteIdentity().apply(wc);" in MAIN
    assert "siteIdentity().apply(cwc, details && details.url);" in MAIN


def test_only_the_user_agent_string_changes():
    code = "\n".join(l for l in MOD.splitlines() if not l.strip().startswith("//"))
    for word in ("debugger", "setUserAgentOverride", "webdriver", "addScriptToEvaluateOnNewDocument", "plugins", "canvas"):
        assert word not in code, word
