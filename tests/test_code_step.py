"""A one-time code page is the person's (2026-12-11, Walmart: the walk typed into the six
"Digit N of 6" boxes while the person was typing the code from their email).

The page side runs in headless Chromium (tests/js/test_code_step.js, which says what it checks):
codeStep() finds the boxes, extractForm() and fill() never touch one, and a middle initial or a
row of three initials on a normal form is not read as a code. The shell side is checked here from
the source: the code check runs before any fill and hands back on the email step's path."""

from __future__ import annotations

import json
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


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None, reason="needs node + playwright")
def test_code_boxes_are_never_filled():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_code_step.js")],
                         capture_output=True, text=True, timeout=120)
    got = json.loads(out.stdout.strip().splitlines()[-1])
    assert got["ok"], got["problems"]


def test_the_shell_stops_for_the_code_page_before_any_fill():
    main = (ROOT / "shell-electron" / "main.js").read_text()
    run = main[main.index("async function runAutoApplyOnPane"):]
    code_at = run.index("TailorAutofill.codeStep()")
    assert code_at < run.index("TailorAutofill.emailStep()") < run.index("fillAsync")
    turn = main[main.index("async function codeStepTurn"):]
    turn = turn[:turn.index("\n}\n")]
    assert 'reason: "email-step"' in turn and 'state: "code"' in turn
    assert "typeReal" not in turn and "typeVisibly" not in turn          # nothing is ever typed
    assert "Enter the code they sent you" in main
    agent = (ROOT / "shell-electron" / "agent.js").read_text()
    assert "T.codeStep ? T.codeStep()" in agent                          # the agent's person-page test
