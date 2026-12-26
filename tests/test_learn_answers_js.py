"""Learn from your answers (2026-12-02): the page side in a real Chromium (tests/js/test_learn_answers.js)
and the wiring that keeps it silent and out of the app's own fills."""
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
def test_the_person_s_answers_are_noted_on_the_page_and_saved_by_the_shell():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_learn_answers.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


@browser
def test_workday_select_button_answers_are_learned_on_save_and_continue():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_learn_listbutton.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def test_the_shell_holds_the_page_while_the_app_fills_and_says_nothing():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    run = main[main.index("async function runAutoApplyOnPane("):main.index("// ------------------------------------------------------------- the email-first step")]
    assert run.index("await holdLearn(wc)") < run.index("guidedWalk(")           # held before anything is filled
    assert "armLearn(wc, recordId)" in run[run.rindex("finally {"):]             # the page is the person's after
    fin = main[main.index("async function finishAfterAutofill("):main.index("const _finishMsg = new Map()")]
    assert fin.index("await holdLearn(wc)") < fin.index("agent.run(") < fin.index("armLearn(wc, o.recordId)")
    # no pointer words or counts about learning (the owner, 2026-12-02); (2026-12-17, the owner) the
    # first saved answer reaches the app once (assist:learned) so Maud says she will fill it from now on
    for f in ("shell-electron/main.js", "shell-electron/preload.js", "shell-electron/guided.js", "ui/static/app.js"):
        src = (ROOT / f).read_text(encoding="utf-8")
        assert "earlier answer" not in src and "Learned 1 answer" not in src, f
    assert "assist:learned" not in (ROOT / "shell-electron/guided.js").read_text(encoding="utf-8")


@browser
def test_only_what_the_person_set_is_kept_as_their_answer():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_learn_person_only.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
