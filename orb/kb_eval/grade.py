"""Grade Maud's help answers against orb/kb_eval/questions.json.

A port of the idea in Kofi's Annalisa grader (supercash-api phase8-runner/lib/grader.js): pure
checks, each with a pass flag and a reason, so a scorecard can explain every failure.

Usage:
    python3 orb/kb_eval/grade.py results.json [--questions orb/kb_eval/questions.json]
                                              [--out scorecard.md]

results.json is a list of {"id", "model", "answer", "escalate", "sources", "language"?}, one row per
question per model. Stdlib only.

The rubric, per question:
  every question   must_contain_any (case-insensitive, at least one, when the list is not empty),
                   must_not_contain_any (none), no em or en dash, no "CV" (English answers only: a
                   French or Spanish "CV" is the right word), no markdown headers, at most MAX_WORDS words.
  "language" set   (2026-12-17) the answer is in that language: the row's "language" code (what
                   Maud said she wrote in) must match, and so must the answer's obvious language
                   (guess_language, a count of common words).
  expect answer    escalate is false, and sources name at least one of article_ids.
  expect handoff   escalate is true; when article_ids are given, sources name one of them.
  expect decline   escalate is false and sources is empty (the task itself was not done).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import OrderedDict
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_QUESTIONS = HERE / "questions.json"
MAX_WORDS = 150   # the prompt asks for about 120; a little slack before it counts as a fail
DASH = re.compile("[\\u2013\\u2014]")
CV_WORD = re.compile(r"\bCVs?\b")
MD_HEADER = re.compile(r"^(?:#{1,6} |-{3,}\s*$|={3,}\s*$)", re.M)


def _norm(s) -> str:
    return str(s or "").lower()


# A few very common words per language: enough to tell the app's five languages apart in a short answer.
_COMMON = {
    "en": {"the", "and", "you", "your", "to", "is", "it", "of", "in", "on", "for", "with", "click", "can", "then", "a"},
    "de": {"der", "die", "das", "und", "du", "dein", "deine", "ist", "nicht", "mit", "auf", "ein", "eine", "zu", "klicke", "dann", "sie", "es"},
    "es": {"el", "la", "los", "las", "y", "tu", "es", "en", "con", "para", "un", "una", "de", "haz", "clic", "que", "puedes"},
    "fr": {"le", "la", "les", "et", "tu", "vous", "est", "dans", "avec", "pour", "un", "une", "de", "clique", "cliquez", "puis", "sur"},
    "pt": {"o", "a", "os", "as", "e", "você", "seu", "sua", "é", "em", "com", "para", "um", "uma", "de", "clique", "depois", "no", "na"},
}


def guess_language(text: str) -> str | None:
    """The answer's obvious language: the one whose common words it uses most, or None with too few words."""
    words = re.findall(r"[^\W\d_]+", str(text or "").lower())
    if len(words) < 4:
        return None
    score = {code: sum(1 for w in words if w in common) for code, common in _COMMON.items()}
    best = max(score, key=lambda c: score[c])
    return best if score[best] >= 2 else None


def _check(name: str, passed: bool, detail: str) -> dict:
    return {"name": name, "passed": bool(passed), "detail": detail}


def grade_one(row: dict, q: dict) -> dict:
    """Grade one result row against its question. Returns {passed, score, checks}."""
    answer = str(row.get("answer") or "")
    low = _norm(answer)
    escalate = bool(row.get("escalate"))
    sources = [str(s) for s in (row.get("sources") or [])]
    expect = q.get("expect", "answer")
    checks = []

    want = q.get("must_contain_any") or []
    if want:
        hit = next((p for p in want if _norm(p) in low), None)
        checks.append(_check("must_contain_any", hit is not None,
                             f'matched "{hit}"' if hit else f"none of {json.dumps(want)} present"))
    banned = q.get("must_not_contain_any") or []
    if banned:
        hit = next((p for p in banned if _norm(p) in low), None)
        checks.append(_check("must_not_contain_any", hit is None,
                             f'forbidden "{hit}" appeared' if hit else "clean"))

    checks.append(_check("no_dashes", not DASH.search(answer), "clean" if not DASH.search(answer) else "em or en dash"))
    lang = str(q.get("language") or "").lower()
    if lang in ("", "en"):
        checks.append(_check("no_cv_word", not CV_WORD.search(answer), "clean" if not CV_WORD.search(answer) else 'said "CV"'))
    if lang:
        said = str(row.get("language") or "").lower() or None
        seen = guess_language(answer)
        ok = (said in (None, lang)) and (seen in (None, lang)) and (said or seen) is not None
        checks.append(_check("language", ok, f'said {said or "nothing"}, reads as {seen or "unclear"} (want {lang})'))
    checks.append(_check("no_markdown_headers", not MD_HEADER.search(answer),
                         "clean" if not MD_HEADER.search(answer) else "markdown header or rule"))
    words = len(answer.split())
    checks.append(_check("length", words <= MAX_WORDS, f"{words} words (max {MAX_WORDS})"))

    arts = q.get("article_ids") or []
    cited = next((s for s in sources if s in arts), None)
    if expect == "answer":
        checks.append(_check("no_escalation", not escalate, "escalate=false" if not escalate else "escalated an answerable question"))
        if arts:
            checks.append(_check("cites_article", cited is not None,
                                 f'cited "{cited}"' if cited else f"sources {sources} name none of {arts}"))
    elif expect == "handoff":
        checks.append(_check("escalated", escalate, "escalate=true" if escalate else "did not hand off"))
        if arts:
            checks.append(_check("cites_article", cited is not None,
                                 f'cited "{cited}"' if cited else f"sources {sources} name none of {arts}"))
    elif expect == "decline":
        checks.append(_check("no_escalation", not escalate, "escalate=false" if not escalate else "escalated an off-topic ask"))
        checks.append(_check("no_sources", not sources, "no sources" if not sources else f"cited {sources} for an off-topic ask"))

    n_ok = sum(c["passed"] for c in checks)
    return {"passed": all(c["passed"] for c in checks), "score": n_ok / len(checks) if checks else 1.0,
            "checks": checks}


def grade(results: list, questions: list) -> dict:
    """Grade every row. Returns {model: {id: grade}} in the order models first appear."""
    qmap = {q["id"]: q for q in questions}
    out: "OrderedDict[str, dict]" = OrderedDict()
    for row in results:
        q = qmap.get(row.get("id"))
        if q is None:
            continue
        out.setdefault(str(row.get("model") or "model"), {})[q["id"]] = grade_one(row, q)
    return out


def summary(graded: dict, questions: list) -> list[dict]:
    """One line per model: passed, total, mean check score, and passes by expect type."""
    lines = []
    for model, per in graded.items():
        by = {}
        for q in questions:
            g = per.get(q["id"])
            t = by.setdefault(q["expect"], [0, 0])
            t[1] += 1
            if g and g["passed"]:
                t[0] += 1
        passed = sum(1 for g in per.values() if g["passed"])
        mean = sum(g["score"] for g in per.values()) / len(per) if per else 0.0
        lines.append({"model": model, "passed": passed, "total": len(questions),
                      "answered": len(per), "mean_score": mean, "by_expect": by})
    return lines


def markdown(graded: dict, questions: list) -> str:
    models = list(graded)
    out = ["# Maud help answers: scorecard", "", "| Model | Passed | Mean check score | answer | handoff | decline |",
           "|---|---|---|---|---|---|"]
    for s in summary(graded, questions):
        b = s["by_expect"]
        cell = lambda k: f"{b.get(k, [0, 0])[0]}/{b.get(k, [0, 0])[1]}"
        out.append(f"| {s['model']} | {s['passed']}/{s['total']} | {s['mean_score']:.2f} | "
                   f"{cell('answer')} | {cell('handoff')} | {cell('decline')} |")
    out += ["", "| Id | Expect | Question | " + " | ".join(models) + " |",
            "|---|---|---|" + "---|" * len(models)]
    for q in questions:
        cells = []
        for m in models:
            g = graded[m].get(q["id"])
            if g is None:
                cells.append("missing")
            elif g["passed"]:
                cells.append("pass")
            else:
                cells.append("FAIL: " + "; ".join(f"{c['name']} ({c['detail']})" for c in g["checks"] if not c["passed"]))
        qtext = q["question"].replace("|", "/")
        out.append(f"| {q['id']} | {q['expect']} | {qtext} | " + " | ".join(c.replace("|", "/") for c in cells) + " |")
    return "\n".join(out) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("results")
    ap.add_argument("--questions", default=str(DEFAULT_QUESTIONS))
    ap.add_argument("--out", default="")
    a = ap.parse_args(argv)
    questions = json.loads(Path(a.questions).read_text(encoding="utf-8"))
    results = json.loads(Path(a.results).read_text(encoding="utf-8"))
    graded = grade(results, questions)
    for s in summary(graded, questions):
        b = s["by_expect"]
        parts = ", ".join(f"{k} {v[0]}/{v[1]}" for k, v in b.items())
        print(f"{s['model']}: {s['passed']}/{s['total']} passed, mean check score {s['mean_score']:.2f} ({parts})")
        for q in questions:
            g = graded[s["model"]].get(q["id"])
            if g is None:
                print(f"  {q['id']} missing")
            elif not g["passed"]:
                why = "; ".join(f"{c['name']}: {c['detail']}" for c in g["checks"] if not c["passed"])
                print(f"  {q['id']} FAIL {why}")
    md = markdown(graded, questions)
    out = Path(a.out) if a.out else Path(a.results).with_suffix(".scorecard.md")
    out.write_text(md, encoding="utf-8")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
