"""The read-back and the honest answers (2026-12-02, U.S. Bank's Workday, live: the walk left "Yes"
on "Have you previously worked ... for U.S. Bank?" while its log said "took", then put the
person's own email into "What was your work email? (ie, john.smith@usbank.com)").

tests/js/test_readback.js (real headless Chromium): after every try the field's answer is read
back and compared with the answer meant; a wrong one is undone (the meant one, else cleared) and
handed over honestly; the how-did-you-hear prompt's two levels (Job Boards, then the board or
Other) are accepted by the read-back; a wrong pill goes with its own delete.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from autoapply import planner

ROOT = Path(__file__).resolve().parents[1]

try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_the_read_back_in_a_real_page():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_readback.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0 and summary.endswith(", 0 failed"), out.stdout[-3000:] + out.stderr[-2000:]


@pytest.mark.parametrize("label", ["What was your work email? (ie, john.smith@usbank.com)", "Your work email",
                                   "Former employee email", "Corporate email address"])
def test_an_email_at_an_employer_is_never_the_persons_own(label):
    assert planner.contact_key(label) == ""


@pytest.mark.parametrize("label", ["Email Address", "Email", "Personal email", "E-mail"])
def test_the_persons_own_email_still_is(label):
    assert planner.contact_key(label) == "email"


USB = ["Campus Recruiting", "Internal", "Job Boards", "Referral",
       "Job Boards > LinkedIn", "Job Boards > Indeed", "Job Boards > Glassdoor", "Job Boards > Other"]


@pytest.mark.parametrize("source, want", [("", "Job Boards > Other"), ("adzuna", "Job Boards > Other"),
                                          ("linkedin", "Job Boards > LinkedIn"), ("indeed", "Job Boards > Indeed")])
def test_how_did_you_hear_on_two_levels(source, want):
    """(the owner) the job-board category, then the board the job came from when it is listed, else
    that category's Other (SponsorJobs is never listed)."""
    assert planner.heard_answer(USB, source) == want


def test_how_did_you_hear_with_one_level_or_its_second_not_read():
    assert planner.heard_answer(["Campus Recruiting", "Job Boards", "Referral"], "linkedin") == "Job Boards"
    assert planner.heard_answer(["Friend", "Employee referral"], "") is None


def test_a_saved_answer_wins_over_common_sense():
    from autoapply.fields import FormField
    from autoapply.planner import KnownContext, plan_known

    class Lib:
        def lookup(self, q):
            return {"answer": "Job Boards > Glassdoor", "key": "k"} if "hear" in q.lower() else None

        def best(self, k):
            return None

    res = plan_known([FormField("h", "How Did You Hear About Us?", "select", options=USB, required=True)],
                     KnownContext(library=Lib(), job_source="linkedin"))
    assert [a.value for a in res.actions] == ["Job Boards > Glassdoor"]


def test_one_run_per_pane_in_the_shell_and_the_app():
    """(2026-12-02, U.S. Bank: a page-watch walk and the person's Autofill walked the same page at
    once and truncated the address and the phone)"""
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert "alive: () => !wc.isDestroyed() && run === _walkRun," in main
    assert 'return { ok: false, reason: "superseded", page };' in main
    assert 'if (report && report.reason === "superseded") return report;' in main
    assert "agent.stop();" in main[main.index("async function assistApply(opts) {"):][:1200]   # a new Autofill ends the old finish
    assert "return ++FILL_RUN;" in app and "const myRun = fillRunStart();" in app and 'if (r && (r.stale || r.reason === "superseded" || r.reason === "page-gone")) return;' in app


# ---- (2026-12-02, U.S. Bank's Application Questions) -------------------------------------------
USB_Q = ('Are you currently authorized for employment in the U.S. without any restrictions to the length of '
         'employment period? (Answer "No" if you are in a non-immigrant status such as H, L, E, TN, B or F, '
         'including OPT, CPT)')


@pytest.mark.parametrize("status, auth, now, want", [
    ("f1_opt", "Yes", "No", "No"), ("f1_stem_opt", "Yes", "No", "No"), ("f1_cpt", "Yes", "No", "No"),
    ("h1b", "Yes", "Yes", "No"), ("green_card", "", "", "Yes"), ("us_citizen", "", "", "Yes")])
def test_unrestricted_in_time_follows_the_status_not_the_sponsorship(status, auth, now, want):
    from autoapply import workauth
    wa = {"countries": {"US": {"status": status, "authorized": auth, "sponsor_now": now, "sponsor_future": ""}}}
    assert workauth.classify(USB_Q) == "authorized_unlimited"
    assert workauth.answer(USB_Q, wa, options=["Yes", "No"], field_type="select") == want


def test_for_any_employer_keeps_its_own_meaning():
    from autoapply import workauth
    q = "Are you legally authorized to work in the United States for any employer?"
    assert workauth.classify(q) == "authorized_unrestricted"


@pytest.mark.parametrize("saved, want", [("85000", "$50,000-$99,999"), ("$85,000", "$50,000-$99,999"), ("85k", "$50,000-$99,999"),
                                         ("150000", "$150,000 or more"), ("20000", "Under $25,000"), ("Negotiable", None)])
def test_a_saved_number_on_a_list_of_ranges(saved, want):
    opts = ["Under $25,000", "$25,000-$29,999", "$30,000-$49,999", "$50,000-$99,999", "$100,000-$149,999", "$150,000 or more"]
    assert planner.literal_for("@desired_salary", saved, opts) == want


def test_one_end_line_and_no_claims_from_the_agent():
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert 'if (info.finish && info.state === "handover") { AGENT_LIVE = false; return; }' in app
    assert "AGENT_TRAIL_PREV = { key, past: text };" in app            # never "Corrected …" unread


def test_a_page_watch_fill_marks_the_orb_typing_and_always_releases_it():
    """(2026-12-02, Kofi: "it filled this last page with its arms folded")"""
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    i = main.index('page_fill: "start"')
    seg = main[i:main.index('page_fill: "end"', i) + 20]
    assert len(seg) < 3000 and "} finally {" in seg and seg.index("} finally {") < seg.index('page_fill: "end"')
    j = app.index("if (info.page_fill) {")
    blk = app[j:j + 900]
    assert 'info.page_fill === "start" && !WATCH_FILL' in blk and "orbFilling(+1)" in blk       # never counted twice
    assert 'info.page_fill === "end" && WATCH_FILL' in blk and "orbFilling(-1)" in blk
    assert "180000" in blk                                                                        # released if the end never comes
    # a middle page's end never says "submit" when its button was not found
    assert 'g.where !== "submit") return T("fill.doneAllGo"' in app


def test_a_saved_self_identification_answer_on_a_list_whose_choices_were_not_read():
    """(2026-12-02, U.S. Bank's Voluntary Disclosures: "Please select your Gender" stayed "Select One"
    though Gender = Male is saved)"""
    from autoapply.fields import FormField
    from autoapply.planner import KnownContext, plan_known

    class Lib:
        def lookup(self, q):
            return {"answer": "Male", "key": "@gender"} if "ender" in q else None

        def best(self, k):
            return {"answer": "Male", "key": "@gender"} if k == "@gender" else None

        get_key = best

    for opts in (["Male", "Female", "Not Declared"], []):
        res = plan_known([FormField("g", "Please select your Gender", "select", options=opts)], KnownContext(library=Lib()))
        assert [(a.op, a.value) for a in res.actions] == [("select", "Male")], opts


def test_the_profiles_answer_on_a_list_whose_choices_were_not_read():
    """(2026-12-02, U.S. Bank's resumed draft: the list already said Yes, its choices were not read
    again, the profile's No came out empty and the wrong Yes stayed)"""
    from autoapply import workauth
    wa = {"countries": {"US": {"status": "f1_opt", "authorized": "Yes", "sponsor_now": "No", "sponsor_future": "Yes"}}}
    assert workauth.answer(USB_Q, wa, options=[], field_type="select") == "No"
    guided = (ROOT / "shell-electron" / "guided.js").read_text(encoding="utf-8")
    assert 'dbg("pre-filled " + lab' in guided and "could not be corrected" in guided       # logged: kept / correcting / couldn't


@pytest.mark.parametrize("label", ["Country Phone Code", "Phone country code", "Dialing code", "Phone Extension"])
def test_a_phone_code_box_never_gets_the_number(label):
    assert planner.contact_key(label) != "phone"


def test_the_walk_types_text_with_real_keys_in_the_shell():
    """(2026-12-02, U.S. Bank's Workday: the boxes showed the text, the site said "required")"""
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    i = main.index("async function typeReal(wc, ref, text, o) {")
    body = main[i:main.index("const TYPE_KEYS_MAX", i)]
    assert "acquireDebugger(wc)" in body and '"Input.dispatchKeyEvent"' in body and "readyBox" in body and "doneBox" in body
    # the page is told it is focused BEFORE the box is focused (an unfocused page gets no focus or
    # blur events, and a real key does not reach its box)
    assert body.index('"Emulation.setFocusEmulationEnabled"') < body.index("readyBox")
    assert '"Input.insertText"' in body and "if (!alive()) return null;" in body         # long answers; a superseded run stops
    assert "typeReal(wc, ref, text, Object.assign({}, o, { alive: () => run === _walkRun }))" in main
    # the whole walk runs with the page taking itself for focused, and always lets go of it
    j = main.index("async function guidedWalk(")
    walk = main[j:main.index("\n}\n", j)]
    assert "const releaseDbg = acquireDebugger(wc);" in walk and "work.stop(); if (releaseDbg) releaseDbg(); }" in walk and "} finally {" in walk


def test_a_page_filled_after_next_finishes_like_autofill_and_its_end_line_uses_the_pages_button():
    """(2026-12-02, Tyson Foods' My Experience: left half empty, and its end line said "click Submit")"""
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    i = main.index('page_fill: "start"')
    seg = main[i:i + 2600]
    assert "const last = recordId != null ? _assistOpts.get(String(recordId)) : null;" in seg
    assert "finishAndEnd(Object.assign({}, last, { recordId, url: wc.getURL() || urlNow }), res)" in seg
    assert "_assistOpts.set(String(opts.recordId)" in main
    # the walk is given the person's history and schools for the boxes the plan leaves
    assert "extraPlan: payload &&" in main and "window.TailorAutofill.historyPlan" in main
    assert "const live = gate ? { left: [...new Set(gate.items)] } : {};" in main      # "From, From" said once
    j = app.index("  function applyMessageFill(r) {")
    body = app[j:app.index("\n  }\n", j)]
    assert 'return msg + " Check it, then carry on with the site\'s own button.";' in body
    assert "[...new Set((r.left || [])" in body
