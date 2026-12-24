"""What a failure tells the person (the pop-up audit, 2026-12-24).

a. "You're offline" only when this computer really has no internet. A timeout or a dropped
   connection to our service or a job site, while online, is ours: "Something went wrong on our
   side".
b. The old own-key screens are not guessed from an error's wording any more (no "credit ran out",
   no "too many requests", no "Anthropic is busy"). Our own busy service says "SponsorJobs is busy".
c. A raw error (a traceback, a library's own text, a status code) never reaches the person: the
   engine logs it and the page shows one plain sentence.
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
LOCALES = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (ROOT / "ui" / "static" / "locales").glob("*.json")}


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as app_mod
    importlib.reload(app_mod)
    return app_mod


def _guarded(A, exc):
    @A._guard
    def boom():
        raise exc
    with A.app.test_request_context():
        resp, status = boom()
    return resp.get_json(), status


# --------------------------------------------------------------------------- a. offline is offline
def test_a_timeout_while_online_is_ours_not_offline(A, monkeypatch):
    import requests
    monkeypatch.setattr(A, "_machine_online", lambda: True)
    for exc in (TimeoutError("timed out"), requests.exceptions.ReadTimeout("read timed out"),
                requests.exceptions.ConnectionError("Max retries exceeded"), ConnectionResetError(54, "reset")):
        assert A._classify_outage(exc) == "our_side", exc
    body, status = _guarded(A, TimeoutError("The read operation timed out"))
    assert status == 503 and body == {"error": A.OUR_SIDE_TEXT, "reason": "our_side"}
    assert A.OUR_SIDE_TEXT == "Something went wrong on our side. Try again in a little while."


def test_offline_only_when_the_computer_has_no_internet(A, monkeypatch):
    import socket
    monkeypatch.setattr(A, "_machine_online", lambda: False)
    assert A._classify_outage(socket.gaierror(8, "nodename nor servname provided")) == "offline"
    body, status = _guarded(A, ConnectionRefusedError(61, "Connection refused"))
    assert status == 503 and body["reason"] == "offline" and body["error"] == A.OFFLINE_TEXT


def test_a_missing_file_or_a_plain_bug_is_not_an_outage(A, monkeypatch):
    monkeypatch.setattr(A, "_machine_online", lambda: False)      # even offline, a missing file is not "offline"
    for exc in (FileNotFoundError(2, "No such file"), PermissionError(13, "denied"), KeyError("x"),
                RuntimeError("something else")):
        assert A._classify_outage(exc) == "", exc


def test_the_connectivity_check_is_quick_and_remembered(A, monkeypatch):
    import socket
    calls = []

    def refuse(addr, timeout=None):
        calls.append((addr, timeout))
        raise OSError("no route")
    monkeypatch.setattr(socket, "create_connection", refuse)
    A._ONLINE.clear()
    assert A._machine_online() is False and A._machine_online() is False
    assert len(calls) == 2 and all(t <= 2 for _, t in calls)          # two addresses once, then remembered


def test_the_page_has_its_our_side_screen():
    i = APP_JS.index("  const OUTAGE = {")
    table = APP_JS[i:APP_JS.index("\n  };", i)]
    assert 'our_side: {' in table and '"outage.ourSide.h", h: "Something went wrong on our side"' in table
    assert 'offline: {' in table and '"Reconnect to the internet and try again."' in table
    for code, d in LOCALES.items():
        assert d.get("outage.ourSide.h") and d.get("outage.ourSide.p"), code


# --------------------------------------------------------------------------- b. no own-key guessing
def test_no_own_key_screens_are_guessed_from_wording(A, monkeypatch):
    monkeypatch.setattr(A, "_machine_online", lambda: True)

    class Status(Exception):
        def __init__(self, msg, code):
            super().__init__(msg)
            self.status_code = code
    for exc in (RuntimeError("Your credit balance is too low to access the API"), RuntimeError("billing quota"),
                RuntimeError("rate limit exceeded"), RuntimeError("Overloaded"), Status("x", 429), Status("x", 402),
                Status("x", 529), Status("x", 401), RuntimeError("authentication failed")):
        assert A._classify_outage(exc) not in ("no_credit", "rate_limited", "no_key", "busy"), exc
    assert "no_credit" not in A._FAILURE_TEXT and "rate_limited" not in A._FAILURE_TEXT


def test_the_old_screens_and_their_words_are_gone():
    i = APP_JS.index("  const OUTAGE = {")
    table = APP_JS[i:APP_JS.index("\n  };", i)]
    for gone in ("no_credit:", "rate_limited:", "no_key:", "Anthropic", "model", "allowance", "packages",
                 "alerted", "having a moment"):
        assert gone not in table, gone
    assert '"outage.busy.h", h: "SponsorJobs is busy"' in table and 'p: "Wait a moment, then try again."' in table
    for code, d in LOCALES.items():
        for k in d:
            assert not re.match(r"outage\.(noCredit|rateLimited|noKey|aiCompany|aiTransient)\b", k), (code, k)
    en = LOCALES["en"]
    assert (en["outage.busy.h"], en["outage.busy.p"]) == ("SponsorJobs is busy", "Wait a moment, then try again.")


def test_our_busy_service_says_sponsorjobs_is_busy():
    import llm.broker_client as bc
    assert bc.AI_TRANSIENT_TEXT == "SponsorJobs is busy. Wait a moment, then try again."
    assert bc.AI_COMPANY_TEXT == "Something went wrong on our side. Try again in a little while."


# --------------------------------------------------------------------------- c. no raw errors
@pytest.mark.parametrize("exc", [
    KeyError("record_id"),
    ValueError("invalid literal for int() with base 10: 'abc'"),
    json.JSONDecodeError("Expecting value", "x", 0),
    RuntimeError("Traceback (most recent call last):\n  File \"x.py\", line 3"),
    AttributeError("'NoneType' object has no attribute 'get'"),
    RuntimeError("HTTP 500 from https://example.test/api"),
    OSError(2, "No such file or directory"),
])
def test_raw_exception_text_never_reaches_the_person(A, monkeypatch, exc):
    monkeypatch.setattr(A, "_machine_online", lambda: True)
    body, status = _guarded(A, exc)
    assert body["error"] == A.GENERIC_ERROR_TEXT == "Something went wrong. Try again."
    assert status == 400 and "reason" not in body


def test_messages_written_for_the_person_stay(A):
    for exc in (ValueError("Pick Auto, Assisted or Hybrid."), RuntimeError("No active session. Start a new resume first."),
                A.UserError("That email doesn't look right."),
                A.Unavailable("no_account", "Couldn't set up your account. Try again in a little while.")):
        body, _ = _guarded(A, exc)
        assert body["error"] == str(exc), exc


def test_the_page_never_shows_a_status_code_or_raw_text():
    assert '"HTTP " + r.status' not in APP_JS
    assert "const err = new Error(userErrorText(data.error));" in APP_JS
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    i = APP_JS.index("  const RAW_ERROR = ")
    j = APP_JS.index("  window.SJUserError", i)
    src = ("const outageText = (k, f) => f;\n" + APP_JS[i:j] +
           "\nconsole.log(JSON.stringify(process.argv.slice(1).map(userErrorText)));")
    cases = ["", "HTTP 500", "Traceback (most recent call last)", "KeyError: 'x'", "[Errno 61] Connection refused",
             "Request failed with status code 502", "<html>Bad gateway</html>", "x" * 400,
             "Pick Auto, Assisted or Hybrid.", "That email doesn't look right."]
    out = json.loads(subprocess.run([node, "-e", src, *cases], capture_output=True, text=True, check=True).stdout)
    generic = "Something went wrong. Try again."
    assert out[:8] == [generic] * 8
    assert out[8:] == ["Pick Auto, Assisted or Hybrid.", "That email doesn't look right."]
