"""Autofill stops at a sign-in wall within moments of it showing (2026-12-01, U.S. Bank on Workday).

A finish run on a real U.S. Bank Workday job took 37 s and about 8 model steps to say "I can't
sign in for you": Apply opens Workday's "Start Your Application" chooser, Apply Manually goes to
the Create Account page, which Workday draws about 2 s after the click. The shell's wait after a
click took the "Apply With LinkedIn" frame loading under the chooser for a page load and waited
out its whole 8 s cap, and after Apply Manually it read the page before the form was drawn and
asked the model what to do with an empty page.

Pinned here, in headless Chromium (tests/js/forms_harness.js) on the real Workday markup made
anonymous (tests/fixtures/forms/workday_signin_wall.html): the shell's own in-page check
(agent.js PAGE_NOW_JS) sees no wall on the job page or under the chooser, tells the chooser is a
dialog, and sees the Create Account page and the Sign In dialog as a wall the moment they are
drawn; the page view reads both as a sign-in wall. The shell's loop timing is in
tests/js/test_signin_wall_speed.js (run below). Made-up data.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from tests.test_form_widgets import _playwright_dir, run

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "shell-electron" / "agent.js"
VIEW_JS = ROOT / "extension" / "agent_view.js"

needs_node = pytest.mark.skipif(not shutil.which("node"), reason="needs node")
needs_browser = pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                                   reason="needs node + playwright (shell-electron devDependency)")


def _page_now() -> str:
    out = subprocess.run(["node", "-e", f"process.stdout.write(require({json.dumps(str(AGENT))}).PAGE_NOW_JS)"],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-2000:]
    return out.stdout


def _walls(views: list[str]) -> list[dict]:
    """agent.js's own reading of each view: a sign-in wall, a sign-in form, a create form."""
    js = (f"const A = require({json.dumps(str(AGENT))}); const vs = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
          " process.stdout.write(JSON.stringify(vs.map((t) => ({ wall: !!A.signinWall(t, ''), signin: !!A.isSigninView(t),"
          " create: !!A.isCreateView(t) }))));")
    out = subprocess.run(["node", "-e", js], input=json.dumps(views), capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout)


def _now(s: str) -> dict:
    tag, wall, fields, dialog = s.split("|", 3)
    assert tag == "sj-now"
    return {"wall": wall == "wall", "fields": int(fields), "dialog": dialog}


VIEW = "window.TailorAgent.view({ indexBase: 1 }).text"


@needs_browser
def test_the_chooser_is_a_dialog_and_the_create_account_page_a_wall_as_soon_as_it_is_drawn(tmp_path):
    now = _page_now()
    r = run(tmp_path, "workday_signin_wall.html", [
        {"do": "inject"},
        {"do": "script", "file": str(VIEW_JS)},
        {"do": "eval", "as": "job", "js": now},
        {"do": "eval", "as": "vjob", "js": VIEW},
        {"do": "click", "sel": "#apply"},
        {"do": "wait", "ms": 600},
        {"do": "eval", "as": "chooser", "js": now},
        {"do": "eval", "as": "vchooser", "js": VIEW},
        {"do": "click", "sel": "#manual"},
        {"do": "wait", "ms": 300},
        {"do": "eval", "as": "drawing", "js": now},
        {"do": "wait", "ms": 1600},
        {"do": "eval", "as": "create", "js": now},
        {"do": "eval", "as": "vcreate", "js": VIEW},
    ])
    job, chooser, drawing, create = (_now(r[k]) for k in ("job", "chooser", "drawing", "create"))
    assert not job["wall"] and job["dialog"] == ""                       # the job page: no wall, no dialog
    assert not chooser["wall"] and chooser["dialog"]                     # the chooser: a dialog, no wall
    assert not drawing["wall"] and drawing["dialog"] == ""               # Workday still drawing the page
    assert create["wall"]                                                # the Create Account form: a wall
    w = _walls([r["vjob"], r["vchooser"], r["vcreate"]])
    assert not w[0]["wall"] and not w[1]["wall"]
    assert w[2]["wall"] and w[2]["create"], r["vcreate"]


@needs_browser
def test_workdays_sign_in_dialog_is_a_wall_in_the_page_and_in_the_view(tmp_path):
    now = _page_now()
    r = run(tmp_path, "workday_signin_wall.html", [
        {"do": "inject"},
        {"do": "script", "file": str(VIEW_JS)},
        {"do": "click", "sel": "#hdrSignIn"},
        {"do": "wait", "ms": 600},
        {"do": "eval", "as": "dialog", "js": now},
        {"do": "eval", "as": "blocker", "js": "window.TailorAutofill.pageBlocker()"},
        {"do": "eval", "as": "vdialog", "js": VIEW},
        # Workday's own ids alone (a password box not drawn yet) still read as the wall
        {"do": "eval", "as": "idsOnly", "js": "(() => { document.querySelector('input[type=password]').remove(); return 1; })()"},
        {"do": "eval", "as": "after", "js": now},
    ])
    d = _now(r["dialog"])
    assert d["wall"] and d["dialog"]
    assert r["blocker"] == "auth"
    assert _now(r["after"])["wall"]
    w = _walls([r["vdialog"]])[0]
    assert w["wall"] and w["signin"], r["vdialog"]


@needs_node
def test_the_shells_loop_stops_at_once():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_signin_wall_speed.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0, (out.stdout[-2000:] + out.stderr[-3000:])
    assert "signin wall speed ok" in out.stdout
