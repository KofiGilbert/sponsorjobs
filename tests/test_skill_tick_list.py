"""The job's skills as a tick list in the chat (Kofi, 2026-12-21).

"ask them directly in the chat that these are some of the skills the JD is asking for, select the
ones you have used before ... they just select and we apply". The chat shows the job's skills only
the person can claim as tick boxes (nothing ticked to start). Ticking some and pressing ONE Add puts
them all on the Skills lines in one rebuild and saves them as the person's own; the unticked ones
are not asked again. When the Skills lines stop short of the edge, the list is how they fill: no
typed "Have you used X?" question.
"""
from __future__ import annotations

import copy
from pathlib import Path

import ui.app as app
from conftest import requires_latex
from intake.memory import ConversationMemory
from llm.base import FakeLLM
from tailoring.linefit import split_terms
from ui.records import CVRecords
from ui.session import WebIntake

from test_keyword_add import JD, PROFILE

ROOT = Path(__file__).resolve().parents[1]


def _built(template_source, workdir, memory=None):
    from tailoring.assembler import normalize_profile
    s = WebIntake(JD, template_source, FakeLLM(), memory or ConversationMemory(":memory:"),
                  CVRecords(":memory:"), workdir, jobname="cv", palace_dir=workdir / "p")
    s.profile = normalize_profile(copy.deepcopy(PROFILE))
    s.stage = "review"
    s._assemble()
    assert s.assembled is not None and s.assembled.ok
    return s


def _page_terms(s):
    return [t for v in (s.assembled.profile_used.get("skills") or {}).values() for t in split_terms(v)]


@requires_latex
def test_ticked_skills_all_go_on_in_one_rebuild(template_source, workdir, tmp_path):
    mem = ConversationMemory(str(tmp_path / "mem.db"))
    s = _built(template_source, workdir, mem)
    v0, h0 = s._pdf_v, len(s.history)
    out = s.keyword_add_many(["Kubernetes", "ETL"], declined=["purchase orders"])
    assert out["ok"] and out["added"] == ["Kubernetes", "ETL"] and out["failed"] == []
    on = _page_terms(s)
    assert on.count("Kubernetes") == 1 and on.count("ETL") == 1
    assert s.assembled.compile.pages == 1
    assert s._pdf_v == v0 + 1                         # one rebuild, not one per skill
    assert [a["term"] for a in s.keyword_actions] == ["Kubernetes", "ETL"]
    # saved as the person's own, for every later resume
    saved = mem.load("default")["essentials"]
    assert {"Kubernetes", "ETL"} <= set(saved["skills_input"])
    # the unticked one is not asked again
    assert "purchase orders" in saved["skills_declined"]
    # one line in the chat says what happened
    builds = [t for t in s.history[h0:] if isinstance(t, dict) and t.get("build")]
    assert len(builds) == 1 and "2 skills added" in builds[0]["content"]
    # each one can still be undone on its own
    assert s.keyword_undo("ETL")["ok"]
    assert "ETL" not in _page_terms(s) and "Kubernetes" in _page_terms(s)
    assert "ETL" not in s.essentials.get("skills_input", [])


@requires_latex
def test_none_of_these_adds_nothing_and_answers_the_list(template_source, workdir):
    s = _built(template_source, workdir)
    s.asks = {"terms": ["Kubernetes", "ETL"]}
    v0 = s._pdf_v
    out = s.keyword_add_many([], declined=["Kubernetes", "ETL"])
    assert out["added"] == [] and s._pdf_v == v0
    assert {"Kubernetes", "ETL"} <= set(s.essentials["skills_declined"])
    assert all(k["state"] == "declined" for k in s.asks_dict()["skills"])


@requires_latex
def test_when_all_at_once_does_not_fit_each_still_goes_on_by_itself(template_source, workdir, monkeypatch):
    s = _built(template_source, workdir)
    real = WebIntake._planned_rebuild
    calls = []

    def once_fails(self, change, terms, before):
        calls.append(list(terms))
        if len(terms) > 1:
            return False
        return real(self, change, terms, before)
    monkeypatch.setattr(WebIntake, "_planned_rebuild", once_fails)
    out = s.keyword_add_many(["Kubernetes", "ETL"])
    assert calls[0] == ["Kubernetes", "ETL"] and ["Kubernetes"] in calls and ["ETL"] in calls
    assert set(out["added"]) == {"Kubernetes", "ETL"}
    assert all(a.get("saved", {}).get("input") for a in s.keyword_actions)


def test_a_requirement_is_never_added_as_a_skill(tmp_path):
    s = WebIntake(JD, "x", FakeLLM(), ConversationMemory(":memory:"), CVRecords(":memory:"),
                  tmp_path, jobname="cv", palace_dir=tmp_path / "p")
    out = s.keyword_add_many(["Bachelor's degree"])
    assert out["added"] == [] and out["failed"] and "requires" in out["failed"][0]["reason"]


def test_route_takes_terms_and_declined(monkeypatch, tmp_path):
    app._SESSION.pop("s", None)
    client = app.app.test_client()
    assert client.post("/api/cv/live/keyword/add_many", json={"terms": ["Go"]}).status_code == 404
    s = WebIntake(JD, "x", FakeLLM(), ConversationMemory(":memory:"), CVRecords(":memory:"),
                  tmp_path, jobname="cv", palace_dir=tmp_path / "p")
    monkeypatch.setitem(app._SESSION, "s", s)
    assert client.post("/api/cv/live/keyword/add_many", json={}).status_code == 400
    seen = {}
    monkeypatch.setattr(WebIntake, "keyword_add_many",
                        lambda self, terms, declined=None: seen.update(t=terms, d=declined) or {"ok": True})
    r = client.post("/api/cv/live/keyword/add_many", json={"terms": ["Go", " "], "declined": ["Rust"]})
    assert r.status_code == 200 and seen == {"t": ["Go"], "d": ["Rust"]}


# -- when the Skills lines are short, the list asks (no typed question) -------------------- #

class _Gaps:
    line_gaps = {"short_skills": [{"label": "Business & Analysis"}]}


def _short_session(tmp_path, monkeypatch):
    s = WebIntake(JD, "x", FakeLLM(), ConversationMemory(":memory:"), CVRecords(":memory:"),
                  tmp_path, jobname="cv", palace_dir=tmp_path / "p")
    s.assembled = _Gaps()
    monkeypatch.setattr(WebIntake, "_unsupported_terms", lambda self, cov=None: ["Kubernetes", "ETL"])
    return s


def test_short_skills_lines_get_the_tick_list_not_a_typed_question(tmp_path, monkeypatch):
    s = _short_session(tmp_path, monkeypatch)
    monkeypatch.setattr(WebIntake, "_agent_on", lambda self: True)
    card = s._chips_card()
    assert card["type"] == "keyword_chips" and card["short"] is True
    assert s._chips_line(card) == WebIntake.CHIPS_LINE_SHORT
    assert "Tick" in WebIntake.CHIPS_LINE_SHORT and "fill the page" in WebIntake.CHIPS_LINE_SHORT
    assert s._line_question() == ""


def test_without_the_list_the_typed_question_still_asks(tmp_path, monkeypatch):
    s = _short_session(tmp_path, monkeypatch)
    monkeypatch.setattr(WebIntake, "_agent_on", lambda self: False)
    monkeypatch.setattr(WebIntake, "_missing_jd_skills", lambda self: ["Kubernetes"])
    assert "Kubernetes" in s._line_question()


def test_the_list_offers_up_to_ten_and_says_optional_when_lines_are_full(tmp_path, monkeypatch):
    s = WebIntake(JD, "x", FakeLLM(), ConversationMemory(":memory:"), CVRecords(":memory:"),
                  tmp_path, jobname="cv", palace_dir=tmp_path / "p")
    s.assembled = type("A", (), {"line_gaps": {}})()
    monkeypatch.setattr(WebIntake, "_unsupported_terms",
                        lambda self, cov=None: [f"Tool{i}" for i in range(14)])
    card = s._chips_card()
    assert len(card["terms"]) == 10 and card["short"] is False
    assert s._chips_line(card).startswith("Optional")


# -- the page: tick boxes, one Add, None of these; Maud's chat shows the same boxes --------- #

def test_the_chat_draws_tick_boxes_with_one_add():
    js = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
    i = js.index("function renderKeywordChips(card)")
    body = js[i:js.index("function kwAddTicked", i)]
    assert 'kw-pick' in body and 'aria-pressed", "false"' in body       # nothing ticked to start
    assert '"kw.none", "None of these"' in body and '"Add {n} skills"' in body
    assert "/api/cv/live/keyword/add_many" in js
    core = (ROOT / "ui/static/orb_chat_core.js").read_text(encoding="utf-8")
    assert "/ kw-pick /.test(bc)) x.tick = true" in core
    orb = (ROOT / "ui/static/orb_chat.js").read_text(encoding="utf-8")
    assert 'x.classList.add("is-tick")' in orb
