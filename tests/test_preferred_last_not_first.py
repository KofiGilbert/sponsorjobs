"""Walmart (2026-12-13, live): "Preferred last name (optional)" got "Kofi", the saved preferred FIRST
name, through the brain's model mapping of that wording to @preferred_name. A mapping to the
preferred name holds only where the rules' own preferred-name test agrees (as the model's plan must)."""
from __future__ import annotations

from autoapply.fields import FormField
from autoapply.planner import KnownContext, plan_known


class _Lib:
    def lookup(self, q):
        return {"answer": "Kofi", "key": "@preferred_name"} if "preferred first name" in q.lower() else None

    def best(self, key):
        return {"answer": "Kofi", "key": key} if key == "@preferred_name" else None

    def list(self):
        return [{"key": "@preferred_name", "question": "Preferred First Name", "answer": "Kofi", "source": "you"}]


def _plan(label, required=False):
    ctx = KnownContext(library=_Lib(), company="Walmart", applicant={"first_name": "Kofi", "last_name": "Gilbert"})
    ctx.mapped = {label: "@preferred_name"}
    res = plan_known([FormField("f", label, "text", [], required)], ctx)
    return {a.ref: a.value or a.source for a in res.actions}, [x.ref for x in res.left]


def test_preferred_last_name_never_gets_the_preferred_first_name():
    assert _plan("Preferred last name (optional)") == ({}, [])


def test_a_required_one_is_the_profiles_last_name():
    # (2026-12-24, Scopely on Greenhouse: "Preferred First Name*" was filled from the profile and
    # "Preferred Last Name*" was left for the person) the same rule as the first name: the profile's
    # last name, never the saved preferred FIRST name
    acts, left = _plan("Preferred Last Name", required=True)
    assert acts == {"f": "last_name"}, acts
    assert left == []


def test_scopely_both_preferred_names_without_a_model_mapping():
    ctx = KnownContext(library=None, company="Scopely", applicant={"first_name": "Kofi", "last_name": "Gilbert"})
    res = plan_known([FormField("a", "Preferred First Name", "text", [], True),
                      FormField("b", "Preferred Last Name", "text", [], True),
                      FormField("c", "Preferred surname (optional)", "text", [], False)], ctx)
    assert {a.ref: a.value or a.source for a in res.actions} == {"a": "first_name", "b": "last_name"}
    assert [x.ref for x in res.left] == []
