"""Autofill round 4 (2026-12-25, the 30-job re-run): an invisible reCAPTCHA is no wall (PayPal);
Ashby's Yes/No buttons and city box and Workable's dropdowns are required the way their pages say it,
so an empty one is named; the site's terms window is accepted under the standing yes (PayPal); a
place that is not the person's city is never their address (LiveRamp); a press the app itself made
is never the person's Submit, so a filled, unsent form is never marked Applied (Outreach, BioMarin).
tests/js/test_autofill_round4.js. Plus: a required "SMS Text Message Consent" is read as an opt-in
(BioMarin on Jobvite)."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def test_autofill_round4_js():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_autofill_round4.js")],
                         capture_output=True, text=True, timeout=240)
    if out.returncode != 0 and "playwright not found" in out.stderr:
        pytest.skip("needs playwright")
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def test_sms_consent_is_an_optin():
    from autoapply.consents import is_optin, optin_answer
    for label in ("SMS Text Message Consent", "SMS Text Message Consent*", "Text message opt-in",
                  "Consent to receive SMS updates", "Consent to receive text messages"):
        assert is_optin(label), label
    for label in ("Cell Phone", "Phone number", "Mobile phone number (we may text you)", "Preferred method of contact"):
        assert not is_optin(label), label
    # required, with a way to say no: declined; optional: left as it is
    assert optin_answer("SMS Text Message Consent", ["Select an option...", "Yes", "No"], "select", True) == "No"
    assert optin_answer("SMS Text Message Consent", ["I consent", "I do not consent"], "select", True) == "I do not consent"
    assert optin_answer("SMS Text Message Consent", [], "checkbox", False) == ""


def test_bioMarin_sms_select_is_planned():
    from autoapply.fields import FormField
    from autoapply.planner import KnownContext, plan_known
    a = {"first_name": "Kofi", "last_name": "Gilbert"}
    f = [FormField("sms", "SMS Text Message Consent*", "select", ["Select an option...", "Yes", "No"], True)]
    res = plan_known(f, KnownContext(library=None, company="BioMarin", applicant=a))
    assert {x.ref: x.value for x in res.actions} == {"sms": "No"}
    assert not res.left


def test_standing_terms_routes_answer_with_the_agent_off(tmp_path, monkeypatch):
    """PayPal's "Data Privacy Agreement": the one-page fill reads the standing yes (check_only,
    never an ask) and records the acceptance with the agent switched off; an ask stays refused."""
    import importlib
    monkeypatch.delenv("SJ_APPLY_AGENT", raising=False)
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as mod
    importlib.reload(mod)
    c = mod.app.test_client()
    H = {"X-Tailor-Extension": "1"}
    body = {"title": "Data Privacy Agreement", "url": "https://jobs.example.com/apply", "kind": "modal", "company": "Acme"}
    d = c.post("/api/autoapply/agent/terms", json=dict(body, check_only=True), headers=H)
    assert d.status_code == 200 and d.get_json()["decision"] == "accept"      # the default standing yes
    # without check_only it would ask and wait: still refused with the agent off
    assert c.post("/api/autoapply/agent/terms", json=body, headers=H).status_code == 403
    assert c.post("/api/autoapply/agent/terms/accepted", json=dict(body, record_id=1), headers=H).status_code != 403
    # the person said "ask me": the one-page fill gets no standing yes and presses nothing
    monkeypatch.setattr(mod, "_terms_pref", lambda: "ask")
    d = c.post("/api/autoapply/agent/terms", json=dict(body, check_only=True), headers=H).get_json()
    assert d["decision"] == "ask"
