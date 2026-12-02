"""The finish after Autofill leaves the fields the walk handed to the person alone (2026-12-02,
U.S. Bank's Workday: the finishing agent spent 24 steps on "How Did You Hear About Us?" after the
walk had handed it over, pressed Save and Continue with it empty, retyped filled boxes and ended on
its own ask with "Skip this job").

tests/js/test_finish_handed.js, under node with a fake pane and brain:
* finish.js sends no agent when the only field left is a handed one (nor for more pages then);
* a finish run never acts on a handed field (no typing, click, look or pick), never presses Next
  while a required field is empty, hands back at once ("needs-you"), never asks with Skip this job;
* one try cap per field across the walk and the agent (main.js fieldMemory shares the walk's);
* a box that holds an answer is never typed into again unless the page's error names it.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_finish_leaves_handed_fields_alone_and_hands_back():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_finish_handed.js")], capture_output=True,
                         text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-2000:]


def test_the_shell_shares_the_walks_memory_and_skips_the_agent_for_handed_fields():
    assert "fieldMemory: (recordId, url) => walkSeen(finishRules.planKey(recordId, url))" in MAIN
    # the walks' hand-overs come from the report AND the page's memory (an agent step's fill reports none)
    assert "finishRules.needsFinish(r, { invalid, handed })" in MAIN and "handedOn(o.recordId," in MAIN
    assert 'console.log("[finish] "' in MAIN
    assert "window.TailorAutofill.isHanded(e)" in MAIN            # a handed field's error mark is not the agent's
    assert 'debug: (line) => console.log("[walk] " + line)' in MAIN


def test_the_finishing_agent_talks_through_the_trail_and_never_offers_skip_after_autofill():
    assert "if (!agentTrail(info))" in APP
    assert "if (!FILL_TRAIL || !info.finish || info.state !== \"running\") return false;" in APP
    assert 'if (!info.finish) btn(T("aa.agent.skipJob", "Skip this job")' in APP


try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_the_walks_hand_over_reaches_the_finish_on_a_page_that_reveals_a_field():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_finish_reveal.js")], capture_output=True,
                         text=True, timeout=300, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-2000:]


def test_the_payload_takes_the_saved_heard_answer_from_the_answer_library(monkeypatch):
    """The walk's try and suggestion for how-did-you-hear: the profile's answer, else the one the
    person saved in the answer library on an earlier application (U.S. Bank, 2026-12-02)."""
    import ui.app as app

    class Lib:
        def lookup(self, q):
            return {"answer": "Job Boards"} if "hear" in q.lower() else None

        def close(self):
            pass

    monkeypatch.setattr(app, "_saved_identity", lambda: {"name": "Avery Example", "email": "a@example.com"})
    monkeypatch.setattr(app, "_load_prefs", lambda: {})
    monkeypatch.setattr(app, "_answer_lib", lambda: Lib())
    r = app.app.test_client().get("/api/profile/autofill", headers={"X-Tailor-Extension": "1"}).get_json()
    assert r["answers"]["hear_about_us"] == "Job Boards"
    monkeypatch.setattr(app, "_load_prefs", lambda: {"hear_about_us": "LinkedIn"})
    r = app.app.test_client().get("/api/profile/autofill", headers={"X-Tailor-Extension": "1"}).get_json()
    assert r["answers"]["hear_about_us"] == "LinkedIn"          # the profile's own answer wins
