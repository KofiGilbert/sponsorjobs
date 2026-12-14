"""Preferences common sense answers (2026-12-03, Tyson Foods' Application Questions, live): four
questions were handed to the person that no one applying to a full-time job through the app needs
to be asked. The kind of work: full-time. How to be contacted: email (the form's contact box holds
their email). Being considered for other similar positions: yes. The best time to be contacted: a
saved answer, else anytime. A saved answer always wins; nothing else is answered by these rules."""
from __future__ import annotations

import pytest

from autoapply import commonsense
from autoapply.fields import FormField
from autoapply.planner import KnownContext, plan_known


@pytest.mark.parametrize("label, options, want", [
    ("What type of work are you looking for?", ["Full-Time", "Part-Time"], "Full-Time"),
    ("What is your employment type preference?", ["Full time", "Part time", "Either"], "Full time"),
    ("Do you prefer to be contacted by phone or email?", ["Phone", "Email"], "Email"),
    ("Preferred method of contact", ["Phone", "E-mail", "Text"], "E-mail"),
    ("Are you interested in being considered for other similar positions at Tyson Foods?", ["Yes", "No"], "Yes"),
    ("Are you open to other opportunities?", ["Yes", "No"], "Yes"),
    ("What is the best time to contact you?", ["Morning 9a-12pm CST", "Afternoon 1pm-5pm CST", "Anytime 9a-5pm CST"], "Anytime 9a-5pm CST"),
])
def test_the_choice_common_sense_makes(label, options, want):
    assert commonsense.preference_answer(label, options) == (want, "common_sense")


@pytest.mark.parametrize("label", [
    "What type of work authorization do you have?", "Have you been considered for other positions before?",
    "Are you willing to relocate?", "Desired salary", "Are you legally authorized to work in the United States?",
    "Have you previously worked for Tyson Foods?", "Job Title", "What is your phone number?",
])
def test_nothing_else(label):
    assert commonsense.preference_kind(label) == ""


def _f(ref, label, t="select", options=()):
    return FormField(ref=ref, label=label, type=t, options=list(options), required=True)


def test_the_plan_answers_them_and_ticks_one_box_of_a_group():
    fields = [_f("a", "What type of work are you looking for?: Full-Time", "checkbox"),
              _f("b", "What type of work are you looking for?: Part-Time", "checkbox"),
              _f("c", "Do you prefer to be contacted by phone or email?", "select", ["Phone", "Email"]),
              _f("d", "Are you interested in being considered for other similar positions?", "radio", ["Yes", "No"]),
              _f("e", "What is the best time to contact you?: Morning 9a-12pm CST", "checkbox"),
              _f("f", "What is the best time to contact you?: Afternoon 1pm-5pm CST", "checkbox"),
              _f("g", "What is the best time to contact you?: Anytime 9a-5pm CST", "checkbox")]
    r = plan_known(fields, KnownContext())
    assert [(a.ref, a.op, a.value, a.origin) for a in r.actions] == [
        ("a", "check", "Yes", "common_sense"), ("c", "select", "Email", "common_sense"),
        ("d", "select", "Yes", "common_sense"), ("g", "check", "Yes", "common_sense")]
    assert not r.left and not r.rest


class _Lib:
    """A saved answer to the group's own question wins over the default."""

    def __init__(self, rows):
        self.rows = rows

    def lookup(self, q):
        a = self.rows.get(q)
        return {"answer": a, "key": "k:" + q} if a else None

    def mark_used(self, k):
        pass


def test_a_saved_answer_wins():
    fields = [_f("e", "What is the best time to contact you?: Morning 9a-12pm CST", "checkbox"),
              _f("g", "What is the best time to contact you?: Anytime 9a-5pm CST", "checkbox")]
    r = plan_known(fields, KnownContext(library=_Lib({"What is the best time to contact you?": "Morning 9a-12pm CST"})))
    assert [(a.ref, a.origin) for a in r.actions] == [("e", "library")]


def test_off_switch(monkeypatch):
    monkeypatch.setenv("SJ_FASTPATH_OFF", "preferences")
    r = plan_known([_f("c", "Do you prefer to be contacted by phone or email?", "select", ["Phone", "Email"])], KnownContext())
    assert not r.actions
