"""Self-identification by meaning (2026-12-03, Tyson Foods and Gartner on Workday, live).

Tyson's and Gartner's veteran list got "I identify as a veteran, just not a protected veteran" for
the person's saved "I am not a protected veteran" (the memory page's card offers only "not",
"protected" and "decline": "not" is how someone who never served says so), and Gartner's disability
list got "I do not want to answer" for a saved "No". The plan now maps the saved words to the
list's own choices by meaning, carries the saved words with the choice ("meant"), never takes a
choice that asserts a status the saved answer does not, and never declines for a saved answer."""
from __future__ import annotations

import pytest

from autoapply import eeo
from autoapply.fields import FormField, resolve_plan
from autoapply.planner import KnownContext, eeo_option, plan_known

VET_Q = "Please select your veteran status."
VET = ["I identify as one or more of the classifications of protected veterans listed above",
       "I identify as a veteran, just not a protected veteran", "I am not a veteran", "I do not wish to self-identify"]
TYSON_VET = [o.upper() for o in ["I identify as one or more of the classifications of protected veteran",
                                  "I identify as a veteran, just not a protected veteran", "I am not a veteran",
                                  "I do not wish to self-identify"]]
DIS_Q = "Please select your disability status."
DIS = ["Yes, I have a disability or have had one in the past",
       "No, I do not have a disability and have not had one in the past", "I do not want to answer"]


@pytest.mark.parametrize("opts", [VET, TYSON_VET])
@pytest.mark.parametrize("saved", ["I am not a protected veteran", "I am not a veteran"])
def test_not_a_protected_veteran_is_not_a_veteran(opts, saved):
    got = eeo_option(saved, opts, "@veteran", {"@veteran": saved}, question=VET_Q)
    assert got and got.lower() == "i am not a veteran"


def test_a_model_reading_never_asserts_a_status_the_saved_answer_does_not():
    assert eeo.asserts_more("@veteran", "I am not a protected veteran", VET[1])
    assert eeo.asserts_more("@disability", "No", DIS[0])
    assert not eeo.asserts_more("@veteran", "I am not a protected veteran", VET[2])


class _Lib:
    def __init__(self, rows):
        self.rows = rows

    def lookup(self, q):
        for k, v in self.rows.items():
            if k.lower() in q.lower():
                return {"answer": v, "key": "k:" + k}
        return None

    def mark_used(self, k):
        pass


def test_the_plan_carries_the_saved_words_and_never_declines_for_a_saved_answer(monkeypatch):
    from autoapply import planner
    saved = {"@veteran": "I am not a protected veteran", "@disability": "No"}
    monkeypatch.setattr(planner, "_saved_for", lambda lib, label, options: (
        eeo.topic_key(label), saved, {}))
    fields = [FormField(ref="v", label=VET_Q, type="select", options=VET, required=True),
              FormField(ref="d", label=DIS_Q, type="select", options=DIS, required=True)]
    r = plan_known(fields, KnownContext())
    ops = {o.ref: o for o in resolve_plan(r.actions, {})}
    assert ops["v"].text == "I am not a veteran" and ops["v"].meant == "I am not a protected veteran"
    assert ops["d"].text == DIS[1] and ops["d"].meant == "No"
