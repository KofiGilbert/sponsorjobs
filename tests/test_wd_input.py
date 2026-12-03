"""Workday's dates and lists, the way a person drives them (2026-12-03, Tyson Foods' My Experience,
live): every From / To month had come out "02", the how-did-you-hear list was answered by guessing
(Enter took a list's first row: "job board" became CareerBuilder), and mid-run the bar asked "Did
you send your Tyson Foods Inc application?" after a step's Save and Continue.

tests/js/test_wd_input.js (real headless Chromium, real presses and keys) on
tests/fixtures/forms/workday_experience_live.html, modelled on the live page's DOM; the shell's
wiring is checked here by reading it.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SHELL = ROOT / "shell-electron"

try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_dates_and_lists_in_a_real_page():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_wd_input.js")], capture_output=True,
                         text=True, timeout=400, env=env)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0 and summary.endswith(", 0 failed"), out.stdout[-4000:] + out.stderr[-2000:]


def _read(name: str) -> str:
    return (SHELL / name).read_text(encoding="utf-8")


def test_the_walk_gets_the_date_and_list_routines():
    main = _read("main.js")
    walk = main[main.index("async function guidedWalk("):]
    walk = walk[:walk.index("\n}\n")]
    assert "typeDate: (ref, when) =>" in walk and "typeDateReal(wc, ref, when" in walk
    assert "prompt: (ref, intent, o) =>" in walk and "pick: promptPicker(url, recordId)" in walk
    assert "savedPath:" in walk and "savePath:" in walk


def test_a_date_segment_is_never_typed_as_a_text_box():
    core = (ROOT / "extension" / "autofill_core.js").read_text(encoding="utf-8")
    ready = core[core.index("function readyBox(ref)"):]
    ready = ready[:ready.index("\n  }\n")]
    assert "isDateSeg(el)" in ready and "return { ok: false, date: true }" in ready


def test_the_agent_chooses_in_the_field_never_by_a_rows_index():
    agent = _read("agent.js")
    act = agent[agent.index("async function act(wc, fr, v, a, resumePath)"):]
    act = act[:act.index("\n  }\n")]
    i = act.index("deps.choosePrompt(wc, wdq.ref")
    assert act.index("a row of a Workday list is never pressed by itself") < i
    # before any of the old ways (the option's own press, typed text in a combobox)
    assert i < act.index('op: "pick_option"')
    assert "choosePrompt: (wc, ref, intent) =>" in _read("main.js")


def test_no_sent_ask_or_refused_line_while_the_app_fills():
    main = _read("main.js")
    watch = main[main.index("function armSuccessWatch("):]
    watch = watch[:watch.index("\n}\n")]
    gate = watch.index("if (appDriving() || (_pageWatch && _pageWatch.filling)) return;")
    assert gate < watch.index("await model.tick()")
    assert "if (v && v.stop && !v.spent) { disarmSuccessWatch(\"left-site\"); return; }" in watch
    pw = main[main.index("function armPageWatch("):]
    pw = pw[:pw.index("\n}\n")]
    assert pw.index("st.filling = true;") < pw.index("runAutoApplyOnPane(recordId, { page: next, fromWatch: true")
    assert re.search(r"st\.filling = false;\s*_fillBusy--;\s*_lastFillEnd = Date\.now\(\);", pw)


def test_the_orb_keeps_typing_between_the_pages_of_a_run():
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert "const ORB_FILL_LINGER_MS = 9000;" in app
    send = app[app.index("function orbSend()"):]
    send = send[:send.index("const key = JSON.stringify(payload);")]
    assert "filling: orbFillingNow()" in send and "work: orbFillingNow()" in send
    assert "(ORB.filling || 0) > 0" not in send
