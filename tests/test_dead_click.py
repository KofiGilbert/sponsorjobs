"""A job page's Apply link that opens a new tab, and a control the agent presses that changes
nothing (2026-12-14, The Home Depot: the shell denied every window the app's own click opened, so
the agent pressed Apply nine times in 80 s and the page never left).

tests/js/test_dead_click.js, under node with a fake pane and brain:
* before pressing a link that opens a new tab, on the job page, the shell is told its address;
* the same control changing nothing twice: its own link is loaded in the pane once (never a
  sign-in, account, payment page or LinkedIn), else the run hands back with a plain line; never a
  third press.
tests/js/test_pane_link.js, in headless Chromium: the pane's preload tells the shell of a real
press on a new-tab link (the person's own press on the job page's Apply opened a small window over
the job page, two copies of the application), with whether the page shows a form yet.
tests/js/test_popup_policy.js (run by tests/test_audit_gaps.py) covers the window rule itself.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_a_control_that_changes_nothing_is_pressed_twice_at_most(tmp_path):
    env = dict(os.environ, SJ_TEST_TMP=str(tmp_path))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_dead_click.js")], capture_output=True,
                         text=True, timeout=180, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-2000:]


try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_the_panes_preload_tells_of_a_new_tab_link_press():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_pane_link.js")], capture_output=True,
                         text=True, timeout=180, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("pane link ok"), out.stdout[-3000:] + out.stderr[-2000:]


def test_the_shell_loads_only_the_clicked_links_own_window():
    # the window handler matches the window to the link the agent is about to press, for a few seconds
    assert "popupPolicy.sameLink(url, _appLink.href)" in MAIN
    assert "appLink: !!link, jobStage: !!(link && link.jobStage), linkedin: popupPolicy.isLinkedIn(url)" in MAIN
    # the agent tells the shell, and asks it whether a link may be loaded
    assert "appLink: (l) =>" in MAIN and "linkFollowable: (u) => popupPolicy.linkFollowable(u)" in MAIN
    # and the pane's preload, from the pane's own top frame only
    assert 'ipcMain.onFrom("pane:link", (event) => !!pane && !pane.webContents.isDestroyed() && event.sender === pane.webContents' in MAIN
