"""(2026-12-17, owner decision) A skill the PERSON adds (a job keyword chip, a typed skill, a "yes")
is theirs and joins the main saved profile. A job's term the APP put on a resume by itself (the
job-terms pass's inferred terms, a drafted Skills line) stays on that job's resume only: Kofi's main
skills had gained "10-key competency", "Typing skills" and "SAI Scrap Management System" from a
Radius Recycling posting, because every save wrote the page's whole Skills block as his profile."""

from __future__ import annotations

from intake.memory import ConversationMemory
from llm.base import FakeLLM
from ui.session import WebIntake

JD = "Scale Operator - Radius Recycling. 10-key competency, typing skills, SAI Scrap Management System, Excel."


def _session(tmp_path):
    mem = ConversationMemory(str(tmp_path / "mem.db"))
    mem.save("default", {"skills": {"Tools": "Excel, Python"}}, {"skills_input": ["Python"]}, [])
    s = WebIntake(JD, "x", FakeLLM(), mem, None, tmp_path / "w", palace_dir=tmp_path / "palace")
    return s, mem


def test_app_placed_terms_stay_on_the_page_and_out_of_the_profile(tmp_path):
    s, mem = _session(tmp_path)
    s.saved_profile = {"skills": {"Tools": "Excel, Python"}}
    s.profile = {"skills": {"Tools": "Excel, Python, Kubernetes, 10-key competency",
                            "Operations": "Typing skills, SAI Scrap Management System"}}
    s.keyword_actions = [{"term": "Kubernetes", "kind": "skill", "label": "Tools"}]   # the person's ADD
    s.inferred_terms = [{"term": "10-key competency", "job": s._job_key()},
                        {"term": "Typing skills", "job": s._job_key()},
                        {"term": "SAI Scrap Management System", "job": s._job_key()}]
    s._persist()
    saved = mem.load("default")["profile"]["skills"]
    flat = ", ".join(saved.values())
    assert "Kubernetes" in flat and "Python" in flat and "Excel" in flat
    for auto in ("10-key competency", "Typing skills", "SAI Scrap Management System"):
        assert auto not in flat
    assert "Operations" not in saved                              # a line of only the app's terms goes
    # this job's resume keeps every term
    assert "10-key competency" in s.profile["skills"]["Tools"]
    assert "SAI Scrap Management System" in s.profile["skills"]["Operations"]


def test_a_typed_skill_joins_the_profile(tmp_path):
    s, mem = _session(tmp_path)
    s.essentials.setdefault("skills_input", []).append("Forklift operation")
    s.profile = {"skills": {"Tools": "Excel, Forklift operation, Typing skills"}}
    s.inferred_terms = [{"term": "Typing skills", "job": s._job_key()}]
    s._persist()
    flat = ", ".join(mem.load("default")["profile"]["skills"].values())
    assert "Forklift operation" in flat and "Typing skills" not in flat
