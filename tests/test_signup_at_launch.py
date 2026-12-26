"""Sign up first (owner, 2026-12-08): the free trial starts at first launch.

After a fresh install the official app opened on Home in the 10-job preview, because the account had
no email and so the trial never started. Now the official app opens on the existing sign-in screen,
before Home, whenever the account has no email:

  * titled "Start your free trial" with one line under it ("7 days free. No card."), no close
    button, and Esc does nothing; everything else on the screen as before;
  * confirming the email (or Google) closes it and lands on Home with the trial running, the
    account read again so the gates, the plan label and the Jobs board follow without a restart;
  * an account with an email never sees it, nor a running or ended trial, nor a plan; signing out
    shows it again; the community edition never shows it;
  * the broker unreachable at launch still shows it (it needs the network anyway), unless this
    computer is known to be signed in to an email account;
  * opened from the account menu or a gate any other time it stays "Sign in to SponsorJobs".
"""
from __future__ import annotations

import importlib
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
LOCALES = ROOT / "ui" / "static" / "locales"

NONE = {"tier": "free", "access": "preview", "preview_size": 10,
        "trial": {"state": "none", "resumes_left": 3, "resumes_total": 3, "ended_reason": None}}
ACTIVE = {"tier": "free", "access": "trial",
          "trial": {"state": "active", "ends_at": 1_900_000_000, "resumes_left": 3, "resumes_total": 3}}
ENDED = {"tier": "free", "access": "preview", "trial": {"state": "ended", "ended_reason": "time"}}
PAID = {"tier": "standard", "access": "paid", "trial": {"state": "none"}}


@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("TAILOR_EDITION", "official")
    monkeypatch.delenv("TAILOR_ACCOUNT_EMAIL_LINKED", raising=False)
    monkeypatch.delenv("JOBS_SEARCH", raising=False)
    import ui.app as app_mod
    importlib.reload(app_mod)
    monkeypatch.setattr(app_mod, "_note_access", lambda val: None)    # no job list in these tests
    return app_mod


class Broker:
    """A fake broker for /account/me and /me/usage. status 0 = unreachable."""

    def __init__(self, email=None, usage=None, status=200):
        self.email, self.usage, self.status = email, usage or NONE, status

    def get(self, path):
        if self.status != 200:
            return self.status, None
        if path == "/account/me":
            return 200, {"account_id": "acct-1", "email": self.email}
        if path == "/me/usage":
            return 200, self.usage
        return 404, None


def _status(A, monkeypatch, broker):
    monkeypatch.setattr(A, "_broker_get", broker.get)
    return A.app.test_client().get("/api/account/status").get_json()


# --------------------------------------------------------------------------- who sees it
def test_a_fresh_account_with_no_email_is_asked_first(A, monkeypatch):
    s = _status(A, monkeypatch, Broker())
    assert s["email"] is None and s["signup_first"] is True


@pytest.mark.parametrize("usage", [NONE, ACTIVE, PAID])
def test_an_account_with_an_email_never_sees_it(A, monkeypatch, usage):
    s = _status(A, monkeypatch, Broker(email="a@b.co", usage=usage))
    assert s["email"] == "a@b.co" and s["signup_first"] is False


@pytest.mark.parametrize("usage", [ACTIVE, ENDED, PAID])
def test_a_running_or_ended_trial_or_a_plan_never_sees_it(A, monkeypatch, usage):
    # an ended trial is the existing See plans path; a plan bought on this device before it had an
    # email keeps the app open
    assert _status(A, monkeypatch, Broker(usage=usage))["signup_first"] is False


def test_the_community_edition_never_sees_it(A, monkeypatch):
    monkeypatch.setenv("TAILOR_EDITION", "community")
    assert _status(A, monkeypatch, Broker())["signup_first"] is False


def test_the_broker_unreachable_still_shows_it(A, monkeypatch):
    s = _status(A, monkeypatch, Broker(status=0))
    assert s["email"] is None and s["reachable"] is False and s["signup_first"] is True


def test_a_failing_broker_shows_it_too(A, monkeypatch):
    assert _status(A, monkeypatch, Broker(status=502))["signup_first"] is True


def test_signed_in_and_offline_is_not_asked_again(A, monkeypatch):
    _status(A, monkeypatch, Broker(email="a@b.co"))             # remembered on this computer
    assert A._cred(A._ACCT_LINKED) == "1"
    s = _status(A, monkeypatch, Broker(status=0))
    assert s["signup_first"] is False


def test_the_email_code_and_google_remember_the_email_account(A, monkeypatch):
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (200, {"token": "t-email", "email": body["email"]}))
    monkeypatch.setattr(A, "_tou_accept", lambda via: True)
    r = A.app.test_client().post("/api/account/email/verify", json={"email": "a@b.co", "code": "123456"})
    assert r.status_code == 200 and A._cred(A._ACCT_LINKED) == "1"
    # Google sign-in adopts the token through the same remember step
    src = Path(A.__file__).read_text(encoding="utf-8")
    assert "_adopt_account_token(token)" in src.split("def account_adopt():", 1)[1].split("\n@app.", 1)[0]
    step = src.split("def _adopt_account_token(", 1)[1].split("\ndef ", 1)[0]
    assert step.index('_save_cred("TAILOR_ACCOUNT_TOKEN", token)') < step.index("_note_email_linked(True)")


def test_signing_out_shows_it_again(A, monkeypatch):
    b = Broker(email="a@b.co")
    assert _status(A, monkeypatch, b)["signup_first"] is False
    monkeypatch.setattr(A, "_broker_revoke_token", lambda tok: True)
    monkeypatch.setattr(A, "_account_token", lambda: "t-anon")
    assert A.app.test_client().post("/api/account/signout", json={}).status_code == 200
    assert not A._cred(A._ACCT_LINKED)
    b.email = None                                              # a fresh anonymous account
    assert _status(A, monkeypatch, b)["signup_first"] is True
    assert _status(A, monkeypatch, Broker(status=0))["signup_first"] is True


# --------------------------------------------------------------------------- the first paint
def _page(A):
    return A.app.test_client().get("/").get_data(as_text=True)


def _screen_tag(html):
    return re.search(r'<div class="signin[^"]*" id="signinScreen"[^>]*>', html).group(0)


def test_the_official_app_paints_it_from_the_first_frame(A):
    tag = _screen_tag(_page(A))
    assert 'class="signin is-first"' in tag and " hidden" not in tag


def test_signed_in_on_this_computer_or_community_paints_home(A, monkeypatch):
    A._save_cred(A._ACCT_LINKED, "1")
    tag = _screen_tag(_page(A))
    assert "is-first" not in tag and tag.endswith(" hidden>")
    A._revoke_cred(A._ACCT_LINKED)
    monkeypatch.setenv("TAILOR_EDITION", "community")
    tag = _screen_tag(_page(A))
    assert "is-first" not in tag and tag.endswith(" hidden>")


# --------------------------------------------------------------------------- the screen
def test_the_screen_markup_keeps_everything_and_adds_two_lines():
    start = INDEX.split('id="signinStart"', 1)[1].split('id="signinCode"', 1)[0]
    assert 'data-i18n="signin.title">Sign in to SponsorJobs<' in start
    assert 'data-i18n="signin.firstTitle">Start your free trial<' in start
    assert '<p class="signin-sub signin-first-sub" data-i18n="signin.firstSub">7 days free. No card.</p>' in start
    for kept in ('id="signinGoogle"', 'id="signinEmailForm"', 'data-i18n="signin.fine"', 'id="signinTerms"'):
        assert kept in start
    # the sub line sits right under the heading
    assert start.index('id="signinH"') < start.index("signin-first-sub") < start.index('id="signinGoogle"')


def test_first_launch_hides_the_close_button_and_swaps_the_title_in_css():
    assert ".signin .signin-t-first, .signin .signin-first-sub { display: none; }" in CSS
    assert ".signin.is-first .signin-t, .signin.is-first .signin-x { display: none; }" in CSS
    assert ".signin.is-first .signin-first-sub { display: block; }" in CSS


def test_esc_and_the_close_button_do_nothing_on_first_launch():
    assert '$("#signinClose")?.addEventListener("click", () => { if (!signinFirst()) closeSignin(); });' in APP_JS
    esc = APP_JS.split('if (e.key !== "Escape" || !signinEl || signinEl.hidden) return;', 1)[1][:300]
    assert esc.index("if (signinFirst())") < esc.index("closeSignin();")
    assert "e.stopImmediatePropagation(); return; }" in esc


def test_the_mode_comes_from_the_account_and_only_the_account():
    due = APP_JS.split("function signupFirstDue() {", 1)[1][:300]
    assert "if (SJ_ACCT) return !!SJ_ACCT.signup_first && !ACCT_EMAIL;" in due
    op = APP_JS.split("function openSignin(buy) {", 1)[1][:300]
    assert 'signinEl?.classList.toggle("is-first", signupFirstDue());' in op
    # the account is read on open, after sign-in and after sign-out: each time the screen follows
    acct = APP_JS.split("async function loadAccount() {", 1)[1][:1400]
    assert acct.index("paintTrialLines();") < acct.index("syncSignupFirst();")


def test_after_sign_in_it_lands_on_home_with_the_board_read_again():
    body = APP_JS.split("async function signedIn() {", 1)[1][:900]
    assert body.index("await loadAccount();") < body.index('data-nav="dashboard"]\')?.click();')
    acct = APP_JS.split("async function loadAccount() {", 1)[1][:1600]
    assert 'if ($("#view-dashboard")?.classList.contains("is-active")) loadHomeToday();' in acct
    assert 'if ($("#view-jobs")?.classList.contains("is-active")) loadPage(1);' in acct


def test_the_two_new_words_in_every_locale():
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert en["signin.firstTitle"] == "Start your free trial"
    assert en["signin.firstSub"] == "7 days free. No card."
    langs = sorted(LOCALES.glob("*.json"))
    assert {f.stem for f in langs} >= {"en", "de", "es", "fr", "pt"}
    for f in langs:
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in ("signin.firstTitle", "signin.firstSub"):
            assert d.get(k), (f.name, k)
            assert "—" not in d[k] and "–" not in d[k], (f.name, k)
            assert "CV" not in d[k], (f.name, k)
        assert d["signin.firstSub"].startswith("7 "), f.name


# --------------------------------------------------------------------------- the board after it
def test_a_trial_that_starts_drops_the_cached_preview_search(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    import ui.app as A
    importlib.reload(A)

    class SF:
        preview_only = True
        refreshed = []

        def set_preview(self, on):
            self.preview_only = on

        def start_refresh(self, force=False):
            self.refreshed.append(force)
    sf = SF()
    monkeypatch.setattr(A, "_feed_base_url", lambda: "https://b.example/v1/feed")
    monkeypatch.setattr(A, "_static_feed", lambda: sf)
    A._ACCESS_CACHE.update(at=0.0, val=None, seen=None)       # never read before this launch
    A._REMOTE_SEARCH["k"] = object()                           # a 10-row preview page kept
    A._note_access(A._access_from_usage(ACTIVE))
    assert sf.preview_only is False and sf.refreshed == [True]
    assert A._REMOTE_SEARCH == {}
