"""The person's steps inside the agent loop (2026-12-10, Walmart's "Contact details" page).

The agent walked onto Walmart's email-first page, typed the email five times, pressed Continue three
times in 25 seconds, and the bar said "Email address: this one's yours." These pin the rules:

1. the email-first page is the person's: the agent loop ends there before any model step;
2. a forward button is pressed at most once per page, and an error after it ends the run with the
   site's own words;
3. a box for a code: "<Site> emailed you a code. Enter it here; it expires soon.";
plus the "What I did" list and the site's replies, kept in the run log (#491) and scrubbed like a
question, and no bare "this one's yours" left anywhere.

The agent and page checks live in tests/js/test_agent_person_steps.js (node, with the shell's
playwright for the saved Walmart page tests/fixtures/forms/walmart_contact_details.html).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE_TEST = ROOT / "tests" / "js" / "test_agent_person_steps.js"
FIXTURE = ROOT / "tests" / "fixtures" / "forms" / "walmart_contact_details.html"


def _playwright_dir() -> Path | None:
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"),
              ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return Path(c)
    return None


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_agent_person_steps_node_suite():
    out = subprocess.run(["node", str(NODE_TEST)], capture_output=True, text=True, timeout=300, cwd=ROOT)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0, out.stdout[-4000:] + out.stderr[-3000:]
    assert summary.endswith(", 0 failed") and not summary.startswith("0 passed"), summary


def test_the_saved_walmart_page_holds_no_personal_data():
    html = FIXTURE.read_text(encoding="utf-8")
    assert "Let us know how to contact you" in html and 'id="email"' in html
    assert "Invalid input. Please check your information and try again." in html
    assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", html), "no email address"
    assert "<script" not in html and " value=" not in html


def test_the_run_log_keeps_what_i_did_and_the_site_replies_scrubbed():
    from autoapply import stoplog
    ev = stoplog.build({
        "type": "run_finished", "run_id": "abcdefghijkm", "url": "https://careers.walmart.com/us/en/jobs/contact-details",
        "outcome": "needs_person", "pages": 2, "filled": 0, "left": [],
        "detail": {"part": 1, "agent": "sent",
                   "did": ["Typed your email", "Pressed Continue once", "Walmart showed an error: “person@example.com is taken”"] + ["x"] * 40,
                   "replies": [{"button": "Continue", "saw": "error", "text": "Call 555 123 4567 for help", "page": 2},
                               {"button": "Next", "saw": "made-up"}, "not a reply"]},
    })
    d = ev["detail"]
    assert d["did"][:2] == ["Typed your email", "Pressed Continue once"]
    assert "@" not in json.dumps(d) and "555" not in json.dumps(d), d
    assert len(d["did"]) <= stoplog.MAX_DID
    assert d["replies"] == [{"button": "Continue", "saw": "error", "text": "Call [x] for help", "page": 2}]


def test_the_runs_script_shows_the_site_replies_and_the_list():
    import importlib.util
    spec = importlib.util.spec_from_file_location("autofill_runs", ROOT / "scripts" / "autofill_runs.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    s = m.summarize([{"type": "run_finished", "run_id": "abcdefghijkm", "at": 1, "host": "careers.walmart.com", "outcome": "needs_person",
                      "detail": {"did": ["Typed your email", "Pressed Continue once"],
                                 "replies": [{"button": "Continue", "saw": "error", "text": "Invalid input."}]}}])
    text = m.render(s, did=True)
    assert "site replies: Continue -> an error “Invalid input.”" in text
    assert "    - Pressed Continue once" in text


def test_no_bare_this_ones_yours_left():
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    agent = (ROOT / "shell-electron" / "agent.js").read_text(encoding="utf-8")
    for name in ("en", "es", "fr", "de", "pt"):
        loc = json.loads((ROOT / "ui" / "static" / "locales" / f"{name}.json").read_text(encoding="utf-8"))
        assert "fill.yoursS" not in loc and "fill.needsWhere" not in loc
        assert {"fill.siteSays", "fill.siteMarked", "fill.checkThis", "fill.noAnswer", "fill.whatIDid"} <= set(loc)
    code = "\n".join(l for l in (app + agent).splitlines() if not l.strip().startswith("//"))
    assert "This one's yours" not in code and "This one is yours" not in code
