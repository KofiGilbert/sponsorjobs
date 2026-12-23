"""Every resume feeds a knowledge base; only what relates to the job goes on the next one
(Kofi, 2026-12-23).

A build used to save its tailored page back over the person's material, so the next job
started from the last job's wording: a "self-directed investing" build put "trading activity"
into the BlackOrigin bullets and a hospital resume three days later printed "trading" on its
Skills line. Now:

* the person's BASE (what they gave: their resume, the intake, their Profile edits, the skills
  they typed or ticked) is never changed by a build;
* what each build wrote goes to a knowledge base (``resume_knowledge``), tagged with its role
  and job, deduped as it grows;
* a new build starts from the base and is offered only the knowledge that relates to its job: a
  past bullet carrying another job's words stays out, a past skill comes back when the job names
  it, so the person never types it twice.

Made-up data only.
"""

from __future__ import annotations

import copy

from conftest import requires_latex
from intake.memory import ConversationMemory
from llm.base import FakeLLM
from tailoring import knowledge as K
from ui.records import CVRecords
from ui.session import WebIntake

TRADING_JD = (
    "Operations Analyst, Trading Desk. Support the equities trading desk with daily reporting. "
    "Use Python, SQL and dashboards to monitor trading activity, reconcile trades and report "
    "trading risk to desk leadership. Airflow experience is a plus.")
HOSPITAL_JD = (
    "Data Analyst, Clinical Operations. Join our hospital network's analytics team. Use Python, "
    "SQL and dashboards to report on clinical operations, patient flow and staffing for "
    "hospital leadership. Build reporting pipelines with Airflow.")

_A = [
    "Built the weekly revenue dashboard in SQL and Tableau that sales leaders use to set quotas.",
    "Forecast customer churn in Python with a gradient boosted model, flagging accounts early.",
    "Automated the monthly board pack in Python so its numbers refresh from the warehouse.",
]
_B = [
    "Cleaned five years of transaction records, fixing duplicated merchant names before review.",
    "Mapped payment codes from three processors into one schema so finance could reconcile.",
    "Defined a customer health score with support leads and shipped it as a Looker explore.",
]


def _profile() -> dict:
    return {
        "identity": {"name": "Alex Doe", "email": "alex@example.com", "address": "Denver, CO"},
        "education": [{"school": "State University", "location": "Denver, CO",
                       "degree": "Bachelor of Science in Statistics", "date": "May 2019"}],
        "skills": {"Analytics": "Python, SQL, pandas, forecasting", "BI": "Tableau, Looker"},
        "experience": [
            {"org": "Northwind Payments", "location": "Denver, CO", "roles": [
                {"title": "Senior Data Analyst", "dates": "July 2022 - Present",
                 "bullets": list(_A)}]},
            {"org": "Harbor Retail", "location": "Denver, CO", "roles": [
                {"title": "Data Analyst", "dates": "June 2019 - June 2022", "bullets": list(_B)}]},
        ],
        "projects": [{"org": "Shop Forecast", "title": "", "tools": "Python, pandas", "dates": "",
                      "bullets": ["Forecast weekly sales for a small bakery from till data in Python.",
                                  "Shipped a dashboard telling the owner how much dough to prepare."]},
                     {"org": "Trail Map", "title": "", "tools": "Swift", "dates": "",
                      "bullets": ["Made an iPhone app that downloads hiking maps for offline use."]}],
        "interests": "Trail running, chess, baking bread",
    }


def _essentials(profile: dict) -> dict:
    return {"identity": dict(profile["identity"]), "education": copy.deepcopy(profile["education"]),
            "experience": [{"org": e["org"], "location": e["location"], **copy.deepcopy(r)}
                           for e in profile["experience"] for r in e["roles"]],
            "projects": copy.deepcopy(profile["projects"]), "interests": profile["interests"],
            "skills_input": ["Python", "SQL", "pandas", "forecasting", "Tableau", "Looker"],
            "declined": []}


class DomainFake(FakeLLM):
    """Tailors hard, the way the real model does: each reworded bullet takes the job's field
    ("trading desk", "clinical operations") into its wording."""

    TAILS = {"trading": ["to reconcile equities trades each morning",
                         "that flag trading risk for the desk",
                         "tracking trading volume by desk",
                         "on settlement breaks for traders",
                         "covering intraday positions"],
             "clinical": ["covering patient flow in every ward",
                          "for nurse staffing across hospital units",
                          "that track clinical bed occupancy",
                          "on discharge times for physicians",
                          "covering emergency department waits"]}

    def __init__(self):
        super().__init__()
        self.n = 0

    def reword_bullet(self, original_text, supported_jd_terms, target_len_chars, jd_text):
        low = jd_text.lower()
        tails = next((t for k, t in self.TAILS.items() if k in low), None)
        if not tails:
            return original_text
        self.n += 1
        return " ".join(original_text.split()[:6]).rstrip(",.") + f" {tails[self.n % len(tails)]}."


def _session(mem, jd, tmp_path, template_source, name):
    s = WebIntake(jd, template_source, DomainFake(), mem, CVRecords(":memory:"), tmp_path / name,
                  jobname=name, palace_dir=tmp_path / "palace")
    s.github_status = lambda: {"connected": False, "login": ""}
    s.github_token = lambda: ""
    return s


def _memory() -> ConversationMemory:
    mem = ConversationMemory(":memory:")
    prof = _profile()
    mem.save("default", prof, _essentials(prof), [])
    return mem


def _bullets(profile: dict) -> list[str]:
    return [str(b) for e in profile.get("experience") or [] for r in e.get("roles") or [e]
            for b in r.get("bullets") or []]


def _page_text(s) -> str:
    a = s.assembled
    return "\n".join([K.profile_words(a.profile_used), a.compile.tex_path.read_text()
                      if getattr(a.compile, "tex_path", None) else ""]).lower()


def _build(s):
    s.start()
    s.essentials["declined"] = ["address", "github", "linkedin", "blog", "courses",
                                "extracurricular"]
    st = s.build_from_saved()
    assert st["phase"] == "review", st.get("messages")
    assert s.assembled.ok and s.assembled.compile.pages == 1
    return st


# --------------------------------------------------------------------------- the pieces
def test_the_base_takes_each_roles_own_bullets_from_what_the_person_gave():
    prof = _profile()
    tailored = copy.deepcopy(prof)
    tailored["experience"][0]["roles"][0]["bullets"] = [
        "Automated Python reporting on trading activity for the desk."] + _A
    base = K.base_profile(tailored, _essentials(prof))
    assert _bullets(base) == _A + _B
    assert "trading" in _bullets(tailored)[0]          # the copy handed in is not changed


def test_a_projects_own_bullets_come_back_too():
    prof = _profile()
    tailored = copy.deepcopy(prof)
    tailored["projects"][0]["bullets"] = ["Forecast bakery sales from till data for the trading desk."]
    base = K.base_profile(tailored, _essentials(prof))
    assert base["projects"][0]["bullets"] == prof["projects"][0]["bullets"]


def test_a_past_bullet_with_another_jobs_words_stays_out():
    base = _profile()
    page = copy.deepcopy(base)
    page["experience"][0]["roles"][0]["bullets"] = [
        "Built SQL dashboards that monitor trading activity and trading risk for desk leadership.",
        "Built SQL dashboards in Tableau that report staffing to hospital leadership weekly.",
    ]
    items = K.collect(page, base, TRADING_JD, job="Operations Analyst at Desk",
                      job_texts=[HOSPITAL_JD])
    assert len(items) == 2 and {i["kind"] for i in items} == {"bullet"}
    got = K.pick(items, HOSPITAL_JD, base)
    offered = [b for v in got["bullets"].values() for b in v]
    assert offered == [page["experience"][0]["roles"][0]["bullets"][1]]
    assert any("trad" in why for _it, why in got["left_out"])
    # ...and the trading job is offered the trading one.
    got = K.pick(items, TRADING_JD, base)
    assert page["experience"][0]["roles"][0]["bullets"][0] in got["bullets"]["northwind payments"]


def test_the_knowledge_base_grows_and_never_keeps_the_same_bullet_twice():
    mem = ConversationMemory(":memory:")
    one = {"kind": "bullet", "role_key": K.role_key("Northwind Payments", "Senior Data Analyst"),
           "org": "Northwind Payments", "title": "Senior Data Analyst", "job": "A",
           "text": "Built the weekly revenue dashboard in SQL and Tableau for sales leaders."}
    again = dict(one, text="Built the weekly revenue dashboard in SQL and Tableau for the sales leaders.")
    other = dict(one, text="Reconciled trades for the equities desk every morning in SQL.")
    assert mem.kb_add("default", [one]) == 1
    assert mem.kb_add("default", [again, {"kind": "skill", "text": "Airflow"}]) == 1
    assert mem.kb_add("default", [other, {"kind": "skill", "text": "airflow"}]) == 1
    rows = mem.kb_items("default")
    assert [r["kind"] for r in rows] == ["bullet", "skill", "bullet"]
    assert rows[0]["seen"] == 2 and rows[1]["seen"] == 2
    mem.delete("default")
    assert mem.kb_items("default") == []


def test_a_saved_page_keeps_the_persons_own_bullets(tmp_path):
    mem = _memory()
    s = _session(mem, TRADING_JD, tmp_path, "x", "a")
    s.profile["experience"][0]["roles"][0]["bullets"] = [
        "Built SQL dashboards that monitor trading activity for desk leadership."] + _A
    assert _bullets(s._profile_for_store()) == _A + _B


# --------------------------------------------------------------------------- real builds
@requires_latex
def test_a_hospital_resume_after_a_trading_one_carries_no_trading_words(tmp_path, template_source):
    mem = _memory()
    before = copy.deepcopy(mem.load("default")["profile"])

    a = _session(mem, TRADING_JD, tmp_path, template_source, "trading")
    _build(a)
    assert "trading" in _page_text(a)                  # the trading page tailored hard
    # The person's base is what they gave, whatever the page said.
    assert _bullets(mem.load("default")["profile"]) == _bullets(before)
    kept = mem.kb_items("default")
    assert any("trading" in r["text"].lower() for r in kept if r["kind"] == "bullet")
    assert all(r["job"] for r in kept)
    # Saving the same page again adds nothing.
    a._persist()
    assert len(mem.kb_items("default")) == len(kept)

    b = _session(mem, HOSPITAL_JD, tmp_path, template_source, "hospital")
    _build(b)
    assert "trading" not in _page_text(b)
    assert "trading" not in K.profile_words(b._kb_pick()["bullets"]).lower()
    assert _bullets(mem.load("default")["profile"]) == _bullets(before)
    # The hospital page's own wording joined the knowledge base too.
    assert len(mem.kb_items("default")) > len(kept)
    assert any("clinical" in r["text"].lower() for r in mem.kb_items("default"))


@requires_latex
def test_a_skill_swapped_in_on_one_job_comes_back_where_another_job_wants_it(tmp_path,
                                                                             template_source):
    mem = _memory()
    a = _session(mem, TRADING_JD, tmp_path, template_source, "trading")
    _build(a)
    skills = a.profile.get("skills") or {}
    label = next(iter(skills))
    # The person types Airflow onto their Skills line on this resume.
    st = a.edit_field("skill-0", f"{skills[label]}, Airflow")
    assert st.get("edit_ok"), st.get("edit_error")
    assert any(r["kind"] == "skill" and r["text"] == "Airflow" for r in mem.kb_items("default"))

    b = _session(mem, HOSPITAL_JD, tmp_path, template_source, "hospital")
    assert "Airflow" in b._kb_pick()["skills"]
    _build(b)
    page = b.assembled.profile_used.get("skills") or {}
    assert any("Airflow" in v for v in page.values()), page
