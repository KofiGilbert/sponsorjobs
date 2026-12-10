"""The SponsorJobs address in the app (docs/mail-alias.md): taken through the broker, applied
with everywhere the agent types an e-mail, read by the apply agent before any other mailbox."""
from __future__ import annotations

import importlib
import json
import time

import pytest

# The apply agent is off by default (assisted apply only); these tests use its routes, so it is on here.
pytestmark = pytest.mark.usefixtures("apply_agent_on")


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as app_mod
    importlib.reload(app_mod)
    app_mod._set_prefs({"mail_alias": "", "apply_with_alias": True})
    app_mod._RELAY["box"] = None
    monkeypatch.setattr(app_mod, "_account_token", lambda: "tok-1")
    monkeypatch.setattr(app_mod, "_saved_identity", lambda: {"name": "Kofi Test", "email": "kofi@example.com"})
    yield app_mod
    # The module stays reloaded for later tests in this worker; leave no address behind, or a
    # profile test reads the alias as the person's e-mail (CI, 2026-10-28).
    app_mod._set_prefs({"mail_alias": "", "apply_with_alias": True})
    app_mod._RELAY["box"] = None


class FakeBroker:
    def __init__(self, alias="kofi.test@sponsorjobs.ai", fail=None):
        self.alias_taken = None
        self.alias = alias
        self.fail = fail
        self.events = []
        self.calls = []

    def __call__(self, method, path, body=None):
        self.calls.append((method, path, body))
        if path == "/mail/alias" and method == "POST":
            if self.fail:
                return {"error": self.fail, "status": 409}
            self.alias_taken = self.alias
            return {"alias": self.alias, "forward_to": "kofi@example.com"}
        if path == "/mail/alias" and method == "DELETE":
            self.alias_taken = None
            return {"ok": True}
        if path.startswith("/mail/inbox"):
            return {"events": self.events, "cursor": self.events[-1]["cursor"] if self.events else 0}
        return {"alias": self.alias_taken, "forward_to": "kofi@example.com" if self.alias_taken else None}


def _wire(A, monkeypatch, broker):
    import inbox.relay as relay
    monkeypatch.setattr(relay, "urllib_fetch", lambda url, tok, timeout=15.0: broker)


def test_taking_the_address_saves_it_and_it_becomes_the_application_email(A, monkeypatch):
    broker = FakeBroker()
    _wire(A, monkeypatch, broker)
    c = A.app.test_client()
    assert A._application_email() == "kofi@example.com"
    r = c.post("/api/inbox/alias", json={}, headers={"X-Tailor-Extension": "1"})
    assert r.status_code == 200 and r.get_json()["alias"] == "kofi.test@sponsorjobs.ai"
    assert broker.calls[0] == ("POST", "/mail/alias", {"name": "Kofi Test"})
    assert A._application_email() == "kofi.test@sponsorjobs.ai"
    st = c.get("/api/inbox/status", headers={"X-Tailor-Extension": "1"}).get_json()
    assert st["method"] == "alias" and st["email"] == "kofi.test@sponsorjobs.ai" and st["configured"]
    auto = c.get("/api/profile/autofill", headers={"X-Tailor-Extension": "1"}).get_json()
    assert auto["fields"]["email"] == "kofi.test@sponsorjobs.ai"
    r = c.delete("/api/inbox/alias", headers={"X-Tailor-Extension": "1"})
    assert r.get_json()["ok"] and A._application_email() == "kofi@example.com"
    assert broker.alias_taken is None


def test_taking_the_address_needs_a_signed_in_account(A, monkeypatch):
    _wire(A, monkeypatch, FakeBroker(fail="sign_in_first"))
    r = A.app.test_client().post("/api/inbox/alias", json={}, headers={"X-Tailor-Extension": "1"})
    assert r.status_code == 400 and "Sign in" in r.get_json()["error"]
    assert A._application_email() == "kofi@example.com"


def test_the_agent_reads_the_alias_before_any_other_mailbox(A, monkeypatch):
    broker = FakeBroker()
    _wire(A, monkeypatch, broker)
    c = A.app.test_client()
    c.post("/api/inbox/alias", json={}, headers={"X-Tailor-Extension": "1"})
    A._save_cred("IMAP_EMAIL", "kofi@gmail.com"); A._save_cred("IMAP_PASSWORD", "x" * 16)
    box = A._current_mailbox()
    assert getattr(box, "name", "") == "alias"
    broker.events = [{"cursor": 1, "kind": "code", "code": "482913", "subject": "Acme: your code",
                      "sender": "no-reply@acme.com", "at": 9_999_999_999}]
    r = c.post("/api/inbox/await", json={"kind": "code", "host": "acme.com", "company": "Acme", "since": 1, "timeout_s": 5},
               headers={"X-Tailor-Extension": "1"})
    d = r.get_json()
    assert d["ok"] and d["code"] == "482913"


def test_portal_accounts_are_created_with_the_alias(A, monkeypatch):
    broker = FakeBroker()
    _wire(A, monkeypatch, broker)
    c = A.app.test_client()
    c.post("/api/inbox/alias", json={}, headers={"X-Tailor-Extension": "1"})
    c.post("/api/autoapply/consent", json={"accounts": True}, headers={"X-Tailor-Extension": "1"})
    r = c.post("/api/autoapply/agent/portal-account", json={"host": "acme.myworkdayjobs.com", "create": True},
               headers={"X-Tailor-Extension": "1"})
    assert r.get_json()["ok"] and r.get_json()["email"] == "kofi.test@sponsorjobs.ai"


def test_sign_proxy_returns_the_three_headers_or_fails_open(A, monkeypatch):
    seen = {}

    def broker(method, path, body=None):
        if path == "/agent/run":
            seen.setdefault("runs", []).append(body)
            return {"run": "run-1", "expires_at": time.time() + 4 * 3600}
        seen["req"] = (method, path, body)
        return {"signature_input": 'sig2=("@authority" "signature-agent");created=1;expires=61;keyid="k";alg="ed25519";tag="web-bot-auth"',
                "signature": "sig2=:AAAA:", "signature_agent": '"https://sponsorjobs.ai"'}
    import inbox.relay as relay
    monkeypatch.setattr(relay, "urllib_fetch", lambda url, tok, timeout=15.0: broker)
    c = A.app.test_client()
    A._AGENT_RUNS.clear()
    # A run starts: the shell asks for its fence (the apply URL), and only then are its pages signed.
    c.get("/api/autoapply/agent/allowed-hosts?url=https://acme.wd5.myworkdayjobs.com/en-US/x/job/1",
          headers={"X-Tailor-Extension": "1"})
    c.get("/api/autoapply/agent/allowed-hosts?url=https://careers.acme.com/jobs/1", headers={"X-Tailor-Extension": "1"})
    r = c.post("/api/autoapply/agent/sign", json={"method": "GET", "authority": "Acme.MyWorkdayJobs.com", "path": "/en-US/x?y=1"},
               headers={"X-Tailor-Extension": "1"}).get_json()
    assert r["ok"] and r["signature"] == "sig2=:AAAA:" and "web-bot-auth" in r["signature_input"]
    assert seen["req"] == ("POST", "/agent/sign", {"method": "GET", "authority": "acme.myworkdayjobs.com",
                                                   "site": "careers.acme.com", "run": "run-1", "path": "/en-US/x?y=1"})
    assert seen["runs"] == [{"site": "careers.acme.com"}]
    monkeypatch.setattr(relay, "urllib_fetch", lambda url, tok, timeout=15.0: (lambda m, p, b=None: {"error": "not_configured", "status": 503}))
    r = c.post("/api/autoapply/agent/sign", json={"method": "GET", "authority": "acme.com", "path": "/"},
               headers={"X-Tailor-Extension": "1"}).get_json()
    assert r["ok"] is False and r["reason"] == "not_configured"     # unsigned, never blocked
    A._AGENT_RUNS.clear()
    A._AGENT_RUN_IDS.clear()


def test_sign_proxy_signs_only_inside_a_live_apply_run(A, monkeypatch):
    calls = []
    import inbox.relay as relay
    monkeypatch.setattr(relay, "urllib_fetch", lambda url, tok, timeout=15.0: (
        lambda m, p, b=None: {"run": "r-" + b["site"], "expires_at": time.time() + 3600} if p == "/agent/run"
        else calls.append(b) or {"signature_input": "sig2=()", "signature": "sig2=:AA:"}))
    A._AGENT_RUN_IDS.clear()
    c = A.app.test_client()
    h = {"X-Tailor-Extension": "1"}
    A._AGENT_RUNS.clear()
    sign = lambda auth: c.post("/api/autoapply/agent/sign", json={"authority": auth}, headers=h).get_json()   # noqa: E731
    # No run yet: nothing is signed, not even a hiring system's host, and the broker is not asked.
    assert sign("boards.greenhouse.io") == {"ok": False, "reason": "not-in-run"}
    assert calls == []
    c.get("/api/autoapply/agent/allowed-hosts?url=https://www.jobs.acme.co.uk/apply/9", headers=h)
    assert sign("jobs.acme.co.uk")["ok"] and calls[-1]["site"] == "jobs.acme.co.uk"
    assert sign("login.acme.co.uk:443")["ok"] and calls[-1]["site"] == "jobs.acme.co.uk"   # the site's own domain
    assert sign("boards.greenhouse.io")["ok"] and calls[-1]["site"] == "jobs.acme.co.uk"   # a hiring system
    assert sign("example.org") == {"ok": False, "reason": "not-in-run"}                   # anywhere else
    # A prohibited board has no fence, so it never becomes a run.
    c.get("/api/autoapply/agent/allowed-hosts?url=https://www.linkedin.com/jobs/view/1", headers=h)
    assert sign("www.linkedin.com")["reason"] == "not-in-run"
    # A run is forgotten after a few hours.
    assert A._agent_run_site("jobs.acme.co.uk", now=time.time() + A._AGENT_RUN_TTL + 1) is None
    A._AGENT_RUNS.clear()


def test_sign_proxy_asks_the_broker_for_a_run_once_and_goes_unsigned_without_one(A, monkeypatch):
    """The broker signs only for a run it recorded: the engine asks POST /agent/run once for the
    run's site, sends that run with every signature request, and asks again only when the broker
    has forgotten it. No run (offline, refused): unsigned, never blocked."""
    import inbox.relay as relay
    log, state = [], {"run": {"run": "r1", "expires_at": time.time() + 4 * 3600}, "sign": None}

    def broker(m, p, b=None):
        log.append((p, dict(b or {})))
        if p == "/agent/run":
            return dict(state["run"])
        return state["sign"] or {"signature_input": "sig2=()", "signature": "sig2=:AA:"}
    monkeypatch.setattr(relay, "urllib_fetch", lambda url, tok, timeout=15.0: broker)
    c = A.app.test_client()
    h = {"X-Tailor-Extension": "1"}
    A._AGENT_RUNS.clear()
    A._AGENT_RUN_IDS.clear()
    sign = lambda auth: c.post("/api/autoapply/agent/sign", json={"authority": auth}, headers=h).get_json()   # noqa: E731
    c.get("/api/autoapply/agent/allowed-hosts?url=https://jobs.acme.co.uk/apply/9", headers=h)
    assert sign("jobs.acme.co.uk")["ok"] and sign("jobs.acme.co.uk")["ok"]
    assert [p for p, _ in log] == ["/agent/run", "/agent/sign", "/agent/sign"]
    assert log[0][1] == {"site": "jobs.acme.co.uk"} and all(b["run"] == "r1" for p, b in log[1:])
    # The broker forgot the run: this request goes unsigned, the next one gets a new run.
    state["sign"] = {"error": "no-run", "status": 403}
    assert sign("jobs.acme.co.uk") == {"ok": False, "reason": "no-run"}
    state["sign"], state["run"] = None, {"run": "r2", "expires_at": time.time() + 3600}
    assert sign("jobs.acme.co.uk")["ok"] and log[-1][1]["run"] == "r2"
    # The broker refuses a run: unsigned, and nothing is sent to /agent/sign.
    A._AGENT_RUN_IDS.clear()
    state["run"] = {"error": "site_limit", "status": 429}
    n = len(log)
    assert sign("jobs.acme.co.uk") == {"ok": False, "reason": "no-run"}
    assert [p for p, _ in log[n:]] == ["/agent/run"]
    A._AGENT_RUNS.clear()
    A._AGENT_RUN_IDS.clear()
