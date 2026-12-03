"""A question about where the person lives that names their own place (2026-12-03, Mass General
Brigham, live): "Do you live in, or plan to live in, any of these places ...: Chicago, Illinois; ..."
got No for a person who lives in Chicago. Never No on a guess: theirs, with Yes suggested."""
from __future__ import annotations

from autoapply.fields import FormField
from autoapply.planner import KnownContext, plan_known

MGB = ("Do you live in, or plan to live in, any of these places while working for Mass General Brigham: Chicago, "
       "Illinois; North Dakota; Wyoming; Puerto Rico; or the U.S. Virgin Islands?")


def _plan(label, city, state):
    return plan_known([FormField(ref="a", label=label, type="select", options=["Yes", "No"], required=True)],
                      KnownContext(applicant={"city": city, "state": state}))


def test_the_persons_own_place_is_named_theirs_with_yes_suggested():
    r = _plan(MGB, "Chicago", "IL")
    assert not r.actions and [f.ref for f in r.left] == ["a"] and r.suggest == {"a": "Yes"}
    assert r.hold == {"a"}                       # held: the finishing agent never answers it either


def test_their_state_by_name_too():
    r = _plan("Do you currently reside in Illinois?", "Springfield", "IL")
    assert not r.actions and r.suggest == {"a": "Yes"}


def test_a_place_list_without_theirs_is_unchanged():
    r = _plan(MGB, "Boston", "MA")
    assert [(a.ref, a.value) for a in r.actions] == [("a", "No")]
