"""Thermo Fisher on Phenom (2026-12-12, live): "Please indicate which, if any, where you are a citizen."
with boxes Cuba / Syria / North Korea / Iran / Sudan / None of these was left empty and the page would not
move on. The countries are the group's boxes, not the question's words: the "None of these" box is ticked
from the saved citizenships, and a country box only when it is the person's."""
from __future__ import annotations

from autoapply.fields import FormField
from autoapply.planner import KnownContext, none_of_listed, plan_known

Q = "Please indicate which, if any, where you are a citizen."
BOXES = ["Cuba", "Syria", "North Korea", "Iran", "Sudan", "None of these"]


class _Lib:
    def __init__(self, saved):
        self.saved = saved

    def lookup(self, q):
        return {"answer": self.saved[q]} if q in self.saved else None


def _plan(saved):
    fields = [FormField(f"c{i}", f"{Q}: {o}", "checkbox", [], True) for i, o in enumerate(BOXES)]
    res = plan_known(fields, KnownContext(library=_Lib(saved), company="Thermo Fisher Scientific"))
    return {a.ref: a.value for a in res.actions}


def test_none_of_these_from_a_saved_citizenship_not_listed():
    got = _plan({"Country of citizenship": "Ghana"})
    assert got == {"c5": "Yes"}, got


def test_the_persons_own_country_is_ticked_and_none_is_not():
    got = _plan({"Country of citizenship": "Cuba"})
    assert got == {"c0": "Yes"}, got


def test_a_second_citizenship_counts_and_an_unknown_one_leaves_it():
    assert _plan({"Country of citizenship": "Ghana", "Second country of citizenship": "Syria"}) == {"c1": "Yes"}
    assert _plan({"Country of citizenship": "Ghana", "Second country of citizenship": "Atlantis"}) == {}


def test_nothing_saved_leaves_the_group_to_the_person():
    assert _plan({}) == {}


def test_only_a_group_of_countries_and_only_citizenship():
    lib = _Lib({"Country of citizenship": "Ghana"})
    assert none_of_listed(Q, "None of these", ["Engineering", "Sales", "None of these"], lib) is None
    assert none_of_listed("Please indicate which, if any, where you reside.", "None of these", BOXES, lib) is None
    assert none_of_listed(Q, "Cuba", BOXES, lib) is None
