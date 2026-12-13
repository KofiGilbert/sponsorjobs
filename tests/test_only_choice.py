"""(2026-12-08, Microsoft Careers, the owner) "Where would you like to apply for <the job>?" offered
"Only 1 location available", and Maud handed it over after two tries. A required list with ONE
choice is answered with it: the only way on. Never a fact about the person, never self-
identification or a legal / work-authorization question, never an optional list."""
from autoapply import planner as p
from autoapply.planner import FormField, KnownContext


def _plan(*fields):
    r = p.plan_known(list(fields), KnownContext())
    return {a.ref: (a.value, a.origin, a.op) for a in r.actions}, [f.ref for f in r.left], [f.ref for f in r.rest]


def test_the_one_location_offered_is_the_one_applied_for():
    q = "Where would you like to apply for Senior Finance Manager, Marketing Finance Data, Analytics & AI?"
    assert p._OFFICE_Q.search(q)
    assert p.office_option(q, ["Redmond, Washington, United States"], {"city": "Chicago"}) == "Redmond, Washington, United States"
    assert p.office_option(q, ["Redmond, Washington, United States"], {}) == "Redmond, Washington, United States"
    # two places: the profile's city decides, as before
    assert p.office_option(q, ["Redmond, WA", "Chicago, IL"], {"city": "Chicago"}) == "Chicago, IL"


def test_a_required_list_with_one_choice_takes_it():
    acts, left, rest = _plan(
        FormField(ref="a", label="Position you are applying for", type="select", options=["Senior Finance Manager"], required=True),
        FormField(ref="b", label="Position you are applying for", type="select", options=["Senior Finance Manager"], required=False),
        FormField(ref="c", label="Position you are applying for", type="select", options=["A", "B"], required=True))
    assert acts["a"] == ("Senior Finance Manager", "only_choice", "select")
    assert "b" not in acts and "c" not in acts                    # optional, or a real choice: not this rule


def test_never_a_fact_self_id_or_legal_question():
    acts, left, _rest = _plan(
        FormField(ref="d", label="Highest degree completed", type="select", options=["Bachelor"], required=True),
        FormField(ref="w", label="Are you legally authorized to work in the US?", type="select", options=["Yes"], required=True),
        FormField(ref="g", label="Gender", type="select", options=["Male"], required=True))
    assert not acts, acts


def test_a_long_how_did_you_hear_list_is_read_whole():
    """(2026-12-08, Zillow on Workday) ~60 sources; the first 40 (A to M) held no job board or Other,
    so the plan left the question. The reader and the plan endpoint keep up to 200 choices."""
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[1]
    core = (root / "extension" / "autofill_core.js").read_text(encoding="utf-8")
    assert "const MAX_CHOICES = 200;" in core
    assert "_comboOptions.set(el, top.map(choiceText).filter(Boolean).slice(0, MAX_CHOICES))" in core
    app = (root / "ui" / "app.py").read_text(encoding="utf-8")
    assert 'options=[str(o) for o in (f.get("options") or [])][:200],' in app
    names = ["Afrotech", "Ascendion", "Glassdoor", "Indeed", "LinkedIn"] + [f"Mexico - Event {i}" for i in range(36)]
    late = names + ["Other", "Job Board", "University Job Board", "Zillow Careers Site"]
    assert len(late) > 40
    got = p.heard_answer(late, source="", company="Zillow")
    assert got in ("Job Board", "Other", "Indeed", "LinkedIn"), got
    assert p.heard_answer(late[:40], source="", company="Zillow") in (None, "Indeed", "Glassdoor", "LinkedIn")


def test_a_saved_source_the_list_lacks_is_the_persons():
    """(2026-12-08, Zillow) the saved "University Job Board" was not among the choices read: the
    common-sense source was picked from 12-08; (2026-12-11, the owner: saved answers only) it is the
    person's again, named."""
    class Lib:
        def lookup(self, label):
            return {"answer": "University Job Board", "key": "@heard_about"} if "hear" in label.lower() else None
        def mark_used(self, k):
            pass
    opts = ["Afrotech", "Glassdoor", "Indeed", "LinkedIn", "Mexico - Tech Week"]
    f = FormField(ref="h", label="How Did You Hear About Us?", type="select", options=opts, required=True)
    r = p.plan_known([f], KnownContext(library=Lib()))
    got = {a.ref: a.value for a in r.actions}
    assert got.get("h") is None and [x.ref for x in r.left] == ["h"], got
    assert r.notes["h"] == "No saved answer for How Did You Hear About Us. Pick it here."
    # the saved answer still wins where the list has it
    f2 = FormField(ref="h2", label="How Did You Hear About Us?", type="select", options=opts + ["University Job Board"], required=True)
    r2 = p.plan_known([f2], KnownContext(library=Lib()))
    assert {a.ref: a.value for a in r2.actions}.get("h2") == "University Job Board"


def test_a_source_saved_at_another_company_never_becomes_other():
    """(2026-12-08, Zillow) "Capital One Event", saved on the Capital One form, came out as Zillow's
    "Other". A saved source counts only when the list has it; (2026-12-12, the owner) else the
    SponsorJobs answer: the list's "Other" for a job board."""
    class Lib:
        def lookup(self, label):
            return {"answer": "Capital One Event", "key": "@heard_about"} if "hear" in label.lower() else None
        def mark_used(self, k):
            pass
    opts = ["Afrotech", "Mexico - Tech Week", "Indeed", "LinkedIn", "Other Job Board", "Other"]
    f = FormField(ref="h", label="How Did You Hear About Us?", type="select", options=opts, required=True)
    r = p.plan_known([f], KnownContext(library=Lib()))
    got = {a.ref: a.value for a in r.actions}
    assert got.get("h") == "Other Job Board" and not r.left, got
    assert {a.ref: a.origin for a in r.actions}["h"] == "common_sense"
    assert p.heard_listed("Job Boards > University Job Board", "University Job Board")
    assert not p.heard_listed("Other", "Capital One Event")
