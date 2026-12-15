"""The app's own Enter never sends a form (2026-12-14).

With the submit guard armed, a trusted Enter in a site's list box (role=combobox,
aria-autocomplete, an open list) used to send the form: the keydown rule leaves those boxes their
Enter, and the browser's implicit submission on the following keypress clicked the form's default
button. The guard now stops that keypress in every one-line box of a form; the site's keydown
handlers still run. The check runs in a real Chromium: tests/js/test_enter_never_submits.js.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore

browser = pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                             reason="needs node + playwright (shell-electron devDependency)")


@browser
def test_a_guarded_enter_never_sends_the_form_in_any_one_line_box():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_enter_never_submits.js")],
                         capture_output=True, text=True, timeout=120, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def test_the_guard_stops_the_keypress_not_the_sites_keydown():
    core = (ROOT / "extension" / "autofill_core.js").read_text(encoding="utf-8")
    guard = core[core.index("function guardDoc("):core.index("// ---- (2026-11-26) Frames another origin")]
    assert 'doc.addEventListener("keypress"' in guard
    assert "stopPropagation" not in guard[guard.index('"keypress"'):guard.index('doc.addEventListener("click"')]
