"""New project leads into Search ideas (Kofi, 2026-12-17).

A student picks their own project by typing it into Search ideas, which returns ideas with real
GitHub examples that Maud builds. There is no hand-built project form any more.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "ui/templates/index.html").read_text()
JS = (ROOT / "ui/static/app.js").read_text()


def test_no_hand_built_project_form():
    for gone in ("projForm", "projTitle", "projSummary", "projTech", "projSave", "projCancel",
                 "Add project", "What it does, and how you built it", "projEmptySuggest"):
        pat = re.compile(r"(?<![\w-])" + re.escape(gone) + r"(?![\w-])")
        assert not pat.search(HTML), gone
        assert not pat.search(JS), gone


def test_new_project_opens_search_ideas_and_focuses_the_box():
    body = re.search(r"function newProject\(\) \{(.*?)\n  \}", JS, re.S).group(1)
    assert "openIdeas()" in body
    assert '$("#projIdeasQ")' in body and "focus()" in body
    assert '$("#projNew")?.addEventListener("click", newProject)' in JS
    # the first-run card's one action goes the same way
    assert '$("#projEmptyAdd")?.addEventListener("click", newProject)' in JS
    assert 'id="projIdeasQ"' in HTML


def test_help_article_matches():
    kb = (ROOT / "orb/kb/projects-your-own-idea.md").read_text()
    assert "New project" in kb and "Search ideas" in kb
    assert "Add project" not in kb and "Start guide" not in kb
