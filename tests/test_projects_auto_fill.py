"""The template's project floor is filled automatically (Kofi, 2026-12-01).

"The template is a promise": a template with a Projects section shows at least
``assembler.PROJECTS_MIN`` (2) projects. When a build would show fewer, the gap is filled from
the person's saved projects and their GitHub repositories, judged together for the job in one
ranking (ui/repo_rank.py). Only a strong or some fit with checked bullets goes on; strong before
some; a saved project wins a tie. One message after the build says what was added, with Swap;
when nothing fits it recommends projects to build (each joins after its quiz); with no projects
at all the line depends on how the person got here (a template they chose, or Tailor & apply).

Made-up data only. FakeLLM ranks by how many of the job's skills each item's own text names
(2+ strong, 1 some, else none).
"""

from __future__ import annotations

import copy

import pytest

from agent import resume_chat as rc
from conftest import requires_latex
from intake.memory import ConversationMemory
from llm.base import FakeLLM
from tailoring import assembler as A
from test_project_floor_and_dupes import JD, _profile, _project
from ui.records import CVRecords
from ui.session import WebIntake

LOGIN = "octo-tester"

STRONG_A = {"name": "shop-forecast", "description": "Sales forecasting in Python and SQL",
            "readme": "Forecasts weekly sales for small shops with Python and SQL models."}
STRONG_B = {"name": "kpi-board", "description": "Dashboards for Python and SQL data",
            "readme": "Builds dashboards from Python and SQL extracts for store managers."}
SOME_A = {"name": "metric-dashboards", "description": "Dashboards for a bakery",
          "readme": "Shows dashboards of the bakery's daily orders."}
SOME_B = {"name": "py-notes", "description": "Notes kept in Python",
          "readme": "A small notes tool written in Python."}
NONE_A = {"name": "chess-clock", "description": "A chess clock",
          "readme": "A chess clock for club nights."}
NONE_B = {"name": "garden-log", "description": "A garden diary",
          "readme": "Keeps a diary of what grew in the garden."}
NO_TEXT = {"name": "empty-thing", "description": "", "readme": ""}

SAVED_SOME = _project("Bakery Dashboards", "Tableau", [
    "Built dashboards that show a bakery owner which loaves sell out first each week."])
SAVED_STRONG = _project("Store Forecaster", "Python, SQL", [
    "Forecast store demand in Python from SQL extracts of two years of till data."])


@pytest.fixture(autouse=True)
def _flag(monkeypatch):
    monkeypatch.setenv(rc.FLAG, "1")


def _repos(monkeypatch, repos):
    from ui import github_repos, repo_rank
    monkeypatch.setattr(github_repos, "list_repos", lambda login, token="": {
        "ok": True, "login": login, "repos": [
            dict({k: v for k, v in r.items() if k != "readme"}, full_name=f"{login}/{r['name']}",
                 url=f"https://github.com/{login}/{r['name']}",
                 pushed_at="2026-09-01T00:00:00Z", created_at="2026-08-01T00:00:00Z")
            for r in repos]})
    readmes = {r["name"]: r.get("readme", "") for r in repos}
    monkeypatch.setattr(repo_rank, "fetch_details", lambda full, pushed_at, token="", now=None: {
        "readme": readmes.get(full.split("/")[-1], ""), "languages": [], "paths": []})


def _session(workdir, template_source="x", saved_projects=(), connected=True, entry="tailor"):
    saved = dict(_profile(list(saved_projects)), interests="Trail running, chess, baking bread")
    ess = {"identity": dict(saved["identity"]), "education": copy.deepcopy(saved["education"]),
           "experience": [{"org": e["org"], "location": e["location"], **r}
                          for e in saved["experience"] for r in e["roles"]],
           "projects": copy.deepcopy(list(saved_projects)), "interests": saved["interests"],
           "declined": []}
    mem = ConversationMemory(":memory:")
    mem.save("default", saved, ess, [])
    s = WebIntake(JD, template_source, FakeLLM(), mem, CVRecords(":memory:"), workdir,
                  jobname="cv", palace_dir=workdir / "p")
    s.github_status = lambda: {"connected": connected, "login": LOGIN if connected else ""}
    s.github_token = lambda: ""
    s.entry = entry
    s.profile = copy.deepcopy(saved)
    return s


def _names(projects) -> list[str]:
    return [p.get("org") or p.get("title") for p in projects]


class _Built:
    """A built page for the message step: only its projects are read."""
    ok = True
    trims: list = []

    def __init__(self, projects):
        self.profile_used = {"projects": [dict(p) for p in projects]}


def _say(s, monkeypatch, gaps=("machine learning",)):
    s.assembled = _Built(s.profile.get("projects") or [])
    monkeypatch.setattr(s, "_project_gaps", lambda: list(gaps))
    msgs = []
    cards = s._auto_fill_say(msgs)
    return msgs, cards


def _ideas(n=3):
    return {"ideas": [{"title": t, "pitch": "A small project for this job.", "skills": ["Python"]}
                      for t in ("Churn Radar", "Price Watch", "Shift Planner")[:n]]}


# --------------------------------------------------------------------------- the auto-fill
def test_two_strong_repos_are_added_and_said_with_swap(workdir, monkeypatch):
    _repos(monkeypatch, [NONE_A, STRONG_A, SOME_A, STRONG_B])
    s = _session(workdir)
    s._auto_fill_projects()
    assert _names(s.profile["projects"]) == ["shop-forecast", "kpi-board"]
    assert all(p["bullets"] and p["source"] == "github" for p in s.profile["projects"])
    msgs, cards = _say(s, monkeypatch)
    assert msgs == ["I added two of your GitHub projects that fit this job: shop-forecast and "
                    "kpi-board. Want a different one? Click Swap."]
    assert cards[0]["offer"] == s.PROJECT_OFFER
    btn = cards[0]["buttons"][0]
    assert btn["label"] == "Swap" and s.action_tokens[btn["token"]]["kind"] == "swap_auto"
    assert s.action_tokens[btn["token"]]["replace"] == ["shop-forecast", "kpi-board"]
    assert s._project_offered          # the first build's verdict does not speak again


def test_some_fit_is_used_when_no_repo_is_strong(workdir, monkeypatch):
    _repos(monkeypatch, [NONE_A, SOME_A, NONE_B])
    s = _session(workdir, saved_projects=[SAVED_STRONG])
    s._auto_fill_projects()
    assert _names(s.profile["projects"]) == ["Store Forecaster", "metric-dashboards"]
    msgs, _cards = _say(s, monkeypatch)
    assert msgs[0].startswith("I added your GitHub project metric-dashboards, which fits this job.")


def test_strong_comes_before_some(workdir, monkeypatch):
    _repos(monkeypatch, [SOME_A, SOME_B, STRONG_A])
    s = _session(workdir, saved_projects=[SAVED_STRONG])
    s._auto_fill_projects()
    assert _names(s.profile["projects"]) == ["Store Forecaster", "shop-forecast"]


def test_repos_that_do_not_fit_are_not_added_and_projects_are_recommended(workdir, monkeypatch):
    _repos(monkeypatch, [NONE_A, NONE_B, NO_TEXT])
    s = _session(workdir)
    s.ideas_for = lambda: _ideas()
    s.start_build = lambda idea, for_resume: {"id": "p1", "title": idea["title"]}
    s._auto_fill_projects()
    assert s.profile["projects"] == []
    s.entry = "tailor"
    msgs, cards = _say(s, monkeypatch, gaps=["forecasting", "SQL"])
    # No projects at all: the Tailor & apply line, said after the honest repo verdict.
    assert msgs[0].startswith("None of your GitHub projects closely match this job. Your resume is "
                              "ready.")


def test_one_project_short_recommends_one_build(workdir, monkeypatch):
    _repos(monkeypatch, [NONE_A, NONE_B])
    s = _session(workdir, saved_projects=[SAVED_STRONG])
    s.ideas_for = lambda: _ideas()
    s.start_build = lambda idea, for_resume: {"id": "p1", "title": idea["title"]}
    s._auto_fill_projects()
    assert _names(s.profile["projects"]) == ["Store Forecaster"]
    msgs, cards = _say(s, monkeypatch, gaps=["forecasting", "dashboards"])
    assert msgs == ["None of your GitHub projects closely match this job, which asks for forecasting "
                    "and dashboards. I recommend building Churn Radar. Once you build it and pass a "
                    "short quiz, I'll add it to your resume. Or tell me which of your GitHub "
                    "projects to use instead."]
    ideas = [c for c in cards if c.get("type") == "ideas"]
    assert len(ideas) == 1 and [i["title"] for i in ideas[0]["ideas"]] == ["Churn Radar"]
    assert s.action_tokens[ideas[0]["token"]]["kind"] == "build"
    # Said once per chat: a rebuild does not repeat it.
    s._auto_fill_projects()
    assert _say(s, monkeypatch)[1] is None


def test_a_template_without_projects_does_nothing(workdir, monkeypatch):
    _repos(monkeypatch, [STRONG_A, STRONG_B])
    s = _session(workdir)
    s.sections = [x for x in s.sections if x != "projects"]
    s._auto_fill_projects()
    assert s.profile["projects"] == [] and s._auto_fill is None
    assert getattr(s.llm, "rank_calls", 0) == 0


def test_a_full_page_does_nothing(workdir, monkeypatch):
    _repos(monkeypatch, [STRONG_A, STRONG_B])
    s = _session(workdir, saved_projects=[SAVED_STRONG, SAVED_SOME])
    s._auto_fill_projects()
    assert s._auto_fill is None and getattr(s.llm, "rank_calls", 0) == 0


def test_a_private_repo_goes_on_without_a_link(workdir, monkeypatch):
    _repos(monkeypatch, [dict(STRONG_A, private=True), STRONG_B])
    s = _session(workdir)
    s._auto_fill_projects()
    by = {p["org"]: p for p in s.profile["projects"]}
    assert by["shop-forecast"]["link"] == ""
    assert by["kpi-board"]["link"] == f"https://github.com/{LOGIN}/kpi-board"


def test_declined_projects_are_respected(workdir, monkeypatch):
    _repos(monkeypatch, [STRONG_A, STRONG_B])
    s = _session(workdir)
    s.essentials["declined"] = ["projects"]
    s._auto_fill_projects()
    assert s.profile["projects"] == [] and s._auto_fill.get("declined")
    assert getattr(s.llm, "rank_calls", 0) == 0          # their repos are not even judged
    msgs, _cards = _say(s, monkeypatch)
    assert msgs[0].startswith("Your resume is ready. Adding at least 2 projects")


def test_a_repo_taken_off_this_resume_is_not_put_back(workdir, monkeypatch):
    from applicant.rules import project_id
    _repos(monkeypatch, [STRONG_A, STRONG_B, SOME_A])
    s = _session(workdir)
    s.session_choices[project_id({"org": "shop-forecast"})] = "hide"
    s._auto_fill_projects()
    assert _names(s.profile["projects"]) == ["kpi-board", "metric-dashboards"]


def test_a_saved_project_wins_a_tie(workdir, monkeypatch):
    # A guided build whose chat named no projects: the saved profile's project and a repo both
    # fit "some"; one place is open, the saved project takes it.
    _repos(monkeypatch, [SOME_A])
    s = _session(workdir, saved_projects=[SAVED_STRONG, SAVED_SOME])
    s.profile["projects"] = [copy.deepcopy(SAVED_STRONG)]
    s._auto_fill_projects()
    assert _names(s.profile["projects"]) == ["Store Forecaster", "Bakery Dashboards"]
    msgs, _cards = _say(s, monkeypatch)
    assert msgs[0].startswith("I added Bakery Dashboards from your saved projects")


def test_no_projects_line_when_the_person_chose_the_template(workdir, monkeypatch):
    s = _session(workdir, connected=False, entry="template")
    s._auto_fill_projects()
    msgs, cards = _say(s, monkeypatch)
    assert msgs[0].startswith("This template has space for 2 projects, and you don't have any yet, "
                              "so your resume won't fully match the template. Adding projects "
                              "will fill that space.")
    labels = [b.get("label") for b in cards[0]["buttons"]]
    assert "Connect GitHub" in labels


def test_no_projects_line_after_tailor_and_apply(workdir, monkeypatch):
    s = _session(workdir, connected=False, entry="tailor")
    s._auto_fill_projects()
    msgs, cards = _say(s, monkeypatch)
    assert msgs[0].startswith("Your resume is ready. Adding at least 2 projects would make it "
                              "stronger and more well-rounded. Want me to suggest some that fit "
                              "this job?")
    assert {"label": "Suggest projects", "send": s.SUGGEST_SEND} in cards[0]["buttons"]
    assert "—" not in msgs[0] and "–" not in msgs[0]


def test_flag_off_changes_nothing(workdir, monkeypatch):
    monkeypatch.delenv(rc.FLAG, raising=False)
    _repos(monkeypatch, [STRONG_A, STRONG_B])
    s = _session(workdir)
    s._auto_fill_projects()
    assert s.profile["projects"] == [] and s._auto_fill is None


def test_the_entry_point_survives_a_restored_chat():
    from ui import builder_sessions
    assert {"entry", "_auto_added", "_floor_said"} <= set(builder_sessions._FIELDS)


# --------------------------------------------------------------------------- the real build
@requires_latex
def test_a_build_from_the_saved_profile_fills_two_then_swap_and_named_repos(
        template_source, workdir, monkeypatch):
    _repos(monkeypatch, [NONE_A, STRONG_A, STRONG_B, SOME_A, SOME_B])
    s = _session(workdir, template_source)
    s.start()
    s.essentials["declined"] = ["address", "github", "linkedin", "blog", "courses"]
    st = s.build_from_saved()
    assert st["phase"] == "review", st.get("messages")
    page = s.assembled.profile_used
    assert s.assembled.ok and s.assembled.compile.pages == 1
    assert _names(page["projects"]) == ["shop-forecast", "kpi-board"]
    assert len(page["projects"]) >= A.PROJECTS_MIN
    said = " ".join(t.get("content") or "" for t in s.history if t.get("role") == "agent")
    assert "I added two of your GitHub projects that fit this job: shop-forecast and kpi-board." in said
    tok = next(b["token"] for t in s.history for c in [t.get("card")] + list(t.get("cards") or [])
               if isinstance(c, dict) for b in c.get("buttons") or [] if b.get("label") == "Swap")

    # [Swap]: the ranked list, then the pick takes the place of the weaker auto-added one.
    st = s.apply_action(tok, "swap")
    assert st["action_ok"]
    card = next(c for c in st["cards"] if c.get("type") == "repo_fit")
    keys = [f["key"] for f in card["fits"] if f["name"] == "metric-dashboards"]
    st = s.apply_action(card["token"], "add", {"keys": keys})
    assert st["action_ok"] and st["added"] == ["metric-dashboards"]
    page = s.assembled.profile_used
    assert set(_names(page["projects"])) == {"shop-forecast", "metric-dashboards"}
    assert s.assembled.compile.pages == 1

    # "Use my repos py-notes and shop-forecast": the named ones are used.
    out = s._add_top(2, LOGIN, names=["py-notes", "shop-forecast"])
    assert [a["name"] for a in out["added"]] == ["py-notes"]
    assert out["removed_from_this_resume"] == ["metric-dashboards"]
    page = s.assembled.profile_used
    assert set(_names(page["projects"])) == {"shop-forecast", "py-notes"}
    assert s.assembled.compile.pages == 1


@requires_latex
def test_a_guided_build_fills_two_from_github(template_source, workdir, monkeypatch):
    _repos(monkeypatch, [STRONG_A, NONE_A, SOME_A])
    s = _session(workdir, template_source)
    s.start()
    s.essentials["declined"] = ["address", "github", "linkedin", "blog", "courses"]
    st = s.draft()
    assert st["phase"] == "review", st.get("messages")
    assert s.assembled.ok and s.assembled.compile.pages == 1
    assert _names(s.assembled.profile_used["projects"]) == ["shop-forecast", "metric-dashboards"]
    said = " ".join(t.get("content") or "" for t in s.history if t.get("role") == "agent")
    assert "I added two of your GitHub projects that fit this job" in said
