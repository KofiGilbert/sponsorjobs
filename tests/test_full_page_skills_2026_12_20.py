"""Kofi's JPMorgan page, 2026-12-20: one Skills line, a page 83 percent full called done, and two
projects that each said the same thing twice. These pin the fixes: the Skills packer joins short
lines into full ones, the skills pool says each skill once, the page-wide repeat check takes the
model's call (with its guards), and the meter never calls a part-empty page full."""
import json
from pathlib import Path

from tailoring.assembler import _dedupe_page_bullets
from tailoring.linefit import pack_skills, split_terms
from ui.session import _drop_said_terms

ROOT = Path(__file__).resolve().parents[1]

# The block a real build printed (2026-12-20): two lines near 60 percent beside three full ones.
RAGGED = {
    "Project Delivery": "requirements, automation, process improvement, stakeholder management",
    "Business & Analysis": "CRM, KPI frameworks, performance reporting, risk mitigation, "
                           "business analysis, data analysis",
    "Languages & Tools": "SQL, advanced Excel, Electron, Cloudflare Workers, Python (pandas, NumPy), "
                         "JavaScript",
    "Data & Analytics": "business intelligence, Power BI, Tableau, data visualization, "
                        "relational databases, KPI dashboards",
    "Methods & Statistics": "forecasting, XGBoost, Prophet, AI agents, LLMs, knowledge graph",
}


def _terms(block):
    return [t for v in block.values() for t in split_terms(v)]


def test_two_short_skills_lines_become_one_full_line():
    out = pack_skills(RAGGED, ())
    assert 4 <= len(out.skills) < len(RAGGED), out.skills
    before, after = set(_terms(RAGGED)), set(_terms(out.skills))
    lost = before - after
    # Only vague phrases may be left off, and at most two; every named tool stays.
    assert len(lost) <= 2, lost
    for t in ("XGBoost", "Prophet", "Power BI", "Tableau", "SQL", "Electron", "LLMs"):
        assert t in after, (t, out.skills)


def test_four_lines_are_never_packed_below_four():
    four = dict(list(RAGGED.items())[:4])
    out = pack_skills(four, ())
    assert len(out.skills) >= 4, out.skills


def test_the_pool_says_each_skill_once():
    got = _drop_said_terms(["CRM", "CRM requirements", "LLM", "LLMs", "Forecasting",
                            "forecasting models", "SQL", "Power BI"])
    # a longer phrase wins over the word it holds; of two equal spellings the first stays
    assert got == ["CRM requirements", "LLM", "forecasting models", "SQL", "Power BI"], got


class _Says:
    """A model stand-in that reports the given repeats."""
    def __init__(self, pairs):
        self.pairs = pairs

    def repeated_claims(self, entries):
        return self.pairs


ANNALISA = [
    "Grounded every LLM answer in verified data from the knowledge graph and a 21-document "
    "retrieval base, labelling each figure fresh or stale so the model never invents a number, "
    "and served customers in 7 languages with handoff to humans.",
    "Anchored every system response in verified data from a 21-document knowledge base, flagged "
    "outdated or missing information to prevent false outputs, and supported customers across "
    "7 languages with escalation to specialist teams when needed.",
]


def _page(projects, jobs=None):
    return {"projects": [{"name": f"P{i}", "bullets": list(b)} for i, b in enumerate(projects)],
            "experience": [{"org": f"J{i}", "title": "Analyst", "start": "2020", "end": "2021",
                            "bullets": list(b)} for i, b in enumerate(jobs or [])]}


def test_a_reworded_repeat_the_model_names_is_dropped():
    page = _page([ANNALISA])
    dropped = _dedupe_page_bullets(page, strict_jobs=True, llm=_Says([((0, 1), (0, 0))]))
    assert dropped == [ANNALISA[1]]
    assert page["projects"][0]["bullets"] == [ANNALISA[0]]


def test_the_copy_with_the_result_is_the_one_kept():
    build = ("Built a Python discrete-event simulation of a delivery operation to size the fleet "
             "and compare shift designs at equal driver-hours.")
    result = ("Modeled the delivery operation in a Python discrete-event simulation, showing a "
              "demand-shaped roster beat a flat one by about 5 points at equal driver-hours.")
    page = _page([[build, result]])
    _dedupe_page_bullets(page, strict_jobs=True, llm=_Says([((0, 1), (0, 0))]))
    assert page["projects"][0]["bullets"] == [result]


def test_the_models_call_is_guarded():
    honest = ["Built SQL-based data management pipelines to support structured querying across "
              "complex, data-intensive research projects.",
              "Produced analytical reports from relational databases using SQL, applying "
              "systematic analysis methods to research data."]
    figures = ["Built an AI-assisted pipeline that processed 280,000+ daily job postings using "
               "Python and SQL automation.",
               "Matched 145,000+ sponsorship-eligible roles by cutting manual categorization "
               "across the platform."]
    page = _page([honest, figures, ANNALISA[:1]])
    # low word overlap, each with its own figure, and across two entries: all three stay
    pairs = [((0, 1), (0, 0)), ((1, 1), (1, 0)), ((2, 0), (0, 0))]
    assert _dedupe_page_bullets(page, strict_jobs=True, llm=_Says(pairs)) == []
    # an entry never loses its last bullet
    one = _page([ANNALISA[:1], ANNALISA[1:]])
    assert _dedupe_page_bullets(one, strict_jobs=True, llm=_Says([((1, 0), (0, 0))])) == []


def test_the_model_reply_is_read_safely():
    from llm.anthropic_client import AnthropicLLM
    llm = AnthropicLLM.__new__(AnthropicLLM)
    entries = [["a b c", "a b d"], ["x y z"]]
    llm._complete = lambda *a, **k: 'Here: [{"bullet": 1, "repeats": 0}, {"bullet": 0, "repeats": 2}]'
    assert llm.repeated_claims(entries) == [((0, 1), (0, 0))]
    llm._complete = lambda *a, **k: "no json"
    assert llm.repeated_claims(entries) == []
    assert llm.repeated_claims([["only one"]]) == []


def test_the_meter_never_calls_a_part_empty_page_full():
    js = (ROOT / "ui/static/resume_guard.js").read_text(encoding="utf-8")
    assert "used / total < 0.95" in js and 'T("ws.notFull"' in js
    for lang in ("en", "de", "es", "fr", "pt"):
        loc = json.loads((ROOT / f"ui/static/locales/{lang}.json").read_text(encoding="utf-8"))
        assert "{n}" in loc["ws.notFull"], lang


def test_a_failed_plan_gets_a_second_try_before_the_fallback():
    src = (ROOT / "tailoring/assembler.py").read_text(encoding="utf-8")
    i = src.index('_fill_log(step="plan-retry"')
    assert "plan_once(result)" in src[i:i + 200]
