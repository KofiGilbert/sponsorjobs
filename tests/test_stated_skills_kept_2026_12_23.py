"""Kofi's Mercy Health page, 2026-12-23 (template shetty, his saved profile, the real model): the
skill he STATED himself, "Python (pandas, NumPy)", was left off the Skills block in both runs,
while thin terms the model read out of his bullets stayed ("churn classifier", "retrieval",
"Electron", "trading", "promotion elasticity").

The packer filed the Python term under "data"; the Data line was full, the Languages line had
room for 95pt where the term needs about 114pt, and nothing let a stated skill take a weaker
term's place. His saved stated skills also held "Python (pandas" and "NumPy)" as two items (a
skills parser split on the comma inside the brackets), and the coverage report listed "Product
roadmaps" as missing on a page whose bullets said "product roadmap"."""
import copy

from tailoring.keywords import build_coverage_report, number_forms
from tailoring.linefit import (SKILL_LINES_MAX, SKILL_LINES_MIN, _tkey, estimate_width,
                               join_paren_fragments, pack_skills, split_outside_parens,
                               split_terms, term_priority)
from tailoring.textwidth import TEXTWIDTH_PT

from tests.test_skills_block_fill_2026_12_23 import JD, STATED

AVAIL = TEXTWIDTH_PT - 2.0

# The Skills blocks the two real-model runs printed (mercy-run1.tex, mercy-run2.tex).
RUN1 = {
    "Data & Analytics": "Reporting, Analytics, business intelligence, Power BI, Tableau, "
                        "data visualization, relational databases",
    "Languages & Tools": "AI, SQL, JavaScript, advanced Excel, AI agents, LLMs, Electron, "
                         "Cloudflare Workers",
    "Business & Analysis": "Business Analysis, trading, CRM, process improvement, data analysis",
    "Methods & Statistics": "forecasting, XGBoost, Prophet, promotion elasticity, retrieval, "
                            "knowledge graph, KPI dashboards",
}
RUN2 = {
    "Data & Analytics": "Reporting, Analytics, business intelligence, Power BI, Tableau, "
                        "data visualization, relational databases",
    "Languages & Tools": "AI, SQL, JavaScript, advanced Excel, AI agents, LLMs, Electron, "
                         "Cloudflare Workers",
    "Business & Analysis": "Business Analysis, KPI frameworks, CRM, process improvement, "
                           "data analysis",
    "Methods & Statistics": "forecasting, XGBoost, Prophet, churn classifier, retrieval, "
                            "knowledge graph, KPI dashboards",
}
# His pool: the stated skills and the saved block first, then what his own work shows.
POOL = STATED + ["Python", "JavaScript", "Electron", "Cloudflare Workers", "XGBoost", "Prophet",
                 "LLMs", "KPI dashboards", "relational databases"]


def _terms(block):
    return [t for v in block.values() for t in split_terms(v)]


def _check_block(block):
    terms = _terms(block)
    assert SKILL_LINES_MIN <= len(block) <= SKILL_LINES_MAX, block
    assert len({_tkey(t) for t in terms}) == len(terms), block            # no skill twice
    for label, value in block.items():                                    # every line one line
        assert estimate_width(label, split_terms(value)) <= AVAIL, (label, value)
    return {_tkey(t) for t in terms}


def test_his_stated_python_skill_is_on_the_run2_block():
    out = pack_skills(copy.deepcopy(RUN2), POOL, jd_text=JD, stated=STATED)
    on = _check_block(out.skills)
    assert "python" in on, out.skills
    # every skill he stated is on the page
    assert {_tkey(t) for t in STATED} <= on, out.skills
    # and nothing that was on the page is lost for it: the thin term it displaced moved line
    assert {_tkey(t) for t in _terms(RUN2)} <= on | {_tkey(t) for t in out.spare}


def test_his_stated_python_skill_is_on_the_run1_block():
    out = pack_skills(copy.deepcopy(RUN1), POOL, jd_text=JD, stated=STATED)
    on = _check_block(out.skills)
    assert {_tkey(t) for t in STATED} <= on, out.skills


def test_a_stated_skill_takes_a_thin_terms_place_when_no_line_has_room():
    # Every line full: the stated skill displaces a thin term the model read from a bullet
    # (never a job term, never another stated skill) on a line of its own kind.
    block = {
        "Data & Analytics": "Reporting, business intelligence, Power BI, Tableau, "
                            "data visualization, relational databases, cohort retention",
        "Languages & Tools": "SQL, JavaScript, advanced Excel, AI agents, LLMs, Electron, "
                             "Cloudflare Workers, webhooks",
        "Business & Analysis": "Business Analysis, KPI frameworks, CRM, process improvement, "
                               "trading, promotion elasticity",
        "Methods & Statistics": "forecasting, XGBoost, Prophet, churn classifier, retrieval, "
                                "knowledge graph, KPI dashboards",
    }
    stated = ["Snowflake Cortex"]                  # stated, not in the curated vocabulary
    full = lambda b: [estimate_width(k, split_terms(v)) for k, v in b.items()]
    out = pack_skills(copy.deepcopy(block), stated, jd_text=JD, stated=stated)
    on = _check_block(out.skills)
    assert "snowflake cortex" in on, (out.skills, full(block))
    rel = lambda t: False
    for t in out.spare:                            # what left the page was thin, never stated
        assert term_priority(t, rel, set(), {"snowflake cortex"}) > 2, (t, out.skills)
    # without the stated mark it stays off: a concrete term the model read holds equally
    plain = pack_skills(copy.deepcopy(block), stated, jd_text=JD, edge=None)
    assert "Snowflake Cortex" in plain.spare, plain.skills


def test_a_stated_skill_goes_on_in_its_short_form_when_the_full_one_cannot_fit():
    # Only one thin term on any line: room for "Python" alone, not for the bracketed detail.
    block = {
        "Data & Analytics": "Reporting, Analytics, business intelligence, Power BI, Tableau, "
                            "data visualization, data quality",
        "Languages & Tools": "AI, SQL, JavaScript, Excel, Git, Docker, Kubernetes, React",
        "Business & Analysis": "Business Analysis, KPI development, process improvement, "
                               "stakeholder management, Agile",
        "Methods & Statistics": "forecasting, regression, machine learning, A/B testing, "
                                "statistics, time series, ETL",
    }
    for k in list(block):
        assert estimate_width(k, split_terms(block[k])) <= AVAIL, k
    # give one line a thin term just narrower than the full form
    block["Languages & Tools"] += ", Lua"
    stated = ["Python (pandas, NumPy, scikit-learn, statsmodels)"]
    out = pack_skills(copy.deepcopy(block), stated, jd_text=JD, stated=stated + ["SQL", "Excel"])
    terms = _terms(out.skills)
    assert "Python" in terms, out.skills
    assert "Python (pandas, NumPy, scikit-learn, statsmodels)" not in terms
    _check_block(out.skills)


def test_a_stated_skill_never_displaces_a_job_term_or_another_stated_skill():
    block = {"Languages & Tools": "SQL, Tableau, Power BI, Excel, Git, Docker, Kubernetes, Linux"}
    stated = ["SQL", "Tableau", "Power BI", "Excel", "Git", "Docker", "Kubernetes", "Linux",
              "Python (pandas, NumPy)"]
    jd = "SQL, Tableau and Power BI"
    out = pack_skills(copy.deepcopy(block), stated, jd_text=jd, stated=stated, min_lines=0,
                      allow_new_lines=False)
    on = {_tkey(t) for t in _terms(out.skills)}
    assert {"sql", "tableau", "power bi"} <= on, out.skills


def test_priority_order():
    rel = lambda t: t == "SQL"
    stated = {"python", "data analysis"}
    p = lambda t: term_priority(t, rel, {"kubernetes"}, stated)
    assert p("SQL") < p("Kubernetes") < p("Python (pandas, NumPy)") < p("churn classifier")
    assert p("Tableau") == p("Python (pandas, NumPy)")         # core vocabulary holds like stated
    assert p("data analysis") < p("churn classifier") < p("evidence-based recommendations")


# --------------------------------------------------------------------------- the parsers

def test_split_outside_parens_keeps_a_bracketed_group_whole():
    assert split_outside_parens("SQL, Python (pandas, NumPy), Tableau") == [
        "SQL", "Python (pandas, NumPy)", "Tableau"]
    assert split_outside_parens("SQL; Python (pandas; NumPy) and R", r",|;|\band\b") == [
        "SQL", "Python (pandas; NumPy)", "R"]
    assert split_outside_parens("") == []


def test_join_paren_fragments_mends_his_saved_list():
    saved = ["SQL", "Python (pandas", "NumPy)", "Power BI", "Tableau", "advanced Excel",
             "data analysis", "data visualization"]
    assert join_paren_fragments(saved) == STATED
    assert join_paren_fragments(["a (b", "c"]) == ["a (b", "c"]      # never closes: as written


def test_a_session_mends_and_keeps_the_stated_python_skill(tmp_path):
    from intake.memory import ConversationMemory
    from llm.base import FakeLLM
    from ui.records import CVRecords
    from ui.session import WebIntake
    mem = ConversationMemory(":memory:")
    ess = {"identity": {"name": "Test Person"},
           "skills_input": ["SQL", "Python (pandas", "NumPy)", "Power BI"]}
    mem.save("default", {"identity": {"name": "Test Person"},
                         "skills": {"Skills": "SQL, Python (pandas, NumPy), Power BI"}}, ess, [])
    s = WebIntake(JD, "", FakeLLM(), mem, CVRecords(":memory:"), tmp_path, jobname="cv",
                  palace_dir=tmp_path / "p")
    assert s.essentials["skills_input"] == ["SQL", "Python (pandas, NumPy)", "Power BI"]
    assert "Python (pandas, NumPy)" in s._skill_stated()
    # a stated list typed in chat keeps its bracketed group
    s.essentials["skills_input"] = []
    s._capture_skills("My skills are SQL, Python (pandas, NumPy) and Tableau.")
    assert s.essentials["skills_input"] == ["SQL", "Python (pandas, NumPy)", "Tableau"]
    # and a resume's Skills section too
    s.essentials["skills_input"] = []
    s._attach_cv_skills("SKILLS\nLanguages: SQL, Python (pandas, NumPy), R\n\nEXPERIENCE\n")
    assert "Python (pandas, NumPy)" in s.essentials["skills_input"], s.essentials["skills_input"]


def test_the_onboarding_background_keeps_a_bracketed_skill():
    from ui.app import _ob_background
    got = _ob_background({"skills": "SQL, Python (pandas, NumPy); Tableau"})
    assert got["skills"] == ["SQL", "Python (pandas, NumPy)", "Tableau"]
    got = _ob_background({"skills": ["SQL", "Python (pandas", "NumPy)"]})
    assert got["skills"] == ["SQL", "Python (pandas, NumPy)"]


def test_the_enrichment_reader_keeps_a_bracketed_skill():
    from llm.base import FakeLLM
    e = FakeLLM().absorb_enrichment("", {}, "My skills are SQL, Python (pandas, NumPy) and R")
    assert "Python (pandas, NumPy)" in e["skills_input"], e["skills_input"]


# --------------------------------------------------------------------------- coverage

def test_coverage_counts_a_term_in_either_number():
    rep = build_coverage_report(
        "Own product roadmaps, user stories and analysis.",
        "Informed the strategic product roadmap. Wrote each user story. Led data analyses.",
        {}, terms=["Product roadmaps", "User stories", "Analysis", "Backlog management"])
    assert {"Product roadmaps", "User stories", "Analysis"} <= set(rep.present), rep.to_dict()
    assert rep.missing_unsupported == ["Backlog management"]
    assert number_forms("Product roadmaps") == ["Product roadmap"]
    assert number_forms("APIs") == [] and number_forms("Analytics") == []


# --------------------------------------------------------------------------- left off, not stated

def test_terms_a_build_left_off_are_kept_but_never_count_as_stated(tmp_path):
    # Two builds from the same saved material. The first leaves thin terms off the page; they
    # stay the person's (the next build may still place them) but are never their STATED
    # skills, so they never hold a place like a skill they gave.
    from tailoring.linefit import THIN
    from tests.test_skills_block_fill_2026_12_23 import _Reader, _select, _session
    block = dict(RUN2)
    block["Domain Knowledge"] = ("trading, risk trends, unit costs, driver capacity, service "
                                 "levels, executive briefing, knowledge base, revenue forecast")
    s = _session(tmp_path, _Reader())
    s.profile["skills"] = copy.deepcopy(block)
    first = _select(s)
    left = list(s.essentials.get("skills_left_off") or [])
    thin = [t for t in left if _tkey(t) not in {_tkey(x) for x in STATED}]
    assert {"churn classifier", "retrieval"} <= set(thin), (left, first)
    assert s.essentials["skills_input"] == STATED                  # nothing added to stated
    stated1 = s._skill_stated()
    # never lost: the next build's pool still holds them
    pool = {x.lower() for x in s._skill_pool()}
    assert {"churn classifier", "retrieval"} <= pool

    s.profile["skills"] = copy.deepcopy(block)                     # build two
    second = _select(s)
    assert s._skill_stated() == stated1 == STATED
    keys = {_tkey(t) for t in s._skill_stated()}
    for t in thin:
        assert _tkey(t) not in keys, t
        assert term_priority(t, lambda _t: False, set(), keys) >= THIN, t
    assert "python" in {_tkey(t) for t in _terms(second)}, second
    # the second build's left-off list is still separate from the stated skills
    assert s.essentials["skills_input"] == STATED
