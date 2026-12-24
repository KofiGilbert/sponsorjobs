""""Add to your resume" (2026-12-16), the page side: the pure rules run under node
(tests/js/test_asks.js), and guards on the app page's glue (ui/static/app.js, resume_workspace.js,
index.html): the chat is opened only by the person's "All questions", the pop-up is the upgrade
pop-up's card, and the panel's words are the approved ones."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
WS = (ROOT / "ui" / "static" / "resume_workspace.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")


def _block() -> str:
    start = APP.index('/* ---------------------------------------------------------------- "Add to your resume"')
    end = APP.index("// ---- a resume being written while the person stays", start)
    return APP[start:end]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_pure_rules():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_asks.js")], capture_output=True, text=True)
    assert out.returncode == 0, out.stdout + out.stderr


def test_the_chat_opens_only_from_all_questions():
    block = _block()
    # one opener in the whole feature, inside asksAll ...
    assert block.count("miniOpen(") == 1
    all_fn = block[block.index("function asksAll()"):block.index("function asksBubble()")]
    assert "miniOpen(" in all_fn
    # ... and asksAll runs only from a click on the bubble's "All questions"
    uses = [m.start() for m in re.finditer(r"\basksAll\b", block)]
    assert len(uses) == 2, "defined once, used once"
    assert 'all.addEventListener("click", asksAll)' in block
    # the panel never opens the chat either
    asks_ws = WS[WS.index('"Add to your resume" (2026-12-16)'):WS.index("// Jobs and projects: one row")]
    assert "openChat" not in asks_ws and "chatPanel" not in asks_ws


def test_the_bubble_is_drawn_into_the_orbs_message_box_and_says_the_question():
    block = _block()
    fn = block[block.index("function asksBubble()"):block.index("const ACK =")]
    assert '$("#orbMsg")' in fn and "box.dataset.ask" in fn
    assert "Have you used {skills}? Click one to add it to your {co} resume." in fn
    assert 'T("asks.all", "All questions")' in fn and 'OT("orb.notNow", "Not now")' in fn
    # every other writer of the box forgets the question, so a nudge or a build line is never overwritten
    assert APP.count("delete box.dataset.ask") >= 4


def test_the_apply_check_is_the_upgrade_pop_ups_card_and_never_blocks():
    i = HTML.index('id="askCheck"')
    card = HTML[i - 80:HTML.index("</div>\n  </div>", i)]
    assert 'class="upg welcome-overlay cf-ov"' in card and 'class="welcome-pass cf ack"' in card
    for part in ('class="welcome-pass-x"', 'class="welcome-pass-h"', 'class="welcome-pass-sub"', 'class="cf-lines"',
                 'class="btn btn-ghost cf-cancel"', 'class="btn btn-primary cf-go"'):
        assert part in card, part
    assert ">Apply without answering<" in card and ">Save and apply<" in card
    # Apply's own path asks first and goes on unless the person closed it
    assert 'if (B().askCheck && (await B().askCheck()) === "cancel") return;' in WS


def test_the_panel_words():
    assert 'T("asks.title", "Add to your resume")' in WS
    assert "Questions from Maud" not in WS + APP + HTML
    # (2026-12-21) a tick list, as in the chat: tick, then one Add
    assert 'T("asks.skillsLine", "Have you used any of these? Tick the ones you have, then press Add.")' in WS
    assert 'data-ask-tick=' in WS and 'data-ask-addmany' in WS and "B().asksAddMany(terms, declined)" in WS
    # No thanks and None of these are real outlined buttons, not text links
    assert 'class="btn btn-ghost btn-sm" data-ask-op="skills_done"' in WS
    assert 'class="btn btn-ghost btn-sm" data-ask-proj="decline"' in WS
    assert 'class="btn btn-primary btn-sm" data-ask-proj=' in WS


def test_a_skill_added_from_the_bubble_keeps_the_person_on_the_job_site():
    # the add's new PDF goes to the panel quietly while the job's site is open (no flip to the Resume tab)
    block = _block()
    assert "ASKS_QUIET += 1" in block and "ASKS_QUIET - 1" in block
    state = APP[APP.index("  function applyState(st) {"):APP.index("// Maud's questions for this resume")]
    assert "ASKS_QUIET > 0 && Panel.applyOn && Panel.applyOn()" in state
    assert "(wsTake || bgHold || onSite" in state and ") && Panel.noteQuiet" in state


def test_the_bubble_steps_aside_while_the_apply_check_is_open():
    block = _block()
    bubble = block[block.index("function asksBubble()"):]
    assert 'document.getElementById("askCheck")' in bubble and "pop && !pop.hidden" in bubble
    check = block[block.index("function askCheck()"):block.index("function askCheckPaint()")]
    assert "orbPush()" in check
    close = block[block.index("function askCheckClose("):]
    assert "orbPush()" in close[:400]


def test_the_questions_move_when_the_pages_area_changes_not_only_the_window():
    assert "new ResizeObserver(() => askRoomCheck())" in WS


def test_the_apply_check_opens_with_no_ring_on_a_button():
    # the card takes the focus on open (tabindex=-1); rings show for keyboard focus only
    assert re.search(r'class="welcome-pass cf ack" tabindex="-1" role="dialog"', HTML)
    check = _block()[_block().index("function askCheck()"):_block().index("function askCheckPaint()")]
    assert 'ackEl.querySelector(".welcome-pass")?.focus()' in check and '"#askCheckSkip")?.focus()' not in check
    css = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
    assert ".welcome-pass.ack:focus { outline: none; }" in css
    assert ".ack .cf-cancel:focus:not(:focus-visible) { box-shadow: none; }" in css


def _fn(src: str, name: str) -> str:
    i = src.index(f"function {name}(")
    return src[i:src.index("\n  }\n", i)]


def test_maud_writes_while_a_skill_or_project_goes_in():
    # (2026-12-16, Kofi) adding a skill rewrites the resume: the writing scene plays from the add's
    # turn in the queue to its end, failure included
    add = _fn(APP, "kwAdd")
    assert "orbWriting(+1);" in add
    assert "try { await kwAddNow(term); } finally {" in add and "orbWriting(-1);" in add
    assert add.index("orbWriting(+1)") > add.index("KW_QUEUE.then(")
    # swapping or building projects rewrites it too; No thanks does not
    proj = _fn(APP, "asksProject")
    assert 'const writes = choice !== "decline"' in proj
    assert "if (writes) orbWriting(+1);" in proj and "finally { if (writes) orbWriting(-1); }" in proj
