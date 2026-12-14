"""Address Line 1 is the street when the form asks for the rest in boxes of their own (2026-12-03,
Gartner on Workday, live: "5035 S East End Ave, Chicago, IL 60615" went whole into Address Line 1
beside its own City, State and Postal Code boxes). A form with one address box still gets the line."""
from __future__ import annotations

from autoapply.fields import FormField, applicant_from_record, resolve_plan
from autoapply.planner import KnownContext, plan_known

REC = {"profile": {"identity": {"name": "Ada Example", "address": "12 Example Ave, Springfield, IL 62701"}}}


def _f(ref, label):
    return FormField(ref=ref, label=label, type="text", options=[], required=True)


def _fill(fields, rec=REC, memory=None):
    ap = applicant_from_record(rec, memory)
    r = plan_known(fields, KnownContext(applicant=ap))
    return {o.ref: o.text for o in resolve_plan(r.actions, ap)}


def test_the_street_alone_beside_city_state_and_postal_boxes():
    got = _fill([_f("a", "Address Line 1"), _f("c", "City"), _f("s", "State"), _f("p", "Postal Code")])
    assert got == {"a": "12 Example Ave", "c": "Springfield", "s": "IL", "p": "62701"}


def test_one_address_box_gets_the_whole_line():
    assert _fill([_f("a", "Address")]) == {"a": "12 Example Ave, Springfield, IL 62701"}


def test_a_line_from_memory_is_split_too():
    rec = {"profile": {"identity": {"name": "Ada Example"}}}
    got = _fill([_f("a", "Street Address"), _f("z", "Zip Code")], rec, {"address": "12 Example Ave, Springfield, IL 62701"})
    assert got["a"] == "12 Example Ave"


def test_a_street_only_line_stays_as_it_is():
    rec = {"profile": {"identity": {"name": "Ada Example", "address": "12 Example Ave"}}}
    assert _fill([_f("a", "Address Line 1"), _f("c", "City")], rec)["a"] == "12 Example Ave"
