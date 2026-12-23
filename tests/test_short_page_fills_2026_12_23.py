"""Kofi's Mercy Health page, 2026-12-23: a resume shipped at 88 percent full with bullets 5/4/3/2,
and a rebuild at 89 percent with the staircase broken (5/3/3/2). His rule: a resume is never left
with white space at the bottom. The 5/4/3/2 staircase is where a page starts, not a cap: a short
page keeps taking the person's own material, splits and truthful written bullets, the most recent
role first, until it is at least FILL_GOAL full, and the staircase holds the whole way.

What took the page down, read from the fill log of a real build:
* the model wrote the plan's retries and adjustments as one fenced JSON block per role, which the
  reader refused, so the plan never reached its lines (``parse_role_lists``);
* the page-wide repeat check took job bullets off on the model's word, which ``strict_jobs`` says
  it must not (a job bullet goes only for the same fact);
* a re-plan after that kept a page shorter than the one it started from;
* the edge polish gave bullets back their shorter first wording on a page that was already short;
* a page the plan and the polish left short was never filled again;
* and the plan, short with bullets its writer would not stretch to two lines, asked for two
  lines again each round instead of stepping the staircase up with one-line bullets.
"""
from __future__ import annotations

import copy
from pathlib import Path
from types import SimpleNamespace

from conftest import requires_latex
from llm.anthropic_client import parse_role_lists
from llm.base import FakeLLM
from tailoring import assembler as A
from tailoring.assembler import _dedupe_page_bullets, assemble_cv, ranked_roles, staircase_ok

from test_skills_block_fill_2026_12_23 import JD, SAVED

ROOT = Path(__file__).resolve().parents[1]


def _counts(profile: dict) -> list[int]:
    return [len(r.get("bullets") or []) for _k, _e, r in
            sorted(ranked_roles(profile), key=lambda x: x[0])]


# Each role's next truthful bullets, from its own work and the skills the person listed, in the
# order a writer would offer them. Nothing here names a number, employer or product the
# material does not state.
WRITES = {
    "BlackOrigin": [
        "Built Power BI and Tableau views of product usage so each product team could follow its own numbers.",
        "Wrote SQL data checks that caught broken job posting records before the weekly reporting run.",
        "Documented the reporting pipelines so new analysts could rerun every weekly report without help.",
        "Reviewed unit cost trends with product owners each month and agreed which costs to cut first.",
    ],
    "Stanbic": [
        "Built Excel and SQL models of branch performance that managers used in their monthly reviews.",
        "Wrote requirement documents for CRM changes and walked developers through each acceptance step.",
        "Ran data quality checks on customer records before each quarterly regulatory reporting cycle.",
    ],
    "Viva": [
        "Built Excel dashboards of daily order volumes that dispatch leads checked at every shift change.",
        "Cleaned driver and order records in SQL so weekly capacity reports matched the dispatch logs.",
    ],
    "Council": [
        "Wrote SQL queries that pulled research survey data into clean tables for the analysis team.",
    ],
}


class _Writer(FakeLLM):
    """A writer with real material left for every role: each call takes the role's next line."""

    def __init__(self):
        super().__init__()
        self.left = copy.deepcopy(WRITES)

    def write_role_bullet(self, role_label, material, existing, jd_terms, max_chars, jd_text=""):
        key = next((k for k in self.left if role_label.startswith(k)), None)
        while key and self.left[key]:
            text = self.left[key].pop(0)
            if text not in existing:
                return text
        return ""

    def repeated_claims(self, entries):
        # As the model did on the real build: every bullet after a job's first is "a repeat" of
        # it. The word guard lets through the pairs that share enough words.
        return [((i, k), (i, 0)) for i, bl in enumerate(entries) for k in range(1, len(bl))]


def _profile() -> dict:
    p = copy.deepcopy(SAVED)
    p["skills"] = {
        "Data & Analytics": "SQL, Python (pandas, NumPy), Power BI, Tableau, advanced Excel",
        "Languages & Tools": "JavaScript, Electron, Cloudflare Workers",
        "Methods": "forecasting, XGBoost, Prophet, LLMs",
        "Business": "CRM, KPI frameworks, process improvement"}
    p["interests"] = "Watching podcasts, swimming, and playing football"
    return p


@requires_latex
def test_a_short_page_fills_past_the_first_staircase_and_the_staircase_holds(tmp_path):
    tex = (ROOT / "config/resume_shetty.tex").read_text(encoding="utf-8")
    a = assemble_cv(tex, _profile(), JD, _Writer(), tmp_path, jobname="cv", fit_lines=True)
    counts = _counts(a.profile_used)
    assert a.ok and a.fill_ratio is not None
    assert a.fill_ratio >= A.FILL_GOAL, (a.fill_ratio, counts)
    assert sum(counts) > 5 + 4 + 3 + 2, counts                # past the first staircase
    assert staircase_ok(a.profile_used) and counts[-1] >= A.OLDEST_FLOOR, counts
    projects = a.profile_used.get("projects") or []
    assert len(projects) == 2 and all(len(p.get("bullets") or []) <= 2 for p in projects), projects
    # Python stays in Skills
    assert any("Python" in v for v in (a.profile_used.get("skills") or {}).values())


@requires_latex
def test_the_polish_never_makes_a_short_page_shorter(tmp_path):
    """FakeLLM writes no more once its frames repeat, so the page stops short; what it reached
    is never given back for fuller last lines."""
    tex = (ROOT / "config/resume_shetty.tex").read_text(encoding="utf-8")
    a = assemble_cv(tex, _profile(), JD, FakeLLM(), tmp_path, jobname="cv", fit_lines=True)
    assert _counts(a.profile_used) == [5, 4, 3, 2], _counts(a.profile_used)
    assert a.fill_ratio is not None and a.fill_ratio >= 0.92, a.fill_ratio


def test_costs_fill_reads_white_space():
    r = lambda f: SimpleNamespace(fill_ratio=f)            # noqa: E731
    assert A._costs_fill(r(0.92), r(0.90))                  # a short page made shorter
    assert A._costs_fill(r(0.955), r(0.94))                 # a page at the goal pushed under it
    assert not A._costs_fill(r(0.96), r(0.951))             # still at the goal
    assert not A._costs_fill(r(0.90), r(0.92))              # fuller


# One fenced JSON block per role, a version wrapped in a one-item array: the shape Haiku 4.5 gave
# for every plan retry on the real build (raw answer, trimmed).
PER_ROLE = '''```json
[
  [
    ["Led business intelligence across products."],
    ["Led business intelligence across products, building KPI dashboards."]
  ],
  [
    "Built Python and SQL pipelines for weekly reporting."
  ]
]
```

```json
[
  [
    "Owned KPI frameworks for retail and digital banking.",
    "Owned KPI frameworks and performance reporting for retail and digital banking."
  ]
]
```'''


def test_one_json_block_per_role_is_read():
    got = parse_role_lists(PER_ROLE, 2)
    assert got == [
        [["Led business intelligence across products.",
          "Led business intelligence across products, building KPI dashboards."],
         ["Built Python and SQL pipelines for weekly reporting."]],
        [["Owned KPI frameworks for retail and digital banking.",
          "Owned KPI frameworks and performance reporting for retail and digital banking."]],
    ], got
    assert parse_role_lists(PER_ROLE, 3) is None             # the wrong number of roles


class _CallsEverythingARepeat:
    def __init__(self, pairs):
        self.pairs = pairs

    def repeated_claims(self, entries):
        return self.pairs


def test_the_models_repeat_call_never_takes_a_job_bullet_under_strict_jobs():
    # Two CSIR bullets the plan wrote on the real build that the model called a repeat: they share
    # enough words to pass the word guard, but they are two facts (pipelines for query access;
    # data integrity in the databases).
    csir = ["Designed SQL pipelines to enable structured reporting and query access across "
            "research datasets for clinical and operational analytics needs.",
            "Established data integrity in relational databases and built pipelines informing "
            "clinical and operational reporting."]
    annalisa = ["Grounded every system answer in verified data from a 21-document knowledge base, "
                "supporting customers in 7 languages.",
                "Grounded every system answer in a 21-document knowledge base and served "
                "customers in 7 languages."]
    page = {"experience": [{"org": "CSIR", "roles": [{"title": "Research Assistant",
                                                       "dates": "2015 - 2016", "bullets": list(csir)}]}],
            "projects": [{"title": "Annalisa", "bullets": list(annalisa)}]}
    dropped = _dedupe_page_bullets(page, strict_jobs=True,
                                   llm=_CallsEverythingARepeat([((0, 1), (0, 0)), ((1, 1), (1, 0))]))
    assert page["experience"][0]["roles"][0]["bullets"] == csir     # the job keeps both
    assert dropped == [annalisa[1]]                                  # the project's repeat goes


def test_a_plan_that_leaves_the_page_shorter_is_undone():
    src = (ROOT / "tailoring/plan_fill.py").read_text(encoding="utf-8")
    i = src.index("shorter = (")
    assert "before_result.fill_ratio" in src[i:i + 300] and "fill_goal" in src[i:i + 300]


def test_a_page_left_short_at_the_end_is_filled_again():
    src = (ROOT / "tailoring/assembler.py").read_text(encoding="utf-8")
    i = src.index('_fill_log(step="short-at-end"')
    block = src[i:i + 1400]
    assert "plan_once(result)" in block and "fill_page(result)" in block and "_polish_edges(" in block


@requires_latex
def test_a_plan_with_every_bullet_on_two_lines_steps_the_staircase_up(tmp_path):
    """The plan writer's page at 94.6 percent with 6/5/4/3, every bullet already two lines: the
    adjustment used to have nothing to flip and stopped there. The top role now takes one more
    bullet and the page reaches the goal, strictly stepped."""
    from test_strict_staircase import _PlanWriter, _ladder_profile
    tex = (ROOT / "config/resume_shetty.tex").read_text(encoding="utf-8")
    res = assemble_cv(tex, _ladder_profile(), "Data Analyst. SQL, Excel, Tableau.", _PlanWriter(),
                      tmp_path, tailor=False, fit_lines=True, fit_rounds=0)
    c = _counts(res.profile_used)
    assert res.fill_ratio >= A.FILL_GOAL, (res.fill_ratio, c)
    assert all(b < a for a, b in zip(c, c[1:])) and c[0] > 6, c


def test_the_next_bullet_goes_where_the_staircase_allows():
    from tailoring.plan_fill import step_role
    assert step_role([5, 4, 3, 2]) == 0                      # the top first, up to 6
    assert step_role([6, 4, 3, 2]) == 1                      # then the role below it
    assert step_role([6, 5, 4, 3]) == 0                      # every role a step under: the top again
    assert step_role([8, 7, 6, 5]) is None                   # the top is at STAIR_TOP


@requires_latex
def test_a_plan_whose_bullets_will_not_stretch_steps_the_staircase_up(tmp_path):
    """The real build's plan writer (Haiku 4.5 on the trial) wrote every bullet asked for two
    lines back on one, round after round, and the page stayed at 92 to 94 percent. A slot that
    will not stretch is not asked again: the staircase takes one-line bullets instead."""
    from test_strict_staircase import _PlanWriter

    class _OneLine(_PlanWriter):
        def write_experience(self, roles, jd_text="", current=None, only=None, feedback=None):
            self.calls += 1
            out = []
            for i, ro in enumerate(roles):
                row = []
                for k, (lo, hi, n) in enumerate(ro["windows"]):
                    if only is not None and k not in (only.get(i) or []) and current \
                            and k < len(current[i]):
                        row.append(current[i][k])
                        continue
                    one = hi / (n - 1 + 1.0)                 # one full line, whatever was asked
                    row.append(self._sentence(int(one * 0.93), int(one)))
                out.append(row)
            return out
    tex = (ROOT / "config/resume_shetty.tex").read_text(encoding="utf-8")
    res = assemble_cv(tex, _profile(), JD, _OneLine(), tmp_path, tailor=False, fit_lines=True,
                      fit_rounds=0)
    c = _counts(res.profile_used)
    assert res.ok and res.fill_ratio >= A.FILL_GOAL, (res.fill_ratio, c)
    assert all(b < a for a, b in zip(c, c[1:])) and c[-1] >= A.OLDEST_FLOOR, c
