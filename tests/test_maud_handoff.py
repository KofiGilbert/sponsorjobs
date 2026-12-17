"""Talk to a person through Maud (orb/support.py and the engine's /api/support routes, 2026-12-16,
Part 2 of the Annalisa port): asking for a person is caught without an AI call and gets the offer;
a help answer that hands off gets it too; nothing is sent until "Send to the team"; while the case
is open what the person types goes to the team until "Back to Maud"; team replies, the unread count,
the closing and the rating. The broker is a small in-memory stand-in for worker/src/support.ts."""

from __future__ import annotations

import json
import re

import pytest

import ui.app as app
from llm.base import FakeLLM
from orb import help as H
from orb import support as S

DASH = re.compile("[–—]")


# ----------------------------------------------------------------------------- the detector

@pytest.mark.parametrize("text", [
    "Can I talk to a person?", "talk to a human", "I want to speak with someone", "speak to a real person please",
    "Can I chat with support", "contact support", "How do I contact customer service?", "human", "Agent!",
    "I need a human", "is there a real person I can talk to", "talk to your team", "Connect me with a representative",
    "get me a live agent", "let me talk to somebody",
])
def test_asking_for_a_person_is_caught(text):
    assert S.wants_person(text)


@pytest.mark.parametrize("text", [
    "How does the apply agent work?", "Find 5 data analyst roles", "How do I contact the recruiter?",
    "Can you talk to the hiring manager for me?", "What does Autofill do?", "Is there a free trial?",
    "Tailor my resume for a support engineer role", "people analytics jobs in Chicago", "",
])
def test_other_messages_are_not(text):
    assert not S.wants_person(text)


def test_every_fixed_line_follows_the_copy_rules():
    for t in (S.OFFER_TEXT, S.SENT_TEXT, S.ADDED_TEXT, S.OPEN_TEXT, S.BACK_TEXT, S.NOT_NOW_TEXT, S.LIMIT_TEXT,
              S.FAILED_TEXT, S.CLOSED_TEXT, S.RATED_TEXT, S.SUMMARY_SYSTEM):
        assert not DASH.search(t) and "CV" not in t
    assert S.SENT_TEXT.format(ref="SJ-4821") == \
        "Sent. Your case is SJ-4821. Someone from our team will answer here, usually within a day."


def test_the_summary_comes_from_the_help_model_and_falls_back_to_the_chat():
    lines = S.context_lines([{"role": "you", "text": "my resume PDF is blank"},
                             {"role": "assistant", "text": "Try Download PDF again."},
                             {"role": "you", "text": "still blank, talk to a person"}])
    assert [x["sender"] for x in lines] == ["user", "maud", "user"]
    f = FakeLLM()
    f.help_script = {"text": "The person’s PDF downloads blank — retrying did not help.", "model": "fake"}
    assert S.summarize(f, lines, "human_requested") == "The person’s PDF downloads blank, retrying did not help."
    assert "support team" in f.last_help["system"] and "Person: my resume PDF is blank" in f.last_help["messages"][0]["content"]
    # a first message that only asks for someone: no model call
    g = FakeLLM()
    one = S.context_lines([{"role": "you", "text": "talk to a human"}])
    assert S.summarize(g, one, "human_requested").startswith("The person asked for a person on the team")
    assert getattr(g, "help_calls", 0) == 0
    bad = FakeLLM()
    bad.help_script = RuntimeError("offline")
    assert "still blank" in S.summarize(bad, lines, "bug")


def test_the_summary_is_short_and_only_about_this_request():
    """Live check 2026-12-17: the summary retold every earlier help question in the chat (a text
    wall on the confirm card). It now asks for one or two sentences about this request, sends only
    the last six lines, and is capped."""
    assert "At most 40 words" in S.SUMMARY_SYSTEM and "not part of this request" in S.SUMMARY_SYSTEM
    hist = [{"role": "you" if i % 2 == 0 else "assistant", "text": f"line {i}"} for i in range(12)]
    f = FakeLLM()
    f.help_script = {"text": "x " * 400, "model": "fake"}
    out = S.summarize(f, S.context_lines(hist), "human_requested")
    sent = f.last_help["messages"][0]["content"]
    assert "line 5" not in sent and "line 6" in sent and "line 11" in sent
    assert len(out) <= S.MAX_SUMMARY == 400
    assert len(S.fallback_summary([{"sender": "user", "text": "y" * 2000}])) < 400


def test_merge_follows_the_case_and_asks_for_one_rating():
    st = S.merge(None, {"case": {"ref": "SJ-1000", "status": "waiting"}, "messages": []})
    assert st["ref"] == "SJ-1000" and st["talking"] and S.public(st)["open"]
    st = S.merge(st, {"case": {"ref": "SJ-1000", "status": "answered"},
                      "messages": [{"id": 7, "sender": "team", "text": "Hi", "at": 1}]})
    assert S.unread(st) == 1 and st["last"] == 7
    st = S.merge(st, {"case": {"ref": "SJ-1000", "status": "answered"}, "messages": [{"id": 7, "sender": "team", "text": "Hi"}]})
    assert len(st["thread"]) == 1                                       # never twice
    st["seen"] = 7
    assert S.unread(st) == 0
    st = S.merge(st, {"case": {"ref": "SJ-1000", "status": "closed", "rating": None}, "messages": []})
    assert st["rate"] == "SJ-1000" and not S.public(st)["open"] and not S.public(st)["talking"]
    st["rated"] = ["SJ-1000"]
    assert S.merge(st, {"case": {"ref": "SJ-1000", "status": "closed"}, "messages": []})["rate"] is None
    new = S.merge(st, {"case": {"ref": "SJ-2000", "status": "waiting"}, "messages": []})
    assert new["thread"] == [] and new["last"] == 0 and new["talking"]


# ----------------------------------------------------------------------------- the engine routes

class Broker:
    """worker/src/support.ts in miniature: one account, the routes the engine calls."""

    def __init__(self):
        self.cases, self.msgs, self.sent, self.n = [], [], [], 0
        self.email = "ada@example.com"

    def open(self):
        return next((c for c in reversed(self.cases) if c["status"] != "closed"), None)

    def post(self, path, body):
        self.sent.append((path, body))
        if path == "/support/cases":
            c = self.open()
            if c:
                return 200, {"ok": True, "added": True, "case": c}
            if len(self.cases) >= 3:
                return 429, {"reason": "support_daily_limit"}
            c = {"ref": f"SJ-{4821 + len(self.cases)}", "status": "waiting", "rating": None}
            self.cases.append(c)
            return 200, {"ok": True, "added": False, "case": c}
        if path == "/support/cases/message":
            c = self.open()
            if not c:
                return 404, {"reason": "no_open_case"}
            c["status"] = "waiting"
            return 200, {"ok": True, "case": c, "message": self.add("user", body["text"])}
        if path == "/support/rate":
            self.cases[-1]["rating"] = body["rating"]
            return 200, {"ok": True}
        return 404, None

    def add(self, sender, text):
        self.n += 1
        m = {"id": self.n, "sender": sender, "text": text, "at": 0}
        self.msgs.append(m)
        return m

    def get(self, path):
        if path == "/account/me":
            return 200, {"account_id": "acct_x", "email": self.email}
        if path.startswith("/support/case"):
            since = int(path.split("since=")[1])
            c = self.cases[-1] if self.cases else None
            return 200, {"case": c, "messages": [m for m in self.msgs if m["id"] > since] if c else []}
        return 404, None


@pytest.fixture()
def eng(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.delenv("TAILOR_BROKER_URL", raising=False)
    monkeypatch.setattr(app, "_orb_quiet", lambda now: False)
    monkeypatch.setattr(app, "_orb_candidates", lambda now: [])
    fake = FakeLLM()
    monkeypatch.setattr(app, "_make_llm", lambda: fake)
    monkeypatch.setattr(app, "_access_state", lambda force=False: {"access": "trial", "trial": {"state": "active"}})
    b = Broker()
    monkeypatch.setattr(app, "_broker_post", b.post)
    monkeypatch.setattr(app, "_broker_get", b.get)
    c = app.app.test_client()
    c.fake, c.broker = fake, b
    return c


def ask(eng, text):
    return eng.post("/api/agent/ask", json={"text": text, "orb": True, "page": "home"}).get_json()


def test_asking_for_a_person_shows_the_offer_and_sends_nothing(eng):
    d = ask(eng, "Can I talk to a person?")
    assert d["kind"] == "agent" and d["mode"] == "support" and d["text"] == S.OFFER_TEXT
    o = d["offer"]
    assert o["reason"] == "human_requested" and o["email"] == "ada@example.com" and o["os"]
    assert o["summary"].startswith("The person asked for a person on the team")
    assert o["messages"] == [{"sender": "user", "text": "Can I talk to a person?"}]
    assert getattr(eng.fake, "help_calls", 0) == 0                     # no help answer first
    assert not [p for p, _ in eng.broker.sent if p.startswith("/support")]


def test_a_help_answer_that_hands_off_carries_the_offer_and_the_models_summary(eng):
    eng.fake.help_script = json.dumps({"message": "A person on the team can look into this for you.", "escalate": True,
                                       "escalate_reason": "billing", "summary": "The person was charged twice.",
                                       "sources": ["refunds"]})
    d = ask(eng, "Why was I charged twice?")
    assert d["mode"] == "help" and d["escalate"] and "support@" not in d["text"]
    assert d["offer"]["reason"] == "billing" and d["offer"]["summary"] == "The person was charged twice."
    assert [m["sender"] for m in d["offer"]["messages"]] == ["user", "maud"]
    assert "summary" not in d
    eng.fake.help_script = json.dumps({"message": "Yes.", "escalate": False, "sources": ["free-trial"]})
    assert "offer" not in ask(eng, "Is there a free trial?")


def test_send_makes_the_case_and_typing_then_goes_to_the_team(eng):
    o = ask(eng, "talk to a human")["offer"]
    r = eng.post("/api/support/send", json={**o, "app_version": "0.4.2"}).get_json()
    assert r["ok"] and r["ref"] == "SJ-4821"
    assert r["text"] == "Sent. Your case is SJ-4821. Someone from our team will answer here, usually within a day."
    path, body = [x for x in eng.broker.sent if x[0] == "/support/cases"][0]
    assert body["reason"] == "human_requested" and body["app_version"] == "0.4.2" and body["os"] == S.os_label()
    assert "email" not in body                                         # the broker reads it from the account
    assert r["support"]["open"] and r["support"]["talking"]
    m = eng.post("/api/support/message", json={"text": "My PDF is blank"}).get_json()
    assert m["ok"] and m["message"]["text"] == "My PDF is blank"
    assert m["support"]["thread"][-1]["sender"] == "user" and m["support"]["unread"] == 0
    # asking again with a case open goes back to it, no second case
    again = ask(eng, "talk to a person")
    assert again["text"] == "Your case SJ-4821 is open. What you type now goes to our team." and "offer" not in again
    assert len(eng.broker.cases) == 1


def test_back_to_maud_and_team_replies_raise_the_unread_count(eng):
    eng.post("/api/support/send", json=ask(eng, "contact support")["offer"])
    back = eng.post("/api/support/talk", json={"on": False}).get_json()
    assert not back["support"]["talking"] and back["support"]["open"]
    assert back["text"] == "Back to Maud. Your case SJ-4821 stays open, and team replies still show here."
    eng.broker.cases[0]["status"] = "answered"
    t = eng.broker.add("team", "We are looking at it now.")
    p = eng.get("/api/support/poll").get_json()["support"]
    assert p["unread"] == 1 and p["thread"][-1]["text"] == "We are looking at it now."
    assert eng.get("/api/support/poll").get_json()["support"]["unread"] == 1     # until it is on screen
    assert eng.post("/api/support/seen", json={"id": t["id"]}).get_json()["support"]["unread"] == 0
    assert eng.post("/api/support/talk", json={"on": True}).get_json()["support"]["talking"]


def test_closing_asks_for_one_rating(eng):
    eng.post("/api/support/send", json=ask(eng, "talk to someone")["offer"])
    eng.broker.cases[0]["status"] = "closed"
    p = eng.get("/api/support/poll").get_json()["support"]
    assert p["rate"] == "SJ-4821" and not p["open"]
    assert eng.post("/api/support/rate", json={"ref": "SJ-4821", "rating": 9}).status_code == 400
    r = eng.post("/api/support/rate", json={"ref": "SJ-4821", "rating": 5, "note": "Kind and quick."}).get_json()
    assert r["ok"] and r["text"] == S.RATED_TEXT and r["support"]["rate"] is None
    assert ("/support/rate", {"ref": "SJ-4821", "rating": 5, "note": "Kind and quick."}) in eng.broker.sent
    assert eng.get("/api/support/poll").get_json()["support"]["rate"] is None   # once


def test_a_message_on_a_case_that_closed_meanwhile_goes_back_to_maud(eng):
    eng.post("/api/support/send", json=ask(eng, "human please")["offer"])
    eng.broker.cases[0]["status"] = "closed"
    r = eng.post("/api/support/message", json={"text": "hello?"}).get_json()
    assert not r["ok"] and r["closed"] and not r["support"]["talking"]


def test_the_days_limit_and_an_unreachable_broker_say_so(eng, monkeypatch):
    for i in range(3):
        eng.post("/api/support/send", json={"reason": "bug", "summary": "Broken thing here."})
        eng.broker.cases[-1]["status"] = "closed"
    r = eng.post("/api/support/send", json={"reason": "bug", "summary": "Broken thing here."}).get_json()
    assert not r["ok"] and r["text"] == S.LIMIT_TEXT
    monkeypatch.setattr(app, "_broker_post", lambda p, b: (0, None))
    r = eng.post("/api/support/send", json={"reason": "bug", "summary": "Broken thing here."}).get_json()
    assert not r["ok"] and r["text"] == S.FAILED_TEXT
    monkeypatch.setattr(app, "_broker_get", lambda p: (0, None))
    assert eng.get("/api/support/poll").get_json()["offline"]


def test_the_page_wires_the_card_the_team_line_and_the_polls():
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    for s in ("/api/support/send", "/api/support/message", "/api/support/poll", "/api/support/talk",
              "/api/support/rate", "/api/support/seen", "support-card", "support-team", "support-rate",
              "20000", "5 * 60000"):
        assert s in js, s
    core = (root / "ui" / "static" / "orb_chat_core.js").read_text(encoding="utf-8")
    assert "support-card" in core and "msg-by" in core
    chat = (root / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
    assert "ocTeam" in chat and "oc-card" in chat and "oc-by" in chat and "oc-rate" in chat
    page = (root / "ui" / "templates" / "orb.html").read_text(encoding="utf-8")
    assert 'class="oc-team"' in page and 'id="ocTeamBack"' in page
    for loc in ("en", "de", "es", "fr", "pt"):
        data = json.loads((root / "ui" / "static" / "locales" / f"{loc}.json").read_text(encoding="utf-8"))
        flat = json.dumps(data)
        assert "support.send" in flat and "support.team" in flat, loc


def test_an_open_case_shows_in_the_small_chat_after_a_restart():
    """Live check 2026-12-17: after a restart the small chat had no conversation yet, so it hid the
    "Talking with our team" line and said Ask anything, while what was typed still went to the team.
    Only a resume conversation keeps its own line and words."""
    js = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8") if "ROOT" in globals() else \
        __import__("pathlib").Path(__file__).resolve().parents[1].joinpath("ui", "static", "app.js").read_text(encoding="utf-8")
    assert 'team: convo !== "resume" && supportTalking()' in js
    assert 'ask: convo !== "resume" && supportTalking()' in js
    assert 'convo === "assistant" && supportTalking()' not in js


def test_the_days_limit_offers_a_person_with_no_ai_spent(eng, monkeypatch):
    """(2026-12-17) After the day's 20 help questions, Maud says so and offers a person on the team.
    The summary is the person's own question: no model is asked for it."""
    from llm.broker_client import BrokerUnavailable
    calls = []

    def limited(*a, **k):
        calls.append(1)
        raise BrokerUnavailable("over", "help_daily_limit")
    monkeypatch.setattr(eng.fake, "help_complete", limited, raising=False)
    d = ask(eng, "How do I export my resume as a PDF?")
    assert d["mode"] == "help" and d["text"] == H.DAILY_LIMIT_TEXT and "a person on the team can help you now" in d["text"]
    o = d["offer"]
    assert o["reason"] == "human_requested"
    assert o["summary"] == 'The person used all 20 help questions for today and still needs help. Their last question: "How do I export my resume as a PDF?"'
    assert len(calls) == 1                                       # the help question only, never a summary call
    assert not [p for p, _ in eng.broker.sent if p.startswith("/support")]   # nothing sent until Send
