"""Invite-only testers in the app (2026-12-17, the owner; the broker side is worker/src/testers.ts).

Pinned here, offline:
  * a new email that is not invited: the broker's 403 invite_required (when the code is asked for,
    or at the code) becomes the sign-in screen's
    plain line, "SponsorJobs is invite-only right now. Ask us for an invite at
    support@sponsorjobs.ai.", with a Copy button for the address, in all five languages;
  * Google: the callback page says it in the browser and tells the waiting sign-in screen, once, and
    only for a sign-in this app started;
  * a tester's allowance: "Tester" in the account menu and the Jobs line, and when the test is over
    every prompt thanks them and opens Maud's "Connect me to an agent" step instead of the plans;
  * a tester's live interview can be longer than the trial's 5 minutes: the timekeeper follows the
    broker's length;
  * no dashes in the new words.
"""
from __future__ import annotations

import importlib
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
LOCALES = ROOT / "ui" / "static" / "locales"
TRIAL_JS = ROOT / "ui" / "static" / "trial_core.js"
INVITE_LINE = "SponsorJobs is invite-only right now. Ask us for an invite at support@sponsorjobs.ai."
NEW_KEYS = ("signin.inviteOnly", "plan.testerDoneH", "plan.testerDoneP", "plan.testerFeedback",
            "tester.name", "tester.line", "tester.endsTomorrow")
DASH = re.compile("[–—]")


@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("TAILOR_EDITION", "official")
    for name in ("TAILOR_ACCOUNT_EMAIL_LINKED", "TAILOR_SIGNED_IN_HERE", "TAILOR_LAST_EMAIL", "JOBS_SEARCH"):
        monkeypatch.delenv(name, raising=False)
    import ui.app as app_mod
    importlib.reload(app_mod)
    monkeypatch.setattr(app_mod, "_note_access", lambda val: None)
    monkeypatch.setattr(app_mod, "_tou_accept", lambda via: True)
    monkeypatch.setattr(app_mod, "_broker_revoke_token", lambda tok: True)
    monkeypatch.setattr(app_mod, "_account_token", lambda: "t-anon")
    return app_mod


USAGE = {"tier": "free", "access": "preview", "preview_size": 10,
         "trial": {"state": "none", "resumes_left": 3, "resumes_total": 3, "ended_reason": None}}


class Broker:
    """/account/me, /me/usage, and the two email sign-in steps, which refuse: not invited."""

    def __init__(self, usage=None):
        self.usage = usage or USAGE

    def get(self, path):
        if path == "/account/me":
            return 200, {"account_id": "acct-1", "email": None}
        if path == "/me/usage":
            return 200, self.usage
        return 404, None

    def post(self, path, body):
        if path in ("/account/email/start", "/account/email/verify"):
            return 403, {"error": INVITE_LINE, "reason": "invite_required"}
        return 404, None


def _client(A, monkeypatch, broker):
    monkeypatch.setattr(A, "_broker_get", broker.get)
    monkeypatch.setattr(A, "_broker_post", broker.post)
    return A.app.test_client()


# --------------------------------------------------------------------------- the email code
def test_not_invited_is_its_own_error_code_and_no_token_is_kept(A, monkeypatch):
    c = _client(A, monkeypatch, Broker())
    r = c.post("/api/account/email/verify", json={"email": "new@example.com", "code": "123456"})
    assert r.status_code == 403
    assert r.get_json() == {"error": INVITE_LINE, "error_code": "invite_required"}
    assert A._cred("TAILOR_ACCOUNT_TOKEN") in (None, "")


def test_not_invited_is_said_when_the_code_is_asked_for(A, monkeypatch):
    c = _client(A, monkeypatch, Broker())
    r = c.post("/api/account/email/start", json={"email": "new@example.com"})
    assert r.status_code == 403
    assert r.get_json() == {"error": INVITE_LINE, "error_code": "invite_required"}


def test_the_first_step_shows_the_invite_line_and_never_moves_on_to_the_code():
    send = APP_JS.split("async function sendCode() {", 1)[1].split("function tickResend()", 1)[0]
    assert 'if (d.error_code === "invite_required") { clearInterval(siTimer); siInvite(true); return false; }' in send
    assert APP_JS.count("if (!(await sendCode())) return;") == 2          # "Continue with email" and "Resend code"


def test_the_sign_in_screen_has_the_line_and_a_copy_button():
    m = re.search(r'<div class="signin-invite" id="signinInvite" role="alert" hidden>(.*?)</div>\s*</div>', INDEX, re.S)
    assert m, "the invite block sits in the sign-in screen, hidden until needed"
    block = m.group(1)
    assert f'data-i18n="signin.inviteOnly">{INVITE_LINE}</p>' in block
    assert '<span class="signin-invite-email">support@sponsorjobs.ai</span>' in block
    assert 'id="signinInviteCopy" type="button" data-i18n="help.copy">Copy</button>' in block
    assert ".signin-invite {" in CSS
    # it lives on the first step, under the error line
    start = INDEX.index('id="signinStart"')
    assert start < INDEX.index('id="signinInvite"') < INDEX.index('id="signinCode"')


def test_app_js_shows_it_for_the_code_and_for_google():
    assert 'if (d.error_code === "invite_required") {' in APP_JS
    assert "siInvite(true);" in APP_JS
    assert 'navigator.clipboard.writeText("support@sponsorjobs.ai")' in APP_JS
    assert 'if (why === "invite_required") siInvite(true);' in APP_JS
    assert 's.signin_refused === "invite_required"' in APP_JS


# --------------------------------------------------------------------------- Google
def test_google_refusal_reaches_the_waiting_screen_once_and_only_for_our_sign_in(A, monkeypatch):
    c = _client(A, monkeypatch, Broker())
    assert c.post("/api/account/google/refused", json={"reason": "invite_required", "nonce": "forged"}).status_code == 400
    assert "signin_refused" not in c.get("/api/account/status").get_json()
    nonce = A._new_signin_nonce()
    assert c.post("/api/account/google/refused", json={"reason": "invite_required", "nonce": nonce}).status_code == 200
    assert c.get("/api/account/status").get_json()["signin_refused"] == "invite_required"
    assert "signin_refused" not in c.get("/api/account/status").get_json()        # read once
    # the key is used up
    assert c.post("/api/account/google/refused", json={"reason": "invite_required", "nonce": nonce}).status_code == 400


def test_google_callback_page_says_it_in_the_browser(A):
    page = A._GOOGLE_DONE_PAGE
    assert 'h.get("error") === "invite_required" ? "invite_required"' in page
    assert INVITE_LINE in page
    assert "/api/account/google/refused" in page


# --------------------------------------------------------------------------- the tester's allowance
def test_the_broker_tester_flag_reaches_the_app(A):
    acc = A._access_from_usage({"access": "trial", "trial": {"state": "active", "resumes_left": 9, "resumes_total": 10,
                                                              "ends_at": 1_900_000_000, "tester": True}})
    assert acc["trial"]["tester"] is True
    plain = A._access_from_usage({"access": "trial", "trial": {"state": "active", "resumes_left": 2, "resumes_total": 3}})
    assert "tester" not in plain["trial"]


def test_the_test_complete_prompt_opens_maud_connect_not_plans():
    assert ('tester_done: ["plan.testerDoneH", "Your test is complete. Thank you!", "plan.testerDoneP", '
            '"Tell us what you thought."]') in APP_JS
    pp = APP_JS.split("window.__planPrompt = (kind) => {", 1)[1][:1200]
    assert 'if (window.SJTrial && SJTrial.testerEnded(SJ_ACCT)) kind = "tester_done";' in pp
    assert 'T("plan.testerFeedback", "Send feedback")' in APP_JS
    assert 'if (go === "feedback") { window.__supportFeedback?.(); return; }' in APP_JS
    assert 'await supportConnect("tester_feedback");' in APP_JS
    assert 'ms === "tester" ? T("tester.name", "Tester")' in APP_JS


def test_tester_feedback_is_a_support_reason():
    from orb import help as H
    assert "tester_feedback" in H.REASONS
    ts = (ROOT / "worker" / "src" / "support.ts").read_text(encoding="utf-8")
    assert '"frustrated", "tester_feedback"] as const' in ts


NODE = shutil.which("node")


def _node(expr: str):
    code = f"const S = require({json.dumps(str(TRIAL_JS))}); console.log(JSON.stringify({expr}));"
    out = subprocess.run([NODE, "-e", code], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_tester_words_and_rules():
    now = "Date.parse('2026-12-10T12:00:00Z')"
    active = "{access:'trial',trial:{state:'active',ends_at:'2026-12-24T12:00:00Z',resumes_left:8,tester:true}}"
    ended = "{access:'preview',trial:{state:'ended',ended_reason:'%s',resumes_left:0,tester:true}}"
    trial_end = "{access:'preview',trial:{state:'ended',ended_reason:'time',resumes_left:0}}"
    assert _node(f"S.trialLine({active}, {now})") == "Tester: 8 resumes left, ends Dec 24"
    assert _node(f"S.trialLine({{access:'trial',trial:{{state:'active',ends_at:'2026-12-11T00:00:00Z',tester:true}}}}, {now})") \
        == "Your test ends tomorrow"
    assert _node(f"S.menuStatus({active})") == "tester"
    assert _node(f"S.menuStatus({ended % 'time'})") == "tester"
    assert _node(f"[S.testerEnded({ended % 'time'}), S.testerEnded({ended % 'resumes'}), S.testerEnded({active}), "
                 f"S.testerEnded({trial_end})]") == [True, True, False, False]
    assert _node(f"S.sideLink({ended % 'resumes'})") == {"text": "Your test is complete. Thank you!",
                                                        "link": "Send feedback", "go": "feedback"}
    assert _node(f"S.paidLocked({ended % 'time'})") is True          # so every locked part shows the thanks
    # the free trial's words are unchanged
    assert _node(f"S.menuStatus({trial_end})") == "trial_ended"


# --------------------------------------------------------------------------- a longer interview
def test_the_timekeeper_follows_the_brokers_length(A):
    assert A._cvi_trial_timing() == A._cvi_trial_timing(300)
    t = A._cvi_trial_timing(300)
    assert (t["total"], t["close_at"], t["last_question"], t["hard_end"], t["minutes"]) == (300, 270, 150, 325, 5)
    t = A._cvi_trial_timing(600)
    assert (t["total"], t["close_at"], t["last_question"], t["hard_end"], t["minutes"]) == (600, 570, 300, 625, 10)
    brief = A._round2_briefing({"role": "Analyst"}, {}, trial=True, trial_minutes=10)
    assert "10-minute practice interview" in brief


# --------------------------------------------------------------------------- the words
def test_every_language_has_the_new_words_and_no_dashes():
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert en["signin.inviteOnly"] == INVITE_LINE
    assert en["plan.testerDoneH"] == "Your test is complete. Thank you!"
    assert en["plan.testerDoneP"] == "Tell us what you thought."
    assert en["tester.name"] == "Tester"
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))
        for k in NEW_KEYS:
            assert d.get(k), (lang, k)
            assert not DASH.search(d[k]), (lang, k)
        assert "support@sponsorjobs.ai" in d["signin.inviteOnly"]
        assert "{rest}" in d["tester.line"]
    for text in (INVITE_LINE, "Your test is complete. Thank you!", "Tell us what you thought.", "Send feedback"):
        assert not DASH.search(text)


# --------------------------------------------------------------------------- no offers for testers
@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_testers_never_see_the_header_upgrade():
    active = "{access:'trial',trial:{state:'active',resumes_left:8,tester:true}}"
    ended = "{access:'preview',trial:{state:'ended',ended_reason:'time',tester:true}}"
    trial = "{access:'trial',trial:{state:'active',resumes_left:2}}"
    assert _node(f"[S.upgradeShown({active}), S.upgradeShown({ended}), S.upgradeShown({trial})]") == [False, False, True]


def test_no_credit_or_plan_offer_for_a_tester_in_app_js():
    assert "function testerOn()" in APP_JS
    top = APP_JS.split("async function openTopup(info) {", 1)[1][:400]
    assert 'if (testerOn()) { window.__planPrompt?.(info && info.what === "interview" ? "tester_interview" : "tester_resume"); return; }' in top
    assert 'tester_interview: ["r2.testerUsed", "You\'ve used your live interview for this test.", "plan.testerDoneP"' in APP_JS
    assert "PLAN_PROMPT_GO = /^tester_/.test(kind) ? \"feedback\"" in APP_JS
    assert 'up.hidden = !paid && testerOn();' in APP_JS
    assert 'T("upg.recordedUsedTester", "You\'ve used your recorded interviews for this test.")' in APP_JS
    assert 'if (err.data.upgrade && testerOn()) toast(text, testerFeedback(), 12000);' in APP_JS
    assert 'T("trial.chatUsedTester", "Chatting with Maud has ended for this test. Your resumes still work.")' in APP_JS
    assert 'if (kind === "trial_resumes_used" && testerOn()) return;' in APP_JS
    assert 'primary("r2Feedback", "plan.testerFeedback", "Send feedback")' in APP_JS
    assert 'if (data.reason === "tester_used" || data.reason === "tester_done") {' in APP_JS


def _usage(trial, access="trial", tis=0):
    return {"tier": "free", "access": access, "preview_size": 10, "avatar_seconds_left": 0,
            "trial_interview_seconds": tis, "trial": trial,
            "credit": {"balance_cents": 0, "next_expiry": None, "resume_cents": 150, "interview_cents": 1200,
                       "recorded_cents": 100}}


@pytest.mark.parametrize("access,reason", [("trial", "tester_used"), ("preview", "tester_done")])
def test_a_testers_used_live_interview_offers_feedback_not_credit(A, monkeypatch, access, reason):
    trial = {"state": "active" if access == "trial" else "ended", "resumes_left": 5, "resumes_total": 10, "tester": True,
             "ended_reason": None if access == "trial" else "time"}
    monkeypatch.setattr(A, "_broker_reachable", lambda: True)
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, _usage(trial, access)))
    st = A._round2_status()
    assert st["available"] is False and st["reason"] == reason and st["tester"] is True
    assert st["can_buy"] is False and st["packs"] == [] and st["offer"] is None
    assert "price_cents" not in st and "balance_cents" not in st


def test_a_tester_with_an_interview_left_can_start_it(A, monkeypatch):
    trial = {"state": "active", "resumes_left": 5, "resumes_total": 10, "tester": True, "ended_reason": None}
    monkeypatch.setattr(A, "_broker_reachable", lambda: True)
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, _usage(trial, tis=600)))
    st = A._round2_status()
    assert st["available"] is True and st["source"] == "trial" and st["minutes"] == 10


def test_the_new_tester_words_are_in_every_language():
    keys = ("trial.chatUsedTester", "r2.tileTesterUsed", "r2.testerUsed", "upg.buildsUsedTester",
            "upg.recordedUsedTester", "plan.testerResumesH")
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))
        for k in keys:
            assert d.get(k) and not DASH.search(d[k]), (lang, k)
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert en["r2.testerUsed"] == "You've used your live interview for this test."
