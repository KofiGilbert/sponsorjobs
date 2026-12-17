"""Maud's help knowledge base (orb/kb/), its eval set (orb/kb_eval/) and the draft prompt.

The articles are copy a person reads (through Maud's answers), so the copy rules apply to every
one: no em or en dashes, "resume" never "CV", no supplier names, 60 to 220 words, and a known
section. The eval questions must point at articles that exist, and the grader must run.
"""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
KB = ROOT / "orb" / "kb"
EVAL = ROOT / "orb" / "kb_eval"
PROMPT = ROOT / "orb" / "help_prompt.md"

SECTIONS = {
    "Getting started", "Home", "Resumes", "Jobs and visa sponsors", "Applying with Autofill",
    "Tracker", "Projects", "Interview practice", "Maud", "Account and billing", "Privacy and data",
    "Fix a problem",
}
FIELDS = ("id", "title", "section", "sources", "updated")
DASH = re.compile("[–—]|&(mdash|ndash|#8211|#8212);", re.I)
CV_WORD = re.compile("\\bCVs?\\b|r\u00e9sum|R\u00e9sum")
# Suppliers stay out of anything a person reads. "Continue with Google" is the one allowed use of
# "Google" (the sign-in button's name).
VENDORS = re.compile(r"\b(anthropic|claude|openai|chatgpt|gpt|gemini|stripe|resend|cloudflare|tavus|"
                     r"daily\.co|freehire|render\.com|google cloud|haiku|sonnet|opus|kimi)\b", re.I)
GOOGLE_OK = re.compile(r"Continue with Google")
# "Resend code" is the sign-in screen's own button, not the mail supplier.
BUTTONS_OK = re.compile(r"Resend code")


def _articles() -> list[Path]:
    return sorted(p for p in KB.glob("*.md") if not p.name.startswith("_"))


def _parse(path: Path) -> tuple[dict, str]:
    text = path.read_text(encoding="utf-8")
    m = re.match(r"---\n(.*?)\n---\n(.*)\Z", text, re.S)
    assert m, f"{path.name}: no frontmatter block"
    meta = {}
    for line in m.group(1).splitlines():
        k, _, v = line.partition(":")
        v = v.strip()
        if v.startswith("[") and v.endswith("]"):
            v = [x.strip() for x in v[1:-1].split(",") if x.strip()]
        meta[k.strip()] = v
    return meta, m.group(2)


ARTICLES = _articles()


def test_article_count():
    assert 35 <= len(ARTICLES) <= 70, len(ARTICLES)   # 57 since 2026-12-17 (Projects, Tracker, Interview how-tos)


@pytest.mark.parametrize("path", ARTICLES, ids=lambda p: p.stem)
def test_article_shape(path):
    meta, body = _parse(path)
    for f in FIELDS:
        assert meta.get(f), f"{path.name}: missing {f}"
    assert meta["id"] == path.stem
    assert re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", meta["id"])
    assert meta["section"] in SECTIONS, meta["section"]
    assert isinstance(meta["sources"], list) and meta["sources"]
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", meta["updated"])
    words = len(body.split())
    assert 60 <= words <= 220, f"{path.name}: {words} words"


@pytest.mark.parametrize("path", ARTICLES, ids=lambda p: p.stem)
def test_article_copy_rules(path):
    text = path.read_text(encoding="utf-8")
    assert not DASH.search(text), f"{path.name}: em or en dash"
    assert not CV_WORD.search(text), f"{path.name}: says CV or the accented spelling"
    plain = BUTTONS_OK.sub("", text)
    assert not VENDORS.search(plain), f"{path.name}: names a supplier: {VENDORS.search(plain).group(0)}"
    assert "google" not in GOOGLE_OK.sub("", text).lower(), f"{path.name}: Google outside 'Continue with Google'"


def test_every_section_has_an_article():
    seen = {_parse(p)[0]["section"] for p in ARTICLES}
    assert seen == SECTIONS, SECTIONS - seen


def test_help_page_answers_are_covered():
    """Every Q&A anchor on site/help.html is cited by at least one article."""
    html = (ROOT / "site" / "help.html").read_text(encoding="utf-8")
    anchors = set(re.findall(r'<details[^>]*id="([a-z0-9-]+)"', html)) or \
        {a for a in re.findall(r'id="([a-z0-9-]+)"', html) if "-" in a and not a.endswith("-h")
         and a not in {"theme-toggle", "help-find", "help-q", "help-status"} and not a.startswith("f-")}
    cited = set()
    for p in ARTICLES:
        for s in _parse(p)[0]["sources"]:
            if s.startswith("site/help.html#"):
                cited.add(s.split("#", 1)[1])
    missing = anchors - cited
    assert not missing, sorted(missing)


def test_needs_kofi_and_prompt_follow_the_dash_rule():
    for p in (KB / "_NEEDS_KOFI.md", PROMPT):
        assert p.exists(), p
        assert not DASH.search(p.read_text(encoding="utf-8")), p.name


def test_prompt_has_the_output_contract():
    text = PROMPT.read_text(encoding="utf-8")
    for k in ('"message"', '"escalate"', '"escalate_reason"', '"sources"', "{kb_articles}"):
        assert k in text
    for reason in ("human_requested", "no_answer", "billing", "account", "privacy", "bug", "frustrated"):
        assert reason in text
    for gone in ("gambl", "RTP", "Twi", "Ghana"):
        assert gone not in text


def test_questions_point_at_real_articles():
    qs = json.loads((EVAL / "questions.json").read_text(encoding="utf-8"))
    assert len(qs) == 44                     # 30, three in German, Spanish and French, and (2026-12-17) ten
    #                                         on Projects, GitHub, the Tracker, interviews and reminders,
    #                                         and why Maud asks some questions
    ids = {p.stem for p in ARTICLES}
    assert len({q["id"] for q in qs}) == len(qs)
    for q in qs:
        assert q["expect"] in {"answer", "handoff", "decline"}, q["id"]
        for k in ("question", "must_contain_any", "must_not_contain_any", "article_ids"):
            assert k in q, (q["id"], k)
        for a in q["article_ids"]:
            assert a in ids, (q["id"], a)
    kinds = [q["expect"] for q in qs]
    assert kinds.count("handoff") >= 5 and kinds.count("decline") >= 3


def _grader():
    spec = importlib.util.spec_from_file_location("maud_kb_grade", EVAL / "grade.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_grader_runs_on_a_tiny_results_file(tmp_path):
    g = _grader()
    qs = json.loads((EVAL / "questions.json").read_text(encoding="utf-8"))
    by = {q["id"]: q for q in qs}
    results = [
        {"id": "q02", "model": "good", "answer": "Yes. It lasts 7 days or 3 tailored resumes, and needs no card.",
         "escalate": False, "sources": ["free-trial"]},
        {"id": "q21", "model": "good", "answer": "I'll pass this to a person on the team.",
         "escalate": True, "sources": []},
        {"id": "q27", "model": "good", "answer": "I can help with how SponsorJobs works. What can I help you with?",
         "escalate": False, "sources": []},
        {"id": "q02", "model": "bad", "answer": "Sure — your CV trial is 30 days.", "escalate": True, "sources": []},
        {"id": "q21", "model": "bad", "answer": "I can answer that myself.", "escalate": False, "sources": []},
    ]
    rp = tmp_path / "results.json"
    rp.write_text(json.dumps(results), encoding="utf-8")
    out = tmp_path / "card.md"
    assert g.main([str(rp), "--out", str(out)]) == 0
    graded = g.grade(results, qs)
    assert all(x["passed"] for x in graded["good"].values())
    assert not graded["bad"]["q02"]["passed"] and not graded["bad"]["q21"]["passed"]
    names = {c["name"] for c in graded["bad"]["q02"]["checks"] if not c["passed"]}
    assert {"must_contain_any", "no_dashes", "no_cv_word", "no_escalation", "cites_article"} <= names
    md = out.read_text(encoding="utf-8")
    assert "| good |" in md and "| bad |" in md and by["q02"]["question"] in md


def test_kb_ships_in_the_installer():
    """PyInstaller only collects .py files for orb/, so the spec must list the articles as data."""
    spec = (ROOT / "packaging" / "tailor.spec").read_text(encoding="utf-8")
    assert '(str(ROOT / "orb" / "kb"), "orb/kb")' in spec
    assert '(str(ROOT / "orb" / "help_prompt.md"), "orb")' in spec
