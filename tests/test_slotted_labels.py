"""(2026-12-24, SmartRecruiters' screening page) Questions whose words are slotted into the label
are read by the engine (tests/js/test_slotted_labels.js), so the walk, the plan and Maud's eyes know
them: work authorization, sponsorship and "How did you hear about the job opportunity?"."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _playwright() -> bool:
    return any((c / "package.json").exists() for c in (
        ROOT / "shell-electron" / "node_modules" / "playwright",
        Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"))


@pytest.mark.skipif(not shutil.which("node") or not _playwright(), reason="needs node and playwright")
def test_slotted_question_words_are_read_and_answered():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_slotted_labels.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0, out.stderr[-2000:] or out.stdout[-2000:]


def test_the_plan_answers_the_screening_questions_from_the_profile():
    from autoapply.fields import FormField
    from autoapply.planner import KnownContext, plan_known
    sources = ["Company website", "Indeed", "LinkedIn", "Glassdoor", "Employee referral", "Other"]
    wa = {"countries": {"US": {"status": "F1_OPT", "authorized": "Yes", "sponsor_now": "Yes", "sponsor_future": "Yes"}}}
    fs = [FormField(ref="t0", label="Are you legally authorized to work in the United States?", type="select", options=["Yes", "No"], required=True),
          FormField(ref="t2", label="How did you hear about the job opportunity?", type="select", options=sources, required=True)]
    r = plan_known(fs, KnownContext(work_auth=wa))
    assert {(a.ref, a.value) for a in r.actions} == {("t0", "Yes"), ("t2", "Other")} and not r.left
