"""Knock-out screening questions are marked for the person (drafting/drafter.py)."""

from __future__ import annotations

from drafting.drafter import knockout_kind, screening_answers


class _LLM:
    def answer_screening_questions(self, jd, profile, questions):
        return ["yes"] * len(questions)

    def draft_email_reply(self, *a, **k):
        return "Thanks, happy to talk."


def test_knockout_questions_are_recognised_by_wording():
    assert knockout_kind("Are you legally authorized to work in the United States?") == "work_authorization"
    assert knockout_kind("Will you now or in the future require sponsorship?") == "sponsorship"
    assert knockout_kind("Do you have 5+ years of Python experience?") == "years_experience"
    assert knockout_kind("What are your salary expectations?") == "salary"
    assert knockout_kind("Do you hold a bachelor's degree?") == "degree"
    assert knockout_kind("Why do you want to work here?") is None


def test_screening_answers_carry_the_knockout_mark():
    out = screening_answers("Python role", {"skills": {"Languages": "Python"}}, _LLM(),
                            ["Why us?", "Are you authorized to work in the US?"])
    assert [a["knockout"] for a in out["answers"]] == [None, "work_authorization"]
    assert [k["question"] for k in out["knockouts"]] == ["Are you authorized to work in the US?"]
