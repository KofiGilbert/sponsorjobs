""""Add to your resume" (2026-12-16, Kofi approved): Maud's questions after a build kept as ONE
state per resume in the engine (WebIntake.asks, st.asks).

After a build Maud asks what only the person can answer: the job's skills they may have used (the
keyword chips) and the projects offer (Build 2 projects). The resume page's panel, Maud's bubble,
the Apply check and the chat all read st.asks, so an answer in any one of them answers it
everywhere, and it survives a reload (the kept session row). The JS rules are in
tests/js/test_asks.js. FakeLLM only; everyone here is made up.
"""

from __future__ import annotations

import pytest

from agent import resume_chat as rc
from conftest import requires_latex
from intake.memory import ConversationMemory
from ui import builder_sessions as BS
from ui.records import CVRecords
from ui.session import WebIntake

JD = ("Data Scientist. Required skills: SQL, Python, machine learning, TensorFlow, "
      "PyTorch, dashboards, forecasting.")
SKELETON = (
    "I'm Kwame Asante, kwame@example.com. B.S. in Statistics at University of Ghana, "
    "graduated June 2019. Data Analyst at BlackOrigin in Accra, Ghana since Feb 2021, where I analyzed "
    "survey datasets for trends. Analyst at Stanbic Bank in Accra, Ghana from Jan 2018 to Dec 2020. "
    "Skills: SQL, Python, Tableau. No github, no blog, no linkedin. No address. Skip courses. No projects."
)
EXTRAS = "Outside work I volunteer coaching a youth team, and I enjoy chess and hiking."


@pytest.fixture(autouse=True)
def _flag(monkeypatch):
    monkeypatch.setenv(rc.FLAG, "1")


def _s(template_source, fake_llm, workdir):
    s = WebIntake(JD, template_source, fake_llm, ConversationMemory(":memory:"),
                  CVRecords(":memory:"), workdir, jobname="cv", palace_dir=workdir / "p")
    s.github_status = lambda: {"connected": False, "login": ""}
    s.github_token = lambda: ""
    return s


class _Built:          # stands in for an assembled page: asks only need one to exist
    profile_used: dict = {}


def _asked(s, terms=("VS Code", "Bitbucket", "UAT"), build_two=True):
    """A build ended with the chips card and (optionally) the Build 2 projects offer."""
    s.assembled = _Built()
    s.company = "Harbor Bank"
    cards = []
    if build_two:
        tok = "tok-build"
        s.action_tokens[tok] = {"kind": "build_two", "used": False, "at": 0}
        card = {"type": "buttons", "offer": s.PROJECT_OFFER,
                "buttons": [{"label": "Build 2 projects", "token": tok, "choice": "build_two"},
                            {"label": "No thanks", "token": tok, "choice": "decline"}]}
        s.history.append({"role": "agent", "content": "None of your 9 public repos shows planning tools "
                          "or systems analysis. I can build two small projects for this role.", "card": card})
        cards.append(card)
    chips = {"type": "keyword_chips", "terms": list(terms)} if terms else None
    if chips:
        cards.append(chips)
    s._project_gaps = lambda: ["planning tools", "systems analysis"]
    s._asks_note(chips, cards)
    return s


def _plain_state(s, monkeypatch):
    monkeypatch.setattr(s, "_persist", lambda: None)
    monkeypatch.setattr(s, "_state", lambda msgs=None, extra=None, cards=None: {
        "phase": "review", "messages": list(msgs or []), "cards": list(cards or []), "asks": s.asks_dict()})


def _states(a):
    return {x["term"]: x["state"] for x in a["skills"]}


def test_a_build_keeps_its_questions_with_the_words_each_place_shows(template_source, fake_llm, workdir):
    s = _asked(_s(template_source, fake_llm, workdir))
    a = s.asks_dict()
    assert _states(a) == {"VS Code": "open", "Bitbucket": "open", "UAT": "open"}
    p = a["project"]
    assert p["state"] == "open" and p["label"] == "Build 2 projects" and p["choice"] == "build_two"
    # the panel asks it as a question; the Apply check names what the projects would show
    assert p["text"] == ("None of your 9 public repos shows planning tools or systems analysis. "
                         "Build two small projects for this role?")
    assert p["ask"] == "Build two small projects that show planning tools or systems analysis?"
    assert a["company"] == "Harbor Bank"
    assert not (a["panel_closed"] or a["check_shown"] or a["bubble_off"])
    for words in (p["text"], p["ask"]):
        assert "—" not in words and "–" not in words and "CV" not in words


def test_no_questions_no_page_means_nothing_to_show(template_source, fake_llm, workdir):
    s = _s(template_source, fake_llm, workdir)
    assert s.asks_dict() is None
    s = _asked(_s(template_source, fake_llm, workdir), terms=(), build_two=False)
    assert s.asks_dict() is None and s.asks == {}


def test_a_skill_added_in_any_place_is_added_everywhere(template_source, fake_llm, workdir):
    s = _asked(_s(template_source, fake_llm, workdir))
    # the chat chip, the panel, the bubble and the Apply check all use the keyword ADD route,
    # which records the term in keyword_actions: that is the one fact every place reads
    s.keyword_actions.append({"term": "vs code", "kind": "skill", "label": "Tools"})
    assert _states(s.asks_dict())["VS Code"] == "added"
    assert s.asks_dict()["skills"][0]["term"] == "VS Code"           # the job's own wording kept


def test_none_of_these_declines_only_what_is_still_open(template_source, fake_llm, workdir):
    s = _asked(_s(template_source, fake_llm, workdir))
    s.keyword_actions.append({"term": "Bitbucket", "kind": "skill", "label": "Tools"})
    r = s.asks_act("skills_done")
    assert r["ok"] and _states(r["asks"]) == {"VS Code": "declined", "Bitbucket": "added", "UAT": "declined"}
    assert r["asks"]["project"]["state"] == "open"                  # the other question still waits


def test_no_thanks_answers_the_projects_offer_and_the_chat_card(template_source, fake_llm, workdir, monkeypatch):
    s = _asked(_s(template_source, fake_llm, workdir))
    _plain_state(s, monkeypatch)
    st = s.apply_action("tok-build", "decline")
    assert st["action_ok"] and st["declined"]
    assert st["asks"]["project"]["state"] == "declined"
    card = next(t["card"] for t in s.history if (t.get("card") or {}).get("offer") == s.PROJECT_OFFER)
    assert card["used"] and card["declined"]
    # the token is spent: Build 2 projects from any other place now changes nothing
    again = s.apply_action("tok-build", "build_two")
    assert again["action_ok"] is False


def test_build_two_from_the_panel_marks_the_offer_done(template_source, fake_llm, workdir, monkeypatch):
    s = _asked(_s(template_source, fake_llm, workdir))
    s.start_build = lambda idea, cv: {"id": "p1", "title": idea["title"]}
    s.ideas_for = lambda: {"ok": True, "ideas": [{"title": "Planning Board"}, {"title": "Systems Map"}]}
    monkeypatch.setattr(s, "_ideas", lambda: s.ideas_for())
    _plain_state(s, monkeypatch)
    st = s.apply_action("tok-build", "build_two")
    assert st["action_ok"] and st["asks"]["project"]["state"] == "done"


def test_the_apply_check_the_panel_x_and_not_now_are_remembered(template_source, fake_llm, workdir):
    s = _asked(_s(template_source, fake_llm, workdir))
    assert s.asks_act("check_seen")["asks"]["check_shown"] is True
    assert s.asks_act("panel_close")["asks"]["panel_closed"] is True
    assert s.asks_act("bubble_off")["asks"]["bubble_off"] is True
    # closing a place is not an answer: the questions are still open for the chat and the others
    assert set(_states(s.asks_dict()).values()) == {"open"}
    assert s.asks_act("nonsense")["ok"] is False


def test_the_auto_fills_own_swap_note_is_not_a_question(template_source, fake_llm, workdir):
    s = _s(template_source, fake_llm, workdir)
    s.assembled = _Built()
    s.action_tokens["tok-auto"] = {"kind": "swap_auto", "used": False}
    card = {"type": "buttons", "offer": s.PROJECT_OFFER,
            "buttons": [{"label": "Swap", "token": "tok-auto", "choice": "swap"}]}
    s._asks_note(None, [card])
    assert s.asks_dict() is None


def test_the_questions_and_their_answers_survive_a_reload(template_source, fake_llm, workdir):
    s = _asked(_s(template_source, fake_llm, workdir))
    s.asks_act("check_seen")
    data = BS.dump(s)
    assert data["asks"]["terms"] == ["VS Code", "Bitbucket", "UAT"] and data["asks"]["check_shown"]
    back = BS.restore(data, template_source=template_source, llm=fake_llm, memory=ConversationMemory(":memory:"),
                      records=CVRecords(":memory:"), workdir=workdir)
    assert back.asks == s.asks


def test_a_second_build_keeps_the_answers_and_adds_new_terms(template_source, fake_llm, workdir):
    s = _asked(_s(template_source, fake_llm, workdir))
    s.asks_act("bubble_off")
    s._asks_note({"type": "keyword_chips", "terms": ["UAT", "Jira Align"]}, [])
    a = s.asks_dict()
    assert [x["term"] for x in a["skills"]] == ["VS Code", "Bitbucket", "UAT", "Jira Align"]
    assert a["bubble_off"] and a["project"]["state"] == "open"


@pytest.mark.usefixtures("apply_agent_on")
@requires_latex
def test_a_real_build_carries_its_questions_in_every_state(template_source, fake_llm, workdir):
    s = _s(template_source, fake_llm, workdir)
    s.start()
    s.submit(SKELETON)
    st = s.submit(EXTRAS)
    assert st["phase"] == "review" and s.assembled is not None
    chips = next((c for t in s.history for c in [t.get("card")] + list(t.get("cards") or [])
                  if (c or {}).get("type") == "keyword_chips"), None)
    assert chips, "the build asked for the job's skills in the chat"
    a = st["asks"]
    assert [x["term"] for x in a["skills"]] == chips["terms"]
    assert {x["state"] for x in a["skills"]} == {"open"}
    # the keyword ADD (what every chip calls) answers it in the state it returns
    term = chips["terms"][0]
    after = s.keyword_add(term)
    assert after["ok"], after.get("reason")
    assert _states(after["asks"])[term] == "added"


def test_the_route_answers_without_a_session():
    import ui.app as app
    app.app.config["TESTING"] = True
    saved = app._SESSION.get("s")
    app._SESSION["s"] = None
    try:
        r = app.app.test_client().post("/api/session/asks", json={"op": "bubble_off"})
        assert r.status_code == 200 and r.get_json() == {"ok": False, "asks": None}
    finally:
        app._SESSION["s"] = saved
