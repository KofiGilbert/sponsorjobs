"""Workday's nested list and the fill loop (2026-12-01, an NVIDIA application on Workday).

"How Did You Hear About Us?" opened on categories (Associations, Event/Conference, Job Board, ...)
and only a choice under one of them is a value. The agent pressed the category again and again,
its recovery reloaded the page, and every walk after the reload emptied and refilled the whole
page. Now:

* the form read gives the plan "Category > Choice" paths, and the plan's answer (a path, or a
  choice's own name) is found under its category (extension/autofill_core.js);
* a saved answer that names a choice matches its path (autoapply/planner.py path_option);
* the walk never empties or refills a box an earlier walk of the page filled, and a list whose
  pick does not take is tried at most twice on the page, then it is the person's
  (shell-electron/guided.js); the agent's own picks on it stop after two as well
  (shell-electron/agent.js).

The browser checks run in a real headless Chromium (tests/js/test_nested_prompt.js); the agent's
loop under node with a fake pane (tests/js/test_nested_prompt_agent.js).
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

OPTIONS = ["Associations", "Event/Conference", "Job Board", "Social Media", "University", "Website",
           "Job Board > LinkedIn", "Job Board > Indeed", "Job Board > Other Job Board",
           "Social Media > LinkedIn Post", "Social Media > Facebook"]


@pytest.mark.parametrize("answer, want", [
    ("LinkedIn", "Job Board > LinkedIn"),              # a choice's own name: its path
    ("Indeed", "Job Board > Indeed"),
    ("LinkedIn post", "Social Media > LinkedIn Post"),
    ("Job board", "Job Board"),                        # a category's name: the category (the page picks under it)
    ("A friend told me", None),                        # nothing says it, no "Other": the person's
])
def test_a_saved_answer_finds_its_choice_under_a_category(answer, want):
    assert planner.literal_for("@heard_about", answer, OPTIONS) == want


def test_a_path_is_never_matched_by_its_category_words_alone():
    # "Job board" says the category, not one of its choices
    assert planner.path_option("Job board", OPTIONS) is None
    # no paths at all: nothing to say
    assert planner.path_option("LinkedIn", ["Job Board", "Website"]) is None


browser = pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                             reason="needs node + playwright (shell-electron devDependency)")


@browser
def test_the_nested_list_and_the_walk_in_a_real_page():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_nested_prompt.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0 and summary.endswith(", 0 failed"), out.stdout[-3000:] + out.stderr[-2000:]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_agent_leaves_a_list_to_the_person_after_two_picks():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_nested_prompt_agent.js")], capture_output=True,
                         text=True, timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-2000:]


USB = ["Campus Recruiting", "Conference/Recruiting Event/Webinar", "Contact By U.S. Bank Recruiter", "Contractors",
       "Internal", "Job Boards", "Print/Broadcast", "Professional Networking Group", "Referral"]


@pytest.mark.parametrize("options,want", [(USB, "Job Boards"), ([], "Other"),
                                          (USB + ["Job Boards > Indeed", "Job Boards > Other"], "Job Boards > Other")])
def test_how_did_you_hear_with_nothing_saved_is_other(options, want):
    """(2026-12-12, the owner) Nothing saved: found in SponsorJobs, which no list names, so the
    job-board category's "Other" (the page picks it under the category: otherSources), or "Other"
    for a list whose choices were not read."""
    from autoapply.fields import FormField
    from autoapply.planner import KnownContext, plan_known
    res = plan_known([FormField("h", "How Did You Hear About Us?", "select", options=options, required=True)], KnownContext())
    assert [(a.value, a.origin) for a in res.actions] == [(want, "common_sense")] and not res.left
