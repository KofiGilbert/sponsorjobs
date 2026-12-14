"""(2026-12-12, Walmart) A page that asks "Leave site?" before it unloads kept the pane on it with no
word (Electron cancels the move unless someone allows it). (2026-12-14) The ask holds the whole app
and sat behind other windows twice, so the app looked frozen: the app's own fill, and a move the site
makes by itself (a sign-in that ran out), leave; only a move the person just made asks, with the window
brought to the front first (shell-electron/leave_policy.js, main.js's will-prevent-unload)."""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _decide(**kw):
    js = ("const p=require(%s);console.log(JSON.stringify(p.decide(%s)))"
          % (json.dumps(str(ROOT / "shell-electron" / "leave_policy.js")), json.dumps(kw)))
    return json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True, check=True).stdout)


def test_the_app_filling_leaves():
    assert _decide(appDriving=True, sincePersonInput=500) == "leave"


def test_a_move_the_site_makes_by_itself_leaves():
    assert _decide(appDriving=False, sincePersonInput=60_000) == "leave"      # a sign-in that ran out
    assert _decide(appDriving=False, sincePersonInput=10**13) == "leave"      # never touched the pane


def test_a_move_the_person_just_made_asks():
    assert _decide(appDriving=False, sincePersonInput=800) == "ask"


def test_the_ask_brings_the_window_forward_first():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    i = main.index('wc.on("will-prevent-unload"')
    body = main[i:i + 1200]
    assert "leavePolicy.decide(" in body
    assert body.index("win.focus()") < body.index("dialog.showMessageBoxSync(win")
    assert '"Leave this page?"' in body and "if (pick === 0) e.preventDefault();" in body
    assert not re.search("[–—]", body)        # no dashes in what the person reads
