"""(2026-12-11, the owner) Self-identification, demographic and "how did you hear about us"
questions are answered ONLY from the person's saved answers: never guessed, never the page's
decline or "Other" picked for them, never a job board by common sense, and never more than one
choice unless the question allows several. With nothing saved the field is the person's, named:
"No saved answer for Pronouns. Pick it here." Made-up people and companies; no model.
"""
from __future__ import annotations

import pytest

from applicant import learned as L
from autoapply import guess, protocol, qclass
from autoapply.answers import AnswerLibrary
from autoapply.asks import known_answer, neutral_option
from autoapply.fields import FormField
from autoapply.planner import KnownContext, allows_many, plan_known

CO = "Brightwater Freight"
HEARD = "How did you hear about us?"
RACE_Q = "Race / Ethnicity (Select all that apply)"
RACE_9 = ["American Indian or Alaska Native", "Asian", "Black or African American", "Hispanic or Latino",
          "Middle Eastern or North African", "Native Hawaiian or Other Pacific Islander", "White",
          "Two or more races", "Prefer not to say"]


@pytest.fixture()
def lib(tmp_path):
    lib = AnswerLibrary(tmp_path / "a.db")
    yield lib
    lib.close()


def _ctx(lib, **kw):
    base = dict(library=lib, company=CO, employers=("Capital One", CO))
    base.update(kw)
    return KnownContext(**base)


def _plan(fields, ctx):
    res = plan_known(fields, ctx)
    return res, [(a.ref, a.value, a.origin) for a in res.actions], [f.ref for f in res.left]


def _group(q, opts, required=False):
    return [FormField(f"b{i}", f"{q}: {o}", "checkbox", [], required=required) for i, o in enumerate(opts)]


# --------------------------------------------------------------------------- the class
@pytest.mark.parametrize("q", ["Gender", "Pronouns", "What are your pronouns?", "What is your age range?", "Age group",
                               "Are you a protected veteran?", RACE_Q, "Sexual orientation", HEARD,
                               "How did you hear about this job?", "Referral source", "Marital status"])
def test_the_saved_answers_only_class(q):
    assert qclass.saved_only(q)
    assert qclass.question_class(q, company=CO) == qclass.LEGAL


@pytest.mark.parametrize("q", ["Are you at least 18 years of age?", "Phone Device Type", "Years of experience",
                               "Are you willing to relocate?"])
def test_not_in_the_class(q):
    assert not qclass.saved_only(q)


def test_the_note_names_the_field():
    assert qclass.left_note("Pronouns") == "No saved answer for Pronouns. Pick it here."
    assert qclass.left_note("How did you hear about us?") == "No saved answer for How did you hear about us. Pick it here."


# --------------------------------------------------------------------------- nothing saved: the person's, named
def test_pronouns_and_age_with_nothing_saved_are_left_named(lib):
    fields = [FormField("p", "Pronouns", "select", ["He/him", "She/her", "They/them", "Prefer not to say"], required=True),
              FormField("a", "What is your age range?", "select", ["18-24", "25-34", "35-44", "Prefer not to say"], required=True)]
    res, acts, left = _plan(fields, _ctx(lib))
    assert acts == [] and left == ["p", "a"]
    assert res.notes == {"p": "No saved answer for Pronouns. Pick it here.",
                         "a": "No saved answer for What is your age range. Pick it here."}
    assert {"p", "a"} <= res.hold


def test_gender_with_nothing_saved_never_takes_the_decline(lib):
    f = FormField("g", "Gender", "select", ["Male", "Female", "Decline to self-identify"], required=True)
    res, acts, left = _plan([f], _ctx(lib))
    assert acts == [] and left == ["g"]
    assert known_answer("Gender", f.options, library=lib, eeo_fallback=True) is None
    assert guess.choose("Gender", f.options) is None


def test_the_standing_decline_is_a_saved_answer_and_still_applies(lib):
    f = FormField("p", "Pronouns", "select", ["He/him", "She/her", "Prefer not to say"], required=True)
    _res, acts, left = _plan([f], _ctx(lib, eeo_decline=True))
    assert acts == [("p", "Prefer not to say", "eeo")] and left == []


def test_a_saved_answer_is_used_on_the_forms_own_words(lib):
    lib.save("Pronouns", "She/her")
    lib.save("What is your age range?", "25-34")
    fields = [FormField("p", "Pronouns", "select", ["He/him", "She/her", "They/them"], required=True),
              FormField("a", "What is your age range?", "select", ["18-24", "25-34", "35-44"], required=True)]
    _res, acts, left = _plan(fields, _ctx(lib))
    assert acts == [("p", "She/her", "library"), ("a", "25-34", "library")] and left == []


def test_heard_with_nothing_saved_is_other(lib):
    # (2026-12-12, the owner) found in SponsorJobs, which no list names: "Other", "SponsorJobs" typed
    for opts, kind, want in ((["LinkedIn", "Job Board", "Other"], "select", "Other"), ([], "text", "SponsorJobs")):
        res, acts, left = _plan([FormField("h", HEARD, kind, opts, required=True)], _ctx(lib))
        assert acts == [("h", want, "common_sense")] and left == [], (opts, kind)
        assert "h" not in res.notes
    # a list with no "Other" and no job-board choice: the person's, named
    res, acts, left = _plan([FormField("h", HEARD, "select", ["Referral", "Career Fair"], required=True)], _ctx(lib))
    assert acts == [] and left == ["h"]
    assert res.notes["h"] == "No saved answer for How did you hear about us. Pick it here."
    assert known_answer(HEARD, ["LinkedIn", "Job Board", "Other"], library=lib) == ("Other", "common_sense")
    assert known_answer(HEARD, [], library=lib) == ("SponsorJobs", "common_sense")
    assert neutral_option(HEARD, ["LinkedIn", "Prefer not to say"]) is None
    assert guess.choose(HEARD, ["LinkedIn", "Job Board", "Other"]) is None


def test_heard_from_another_employer_is_never_this_ones(lib):
    lib.save(HEARD, "Capital One Event")
    opts = ["LinkedIn", "Event", "Other"]
    _res, acts, left = _plan([FormField("h", HEARD, "select", opts, required=True)], _ctx(lib))
    assert acts == [("h", "Other", "common_sense")] and left == []      # (2026-12-12) the SponsorJobs answer
    _res, acts, left = _plan([FormField("h", HEARD, "text", [], required=True)], _ctx(lib))
    assert acts == [("h", "SponsorJobs", "common_sense")]  # never the other employer's words
    assert known_answer(HEARD, [], library=lib, company=CO, employers=("Capital One",)) == ("SponsorJobs", "common_sense")


def test_a_saved_heard_answer_this_list_has_is_used(lib):
    lib.save(HEARD, "LinkedIn")
    _res, acts, _left = _plan([FormField("h", HEARD, "select", ["Indeed", "LinkedIn", "Other"], required=True)], _ctx(lib))
    assert acts == [("h", "LinkedIn", "library")]
    # a saved source this list does not have: the SponsorJobs answer, "Other" (2026-12-12)
    _res, acts, left = _plan([FormField("h", HEARD, "select", ["Indeed", "Other"], required=True)], _ctx(lib))
    assert acts == [("h", "Other", "common_sense")] and left == []


# --------------------------------------------------------------------------- one choice per group
def test_a_nine_choice_ethnicity_group_gets_exactly_one_tick(lib):
    lib.save("Race", "Black or African American")
    lib.save("Are you Hispanic or Latino?", "No")
    res, acts, _left = _plan(_group(RACE_Q, RACE_9), _ctx(lib))
    ticks = [a for a in acts if a[1] == "Yes"]
    assert len(ticks) == 1 and ticks[0][0] == "b2"
    assert not res.notes                                   # an answered group carries no note


def test_a_nine_choice_ethnicity_group_with_nothing_saved_gets_none(lib):
    res, acts, left = _plan(_group(RACE_Q, RACE_9, required=True), _ctx(lib))
    assert acts == [] and left
    assert list(res.notes.values()) == ["No saved answer for Race / Ethnicity (Select all that apply). Pick it here."]


def test_a_decline_is_never_ticked_beside_another_and_one_group_takes_one():
    from autoapply.planner import KnownResult, _one_per_group
    from autoapply.fields import FillAction
    boxes = _group("Ethnicity", ["Asian", "White", "Prefer not to say"])
    out = KnownResult(actions=[FillAction("b0", "check", value="Yes"), FillAction("b2", "check", value="Yes")])
    _one_per_group(boxes, out)
    assert out.actions == [] and [f.ref for f in out.left] == ["b0"]           # which one? the person's
    many = _group(RACE_Q, ["Asian", "White", "Prefer not to say"])
    out = KnownResult(actions=[FillAction("b0", "check", value="Yes"), FillAction("b1", "check", value="Yes"),
                               FillAction("b2", "check", value="Yes")])
    _one_per_group(many, out)
    assert [a.ref for a in out.actions] == ["b0", "b1"]                       # several allowed, never the decline
    assert allows_many("I identify my race as (mark all that apply):") and not allows_many("Gender")


# --------------------------------------------------------------------------- the agent's check
def test_the_agents_answer_needs_a_saved_answer():
    act = {"op": "select", "option": "Job board", "source": "common_sense", "class": "common_sense"}
    v = protocol.check(act, HEARD, ["Job board", "Other"])
    assert not v.ok and v.hard == "5"
    v = protocol.check(dict(act, option="Prefer not to say"), "Pronouns", ["He/him", "Prefer not to say"], auto=True)
    assert not v.ok
    assert guess.accept("Gender", "Decline to self-identify", ["Male", "Female", "Decline to self-identify"])[0] is False
    assert protocol.check(act, HEARD, ["Job board", "Other"], saved=True).ok


# --------------------------------------------------------------------------- learning
class _Lib:
    def __init__(self):
        self.saved = []

    def save(self, q, v, source="you", company="", ref=""):
        self.saved.append((q, v))
        return {"key": q}

    def get_key(self, key):
        return None


def test_learning_never_keeps_an_employer_named_heard_answer_as_a_general_one():
    lib = _Lib()
    items = [{"question": HEARD, "value": "Capital One Event", "kind": "select", "options": ["Capital One Event", "LinkedIn"]},
             {"question": "How did you hear about this role?", "value": "Our Web Site > Capital One Careers", "kind": "select"},
             {"question": "What is your favourite tool?", "value": "Excel", "kind": "text"}]
    L.learn(lib, items, url="https://capitalone.wd1.myworkdayjobs.com/x", company="Capital One")
    assert [v for _q, v in lib.saved] == ["Excel"]
    assert L.employer_specific(HEARD, "Our Web Site", "Zillow")
    assert not L.employer_specific(HEARD, "LinkedIn", "Capital One")
    lib2 = _Lib()
    L.learn(lib2, [{"question": HEARD, "value": "LinkedIn", "kind": "select"}], url="https://x.example", company="Capital One")
    assert lib2.saved == [(HEARD, "LinkedIn")]
