"""The engine's per-launch session token and the sign-in nonce (ui/app.py _session_gate,
_new_signin_nonce / _take_signin_nonce).

The desktop shell starts the engine with TAILOR_SESSION_TOKEN and sets the same value as a cookie
on its own window; with the variable set, every engine request must carry it (cookie, or the
X-Tailor-Session header the shell's own code sends). Without it the engine behaves as before,
which the rest of the suite relies on.
"""

from __future__ import annotations

import importlib

import pytest

TOKEN = "t" * 64
HOST = "127.0.0.1:57000"
COOKIE = "sj_session_57000"


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.delenv("TAILOR_SESSION_TOKEN", raising=False)
    import ui.app as A
    importlib.reload(A)
    A.app.config.update(TESTING=True)
    return A


@pytest.fixture
def S(A, monkeypatch):
    """The engine as the desktop shell runs it: a session token is set."""
    monkeypatch.setenv("TAILOR_SESSION_TOKEN", TOKEN)
    return A


def _c(A, cookie: str | None = None):
    c = A.app.test_client()
    if cookie is not None:
        c.set_cookie(COOKIE, cookie, domain="127.0.0.1")
    return c


def _get(c, path, **kw):
    return c.get(path, base_url=f"http://{HOST}", **kw)


def _post(c, path, **kw):
    return c.post(path, base_url=f"http://{HOST}", **kw)


# ---------------------------------------------------------------- the session token
def test_without_the_variable_nothing_changes(A):
    assert _get(_c(A), "/api/health").status_code == 200
    assert _get(_c(A), "/").status_code == 200


@pytest.mark.parametrize("path", ["/api/health", "/api/memory", "/api/account/status",
                                  "/api/extension/status", "/api/lock/status"])
def test_reads_without_the_token_are_refused(S, path):
    r = _get(_c(S), path)
    assert r.status_code == 403 and r.get_json()["reason"] == "no_session"


@pytest.mark.parametrize("path,kw", [
    ("/api/memory/erase", {"data": "x=1", "content_type": "application/x-www-form-urlencoded"}),
    ("/api/memory/erase", {"data": "x", "content_type": "text/plain"}),
    ("/api/lock/lock", {}),
    ("/api/open", {"json": {"u": "https://example.com/"}}),
    ("/api/account/signout", {"json": {}}),
])
def test_writes_without_the_token_are_refused(S, monkeypatch, path, kw):
    import webbrowser
    monkeypatch.setattr(webbrowser, "open", lambda u: pytest.fail("must not open"))
    r = _post(_c(S), path, **kw)
    assert r.status_code == 403


def test_a_wrong_token_is_refused(S):
    assert _get(_c(S, cookie="nope"), "/api/health").status_code == 403
    assert _get(_c(S), "/api/health", headers={"X-Tailor-Session": "nope"}).status_code == 403
    assert _get(_c(S, cookie=TOKEN[:-1]), "/api/health").status_code == 403


def test_the_cookie_or_the_header_lets_requests_through(S):
    assert _get(_c(S, cookie=TOKEN), "/api/health").status_code == 200
    assert _get(_c(S), "/api/health", headers={"X-Tailor-Session": TOKEN}).status_code == 200


def test_the_cookie_is_per_port(S):
    """A cookie for another engine port (the dev app beside the installed one) does not count."""
    c = S.app.test_client()
    c.set_cookie("sj_session_57010", TOKEN, domain="127.0.0.1")
    assert _get(c, "/api/health").status_code == 403
    assert c.get("/api/health", base_url="http://127.0.0.1:57010").status_code == 200


def test_the_open_route_works_with_the_token(S, monkeypatch):
    import webbrowser
    opened = []
    monkeypatch.setattr(webbrowser, "open", lambda u: opened.append(u) or True)
    r = _post(_c(S, cookie=TOKEN), "/api/open", json={"u": "https://example.com/"})
    assert r.status_code == 200 and opened == ["https://example.com/"]


def test_static_files_and_sign_in_pages_need_no_token(S):
    assert _get(_c(S), "/static/styles.css").status_code == 200
    assert _get(_c(S), "/account/google/done?via=browser").status_code == 200
    assert _get(_c(S), "/github/app/done").status_code == 200


def test_the_app_page_outside_the_app_window_says_where_to_go(S):
    body = _get(_c(S), "/").get_data(as_text=True)
    assert "sponsorjobs://open" in body and "own window" in body
    assert "Payment received" in _get(_c(S), "/?checkout=success").get_data(as_text=True)
    # the app window itself gets the app
    inside = _get(_c(S, cookie=TOKEN), "/").get_data(as_text=True)
    assert "sponsorjobs://open" not in inside


def test_the_extension_routes_keep_their_own_header(S):
    key = S._extension_key()
    # profile autofill is an extension route: the paired key gets it past the session check ...
    assert _get(_c(S), "/api/profile/autofill", headers={"X-Tailor-Extension": key}).status_code == 200
    assert _get(_c(S), "/api/sponsors/status", headers={"X-Tailor-Extension": key}).status_code == 200
    # ... but the header opens nothing else
    assert _get(_c(S), "/api/memory", headers={"X-Tailor-Extension": key}).status_code == 403
    assert _post(_c(S), "/api/memory/erase", headers={"X-Tailor-Extension": key}).status_code == 403


@pytest.mark.parametrize("value", ["1", "x" * 40, "sjx_" + "a" * 32])
def test_an_extension_header_without_this_installs_key_is_refused(S, value):
    """Any local program can send the header's name; only the paired extension has the key."""
    for path in ("/api/profile/autofill", "/api/sponsors/status", "/api/tracking/summary"):
        r = _get(_c(S), path, headers={"X-Tailor-Extension": value})
        assert r.status_code == 403 and r.get_json()["reason"] == "not_paired"
    r = _post(_c(S), "/api/profile/draft", json={}, headers={"X-Tailor-Extension": value, "Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403 and r.get_json()["reason"] == "not_paired"


def test_the_pairing_key_is_per_install_and_only_the_app_window_reads_it(S, tmp_path):
    key = S._extension_key()
    assert key.startswith("sjx_") and len(key) >= 30 and S._extension_key() == key
    f = tmp_path / "data" / "extension_key"
    assert f.read_text().strip() == key
    import os
    import stat
    if os.name == "posix":
        assert stat.S_IMODE(f.stat().st_mode) == 0o600
    assert _get(_c(S, cookie=TOKEN), "/api/extension/key").get_json() == {"key": key}
    assert _get(_c(S), "/api/extension/key").status_code == 403
    assert _get(_c(S), "/api/extension/key", headers={"X-Tailor-Extension": key}).status_code == 403


def test_header_only_autofill_gets_just_what_the_extension_fills(S):
    """Without the session, the extension header reads only what extension/autofill.js uses:
    no work history, schools, other addresses or a tailored record."""
    r = _get(_c(S), "/api/profile/autofill?record_id=1", headers={"X-Tailor-Extension": S._extension_key()})
    assert r.status_code == 200
    assert set(r.get_json()) == set(S._EXTENSION_AUTOFILL_KEYS)
    full = _get(_c(S, cookie=TOKEN), "/api/profile/autofill", headers={"X-Tailor-Extension": "1"})
    assert {"history", "education", "other_emails", "answers"} <= set(full.get_json())


@pytest.mark.parametrize("path", ["/api/profile/autofill", "/api/autofill/applied",
                                  "/api/autofill/confirm-check", "/api/autoapply/fill-report"])
def test_shell_only_extension_writes_need_the_session(S, path):
    """The Chrome extension never makes these calls; the shell sends its token with them."""
    hdr = {"X-Tailor-Extension": "1"}
    assert _post(_c(S), path, json={}, headers=hdr).status_code == 403
    r = _post(_c(S), path, json={}, headers=dict(hdr, **{"X-Tailor-Session": TOKEN}))
    assert r.status_code != 403 or r.get_json().get("reason") != "no_session"


# ---------------------------------------------------------------- launchers that open a window
def test_a_launcher_without_a_token_makes_one_and_hands_it_over_once(A, monkeypatch):
    monkeypatch.setenv("TAILOR_SESSION_TOKEN", "")
    monkeypatch.delenv("TAILOR_DEV_NO_SESSION", raising=False)
    boot = A._launch_session()
    token = A._session_token()
    assert boot.startswith("/session/start?code=") and len(token) >= 32
    c = _c(A)
    assert _get(c, "/api/health").status_code == 403           # the engine is closed now
    r = _get(c, boot)
    assert r.status_code == 303 and r.headers["Location"] == "/"
    sc = r.headers["Set-Cookie"]
    assert sc.startswith(f"{COOKIE}={token}") and "HttpOnly" in sc and "SameSite=Strict" in sc
    assert _get(c, "/api/health").status_code == 200           # the window's cookie works
    assert _get(_c(A), boot).status_code == 403                # the code works once
    assert _get(_c(A), "/session/start?code=guess").status_code == 403
    assert _get(_c(A), "/session/start").status_code == 403


def test_the_dev_switch_keeps_a_source_engine_open(A, monkeypatch):
    monkeypatch.setenv("TAILOR_SESSION_TOKEN", "")
    monkeypatch.setenv("TAILOR_DEV_NO_SESSION", "1")
    assert A._launch_session() == "" and A._session_token() == ""
    assert _get(_c(A), "/api/health").status_code == 200


def test_run_ui_opens_the_browser_at_the_one_time_address(A, monkeypatch):
    import threading
    import webbrowser
    import run_ui
    monkeypatch.setenv("TAILOR_SESSION_TOKEN", "")
    monkeypatch.delenv("TAILOR_DEV_NO_SESSION", raising=False)
    opened = []
    monkeypatch.setattr(webbrowser, "open", lambda u: opened.append(u))
    monkeypatch.setattr(threading, "Timer", lambda _t, fn: type("T", (), {"start": lambda self: fn()})())
    monkeypatch.setattr(run_ui, "start_auto_updater", lambda: None)
    monkeypatch.setattr(run_ui, "_launch_session", A._launch_session)
    monkeypatch.setattr(run_ui.app, "run", lambda **k: None)
    run_ui.main()
    assert opened and opened[0].startswith(run_ui.URL + "/session/start?code=")
    assert A._session_token()


def test_main_window_mode_opens_the_window_at_the_one_time_address(A, monkeypatch):
    import ui.shell
    monkeypatch.setenv("TAILOR_SESSION_TOKEN", "")
    monkeypatch.delenv("TAILOR_DEV_NO_SESSION", raising=False)
    monkeypatch.delenv("TAILOR_SERVER_ONLY", raising=False)
    monkeypatch.setenv("TAILOR_PORT", "57999")
    monkeypatch.setattr(A.sys, "argv", ["ui.app"])
    for name in ("_brain", "start_auto_updater", "start_background_loop", "_start_feed_download"):
        monkeypatch.setattr(A, name, lambda: None)
    monkeypatch.setattr(A.app, "run", lambda **k: None)
    opened = []

    class _Proc:
        def wait(self):
            return 0
    monkeypatch.setattr(ui.shell, "open_app_window", lambda url, prof: opened.append(url) or _Proc())
    import socket
    monkeypatch.setattr(socket.socket, "connect_ex", lambda self, addr: 0)
    A.main()
    assert opened and opened[0].startswith("http://127.0.0.1:57999/session/start?code=")


def test_main_server_only_without_a_token_closes_the_engine(A, monkeypatch, capsys):
    monkeypatch.setenv("TAILOR_SESSION_TOKEN", "")
    monkeypatch.delenv("TAILOR_DEV_NO_SESSION", raising=False)
    monkeypatch.setenv("TAILOR_SERVER_ONLY", "1")
    for name in ("_brain", "start_auto_updater", "start_background_loop", "_start_feed_download"):
        monkeypatch.setattr(A, name, lambda: None)
    monkeypatch.setattr(A.app, "run", lambda **k: None)
    A.main()
    assert A._session_token() and "/session/start?code=" in capsys.readouterr().out


def test_main_server_only_keeps_the_shells_token(S, monkeypatch, capsys):
    monkeypatch.setenv("TAILOR_SERVER_ONLY", "1")
    for name in ("_brain", "start_auto_updater", "start_background_loop", "_start_feed_download"):
        monkeypatch.setattr(S, name, lambda: None)
    monkeypatch.setattr(S.app, "run", lambda **k: None)
    S.main()
    assert S._session_token() == TOKEN and "/session/start" not in capsys.readouterr().out


# ---------------------------------------------------------------- where a request came from
@pytest.mark.parametrize("site", ["cross-site", "same-site"])
def test_a_write_from_another_site_is_refused_even_with_the_token(S, site):
    r = _post(_c(S, cookie=TOKEN), "/api/lock/lock", headers={"Sec-Fetch-Site": site})
    assert r.status_code == 403


@pytest.mark.parametrize("site", ["cross-site", "same-site"])
def test_a_write_from_another_site_is_refused_without_the_shell_too(A, site):
    r = _post(_c(A), "/api/memory/erase", data="x", content_type="text/plain",
              headers={"Sec-Fetch-Site": site})
    assert r.status_code == 403


@pytest.mark.parametrize("site", ["same-origin", "none"])
def test_a_write_from_the_app_itself_goes_through(S, site):
    r = _post(_c(S, cookie=TOKEN), "/api/lock/lock", headers={"Sec-Fetch-Site": site})
    assert r.status_code == 200


# ---------------------------------------------------------------- the sign-in nonce
def _ok_broker(monkeypatch, saved):
    import requests
    monkeypatch.setattr(requests, "get", lambda *a, **k: type("R", (), {
        "status_code": 200, "json": lambda self: {"account_id": "acct_1", "email": "a@b.co"}})())


def test_adopt_without_a_nonce_is_refused(A, monkeypatch):
    saved = {}
    monkeypatch.setattr(A, "_save_cred", lambda k, v: saved.__setitem__(k, v))
    _ok_broker(monkeypatch, saved)
    r = _post(_c(A), "/api/account/adopt", json={"token": "tok"})
    assert r.status_code == 400 and r.get_json()["reason"] == "stale_signin" and not saved
    r = _post(_c(A), "/api/account/adopt", json={"token": "tok", "nonce": "made-up"})
    assert r.status_code == 400 and not saved


def test_adopt_with_a_stale_nonce_is_refused(A, monkeypatch):
    saved = {}
    monkeypatch.setattr(A, "_save_cred", lambda k, v: saved.__setitem__(k, v))
    _ok_broker(monkeypatch, saved)
    old = A._new_signin_nonce(now=1000.0)              # long expired
    r = _post(_c(A), "/api/account/adopt", json={"token": "tok", "nonce": old})
    assert r.status_code == 400 and not saved


def test_adopt_with_a_fresh_nonce_works_once(A, monkeypatch):
    saved = {}
    monkeypatch.setattr(A, "_save_cred", lambda k, v: saved.__setitem__(k, v))
    _ok_broker(monkeypatch, saved)
    n = A._new_signin_nonce()
    assert _post(_c(A), "/api/account/adopt", json={"token": "tok", "nonce": n}).status_code == 200
    assert saved["TAILOR_ACCOUNT_TOKEN"] == "tok"
    saved.clear()
    r = _post(_c(A), "/api/account/adopt", json={"token": "tok2", "nonce": n})
    assert r.status_code == 400 and not saved          # single use


def test_adopt_works_from_the_persons_browser_with_the_shell_token_set(S, monkeypatch):
    """The callback page runs in the person's own browser, which has no session cookie: the
    nonce is what lets the sign-in finish."""
    saved = {}
    monkeypatch.setattr(S, "_save_cred", lambda k, v: saved.__setitem__(k, v))
    _ok_broker(monkeypatch, saved)
    n = S._new_signin_nonce()
    r = _post(_c(S), "/api/account/adopt", json={"token": "tok", "nonce": n},
              headers={"Sec-Fetch-Site": "same-origin"})
    assert r.status_code == 200 and saved["TAILOR_ACCOUNT_TOKEN"] == "tok"


def test_the_sign_in_url_carries_a_pending_nonce(A, monkeypatch):
    from urllib.parse import parse_qs, urlparse
    import webbrowser
    opened = []
    monkeypatch.setattr(webbrowser, "open", lambda u: opened.append(u) or True)
    assert _post(_c(A), "/api/account/google/open", json={}).status_code == 200
    redirect = parse_qs(urlparse(opened[0]).query)["redirect"][0]
    n = parse_qs(urlparse(redirect).query)["n"][0]
    assert n in A._SIGNIN_NONCES and "/account/google/done?via=browser&n=" in redirect


def test_only_a_few_nonces_are_kept(A):
    keys = [A._new_signin_nonce() for _ in range(A._SIGNIN_NONCE_MAX + 3)]
    assert len(A._SIGNIN_NONCES) == A._SIGNIN_NONCE_MAX
    assert keys[-1] in A._SIGNIN_NONCES and keys[0] not in A._SIGNIN_NONCES


def test_the_done_page_sends_the_nonce_and_never_reads_a_query_token(A):
    body = _get(_c(A), "/account/google/done?via=browser&n=abc").get_data(as_text=True)
    assert 'q.get("n")' in body and "nonce: nonce" in body
    assert 'q.get("account")' not in body


def test_every_extension_only_route_is_known_to_the_session_check(A):
    marked = {r.rule for r in A.app.url_map.iter_rules()
              if getattr(A.app.view_functions[r.endpoint], "_tailor_extension_route", False)}
    assert {"/api/profile/autofill", "/api/profile/prefs", "/api/profile/draft",
            "/api/profile/referral", "/api/match/score", "/api/tracking/summary",
            "/api/sponsors/lookup", "/api/autofill/applied", "/api/autoapply/fill-report"} <= marked
    assert "/api/memory/erase" not in marked and "/api/open" not in marked


# ---------------------------------------------------------------- the shell's engine check
def test_the_engine_proves_it_holds_the_launch_token_without_giving_it(S):
    import hashlib
    import hmac
    n = "ab" * 24
    r = _get(_c(S), "/api/session/proof?n=" + n)
    assert r.status_code == 200
    want = hmac.new(TOKEN.encode(), ("sj-engine:" + n).encode(), hashlib.sha256).hexdigest()
    assert r.get_json() == {"proof": want} and TOKEN not in r.get_data(as_text=True)
    assert _get(_c(S), "/api/session/proof?n=short").status_code == 400
    assert _get(_c(S), "/api/session/proof").status_code == 400


def test_an_engine_without_a_token_proves_nothing(A):
    r = _get(_c(A), "/api/session/proof?n=" + "cd" * 24)
    assert r.status_code == 400 and r.get_json() == {"proof": ""}


def test_the_shell_attaches_only_to_an_engine_that_answers_the_challenge():
    from pathlib import Path
    main = (Path(__file__).resolve().parent.parent / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert 'createHmac("sha256", SESSION_TOKEN).update("sj-engine:" + n)' in main
    assert "timingSafeEqual" in main
    # the challenge goes out without the session header, and both attach paths use it
    assert 'http.get(SERVER + "/api/session/proof?n=" + n,' in main
    assert "app.isPackaged ? await proveEngine()" in main and "if (await proveEngine()) { engineUp = true; return; }" in main
