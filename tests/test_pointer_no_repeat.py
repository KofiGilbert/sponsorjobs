"""The pointer never repeats the bubble (2026-12-14, Kofi).

When Autofill finished a page, the pointer rested on the site's Save and Continue with "All filled.
Check it, then press Save and Continue", and Maud's bubble (or the bar with Maud off) said the same
sentence. Kofi: "The bubble and the cursor are all saying the same thing making the page look plenty
with text, can we remove one?" His choice: the bubble keeps the sentence; the pointer rests ON the
button with no words (the button shows its own). The page side runs in a real Chromium:
tests/js/test_pointer_no_repeat.js.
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
def test_the_pointer_rests_on_the_button_with_no_words_while_the_bubble_keeps_the_sentence():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_pointer_no_repeat.js")], capture_output=True,
                         text=True, timeout=180, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
