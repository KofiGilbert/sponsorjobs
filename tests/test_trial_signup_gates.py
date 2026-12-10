"""The trial starts at sign-up (owner, 2026-12-08, no card, like Enhancv).

Confirming the email at sign-in starts the trial on the broker (worker/src/signin.ts and
/me/usage, worker/test/trial.test.ts). In the app that means three gate states, pinned here:

  * never signed in (no trial yet): every locked part (Maud's chat, Autofill, live interviews,
    daily alerts, the Jobs link) says it is in the free trial and offers ONE button, "Sign up for
    your free trial", which opens the existing sign-in. Never "See plans" there.
  * a trial running: the parts just open, no prompt.
  * the trial ended, or this email or computer already had one: "comes with a plan" + See plans.

And the app reads the account on open, so a signed-in account still at "none" starts its trial
then (the broker does it inside /me/usage), never from a cached answer.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
TRIAL_JS = ROOT / "ui" / "static" / "trial_core.js"
LOCALES = ROOT / "ui" / "static" / "locales"
NODE = shutil.which("node")

NONE = "{access:'preview',trial:{state:'none'}}"
ACTIVE = "{access:'trial',trial:{state:'active',resumes_left:3}}"
ENDED = "{access:'preview',trial:{state:'ended',ended_reason:'time'}}"
NOT_ELIGIBLE = "{access:'preview',trial:{state:'ended',ended_reason:'device'}}"
PAID = "{access:'paid'}"


def _node(expr: str):
    code = f"const S = require({json.dumps(str(TRIAL_JS))}); console.log(JSON.stringify({expr}));"
    out = subprocess.run([NODE, "-e", code], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


@pytest.mark.skipif(NODE is None, reason="node is not installed")
@pytest.mark.parametrize("kind,line", [
    ("chat", "Chat with Maud is in your free trial"),
    ("autofill", "Autofill is in your free trial"),
    ("interview", "Live interviews are in your free trial"),
    ("alerts", "Daily job alerts are in your free trial"),
    ("trial_not_started", "Tailored resumes are in your free trial"),
    ("paid_only", "This is in your free trial"),
])
def test_never_signed_in_every_gate_is_one_line_and_the_sign_up(kind, line):
    g = _node(f"S.signupGate({NONE}, {json.dumps(kind)})")
    assert g == {"line": line, "button": "Sign up for your free trial", "go": "signin"}
    assert "plan" not in json.dumps(g).lower()                    # no See plans, no "plan" at all


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_never_signed_in_the_jobs_link_is_the_sign_up():
    side = _node(f"S.sideLink({NONE})")
    assert side == {"text": "", "link": "Sign up for your free trial", "go": "signin"}


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_trial_running_nothing_is_locked_and_no_prompt():
    assert _node(f"S.paidLocked({ACTIVE})") is False
    assert _node(f"S.signupGate({ACTIVE}, 'chat')") is None


@pytest.mark.skipif(NODE is None, reason="node is not installed")
@pytest.mark.parametrize("st", [ENDED, NOT_ELIGIBLE])
def test_ended_or_not_eligible_keeps_the_plan_prompt(st):
    assert _node(f"S.paidLocked({st})") is True
    for kind in ("chat", "autofill", "interview", "alerts", "paid_only"):
        assert _node(f"S.signupGate({st}, {json.dumps(kind)})") is None, kind
    assert _node(f"S.wants({st})") == "plans"
    # (2026-12-09) an account that never had a trial here is never told its trial ended
    assert _node(f"S.sideLink({st})")["link"] == ("See plans" if st == ENDED else "Choose a plan")


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_the_apply_agent_is_never_in_the_trial():
    assert _node(f"S.signupGate({NONE}, 'agent')") is None
    assert _node(f"S.signupGate({PAID}, 'chat')") is None


def test_the_plan_prompt_uses_the_sign_up_before_any_trial():
    body = APP_JS.split("window.__planPrompt = (kind) => {", 1)[1][:1200]
    assert "const sg = signupGateFor(kind);" in body
    assert '$("#planPromptH").textContent = sg ? sg.line' in body
    assert '$("#planPromptP").hidden = !!sg;' in body                 # one line, no paragraph
    assert "$(\"#planPromptGo\").textContent = sg ? sg.button" in body
    # trial_ended always keeps the plans; trial_not_started is always the sign-up
    gate = APP_JS.split("function signupGateFor(kind) {", 1)[1][:400]
    assert 'kind === "trial_ended") return null' in gate
    assert 'kind === "trial_not_started" ? { access: "preview", trial: { state: "none" } }' in gate


def test_the_sign_up_button_opens_the_existing_sign_in_and_rechecks_a_signed_in_account():
    body = APP_JS.split("async function trialGo(go) {", 1)[1][:500]
    assert 'if (go === "signin" && !ACCT_EMAIL) { openSignin({ kind: "trial" }); return; }' in body
    # signed in but still no trial: read the account again (that starts it), plans only after
    assert body.index("await loadAccount();") < body.index("openUpgrade();")


def test_alerts_and_live_interviews_take_the_same_gate():
    assert 'window.__planPrompt("alerts")' in APP_JS
    # (2026-12-09) the alerts gate opens from Save search; the prompt itself picks the sign-up
    # before any trial (signupGateFor), so there is no separate lock pill wording any more
    assert "SJTrial.signupGate(" in APP_JS
    assert 'alerts: ["plan.alertsH", "Daily job alerts come with a plan"' in APP_JS
    assert re.search(r'SJTrial\.signupGate\(SJ_ACCT, "interview", T\)', APP_JS)
    r2 = APP_JS.split("function renderR2Act(st) {", 1)[1][:3000]
    assert "r2SignupGate()" in r2 and 'id="r2Signup"' in r2
    assert '$("#r2Signup")?.addEventListener("click", () => trialGoFrom("signin"));' in APP_JS


def test_after_sign_in_the_trial_shows_at_once():
    body = APP_JS.split("async function signedIn() {", 1)[1][:600]
    assert body.index("await loadAccount();") < body.index("r2Recheck();")


def test_the_app_reads_the_account_on_open_so_a_signed_in_none_account_starts(tmp_path, monkeypatch):
    # /me/usage starts the trial on the broker for a confirmed email still at "none". The app must
    # ask it on open and on every status read, never from a cache.
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    import importlib

    import ui.app as A
    importlib.reload(A)
    calls = []
    states = iter(["none", "active"])

    def fake_get(path):
        calls.append(path)
        if path == "/me/usage":
            s = next(states)
            return 200, {"tier": "free", "access": "trial" if s == "active" else "preview",
                         "trial": {"state": s, "resumes_left": 3, "resumes_total": 3, "ended_reason": None}}
        return 200, {"email": "a@b.co"}
    monkeypatch.setattr(A, "_broker_get", fake_get)
    c = A.app.test_client()
    assert c.get("/api/account/status").get_json()["trial"]["state"] == "none"
    assert c.get("/api/account/status").get_json()["trial"]["state"] == "active"
    assert calls.count("/me/usage") == 2
    assert re.search(r"\n  loadAccount\(\);\n", APP_JS)            # on open


def test_the_new_words_are_in_every_locale_without_dashes():
    keys = ["gate.signup", "gate.chat", "gate.autofill", "gate.interview", "gate.alerts",
            "gate.tailor", "gate.any", "plan.alertsH", "plan.alertsP"]
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in keys:
            assert d.get(k), (f.name, k)
            assert "—" not in d[k] and "–" not in d[k], (f.name, k)
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert en["gate.signup"] == "Sign up for your free trial"
    assert "CV" not in json.dumps({k: en[k] for k in keys})


def test_a_trial_that_starts_drops_the_preview_chrome_and_old_job_details():
    # the full list may still be downloading or fail: the page is no longer the preview
    fail = APP_JS.split("if (FEED_FAIL) {", 1)[1][:500]
    assert 'trial: r.trial || { state: "none" } } : null;' in fail and "paintPreviewChrome();" in fail
    # a job opened in the preview ("Sign up ... to read more") is fetched again
    acct = APP_JS.split("async function loadAccount() {", 1)[1][:1200]
    assert "invalidateJobDetail();" in acct
