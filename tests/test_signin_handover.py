"""The person's turn on a sign-in wall (2026-12-01, NVIDIA and U.S. Bank on Workday).

Pins: the engine tells the shell when the person already applied on a site (another application in
their tracker on the same host, past "saved"), so the agent hands the sign-in to them instead of
creating an account; and the shell's handovers (tests/js/test_agent_signin_handover.js) run below.
Made-up values only, no network.
"""
from __future__ import annotations

import importlib
import subprocess
from pathlib import Path

import pytest

# The apply agent is off by default (assisted apply only); these tests use its routes, so it is on here.
pytestmark = pytest.mark.usefixtures("apply_agent_on")

ROOT = Path(__file__).resolve().parents[1]
HOST = "acme.wd5.myworkdayjobs.com"
URL = "/api/autoapply/agent/portal-account"


@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as mod
    importlib.reload(mod)
    return mod, mod.app.test_client()


def _add(mod, url, **data):
    recs = mod._records()
    try:
        return recs.add("Analyst", "Acme", 0.5, "", data=dict({"url": url}, **data))
    finally:
        recs.close()


def test_known_account_from_an_earlier_application(A):
    mod, c = A
    job = f"https://{HOST}/en-US/Careers/job/Remote/Analyst_R2/apply"
    now = _add(mod, job)                                            # this application, not sent yet
    assert c.get(URL, query_string={"host": HOST, "record_id": now}).get_json()["known_account"] is False
    _add(mod, f"https://{HOST}/en-US/Careers/job/Austin/Engineer_R1", status="ready")   # saved only
    assert c.get(URL, query_string={"host": HOST, "record_id": now}).get_json()["known_account"] is False
    _add(mod, f"https://{HOST}/en-US/Careers/job/Austin/Engineer_R3", stage="applied", status="applied")
    d = c.get(URL, query_string={"host": HOST, "record_id": now}).get_json()
    assert d["known_account"] is True
    assert "password" not in d
    # another tenant of the same hiring system is another site
    assert c.get(URL, query_string={"host": "other.wd5.myworkdayjobs.com"}).get_json()["known_account"] is False


def test_the_record_itself_does_not_count(A):
    mod, c = A
    rid = _add(mod, f"https://{HOST}/en-US/Careers/job/Remote/Analyst_R2", status="applied")
    assert c.get(URL, query_string={"host": HOST, "record_id": rid}).get_json()["known_account"] is False
    assert c.get(URL, query_string={"host": HOST}).get_json()["known_account"] is True


def test_the_handovers_in_the_shell():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_agent_signin_handover.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
