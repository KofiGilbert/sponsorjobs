"""Thermo Fisher on Phenom (2026-12-12, live): "Field of study", a list of 449 subjects, got
"African-American Studies" from the saved answer "Not Hispanic or Latino". One subject,
"Hispanic-American, Puerto Rican, and Chicano Studies", names the Hispanic topic, and a list whose
choices named a single self-identification topic was read as that question. The choices say what a
list asks only when at least half of them name the topic (the CC-305 disability boxes still do)."""
from __future__ import annotations

from autoapply.answers import AnswerLibrary
from autoapply.fields import FormField
from autoapply.planner import KnownContext, plan_known

SUBJECTS = ["Please Select", "Accounting", "African-American Studies", "Anthropology", "Biology",
            "Business Administration/Management", "Economics",
            "Hispanic-American, Puerto Rican, and Chicano Studies", "History", "Marketing"]
CC305 = ["Yes, I have a disability (or previously had a disability)",
         "No, I do not have a disability and have not had one in the past",
         "I do not want to answer"]


def _lib(tmp_path):
    lib = AnswerLibrary(str(tmp_path / "answers.db"))
    lib.save("Are you Hispanic or Latino?", "Not Hispanic or Latino", "you")
    lib.save("Race/Ethnicity", "Black or African American", "you")
    lib.save("Do you have a disability?", "No, I do not have a disability", "you")
    return lib


def _plan(tmp_path, label, options):
    lib = _lib(tmp_path)
    try:
        res = plan_known([FormField("f", label, "select", options, False)],
                         KnownContext(library=lib, company="Thermo Fisher Scientific"))
    finally:
        lib.close()
    return {a.ref: a.value for a in res.actions}


def test_one_subject_naming_a_topic_does_not_make_the_list_that_question(tmp_path):
    assert _plan(tmp_path, "Field of study", SUBJECTS) == {}


def test_choices_that_all_name_the_topic_still_answer_it(tmp_path):
    got = _plan(tmp_path, "Please check one of the boxes below:", CC305)
    assert got == {"f": CC305[1]}, got
