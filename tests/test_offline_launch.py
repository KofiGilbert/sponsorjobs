"""Opened with no internet on a signed-in computer: Maud still comes, and the account is asked
for again by itself (the owner opened v0.1.12 offline on 2026-12-25 and Maud was missing)."""
from __future__ import annotations

import importlib
from pathlib import Path

import pytest

JS = (Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js").read_text(encoding="utf-8")


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("TAILOR_ACCOUNT_TOKEN", "t-1")
    monkeypatch.delenv("TAILOR_ACCOUNT_EMAIL_LINKED", raising=False)
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    return mod


def _status(A, monkeypatch, code, online=False):
    monkeypatch.setattr(A, "_broker_get_once", lambda path: (code, None))
    monkeypatch.setattr(A, "_machine_online", lambda: online)
    return A.app.test_client().get("/api/account/status").get_json()


def test_no_internet_on_a_signed_in_computer_is_not_a_sign_out(A, monkeypatch):
    A._note_email_linked(True)
    s = _status(A, monkeypatch, 0)
    assert s["linked"] is True and s["reachable"] is False and s["online"] is False
    assert s["email"] is None


def test_our_own_outage_is_never_called_offline(A, monkeypatch):
    A._note_email_linked(True)
    assert _status(A, monkeypatch, 0, online=True)["online"] is True
    s = _status(A, monkeypatch, 503)
    assert s["linked"] is True and s["online"] is True


def test_signed_out_or_refused_stays_signed_out(A, monkeypatch):
    assert _status(A, monkeypatch, 0)["linked"] is False       # never signed in here
    A._note_email_linked(True)
    assert _status(A, monkeypatch, 401)["linked"] is False     # the account's token was refused


def test_the_page_keeps_maud_and_asks_again():
    gate = JS[JS.index("function orbGated() {"):JS.index("function orbSendBoot() {")]
    assert gate.index('up("signinScreen")') < gate.index("SJ_ACCT.linked) return false;") < gate.index("!SJ_ACCT.email")
    assert "SJ_ACCT.reachable === false) acctRetry = setTimeout(loadAccount, 10000);" in JS
    assert 'window.addEventListener("online", () => loadAccount());' in JS


# --------------------------------------------------------------------------- the no-internet line
def test_the_offline_line_is_on_every_page_and_in_every_language():
    import json
    ui = Path(__file__).resolve().parents[1] / "ui"
    html = (ui / "templates" / "index.html").read_text(encoding="utf-8")
    assert '<p class="net-bar" id="netBar" role="status" hidden></p>' in html
    # inside the page column and ahead of every view, so the views can move down for it
    assert html.index('<main class="main">') < html.index('id="netBar"') < html.index('id="view-dashboard"')
    css = (ui / "static" / "styles.css").read_text(encoding="utf-8")
    assert ".net-bar:not([hidden]) ~ .view { top: 38px; }" in css
    for f in (ui / "static" / "locales").glob("*.json"):
        words = json.loads(f.read_text(encoding="utf-8"))
        assert words.get("net.off") and words.get("net.back"), f.name


def test_the_offline_line_follows_the_connection():
    paint = JS[JS.index("function netPaint() {"):JS.index("async function loadAccount() {")]
    assert "navigator.onLine === false || !!(SJ_ACCT && SJ_ACCT.online === false)" in paint
    load = JS[JS.index("async function loadAccount() {"):]
    assert load.index("netPaint();") < load.index("paintIdentity();")
