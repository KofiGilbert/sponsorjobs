"""Maud Part 3 (2026-12-17): "Was this helpful?" under a help answer, the questions Maud could not
answer reported to the team, and answers in the person's language (after Annalisa).

The engine side: orb/help.py (the "language" field, the CV rule in English only, the app's own words
for another language, which answers are rateable, the fixed lines named for the page), orb/support.py
(the summary after "Not helpful"), and ui/app.py (/api/help/feedback forwarding to the broker, one
pick per answer kept across a restart, the no-click no_answer report, /api/support/offer). The page
side is checked by its wiring here and by tests/js/test_orb_chat.js. Offline: FakeLLM and a stub broker."""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest

import ui.app as app
from llm.base import FakeLLM
from orb import help as H
from orb import support as S

ROOT = Path(__file__).resolve().parents[1]
DASH = re.compile("[–—]")


# ----------------------------------------------------------------------------- the answer's language

def test_parse_reads_the_language_and_keeps_cv_outside_english():
    fr = H.parse_answer('{"message": "Ajoutez votre CV — puis cliquez sur Envoyer.", "escalate": false, '
                        '"sources": ["free-trial"], "language": "FR"}')
    assert fr["language"] == "fr"
    assert fr["message"] == "Ajoutez votre CV, puis cliquez sur Envoyer."          # dashes always go, the CV stays
    en = H.parse_answer('{"message": "Upload your CV — then a résumé.", "escalate": false, '
                        '"sources": [], "language": "en"}')
    assert en["language"] == "en" and en["message"] == "Upload your resume, then a resume."
    none = H.parse_answer('{"message": "Upload your CVs.", "escalate": false, "sources": []}')
    assert none["language"] is None and none["message"] == "Upload your resumes."   # no language said: English rules
    assert H.parse_answer('{"message": "Hola.", "language": "spanish"}')["language"] is None
    assert H.parse_answer("not json {")["language"] is None
    # the team's summary is English whatever the person wrote in
    esc = H.parse_answer('{"message": "Une personne peut aider.", "escalate": true, "escalate_reason": "billing", '
                         '"summary": "The person wants their CV back.", "language": "fr"}')
    assert esc["summary"] == "The person wants their resume back." and esc["message"] == "Une personne peut aider."
    assert H.clean_text("A CV – here", "de") == "A CV, here"


def test_the_prompt_asks_for_the_language_and_stays_the_same():
    p = H.system_prompt()
    for needle in ("Reply in the language the person writes in", "APP WORDS", '"language"', "ISO 639-1"):
        assert needle in p
    assert not DASH.search((ROOT / "orb" / "help_prompt.md").read_text(encoding="utf-8"))
    H.system_prompt.cache_clear()
    assert H.system_prompt() == p                                       # byte for byte, still cached


# ----------------------------------------------------------------------------- the app's own words

def test_the_glossary_maps_the_apps_words_the_articles_use():
    de = dict(H.glossary("de"))
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    loc = json.loads((ROOT / "ui" / "static" / "locales" / "de.json").read_text(encoding="utf-8"))
    kb = "\n".join(a["title"] + "\n" + a["body"] for a in H.articles())
    assert de["Manage plan"] == loc[next(k for k, v in en.items() if v == "Manage plan")]
    assert len(de) > 50
    for e, t in de.items():
        assert len(e) >= H.GLOSSARY_MIN and e in kb and t and t != e, (e, t)
        assert e[0].isupper() and len(e.split()) <= H.GLOSSARY_MAX_WORDS and not re.search(r"[{}<>]", e + t)
    assert "OK" not in de and "No" not in de                            # under 3 characters
    assert H.glossary("en") == () and H.glossary("xx") == () and H.glossary_line("en") == ""
    assert H.glossary("de") is H.glossary("de")                         # built once a language
    line = H.glossary_line("es")
    assert line.startswith("APP WORDS (English = Spanish): ") and "Manage plan = " in line


def test_the_app_language_rides_in_the_question_never_in_the_cached_prompt():
    ctx = H.person_context({"access": "trial", "trial": {"state": "active"}}, "jobs", "de")
    assert ctx == "On the free trial. Page open: jobs. App language: German."
    assert H.person_context(None, "", "en") == "App language: English."
    assert H.person_context(None, "", "klingon") == "none"
    de = H.messages_for("Wie kündige ich?", ctx, None, "de")[-1]["content"]
    assert de.startswith("PERSON CONTEXT: On the free trial.") and "\n\nAPP WORDS (English = German): " in de
    assert de.endswith("\n\nQUESTION: Wie kündige ich?") and "Manage plan = Plan verwalten" in de
    en = H.messages_for("How do I cancel?", "none", None, "en")[-1]["content"]
    assert en == "PERSON CONTEXT: none\n\nQUESTION: How do I cancel?"
    assert "Manage plan = " not in H.system_prompt() and "German" not in H.system_prompt()


# ----------------------------------------------------------------------------- what may be rated

def _answer(script, **kw):
    f = FakeLLM()
    f.help_script = script
    return H.answer(f, "is there a free trial?", **kw), f


def test_only_a_real_answer_from_an_article_is_rateable_and_fixed_lines_are_named():
    got, f = _answer(json.dumps({"message": "Yes, 7 days.", "escalate": False, "sources": ["free-trial"], "language": "en"}),
                     lang="fr")
    assert got["rateable"] and got["fixed"] is None and got["language"] == "en"
    assert "App language" not in f.last_help["messages"][-1]["content"]   # the caller's context carries it
    assert "APP WORDS (English = French)" in f.last_help["messages"][-1]["content"]
    off, _ = _answer(json.dumps({"message": "I can help with how SponsorJobs works.", "escalate": False, "sources": []}))
    assert not off["rateable"]                                          # the off-topic redirect: no sources
    hand, _ = _answer(json.dumps({"message": "A person can help.", "escalate": True, "escalate_reason": "no_answer",
                                  "summary": "x", "sources": ["contact-support"]}))
    assert not hand["rateable"]                                         # a hand-off has its own card
    ref, _ = _answer({"text": "", "stop_reason": "refusal", "model": "fake"})
    assert ref["fixed"] == "off_topic" and not ref["rateable"]
    bad, _ = _answer("{ broken")
    assert bad["fixed"] == "fallback" and not bad["rateable"]
    limit = H.answer(type("L", (), {"help_complete": lambda *a, **k: (_ for _ in ()).throw(
        type("E", (Exception,), {"reason": "help_daily_limit"})())})(), "q")
    assert limit["fixed"] == "daily_limit"
    assert H.answer(FakeLLM(), "  ")["fixed"] == "empty"


def test_the_not_helpful_summary_is_about_this_question():
    s = S.not_helpful_summary("How do I export   my tracker — as CSV?")
    assert s == 'The person said Maud\'s help answer did not help. They asked: "How do I export my tracker, as CSV?"'
    assert S.not_helpful_summary("") == "The person said Maud's help answer did not help."
    assert len(S.not_helpful_summary("x" * 2000)) <= S.MAX_SUMMARY


# ----------------------------------------------------------------------------- the engine routes

class Broker:
    def __init__(self):
        self.sent = []
        self.case = None

    def post(self, path, body):
        self.sent.append((path, json.loads(json.dumps(body))))
        if path == "/help/feedback":
            return 200, {"ok": True, "stored": True}
        if path == "/support/cases":
            self.case = {"ref": "SJ-4821", "status": "waiting", "rating": None}
            return 200, {"ok": True, "added": False, "case": self.case}
        return 404, None

    def get(self, path):
        if path == "/account/me":
            return 200, {"account_id": "acct_x", "email": "ada@example.com"}
        if path.startswith("/support/case"):
            return 200, {"case": self.case, "messages": []}
        return 404, None

    def feedback(self):
        return [b for p, b in self.sent if p == "/help/feedback"]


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
    later = []
    monkeypatch.setattr(app, "_help_feedback_later", lambda body: later.append(body) or app._help_feedback_post(body))
    c = app.app.test_client()
    c.fake, c.broker, c.later = fake, b, later
    return c


def ask(eng, text, lang="en"):
    return eng.post("/api/agent/ask", json={"text": text, "orb": True, "page": "home", "lang": lang}).get_json()


ANSWER = {"message": "Yes. It lasts 7 days or 3 tailored resumes.", "escalate": False, "sources": ["free-trial"],
          "language": "en"}


def test_a_real_answer_carries_a_rate_id_and_the_off_topic_line_does_not(eng):
    eng.fake.help_script = json.dumps(ANSWER)
    d = ask(eng, "Is there a free trial?")
    assert d["mode"] == "help" and re.fullmatch(r"[0-9a-f]{12}", d["rate_id"]) and d["help_fixed"] is None
    assert d["language"] == "en"
    eng.fake.help_script = {"text": "", "stop_reason": "refusal", "model": "fake"}
    d = ask(eng, "Is there a free trial for my homework?")
    assert "rate_id" not in d and d["help_fixed"] == "off_topic" and d["text"] == H.OFF_TOPIC_TEXT


def test_the_app_language_reaches_the_model_with_its_words(eng):
    eng.fake.help_script = json.dumps({**ANSWER, "message": "Ja, 7 Tage.", "language": "de"})
    d = ask(eng, "Gibt es eine kostenlose Testphase?", lang="de")
    user = eng.fake.last_help["messages"][-1]["content"]
    assert "App language: German." in user and "APP WORDS (English = German): " in user
    assert d["language"] == "de" and d["text"] == "Ja, 7 Tage."
    h = eng.post("/api/help/ask", json={"question": "Gibt es eine Testphase?", "lang": "de"}).get_json()
    assert h["language"] == "de" and h["fixed"] is None
    assert "App language: German." in eng.fake.last_help["messages"][-1]["content"]


def test_feedback_goes_to_the_broker_a_thumbs_up_without_words(eng):
    eng.fake.help_script = json.dumps(ANSWER)
    rid = ask(eng, "Is there a free trial?")["rate_id"]
    r = eng.post("/api/help/feedback", json={"id": rid, "rating": "up", "question": "Is there a free trial?",
                                             "answer": ANSWER["message"], "sources": ["free-trial"]})
    assert r.status_code == 200 and r.get_json() == {"ok": True, "pick": "up"}
    assert eng.broker.feedback() == [{"rating": "up", "sources": ["free-trial"], "model": "fake"}]


def test_a_thumbs_down_sends_the_question_and_answer_and_one_pick_per_answer_survives_a_restart(eng, monkeypatch):
    eng.fake.help_script = json.dumps(ANSWER)
    rid = ask(eng, "Is there a free trial?")["rate_id"]
    body = {"id": rid, "rating": "down", "question": "Is there a free trial?", "answer": ANSWER["message"],
            "sources": ["free-trial", 7]}
    assert eng.post("/api/help/feedback", json=body).get_json() == {"ok": True, "pick": "down"}
    assert eng.broker.feedback() == [{"rating": "down", "sources": ["free-trial"], "model": "fake",
                                      "question": "Is there a free trial?", "answer": ANSWER["message"]}]
    # a restart: a new client on the same data; the pick is kept with the answer, a second is ignored
    again = app.app.test_client().post("/api/help/feedback", json={**body, "rating": "up"}).get_json()
    assert again == {"ok": True, "pick": "down"}
    assert len(eng.broker.feedback()) == 1
    from orb.store import OrbStore
    st = OrbStore(app.DB_PATH)
    try:
        assert st.pref(app.HELP_RATED_KEY)[rid] == {"model": "fake", "pick": "down"}
    finally:
        st.close()
    assert eng.post("/api/help/feedback", json={"id": rid, "rating": "meh"}).status_code == 400


def test_a_broker_failure_is_silent(eng, monkeypatch):
    monkeypatch.setattr(app, "_broker_post", lambda path, body: (_ for _ in ()).throw(OSError("offline")))
    r = eng.post("/api/help/feedback", json={"id": "nope", "rating": "down", "question": "q", "answer": "a"})
    assert r.status_code == 200 and r.get_json()["ok"]


def test_an_answer_handed_off_for_no_article_is_reported_without_a_click(eng):
    eng.fake.help_script = json.dumps({"message": "I don't have that answer. A person on the team can help.",
                                       "escalate": True, "escalate_reason": "no_answer", "summary": "The person asked about exports.",
                                       "sources": [], "language": "en"})
    d = ask(eng, "Can I export my tracker to Excel?")
    assert d["offer"]["reason"] == "no_answer" and "rate_id" not in d
    assert eng.broker.feedback() == [{"rating": "no_answer", "question": "Can I export my tracker to Excel?",
                                      "answer": "I don't have that answer. A person on the team can help.",
                                      "sources": [], "model": "fake"}]
    eng.fake.help_script = json.dumps({"message": "A person can help.", "escalate": True, "escalate_reason": "billing",
                                       "summary": "Charged twice.", "sources": ["refunds"]})
    ask(eng, "I was charged twice")
    assert len(eng.broker.feedback()) == 1                               # other hand-offs are not gaps


def test_ask_a_person_after_not_helpful_offers_the_same_card_about_this_question(eng):
    r = eng.post("/api/support/offer", json={"question": "How do I export my tracker?",
                                             "answer": "Open the Tracker and click Export."}).get_json()
    assert r["ok"] and r["text"] == S.OFFER_TEXT
    o = r["offer"]
    assert o["reason"] == "no_answer" and o["email"] == "ada@example.com"
    assert o["summary"] == 'The person said Maud\'s help answer did not help. They asked: "How do I export my tracker?"'
    assert o["messages"] == [{"sender": "user", "text": "How do I export my tracker?"},
                             {"sender": "maud", "text": "Open the Tracker and click Export."}]
    assert not [p for p, _ in eng.broker.sent if p.startswith("/support")]          # nothing sent yet
    # with a case open: back to it, no second card
    sent = eng.post("/api/support/send", json={**o, "app_version": "1.0"}).get_json()
    assert sent["ok"]
    again = eng.post("/api/support/offer", json={"question": "Another thing"}).get_json()
    assert "offer" not in again and again["support"]["open"] and "SJ-4821" in again["text"]


# ----------------------------------------------------------------------------- the page's wiring

APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CORE = (ROOT / "ui" / "static" / "orb_chat_core.js").read_text(encoding="utf-8")
MINI = (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")


def _fn(src: str, name: str, n: int = 3000) -> str:
    i = src.index(f"function {name}(")
    return src[i:i + n]


def test_the_page_draws_the_thumbs_once_per_answer_and_sends_the_pick():
    reply = _fn(APP, "agentReply", 1200)
    assert "r.rate_id ? helpFbHtml()" in reply and '<div class="msg-foot">' in reply and "helpFixedText(r)" in reply
    fb = _fn(APP, "helpFbHtml", 900)
    assert 'aria-label="${esc(agentT("help.helpful", "Helpful"))}"' in fb
    assert 'aria-label="${esc(agentT("help.notHelpful", "Not helpful"))}"' in fb
    pick = _fn(APP, "helpFbPick", 1600)
    assert 'row.dataset.state !== "open"' in pick                       # one pick per answer
    assert '"/api/help/feedback"' in pick and "SUPPORT.st && SUPPORT.st.open" in pick
    assert 'agentT("help.thanksAsk", "Thanks. Want a person to look at it?")' in pick
    assert 'agentT("help.askPerson", "Ask a person")' in pick
    ask = _fn(APP, "helpFbAsk", 900)
    assert '"/api/support/offer"' in ask and "agentReply(r)" in ask      # the Part 2 card's own path
    assert 'else if (d.op === "fb") helpFbFromMini(d);' in APP
    assert "lang, orb:" in APP and "I18N.getLang()" in APP
    for key in ("help.dailyLimit", "help.offTopic", "help.fallback", "help.empty"):
        assert f'agentT("{key}", t)' in APP
    assert '"msg-foot", "msg-fb"' in CORE and "function feedback(el)" in CORE
    assert 'ev("fb", { k: m.k, rating: r })' in MINI and '"oc-fb-done"' in MINI


def test_every_new_string_is_in_every_language_and_follows_the_copy_rules():
    keys = ("help.helpful", "help.notHelpful", "help.thanks", "help.thanksAsk", "help.askPerson",
            "help.dailyLimit", "help.offTopic", "help.fallback", "help.empty")
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    assert [en["help.dailyLimit"], en["help.offTopic"], en["help.fallback"], en["help.empty"]] == \
        [H.DAILY_LIMIT_TEXT, H.OFF_TOPIC_TEXT, H.FALLBACK_TEXT, H.EMPTY_TEXT]
    for code in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{code}.json").read_text(encoding="utf-8"))
        for k in keys:
            assert str(d.get(k, "")).strip(), (code, k)
            assert not DASH.search(d[k]) and "!" not in d[k], (code, k)
            assert not re.search(r"\bCV\b", d[k]) or code != "en"


def test_the_maud_article_says_an_answer_can_be_rated():
    body = (ROOT / "orb" / "kb" / "what-maud-can-do.md").read_text(encoding="utf-8")
    assert "thumbs up (Helpful)" in body and "(Not helpful)" in body


# ----------------------------------------------------------------------------- the eval

def _grader():
    spec = importlib.util.spec_from_file_location("maud_kb_grade_p3", ROOT / "orb" / "kb_eval" / "grade.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_eval_has_three_languages_and_grades_the_language():
    g = _grader()
    qs = json.loads((ROOT / "orb" / "kb_eval" / "questions.json").read_text(encoding="utf-8"))
    by = {q["id"]: q for q in qs}
    assert [by[i]["language"] for i in ("q31", "q32", "q33")] == ["de", "es", "fr"]
    q = by["q33"]
    good = {"id": "q33", "answer": "Ouvre les Paramètres, clique sur Données et confidentialité, puis sur Supprimer le compte. "
            "Ton CV reste sur ton ordinateur.", "escalate": False, "sources": ["delete-your-account"], "language": "fr"}
    r = g.grade_one(good, q)
    assert r["passed"], r                                                # a French "CV" is fine
    wrong = {**good, "answer": "Open Settings, click Data and privacy, then Supprimer le compte. Your data is on this computer.",
             "language": "en"}
    checks = {c["name"]: c for c in g.grade_one(wrong, q)["checks"]}
    assert not checks["language"]["passed"]
    silent = {**good, "language": None}
    assert g.grade_one(silent, q)["passed"]                              # no code said: the words decide
    assert g.guess_language("Ja, es gibt eine kostenlose Testphase und du brauchst keine Karte.") == "de"
    en = g.grade_one({"id": "q02", "answer": "Yes, a CV is not needed for the 7 days.", "escalate": False,
                      "sources": ["free-trial"]}, by["q02"])
    assert not {c["name"]: c for c in en["checks"]}["no_cv_word"]["passed"]
