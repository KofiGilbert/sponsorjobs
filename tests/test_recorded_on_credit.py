"""A scored recorded practice interview paid with credit (owner decision 2026-12-23), app side.

When /me/usage shows none left (a plan's month, the trial's 1, or no plan or trial at all) and the
credit balance holds `credit.recorded_cents` (100 cents, 10 credits), the start route pays with the
broker's POST /interview/recorded BEFORE the questions are written (the AI it buys pays for them)
and marks the screen counted, so scoring never counts it again. Not enough credit: the same
out_of_credit shape the live interview uses, with what "recorded", so the page opens the top-up
pop-up. Testers, a broker that sells no credit, the person's own key and an unreachable broker keep
their old behaviour.

Offline: FakeLLM, and the broker is two monkeypatched functions.
"""

from __future__ import annotations

import importlib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("RESUME_AGENT_DISABLE_STT", "1")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    import ui.app as A
    importlib.reload(A)
    return A, A.app.test_client()


class Broker:
    """/me/usage and /interview/recorded with a wallet: `left` allowance, then `balance` cents."""

    def __init__(self, access="paid", left=0, balance=150, tester=False, post_status=None, trial_state="active"):
        self.access, self.left, self.balance, self.tester = access, left, balance, tester
        self.post_status, self.trial_state = post_status, trial_state
        self.events = []

    def get(self, path):
        tier = "standard_monthly" if self.access == "paid" else "free"
        trial = {"state": self.trial_state, **({"tester": True} if self.tester else {})}
        return 200, {"tier": tier, "access": self.access, "recorded_left": self.left, "recorded_total": 20,
                     "month_reset": "2027-01-01", "trial": trial,
                     "credit": {"balance_cents": self.balance, "next_expiry": None, "resume_cents": 150,
                                "interview_cents": 1200, "recorded_cents": 100}}

    def post(self, path, body):
        self.events.append(path)
        if path != "/interview/recorded":
            return 200, {}
        if self.post_status is not None:
            return self.post_status, None
        if self.left > 0:
            self.left -= 1
            return 200, {"recorded_left": self.left, "tier": "standard_monthly"}
        if self.balance >= 100:
            self.balance -= 100
            return 200, {"recorded_left": 0, "paid_with": "credit",
                         "credit": {"balance_cents": self.balance, "recorded_cents": 100}}
        return 402, {"error": "This month's recorded practice interviews are used. Add credit for another one.",
                     "reason": "out_of_credit", "what": "recorded", "cause": "recorded_limit",
                     "balance_cents": self.balance, "price_cents": 100, "access": self.access}


def _wire(A, monkeypatch, broker, bundled=True):
    monkeypatch.setattr(A, "_broker_get", broker.get)
    monkeypatch.setattr(A, "_broker_post", broker.post)
    monkeypatch.setattr(A, "_on_bundled_ai", lambda: bundled)
    from llm.base import FakeLLM
    real = FakeLLM.generate_screen_questions

    def questions(self, *a, **k):
        broker.events.append("questions")
        return real(self, *a, **k)
    monkeypatch.setattr(FakeLLM, "generate_screen_questions", questions)
    return broker


def _prep(c):
    return c.post("/api/preps", json={"role": "Data Analyst", "company": "Acme",
                                      "jd": "SQL, Tableau dashboards, stakeholder reporting."}).get_json()["prep"]


def _answer(A, sid):
    screens = A._load_screens()
    cur = next(s for s in screens if s["id"] == sid)
    cur["answers"][0]["transcript"] = "At Acme I built a Tableau dashboard that cut reporting time in half."
    A._save_screens(screens)


def test_none_left_and_credit_enough_pays_at_the_start_before_the_questions(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="paid", left=0, balance=150))
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 200, r.get_json()
    assert b.events == ["/interview/recorded", "questions"]          # paid first, then the model call
    sid = r.get_json()["id"]
    assert next(s for s in A._load_screens() if s["id"] == sid)["counted"] is True
    assert b.balance == 50
    # scoring never counts it again
    _answer(A, sid)
    assert c.post(f"/api/screens/{sid}/score").status_code == 200
    assert b.events.count("/interview/recorded") == 1


def test_pay_as_you_go_and_a_drill_pay_by_credit_too(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="preview", left=0, balance=200, trial_state="ended"))
    prep = _prep(c)
    assert c.post("/api/screens", json={"prep_id": prep["id"]}).status_code == 200
    r = c.post("/api/screens", json={"prep_id": prep["id"], "drill": [{"q": "Tell me about a time you led."}]})
    assert r.status_code == 200, r.get_json()
    assert b.events.count("/interview/recorded") == 2 and b.balance == 0


def test_not_enough_credit_opens_the_top_up_with_what_recorded(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="preview", left=0, balance=50, trial_state="ended"))
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 402
    assert r.get_json() == {"error": A.RECORDED_CREDIT_LINE, "reason": "out_of_credit", "what": "recorded",
                            "on_plan": False, "cause": "trial_ended", "balance_cents": 50, "price_cents": 100}
    assert b.events == [] and A._load_screens() == []                # nothing paid, nothing written


def test_a_plan_out_of_credit_is_worded_for_the_plan(client, monkeypatch):
    A, c = client
    _wire(A, monkeypatch, Broker(access="paid", left=0, balance=0))
    d = c.post("/api/screens", json={"prep_id": _prep(c)["id"]}).get_json()
    assert d["reason"] == "out_of_credit" and d["on_plan"] is True and d["cause"] == "recorded_limit"


def test_the_trial_out_of_its_one_names_the_trial(client, monkeypatch):
    A, c = client
    _wire(A, monkeypatch, Broker(access="trial", left=0, balance=0))
    d = c.post("/api/screens", json={"prep_id": _prep(c)["id"]}).get_json()
    assert d["reason"] == "out_of_credit" and d["on_plan"] is False and d["cause"] == "trial_recorded_used"


def test_the_broker_refusing_at_the_start_is_the_top_up_too(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="paid", left=0, balance=150))
    b.post = lambda path, body: (b.events.append(path) or (402, {
        "reason": "out_of_credit", "what": "recorded", "cause": "recorded_limit", "balance_cents": 20,
        "price_cents": 100}))
    monkeypatch.setattr(A, "_broker_post", b.post)
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 402
    assert r.get_json()["reason"] == "out_of_credit" and r.get_json()["balance_cents"] == 20
    assert "questions" not in b.events and A._load_screens() == []


def test_an_unreachable_broker_never_blocks_and_counts_at_scoring(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="paid", left=0, balance=150, post_status=0))
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 200
    sid = r.get_json()["id"]
    assert not next(s for s in A._load_screens() if s["id"] == sid).get("counted")
    _answer(A, sid)
    b.post_status = None
    assert c.post(f"/api/screens/{sid}/score").status_code == 200
    assert b.events.count("/interview/recorded") == 2


def test_scoring_refused_for_credit_is_the_top_up(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="paid", left=1, balance=0))
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 200 and b.events == ["questions"]       # an allowance left: counted at scoring
    sid = r.get_json()["id"]
    _answer(A, sid)
    b.left = 0                                                      # another interview took the last one
    r = c.post(f"/api/screens/{sid}/score")
    assert r.status_code == 402
    assert r.get_json()["reason"] == "out_of_credit" and r.get_json()["what"] == "recorded"


def test_a_tester_never_gets_credit_and_keeps_the_used_up_line(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="trial", left=0, balance=500, tester=True))
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 402 and r.get_json()["error_code"] == "recorded_limit"
    assert "reason" not in r.get_json() and b.events == []


def test_own_key_is_never_charged(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(access="preview", left=0, balance=0), bundled=False)
    assert c.post("/api/screens", json={"prep_id": _prep(c)["id"]}).status_code == 200
    assert "/interview/recorded" not in b.events


def test_credit_of_reports_the_recorded_price():
    import ui.app as A
    assert A._credit_of({"credit": {"balance_cents": 5}})["recorded_cents"] == 100
    assert A._credit_of({"credit": {"balance_cents": 5, "recorded_cents": 120}})["recorded_cents"] == 120


def test_the_page_lists_the_recorded_price_and_words_the_top_up():
    import json
    js = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert 'T("upg.cFeatRecorded", "Recorded practice interviews, {price} each")' in js
    assert 'T("topup.recordedUses", "A recorded practice interview uses {n}.")' in js
    for lang in ("en", "de", "es", "fr", "pt"):
        loc = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        for k in ("upg.cFeatRecorded", "topup.usedRecordedH", "topup.trialRecordedH", "topup.recordedUses",
                  "r1.addCredit", "r1.addCreditScore"):
            assert loc.get(k), (lang, k)
            assert "–" not in loc[k] and "—" not in loc[k]
