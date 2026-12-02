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
    assert "return ++FILL_RUN;" in app and "const myRun = fillRunStart();" in app and 'if (r && (r.stale || r.reason === "superseded")) return;' in app
