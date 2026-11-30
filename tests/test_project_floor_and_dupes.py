"""Projects show at least two, carry at most two bullets each, and no claim is said twice
(Kofi, 2026-11-30).

A freshly tailored page showed ONE project with FOUR bullets, two of them the other two
reworded ("Built an open-source ... app that tailors ..." and "Built an open-source ... app in
Python and TypeScript that compares ..."), while the person had nine public repositories. Three
things let it through:

* the one-page fit dropped projects down to ONE ("one always stays") before it trimmed project
  bullets, so the second project went while the first kept all four;
* nothing held a project to a bullet count, so a project whose saved bullets were merged with
  its intake bullets carried every one of them;
* the repeat test (``filler.same_fact``) needs a 7-word shared run or the same figures, so the
  same claim reworded passed it, both when the saved bullets were merged and on the page.

The rules now: a page shows at least ``PROJECTS_MIN`` (2) projects when the person has them, the
most relevant to the job; a project carries at most ``PROJECT_BULLETS_MAX`` (2) bullets; and no
two bullets anywhere on the page make the same claim (``filler.near_duplicate``).

Made-up data only.
"""

from __future__ import annotations

import copy

from conftest import requires_latex
from intake.memory import ConversationMemory
from llm.base import FakeLLM
from tailoring import assembler as A
from tailoring.assembler import (_dedupe_page_bullets, _shrink_once, assemble_cv,
                                 capped_project_trims, normalize_profile, ranked_roles,
                                 restore_trim, select_roles_for_jd, trim_id)
from tailoring.filler import dedupe_bullets, near_duplicate
from ui.records import CVRecords
from ui.session import WebIntake

JD = ("Analytics Lead, Small Business Insights. Turn customer and transaction data into "
      "strategy for small business owners. Python, SQL, dashboards, forecasting, and clear "
      "storytelling with data for product and sales leaders.")

# The same claim, reworded: what the page showed twice.
APP_A = ("Built an open-source budgeting app that sorts each bank transaction into a category "
         "and reports which months went over budget")
APP_B = ("Built an open-source budgeting app in Python and React that groups bank transactions "
         "into categories and reports monthly overspending by category")
COACH_A = ("Developed an AI speaking coach that includes a recorded, scored practice "
           "conversation with feedback on every answer")
COACH_B = ("Developed an AI speaking practice tool that records and scores a practice "
           "conversation simulation")

_WORK = [
    "Built the weekly revenue dashboard in SQL and Tableau that sales leaders use to set quotas for each region.",
    "Forecast small business churn in Python with a gradient boosted model, flagging at-risk accounts a month early.",
    "Ran pricing experiments with the product team and wrote up the lift and its confidence interval for leadership.",
    "Interviewed forty shop owners about cash flow and turned the findings into the roadmap for a new invoicing feature.",
    "Cleaned five years of transaction records, fixing duplicated merchant names before the annual pricing review.",
    "Set up row-level access rules so each regional manager sees only their own accounts, closing an audit finding.",
    "Automated the quarterly board pack in Python so its numbers refresh from the warehouse instead of by hand.",
    "Mentored two junior analysts through their first production reports with paired reviews every week.",
    "Mapped payment codes from three processors into one schema so finance could reconcile without lookups.",
    "Defined a customer health score with support and success leads and shipped it as a Looker explore.",
    "Profiled slow queries and added materialized views, bringing the executive dashboard under ten seconds.",
    "Partnered with legal to delete customer records on request within thirty days, with an audit log each time.",
]


SYNC = "Added a nightly sync that imports statements from three banks as CSV files."


def _project(name, tools, bullets):
    return {"org": name, "title": "", "tools": tools, "dates": "", "bullets": list(bullets)}


def _profile(projects) -> dict:
    """Six years over two jobs (an experienced person: at most 2 projects)."""
    return {
        "identity": {"name": "Alex Doe", "email": "alex@example.com", "address": "Denver, CO"},
        "education": [{"school": "State University", "location": "Denver, CO",
                       "degree": "Bachelor of Science in Statistics", "date": "May 2019"}],
        "skills": {"Analytics": "Python, SQL, pandas, forecasting", "BI": "Tableau, Looker",
                   "Data": "dbt, Snowflake", "Tools": "Git, Jira"},
        "experience": [
            {"org": "Northwind Payments", "location": "Denver, CO", "roles": [
                {"title": "Senior Data Analyst", "dates": "July 2022 - Present", "bullets": _WORK[:6]}]},
            {"org": "Harbor Retail", "location": "Denver, CO", "roles": [
                {"title": "Data Analyst", "dates": "June 2019 - June 2022", "bullets": _WORK[6:]}]},
        ],
        "projects": copy.deepcopy(projects),
    }


# One project whose saved bullets were merged with its intake bullets: four, two pairs alike.
MERGED = _project("Budget Buddy", "Python, React", [APP_A, COACH_A, APP_B, COACH_B])
OTHERS = [
    _project("Shop Forecast", "Python, pandas", [
        "Forecast weekly sales for a small bakery from two years of till data in Python.",
        "Shipped a dashboard that tells the owner how much dough to prepare each morning."]),
    _project("Trail Map", "Swift", [
        "Made an iPhone app that downloads hiking maps for offline use on the trail."]),
    _project("Recipe Swap", "React, Firebase", [
        "Built a recipe sharing site where home cooks trade weekly meal plans with friends."]),
]


def _page_bullets(page: dict) -> list[str]:
    out = []
    for e in (page.get("experience") or []) + (page.get("projects") or []):
        for r in e.get("roles") or [e]:
            out += [str(b) for b in r.get("bullets") or []]
    return out


def _no_near_duplicates(bullets: list[str]) -> list[tuple[str, str]]:
    return [(a, b) for i, a in enumerate(bullets) for b in bullets[:i] if near_duplicate(a, b)]


# --------------------------------------------------------------------------- the repeat test
def test_the_same_claim_reworded_is_a_near_duplicate():
    assert near_duplicate(APP_A, APP_B)
    assert near_duplicate(COACH_A, COACH_B)
    assert dedupe_bullets([APP_A, COACH_A, APP_B, COACH_B]) == [APP_A, COACH_A]


def test_different_claims_are_not_near_duplicates():
    assert not near_duplicate(APP_A, COACH_A)
    assert not any(near_duplicate(a, b) for i, a in enumerate(_WORK) for b in _WORK[:i])
    # A build and its result, each with its own numbers, are two facts.
    assert not near_duplicate(
        "Built a simulation of a 4,000-order, 120-driver delivery operation in Python.",
        "Ran the simulation to show a staggered roster beat a flat one by 6 points with 8 drivers.")


# --------------------------------------------------------------------------- the selection
def test_a_project_keeps_at_most_two_distinct_bullets():
    rep: dict = {}
    out = select_roles_for_jd(normalize_profile(_profile([MERGED] + OTHERS)), JD, report=rep)
    assert len(out["projects"]) == 2
    for p in out["projects"]:
        assert 1 <= len(p["bullets"]) <= A.PROJECT_BULLETS_MAX
        assert not _no_near_duplicates(p["bullets"])
    budget = next(p for p in out["projects"] if p["org"] == "Budget Buddy")
    assert budget["bullets"] == [APP_A, COACH_A]                    # the person's order
    # What the cap left out is listed with Put back.
    cut = [t for t in capped_project_trims(rep) if t["kind"] == "bullet"]
    assert sorted(t["text"] for t in cut) == sorted([APP_B, COACH_B])
    assert all(t["section"] == "projects" and t.get("cap") for t in cut)


def test_two_projects_show_when_the_person_has_two():
    out = select_roles_for_jd(normalize_profile(_profile([MERGED, OTHERS[1]])), JD)
    assert [p["org"] for p in out["projects"]] == ["Budget Buddy", "Trail Map"]


def test_a_put_back_project_bullet_stays():
    prof = normalize_profile(_profile([MERGED] + OTHERS))
    rep: dict = {}
    select_roles_for_jd(prof, JD, report=rep)
    t = next(t for t in capped_project_trims(rep) if t["text"] == APP_B)
    page = select_roles_for_jd(prof, JD, keep={t["id"]})
    budget = next(p for p in page["projects"] if p["org"] == "Budget Buddy")
    assert APP_B in budget["bullets"]
    assert t["id"] == trim_id("bullet", "Budget Buddy", APP_B)
    # restore_trim puts it back in place on a page that lost it.
    p2 = {"projects": [_project("Budget Buddy", "", [APP_A])]}
    assert restore_trim(p2, t) and APP_B in p2["projects"][0]["bullets"]


# --------------------------------------------------------------------------- the one-page fit
def test_the_fit_never_takes_the_page_below_two_projects():
    page = select_roles_for_jd(normalize_profile(_profile([MERGED] + OTHERS)), JD)
    trims: list = []
    steps = 0
    while _shrink_once(page, trims) and steps < 80:
        steps += 1
        assert len(page["projects"]) >= A.PROJECTS_MIN
    # Project bullets went down to one each before any job bullet.
    first_job = next(i for i, t in enumerate(trims) if t["section"] == "experience")
    assert all(t["section"] == "projects" for t in trims[:first_job])
    assert not any(t["kind"] == "project" for t in trims)


def test_making_room_keeps_two_projects():
    page = select_roles_for_jd(normalize_profile(_profile([MERGED] + OTHERS)), JD)
    cuts = A._Cuts([], (), {})
    order = sorted(ranked_roles(page), key=lambda x: x[0])
    while A._make_room(page, cuts, order, older_roles=False) is not None:
        pass
    assert len(page["projects"]) == 2


# --------------------------------------------------------------------------- page-wide dedupe
def test_no_claim_twice_anywhere_on_the_page():
    page = {
        "experience": [{"org": "Northwind Payments", "roles": [
            {"title": "Analyst", "dates": "2022 - Present", "bullets": [APP_A, _WORK[0]]}]}],
        "projects": [_project("Budget Buddy", "", [APP_B, COACH_A, SYNC]),
                     _project("Coach", "", [COACH_B]),
                     _project("Shop Forecast", "", [_WORK[1]])],
    }
    dropped = _dedupe_page_bullets(page)
    assert sorted(dropped) == sorted([APP_B, COACH_A])
    # The job keeps its bullet. A project whose only bullet repeats another keeps it, and the
    # earlier copy goes, since its project keeps another bullet.
    assert page["experience"][0]["roles"][0]["bullets"] == [APP_A, _WORK[0]]
    assert page["projects"][0]["bullets"] == [SYNC]
    assert page["projects"][1]["bullets"] == [COACH_B]
    assert not _no_near_duplicates(_page_bullets(page))


def test_the_dedupe_never_empties_an_entry():
    page = {"experience": [{"org": "Northwind Payments", "roles": [
                {"title": "Analyst", "dates": "2022 - Present", "bullets": [APP_A]}]}],
            "projects": [_project("Budget Buddy", "", [APP_B])]}
    assert _dedupe_page_bullets(page) == []
    assert page["projects"][0]["bullets"] == [APP_B]


# --------------------------------------------------------------------------- saved + intake
def test_a_reworded_intake_bullet_does_not_come_back_beside_its_reword(tmp_path):
    """The saved page holds a project's TAILORED wording; the intake still has the original.
    The original is the same claim, so it does not come back as a second bullet."""
    s = WebIntake(JD, "x", FakeLLM(), ConversationMemory(":memory:"), CVRecords(":memory:"),
                  tmp_path, jobname="cv", palace_dir=tmp_path / "p")
    s.essentials["projects"] = [_project("Budget Buddy", "", [APP_B, COACH_B])]
    base = {"projects": [_project("Budget Buddy", "", [APP_A, COACH_A])]}
    assert s._restore_project_bullets(base) == []
    assert base["projects"][0]["bullets"] == [APP_A, COACH_A]


# --------------------------------------------------------------------------- the real page
@requires_latex
def test_the_real_page_shows_two_projects_two_bullets_each_no_repeats(template_source, workdir):
    res = assemble_cv(template_source, _profile([MERGED] + OTHERS), JD, FakeLLM(), workdir,
                      tailor=False, fill_writes=False)
    assert res.ok and res.compile.pages == 1
    page = res.profile_used
    assert len(page["projects"]) == 2, [p["org"] for p in page["projects"]]
    assert all(1 <= len(p["bullets"]) <= A.PROJECT_BULLETS_MAX for p in page["projects"])
    assert not _no_near_duplicates(_page_bullets(page))
    counts = [len(r.get("bullets") or []) for _k, _e, r in
              sorted(ranked_roles(page), key=lambda x: x[0])]
    assert min(counts) >= A.OLDEST_FLOOR, counts
