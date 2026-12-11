"""Web Bot Auth signing for the pages of an apply run (POST /api/autoapply/agent/sign): the
broker signs, the engine asks only for a page inside a run it started, and anything else goes out
unsigned, never blocked. The broker is a stub (llm.broker_client.broker_fetch)."""
from __future__ import annotations

import importlib
import time

import pytest

# The sign route sits behind the apply agent's gate; these tests turn it on.
pytestmark = pytest.mark.usefixtures("apply_agent_on")


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as app_mod
    importlib.reload(app_mod)
    monkeypatch.setattr(app_mod, "_account_token", lambda: "tok-1")
    return app_mod


def test_sign_proxy_returns_the_three_headers_or_fails_open(A, monkeypatch):
    seen = {}

    def broker(method, path, body=None):
        if path == "/agent/run":
            seen.setdefault("runs", []).append(body)
            return {"run": "run-1", "expires_at": time.time() + 4 * 3600}
        seen["req"] = (method, path, body)
        return {"signature_input": 'sig2=("@authority" "signature-agent");created=1;expires=61;keyid="k";alg="ed25519";tag="web-bot-auth"',
                "signature": "sig2=:AAAA:", "signature_agent": '"https://sponsorjobs.ai"'}
    import llm.broker_client as relay
    monkeypatch.setattr(relay, "broker_fetch", lambda url, tok, timeout=15.0: broker)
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
    monkeypatch.setattr(relay, "broker_fetch", lambda url, tok, timeout=15.0: (lambda m, p, b=None: {"error": "not_configured", "status": 503}))
    r = c.post("/api/autoapply/agent/sign", json={"method": "GET", "authority": "acme.com", "path": "/"},
               headers={"X-Tailor-Extension": "1"}).get_json()
    assert r["ok"] is False and r["reason"] == "not_configured"     # unsigned, never blocked
    A._AGENT_RUNS.clear()
    A._AGENT_RUN_IDS.clear()


def test_sign_proxy_signs_only_inside_a_live_apply_run(A, monkeypatch):
    calls = []
    import llm.broker_client as relay
    monkeypatch.setattr(relay, "broker_fetch", lambda url, tok, timeout=15.0: (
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
    import llm.broker_client as relay
    log, state = [], {"run": {"run": "r1", "expires_at": time.time() + 4 * 3600}, "sign": None}

    def broker(m, p, b=None):
        log.append((p, dict(b or {})))
        if p == "/agent/run":
            return dict(state["run"])
        return state["sign"] or {"signature_input": "sig2=()", "signature": "sig2=:AA:"}
    monkeypatch.setattr(relay, "broker_fetch", lambda url, tok, timeout=15.0: broker)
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
