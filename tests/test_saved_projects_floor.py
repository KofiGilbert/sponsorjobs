"""A resume built from the saved profile shows two projects when the person has two or more
(2026-12-01).

The page floor (``assembler.PROJECTS_MIN``) only ever saw the projects it was handed. A build
"from my saved profile" handed it the saved profile's projects, and the saved profile is the
last page saved: saving a page wrote back only the projects that page showed, so each cut (the
project cap, the one-page fit, "leave X off this resume") was made permanent. After a few
resumes the saved profile held one project while the person's intake material still held
three, and every new resume showed one.

Now:

* a build from the saved profile brings back the person's own intake projects the saved profile
  lost (``WebIntake._restore_saved_projects``), never a placeholder suggestion and never after
  "I have no projects";
* saving a page keeps the projects the build cut in the durable profile
  (``WebIntake._restore_choice_projects``), as it already kept every role and bullet.

Made-up data only.
"""

from __future__ import annotations

import copy

from conftest import requires_latex
from intake.memory import ConversationMemory
from llm.base import FakeLLM
from tailoring import assembler as A
from test_project_floor_and_dupes import JD, OTHERS, _profile, _project
from ui.records import CVRecords
from ui.session import WebIntake

BUDGET = _project("Budget Buddy", "Python, React", [
    "Built an open-source budgeting app in Python that sorts bank transactions into categories.",
    "Added monthly reports that flag the categories that went over budget."])


def _essentials(profile: dict, projects: list) -> dict:
    return {"identity": dict(profile["identity"]), "education": copy.deepcopy(profile["education"]),
            "experience": [{"org": e["org"], "location": e["location"], **r}
                           for e in profile["experience"] for r in e["roles"]],
            "projects": copy.deepcopy(projects), "interests": profile.get("interests", ""),
            "declined": []}


def _session(tmp_path, template_source="x", saved_projects=(BUDGET,), intake=None):
    saved = dict(_profile(list(saved_projects)), interests="Trail running, chess, baking bread")
    ess = _essentials(saved, intake if intake is not None else [BUDGET] + OTHERS)
    mem = ConversationMemory(":memory:")
    mem.save("default", saved, ess, [])
    s = WebIntake(JD, template_source, FakeLLM(), mem, CVRecords(":memory:"), tmp_path,
                  jobname="cv", palace_dir=tmp_path / "p")
    s.github_status = lambda: {"connected": False, "login": ""}
    s.github_token = lambda: ""
    return s


def _names(projects) -> list[str]:
    return [p.get("org") or p.get("title") for p in projects]


# --------------------------------------------------------------------------- the restore
def test_intake_projects_the_saved_profile_lost_come_back_in_their_place(tmp_path):
    s = _session(tmp_path)
    base = copy.deepcopy(s.saved_profile)
    assert _names(base["projects"]) == ["Budget Buddy"]
    back = s._restore_saved_projects(base)
    assert back == ["Shop Forecast", "Trail Map", "Recipe Swap"]
    assert _names(base["projects"]) == ["Budget Buddy", "Shop Forecast", "Trail Map", "Recipe Swap"]
    assert _names(s.saved_profile["projects"]) == ["Budget Buddy"]    # the saved copy untouched


def test_a_project_already_saved_is_not_added_twice(tmp_path):
    # The saved page names it a little differently, or links the same repository.
    renamed = dict(OTHERS[0], org="Shop Forecast (Python)")
    linked = dict(OTHERS[1], org="Offline Trail Maps", link="https://example.com/alex/trail-map/")
    intake = [BUDGET, OTHERS[0], dict(OTHERS[1], link="https://example.com/alex/trail-map")]
    s = _session(tmp_path, saved_projects=(BUDGET, renamed, linked), intake=intake)
    base = copy.deepcopy(s.saved_profile)
    assert s._restore_saved_projects(base) == []
    assert len(base["projects"]) == 3


def test_suggestions_and_declined_projects_never_come_back(tmp_path):
    idea = dict(_project("Churn Model Idea", "Python", ["Build a churn model on public data."]),
                suggested=True)
    s = _session(tmp_path, intake=[BUDGET, idea])
    base = copy.deepcopy(s.saved_profile)
    assert s._restore_saved_projects(base) == []
    s2 = _session(tmp_path, intake=[BUDGET] + OTHERS)
    s2.essentials["declined"] = ["projects"]
    base2 = copy.deepcopy(s2.saved_profile)
    assert s2._restore_saved_projects(base2) == []


def test_saving_a_page_keeps_the_projects_the_build_cut():
    """The durable profile keeps a project the cap or the fit cut; the page keeps its own."""
    s = WebIntake.__new__(WebIntake)
    s.profile = _profile([BUDGET] + OTHERS)
    page = _profile([BUDGET, OTHERS[0]])
    page["projects"][0]["bullets"] = ["Tailored wording of the budgeting app bullet."]

    class _Built:
        choices_report = {"excluded": {}}
        trims = [{"kind": "project", "label": "Trail Map"},
                 {"kind": "project", "label": "Recipe Swap"}]
    s.assembled = _Built()
    whole = s._restore_choice_projects(page)
    assert _names(whole["projects"]) == ["Budget Buddy", "Shop Forecast", "Trail Map", "Recipe Swap"]
    assert whole["projects"][0]["bullets"] == ["Tailored wording of the budgeting app bullet."]
    # Nothing cut: the page's projects stand as they are (a project removed by the person
    # in an edit is not in the profile, so it never comes back).
    _Built.trims = []
    assert _names(s._restore_choice_projects(page)["projects"]) == ["Budget Buddy", "Shop Forecast"]


# --------------------------------------------------------------------------- the real build
@requires_latex
def test_a_build_from_a_one_project_saved_profile_shows_two(template_source, workdir):
    s = _session(workdir, template_source)
    s.start()
    s.essentials["declined"] = ["address", "github", "linkedin", "blog", "courses"]
    st = s.build_from_saved()
    assert st["phase"] == "review", st.get("messages")
    page = s.assembled.profile_used
    assert s.assembled.ok and s.assembled.compile.pages == 1
    assert len(page["projects"]) >= A.PROJECTS_MIN, _names(page["projects"])
    assert all(1 <= len(p["bullets"]) <= A.PROJECT_BULLETS_MAX for p in page["projects"])
    # The projects the page left out stay in the person's profile for the next resume.
    assert set(_names(s.profile["projects"])) >= {"Budget Buddy", "Shop Forecast", "Trail Map",
                                                  "Recipe Swap"}
    # A restored project is the person's own material, never listed as a change.
    shown = {str(b) for p in page["projects"] for b in p["bullets"]}
    restored = {str(b) for p in OTHERS for b in p["bullets"]}
    assert not any(c.get("before") == "" and c.get("after") in restored & shown
                   for c in (st.get("changes") or {}).get("reworded") or [])
