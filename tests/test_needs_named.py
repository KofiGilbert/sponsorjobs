"""Name the field that needs the person (2026-12-02, U.S. Bank's Workday page 2).

The bar and the Orb said "Page 2: filled 8. 1 need you" with the field ("How Did You Hear About
Us?") hidden under Details, although the field already held "Career Builder". The owner: "why don't
we just tell the user which one they need to fill". Now every page's fill (Autofill's, the page the
shell fills after the person's Next, the finishing agent's) ends the same way: the live final
check on the page, the pointer on the first field left and the bar naming it ("One for you: how
you found the job? I've pointed to it."), else "All filled. Check it, then press Save and
Continue" with the pointer on the page's own button. The page side runs in a real Chromium:
tests/js/test_needs_named.js.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")

try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore

browser = pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                             reason="needs node + playwright (shell-electron devDependency)")


@browser
def test_the_page_names_the_field_and_follows_it_live():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_needs_named.js")], capture_output=True,
                         text=True, timeout=180, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def _bar(cases):
    """app.js's guideLine / needsLine / allFilledLine under node (cut out of the file), with the
    English fallbacks for T."""
    i = APP.index("  function guideLine(r) {")
    j = APP.index("  let GUIDE_MSG = null;", i)
    src = ("const T = (k, f) => f;\n" + APP[i:j] + "\nconst cases = " + json.dumps(cases) + ";\n"
           "process.stdout.write(JSON.stringify(cases.map(([fn, args]) => ({guideLine, needsLine, allFilledLine})[fn](...args))));")
    out = subprocess.run(["node", "-e", src], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_bar_names_the_field_never_a_count_alone():
    heard = "How Did You Hear About Us?"
    got = _bar([
        # the page's end: one left, named in plain words (askShort)
        ["guideLine", [{"filled": 8, "left": [heard], "guide": {"where": "needs", "needs": 1, "label": heard, "verified": 8}}]],
        # several: the count and the first one
        ["guideLine", [{"filled": 6, "guide": {"where": "needs", "needs": 3, "label": "Phone Number", "verified": 6}}]],
        # Previous / Next: the one the pointer is on now
        ["needsLine", [3, "Phone Number", 1]],
        # the live check found nothing left (the snapshot's field was answered): the page's own button
        ["guideLine", [{"filled": 8, "left": [], "guide": {"where": "next", "needs": 0, "button": "Save and Continue", "verified": 9}}]],
        ["guideLine", [{"filled": 4, "guide": {"where": "submit", "needs": 0, "button": "Submit", "verified": 4}}]],
        # no pointer at all (no final check): still the field by name, never "1 need you"
        ["guideLine", [{"filled": 8, "left": [heard]}]],
        ["allFilledLine", ["Save and Continue"]],
    ])
    # (2026-12-03, the owner: no bare counts, on every needs line) the field by name first
    # (2026-12-03) one sentence, never "?:"
    # (2026-12-10, Walmart) never the bare hand-back: why, and what to do
    assert got[0] == "How Did You Hear About Us? I don't have an answer for this. Fill it in here."
    assert got[1] == "Phone Number: I don't have an answer for this. Fill it in here."
    assert got[2] == "Phone Number: I don't have an answer for this. Fill it in here."
    assert got[3] == "I filled it all. Check it, then press Save and Continue"     # Maud's voice (2026-12-17)
    assert got[4] == "I filled it all. Check it, then press Submit"
    assert got[5] == "How Did You Hear About Us? I don't have an answer for this. Fill it in here."
    assert got[6] == "I filled it all. Check it, then press Save and Continue"
    for line in got:
        assert "need you" not in line and "Details" not in line and "for you" not in line and "?:" not in line


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_a_box_is_named_by_its_own_label():
    """(Mass General Brigham, live) "worked here before?: this one is yours" lost the employer;
    (2026-12-24, Schonfeld) a notice-period box was called "start date?". The box's own label."""
    i = APP.index("  function askShort(q) {")
    j = APP.index("  let GUIDE_MSG = null;", i)
    k = APP.index("  function sentenceJoin(q, rest) {")
    k2 = APP.index("  function allFilledLine(button) {", k)
    src = ("const T = (k, f) => f; const FILL_CTX = { company: 'Mass General Brigham' };\n" + APP[i:j] + APP[k:k2]
           + "\nprocess.stdout.write(JSON.stringify([needsLine(1, \"If you are currently working or have worked at one of the Mass General Brigham "
           "affiliates listed below, please select 'Yes'\", 0), needsLine(1, 'What is your notice period?', 0)]));")
    out = subprocess.run(["node", "-e", src], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    got = json.loads(out.stdout)
    assert got[0].startswith("If you are currently working or have worked at one of the Mass General Brigham affiliates listed...")
    assert got[1] == "What is your notice period? I don't have an answer for this. Fill it in here."


def test_the_page_after_next_ends_like_autofill():
    # the page watch fills quietly, then runs the same end as Autofill and sends it as page_end
    i = MAIN.index("const next = st.page + 1;")
    watch = MAIN[i:i + 6000]
    assert "fromWatch: true, pointer: true, guided: true, quiet: true" in watch
    # (2026-12-02) the same end as Autofill: its finish when Autofill was asked to finish, then guideEnd
    assert "await guideEnd(res)" in watch and "await finishAndEnd(" in watch and "page_end: e2" in watch
    # Autofill's own first page: no count line before its end either
    assert "runAutoApplyOnPane(recordId, { pointer: true, guided: true, quiet: true })" in MAIN
    # the end's list is the live one, and it carries the page's button words
    assert "left: [...new Set(gate.items)]" in MAIN and 'button: g.button || ""' in MAIN
    # the bar: page_end goes through guideSay (Previous / Next / Done, live needs updates)
    k = APP.index("if (info.page_end) {")
    assert "guideSay(info.page_end)" in APP[k:k + 200]
    assert APP.index("if (info.page_end) {") < APP.index('if (info.guide) { say({ line: info.message }); return; }')
    # the live "nothing left" line names the page's button
    assert 'line: allFilledLine(d.button || "")' in APP
    assert "fill.pageSome" not in APP


def test_the_grammar_is_right_in_every_language():
    locs = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (ROOT / "ui" / "static" / "locales").glob("*.json")}
    for lang, d in locs.items():
        for k in ("fill.allFilled", "fill.doneSome", "fill.doneSomeOne", "aa.sum.needsOne"):
            assert k in d, (lang, k)
        assert "fill.pageSome" not in d, lang
        # (2026-12-24) the "needs you" lines no code read are gone from every language
        for k in ("fill.needsOne", "fill.needsMany", "fill.needsAt", "fill.needsWhy", "fill.allDone"):
            assert k not in d, (lang, k)
        assert "{b}" in d["fill.allFilled"], lang
    en = locs["en"]
    assert en["aa.sum.needsOne"] == "1 needs you"
    assert '"aa.sum.needsOne", "1 needs you"' in APP


def test_a_job_page_with_side_widgets_is_the_job_page():
    """(2026-12-02, Chewy) a job-alert box and a chat widget on a job page are not the application:
    the page ends on its own Apply button ("This is the job page. Click Apply Now to start your
    application"), and a chat widget's frame is never filled, walked or read."""
    i = MAIN.index("async function openFrameSession(wc) {")
    assert "sideFrame(" in MAIN[i:i + 2000]
    got = _bar([["guideLine", [{"filled": 0, "ok": False, "reason": "not-a-form",
                                "guide": {"where": "start", "needs": 0, "button": "Apply Now", "verified": 0}}]]])
    assert got[0] == "This is the job page. Click Apply Now to start your application"
    for p in (ROOT / "ui" / "static" / "locales").glob("*.json"):
        d = json.loads(p.read_text(encoding="utf-8"))
        assert "{b}" in d["fill.startHereBtn"], p.stem
    core = (ROOT / "extension" / "autofill_core.js").read_text(encoding="utf-8")
    assert "if (sideWidget(el)) return;" in core                 # never offered to the plan
    assert "if (jobPageOnly()) return false;" in core            # whatever system runs the site

