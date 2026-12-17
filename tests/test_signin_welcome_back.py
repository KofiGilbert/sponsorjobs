"""Welcome back (owner, 2026-12-17): signing out no longer shows the first-launch trial pitch.

Before, Sign out registered a fresh anonymous account, so the next screen was the first-launch one,
"Start your free trial / 7 days free. No card.", every time. Now this computer remembers (in the
git-ignored credentials file, never on the broker) that someone signed in here and the last email:

  * a brand-new install still opens on "Start your free trial";
  * after a sign-in (email code or Google) and a sign-out, the same screen opens, still required,
    but titled "Welcome back" with "Sign in to SponsorJobs." under it, the last email filled in
    (editable), and no trial lines;
  * Delete account forgets both, so the next screen is the trial one again.
"""
from __future__ import annotations

import importlib
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
LOCALES = ROOT / "ui" / "static" / "locales"

NONE = {"tier": "free", "access": "preview", "preview_size": 10,
        "trial": {"state": "none", "resumes_left": 3, "resumes_total": 3, "ended_reason": None}}


@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("TAILOR_EDITION", "official")
    for name in ("TAILOR_ACCOUNT_EMAIL_LINKED", "TAILOR_SIGNED_IN_HERE", "TAILOR_LAST_EMAIL",
                 "JOBS_SEARCH"):
        monkeypatch.delenv(name, raising=False)
    import ui.app as app_mod
    importlib.reload(app_mod)
    monkeypatch.setattr(app_mod, "_note_access", lambda val: None)    # no job list in these tests
    monkeypatch.setattr(app_mod, "_tou_accept", lambda via: True)
    monkeypatch.setattr(app_mod, "_broker_revoke_token", lambda tok: True)
    monkeypatch.setattr(app_mod, "_account_token", lambda: "t-anon")
    return app_mod


class Broker:
    """A fake broker: /account/me, /me/usage, /account/email/verify, /account/delete."""

    def __init__(self, email=None):
        self.email = email

    def get(self, path):
        if path == "/account/me":
            return 200, {"account_id": "acct-1", "email": self.email}
        if path == "/me/usage":
            return 200, NONE
        return 404, None

    def post(self, path, body):
        if path == "/account/email/verify":
            self.email = body["email"]
            return 200, {"token": "t-email", "email": body["email"], "account_id": "acct-1"}
        if path == "/account/delete":
            self.email = None
            return 200, {"ok": True}
        return 404, None


def _wire(A, monkeypatch, broker):
    monkeypatch.setattr(A, "_broker_get", broker.get)
    monkeypatch.setattr(A, "_broker_post", broker.post)
    return A.app.test_client()


def _screen_tag(html):
    return re.search(r'<div class="signin[^"]*" id="signinScreen"[^>]*>', html).group(0)


def _email_tag(html):
    return re.search(r'<input class="fld signin-input" id="signinEmail"[^>]*>', html).group(0)


def _sign_in_then_out(A, monkeypatch, broker, email="kofi@example.com"):
    c = _wire(A, monkeypatch, broker)
    r = c.post("/api/account/email/verify", json={"email": email, "code": "123456"})
    assert r.status_code == 200
    assert c.get("/api/account/status").get_json()["email"] == email
    assert c.post("/api/account/signout", json={}).status_code == 200
    broker.email = None                                         # a fresh anonymous account
    return c


# --------------------------------------------------------------------------- first launch
def test_a_brand_new_install_still_shows_the_free_trial(A, monkeypatch):
    c = _wire(A, monkeypatch, Broker())
    s = c.get("/api/account/status").get_json()
    assert s["signup_first"] is True and s["signin_back"] is False and s["last_email"] == ""
    html = c.get("/").get_data(as_text=True)
    tag = _screen_tag(html)
    assert 'class="signin is-first"' in tag and "is-back" not in tag
    assert "value=" not in _email_tag(html)


# --------------------------------------------------------------------------- after sign-out
def test_after_sign_in_and_sign_out_the_page_says_welcome_back(A, monkeypatch):
    c = _sign_in_then_out(A, monkeypatch, Broker())
    assert not A._cred("TAILOR_ACCOUNT_TOKEN") and not A._cred(A._ACCT_LINKED)   # really signed out
    s = c.get("/api/account/status").get_json()
    assert s["email"] is None
    assert s["signup_first"] is True                           # sign-in is still required
    assert s["signin_back"] is True and s["last_email"] == "kofi@example.com"
    html = c.get("/").get_data(as_text=True)
    tag = _screen_tag(html)
    assert 'class="signin is-first is-back"' in tag and " hidden" not in tag
    assert 'value="kofi@example.com"' in _email_tag(html)


def test_a_google_sign_in_remembers_the_email_from_the_next_account_read(A, monkeypatch):
    b = Broker()
    c = _wire(A, monkeypatch, b)
    A._adopt_account_token("t-google")                         # what /api/account/adopt does
    assert A._cred(A._SIGNED_IN_HERE) == "1" and not A._cred(A._LAST_EMAIL)
    b.email = "g@example.com"
    c.get("/api/account/status")
    assert A._cred(A._LAST_EMAIL) == "g@example.com"
    c.post("/api/account/signout", json={})
    b.email = None
    s = c.get("/api/account/status").get_json()
    assert s["signin_back"] is True and s["last_email"] == "g@example.com"


def test_the_last_email_follows_the_latest_sign_in(A, monkeypatch):
    b = Broker()
    _sign_in_then_out(A, monkeypatch, b, "one@example.com")
    c = _sign_in_then_out(A, monkeypatch, b, "two@example.com")
    assert c.get("/api/account/status").get_json()["last_email"] == "two@example.com"


def test_the_marker_lives_in_the_local_credentials_file_only(A, monkeypatch):
    _sign_in_then_out(A, monkeypatch, Broker())
    creds = A._CRED_FILE.read_text(encoding="utf-8")
    assert "TAILOR_SIGNED_IN_HERE=1" in creds and "TAILOR_LAST_EMAIL=kofi@example.com" in creds


def test_the_community_edition_never_says_welcome_back(A, monkeypatch):
    _sign_in_then_out(A, monkeypatch, Broker())
    monkeypatch.setenv("TAILOR_EDITION", "community")
    s = A.app.test_client().get("/api/account/status").get_json()
    assert s["signin_back"] is False and s["last_email"] == ""


# --------------------------------------------------------------------------- delete account
def test_deleting_the_account_forgets_it(A, monkeypatch):
    b = Broker()
    c = _wire(A, monkeypatch, b)
    c.post("/api/account/email/verify", json={"email": "kofi@example.com", "code": "123456"})
    assert A._cred(A._SIGNED_IN_HERE) == "1" and A._cred(A._LAST_EMAIL) == "kofi@example.com"
    r = c.post("/api/account/delete", json={"email": "kofi@example.com", "erase_local": False})
    assert r.status_code == 200 and r.get_json()["deleted"] is True
    assert not A._cred(A._SIGNED_IN_HERE) and not A._cred(A._LAST_EMAIL)
    s = c.get("/api/account/status").get_json()
    assert s["signup_first"] is True and s["signin_back"] is False and s["last_email"] == ""
    html = c.get("/").get_data(as_text=True)
    assert "is-back" not in _screen_tag(html) and "value=" not in _email_tag(html)


# --------------------------------------------------------------------------- the screen
def test_the_markup_has_the_two_returning_lines_and_keeps_the_rest():
    html = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
    start = html.split('id="signinStart"', 1)[1].split('id="signinCode"', 1)[0]
    assert '<span class="signin-t-back" data-i18n="signin.backTitle">Welcome back</span>' in start
    assert '<p class="signin-sub signin-back-sub" data-i18n="signin.backSub">Sign in to SponsorJobs.</p>' in start
    for kept in ('id="signinGoogle"', 'id="signinEmailForm"', 'data-i18n="signin.firstTitle"',
                 'data-i18n="signin.firstSub"'):
        assert kept in start


def test_css_swaps_the_trial_lines_for_welcome_back_only_on_the_required_screen():
    assert ".signin .signin-t-back, .signin .signin-back-sub { display: none; }" in CSS
    assert (".signin.is-first.is-back .signin-t-first, .signin.is-first.is-back .signin-first-sub"
            " { display: none; }") in CSS
    assert ".signin.is-first.is-back .signin-t-back { display: inline; }" in CSS
    assert ".signin.is-first.is-back .signin-back-sub { display: block; }" in CSS


def test_the_page_follows_the_account_and_fills_the_email_only_when_empty():
    fn = APP_JS.split("function signinBack() {", 1)[1][:500]
    assert "SJ_ACCT ? !!SJ_ACCT.signin_back" in fn
    assert 'signinEl.classList.toggle("is-back", back);' in fn
    assert "if (back && em && !em.value && last) em.value = last;" in fn
    op = APP_JS.split("function openSignin(buy) {", 1)[1][:300]
    assert op.index('toggle("is-first", signupFirstDue());') < op.index("signinBack();")
    sync = APP_JS.split("function syncSignupFirst() {", 1)[1][:400]
    assert 'signinEl.classList.add("is-first"); signinBack();' in sync


def test_the_two_new_lines_in_every_locale():
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert en["signin.backTitle"] == "Welcome back"
    assert en["signin.backSub"] == "Sign in to SponsorJobs."
    langs = sorted(LOCALES.glob("*.json"))
    assert {f.stem for f in langs} >= {"en", "de", "es", "fr", "pt"}
    for f in langs:
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in ("signin.backTitle", "signin.backSub"):
            assert d.get(k), (f.name, k)
            assert "—" not in d[k] and "–" not in d[k], (f.name, k)
            assert "CV" not in d[k] and "7 " not in d[k], (f.name, k)
