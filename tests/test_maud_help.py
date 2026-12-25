"""Maud's help answers (orb/help.py, 2026-12-16): the cached prompt with every article, the JSON
contract read safely, the Part 1 support line on a handoff, the day's limit and a refusal in plain
words, the broker call (purpose "help", cached system block, no temperature), the engine routes
(/api/help/ask, and /api/agent/ask sending how-the-app-works questions and "other" there, free for
every account), and the eval runner. Offline: FakeLLM or a stubbed broker."""

from __future__ import annotations

import io
import json
import re
import urllib.error

import pytest

import ui.app as app
from llm.base import FakeLLM
from orb import help as H

DASH = re.compile("[\u2013\u2014]")


# ----------------------------------------------------------------------------- the prompt

def test_the_prompt_holds_every_article_and_nothing_that_changes():
    p = H.system_prompt()
    arts = H.articles()
    assert 35 <= len(arts) <= 70                                        # 57 since 2026-12-17
    assert [a["id"] for a in arts] == sorted(a["id"] for a in arts)     # file name order
    for a in arts:
        assert f"[{a['id']}] {a['title']}\n" in p
    assert "_NEEDS_KOFI" not in p and "Facts the KB could not confirm" not in p
    for gone in ("{kb_articles}", "{person_context}", "=====", "Status:", "How the app fills it"):
        assert gone not in p
    assert p.startswith("You are Maud") and '"escalate_reason"' in p
    H.system_prompt.cache_clear()
    H.articles.cache_clear()
    assert H.system_prompt() == p                                       # byte for byte, so it caches
    assert not re.search(r"\b20\d\d-\d\d-\d\dT", p)                     # no timestamps
    # well over the 512 cache minimum; (2026-12-25) with every control Maud can point at (the app
    # map's CONTROLS list, about 4,400 tokens, read from the cache at a tenth of the price)
    assert 8_000 <= H.estimate_tokens() <= 25_000


def test_a_greeting_or_who_are_you_gets_the_standard_welcome():
    """(2026-12-17, Kofi: "i don't think this is a standard customer service welcome message") a
    hello or "who are you" gets the same short line as the small chat's opening, after Annalisa's;
    asked whether it is a bot, Maud still says plainly it is automated, not a person."""
    p = H.system_prompt()
    assert "Hi! I'm Maud, your SponsorJobs\n  assistant. How can I help you today?" in p
    assert "greets you or asks who you are" in p
    assert "the helper in SponsorJobs" not in p and "pass things to a person on the team when you need one" not in p
    assert "automated helper, not a person" in p and "talking to a bot, say so plainly" in p
    assert not DASH.search(p)


def test_the_question_carries_the_person_and_a_few_turns_before_it():
    ctx = H.person_context({"access": "trial", "trial": {"state": "active"}}, "jobs")
    assert ctx == "On the free trial. Page open: Jobs."
    assert H.person_context(None) == "none"
    assert H.person_context({"access": "preview"}).startswith("No plan")
    hist = [{"role": "assistant", "text": "hello"}, {"role": "you", "text": "a"},
            {"role": "assistant", "text": "b"}, {"role": "you", "text": "c"}, {"role": "assistant", "text": "d"}]
    msgs = H.messages_for("  is there   a trial? ", ctx, hist)
    assert msgs[0]["role"] == "user"                                    # never starts with Maud
    assert [m["content"] for m in msgs[:-1]] == ["a", "b", "c", "d"]
    assert msgs[-1] == {"role": "user", "content": "PERSON CONTEXT: On the free trial. Page open: Jobs.\n\n"
                                                    "QUESTION: is there a trial?\n\n" + H.REPLY_AS}


# ----------------------------------------------------------------------------- the answer

def test_parse_reads_the_contract_and_trusts_nothing():
    raw = '```json\n{"message": "Yes \u2014 7 days, no CV needed.", "escalate": false, "escalate_reason": "x", ' \
          '"sources": ["free-trial", "made-up", "free-trial", "[plans-and-prices]"]}\n```'
    got = H.parse_answer(raw)
    assert got["message"] == "Yes, 7 days, no resume needed."
    assert got["sources"] == ["free-trial", "plans-and-prices"]
    assert got["escalate"] is False and got["escalate_reason"] is None
    esc = H.parse_answer('{"message": "A person can help.", "escalate": true, "escalate_reason": "weird"}')
    assert esc["escalate"] is True and esc["escalate_reason"] == "no_answer"
    assert H.parse_answer("Plain words from the model.")["message"] == "Plain words from the model."
    assert H.parse_answer('{"message": ')["message"] == H.FALLBACK_TEXT
    assert H.parse_answer("")["message"] == H.FALLBACK_TEXT


def _llm(script):
    f = FakeLLM()
    f.help_script = script
    return f


def test_a_handoff_is_the_models_words_and_its_summary_never_an_address():
    # (Part 2) the app offers to send it to the team in the chat; no support address is added
    out = H.answer(_llm({"text": json.dumps({"message": "A person on the team can look into this for you.",
                                             "escalate": True, "escalate_reason": "billing",
                                             "summary": "The person was charged twice \u2014 and wants a refund.",
                                             "sources": ["refunds"]}), "model": "claude-haiku-5-5"}),
                   "I want a refund")
    assert out["ok"] and out["escalate"] and out["escalate_reason"] == "billing"
    assert out["message"] == "A person on the team can look into this for you."
    assert "support@" not in out["message"]
    assert out["summary"] == "The person was charged twice, and wants a refund."
    assert out["sources"] == ["refunds"] and out["source_titles"] == [H.titles()["refunds"]]
    assert out["model"] == "claude-haiku-5-5"
    plain = H.answer(_llm(json.dumps({"message": "Yes.", "escalate": False, "summary": "x", "sources": ["free-trial"]})), "trial?")
    assert "support@" not in plain["message"] and plain["summary"] is None
    nosum = H.answer(_llm(json.dumps({"message": "A person can help.", "escalate": True, "escalate_reason": "bug"})), "it crashed")
    assert nosum["escalate"] and nosum["summary"] is None


def test_the_days_limit_a_refusal_and_no_model_say_so_plainly():
    from llm.broker_client import BrokerUnavailable
    out = H.answer(_llm(BrokerUnavailable("x", "help_daily_limit")), "hi there")
    assert out == {**out, "ok": False, "message": H.DAILY_LIMIT_TEXT,
                   "reason": "help_daily_limit"}
    out = H.answer(_llm({"text": "", "stop_reason": "refusal", "model": "claude-haiku-5-5"}), "something")
    assert out["ok"] and out["message"] == H.OFF_TOPIC_TEXT and out["sources"] == [] and not out["escalate"]
    out = H.answer(object(), "is there a free trial?")
    assert not out["ok"] and out["reason"] == "unavailable"
    out = H.answer(_llm(RuntimeError("boom")), "q")
    assert not out["ok"] and out["message"] == H.FALLBACK_TEXT


def test_the_fake_answers_from_the_right_article_offline():
    f = FakeLLM()
    out = H.answer(f, "is there a free trial??")
    assert out["ok"] and out["sources"] == ["free-trial"] and out["model"] == "fake"
    assert f.help_calls == 1 and f.last_help["max_tokens"] == 2000
    assert f.last_help["system"] == H.system_prompt()
    human = H.answer(FakeLLM(), "can I talk to a real person")
    assert human["escalate"] and human["escalate_reason"] == "human_requested"
    off = H.answer(FakeLLM(), "what is the weather in Paris")
    assert off["message"] == H.OFF_TOPIC_TEXT and off["sources"] == []


def test_every_fixed_line_follows_the_copy_rules():
    for t in (H.DAILY_LIMIT_TEXT, H.OFF_TOPIC_TEXT, H.FALLBACK_TEXT, H.EMPTY_TEXT):
        assert not DASH.search(t) and "CV" not in t
    for v in ("anthropic", "claude", "haiku"):
        assert v not in (H.DAILY_LIMIT_TEXT + H.OFF_TOPIC_TEXT + H.FALLBACK_TEXT).lower()


# ----------------------------------------------------------------------------- the broker call

class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_the_broker_call_is_purpose_help_cached_and_without_temperature(monkeypatch):
    from llm.broker_client import BrokerLLM
    sent = []

    def fake_urlopen(req, timeout=0):
        sent.append(json.loads(req.data.decode()))
        return _Resp(json.dumps({"text": '{"message": "Yes."}', "model": "claude-haiku-5-5",
                                 "stop_reason": "end_turn", "help": {"used": 1, "limit": 20, "left": 19}}).encode())
    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    llm = BrokerLLM(broker_url="http://broker.test", auth_token="t")
    out = llm.help_complete("SYSTEM", [{"role": "user", "content": "q"}], max_tokens=800)
    assert out["model"] == "claude-haiku-5-5" and out["text"] == '{"message": "Yes."}'
    body = sent[0]
    assert body["purpose"] == "help" and body["max_tokens"] == 800
    assert body["system"] == [{"type": "text", "text": "SYSTEM", "cache_control": {"type": "ephemeral"}}]
    assert body["messages"] == [{"role": "user", "content": "q"}]
    for k in ("temperature", "top_p", "top_k", "effort"):
        assert k not in body


def test_the_brokers_429_help_daily_limit_reaches_maud_as_its_line(monkeypatch):
    from llm.broker_client import BrokerLLM, BrokerUnavailable
    err = json.dumps({"error": "You have asked 20 help questions today. I can answer more tomorrow.",
                      "reason": "help_daily_limit"}).encode()

    def fake_urlopen(req, timeout=0):
        raise urllib.error.HTTPError(req.full_url, 429, "Too Many", {}, io.BytesIO(err))
    monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
    llm = BrokerLLM(broker_url="http://broker.test", auth_token="t")
    with pytest.raises(BrokerUnavailable) as e:
        llm.help_complete("S", [{"role": "user", "content": "q"}])
    assert e.value.reason == "help_daily_limit"
    out = H.answer(llm, "is there a trial")
    assert out["message"] == H.DAILY_LIMIT_TEXT and out["reason"] == "help_daily_limit"


def test_the_own_key_call_sends_no_temperature_and_caches_the_prompt():
    from llm.anthropic_client import AnthropicLLM
    calls = []

    class Msgs:
        def create(self, **kw):
            calls.append(kw)

            class M:
                content = [type("B", (), {"type": "text", "text": "{}"})()]
                stop_reason = "end_turn"
                usage = None
            return M()
    llm = AnthropicLLM.__new__(AnthropicLLM)
    llm.model = "claude-sonnet-5-5"
    llm._client = type("C", (), {"messages": Msgs()})()
    out = llm.help_complete("SYS", [{"role": "user", "content": "q"}])
    kw = calls[0]
    assert kw["model"] == "claude-haiku-5-5" and out["model"] == "claude-haiku-5-5"
    assert kw["system"] == [{"type": "text", "text": "SYS", "cache_control": {"type": "ephemeral"}}]
    assert kw["output_config"] == {"effort": "low"}
    assert not {"temperature", "top_p", "top_k", "thinking"} & set(kw)


# ----------------------------------------------------------------------------- the engine routes

@pytest.fixture()
def eng(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.delenv("TAILOR_BROKER_URL", raising=False)
    monkeypatch.setattr(app, "_orb_quiet", lambda now: False)
    monkeypatch.setattr(app, "_orb_candidates", lambda now: [])
    fake = FakeLLM()
    monkeypatch.setattr(app, "_make_llm", lambda: fake)
    # a preview account: no plan, no trial (Maud's chat would be refused), help still answers
    monkeypatch.setattr(app, "_access_state", lambda force=False: {"access": "preview", "trial": {"state": "none"}})
    c = app.app.test_client()
    c.fake = fake
    return c


def test_help_ask_answers_with_the_contract(eng):
    r = eng.post("/api/help/ask", json={"question": "is there a free trial??", "page": "jobs"})
    d = r.get_json()
    assert r.status_code == 200 and d["ok"]
    assert set(d) >= {"message", "escalate", "escalate_reason", "sources", "source_titles", "model"}
    assert d["sources"] == ["free-trial"] and d["model"] == "fake" and d["source_titles"] == ["The free trial"]
    user = eng.fake.last_help["messages"][-1]["content"]
    assert user.startswith("PERSON CONTEXT: No plan and no free trial running") and "Page open: Jobs." in user
    assert eng.post("/api/help/ask", json={}).status_code == 400


def test_a_help_question_is_answered_for_every_account_and_not_counted_as_chat(eng):
    from orb.store import OrbStore
    d = eng.post("/api/agent/ask", json={"text": "How do I cancel my plan?", "orb": True}).get_json()
    assert d["kind"] == "agent" and d["mode"] == "help" and d["intent"]["intent"] == "help"
    assert d["sources"] and d["text"] and d["buttons"] == []
    st = OrbStore(app.DB_PATH)
    try:
        assert st.count_events("chat", app._orb_now().replace(year=2000)) == 0
        assert st.count_events("help", app._orb_now().replace(year=2000)) == 1
        assert [t["role"] for t in st.turns()][-2:] == ["you", "assistant"]
    finally:
        st.close()


def test_other_goes_to_help_but_a_request_to_act_keeps_the_plan_prompt(eng):
    d = eng.post("/api/agent/ask", json={"text": "tell me a joke"})
    assert d.status_code == 200 and d.get_json()["mode"] == "help"
    r = eng.post("/api/agent/ask", json={"text": "Find 5 data analytics roles and apply for me"})
    assert r.status_code == 402 and r.get_json()["reason"] == "paid_only"


def test_how_do_you_work_is_a_help_answer_and_keeps_its_suggestions(eng):
    d = eng.post("/api/agent/ask", json={"text": "How do you work?", "orb": True}).get_json()
    assert d["mode"] == "help" and d["intent"]["intent"] == "orb_how"


def test_without_any_model_the_older_answers_stand(eng, monkeypatch):
    from orb import rules
    monkeypatch.setattr(app, "_make_llm", lambda: (_ for _ in ()).throw(RuntimeError("offline")))
    d = eng.post("/api/agent/ask", json={"text": "How do you work?", "orb": True}).get_json()
    assert d["text"] == rules.HOW_TEXT
    d = eng.post("/api/help/ask", json={"question": "is there a trial?"}).get_json()
    assert not d["ok"] and d["reason"] == "unavailable" and d["message"] == H.FALLBACK_TEXT


def test_the_page_shows_no_help_article_line():
    """(2026-12-17, Kofi asked why it was there) The "Help article: ..." line under a help answer is
    gone from both chats: its titles could not be clicked. source_titles stay in the answer's data."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert "msg-src" not in js and "agent.helpFrom" not in js and "/api/agent/ask" in js
    assert "source_titles: r.source_titles" in js       # still carried with the answer, never shown
    core = (root / "ui" / "static" / "orb_chat_core.js").read_text(encoding="utf-8")
    assert "msg-src" not in core and "m.src" not in core
    chat = (root / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
    assert "oc-src" not in chat and "m.src" not in chat
    for css in ("orb_chat.css", "styles.css"):
        text = (root / "ui" / "static" / css).read_text(encoding="utf-8")
        assert ".oc-src" not in text and ".msg-src" not in text, css
    for lang in ("en", "de", "es", "fr", "pt"):
        loc = (root / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8")
        assert "agent.helpFrom" not in loc, lang


# ----------------------------------------------------------------------------- the eval runner

def test_the_eval_runner_writes_rows_grade_reads(monkeypatch, tmp_path):
    from orb.kb_eval import run_eval

    def fake_urlopen(req, timeout=0):
        q = json.loads(req.data.decode())["question"]
        return _Resp(json.dumps({"message": "Answer to " + q, "escalate": False, "sources": ["free-trial"],
                                 "model": "claude-haiku-5-5", "reason": None}).encode())
    seen = []

    class Opener:
        def open(self, req, timeout=0):
            seen.append(dict(req.header_items()))
            return fake_urlopen(req, timeout)
    monkeypatch.setattr(run_eval, "_OPENER", Opener())
    monkeypatch.setattr(run_eval, "_HEADERS", {})
    out = tmp_path / "results.json"
    assert run_eval.main(["--port", "57011", "--only", "q01,q02", "--out", str(out), "--session", "tok"]) == 0
    assert seen[0].get("X-tailor-session") == "tok"
    rows = json.loads(out.read_text())
    assert [r["id"] for r in rows] == ["q01", "q02"]
    assert set(rows[0]) >= {"id", "model", "answer", "escalate", "sources", "latency_ms"}
    assert rows[0]["model"] == "claude-haiku-5-5"


def test_a_reply_with_unescaped_quotes_or_cut_off_is_still_read():
    """(2026-12-17) Other languages quote button names, and the model sometimes leaves those quotes
    unescaped, or a reply stops after "message": the fields are still read in the prompt's order."""
    from orb import help as H
    bad = ('{"message": "Klicke auf "Plan verwalten" im Kontomenü.", "escalate": false, "escalate_reason": null, '
           '"summary": null, "sources": ["cancel-your-plan"], "language": "de"}')
    got = H.parse_answer(bad)
    assert got["parsed"] and got["message"] == 'Klicke auf "Plan verwalten" im Kontomenü.'
    assert got["sources"] == ["cancel-your-plan"] and got["language"] == "de" and got["escalate"] is False
    cut = '{"message": "Ja, 7 Tage kostenlos.", "escalate": false, "escalate_reason": null, "summary": null, "sources": ["free-trial"], "langu'
    got = H.parse_answer(cut)
    assert got["parsed"] and got["message"] == "Ja, 7 Tage kostenlos." and got["sources"] == ["free-trial"]
    assert H.parse_answer('{"message": "no end')["message"] == H.FALLBACK_TEXT
