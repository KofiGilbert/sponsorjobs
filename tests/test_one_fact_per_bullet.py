"""One fact, one bullet: an entry never prints the same fact twice.

Seen 2026-11-05 on the Phoenix Contact resume: the "Last-Mile Operations Simulator" project
came out with two bullets that both began "Built/Used a Python discrete-event simulation of a
5,000-order-a-day, 250-driver delivery operation". The person's own two bullets were distinct
(the build, then the result); a rewrite filled the second one to length by copying the first
one's clause from the entry's grounding. Rewrites that restate a sibling are now refused, and
near-identical bullets in the person's own material print once."""

from __future__ import annotations

import copy
from types import SimpleNamespace

from llm.base import FakeLLM
from tailoring import filler as F
from tailoring import linefit as LF
from tailoring.assembler import _dedupe_entry_bullets, _tailor_bullets

BUILT = ("Built a discrete-event simulation of a 5,000-order-a-day, 250-driver delivery "
         "operation to size the fleet, test shift designs at equal driver-hours, and "
         "stress-test demand surges.")
SHOWED = ("Showed a demand-shaped roster beat a flat one by about 5 points of on-time delivery "
          "at no extra cost, the work of about 10 drivers.")
# What the page printed (the second bullet restates the first one's clause).
COPIED = ("Used a Python discrete-event simulation of a 5,000-order-a-day, 250-driver delivery "
          "operation to show a demand-shaped roster beat a flat one by about 5 points of "
          "on-time delivery at no extra cost, the work of about 10 drivers.")
BUILT_PAGE = ("Built a Python discrete-event simulation of a 5,000-order-a-day, 250-driver "
              "delivery operation to size the fleet, test shift designs at equal driver-hours, "
              "and stress-test demand surges, as a personal project.")

PROFILE = {
    "identity": {"name": "Test Person"},
    "projects": [{"title": "Last-Mile Operations Simulator (Python, simulation)",
                  "bullets": [BUILT, SHOWED]}],
    "experience": [
        {"org": "Viva Technologies", "roles": [{"title": "Operations Analyst", "bullets": [
            "Analyzed SQL and Excel data for a fulfillment platform tracking 250 drivers and "
            "5,000+ daily orders.",
            "Turned analysis findings into product and operations decisions on driver capacity "
            "and service levels for a fulfillment platform."]}]},
        {"org": "CSIR", "roles": [{"title": "Research Assistant", "bullets": [
            "Built SQL-based data management pipelines to support structured querying and "
            "analytical reporting for data-intensive research projects, while reviewing complex "
            "datasets in relational databases to preserve data integrity.",
            "Analyzed complex research datasets in relational databases through systematic "
            "review while preserving data integrity."]}]},
    ],
}


def test_the_seen_pair_is_one_fact_said_twice():
    assert F.shares_a_clause(BUILT_PAGE, COPIED)
    assert F.repeats_sibling(SHOWED, COPIED, [BUILT_PAGE])
    # The person's own two bullets are distinct facts, and so are real sibling pairs that
    # merely share a few words ("for a fulfillment platform", "data integrity").
    assert not F.shares_a_clause(BUILT, SHOWED)
    for e in PROFILE["experience"]:
        a, b = e["roles"][0]["bullets"]
        assert not F.shares_a_clause(a, b), (a, b)
        assert not F.same_fact(a, b)


def test_near_identical_bullets_in_the_material_print_once():
    p = copy.deepcopy(PROFILE)
    again = BUILT.replace("stress-test demand surges.", "stress-test surges in demand.")
    p["projects"][0]["bullets"] = [BUILT, again, SHOWED]
    assert _dedupe_entry_bullets(p) == 1
    assert p["projects"][0]["bullets"] == [again, SHOWED]
    # Nothing else in the profile is touched.
    assert p["experience"] == PROFILE["experience"]


BANK_FIRST = ("Turned complex retail and digital banking data into evidence-based advice that "
              "helped senior leaders agree priorities.")
BANK_SECOND = ("Turned complex banking data into clear, evidence-based recommendations that "
               "aligned senior leadership on priorities.")
BANK_DIFFERENT = ("Analyzed banking data to detect fraudulent transactions and alert the risk "
                  "team to suspicious account activity.")


def test_the_banking_variants_collapse_to_the_newer_one():
    assert F.near_duplicate(BANK_FIRST, BANK_SECOND)
    assert F.dedupe_bullets([BANK_FIRST, BANK_SECOND]) == [BANK_SECOND]


def test_the_duplicate_winner_prefers_job_terms_then_the_newer_variant():
    more_terms = lambda b: 2 if b == BANK_SECOND else 0
    more_first = lambda b: 1 if b == BANK_FIRST else 0
    assert F.dedupe_bullets([BANK_FIRST, BANK_SECOND], score=more_terms) == [BANK_SECOND]
    assert F.dedupe_bullets([BANK_FIRST, BANK_SECOND], score=more_first) == [BANK_FIRST]


def test_entry_dedupe_keeps_the_best_bullet_before_the_role_budget():
    p = {"experience": [{"org": "Bank", "roles": [{"title": "Analyst", "bullets": [
        BANK_FIRST, BANK_SECOND, BANK_DIFFERENT]}]}]}
    terms = {"recommendations", "aligned", "leadership"}
    assert _dedupe_entry_bullets(p, terms) == 1
    assert p["experience"][0]["roles"][0]["bullets"] == [BANK_SECOND, BANK_DIFFERENT]


def test_role_budget_selection_never_takes_both_banking_variants():
    from tailoring.assembler import normalize_profile, select_roles_for_jd
    p = normalize_profile({"experience": [{"org": "Bank", "title": "Analyst",
                                          "dates": "2024 to Present",
                                          "bullets": [BANK_FIRST, BANK_SECOND, BANK_DIFFERENT]}]})
    original = copy.deepcopy(p)
    out = select_roles_for_jd(p, "recommendations aligned leadership")
    assert out["experience"][0]["bullets"] == [BANK_SECOND, BANK_DIFFERENT]
    assert p == original


def test_genuinely_different_bullets_that_share_words_both_stay():
    assert not F.near_duplicate(BANK_FIRST, BANK_DIFFERENT)
    assert F.dedupe_bullets([BANK_FIRST, BANK_DIFFERENT]) == [BANK_FIRST, BANK_DIFFERENT]


def test_near_duplicate_requires_the_same_numbers():
    a = "Turned complex banking data into advice that raised retention by 20%."
    b = "Turned complex banking data into advice that raised retention by 35%."
    assert not F.near_duplicate(a, b)
    assert F.dedupe_bullets([a, b]) == [a, b]


class _CopyingLLM(FakeLLM):
    """Rewords the result bullet by restating its sibling's clause, as the model did."""

    def reword_bullet(self, original_text, supported_jd_terms, target_len_chars, jd_text):
        return COPIED if original_text.startswith("Showed") else original_text


def test_a_reword_that_restates_a_sibling_keeps_the_persons_bullet():
    out = _tailor_bullets(copy.deepcopy(PROFILE), "Operations analyst. Python, simulation.",
                          _CopyingLLM())
    bullets = out["projects"][0]["bullets"]
    assert bullets == [BUILT, SHOWED], bullets


def test_the_line_fit_refuses_a_fill_that_restates_a_sibling(monkeypatch):
    """The fit loop asks for a longer second bullet; the answer copies the first bullet's
    clause. It is refused, so the bullet keeps the person's wording."""
    p = {"identity": {"name": "Test Person"},
         "projects": [{"title": "Last-Mile Operations Simulator", "bullets": [BUILT_PAGE, SHOWED]}]}
    short = LF.LineReport(items=[
        LF.ItemFit("bullet", "Sim", BUILT_PAGE, lines=2, last_fill=0.95, slot=0),
        LF.ItemFit("bullet", "Sim", SHOWED, lines=1, last_fill=len(SHOWED) / len(COPIED), slot=1),
    ], left=0.0, right=400.0)
    full = LF.LineReport(items=[
        LF.ItemFit("bullet", "Sim", BUILT_PAGE, lines=2, last_fill=0.95, slot=0),
        LF.ItemFit("bullet", "Sim", COPIED, lines=2, last_fill=0.95, slot=1),
    ], left=0.0, right=400.0)
    calls = {"n": 0}

    def fake_measure(_pdf, _profile, lines=None):
        calls["n"] += 1
        return short if calls["n"] == 1 else full

    class _FillLLM(FakeLLM):
        def fit_bullet(self, text, min_chars, max_chars, jd_text="", context=""):
            return COPIED if text.startswith("Showed") else text

    from tailoring.fact_gate import known_material, source_figures

    def run():
        calls["n"] = 0
        # The fact gate sees the person's material, as in the assembler: every figure and
        # tool in the copy IS theirs (from the sibling), which is why it got through.
        return LF.fit_lines(copy.deepcopy(p), SimpleNamespace(pdf_path="x.pdf"),
                            render=lambda _p: "",
                            compile_fn=lambda _t, _n: SimpleNamespace(pdf_path="y.pdf"),
                            is_clean=lambda _r: True, llm=_FillLLM(), jd_text="", rounds=1,
                            known=known_material(p), known_figures=source_figures(p))

    monkeypatch.setattr(LF, "measure", fake_measure)
    out = run()
    assert out.profile["projects"][0]["bullets"][1] == SHOWED
    assert any("repeats another bullet" in r["claims"] for r in out.rejected)

    # The same run without the guard takes the copy: the test exercises the real path.
    monkeypatch.setattr(F, "repeats_sibling", lambda *_a, **_k: False)
    monkeypatch.setattr(F, "borrows_from_sibling", lambda *_a, **_k: False)   # its twin guard
    monkeypatch.setattr(F, "role_padding", lambda *_a, **_k: [])              # and the phrase check
    assert run().profile["projects"][0]["bullets"][1] == COPIED


# --- A project bullet with a figure is kept like a job bullet (Kofi's Google page, 2026-11-10) ---
# Both of his saved Last-Mile bullets name the 5,000-order, 250-driver operation; the second adds
# its own result. The two shared figures made it a "repeat" and it never reached the page.
SIM_BUILT = ("Built a Python discrete-event simulation of a delivery operation (5,000 orders a "
             "day, 250 drivers) to size the fleet and test alternative shift designs against "
             "realistic daily demand patterns, driver availability and delivery deadlines.")
SIM_RESULT = ("Ran repeated Python simulations of a 5,000-order, 250-driver delivery operation "
              "showing a demand-shaped roster beat a flat one by about 5 points of on-time "
              "delivery at equal cost, matching about 10 drivers to actual peak order hours.")


def _google_profile():
    return {
        "identity": {"name": "Test Person"},
        "projects": [{"title": "Last-Mile Operations Simulator", "bullets": [SIM_BUILT, SIM_RESULT]},
                     {"title": "Gate Check", "bullets": [
                         "Built a gate and yard app that imports the inbound schedule from a photo."]}],
        "experience": [{"org": "Acme", "roles": [{"title": "Analyst", "bullets": [
            "Processed 280,000+ job postings a day into 145,000+ matched roles.",
            "Led business analysis and reporting for the retail and digital lines.",
            "Owned the KPI frameworks for both banking lines."]}]}],
        "skills": {"A": "SQL", "B": "Excel", "C": "Python", "D": "Tableau", "E": "Jira"},
    }


def test_a_result_with_its_own_numbers_is_not_a_repeat():
    assert not F.same_fact(SIM_BUILT, SIM_RESULT)
    p = _google_profile()
    assert _dedupe_entry_bullets(p) == 0
    assert p["projects"][0]["bullets"] == [SIM_BUILT, SIM_RESULT]
    # The same figures with nothing of its own is still one fact said twice.
    assert F.same_fact(SIM_BUILT, "Simulated a 5,000-order, 250-driver delivery operation.")


def test_making_room_never_takes_a_figured_project_bullet():
    from tailoring.assembler import _Cuts, _make_room
    p = _google_profile()
    trims: list = []
    undo = _make_room(p, _Cuts(trims, (), None), order=[], older_roles=False)
    assert undo is not None
    assert p["projects"][0]["bullets"] == [SIM_BUILT, SIM_RESULT]
    assert trims[-1]["kind"] == "skills_line"              # a skills line went instead
    undo()
    assert len(p["skills"]) == 5


def test_the_one_page_shrink_cuts_a_figureless_bullet_before_a_figured_project_one():
    from tailoring.assembler import _Cuts, _drop_trailing_bullet
    p = _google_profile()
    p["experience"][0]["roles"][0]["bullets"] = p["experience"][0]["roles"][0]["bullets"][:2]
    trims: list = []
    assert _drop_trailing_bullet(p, _Cuts(trims, (), None))
    assert p["projects"][0]["bullets"] == [SIM_BUILT, SIM_RESULT]
    assert trims[-1]["text"].startswith("Led business analysis")


def test_a_figureless_project_goes_before_a_figured_one():
    from tailoring.assembler import _shrink_once
    p = _google_profile()
    # Three projects (two always stay, assembler.PROJECTS_MIN): the figured one is last.
    p["projects"].insert(1, {"title": "Shelf Tracker", "bullets": [
        "Made a phone app that logs pantry items by barcode and reminds before they expire."]})
    p["projects"].append(p["projects"].pop(0))            # the figured project is now last
    for e in p["projects"] + p["experience"]:
        for r in e.get("roles") or [e]:
            r["bullets"] = r["bullets"][:1]
    p["skills"] = {"A": "SQL"}
    trims: list = []
    assert _shrink_once(p, trims)
    assert len(p["projects"]) == 2
    assert "Last-Mile Operations Simulator" in [x["title"] for x in p["projects"]]
    # Two projects is the floor: the next cut is not a project.
    assert _shrink_once(p, trims)
    assert len(p["projects"]) == 2


def test_a_result_in_small_numbers_counts_as_a_figure_for_the_cuts():
    # The intake's wording of Last-Mile's result has no large figure ("about 5 points ... about
    # 10 drivers"), and the one-page fit took it while figureless job bullets stood.
    from tailoring.assembler import _Cuts, _drop_trailing_bullet
    assert F.has_figure(SHOWED) and not F.has_figure("Led business analysis for both lines.")
    assert not F.has_figure("Joined in 2021 as an analyst.")
    p = _google_profile()
    p["projects"][0]["bullets"] = [BUILT, SHOWED]
    p["experience"][0]["roles"][0]["bullets"] = p["experience"][0]["roles"][0]["bullets"][:2]
    trims: list = []
    assert _drop_trailing_bullet(p, _Cuts(trims, (), None))
    assert p["projects"][0]["bullets"] == [BUILT, SHOWED]
