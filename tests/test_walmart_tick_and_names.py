"""Two Walmart misses on 2026-12-12, live (Manager, Sourcing):

1. "Preferred last name (optional)" came out "Kofi": the model's plan put the preferred FIRST name
   there. A name key goes only in a box that asks for exactly it (parse_plan, as contact_key).
2. The SMS consent box ended ticked: the plan declined it (an empty answer) and the walk read an
   empty answer as "tick it". An empty answer is a decline: left unticked, never pressed."""

from __future__ import annotations

import re
from pathlib import Path

from autoapply.planner import FormField, parse_plan

ROOT = Path(__file__).resolve().parents[1]


def _plan(label: str, source: str) -> list:
    return parse_plan({"actions": [{"ref": "a", "op": "fill", "source": source}]}, [FormField("a", label, "text")])


def test_a_name_key_goes_only_where_the_box_asks_for_it():
    assert _plan("Preferred last name (optional)", "preferred_name") == []
    assert _plan("Preferred last name (optional)", "last_name") == []
    assert _plan("Preferred last name (optional)", "first_name") == []      # the live miss
    assert _plan("Middle name", "first_name") == []
    assert _plan("Maiden name", "last_name") == []
    # the boxes that do ask for them keep them
    assert [a.source for a in _plan("Legal last name (Required)", "last_name")] == ["last_name"]
    assert [a.source for a in _plan("First name", "first_name")] == ["first_name"]


def test_an_empty_tick_answer_is_a_decline():
    src = (ROOT / "shell-electron" / "guided.js").read_text()
    m = re.search(r"deps\.tick\(ref, !/(\^\(.*?\)\$)/i\.test\(answer\.trim\(\)\)\)", src)
    assert m, "the walk's tick call"
    no = re.compile(m.group(1), re.I)
    for declined in ("", "No", "false", "off", "unchecked", "0"):
        assert no.match(declined), declined
    for wanted in ("Yes", "true", "checked", "I agree"):
        assert not no.match(wanted), wanted
