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


def test_a_required_one_is_the_persons():
    acts, left = _plan("Preferred last name", required=True)
    assert acts == {}, acts
