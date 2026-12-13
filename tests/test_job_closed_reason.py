"""(2026-12-12) A closed job the zero-cost check does not recognise (PG&E: "The posting for this
position is not currently available") is read by the AI as job-closed and moves to Closed,
instead of "This link does not lead to an application"."""
from pathlib import Path

from autoapply import brain

ROOT = Path(__file__).resolve().parents[1]


def test_brain_keeps_job_closed_reason():
    assert "job-closed" in brain.BLOCKED_REASONS
    assert brain._clean_done({"outcome": "blocked", "reason": "job-closed"}) == {"outcome": "blocked", "reason": "job-closed"}


def test_prompt_splits_closed_from_not_a_job():
    rule = next(ln for ln in brain.SYSTEM_PROMPT.splitlines() if ln.startswith("11. "))
    assert "job-closed" in rule and "not-a-job" in rule


def test_agent_routes_job_closed_to_closed_stop():
    src = (ROOT / "shell-electron" / "agent.js").read_text()
    assert 'if (reason === "job-closed") return closedStop(' in src
