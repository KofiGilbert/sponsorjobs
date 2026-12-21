"""Talk to a person through Maud (orb/support.py and the engine's /api/support routes, 2026-12-16,
Part 2 of the Annalisa port; 2026-12-17 "Connect me to an agent"): asking for a person is caught
without an AI call and gets the one button; a help answer that hands off gets it too, and so does
the day's help limit; its click asks for the request, and the request is the case (no AI spent,
the summary is the person's own words); "with you shortly" only when someone on the team is in the
admin; while the case is open what the person types goes to the team until "Back to Maud"; team
replies, the unread count, the closing and the rating. The broker is a small in-memory stand-in for
worker/src/support.ts."""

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
    for t in (S.PERSON_TEXT, S.ASK_TEXT, S.SENT_ONLINE_TEXT, S.SENT_AWAY_TEXT, S.ADDED_TEXT, S.OPEN_TEXT, S.BACK_TEXT,
              S.SHORT_TEXT, S.LIMIT_TEXT, S.FAILED_TEXT, S.CLOSED_TEXT, S.RATED_TEXT):
        assert not DASH.search(t) and "CV" not in t and "!" not in t
    assert set(S.LINES.values()) <= {S.PERSON_TEXT, S.ASK_TEXT, S.SENT_ONLINE_TEXT, S.SENT_AWAY_TEXT, S.ADDED_TEXT,
                                     S.OPEN_TEXT, S.BACK_TEXT, S.SHORT_TEXT, S.LIMIT_TEXT}
    assert S.ASK_TEXT == "Write your request below and press Send."
    assert S.SENT_ONLINE_TEXT.format(ref="SJ-1234") == \
        "Thanks. Your request is with our team (case SJ-1234). An agent will be with you shortly, right here."
    assert S.SENT_AWAY_TEXT.format(ref="SJ-1234") == ("Thanks. Your request is with our team (case SJ-1234). Everyone is "
                                                      "away right now, so an agent will answer you here, usually within a day.")
    assert S.OPEN_TEXT.format(ref="SJ-1234") == "Your case SJ-1234 is open. Write here and the team will see it."
    # the broker never e-mails the person (worker/src/support.ts): no line promises an e-mail
    assert not [t for t in S.LINES.values() if "e-mail you" in t.lower() or "email you" in t.lower()]


def test_no_summary_is_written_by_a_model():
    """(2026-12-17) The case's summary is the person's own request: the AI summary is gone."""
    for gone in ("summarize", "fallback_summary", "limit_summary", "not_helpful_summary", "SUMMARY_SYSTEM", "offer"):
        assert not hasattr(S, gone), gone
    assert S.request_summary("  my PDF   is blank.\n\n\n\nIt was fine  yesterday.  ") == "my PDF is blank.\n\nIt was fine yesterday."
    assert len(S.request_summary("x" * 5000)) == S.MAX_SUMMARY == 1200


def test_waiting_on_a_request_ends_with_a_case_or_after_an_hour():
    st = {**S.empty_state(), "asking": {"reason": "billing", "at": 1000.0}}
    assert S.asking(st, 1000.0 + 60) == "billing" and S.public(st, 1060.0)["asking"]
    assert S.asking(st, 1000.0 + S.ASK_KEEP_SECONDS + 1) is None
    assert S.asking({**st, "asking": {"reason": "gambling", "at": 1000.0}}, 1001.0) is None
    opened = {**st, "ref": "SJ-1000", "status": "waiting"}
    assert S.asking(opened, 1001.0) is None and not S.public(opened, 1001.0)["asking"]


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
        self.online = False                    # someone on the team opened the admin in the last 10 minutes

    def open(self):
        return next((c for c in reversed(self.cases) if c["status"] != "closed"), None)

    def post(self, path, body):
        self.sent.append((path, body))
        if path == "/support/cases":
            c = self.open()
            if c:
                return 200, {"ok": True, "added": True, "case": c, "team_online": self.online}
            if len(self.cases) >= 3:
                return 429, {"reason": "support_daily_limit"}
            c = {"ref": f"SJ-{4821 + len(self.cases)}", "status": "waiting", "rating": None}
            self.cases.append(c)
            return 200, {"ok": True, "added": False, "case": c, "team_online": self.online}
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


def connect(eng, reason="human_requested"):
    return eng.post("/api/support/connect", json={"reason": reason}).get_json()


def request(eng, text, version="0.4.2"):
    return eng.post("/api/support/send", json={"request": text, "app_version": version})


def cases_sent(eng):
    return [b for p, b in eng.broker.sent if p == "/support/cases"]


def test_asking_for_a_person_shows_the_button_and_sends_nothing(eng):
    d = ask(eng, "Can I talk to a person?")
    assert d["kind"] == "agent" and d["mode"] == "support" and d["text"] == S.PERSON_TEXT and d["line"] == "person"
    assert d["handoff"] == {"reason": "human_requested"} and "offer" not in d
    assert getattr(eng.fake, "help_calls", 0) == 0                     # no help answer first, no AI at all
    assert not [p for p, _ in eng.broker.sent if p.startswith("/support")]


def test_a_help_answer_that_hands_off_carries_the_button_never_the_models_summary(eng):
    eng.fake.help_script = json.dumps({"message": "A person on the team can look into this for you.", "escalate": True,
                                       "escalate_reason": "billing", "summary": "The person was charged twice.",
                                       "sources": ["refunds"]})
    d = ask(eng, "Why was I charged twice?")
    assert d["mode"] == "help" and d["escalate"] and "support@" not in d["text"]
    assert d["handoff"] == {"reason": "billing"} and "summary" not in d and "offer" not in d
    eng.fake.help_script = json.dumps({"message": "Yes.", "escalate": False, "sources": ["free-trial"]})
    assert "handoff" not in ask(eng, "Is there a free trial?")


def test_the_click_asks_for_the_request_and_the_request_is_the_case(eng):
    ask(eng, "Why was I charged twice?")
    calls = getattr(eng.fake, "help_calls", 0)
    c = connect(eng, "billing")
    assert c["ok"] and c["text"] == S.ASK_TEXT and c["line"] == "ask"
    assert c["support"]["asking"] and not c["support"]["talking"] and not c["support"]["open"]
    assert not cases_sent(eng)                                          # the click sends nothing
    r = request(eng, "  I was charged   twice for Standard this month. ").get_json()
    assert r["ok"] and r["ref"] == "SJ-4821" and r["line"] == "sent_away" and r["team_online"] is False
    assert r["text"] == S.SENT_AWAY_TEXT.format(ref="SJ-4821")
    body = cases_sent(eng)[0]
    assert body["reason"] == "billing" and body["summary"] == "I was charged twice for Standard this month."
    assert body["app_version"] == "0.4.2" and body["os"] == S.os_label() and "email" not in body   # the broker reads it
    assert body["messages"][0] == {"sender": "user", "text": "Why was I charged twice?"}
    assert getattr(eng.fake, "help_calls", 0) == calls                 # no AI spent on the way
    assert r["support"]["open"] and r["support"]["talking"] and not r["support"]["asking"]
    m = eng.post("/api/support/message", json={"text": "My PDF is blank"}).get_json()
    assert m["ok"] and m["message"]["text"] == "My PDF is blank"
    assert m["support"]["thread"][-1]["sender"] == "user" and m["support"]["unread"] == 0


def test_with_the_team_in_the_admin_an_agent_will_be_with_you_shortly(eng):
    eng.broker.online = True
    connect(eng)
    r = request(eng, "My resume PDF downloads blank.").get_json()
    assert r["line"] == "sent_online" and r["team_online"] is True
    assert r["text"] == "Thanks. Your request is with our team (case SJ-4821). An agent will be with you shortly, right here."


def test_with_a_case_open_the_button_goes_back_to_it(eng):
    connect(eng)
    request(eng, "My resume PDF downloads blank.")
    eng.post("/api/support/talk", json={"on": False})
    c = connect(eng, "no_answer")
    assert c["text"] == "Your case SJ-4821 is open. Write here and the team will see it." and c["line"] == "open"
    assert c["ref"] == "SJ-4821" and c["support"]["talking"] and not c["support"]["asking"]
    again = ask(eng, "talk to a person")
    assert again["line"] == "open" and "handoff" not in again
    assert len(eng.broker.cases) == 1 and len(cases_sent(eng)) == 1


def test_cancel_and_a_too_short_request(eng):
    connect(eng)
    bad = request(eng, "hi")
    assert bad.status_code == 400 and bad.get_json()["line"] == "short" and bad.get_json()["support"]["asking"]
    out = eng.post("/api/support/connect", json={"cancel": True}).get_json()
    assert out["ok"] and not out["support"]["asking"]
    assert not cases_sent(eng)


def test_back_to_maud_and_team_replies_raise_the_unread_count(eng):
    connect(eng)
    request(eng, "Please help with my account.")
    back = eng.post("/api/support/talk", json={"on": False}).get_json()
    assert not back["support"]["talking"] and back["support"]["open"]
    assert back["text"] == "Back to Maud. Your case SJ-4821 stays open, and team replies still show here."
    assert back["line"] == "back" and back["ref"] == "SJ-4821"
    eng.broker.cases[0]["status"] = "answered"
    t = eng.broker.add("team", "We are looking at it now.")
    p = eng.get("/api/support/poll").get_json()["support"]
    assert p["unread"] == 1 and p["thread"][-1]["text"] == "We are looking at it now."
    assert eng.get("/api/support/poll").get_json()["support"]["unread"] == 1     # until it is on screen
    assert eng.post("/api/support/seen", json={"id": t["id"]}).get_json()["support"]["unread"] == 0
    assert eng.post("/api/support/talk", json={"on": True}).get_json()["support"]["talking"]


def test_closing_asks_for_one_rating(eng):
    connect(eng)
    request(eng, "Please help with my account.")
    eng.broker.cases[0]["status"] = "closed"
    p = eng.get("/api/support/poll").get_json()["support"]
    assert p["rate"] == "SJ-4821" and not p["open"]
    assert eng.post("/api/support/rate", json={"ref": "SJ-4821", "rating": 9}).status_code == 400
    r = eng.post("/api/support/rate", json={"ref": "SJ-4821", "rating": 5, "note": "Kind and quick."}).get_json()
    assert r["ok"] and r["text"] == S.RATED_TEXT and r["support"]["rate"] is None
    assert ("/support/rate", {"ref": "SJ-4821", "rating": 5, "note": "Kind and quick."}) in eng.broker.sent
    assert eng.get("/api/support/poll").get_json()["support"]["rate"] is None   # once


def test_a_message_on_a_case_that_closed_meanwhile_goes_back_to_maud(eng):
    connect(eng)
    request(eng, "Please help with my account.")
    eng.broker.cases[0]["status"] = "closed"
    r = eng.post("/api/support/message", json={"text": "hello?"}).get_json()
    assert not r["ok"] and r["closed"] and not r["support"]["talking"]


def test_the_days_limit_and_an_unreachable_broker_say_so(eng, monkeypatch):
    for i in range(3):
        connect(eng)
        request(eng, "Broken thing here.")
        eng.broker.cases[-1]["status"] = "closed"
        eng.get("/api/support/poll")
    connect(eng)
    r = request(eng, "Broken thing here.").get_json()
    assert not r["ok"] and r["text"] == S.LIMIT_TEXT and r["line"] == "limit"
    assert not r["support"]["asking"]                                   # typing goes to Maud again
    connect(eng)
    monkeypatch.setattr(app, "_broker_post", lambda p, b: (0, None))
    r = request(eng, "Broken thing here.").get_json()
    assert not r["ok"] and r["text"] == S.FAILED_TEXT and r["support"]["asking"]   # they can press Send again
    monkeypatch.setattr(app, "_broker_get", lambda p: (0, None))
    assert eng.get("/api/support/poll").get_json()["offline"]


def test_the_page_wires_the_button_the_team_line_and_the_polls():
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    for s_ in ("/api/support/connect", "/api/support/send", "/api/support/message", "/api/support/poll", "/api/support/talk",
               "/api/support/rate", "/api/support/seen", "support-team", "support-rate", "sc-connect", "sc-cancel",
               'supT("support.connect", "Connect me to an agent")', 'supT("support.requestPh", "Write your request")',
               'OT("support.requestPh", "Write your request")', "supportRequest(val)", "r.handoff", "20000", "5 * 60000"):
        assert s_ in js, s_
    for gone in ("support-card", "/api/support/offer", "supportCard(", "help.askPerson"):
        assert gone not in js, gone
    core = (root / "ui" / "static" / "orb_chat_core.js").read_text(encoding="utf-8")
    assert "support-card" not in core and "msg-by" in core and "btn-link" in core
    chat = (root / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
    assert "ocTeam" in chat and "is-link" in chat and "oc-by" in chat and "oc-rate" in chat and "cardEl" not in chat
    page = (root / "ui" / "templates" / "orb.html").read_text(encoding="utf-8")
    assert 'class="oc-team"' in page and 'id="ocTeamBack"' in page
    keys = ["support.connect", "support.requestPh", "support.cancel", "support.cancelled", "support.team"] + \
        [f"support.line.{k}" for k in S.LINES]
    en = json.loads((root / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    for k, t in S.LINES.items():
        assert en[f"support.line.{k}"] == t, k                          # the page's English is the engine's
    for loc in ("en", "de", "es", "fr", "pt"):
        data = json.loads((root / "ui" / "static" / "locales" / f"{loc}.json").read_text(encoding="utf-8"))
        for k in keys:
            assert str(data.get(k, "")).strip(), (loc, k)
            assert not DASH.search(data[k]) and "!" not in data[k], (loc, k)
            assert ("{ref}" in data[k]) == ("{ref}" in en[k]), (loc, k)
        assert "support.title" not in data and "support.send" not in data and "help.askPerson" not in data, loc


def test_an_open_case_shows_in_the_small_chat_after_a_restart():
    """Live check 2026-12-17: after a restart the small chat had no conversation yet, so it hid the
    "Talking with our team" line and said Ask anything, while what was typed still went to the team.
    Only a resume conversation keeps its own line and words."""
    js = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8") if "ROOT" in globals() else \
        __import__("pathlib").Path(__file__).resolve().parents[1].joinpath("ui", "static", "app.js").read_text(encoding="utf-8")
    # ((2026-12-17) help mode brings the case into a resume's chat too: tests/test_help_in_app.py)
    assert 'const sup = convo !== "resume" || help;' in js
    assert 'team: sup && supportTalking()' in js
    assert 'ask: sup && supportTalking()' in js
    assert 'convo === "assistant" && supportTalking()' not in js


def test_the_days_limit_offers_the_button_with_no_ai_spent(eng, monkeypatch):
    """(2026-12-17) After the day's 20 help questions, Maud says so and offers "Connect me to an
    agent". The click and the request spend no help question and no AI."""
    from llm.broker_client import BrokerUnavailable
    calls = []

    def limited(*a, **k):
        calls.append(1)
        raise BrokerUnavailable("over", "help_daily_limit")
    monkeypatch.setattr(eng.fake, "help_complete", limited, raising=False)
    d = ask(eng, "How do I export my resume as a PDF?")
    assert d["mode"] == "help" and d["text"] == H.DAILY_LIMIT_TEXT and d["help_fixed"] == "daily_limit"
    # (2026-12-21) the line never names a count or a limit
    assert H.DAILY_LIMIT_TEXT == "Let me bring in someone from our team so you get the right answer."
    assert not any(ch.isdigit() for ch in H.DAILY_LIMIT_TEXT + S.LIMIT_TEXT)
    assert d["handoff"] == {"reason": "human_requested"}
    assert not [p for p, _ in eng.broker.sent if p.startswith("/support")]   # nothing sent until the request
    connect(eng, d["handoff"]["reason"])
    r = request(eng, "I need my resume as a PDF today for an application.").get_json()
    assert r["ok"] and cases_sent(eng)[0]["summary"] == "I need my resume as a PDF today for an application."
    assert len(calls) == 1                                       # the help question only, never anything after


# (2026-12-17) Nothing leaves without a click: the page shows exactly what a case sends first.
def test_the_preview_shows_exactly_what_send_sends_and_sends_nothing(eng):
    ask(eng, "How do I tailor my resume?")
    connect(eng)
    pv = eng.post("/api/support/preview", json={"request": "My resume will not save", "app_version": "0.4.2"}).get_json()
    assert pv["ok"] and not cases_sent(eng)                              # a preview sends nothing
    assert request(eng, "My resume will not save").get_json()["ok"]
    assert cases_sent(eng)[-1] == pv["send"]                             # what was shown is what went


def test_the_person_can_send_without_the_chat_lines(eng):
    ask(eng, "How do I tailor my resume?")
    connect(eng)
    pv = eng.post("/api/support/preview", json={"request": "Billing question", "chat": False}).get_json()
    assert pv["send"]["messages"] == []
    eng.post("/api/support/send", json={"request": "Billing question", "chat": False})
    assert cases_sent(eng)[-1]["messages"] == []


def test_the_page_previews_before_it_sends():
    from pathlib import Path
    js = (Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    start = js.index("async function supportRequest(")
    body = js[start:js.index("function supportPreview(", start)]
    assert "/api/support/preview" in body and "/api/support/send" not in body
