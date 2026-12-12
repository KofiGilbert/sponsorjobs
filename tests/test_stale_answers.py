"""What the site kept from earlier applications (2026-12-03, Amazon's applicant flow, live).

Amazon pre-fills a form from the person's earlier applications there, and the run kept, unflagged:
"Address line 2: APT 1735B" (an old address), "Are you currently a student? Yes" (the last school
ended Dec 2025), "Area(s) of study: N/A" (the profile: Business Analytics), and "How did you hear:
Job Posting > LinkedIn.com" for a job sourced from Amazon's own feed.

* tests/js/test_stale_answers.js (real headless Chromium, the real engine and walk): a pre-filled
  answer the profile contradicts is corrected from the profile when it clearly answers it, else
  named to the person ("the site kept an old answer"); nothing when they agree.
* the planner: a job from the employer's own feed answers "how did you hear" with the employer's own
  site, one level down too ("Job Posting > Amazon.jobs"), as a fact (origin "derived"), so a
  different answer the site kept is corrected.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from autoapply.planner import PATH_SEP, heard_answer, heard_is_own_site

ROOT = Path(__file__).resolve().parents[1]
try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_stale_site_answers_are_corrected_or_named():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_stale_answers.js")], capture_output=True,
                         text=True, timeout=240)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]


AMAZON_HEARD = ["Job Posting", f"Job Posting{PATH_SEP}LinkedIn.com", f"Job Posting{PATH_SEP}Amazon.jobs",
                f"Job Posting{PATH_SEP}Indeed", "Referral", "Recruiter"]


def test_a_job_from_amazons_own_feed_heard_of_on_amazon_jobs_as_a_fact():
    assert heard_answer(AMAZON_HEARD, "amazonjobs:USA:10619093", "Amazon") == f"Job Posting{PATH_SEP}Amazon.jobs"
    assert heard_is_own_site(AMAZON_HEARD, "amazonjobs:USA:10619093", "Amazon")
    # a job from a job board is no such fact: LinkedIn is never the employer's own site
    assert not heard_is_own_site(AMAZON_HEARD, "greenhouse:acme", "Amazon")
    assert heard_answer(AMAZON_HEARD, "greenhouse:acme", "Amazon") != f"Job Posting{PATH_SEP}Amazon.jobs"


def test_the_walk_and_the_shell_wire_it():
    guided = (ROOT / "shell-electron" / "guided.js").read_text(encoding="utf-8")
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    planner = (ROOT / "autoapply" / "planner.py").read_text(encoding="utf-8")
    assert 'for (const [r, o] of [...byRef]) if (o.op === "stale") await staleOne(r, o);' in guided
    assert "if (o.stale && !(m && m.ok) && !grounded) { await staleOne(r, o); continue; }" in guided
    assert "today: new Date().toISOString().slice(0, 10)" in main
    # (2026-12-11, saved answers only) how they heard is never derived from where the job came from
    assert 'origin="derived" if own else commonsense.HEARD_ORIGIN' not in planner
