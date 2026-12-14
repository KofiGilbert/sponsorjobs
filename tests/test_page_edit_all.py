"""Everything on the resume page is edited in place (2026-12-07): the section headings, the
contact links, the summary, each skills line and the Interests line join the names, titles,
places and dates on the page map (WebIntake._page_fields), each with the route its edit takes.

  POST /api/session/heading {key, text}   a per-resume heading rename; empty gives the template's back
  POST /api/session/field   {ref, text}   links, summary, skills lines, interests (existing slots),
                                          and ref "skills" = the whole block, for Undo of a skills line

A made-up person (tests/livefit_people.py) in a throwaway data folder, never the real one.
"""

from __future__ import annotations

import difflib
import importlib
import json
from pathlib import Path

import pytest

from conftest import requires_latex
from intake.memory import ConversationMemory
from intake.template_manifest import load_manifest
from livefit_people import person
from tailoring import livefit as L
from ui.records import CVRecords
from ui.session import WebIntake

ROOT = Path(__file__).resolve().parents[1]
JD = "Data Analyst. Required skills: SQL, Python, dashboards, statistics, Tableau, Excel."


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    yield mod
    mod._SESSION.pop("s", None)
    L.shutdown_all()


def _built(A, fake_llm, profile=None, name="summary"):
    tex = (ROOT / load_manifest(name)["tex"]).read_text(encoding="utf-8")
    s = WebIntake(JD, tex, fake_llm, ConversationMemory(":memory:"), CVRecords(A.DB_PATH), A.WORKDIR,
                  jobname="cvedit", palace_dir=A.WORKDIR / "p", template_name=name)
    s.profile = profile or person()
    s._assemble()
    s.stage = "review"
    assert s.assembled is not None and s.assembled.ok and s.assembled.compile.pages == 1
    A._SESSION["s"] = s
    return s


def _fields(c):
    lay = c.get("/api/session/layout").get_json()
    assert lay["ok"] is True
    return {f["ref"]: f for f in lay["fields"]}


@requires_latex
def test_the_page_map_places_headings_links_skills_summary_and_interests(A, fake_llm):
    s = _built(A, fake_llm)
    f = _fields(A.app.test_client())
    for key, words in (("summary", "Summary"), ("education", "Education"), ("skills", "Skills"),
                       ("projects", "Projects"), ("experience", "Experience"),
                       ("additional", "Additional Information")):
        h = f[f"h:{key}"]
        assert h["kind"] == "heading" and h["text"] == words and h["lines"]
        assert h["size_pt"] > 11            # \large (12pt over a 10pt body): the box types at its size
    # the links: the box sits on the word the page prints, the text is the full address
    li, gh = f["f:id-linkedin"], f["f:id-github"]
    assert li["link"] is True and li["text"] == "linkedin.com/in/rina-test" and li["lines"][0][2] < 20
    assert gh["link"] is True and gh["text"] == "github.com/rina-test"
    # one box per skills line, category and items as the page prints them
    skills = [v for k, v in f.items() if k.startswith("f:skill-")]
    assert [x["text"] for x in skills] == [f"{k}: {v}" for k, v in s.assembled.profile_used["skills"].items()]
    assert all(x["block"] for x in skills)
    assert f["f:summary"]["block"] and len(f["f:summary"]["lines"]) == 2
    # the Interests box covers the printed line; its text is the person's own Interests
    assert f["f:interests"]["text"] == "Chess, trail running, community radio"
    assert f["f:interests"]["block"]


@requires_latex
def test_a_heading_goes_to_its_heading_never_a_word_above_it(A, fake_llm):
    p = person(summary="Analyst with deep experience in projects and skills for finance teams, "
                       "known for dashboards people actually open every single week.")
    _built(A, fake_llm, p)
    f = _fields(A.app.test_client())
    summary_bottom = max(y + h for _x, y, _w, h in f["f:summary"]["lines"])
    for key in ("experience", "projects", "skills"):
        assert f[f"h:{key}"]["lines"][0][1] > summary_bottom


@requires_latex
def test_a_heading_rename_changes_only_the_heading(A, fake_llm):
    s = _built(A, fake_llm)
    c = A.app.test_client()
    before = s.assembled.tex_source
    st = c.post("/api/session/heading", json={"key": "experience", "text": "Work History & Impact"}).get_json()
    assert st["edit_ok"] is True and st["one_page"] is True
    assert s.heading_overrides == {"experience": "Work History \\& Impact"}
    after = s.assembled.tex_source
    changed = [ln for ln in difflib.unified_diff(before.splitlines(), after.splitlines(), lineterm="", n=0)
               if ln[:1] in "+-" and not ln.startswith(("+++", "---"))]
    assert changed == ["-\\noindent \\textbf{\\textsc{\\large Experience}}",
                       "+\\noindent \\textbf{\\textsc{\\large Work History \\& Impact}}"]
    assert _fields(c)["h:experience"]["text"] == "Work History & Impact"
    # the record a finished resume saves carries the rename too
    assert s.headings["experience"] == "Work History \\& Impact"
    # empty gives the template's own heading back
    st = c.post("/api/session/heading", json={"key": "experience", "text": "  "}).get_json()
    assert st["edit_ok"] is True and s.heading_overrides == {}
    assert _fields(c)["h:experience"]["text"] == "Experience"
    assert s.assembled.tex_source == before


@requires_latex
def test_a_heading_rename_is_kept_with_the_resume_and_survives_a_reopen(A, fake_llm):
    from ui import builder_sessions as BS
    s = _built(A, fake_llm)
    s.edit_heading("skills", "Technical Toolkit")
    data = json.loads(json.dumps(BS.dump(s)))
    assert data["heading_overrides"] == {"skills": "Technical Toolkit"}
    back = BS.restore(data, template_source=s.template, llm=fake_llm, memory=ConversationMemory(":memory:"),
                      records=CVRecords(A.DB_PATH), workdir=A.WORKDIR)
    assert back.headings.get("skills") == "Technical Toolkit"
    assert "\\large Technical Toolkit}" in back.assembled.tex_source


@requires_latex
def test_a_heading_that_breaks_the_page_or_is_not_there_is_refused(A, fake_llm, monkeypatch):
    s = _built(A, fake_llm)
    c = A.app.test_client()
    st = c.post("/api/session/heading", json={"key": "extracurricular", "text": "Clubs"}).get_json()
    assert st["edit_ok"] is False and "not on this resume" in st["edit_error"]
    real = WebIntake._assemble

    def two_pages(self, *a, **k):
        out = real(self, *a, **k)
        if self.heading_overrides:
            self.assembled.compile.pages = 2
        return out

    monkeypatch.setattr(WebIntake, "_assemble", two_pages)
    st = c.post("/api/session/heading", json={"key": "education", "text": "Schooling"}).get_json()
    assert st["edit_ok"] is False and "second page" in st["edit_error"]
    assert s.heading_overrides == {} and "\\large Education}" in s.assembled.tex_source


@requires_latex
def test_a_link_saves_its_address_and_an_empty_one_leaves_the_page(A, fake_llm):
    s = _built(A, fake_llm)
    c = A.app.test_client()
    st = c.post("/api/session/field", json={"ref": "id-linkedin", "text": "https://www.linkedin.com/in/rina-t"}).get_json()
    assert st["edit_ok"] is True
    assert "\\href{https://www.linkedin.com/in/rina-t}{In}" in s.assembled.tex_source
    st = c.post("/api/session/field", json={"ref": "id-github", "text": ""}).get_json()
    assert st["edit_ok"] is True and "{GitHub}" not in s.assembled.tex_source
    assert "f:id-github" not in _fields(c)


@requires_latex
def test_a_skills_line_and_its_undo_put_the_whole_block_back_in_order(A, fake_llm):
    s = _built(A, fake_llm)
    c = A.app.test_client()
    first = dict(s.profile["skills"])
    st = c.post("/api/session/field", json={"ref": "skill-0", "text": "Programming: SQL, Python, pandas, Airflow"}).get_json()
    assert st["edit_ok"] is True
    # "one term, one line": Python, pandas and Airflow left the second line
    assert list(s.profile["skills"])[0] == "Programming" and "Python" not in s.profile["skills"]["Data & Automation"]
    assert st["skills_before"] == [[k, v] for k, v in first.items()]
    st = c.post("/api/session/field", json={"ref": "skills", "text": json.dumps(st["skills_before"])}).get_json()
    assert st["edit_ok"] is True and list(s.profile["skills"].items()) == list(first.items())
    bad = c.post("/api/session/field", json={"ref": "skills", "text": "not json"}).get_json()
    assert bad["edit_ok"] is False


@requires_latex
def test_the_summary_and_interests_are_saved_from_the_page(A, fake_llm):
    s = _built(A, fake_llm)
    c = A.app.test_client()
    st = c.post("/api/session/field", json={"ref": "summary", "text": "Analyst who builds the dashboards finance teams open."}).get_json()
    assert st["edit_ok"] is True and _fields(c)["f:summary"]["text"] == "Analyst who builds the dashboards finance teams open."
    st = c.post("/api/session/field", json={"ref": "interests", "text": "Chess, cycling"}).get_json()
    assert st["edit_ok"] is True and s.profile["interests"] == "Chess, cycling"
    assert _fields(c)["f:interests"]["text"] == "Chess, cycling"


# --------------------------------------------------------------------------- the client wiring

JS = (ROOT / "ui/static/resume_workspace.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")


def test_the_workspace_edits_headings_links_and_blocks_in_the_same_box():
    assert "const isField = (ref) => /^[fdh]:/.test(String(ref || \"\"));" in JS
    assert 'head ? "/api/session/heading" : "/api/session/field"' in JS
    assert "head ? { key: ref.slice(2), text } : { ref: ref.slice(2), text }" in JS
    # the summary, a skills line and Interests wrap in the text column; a heading is its own size
    assert 'box.classList.toggle("is-block", isField(ref) && isBlock(b));' in JS
    assert 'box.classList.toggle("is-heading", b.kind === "heading");' in JS
    assert "b.size_pt ? b.size_pt * k" in JS
    assert ".rw-editor.is-field.is-block { white-space: pre-wrap; overflow: visible; }" in CSS
    assert ".rw-editor.is-heading { font-variant: small-caps; font-weight: 700; }" in CSS
    # a link's box is wide enough for its full address
    assert "b.link ? String(b.text || \"\").length" in JS


def test_undo_of_a_field_works_when_the_page_no_longer_shows_it():
    # an emptied link is gone from the page map: the step keeps both ends itself
    assert "async function saveField(ref, text, prev)" in JS
    assert "if (!f && prev == null) return false;" in JS
    # a skills line's Undo puts the whole block back in one rebuild
    assert "async function saveSkills(block)" in JS
    assert '{ ref: "skills", text: JSON.stringify(block) }' in JS


def test_the_heading_route_exists():
    app = (ROOT / "ui/app.py").read_text(encoding="utf-8")
    assert '@app.post("/api/session/heading")' in app
    assert "_session().edit_heading(" in app
    sess = (ROOT / "ui/session.py").read_text(encoding="utf-8")
    assert "def edit_heading(self, key: str, text: str):" in sess
    assert '"heading_overrides",' in (ROOT / "ui/builder_sessions.py").read_text(encoding="utf-8")
