"""The person's turn on the page (2026-12-03, Mass General Brigham on Workday).

Kofi pressed Back from Review to put My Experience right: the page watch filled the page again and
the finishing agent pressed Save and Continue while he typed. After his own Submit the Orb was still
typing on "Application Submitted", the Orb button still said "3 things wait on you", and the Review
step's check took too long.

* tests/js/test_person_turn.js (node, a fake pane and brain): the page watch fills a page by itself
  only moving forward onto a new page, never after Back, never once the run reached Review; the agent
  never presses Save and Continue while the person works on the page; a read-only Review step is
  ready at once with no model step and no check; a run whose page is gone ends without a word.
* tests/js/test_person_page.js (real headless Chromium): personActive tells the person's keys and
  presses from the app's own; the step number, the confirmation page, a read-only Review step.
* static checks of the shell's and the app's wiring.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


def _node(name: str) -> None:
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / name)], capture_output=True, text=True, timeout=240)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_run_leaves_the_page_to_the_person():
    _node("test_person_turn.js")


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_the_page_tells_the_persons_input_from_the_apps():
    _node("test_person_page.js")


def test_the_shell_wires_the_persons_turn():
    # (a) Back / a page the run was on / a run that reached Review: the watch fills nothing by itself
    assert "finishRules.watchSkip(st, s, recordId != null && _readyReached.has(String(recordId)))" in MAIN
    assert "_readyReached.delete(String(opts.recordId));" in MAIN          # the person's own Autofill starts it again
    assert "if (res && res.ready && o.recordId != null) _readyReached.add(String(o.recordId));" in MAIN
    # (b) the app's own real input is marked, so the page can tell the person's from it
    assert "markInputOf(dbg);" in MAIN and "personActive," in MAIN
    # the work on a page ends when the page is gone
    assert 'const work = watchWork(wc, recordId, "walk");' in MAIN and 'const work = watchWork(wc, o.recordId, "agent");' in MAIN
    assert 'agent.stop("page-gone")' in MAIN and "page_gone: true" in MAIN
    assert 'if (r && r.reason === "page-gone") return r;' in MAIN
    # a read-only Review step: no agent, and the time the end took is logged
    assert "window.TailorAutofill.reviewReadOnly" in MAIN and "the page's end took" in MAIN


def test_the_app_puts_the_computer_away_and_celebrates_once():
    assert "if (info.page_gone) { pageGone(info); return; }" in APP
    assert "window.orbFillStop = () => { ORB.filling = 0; ORB.fillUntil = 0; orbPush(); };" in APP
    assert "orbPoll(true)" in APP and "window.orbSubmitted" in APP
    assert 'r.reason === "page-gone"' in APP                               # never a wall line for a page that went


def test_a_review_step_says_check_then_submit_never_nothing_to_fill():
    # (2026-12-03, Amazon's "Review & submit" said "Nothing new to fill here")
    assert 'if (!needs && g && g.review) return T("fill.reviewGo", "Check your answers, then press {b}")' in APP
    i = APP.index("if (!needs && g && g.review)")
    assert i < APP.index('T("fill.doneNone", "I found nothing new to fill here.")')
    assert "guide.review = true; if (!guide.button && rv.button) guide.button = rv.button;" in MAIN
    import json
    for lang in ("en", "es", "fr", "de", "pt"):
        loc = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        assert "{b}" in loc["fill.reviewGo"] and loc["fill.submitWord"]


def test_a_new_page_clears_the_old_pages_needs_line_and_overlays_are_closed_before_a_press():
    # (2026-12-03, Capital One) the person's own Save and Continue: the old line goes whatever runs
    i = APP.index("if (info.page_changed) {")
    block = APP[i:i + 700]
    assert "if (b && b.textContent && !(FILL_TRAIL && FILL_TRAIL.active())) say(null);" in block
    agent = (ROOT / "shell-electron" / "agent.js").read_text(encoding="utf-8")
    assert "window.TailorAutofill.dismissSideOverlays()" in agent


def test_the_finish_hand_back_words_are_never_a_text_wall_on_the_bubble():
    # (2026-12-03, Capital One) "Waiting on you for <two questions cut mid-word>" under the needs line
    assert 'r.agent.state !== "handover" && !/^waiting on you for\\b/i.test(r.agent.message)' in APP
    agent = (ROOT / "shell-electron" / "agent.js").read_text(encoding="utf-8")
    # (2026-12-14) the hand-back names the person's fields by the page's plain names (handBack's fields)
    assert 'if (opts.finish) return handBack("", false, persons);' in agent
    # (2026-12-24, TMEIC) each name whole, cut only at a word (boxName), never mid-word
    assert 'const listed = names.map((n) => boxName(n));' in agent
    assert '" more"' not in agent.split("const listed = names.map")[1][:400]   # names, never a count
    import subprocess
    out = subprocess.run(["node", "-e", "const A=require('./shell-electron/agent.js');"], cwd=ROOT, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr


def test_a_register_and_apply_page_names_only_the_password():
    # (2026-12-03, Intuit on Avature's Register: "how is preferred name a question for me!")
    assert 'if (g && g.where === "password") {' in APP and 'T("fill.choosePassword", "Choose a password for your {c} account.")' in APP
    assert "window.TailorAutofill.passwordStep()" in MAIN and 'guide.where = "password"' in MAIN
    import json
    for lang in ("en", "es", "fr", "de", "pt"):
        loc = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        assert "{c}" in loc["fill.choosePassword"] and loc["fill.choosePasswordNoCo"]
