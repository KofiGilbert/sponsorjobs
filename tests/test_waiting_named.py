"""(2026-12-14, C.H. Robinson on Workday) When Autofill stops because a required field is the
person's own choice, the bar (and Maud's bubble) names it in one plain line with what to do, the
field is marked on the page for the needs line, and the finish hands back without more model steps.
Runs tests/js/test_waiting_named.js (the bar under node, the page in a real Chromium); the prompt
hand-back is in tests/js/test_finish_handed.js (tests/test_finish_handed.py)."""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _playwright_dir() -> Path | None:
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"), ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return Path(c)
    return None


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_bar_names_the_persons_field_and_the_page_marks_it():
    env = dict(os.environ)
    pw = _playwright_dir()
    if pw:
        env["SJ_PLAYWRIGHT_DIR"] = str(pw)
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_waiting_named.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().startswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def test_the_line_is_in_every_language_without_dashes():
    import json
    for p in (ROOT / "ui" / "static" / "locales").glob("*.json"):
        d = json.loads(p.read_text(encoding="utf-8"))
        assert "{q}" in d["fill.yourChoice"], p.stem
        assert d["fill.yourChoiceNone"] and d["fill.why.choice"], p.stem
        for k in ("fill.yourChoice", "fill.yourChoiceNone", "fill.why.choice"):
            assert "–" not in d[k] and "—" not in d[k], (p.stem, k)
