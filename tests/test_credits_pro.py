"""Pay as you go and Pro (2026-12-09): the app half.

  * The plans panel: three cards (Pay as you go, Standard, Pro) when the broker offers credit or
    Pro; the two cards (Student, Standard) unchanged from a broker that offers neither. Students
    get one line under the cards. Pro's numbers come from the plan data.
  * Credit: offers carry `credit_packs` and `current.credit`; /api/billing/credits/checkout
    forwards to the broker's checkout; 402 out_of_credit (with the broker's `cause`) becomes the
    small top-up pop-up; 402 credit_tokens_used is one line.
  * Credit-only accounts tailor, start live interviews and chat with Maud; Autofill and the agent
    stay plan only.
  * Switching: tier "pro" goes through subscribe and switch.

Offline: the broker is replaced by monkeypatching _broker_get / _broker_post. No real user data.
"""
from __future__ import annotations

import importlib
import io
import json
import re
import urllib.error
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
LOCALES = {f.stem: json.loads(f.read_text(encoding="utf-8"))
           for f in sorted((ROOT / "ui" / "static" / "locales").glob("*.json"))}

CREDIT = {"balance_cents": 450, "next_expiry": 1796774400, "resume_cents": 150, "interview_cents": 1200,
          "recorded_cents": 100}
PACKS = [{"id": "credit_15", "cents": 1500, "label": "$15"}, {"id": "credit_30", "cents": 3000, "label": "$30"},
         {"id": "credit_60", "cents": 6000, "label": "$60"}]


@pytest.fixture
def engine(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("RESUME_AGENT_DISABLE_STT", "1")
    monkeypatch.delenv("AVATAR_API_KEY", raising=False)
    import ui.app as A
    importlib.reload(A)
    monkeypatch.setattr(A, "_broker_reachable", lambda: True)
    monkeypatch.setattr(A, "_broker_get", lambda path: (0, None))
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (0, None))
    return A, A.app.test_client()


def _http(code, body):
    return urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(json.dumps(body).encode()))


def _fn(name: str, size: int = 2400) -> str:
    return APP_JS.split(f"function {name}(", 1)[1][:size]


# --------------------------------------------------------------------------- the broker client
def test_the_broker_client_reads_out_of_credit_and_its_cause():
    import llm.broker_client as bc
    body = {"error": "x", "reason": "out_of_credit", "cause": "package_limit", "what": "resume",
            "balance_cents": 100, "price_cents": 150, "credit": CREDIT, "tier": "standard_monthly"}
    assert bc.BrokerLLM._error(_http(402, body))[:2] == (bc.OUT_OF_CREDIT_TEXT, "out_of_credit")
    assert bc.credit_fields(body) == {"what": "resume", "cause": "package_limit",
                                      "balance_cents": 100, "price_cents": 150}
    # junk is dropped, the wallet's balance fills a missing top-level one
    assert bc.credit_fields({"what": "car", "cause": "<b>", "balance_cents": -1, "price_cents": True,
                             "credit": {"balance_cents": 75}}) == {"balance_cents": 75}
    assert bc.credit_fields(None) == {}
    for cause in ("package_limit", "trial_ended", "trial_not_started", "no_interviews", "pass_required",
                  "trial_interview_used"):
        assert bc.credit_fields({"cause": cause})["cause"] == cause
    assert "out_of_credit" in bc.PLAN_REASONS and "credit_tokens_used" in bc.PLAN_REASONS


def test_credit_tokens_used_is_its_own_short_line():
    import llm.broker_client as bc
    msg, why, _ = bc.BrokerLLM._error(_http(402, {"error": "x", "reason": "credit_tokens_used", "credit": CREDIT}))
    assert why == "credit_tokens_used"
    assert msg == "You can't make more changes to this resume. A new tailored resume uses 15 credits."
    # the old reasons are untouched for an account with no confirmed email (no credit to buy)
    assert bc.BrokerLLM._error(_http(402, {"error": "x", "reason": "trial_not_started"}))[1] == "trial_not_started"
    assert bc.BrokerLLM._error(_http(402, {"error": "x", "reason": "token_cap"}))[1] == "upgrade_required"


# --------------------------------------------------------------------------- offers and checkout
def test_offers_carry_credit_packs_and_the_wallet(engine, monkeypatch):
    A, c = engine
    raw = {"plans": [{"id": "standard_monthly"}, {"id": "pro_monthly", "packages": 100, "interviews": 5}],
           "price_tier": "standard", "student": None, "subscription": None, "passes": [], "packs": [],
           "credit_packs": PACKS + [{"id": "evil", "cents": 1}, {"id": "credit_x", "cents": 0}, "junk"],
           "current": {"tier": "free", "credit": {"balance_cents": "a lot"}}}
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, raw) if path == "/billing/offers" else (0, None))
    d = c.get("/api/billing/offers").get_json()
    assert [p["id"] for p in d["credit_packs"]] == ["credit_15", "credit_30", "credit_60"]
    assert d["current"]["credit"] == {"balance_cents": 0, "next_expiry": None, "resume_cents": 150,
                                      "interview_cents": 1200, "recorded_cents": 100}
    assert d["plans"][1]["id"] == "pro_monthly"
    # an older broker: no credit_packs, no current.credit
    raw2 = {k: v for k, v in raw.items() if k != "credit_packs"}
    raw2["current"] = {"tier": "free"}
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, raw2))
    d = c.get("/api/billing/offers").get_json()
    assert d["credit_packs"] == [] and "credit" not in d["current"]
    monkeypatch.setattr(A, "_broker_get", lambda path: (0, None))
    assert c.get("/api/billing/offers").get_json()["credit_packs"] == []


def test_buying_credit_forwards_to_the_broker_checkout(engine, monkeypatch):
    A, c = engine
    sent = []

    def post(path, body):
        sent.append(path)
        return 200, {"url": "https://checkout.stripe.com/c/pay/cs_test"}
    monkeypatch.setattr(A, "_broker_post", post)
    r = c.post("/api/billing/credits/checkout", json={"pack": "credit_30"})
    assert r.status_code == 200 and r.get_json()["url"].startswith("https://checkout.stripe.com/")
    assert sent == ["/billing/credits/credit_30/checkout"]
    assert c.post("/api/billing/credits/checkout", json={"pack": "../x"}).status_code == 400
    assert c.post("/api/billing/credits/checkout", json={}).status_code == 400
    for st, body, code, reason in ((0, None, 503, None), (503, {}, 503, "not_configured"),
                                   (401, {"error": "no user"}, 401, "sign_in_required"),
                                   (401, {"reason": "sign_in_required"}, 401, "sign_in_required"),
                                   (400, {"reason": "not_on_sale"}, 400, "not_on_sale"),
                                   (502, {"error": "could not start checkout"}, 502, None),
                                   (200, {}, 502, None)):
        monkeypatch.setattr(A, "_broker_post", lambda p, b, st=st, body=body: (st, body))
        r = c.post("/api/billing/credits/checkout", json={"pack": "credit_15"})
        assert r.status_code == code, (st, body)
        assert r.get_json().get("reason") == reason, (st, body)
        assert "could not start" not in r.get_json()["error"]          # never the broker's own words


def test_subscribe_and_switch_name_pro_and_nothing_else(engine, monkeypatch):
    A, c = engine
    sent = []

    def post(path, body):
        sent.append((path, body))
        return 200, {"url": "https://checkout.stripe.com/x"} if path == "/billing/subscribe" else {"subscription": {}}
    monkeypatch.setattr(A, "_broker_post", post)
    c.post("/api/billing/subscribe", json={"interval": "monthly", "consent": True, "tier": "pro"})
    c.post("/api/billing/subscribe", json={"interval": "monthly", "consent": True, "tier": "student"})
    subs = [b for p, b in sent if p == "/billing/subscribe"]
    assert subs[0].get("tier") == "pro" and "tier" not in subs[1]
    sent.clear()
    assert c.post("/api/billing/switch", json={"tier": "pro", "preview": True}).status_code == 200
    assert sent[-1] == ("/billing/subscription/switch", {"tier": "pro", "preview": True})
    assert c.post("/api/billing/switch", json={"tier": "standard", "proration_date": 1765000000}).status_code == 200
    assert sent[-1][1] == {"tier": "standard", "proration_date": 1765000000}
    assert c.post("/api/billing/switch", json={"tier": "gold"}).status_code == 400


# --------------------------------------------------------------------------- refusals
def test_a_tailoring_out_of_credit_carries_what_the_pop_up_needs(engine, monkeypatch):
    A, _c = engine
    from llm.broker_client import BrokerLLM, BrokerUnavailable, OUT_OF_CREDIT_TEXT
    llm = BrokerLLM.__new__(BrokerLLM)
    monkeypatch.setattr(A, "_broker_post", lambda p, b: (402, {
        "reason": "out_of_credit", "cause": "package_limit", "what": "resume", "balance_cents": 100,
        "price_cents": 150, "credit": CREDIT}))
    with pytest.raises(BrokerUnavailable) as e:
        A._count_package(llm)
    assert e.value.reason == "out_of_credit" and str(e.value) == OUT_OF_CREDIT_TEXT
    assert e.value.credit == {"what": "resume", "cause": "package_limit", "balance_cents": 100, "price_cents": 150}

    @A._guard
    def boom():
        raise e.value
    with A.app.test_request_context():
        resp, code = boom()
    body = resp.get_json()
    assert code == 402 and body["reason"] == "out_of_credit" and body["cause"] == "package_limit"
    assert body["on_plan"] is True and body["balance_cents"] == 100 and body["price_cents"] == 150
    # no plan (the trial is over): the same pop-up, worded for no plan
    with A.app.test_request_context():
        resp, code = A._guard(lambda: (_ for _ in ()).throw(BrokerUnavailable(
            OUT_OF_CREDIT_TEXT, "out_of_credit", credit={"what": "resume", "cause": "trial_ended"})))()
    assert code == 402 and resp.get_json()["on_plan"] is False
    # credit_tokens_used: 402, never an outage
    with A.app.test_request_context():
        resp, code = A._guard(lambda: (_ for _ in ()).throw(BrokerUnavailable(
            "x", "credit_tokens_used", credit={"balance_cents": 300})))()
    assert code == 402 and resp.get_json()["reason"] == "credit_tokens_used"
    assert resp.get_json()["balance_cents"] == 300
    assert A._is_plan_refusal(BrokerUnavailable("x", "credit_tokens_used"))
    assert "15 credits" in A._FAILURE_TEXT["credit_tokens_used"]


def test_a_tailoring_paid_from_credit_refreshes_the_balance(engine, monkeypatch):
    A, c = engine
    from llm.broker_client import BrokerLLM
    llm = BrokerLLM.__new__(BrokerLLM)
    monkeypatch.setattr(A, "_broker_post", lambda p, b: (200, {"ok": True, "paid_with": "credit", "credit": CREDIT}))
    assert A._count_package(llm) is llm
    assert A._UPGRADE_MOMENT["pending"] == "credit_spent"
    r = c.get("/api/billing/offers")
    assert r.headers.get("X-SJ-Moment") == "credit_spent"
    assert 'if (kind === "credit_spent") { loadAccount(); loadOffers(); return; }' in APP_JS


def test_live_interviews_run_on_credit_and_say_when_it_is_short(engine, monkeypatch):
    A, c = engine
    usage = {"access": "preview", "tier": "free", "avatar_seconds_left": 0, "trial_interview_seconds": 0,
             "credit": dict(CREDIT, balance_cents=1500)}
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, usage))
    st = A._round2_status()
    assert st["available"] and st["source"] == "credit"
    assert st["credit"] == {"balance_cents": 1500, "price_cents": 1200}
    usage["credit"] = dict(CREDIT, balance_cents=300)
    st = A._round2_status()
    assert not st["available"] and st["reason"] == "out_of_credit" and st["what"] == "interview"
    assert st["on_plan"] is False and st["price_cents"] == 1200
    # an older broker (no credit in /me/usage): the answers from before
    del usage["credit"]
    assert A._round2_status()["reason"] == "no_pass"


def test_the_broker_refusing_a_start_for_credit_opens_the_pop_up(engine, monkeypatch):
    A, c = engine
    prep = c.post("/api/preps", json={"role": "Data Analyst", "company": "Acme",
                                      "jd": "SQL and Tableau dashboards."}).get_json()["prep"]
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, {"access": "paid", "plan": "standard_monthly",
                                                              "tier": "standard_monthly",
                                                              "avatar_seconds_left": 3600}))
    monkeypatch.setattr(A, "_broker_post", lambda p, b: (402, {
        "reason": "out_of_credit", "cause": "no_interviews", "what": "interview", "balance_cents": 200,
        "price_cents": 1200, "credit": CREDIT}))
    r = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True})
    d = r.get_json()
    assert r.status_code == 402 and d["reason"] == "out_of_credit" and d["what"] == "interview"
    assert d["cause"] == "no_interviews" and d["on_plan"] is True and d["balance_cents"] == 200
    monkeypatch.setattr(A, "_broker_post", lambda p, b: (402, {
        "reason": "out_of_credit", "cause": "trial_interview_used", "what": "interview",
        "balance_cents": 0, "price_cents": 1200}))
    d = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True}).get_json()
    assert d["reason"] == "out_of_credit" and d["on_plan"] is False


def test_maud_chat_runs_on_credit_and_autofill_stays_plan_only(engine, monkeypatch):
    A, _c = engine
    monkeypatch.setattr(A, "_access_checkable", lambda: True)
    usage = {"access": "preview", "trial": {"state": "ended", "ended_reason": "time"}, "credit": CREDIT}
    assert A._access_from_usage(usage)["credit_cents"] == 450
    assert "credit_cents" not in A._access_from_usage({k: v for k, v in usage.items() if k != "credit"})
    monkeypatch.setattr(A, "_access_state", lambda force=False: A._access_from_usage(usage))
    with A.app.test_request_context():
        assert A._paid_only_refusal(credit_ok=True) is None            # Maud's chat
        assert A._paid_only_refusal()[1] == 402                        # Autofill
    usage["credit"] = dict(CREDIT, balance_cents=0)
    with A.app.test_request_context():
        assert A._paid_only_refusal(credit_ok=True)[1] == 402
    src = Path(A.__file__).read_text(encoding="utf-8")
    assert 'refused = _paid_only_refusal(credit_ok=True, what="chat")' in src
    assert src.count("_paid_only_refusal(credit_ok=True") == 1      # only Maud's chat


# --------------------------------------------------------------------------- the page
def test_the_page_routes_credit_refusals_to_the_pop_up_and_the_one_line():
    api = APP_JS[APP_JS.index("const moment = r.headers.get(\"X-SJ-Moment\");"):][:2400]
    assert 'data.reason === "out_of_credit" && window.__topup) window.__topup(data)' in api
    assert 'data.reason === "credit_tokens_used") creditTokensUsed(data)' in api
    info = _fn("creditTokensInfo", 700)
    assert "bal < price" in info and "upg.creditTokensUsed" in info
    tok = _fn("creditTokensUsed", 500)
    assert "if (CHAT_BUSY > 0) return;" in tok and "window.__topup" in tok and "toast(i.line)" in tok
    # in a chat it is Maud's reply there, with Add credit only when the balance is short
    work = _fn("withWorking", 900)
    assert 'e.reason === "credit_tokens_used") creditTokensBubble(e.data)' in work and "CHAT_BUSY++" in work
    bub = _fn("creditTokensBubble", 700)
    assert 'bubble("agent", esc(i.line))' in bub and "!i.low" in bub and "r2.addCredit" in bub
    paint = _fn("topupPaint", 2600)
    for cause in ('cause === "package_limit"', 'cause === "no_interviews"', 'cause === "trial_ended"',
                  'cause === "trial_interview_used"'):
        assert cause in paint
    assert "plan.cancelledH" in paint                                 # a cancelled plan: its own words


def test_chat_is_gated_by_chat_locked_and_autofill_by_paid_locked():
    assert "function chatLocked() { return paidLocked() && !creditOnly(); }" in APP_JS
    assert 'kind === "chat" ? chatLocked() : paidLocked()' in _fn("planGate", 400)
    assert "!chatLocked()" in _fn("orbChatOn", 200)
    assert "if (chatLocked() && !MINI.help)" in _fn("miniOpen", 700)   # (2026-12-17) Help is free
    assert 'planGate("autofill")' in APP_JS


def test_three_cards_with_credit_or_pro_and_two_cards_without():
    lay = _fn("planLayout", 900)
    assert "credit_packs" in lay or "creditPacks()" in lay
    assert "pro_monthly" in lay
    for tier in ("credit", "pro", "student", "standard"):
        assert f'data-tier="{tier}"' in INDEX
    assert 'id="upgStuStrip"' in INDEX and 'id="topupModal"' in INDEX
    assert '.upg-plans[data-n="3"]' in CSS


def test_pro_numbers_come_from_the_plan_data_and_claim_no_better_model():
    pro = _fn("proFeats", 700)
    assert 'planPackages("pro_monthly")' in pro and 'planInterviews("pro_monthly")' in pro
    # 40 recorded practice interviews and 6 project builds a month (2026-12-10), in the same style
    assert 'planMonthly("pro_monthly", "recorded", PLAN_RECORDED)' in pro
    assert 'planMonthly("pro_monthly", "builds", PLAN_BUILDS)' in pro
    assert "betterModel" not in pro and "model" not in LOCALES["en"]["upg.proLead"].lower()
    ints = _fn("planInterviews", 300)
    assert "p.interviews" in ints
    assert LOCALES["en"]["upg.proLead"] == "Everything in Standard, plus:"


def test_the_credit_card_says_what_it_costs_and_what_needs_a_plan():
    feats = _fn("creditFeats", 1400)
    # each use in credits, never a dollar price per item (2026-12-10)
    assert "fmtCredits(ci.resume)" in feats and "fmtCredits(ci.interview)" in feats
    assert "fmtMoney(ci." not in feats
    assert 'class="is-no"' in feats and "upg.cFeatNot" in feats
    en = LOCALES["en"]
    assert en["upg.cFeatYear"] == "Use your credit within 12 months"
    assert "Autofill" in en["upg.cFeatNot"] and "alerts" in en["upg.cFeatNot"]


NEW_KEYS = ("upg.proPlan", "upg.getPro", "upg.switchPro", "upg.creditAmount", "upg.buyCredit", "upg.balance",
            "upg.cFeatResume", "upg.cFeatLive", "credit.n", "credit.one", "upg.cFeatYear", "upg.cFeatNot", "upg.proLead",
            "upg.featLiveN", "upg.stripOn", "upg.stripVerified", "upg.stripSwitch", "upg.stripOffer",
            "upg.unitCreditsFor", "upg.switchedPro", "upg.switchedDown", "upg.creditAdded",
            "upg.finishCredit", "upg.creditName", "upg.proName", "upg.creditTokensUsed",
            "topup.usedLiveH", "topup.usedResumeH", "topup.h", "topup.liveUses", "topup.resumeUses",
            "topup.balance", "topup.trialLiveH",
            "r2.tileCredit", "r2.creditLine", "r2.creditCost", "r2.addCredit", "signin.whyCredit",
            "jobs.tailorResume", "upg.recordedUsedPlan", "upg.buildsUsedPlan", "upg.buildsUsedTrial", "upg.resetSoon")


def test_new_words_are_in_every_locale_without_dashes_or_banned_words():
    assert set(LOCALES) >= {"en", "de", "es", "fr", "pt"}
    for code, d in LOCALES.items():
        for k in NEW_KEYS:
            v = d.get(k)
            assert v, (code, k)
            assert not re.search("[–—]", v), (code, k)
            assert "résumé" not in v.lower() or code == "fr", (code, k)
            # the same placeholders as English
            assert sorted(re.findall(r"\{\w+\}", v)) == sorted(re.findall(r"\{\w+\}", LOCALES["en"][k])), (code, k)
    for k in NEW_KEYS:
        assert len(LOCALES["en"][k].split()) <= 20 if k.endswith("H") else True


def test_no_never_expire_and_no_cancel_anytime_on_the_new_screens():
    # every English fallback the person can read in the page code: never "never expires"
    shown = " ".join(re.findall(r'T\("[\w.]+",\s*"([^"]*)"', APP_JS)).lower()
    assert "never expire" not in shown
    for d in LOCALES.values():
        assert "never expire" not in json.dumps(d, ensure_ascii=False).lower()
    # the plans panel and the top-up pop-up: no "Cancel anytime"
    plans = APP_JS[APP_JS.index("function buyHtml("):APP_JS.index("async function openPortal(")]
    # One exception (2026-12-16, Kofi picked the "E2" upgrade confirm): its tick box is the renewal
    # consent, which has to say how to cancel ("... until I cancel. I can cancel any time in Your
    # plan."). That is the disclosure next to a charge, not a selling line on the cards; it lives
    # in upg.cfAgree / upg.cfAgreeFree only.
    i = plans.index("// ---- The upgrade confirm pop-up")
    j = plans.index("// Buy pay-as-you-go credit", i)
    consent = plans[i:j]
    plans = plans[:i] + plans[j:]
    assert [m for m in re.findall(r'T\("([\w.]+)",\s*"[^"]*cancel any time', consent)] == ["upg.cfAgree", "upg.cfAgreeFree"]
    panel = INDEX[INDEX.index('id="upgModal"'):][:9000] + INDEX[INDEX.index('id="topupModal"'):INDEX.index('id="downModal"')]
    words = [plans, panel] + [d[k] for d in LOCALES.values() for k in NEW_KEYS]
    for t in words:
        assert "cancel anytime" not in t.lower() and "cancel any time" not in t.lower()


def test_a_credit_or_plan_refusal_reaches_maud_instead_of_a_rule_answer():
    from agent.home import parse_request
    from llm.broker_client import BrokerUnavailable

    class Refuses:
        def __init__(self, reason):
            self.reason = reason

        def _complete(self, *a, **k):
            raise BrokerUnavailable("x", self.reason)
    for reason in ("credit_tokens_used", "trial_chat_used", "out_of_credit"):
        with pytest.raises(BrokerUnavailable):
            parse_request(Refuses(reason), "find me data analyst jobs in Boston")
    # an outage still falls back to the rules
    assert parse_request(Refuses("service_down"), "find me data analyst jobs in Boston")
