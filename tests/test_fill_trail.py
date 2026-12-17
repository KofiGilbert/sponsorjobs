"""The fill's trail and the hand-over note (2026-12-02, the owner).

* During a fill the Orb's bubble (a copy of the Browser bar, ui/static/orb_core.js) is ONE bubble
  that updates in place. (2026-12-03, the owner: "no ticks, no stacked list") ONE line, the step
  now, like a status line: the old line fades out as the new one fades in (a plain swap under
  reduced motion), each change at least 2 s on screen, paused while the pointer rests on it
  (ui/static/fill_trail.js, drawn by app.js trailDraw). The same steps go to the main chat as a
  kept checklist (the resume builder's bmStepsHTML). The fill's last line (what needs the person)
  replaces the trail; "Got it. Carrying on." when the person answers one.
* A field handed over after two tries carries WHY and a SUGGESTION to the needs line
  (TailorAutofill.noteNeeds, guideEnd / needsStep / the needs event: why, why_code, suggest).

The browser checks: tests/js/test_fill_trail.js (the queue, in a real headless Chromium too) and
tests/js/test_nested_prompt.js (the walk's two different tries, the trail's events, the note).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
ORB = (ROOT / "ui" / "static" / "orb.js").read_text(encoding="utf-8")
ORB_CSS = (ROOT / "ui" / "static" / "orb.css").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
GUIDED = (ROOT / "shell-electron" / "guided.js").read_text(encoding="utf-8")

try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore

browser = pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                             reason="needs node + playwright (shell-electron devDependency)")


@browser
def test_the_trail_queue_and_the_bubble_in_a_real_page():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_fill_trail.js")], capture_output=True,
                         text=True, timeout=180, env=env)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0 and summary.endswith(", 0 failed"), out.stdout[-3000:] + out.stderr[-2000:]


def test_the_trail_script_loads_before_the_app():
    a = INDEX.index("filename='fill_trail.js'")
    assert a < INDEX.index("filename='app.js'")


def test_the_bar_goes_through_the_trail_while_a_fill_runs():
    # every say() waits for the trail's last line; the trail draws through sayNow
    assert re.search(r"function say\(msg\) \{\s*if \(FILL_TRAIL && msg && !msg\.trail && FILL_TRAIL\.busy\(\)\)", APP)
    assert "function sayNow(msg)" in APP and "trailDraw(bar, m.trail, before, m.actions)" in APP
    # the walk's per-field "Filling 5" line is gone; the trail's events go to trailOn
    assert "if (info.trail) { trailOn(info); return; }" in APP
    assert '"Filling " + i' not in GUIDED and "deps.say({ guide:" not in GUIDED
    # the finishing agent tells its steps on the trail; any other agent line waits for the trail's turn
    assert "if (!agentTrail(info)) {" in APP and "FILL_TRAIL.end({ agentInfo: info })" in APP
    assert "if (m.agentInfo) { AGENT_BAR_AT = Date.now(); aaAgentBar(m.agentInfo); return; }" in APP
    # the Orb reads a trail as work (never as "needs you" from the word "answers")
    assert 'spin: !!bar.querySelector(".act-spin, .bb-trail")' in APP


def test_the_chat_keeps_the_same_steps_with_the_builders_checklist():
    assert "bmStepsHTML(FILL_CHAT.steps.map(" in APP
    assert "now || ev.literal ? ev.verb : feedPast(ev.verb)" in APP      # a step's own words, never re-tensed


def test_hover_pauses_the_trail_in_the_bubble_and_on_the_bar():
    assert 'S.event({ kind: "hover", on: true })' in ORB and 'S.event({ kind: "hover", on: false })' in ORB
    assert 'd.kind === "hover"' in APP and "FILL_TRAIL.hover(!!d.on)" in APP
    assert '$("#bbFill")?.addEventListener("mouseenter"' in APP


def test_one_line_crossfades_and_reduced_motion_swaps_plainly():
    for css in (CSS, ORB_CSS):
        m = re.search(r"@media \(prefers-reduced-motion: no-preference\) \{\s*[^{}]*\.bb-tr\.is-new \{ animation: [\w-]+ 250ms", css)
        assert m, "the fade in only when motion is welcome, about 250 ms"
        assert re.search(r"\.bb-tr\.is-out \{ animation: [\w-]+ 250ms", css), "the old line fades out as long"
        # (2026-12-03, frame by frame) never an empty bubble: the old line is gone at 60%, the new one
        # starts at 40%, so they pass each other; a trail's first line fades in at once
        assert re.search(r"@keyframes [\w-]+ \{ 0%, 40% \{ opacity: 0; transform: translateY\(6px\); \}", css)
        assert re.search(r"@keyframes [\w-]+ \{ 0% \{ opacity: 1; transform: none; \} 60%, 100% \{ opacity: 0;", css)
        assert re.search(r"\.bb-tr\.is-first \{ animation: [\w-]+ 150ms", css)
        assert re.search(r"@media \(prefers-reduced-motion: reduce\) \{ [^{}]*\.bb-tr\.is-out \{ display: none; \}", css), "a plain swap"
        # the old and the new line share one place: the bubble never grows a second line
        assert re.search(r"\.bb-tr \{ grid-area: 1 / 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;", css)
        assert "bb-tr-mk" not in css and "is-done" not in css.split(".bb-tr {")[1][:400]
    assert "bb-tr-mk" not in APP and 'out.className = "bb-tr is-out"; out.setAttribute("aria-hidden", "true");' in APP


def test_got_it_and_the_hand_over_note_on_the_needs_line():
    assert 'FILL_TRAIL.hold({ line: T("trail.gotIt", "Got it. Carrying on.") })' in APP
    assert "needsLineFor(needs, g.label, 0, g)" in APP
    assert 'T("fill.whyPick", "Please pick {s} here")' in APP
    # the agent's guided ask names it the same way
    assert "needsLineFor(g.n - g.i + 1, what, 0, g)" in APP


def test_every_trail_string_is_in_every_language():
    keys = ["trail.read", "trail.readDone", "trail.check", "trail.checkDone", "trail.page", "trail.thisPage",
            "trail.filled", "trail.filledLeft", "trail.left", "trail.head", "trail.headDone", "trail.gotIt", "trail.filling",
            "fill.why.list", "fill.why.box", "fill.why.wrong", "fill.why.wrongPick", "fill.whyPick", "fill.whyEnter", "fill.needsWhy", "fill.siteSays", "fill.siteMarked", "fill.checkThis", "fill.noAnswer", "fill.whatIDid",
            "trail.filledYours", "trail.yours"]
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        for k in keys:
            assert d.get(k), (lang, k)
            for ph in re.findall(r"\{\w\}", json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))[k]):
                assert ph in d[k], (lang, k, ph)


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_trail_words_from_the_shell():
    script = ("const g=require(process.argv[1]);console.log(JSON.stringify([g.trailWords({op:'step',kind:'read'}),"
              "g.trailWords({op:'done',kind:'section',name:'Contact details',filled:6}),"
              "g.trailWords({op:'done',kind:'section',name:'',page:2,filled:3,left:2,yours:['Gartner license user','non-compete']}),"
              "g.trailWords({op:'step',kind:'check'}),g.handNote({op:'select'},'Job Board > LinkedIn'),"
              "g.handNote({op:'fill'},'x'.repeat(90))]))")
    out = json.loads(subprocess.run(["node", "-e", script, str(ROOT / "shell-electron" / "guided.js")],
                                    capture_output=True, text=True, check=True).stdout)
    # (2026-12-03, the owner: never a bare count) which ones are the person's, by name
    assert out[:4] == ["Reading the page", "Contact details: 6 filled", "Page 2: 3 filled; yours: Gartner license user, non-compete", "Checking your answers"]
    assert out[4] == {"why": "I couldn't work this list", "why_code": "list", "suggest": "Job Board → LinkedIn"}
    assert out[5]["why_code"] == "box" and out[5]["suggest"] == ""       # a long answer is not suggested
    for w in out[:4]:
        assert len(w.split()) <= 10


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_orb_with_its_bubble_stays_in_its_corner_while_a_field_is_filled_under_it():
    # (2026-12-03, Kofi: "stop shifting the orb around") a field under the corner moves nothing
    pane = {"x": 1000, "y": 90, "width": 850, "height": 1000}
    field = {"x": 1500, "y": 960, "width": 300, "height": 40}           # the field the pointer is on
    script = ("const {orbRect}=require(process.argv[1]);"
              "console.log(JSON.stringify(orbRect(JSON.parse(process.argv[2]))))")
    args = {"anchor": pane, "offset": None, "content": {"w": 330, "h": 120}, "win": {"width": 1893, "height": 1183},
            "zoom": 1, "avoid": [field]}
    r = json.loads(subprocess.run(["node", "-e", script, str(ROOT / "shell-electron" / "orb_view.js"), json.dumps(args)],
                                  capture_output=True, text=True, check=True).stdout)
    args2 = dict(args, avoid=[])
    r2 = json.loads(subprocess.run(["node", "-e", script, str(ROOT / "shell-electron" / "orb_view.js"), json.dumps(args2)],
                                   capture_output=True, text=True, check=True).stdout)
    assert not r["moved"] and r["rect"] == r2["rect"], r


def _fn(src: str, head: str) -> str:
    """One top-level function (or const array) of app.js, by its first line, to its closing line."""
    i = src.index(head)
    end = src.index("\n  }\n", i) if head.startswith("  function") else src.index("\n  ];\n", i)
    return src[i:end + 5]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_merged_needs_line_names_the_field_says_why_and_suggests():
    # (with #398) "One for you: <the field>. I've pointed to it." + the hand-over note
    code = "\n".join([
        "const T = (k, f) => f;",
        _fn(APP, "  const ASK_SHORT = ["), _fn(APP, "  function askShort(q) {"),
        _fn(APP, "  function sentenceJoin(q, rest) {"), _fn(APP, "  function yoursWhy(d) {"), _fn(APP, "  function needsLine(n, label, i, d) {"), _fn(APP, "  function allFilledLine(button) {"),
        _fn(APP, "  function needsNote(d) {"), _fn(APP, "  function needsLineFor(n, label, i, d) {"),
        APP[APP.index("  const REASON_WORDS = {"):APP.index("  // one item of Maud's needs list")],
        "const d = { why: \"I couldn't work this list\", why_code: 'list', suggest: 'Job Board \\u2192 LinkedIn' };",
        "console.log(JSON.stringify([needsLineFor(1, 'How Did You Hear About Us?', 0, d),",
        "  needsLineFor(3, 'Phone Number', 1, {}), allFilledLine('Save and Continue'),",
        "  needsLineFor(1, 'Postal Code', 0, { why: \"I couldn't fill this box\", why_code: 'box', suggest: '60601' }),",
        "  needsLineFor(1, 'Email address', 0, { marked: true, filled: true, site_error: 'Invalid input. Please check your information and try again.' }),",
        "  needsLineFor(1, 'Email address', 0, { marked: true, filled: true }), needsLineFor(1, 'Email address', 0, { filled: true }),",
        "  needsLineFor(1, 'How Did You Hear About Us?', 0, { why: 'No saved answer for how you heard. Pick it here.', why_code: 'theirs', suggest: '' }),",
        "  needsLineFor(1, 'Phone Number', 0, { why: 'The site kept an old answer', why_code: 'stale', suggest: '' }),",
        "  needsLineFor(1, 'State', 0, { why: \"I couldn't pick Illinois. Pick it here\", why_code: 'wrong', suggest: 'Illinois' }),",
        "  needsLineFor(1, 'State', 0, { why: \"I couldn't pick the right choice. Pick it here\", why_code: 'wrong', suggest: '' })]));",
    ])
    out = json.loads(subprocess.run(["node", "-e", code], capture_output=True, text=True, check=True).stdout)
    # (the owner) honest: what it could not work, the answer it meant, then the pointer
    # (2026-12-03, the owner) the field by name first, never a count
    # (2026-12-03) one sentence: never "?:"
    assert out[0] == "How you found the job? I couldn't work this list. Please pick Job Board \u2192 LinkedIn here."
    # (2026-12-10, Walmart) never "this one's yours": why, and what to do
    assert out[1] == "Phone Number: I don't have an answer for this. Fill it in here."
    assert out[2] == "I filled it all. Check it, then press Save and Continue"      # Maud's voice (2026-12-17)
    assert out[3] == "Postal Code: I couldn't fill this box. Please enter 60601 here."
    assert out[4] == ("Email address: the site says \u201cInvalid input. Please check your information and try again.\u201d "
                      "Fix it here, then carry on.")
    assert out[5] == "Email address: the site marks this as wrong. Check it here and fix it."
    assert out[6] == "Email address: check this answer here and change it if it's wrong."
    # (2026-12-12, Braze) a saved-answers-only question says so, never "I couldn't work this list";
    # a note with its own words keeps them
    assert out[7] == "How you found the job? No saved answer. Pick it here."
    assert out[8] == "Phone Number: the site kept an old answer."
    # (2026-12-14, The Home Depot's State) a wrong pick that would not come off names the answer meant,
    # once, never only "I picked the wrong choice and couldn't undo it"
    assert out[9] == "State: I couldn't pick Illinois. Pick it here."
    assert out[10] == "State: I couldn't pick the right choice. Pick it here."
    assert not any("yours" in x for x in out)


def test_the_agents_generic_status_never_becomes_a_trail_line_and_stop_is_one_small_button():
    i = APP.index("  function agentTrail(info) {")
    body = APP[i:APP.index("\n  }\n", i)]
    assert "!e.transient && !TRAIL_GENERIC.test(String(e.verb || \"\"))" in body
    assert "reading|working|thinking|deciding|waiting|looking|checking" in APP
    # Stop: a square and its word in the button (2026-12-07, the owner: a Stop he can find), never a
    # word on the trail's lines
    assert 'b.className = "bb-tr-stop"; b.setAttribute("aria-label", a.label); b.title = a.label;' in APP
    assert 'w.className = "bb-tr-stop-tx"; w.textContent = a.label; b.appendChild(w);' in APP
    assert "b.textContent = a.label" not in APP[APP.index("  function trailDraw("):APP.index("  var FILL_TRAIL")]
    assert "!FILL_TRAIL.ending()" in APP                     # the safety net never wipes the last line


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_an_agent_step_is_a_whole_phrase_of_at_most_8_words_and_past_when_done():
    def grab(head):
        i = APP.index(head)
        return APP[i:APP.index("\n  }\n", i) + 4]
    feed = APP[APP.index("  const FEED_PAST = {"):APP.index("  const FEED_MARK")]
    code = "\n".join([
        feed,
        APP[APP.index("  const TRAIL_HANG"):APP.index("  function trailPhrase")], grab("  function trailPhrase(raw) {"),
        APP[APP.index("  const TRAIL_IRREG"):APP.index("  function trailPast")], grab("  function trailPast(text) {"),
        "const xs = ['Declining cookies and correcting the previous-employee radio to No',"
        " 'Typing the saved answer into the How Did You Hear combobox to', 'Opening the options list', 'Setting the start date'];",
        "console.log(JSON.stringify(xs.map((x) => [trailPhrase(x), trailPast(trailPhrase(x))])));",
    ])
    out = json.loads(subprocess.run(["node", "-e", code], capture_output=True, text=True, check=True).stdout)
    assert out == [["Declining cookies", "Declined cookies"], ["Typing the saved answer", "Typed the saved answer"],
                   ["Opening the options list", "Opened the options list"], ["Setting the start date", "Set the start date"]]
    for phrase, _ in out:
        assert len(phrase.split()) <= 8


def test_the_end_line_is_final_and_waits_for_the_finish():
    """(2026-12-02, U.S. Bank) "All filled" showed, then a stale "My Information…" replaced it while the
    finish after Autofill kept going."""
    i = APP.index("  function trailOn(info) {")
    body = APP[i:APP.index("\n  }\n", i)]
    assert "if (TRAIL_CLOSED) {" in body and "Number(tr.page) !== TRAIL_PAGE" in body
    assert "TRAIL_CLOSED = true; AGENT_LIVE = false;" in APP                 # guideSay: the end line
    assert "if (AGENT_LIVE) return;" in APP                                  # no "All filled" while it runs
    assert "if (TRAIL_CLOSED) return true;" in APP                           # no agent line after the end
