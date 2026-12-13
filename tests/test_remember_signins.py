"""Job-site sign-ins (2026-12-02, the owner): stay signed in across restarts, and saved sign-ins.

Two node scripts do the work (made-up values only):

* tests/js/test_remember_signins.js: the session cookies kept encrypted and put back with their
  flags, with no expiry of our own, following the site's own changes and sign-outs, cleared by
  "Sign out of all job sites"; the saved sign-ins encrypted on disk with no password in the
  Settings list; and, in headless Chromium on tests/fixtures/forms/workday_signin_saved.html, the
  saved sign-in itself (Workday's Create Account page, its own Sign In link, real keys, its
  click_filter Sign In), one try and a handover on a wrong password, a code, a locked account or a
  verify-email step, a captcha left untouched, never Forgot or Create Account, the honeypot never
  typed in, the agent's view hiding the password, and the pane's preload noticing only a sign-in.
* tests/js/test_saved_signin_agent.js: the finishing agent at a sign-in wall: none saved, the #389
  line word for word; saved, "Signed in" and the run carries on; failed, one try and an honest line.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
needs_node = pytest.mark.skipif(not shutil.which("node"), reason="needs node")


def _run(name: str, ok: str) -> str:
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / name)], capture_output=True, text=True, timeout=240)
    assert out.returncode == 0, (out.stdout[-2000:] + out.stderr[-3000:])
    assert ok in out.stdout
    return out.stdout


@needs_node
def test_sessions_vault_and_the_saved_signin_on_the_page():
    _run("test_remember_signins.js", "remember signins ok")


@needs_node
def test_the_finishing_agent_signs_in_once_or_hands_over():
    _run("test_saved_signin_agent.js", "saved signin agent ok")


def test_no_password_leaves_the_shell():
    """The sign-in stays in the main process: the agent file never touches the vault, the engine
    is never posted a password, and debug lines name the host and the outcome only."""
    agent = (ROOT / "shell-electron" / "agent.js").read_text(encoding="utf-8")
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert "require(\"./signin_vault\")" not in agent and "vault.get(" not in agent
    for line in main.splitlines():
        if "postApp(" in line or "debugLine(" in line or "console." in line:
            assert "password" not in line.lower() or "postApp" not in line, line
            assert "cred." not in line and "p.password" not in line and "p.username" not in line, line


def test_saved_without_a_prompt_and_no_double_ask():
    """(2026-12-02, the owner after a live check) a sign-in that worked is saved by itself: no
    Save / Not now / Never prompt anywhere; and a toast never repeats the bar's ask while the Orb's
    bubble shows it (the ask showed twice at once)."""
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    pre = (ROOT / "shell-electron" / "preload.js").read_text(encoding="utf-8")
    assert "signins:offer" not in main and "signins:decide" not in main
    assert "onSigninOffer" not in app and "signinDecide" not in pre
    assert "vault.save(p.host" in main
    i = app.index('T("fill.yesSent", "Yes, I sent it"), run: yes }, 12000)')
    assert 'classList.contains("orb-on")' in app[i - 600:i]


def test_a_saved_signin_that_did_not_get_through_ends_on_one_line():
    """(2026-12-02, live on U.S. Bank) a saved sign-in that timed out ended on "Filled 1. Check it,
    then submit on the site" with "This site wants you to sign in first" under it. The fast fill now
    carries the sign-in's own line as the run's one end line: no needs-you end on a sign-in form."""
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert "signin_line: signinLine" in main
    i = main.index("async function finishAndEnd(")
    body = main[i:main.index("\n}\n", i)]
    assert body.index('report.signin_line) return report') < body.index("finishAfterAutofill(")
    # the finishing agent stopped at a sign-in (a saved one that did not get through, or none: Turo
    # on Workday, 2026-12-12): its line too, before guideEnd, never "Email Address: I don't have..."
    assert body.index('r.agent.reason === "sign-in" && r.agent.message)') < body.index("const ended = await guideEnd(r)")
    assert "_agentSigninFailAt" not in main
    k = main.index("async function savedSignin(")
    signin = main[k:main.index("\n}\n", k)]
    assert 'r.why === "no-form") return null' in signin and '"stuck"' not in signin
    j = app.index('if (why === "blocked") {')
    assert "if (r.signin_line) return r.signin_line;" in app[j:j + 200]
