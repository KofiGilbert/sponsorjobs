"""Autofill: forms inside frames follow the same visible walk (2026-11-26).

iCIMS (and similar) draw the application inside an iframe. The guided walk (top to bottom, in sight,
with the violet pointer, the glow ring, the needs-you Enter flow and the submit guard) reached only
the top page, so a frame's form was filled by the engine's frame pass out of sight. Now a frame's
fields join the same walk: same-origin frames through the top page's own engine, frames another
origin serves through their own engine (CDP isolated world; a frame in its own process through its
own target), with the ONE pointer drawn on the top page where the person sees the field. The walk
itself runs in a real Chromium with site isolation: tests/js/test_frame_walk.js (below).
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN = ROOT / "shell-electron" / "main.js"
CORE = ROOT / "extension" / "autofill_core.js"

try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore

browser = pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                             reason="needs node + playwright (shell-electron devDependency)")


@browser
def test_the_walk_inside_cross_origin_and_same_origin_frames_in_a_real_page():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_frame_walk.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


@browser
def test_the_final_check_in_a_real_page_and_frame():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_final_gate.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def test_the_end_message_comes_from_the_final_check_only():
    """Instacart's Canada posting: the bubble said "Filled 18. Check it, then submit" while a required
    question inside the frame was still empty. The end is now made from the final check (top page +
    every frame): any required field empty or wrong makes it a needs-you end, and "Filled N" is the
    check's count; "All done" from one place waits for the check too."""
    main = MAIN.read_text(encoding="utf-8")
    end = _between(main, "async function guideEnd(r) {", "\n}\n")
    assert "gate = await finalGate(wc)" in end and "guide.verified = gate.filled" in end
    # (2026-12-03) an assessment's step stays one: its own error is about the assessment, not a field
    assert 'if (gate.needs && guide.where !== "needs" && guide.where !== "assessment") { guide.where = "needs";' in end
    gate = _between(main, "async function finalGate(wc) {", "\n}\n")
    assert "frames.axTagRequired(cdp, undefined)" in gate and "c.js(GATE_JS" in gate
    say = _between(main, "async function sayNeeds(wc, d) {", "\n}\n")
    assert "await finalGate(wc)" in say and "guideStepIn(wc, 0)" in say
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    line = _between(app, "function guideLine(r) {", "\n  }\n")
    assert "g.verified != null ? Number(g.verified)" in line


def _between(text: str, start: str, end: str) -> str:
    i = text.index(start)
    return text[i:text.index(end, i)]


def test_a_walked_page_fills_nothing_in_its_frames_out_of_sight():
    main = MAIN.read_text(encoding="utf-8")
    run = _between(main, "async function runAutoApplyOnPane", "// ------------------------------------------------------------- multi-page forms")
    # the frames are opened and prepared BEFORE the walk, and handed to it
    walk_at = run.index("walked = await guidedWalk(")
    assert run.index("fr = await openFrameSession(wc);") < walk_at
    assert run.index("walkFrames = await prepareWalkFrames(fr);") < walk_at
    assert "walkFrames, fr, payload)" in run[walk_at:walk_at + 280]   # (and the profile's history)
    # after a walk: no engine pass, no form read, no plan in the frames (the out-of-sight pass)
    assert "if (havePayload && !walked && !noFrameFill) {" in run
    assert "if (!walked && !noFrameFill) for (const ctx of liveFrames) fields = fields.concat(await readForm(" in run
    # the frames' required empties are outlined and their Submit guarded
    assert "for (const ctx of liveFrames) await fr.eval(ctx, outline);" in run
    assert 'for (const ctx of liveFrames) await fr.eval(ctx, "window.TailorAutofill.armSubmitGuard()");' in run
    # the person's turn keeps the frames (Enter flow, pointer on Submit), let go on Done
    assert "holdGuideFrames(wc, fr, held, { url, recordId })" in run
    # a fill that does not walk (the agent's plain retry) keeps the person's frame fields reachable
    assert "releaseGuideFrames()" not in run
    step = _between(main, "async function guideStepIn(wc, dir) {", "\n}\n")
    assert "c.js(`window.TailorAutofill.needsStep(${d})`" in step
    assert "guided.bringIntoSight(top, c, r.ref)" in step      # Next / Previous scroll the top page too


def test_frames_only_report_signals_to_the_one_sent_detector():
    """A frame's Submit, its confirmation and its form coming back empty are SIGNALS for
    shell-electron/sent_detect.js; the frame code never announces a submission itself."""
    main = MAIN.read_text(encoding="utf-8")
    held = _between(main, "function holdGuideFrames(", "function releaseGuideFrames()")
    assert "announceSubmitted" not in held and "/api/autofill/applied" not in held
    assert "frameSignals.createFrameSignalReader" in held
    sig = (ROOT / "shell-electron" / "frame_signals.js").read_text(encoding="utf-8")
    assert 'require("./sent_detect").signal' in sig and "announceSubmitted" not in sig
    for kind in ('kind: "submit-click"', 'kind: "page", how: "marker"', 'kind: "form-reset"'):
        assert kind in sig


def test_no_fill_of_a_shown_page_runs_out_of_sight():
    """Every fill the person can see is the visible walk: the agent's retry after writing a cover
    letter, the next page after the person's Next, and the old direct routes; and a guided fill
    whose walk could not run fills nothing in frames."""
    agent = (ROOT / "shell-electron" / "agent.js").read_text(encoding="utf-8")
    for call in agent.split("deps.runAutoApplyOnPane(recordId, {")[1:]:
        assert "guided: !quiet" in call.split("}")[0], call[:160]
    main = MAIN.read_text(encoding="utf-8")
    for call in main.split("runAutoApplyOnPane(recordId, ")[1:]:
        # the caller's own options passed on (a rerun after a saved sign-in keeps its guided flag)
        if call.startswith("opts)") or call.startswith("Object.assign({}, opts, {"):
            continue
        assert "guided: true" in call.split("}")[0], call[:120]
    run = _between(main, "async function runAutoApplyOnPane", "// ------------------------------------------------------------- multi-page forms")
    assert "const noFrameFill = !!opts.guided && !walked;" in run
    assert "if (havePayload && !walked && !noFrameFill) {" in run


def test_a_frame_never_draws_its_own_pointer_and_never_submits():
    core = CORE.read_text(encoding="utf-8")
    relay = _between(core, "function relayPointer()", "function relayTake(")
    assert "P.at = " in relay and "P.point = " in relay and "P.hide = " in relay   # kept, not drawn
    guard = _between(core, "function armSubmitGuard()", "function guardDoc(")
    assert "searchRoots()" in guard and "nodeType === 9" in guard                  # every same-origin document
    frames_js = (ROOT / "shell-electron" / "frames.js").read_text(encoding="utf-8")
    assert "captcha" in frames_js.lower()                                         # captcha frames are never entered
    guided = (ROOT / "shell-electron" / "guided.js").read_text(encoding="utf-8")
    assert "click()" not in guided and "requestSubmit" not in guided
