"""Delete account, the site-terms switch in Settings, and a forgotten passcode (2026-12-16).

Offline: the broker is replaced by monkeypatching _broker_post / _broker_get with the contract the
Worker exposes (POST /account/delete, GET /account/me, POST /account/email/start and /verify).
"""

from __future__ import annotations

import hashlib
import importlib
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("TAILOR_EDITION", raising=False)
    import ui.app as A
    importlib.reload(A)
    A.app.config.update(TESTING=True)
    yield A
    A._LOCK.reset()          # later tests share the loaded module: leave no passcode behind


class Broker:
    def __init__(self, table):
        self.table, self.calls = table, []

    def post(self, path, body):
        self.calls.append((path, body))
        return self.table.get(path, (404, None))

    def get(self, path):
        self.calls.append((path, None))
        return self.table.get(path, (404, None))


def _wire(A, monkeypatch, table):
    b = Broker(table)
    monkeypatch.setattr(A, "_broker_post", b.post)
    monkeypatch.setattr(A, "_broker_get", b.get)
    monkeypatch.setattr(A, "_account_token", lambda: None)          # no fresh account in tests
    return b


ME = {"/account/me": (200, {"account_id": "acct_1", "email": "kofi@example.com"})}


# ---------------------------------------------------------------- delete account (engine)
def test_delete_needs_this_accounts_email_and_changes_nothing_otherwise(A, monkeypatch):
    b = _wire(A, monkeypatch, dict(ME))
    A._save_cred("TAILOR_ACCOUNT_TOKEN", "tok_1")
    r = A.app.test_client().post("/api/account/delete", json={"email": "someone@example.com"})
    assert r.status_code == 400 and r.get_json()["error_code"] == "mismatch"
    assert ("/account/delete", {"email": "someone@example.com"}) not in b.calls
    assert A._cred("TAILOR_ACCOUNT_TOKEN") == "tok_1"


def test_delete_signs_out_and_erases_this_computer_by_default(A, monkeypatch):
    b = _wire(A, monkeypatch, {**ME, "/account/delete": (200, {"ok": True, "deleted": True})})
    erased = []
    monkeypatch.setattr(A, "_erase_local", lambda resumes: erased.append(resumes) or 7)
    A._save_cred("TAILOR_ACCOUNT_TOKEN", "tok_1")
    A._save_cred(A._ACCT_LINKED, "1")
    r = A.app.test_client().post("/api/account/delete", json={"email": " Kofi@Example.com "})
    assert r.status_code == 200 and r.get_json()["deleted"] is True
    assert ("/account/delete", {"email": "Kofi@Example.com"}) in b.calls
    assert A._cred("TAILOR_ACCOUNT_TOKEN") == "" and A._cred(A._ACCT_LINKED) == ""
    assert erased == [True]                                   # resumes and applications too


def test_delete_without_local_erase(A, monkeypatch):
    _wire(A, monkeypatch, {**ME, "/account/delete": (200, {"ok": True})})
    erased = []
    monkeypatch.setattr(A, "_erase_local", lambda resumes: erased.append(resumes) or 0)
    r = A.app.test_client().post("/api/account/delete", json={"email": "kofi@example.com", "erase_local": False})
    assert r.status_code == 200 and erased == []


def test_a_plan_that_could_not_be_cancelled_keeps_everything(A, monkeypatch):
    _wire(A, monkeypatch, {**ME, "/account/delete": (502, {"reason": "billing_unavailable"})})
    erased = []
    monkeypatch.setattr(A, "_erase_local", lambda resumes: erased.append(resumes) or 0)
    A._save_cred("TAILOR_ACCOUNT_TOKEN", "tok_1")
    r = A.app.test_client().post("/api/account/delete", json={"email": "kofi@example.com"})
    assert r.status_code == 502 and r.get_json()["error_code"] == "billing"
    assert "Stripe" not in r.get_json()["error"]
    assert A._cred("TAILOR_ACCOUNT_TOKEN") == "tok_1" and erased == []


def test_delete_needs_a_signed_in_account(A, monkeypatch):
    _wire(A, monkeypatch, {"/account/me": (200, {"account_id": "acct_1", "email": None})})
    r = A.app.test_client().post("/api/account/delete", json={"email": ""})
    assert r.status_code == 400 and r.get_json()["error_code"] == "no_account"


def test_memory_erase_still_reports_its_count(A, monkeypatch):
    monkeypatch.setattr(A, "_erase_local", lambda resumes: 3)
    r = A.app.test_client().post("/api/memory/erase", json={"resumes": True})
    assert r.get_json() == {"ok": True, "erased": 3, "resumes": True}


# ---------------------------------------------------------------- delete account (UI)
def _block(start_marker: str) -> str:
    i = HTML.index(start_marker)
    return HTML[i:HTML.index("\n  </div>\n", i)]


def test_delete_popup_reuses_the_upgrade_confirms_parts():
    pop = _block('<div class="upg welcome-overlay cf-ov" id="delAcct"')
    for part in ('class="welcome-pass cf"', 'class="welcome-pass-x"', 'class="welcome-pass-h"', 'class="welcome-pass-sub"',
                 'class="cf-lines"', 'class="cf-agree"', 'class="cf-err"', 'class="cf-btns"',
                 'class="btn btn-ghost cf-cancel"', 'class="btn btn-danger cf-go"', 'welcome-pass-foot cf-hint'):   # red, like GitHub's (12-23)
        assert part in pop, part
    assert 'id="delAcctLocal" checked' in pop                   # erase this computer: on by default
    assert "Any paid plan ends now. You can't undo this." in pop
    for bad in ("Stripe", "CV", "—", "–"):
        assert bad not in pop


def test_settings_has_the_delete_row_in_data_and_privacy():
    i = HTML.index('data-pane="data"')
    pane = HTML[i:HTML.index("</section>", i)]
    assert 'id="setDeleteRow"' in pane and 'id="setDeleteBtn"' in pane
    assert "/api/account/delete" in JS and "erase_local" in JS


# ---------------------------------------------------------------- the site-terms switch
def test_terms_switch_is_in_settings_applying_and_visible():
    i = HTML.index('data-pane="applying"')
    pane = HTML[i:HTML.index("</section>", i)]
    m = re.search(r'<div class="set-row">\s*<div class="set-row-t">\s*<div class="set-row-n" data-i18n="consent.terms">.*?id="setTerms"', pane, re.S)
    assert m, "the switch is a plain (visible) row of Settings, Applying"
    assert "data-agent-only" not in m.group(0)
    assert 'id="memTerms"' not in HTML                         # gone from the hidden agent card
    assert '["#setTerms", "terms"]' in JS


def test_the_switch_is_what_autofill_reads(A):
    c = A.app.test_client()
    assert A._accept_notices() is True                         # on by default (PR #533)
    assert c.post("/api/autoapply/consent", json={"terms": False}).get_json()["terms"]["on"] is False
    assert A._accept_notices() is False
    assert c.post("/api/autoapply/consent", json={"terms": True}).get_json()["terms"]["on"] is True
    assert A._accept_notices() is True


# ---------------------------------------------------------------- a forgotten passcode
def _marker(aid):
    return hashlib.sha256(aid.encode()).hexdigest()


def _locked_signed_in(A):
    A._LOCK.set_passcode("123456", {"TAILOR_ACCOUNT_TOKEN": "tok_old", "GITHUB_TOKEN": "ghp_x"})
    A._note_lock_account("acct_1")
    A._LOCK.lock()


def test_status_says_how_to_recover(A, monkeypatch):
    c = A.app.test_client()
    assert c.get("/api/lock/status").get_json()["recover"] == "key"            # community, no account
    monkeypatch.setenv("TAILOR_EDITION", "official")
    assert c.get("/api/lock/status").get_json()["recover"] == "support"
    _locked_signed_in(A)
    assert c.get("/api/lock/status").get_json()["recover"] == "email"
    assert A._LOCK.account() == _marker("acct_1")
    assert "acct_1" not in (A._DATA / "lock.json").read_text()                # only its hash


def test_account_status_and_sign_in_note_the_account_on_the_lock(A, monkeypatch):
    _wire(A, monkeypatch, {**ME, "/me/usage": (200, {})})
    A._LOCK.set_passcode("123456", {})
    A.app.test_client().get("/api/account/status")
    assert A._LOCK.account() == _marker("acct_1")
    A._LOCK.change("123456", "654321")                                         # a new passcode keeps it
    assert A._LOCK.account() == _marker("acct_1")


def test_forgot_clears_the_passcode_for_the_same_account(A, monkeypatch):
    b = _wire(A, monkeypatch, {"/account/email/start": (200, {"sent": True}),
                               "/account/email/verify": (200, {"token": "tok_new", "account_id": "acct_1",
                                                               "email": "kofi@example.com"})})
    _locked_signed_in(A)
    c = A.app.test_client()
    assert c.get("/api/records").status_code == 423
    assert c.post("/api/lock/forgot/start", json={"email": "kofi@example.com"}).status_code == 200
    r = c.post("/api/lock/forgot/verify", json={"email": "kofi@example.com", "code": "123 456"})
    assert r.status_code == 200 and r.get_json()["enabled"] is False
    assert ("/account/email/verify", {"email": "kofi@example.com", "code": "123456"}) in b.calls
    assert not (A._DATA / "lock.json").exists()                               # the sealed secrets are gone
    assert A._cred("TAILOR_ACCOUNT_TOKEN") == "tok_new" and A._cred("GITHUB_TOKEN") == ""
    assert c.get("/api/records").status_code != 423


def test_forgot_refuses_another_account_and_revokes_its_new_token(A, monkeypatch):
    _wire(A, monkeypatch, {"/account/email/verify": (200, {"token": "tok_other", "account_id": "acct_2",
                                                           "email": "other@example.com"})})
    revoked = []
    monkeypatch.setattr(A, "_broker_revoke_token", lambda t: revoked.append(t) or True)
    _locked_signed_in(A)
    c = A.app.test_client()
    r = c.post("/api/lock/forgot/verify", json={"email": "other@example.com", "code": "123456"})
    assert r.status_code == 403 and r.get_json()["error_code"] == "other_account"
    assert revoked == ["tok_other"]
    assert A._LOCK.enabled() and not A._LOCK.unlocked()
    assert c.post("/api/lock/unlock", json={"passcode": "123456"}).status_code == 200
    assert A._cred("TAILOR_ACCOUNT_TOKEN") == "tok_old"


def test_forgot_maps_a_wrong_code_and_is_off_without_an_account(A, monkeypatch):
    _wire(A, monkeypatch, {"/account/email/verify": (400, {"reason": "bad_code"})})
    c = A.app.test_client()
    A._LOCK.set_passcode("123456", {})
    A._LOCK.lock()
    r = c.post("/api/lock/forgot/start", json={"email": "kofi@example.com"})
    assert r.status_code == 400 and r.get_json()["error_code"] == "unavailable"   # no account known here
    A._LOCK.note_account(_marker("acct_1"))
    r = c.post("/api/lock/forgot/verify", json={"email": "kofi@example.com", "code": "000000"})
    assert r.status_code == 400 and r.get_json()["error_code"] == "bad_code"
    assert A._LOCK.enabled()


def test_lock_screen_offers_the_email_path():
    i = HTML.index('id="lockScreen"')
    scr = HTML[i:HTML.index("<!-- Sign in:", i)]
    for el in ('id="lockForgot"', 'id="lockResetEmailForm"', 'id="lockResetCodeForm"', 'id="lockResetBack"'):
        assert el in scr
    assert "/api/lock/forgot/start" in JS and "/api/lock/forgot/verify" in JS
