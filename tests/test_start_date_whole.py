"""A start date as a whole date (2026-12-14, Primerica's Workday "Application Questions").

"What is your desired start date?" is a Month / Day / Year box (MM/DD/YYYY). The plan gave only the
month (the saved availability, "March"), so the walk typed "03" and nothing else, and the finish
typed into it three times and left it empty. Now the plan carries the whole date beside its words
(``when``, autoapply/commonsense.py start_date_when): the saved availability made into one, or with
nothing saved two weeks from today. A date the plan still gives only part of is the person's, named,
never half typed. tests/js/test_start_date_whole.js types all three parts on a real page.
Made-up values only.
"""
from __future__ import annotations

import datetime as dt
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from autoapply import commonsense as C
from autoapply.answers import AnswerLibrary
from autoapply.fields import FormField
from autoapply.planner import KnownContext, plan_known

ROOT = Path(__file__).resolve().parents[1]
TODAY = dt.date(2026, 12, 14)
START = "What is your desired start date?"


@pytest.mark.parametrize("saved,want", [
    ("March", "2027-03-01"),                       # a month gone or this year's: its first day, next time it comes
    ("December 20", "2026-12-20"),
    ("20 December", "2026-12-20"),
    ("June 1, 2027", "2027-06-01"),
    ("03/02/2027", "2027-03-02"),
    ("2027-03-02", "2027-03-02"),
    ("in 3 weeks", "2027-01-04"),
    ("one month", "2027-01-13"),
    ("Immediately", "2026-12-28"),                 # any other wording: two weeks from today
    ("Two weeks after an offer", "2026-12-28"),
    ("", "2026-12-28"),
    ("05/01/2026", "2026-12-28"),                  # passed: never a date before today
    ("Mar 2026", "2026-12-28"),
    ("December", "2026-12-28"),                    # this very month, no day: soon
])
def test_the_saved_availability_as_a_whole_date(saved, want):
    assert C.start_date_when(saved, TODAY) == want
    assert C.us_date(want) == want[5:7] + "/" + want[8:] + "/" + want[:4]


def _boxes():
    # the three boxes of one Workday date share the question
    return [FormField(ref=r, label=START, type="text", required=True) for r in ("m", "d", "y")]


def test_the_plan_gives_the_saved_month_as_a_whole_date(tmp_path):
    lib = AnswerLibrary(tmp_path / "answers.db")
    try:
        lib.save("When can you start?", "March", "you")
        res = plan_known(_boxes(), KnownContext(library=lib))
    finally:
        lib.close()
    acts = {a.ref: a for a in res.actions}
    assert set(acts) == {"m", "d", "y"}, res
    assert all(a.value == "March" and a.origin == "library" for a in acts.values())
    want = C.start_date_when("March")
    assert all(a.when == want for a in acts.values()) and len(want) == 10


def test_nothing_saved_two_weeks_from_today(tmp_path):
    lib = AnswerLibrary(tmp_path / "answers.db")
    try:
        res = plan_known(_boxes(), KnownContext(library=lib))
    finally:
        lib.close()
    want = (dt.date.today() + dt.timedelta(days=14)).isoformat()
    acts = {a.ref: a for a in res.actions}
    assert set(acts) == {"m", "d", "y"} and not res.left, res
    assert all(a.when == want and a.value == C.us_date(want) and a.origin == "common_sense" for a in acts.values())


def test_a_start_date_with_choices_keeps_its_choice(tmp_path):
    # a list ("Immediately", "2 weeks"...) is no date box: no whole date beside it
    lib = AnswerLibrary(tmp_path / "answers.db")
    try:
        lib.save("When can you start?", "March", "you")
        f = FormField(ref="s", label=START, type="select", options=["Immediately", "Within 2 weeks", "March"], required=True)
        res = plan_known([f], KnownContext(library=lib))
    finally:
        lib.close()
    assert all(not a.when for a in res.actions)


try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_all_three_parts_are_typed_on_a_real_page():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_start_date_whole.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0 and summary.endswith(", 0 failed"), out.stdout[-4000:] + out.stderr[-2000:]
