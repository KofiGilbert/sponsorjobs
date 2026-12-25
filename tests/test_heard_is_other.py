"""(2026-12-12, the owner) "How did you hear about us?" with nothing saved. Every job in the app is
found through SponsorJobs, which no list names, so the answer is "Other": a job-board category's own
"Other" first, then a first-level "Other", then the job-board or online choice, never a named board.
Its "please specify" box, and a plain text box, get "SponsorJobs". A saved answer the list has wins.
"""
from __future__ import annotations

import json
from pathlib import Path

from autoapply import protocol
from autoapply.fields import FormField
from autoapply.planner import KnownContext, heard_other, plan_known

ROOT = Path(__file__).resolve().parents[1]
HEARD = "How did you hear about us?"


class Lib:
    def __init__(self, rows=None):
        self.rows = dict(rows or {})

    def lookup(self, label):
        a = self.rows.get("@heard_about") if "hear" in str(label).lower() else None
        return {"answer": a, "key": "@heard_about"} if a else None

    def mark_used(self, k):
        pass


def _acts(fields, lib=None):
    r = plan_known(fields, KnownContext(library=lib or Lib()))
    return {a.ref: (a.value, a.origin) for a in r.actions}, [f.ref for f in r.left]


def test_the_shared_cases():
    cases = json.loads((ROOT / "tests" / "fixtures" / "heard_other_cases.json").read_text(encoding="utf-8"))["cases"]
    for c in cases:
        assert heard_other(c["options"]) == c["want"], c


def test_two_levels_take_the_job_board_categorys_other():
    opts = ["Referral", "Job Boards", "Job Boards > LinkedIn", "Job Boards > Indeed", "Job Boards > Other", "Other"]
    assert heard_other(opts) == "Job Boards > Other"
    # a first-level "Other" with its own list: its "Other", else its job-board choice
    assert heard_other(["Social Media", "Other", "Other > Friend", "Other > Other"]) == "Other > Other"
    assert heard_other(["Social Media", "Other", "Other > Friend", "Other > Online"]) == "Other > Online"


def test_the_specify_box_gets_sponsorjobs():
    fields = [FormField("h", HEARD, "select", ["LinkedIn", "Indeed", "Other"], required=True),
              FormField("s", "If other, please specify", "text", [], required=False)]
    acts, left = _acts(fields)
    assert acts["h"] == ("Other", "common_sense") and acts["s"][0] == "SponsorJobs" and left == []


def test_a_text_box_gets_sponsorjobs_and_a_saved_answer_wins():
    acts, _ = _acts([FormField("h", HEARD, "text", [], required=True)])
    assert acts["h"] == ("SponsorJobs", "common_sense")
    acts, _ = _acts([FormField("h", HEARD, "select", ["LinkedIn", "Indeed", "Other"], required=True)], Lib({"@heard_about": "Indeed"}))
    assert acts["h"] == ("Indeed", "library")


def test_a_checkbox_group_ticks_other_only():
    opts = ["LinkedIn", "Indeed", "Other"]
    fields = [FormField("c" + str(i), HEARD + ": " + o, "checkbox", [], required=False) for i, o in enumerate(opts)]
    acts, left = _acts(fields)
    assert acts == {"c2": ("Yes", "common_sense")} and left == []


def test_no_other_and_no_board_is_left_for_the_person():
    acts, left = _acts([FormField("h", HEARD, "select", ["Referral", "Career Fair", "Glassdoor"], required=True)])
    assert acts == {} and left == ["h"]


def test_the_protocol_takes_the_other_pick_and_nothing_else():
    ok = protocol._check({"op": "select", "option": "Other"}, HEARD, ["LinkedIn", "Indeed", "Other"])
    assert ok.ok and ok.source == "common_sense"
    bad = protocol._check({"op": "select", "option": "LinkedIn"}, HEARD, ["LinkedIn", "Indeed", "Other"])
    assert not bad.ok and '"Other"' in bad.reason
    assert protocol._check({"op": "type", "text": "SponsorJobs"}, HEARD, []).ok


def test_a_real_greenhouse_follow_up_box_gets_sponsorjobs():
    # (2026-12-12, Akuna's live Greenhouse form) the box under "Other", by its own words; the
    # employee-name box beside it stays empty
    opts = ["University Career Center", "Career Fair", "Akuna Employee Referral", "LinkedIn", "Word of Mouth",
            "Third Party Job Board (Including Indeed)", "Social Media", "Glassdoor", "Other"]
    fields = [FormField("h", "How did you hear about this job?", "select", opts, required=True),
              FormField("o", "If you selected 'Other', please list how you heard about this job:", "textarea", [], required=False),
              FormField("e", "If you heard about Akuna through an Akuna employee, please list their name:", "text", [], required=False)]
    acts, _left = _acts(fields)
    assert acts["h"] == ("Other", "common_sense") and acts["o"][0] == "SponsorJobs" and "e" not in acts


def test_a_list_read_with_no_choices_still_fills_its_specify_box():
    # (2026-12-24, Allegis on SmartRecruiters) the list reads no choices until it is opened
    q = FormField(ref="a", label="How did you hear about the job opportunity?", type="select", required=True, options=[])
    spec = FormField(ref="b", label="If you've selected Other above, please specify", type="text")
    acts, left = _acts([q, spec])
    assert acts == {"a": ("Other", acts["a"][1]), "b": ("SponsorJobs", acts["b"][1])} and left == []
