"""Kofi's Mercy Health page, 2026-12-23: a Skills block of TWO lines, the second half empty
("Languages & Tools: AI, SQL, advanced Excel"), while his bullets and project tools named far more
(JavaScript, Electron, XGBoost, Prophet, LLMs, KPI dashboards, CRM, process improvement ...).

The installed app (0.1.6) drew the Skills pool only from his stated skills and the job's
vocabulary terms; main reads the skills his own work shows (``_own_work_skills``, #683). These pin
what was still wrong on main with his material: the packer re-tagged a term with the wrong theme
when a trial line was put back (Forecasting left off beside a 64% Data line), the validator dropped
the tools he listed for his projects, and a skills line put back after the line fit printed a skill
twice ("Power BI" on two lines)."""
import copy

from intake.memory import ConversationMemory
from llm.base import FakeLLM
from tailoring.assembler import restore_trim
from tailoring.linefit import SKILL_LINES_MAX, SKILL_LINES_MIN, _tkey, pack_skills, split_terms
from ui.records import CVRecords
from ui.session import WebIntake

JD = """Data Analytics and AI Product Manager at Mercy Health.
The role translates business and user needs into product requirements, roadmaps, backlogs and
acceptance criteria. Experience in product management, business analysis, reporting and AI-enabled
solutions. Hard skills: business requirements, user stories, acceptance criteria, Agile, Azure."""

# His saved material, shaped like the real profile: one stated-skills line, four roles, two
# projects with a tools line each.
ROLES = [
    ("BlackOrigin Inc.", "Senior AI Business Intelligence Manager", "March 2026 - Present", [
        "Lead business intelligence across the company's products, building KPI dashboards that "
        "track growth, usage, and unit costs.",
        "Built Python and SQL pipelines to automate trading activity reporting delivered weekly to "
        "senior leadership.",
        "Extracted risk trends from reporting data to inform senior leadership's strategic product "
        "roadmap decisions.",
        "Built AI-assisted pipeline that processed 280,000+ daily job postings using Python and SQL "
        "automation techniques."]),
    ("Stanbic Bank Ghana", "Senior Business Analyst", "Feb 2018 - Sept 2024", [
        "Owned KPI frameworks and performance reporting for retail and digital banking, translating "
        "business requirements into measurable analytics that informed strategic decisions.",
        "Progressed to Senior Business Analyst, overseeing enterprise CRM requirements and process "
        "improvement while managing stakeholder relationships across expanding roles.",
        "Synthesized complex operational data into prioritized product requirements that aligned "
        "senior leadership on financial initiatives."]),
    ("Viva Technologies Ghana", "Product and Operations Analyst", "Sept 2016 - Jan 2018", [
        "Analyzed SQL and Excel operational data for a digital fulfillment platform tracking 250 "
        "drivers and 5,000+ daily orders.",
        "Translated operational data findings into product and operations decisions on driver "
        "capacity and service levels."]),
    ("Council for Scientific and Industrial Research (CSIR)", "Research Assistant",
     "Sept 2015 - Aug 2016", [
        "Established data integrity in relational databases and built pipelines that informed "
        "operational reporting enterprise-wide.",
        "Produced analytical reports from relational databases using SQL, applying systematic "
        "analysis methods to research data."]),
]
PROJECTS = [
    {"title": "SponsorJobs", "tools": "Python, JavaScript, AI agents", "dates": "", "bullets": [
        "Shipped an open-source desktop application using Python and Electron that tailors resumes "
        "to posting keywords and auto-populates application forms.",
        "Built the backend in Python, the frontend in Electron and the services on Cloudflare "
        "Workers, reducing manual application effort."]},
    {"title": "Annalisa AI Intelligence System", "tools": "Python, LLMs, XGBoost, Prophet",
     "dates": "", "bullets": [
        "Built four Python forecasting models (Prophet revenue forecast, XGBoost churn classifier) "
        "feeding a 1.8M-fact knowledge graph and a daily executive briefing.",
        "Anchored every system response in verified data from a 21-document knowledge base."]},
]
STATED = ["SQL", "Python (pandas, NumPy)", "Power BI", "Tableau", "advanced Excel",
          "data analysis", "data visualization"]
SAVED = {
    "identity": {"name": "Test Person", "email": "t@example.com"},
    "experience": [{"org": org, "location": "Chicago, IL",
                    "roles": [{"title": t, "dates": d, "bullets": list(b)}]}
                   for org, t, d, b in ROLES],
    "education": [{"school": "DePaul University", "degree": "MBA - Business Analytics",
                   "date": "Sept 2024 - Dec 2025"}],
    "projects": copy.deepcopy(PROJECTS),
    "skills": {"Data & Analytics": ", ".join(STATED)},
}


class _Reader(FakeLLM):
    """The model's reading of his own work (llm own_skills): what a resume writer lists under
    Skills from these bullets and tools, in the material's own wording."""
    def own_skills(self, text):
        return {"tools": ["Python", "SQL", "JavaScript", "Electron", "Cloudflare Workers", "Excel"],
                "data": ["KPI dashboards", "relational databases", "business intelligence",
                         "performance reporting", "data integrity"],
                "methods": ["forecasting", "XGBoost", "Prophet", "LLMs", "AI agents",
                            "knowledge graph"],
                "business": ["KPI frameworks", "CRM"],
                "delivery": ["process improvement", "business requirements",
                             "product requirements", "product roadmap"],
                "people": []}


def _session(tmp_path, llm):
    mem = ConversationMemory(":memory:")
    ess = {"skills_input": list(STATED), "projects": copy.deepcopy(PROJECTS),
           "experience": copy.deepcopy(SAVED["experience"])}
    mem.save("default", copy.deepcopy(SAVED), ess, [])
    s = WebIntake(JD, "", llm, mem, CVRecords(":memory:"), tmp_path, jobname="cv",
                  palace_dir=tmp_path / "p")
    s.profile = copy.deepcopy(SAVED)
    return s


def _select(s):
    """The build's Skills steps, in the build's order (ui/session.py build from saved)."""
    s._reselect_skills()
    s._validate_skills()
    s._fill_skills()
    s._dedupe_skill_groups()
    return s.profile["skills"]


def _terms(block):
    return [t for v in block.values() for t in split_terms(v)]


def test_his_material_fills_four_to_five_lines_before_any_question(tmp_path):
    block = _select(_session(tmp_path, _Reader()))
    assert SKILL_LINES_MIN <= len(block) <= SKILL_LINES_MAX, block
    terms = _terms(block)
    assert len({_tkey(t) for t in terms}) == len(terms), block          # no skill twice
    on = {t.lower() for t in terms}
    # the tools his projects list and the ones his bullets name are on the page
    for t in ("javascript", "electron", "xgboost", "prophet", "llms", "power bi", "tableau",
              "kpi dashboards", "crm", "process improvement"):
        assert t in on, (t, block)
    # and nothing he never wrote
    assert not on & {"agile", "azure", "user stories", "acceptance criteria"}, block


def test_the_validator_keeps_the_tools_he_listed_for_his_projects(tmp_path):
    s = _session(tmp_path, FakeLLM())
    s.profile["skills"] = {"Languages & Tools": "SQL, JavaScript, AI agents, LLMs, Kubernetes"}
    s._validate_skills()
    kept = set(split_terms(s.profile["skills"]["Languages & Tools"]))
    assert {"SQL", "JavaScript", "AI agents", "LLMs"} <= kept, kept
    assert "Kubernetes" not in kept                    # still never a skill he did not name


# The block the keyword reader selected from his material, and his pool (main, 2026-12-23).
KEYWORD_BLOCK = {
    "Business & Analysis": "Business Analysis, Business Intelligence, Process Improvement, "
                           "data analysis, XGBoost, Prophet, AI agents, LLMs",
    "Data & Analytics": "Reporting, Power BI, Tableau, data visualization, Dashboards",
    "Languages & Tools": "SQL, JavaScript, advanced Excel, CRM, Python (pandas, NumPy)",
}
KEYWORD_POOL = ["Business Analysis", "Reporting", "SQL", "Power BI", "Tableau", "advanced Excel",
                "data analysis", "data visualization", "Python (pandas, NumPy)", "JavaScript",
                "AI agents", "LLMs", "XGBoost", "Prophet", "Stakeholder Management",
                "Business Intelligence", "Process Improvement", "Forecasting", "CRM", "Dashboards"]


def test_a_term_put_back_from_a_trial_line_keeps_its_own_theme():
    # A trial fourth line (business, then people) took Forecasting from a neighbouring theme,
    # was not full and was put back; Forecasting came back tagged with the trial's theme, so the
    # short Data line (whose neighbours are tools and methods) could no longer take it.
    out = pack_skills(KEYWORD_BLOCK, KEYWORD_POOL, jd_text=JD)
    assert "Forecasting" in split_terms(out.skills["Data & Analytics"]), out.skills
    assert "Forecasting" not in out.spare


def test_a_skills_line_put_back_takes_its_terms_back():
    # The page fit cut the fifth line; the line fit then placed Power BI on the Methods line;
    # putting the line back must not print Power BI twice.
    cut = "business intelligence, Power BI, Tableau, data visualization, KPI dashboards"
    page = {"skills": {
        "Business & Analysis": "Business Analysis, KPI frameworks, CRM",
        "Methods & Statistics": "forecasting, XGBoost, Prophet, LLMs, Power BI",
        "Spare": "Tableau",
    }}
    trim = {"kind": "skills_line", "section": "skills", "label": "Data & Analytics",
            "text": "Data & Analytics", "value": cut}
    assert restore_trim(page, trim)
    sk = page["skills"]
    terms = _terms(sk)
    assert len({_tkey(t) for t in terms}) == len(terms), sk
    assert sk["Data & Analytics"] == cut
    assert sk["Methods & Statistics"] == "forecasting, XGBoost, Prophet, LLMs"
    assert "Spare" not in sk                           # a line left empty goes
    # a line already there is left as it is
    again = copy.deepcopy(sk)
    assert restore_trim(page, trim) and page["skills"] == again
