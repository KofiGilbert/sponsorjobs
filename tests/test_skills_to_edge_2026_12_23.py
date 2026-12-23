"""Kofi's Mercy Health page "run6", 2026-12-23: the four Skills lines reached 92, 90, 98 and 85
percent of the width, and the last one held "driver capacity, service levels", work topics, not
skills. Two causes: any phrase was taken as a skill when the packer ran short, and the packer
stopped near 90 percent when the next skill did not fit, never trying another that would.

These pin the fix:
  * the model reads every Skills candidate (skill or work topic); topics stay off Skills, a skill
    the person stated always keeps its place;
  * every Skills line ends at the right edge (at least SKILL_EDGE of the width) without wrapping,
    measured on the compiled page: the person's own terms first, then real skills that come with
    their roles (inferred freely); a gap is filled with a term that fits, else one term is
    swapped for a longer or shorter one;
  * a skill the JOB names that their material does not show is never added silently: it stays a
    question ("Add to your resume");
  * a skill the person taps goes on its own kind of line, and that line is run to the edge again
    (the weakest inferred skill makes room, never a wrap).
"""
import copy
from pathlib import Path

import pytest

from conftest import requires_latex
from intake.memory import ConversationMemory
from llm.base import FakeLLM
from tailoring import linefit as LF
from tailoring.assembler import _sort_skills, assemble_cv, normalize_profile
from tailoring.linefit import (SKILL_EDGE, _tkey, edge_line, estimate_width, place_term,
                               split_terms, term_priority)
from ui.records import CVRecords
from ui.session import WebIntake

from test_skills_block_fill_2026_12_23 import JD, SAVED, STATED, _Reader

ROOT = Path(__file__).resolve().parents[1]

TOPICS = ("driver capacity", "service levels", "unit costs")

# What a model infers for his roles (BI manager, business analyst, operations analyst, research
# assistant): the tools and methods anyone in those jobs uses, of mixed lengths.
INFERRED = {
    "tools": ["Jira", "Git", "Microsoft PowerPoint", "Confluence", "Google Sheets", "VBA",
              "Microsoft Visio", "SharePoint"],
    "data": ["data modeling", "ETL", "Looker Studio", "data cleaning", "SQL Server", "DAX"],
    "methods": ["regression analysis", "A/B testing", "time series analysis", "statistics",
                "hypothesis testing"],
    "business": ["budgeting", "financial modeling", "market research"],
    "delivery": ["requirements gathering", "UAT", "process mapping", "Agile"],
    "people": ["stakeholder management", "cross-functional collaboration", "presentations"],
}


class _Model(_Reader):
    """His material's reading (own_skills) plus the Skills read: the work topics among the
    candidates, and the skills his roles come with. It also (wrongly) calls his stated Python a
    topic, which must never take it off."""
    def __init__(self, inferred=None):
        super().__init__()
        self.inferred = INFERRED if inferred is None else inferred
        self.calls = 0

    def sort_skills(self, terms, roles, jd_text=""):
        self.calls += 1
        topics = [t for t in terms if t.lower() in TOPICS or t.lower() == "python (pandas, numpy)"]
        return {"topics": topics, "inferred": copy.deepcopy(self.inferred)}


# The block run6 printed, short lines and topics included.
RUN6_BLOCK = {
    "Data & Analytics": "Reporting, Analytics, Power BI, Tableau, data visualization, "
                        "relational databases, knowledge graph",
    "Languages & Tools": "AI, SQL, JavaScript, advanced Excel, Python (pandas, NumPy), Electron, "
                         "Cloudflare Workers",
    "Business & Analysis": "Business Analysis, data analysis, AI agents, LLMs, CRM requirements, "
                           "unit costs, process improvement",
    "Methods & Statistics": "XGBoost, Prophet, forecasting models, KPI dashboards, driver capacity, "
                            "service levels",
}
POOL = ["XGBoost", "Prophet", "LLMs", "Electron", "Cloudflare Workers", "KPI dashboards", "CRM",
        "process improvement", "forecasting", "driver capacity", "service levels"]


def _profile(block=None):
    p = copy.deepcopy(SAVED)
    p["skills"] = copy.deepcopy(block or RUN6_BLOCK)
    return normalize_profile(p)


def _on(block):
    return {_tkey(t) for lab, v in block.items() for t in split_terms(v)}


# -- the model's read: topics off, stated kept, job skills left to the person ---------------- #

def test_topics_leave_the_block_and_the_pool_but_a_stated_skill_stays():
    block, pool, inferred, topics = _sort_skills(_Model(), _profile(), POOL, JD, stated=STATED)
    on = _on(block)
    for t in TOPICS:
        assert t not in on, (t, block)
        assert t not in {_tkey(x) for x in pool}, pool
    assert set(topics) == {"driver capacity", "service levels", "unit costs"}, topics
    # the model called his stated "Python (pandas, NumPy)" a topic: it stays, it is his
    assert "python" in on, block
    assert "Python (pandas, NumPy)" in block["Languages & Tools"]
    # the real skills stay where they were
    for t in ("power bi", "xgboost", "prophet", "process improvement"):
        assert t in on, (t, block)
    assert "Jira" in inferred and "stakeholder management" in inferred


def test_an_inferred_skill_the_job_names_is_left_for_the_person_to_claim():
    # The ad asks for Agile; his material never says it. Inferring it would add it silently.
    _b, _p, inferred, _t = _sort_skills(_Model(), _profile(), POOL, JD, stated=STATED)
    assert "Agile" not in inferred
    assert "requirements gathering" in inferred          # the job does not name it: fine


def test_without_the_models_read_nothing_is_dropped():
    block, pool, inferred, topics = _sort_skills(FakeLLM(), _profile(), POOL, JD, stated=STATED)
    assert block == _profile()["skills"] and pool == POOL and inferred == [] and topics == []


def test_inferred_skills_rank_below_the_persons_own():
    rel = lambda t: False
    inf = {"jira"}
    assert term_priority("Jira", rel, set(), set(), inf) > term_priority("data visualization", rel,
                                                                         set(), set(), inf)
    assert term_priority("Jira", rel, set(), set(), inf) > term_priority("XGBoost", rel, set(),
                                                                         set(), inf)


# -- landing one line at the edge (pure) ------------------------------------------------------ #

AVAIL = 560.0
LO, HI = LF.SKILL_EDGE_AIM * AVAIL, LF.SKILL_EDGE_MAX * AVAIL
W = estimate_width
_INF_KEYS = {_tkey(t) for v in INFERRED.values() for t in v} | {
    "microsoft sharepoint online", "google apps script"}
PRIO = lambda t: term_priority(t, lambda x: False, set(), {"sql"}, _INF_KEYS)


def _lands(label, terms):
    return LO <= W(label, terms) <= HI


def test_a_short_line_takes_the_term_that_lands_it_at_the_edge():
    label = "Data & Analytics"
    terms = ["SQL", "Power BI", "Tableau", "data visualization", "relational databases"]
    assert W(label, terms) < LO
    cands = [(t, 0) for t in ("Looker", "dbt", "Snowflake", "business intelligence",
                              "data warehousing", "KPI dashboards", "ETL pipelines")]
    got = edge_line(label, terms, cands, width_fn=W, lo=LO, hi=HI, prio=PRIO,
                    protect=lambda t: _tkey(t) == "sql", themes={"data"})
    assert got is not None
    new, removed, added = got
    assert _lands(label, new), W(label, new) / AVAIL
    assert removed == [] and set(terms) <= set(new)       # nothing of his came off


def test_the_persons_own_terms_go_before_inferred_ones():
    label = "Data & Analytics"
    terms = ["SQL", "Power BI", "Tableau", "data visualization", "relational databases"]
    gap = LO - W(label, terms)
    own = [("business intelligence", 0), ("KPI dashboards", 0)]
    inferred = [("Jira", 1), ("Git", 1), ("Microsoft Visio", 1)]
    got = edge_line(label, terms, own + inferred, width_fn=W, lo=LO, hi=HI, prio=PRIO,
                    protect=lambda t: False, themes={"data"})
    assert got is not None and gap > 0
    assert all(a in {"business intelligence", "KPI dashboards"} for a in got[2]), got


def test_when_nothing_fits_the_gap_a_term_is_swapped_for_a_longer_or_shorter_one():
    label = "Languages & Tools"
    # short of the edge by less than any candidate: neither fits on top
    terms = ["SQL", "JavaScript", "advanced Excel", "Electron", "Cloudflare Workers",
             "Python (pandas, NumPy)", "Git"]
    assert W(label, terms) < LO
    cands = [("Confluence", 1), ("SharePoint", 1)]
    assert all(W(label, terms + [c]) > HI for c, _t in cands)
    got = edge_line(label, terms, cands, width_fn=W, lo=LO, hi=HI, prio=PRIO,
                    protect=lambda t: _tkey(t) in {"sql", "python"}, themes={"tools"})
    assert got is not None
    new, removed, added = got
    assert _lands(label, new), W(label, new) / AVAIL
    # the inferred Git made room for a longer one; every term of his stays
    assert removed == ["Git"] and len(added) == 1, got
    for t in terms[:-1]:
        assert t in new


def test_a_line_that_would_wrap_sheds_its_weakest_term_and_still_ends_at_the_edge():
    label = "Methods & Statistics"
    terms = ["forecasting", "XGBoost", "Prophet", "LLMs", "regression analysis",
             "time series analysis", "Microsoft Visio", "Git", "hypothesis testing"]
    assert W(label, terms) > HI                          # it would wrap
    got = edge_line(label, terms, [("A/B testing", 1), ("Jira", 1)], width_fn=W, lo=LO, hi=HI,
                    prio=PRIO, protect=lambda t: False, themes={"methods"})
    assert got is not None
    new, removed, _added = got
    assert W(label, new) <= HI and _lands(label, new)
    # the inferred skills went first, never XGBoost or Prophet
    assert "XGBoost" in new and "Prophet" in new
    assert set(removed) & {"Microsoft Visio", "Git", "Jira"}


def test_a_concrete_skill_of_theirs_never_makes_room_for_an_inferred_one():
    label = "Methods & Statistics"
    terms = ["forecasting", "XGBoost", "Prophet", "LLMs"]
    got = edge_line(label, terms, [("Microsoft PowerPoint", 1)], width_fn=W, lo=LO, hi=HI,
                    prio=PRIO, protect=lambda t: False, themes={"methods"})
    assert got is None or not set(got[1]) & {"XGBoost", "Prophet", "LLMs", "forecasting"}


# -- a whole build: topics off, every line at the edge ---------------------------------------- #

def _build(tmp_path, llm, block=None, pool=POOL, stated=STATED):
    tpl = (ROOT / "config" / "resume_shetty.tex").read_text(encoding="utf-8")
    wd = tmp_path / "build"
    wd.mkdir(exist_ok=True)
    return assemble_cv(tpl, _profile(block), JD, llm, wd, jobname="cv", tailor=True,
                       fit_lines=True, skill_pool=list(pool), skill_stated=list(stated))


def _lines(a):
    rep = LF.measure(a.pdf_path, a.profile_used)
    return [i for i in rep.skills if not LF._FIXED_LABEL.search(i.label)]


@requires_latex
def test_a_build_runs_every_skills_line_to_the_edge_with_no_topic_and_no_wrap(tmp_path):
    a = _build(tmp_path, _Model())
    assert a.ok and a.compile.pages == 1 and a.compile.overfull_count == 0
    lines = _lines(a)
    assert 4 <= len(lines) <= LF.SKILL_LINES_MAX, a.profile_used["skills"]
    for it in lines:
        assert it.lines == 1, (it.label, it.text)                         # never wraps
        assert it.last_fill >= SKILL_EDGE, (it.label, round(it.last_fill, 3), it.text)
    on = _on(a.profile_used["skills"])
    assert not on & set(TOPICS), a.profile_used["skills"]
    # his stated skills keep their place
    for t in ("sql", "python", "power bi", "tableau"):
        assert t in on, (t, a.profile_used["skills"])
    # the job's Agile is never added for him
    assert "agile" not in on
    assert set(a.skill_topics) == set(TOPICS)


@requires_latex
def test_the_edge_pass_never_changes_the_page_height(tmp_path):
    from tailoring.assembler import extract_preamble, render_cv
    from tailoring.compiler import compile_tex
    tpl = (ROOT / "config" / "resume_shetty.tex").read_text(encoding="utf-8")
    pre = extract_preamble(tpl)
    p = _profile()
    p["skills"] = {k: v for k, v in RUN6_BLOCK.items()}
    wd = tmp_path / "e"
    wd.mkdir()
    r0 = compile_tex(render_cv(pre, p, probe=True), wd, jobname="e0")
    assert r0.ok and r0.pages == 1
    inferred = [t for v in INFERRED.values() for t in v]
    p2, r2, rep, _gone = LF.fit_skill_edges(
        p, r0, render=lambda q: render_cv(pre, q, probe=True),
        compile_fn=lambda tex, name: compile_tex(tex, wd, jobname=name),
        is_clean=lambda r: bool(r and r.ok and r.pages == 1 and r.overfull_count == 0),
        pool=["business intelligence", "forecasting"], inferred=inferred, stated=STATED)
    assert r2 is not r0
    assert abs((r2.fill_ratio or 0) - (r0.fill_ratio or 0)) < 1e-6
    for it in rep.skills:
        assert it.lines == 1 and it.last_fill >= SKILL_EDGE, (it.label, it.last_fill)
    assert "Python (pandas, NumPy)" in p2["skills"]["Languages & Tools"]


# -- the person taps a skill ------------------------------------------------------------------ #

def test_place_term_sheds_an_inferred_skill_before_one_of_theirs():
    skills = {"Languages & Tools": "SQL, JavaScript, advanced Excel, Electron, Cloudflare Workers, "
                                   "Microsoft PowerPoint, Confluence"}
    width = lambda lab, ts: estimate_width(lab, ts)
    avail = estimate_width("Languages & Tools", split_terms(skills["Languages & Tools"])) + 10
    pl = place_term(skills, "Kubernetes", width_fn=width, avail=avail, jd_text="Kubernetes",
                    weak=["Microsoft PowerPoint", "Confluence"])
    assert "Kubernetes" in split_terms(pl.skills["Languages & Tools"])
    assert pl.shed and set(pl.shed) <= {"Microsoft PowerPoint", "Confluence"}, pl.shed
    for t in ("SQL", "JavaScript", "Electron", "Cloudflare Workers"):
        assert t in pl.skills["Languages & Tools"]


@requires_latex
def test_a_tapped_skill_goes_on_its_line_and_the_line_is_refitted_to_the_edge(tmp_path):
    jd = JD + " Nice to have: Kubernetes."
    mem = ConversationMemory(":memory:")
    tpl = (ROOT / "config" / "resume_shetty.tex").read_text(encoding="utf-8")
    wd = tmp_path / "s"
    wd.mkdir()
    s = WebIntake(jd, tpl, _Model(), mem, CVRecords(":memory:"), wd, jobname="cv",
                  palace_dir=wd / "p")
    s.profile = _profile()
    s.essentials["skills_input"] = list(STATED)
    s.stage = "review"
    s._assemble(fit_lines=True)
    assert s.assembled is not None and s.assembled.ok
    assert s._skill_inferred                                  # the build's inferred skills
    for it in _lines(s.assembled):
        assert it.lines == 1 and it.last_fill >= SKILL_EDGE, (it.label, it.last_fill)

    out = s.keyword_add("Kubernetes")
    assert out["ok"], out.get("reason")
    sk = s.assembled.profile_used["skills"]
    where = [lab for lab, v in sk.items() if "Kubernetes" in split_terms(v)]
    assert len(where) == 1, sk
    # a tools line (its own kind), never a people or business line
    assert LF.line_themes(where[0], split_terms(sk[where[0]])) & {"tools", "data"}, (where, sk)
    assert s.assembled.compile.pages == 1
    for it in _lines(s.assembled):
        assert it.lines == 1, (it.label, it.text)
        assert it.last_fill >= SKILL_EDGE, (it.label, round(it.last_fill, 3), it.text)
    on = _on(sk)
    for t in ("sql", "python", "power bi", "tableau"):
        assert t in on, (t, sk)


# -- added skills are written the way his own are ---------------------------------------------- #

def test_an_added_skill_is_lower_case_unless_it_names_a_product():
    from tailoring.linefit import skill_case
    # run7's slips: sentence case on ordinary terms
    assert skill_case("Healthcare domain knowledge") == "healthcare domain knowledge"
    assert skill_case("Value stream mapping") == "value stream mapping"
    assert skill_case("Regression analysis") == "regression analysis"
    assert skill_case("Data warehouse design") == "data warehouse design"
    # product names, proper nouns, acronyms and capitals inside a word keep their case
    for t in ("ETL pipeline development", "Power BI", "Git", "dbt", "Databricks", "XGBoost",
              "LLMs", "Microsoft PowerPoint", "Google Sheets", "Python scripting", "Six Sigma",
              "A/B testing", "Jira"):
        assert skill_case(t) == t, t


def test_the_builds_inferred_skills_come_in_his_casing():
    sentence = {"business": ["Healthcare domain knowledge", "Value stream mapping"],
                "methods": ["Regression analysis", "ETL pipeline development"],
                "tools": ["Databricks", "dbt", "Git"]}
    _b, _p, inferred, _t = _sort_skills(_Model(sentence), _profile(), POOL, JD, stated=STATED)
    assert {"healthcare domain knowledge", "value stream mapping", "regression analysis",
            "ETL pipeline development", "Databricks", "dbt", "Git"} <= set(inferred), inferred
