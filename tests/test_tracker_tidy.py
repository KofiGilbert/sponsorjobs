"""The Resumes list and Tracker header tidy-up (2026-12-09, approved by the owner).

Behaviour, not wording or looks:
* a resume row has no application-stage pill (the meta line and date stay);
* the weekly goal is set from Home and saves through the same API as before;
* email suggestions show on their own application (tested under node with made-up cards,
  tests/js/test_tracker_board.js), with a toolbar chip that filters to them, and there is no
  inbox strip over the board;
* the CSV download sits in a "..." menu and still downloads from the same endpoint;
* Board / Table stay two switchable views, each button named for screen readers.

Made-up data only; nothing here reaches the network."""

from __future__ import annotations

import importlib
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")


def _fn(name: str) -> str:
    return JS.split(f"function {name}(", 1)[1].split("\n  }\n", 1)[0]


def _tracker_view() -> str:
    return HTML[HTML.index('id="view-tracker"'):HTML.index('id="trkScrim"')]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    return mod.app.test_client()


def test_a_resume_row_has_no_stage_pill():
    row = _fn("cvCardHTML")
    code = "\n".join(line for line in row.splitlines() if not line.strip().startswith("//"))
    assert "<select" not in code and "stage" not in code.lower()
    assert 'class="cv-row-sub"' in code and 'class="cv-row-date"' in code     # meta line and date stay


def test_the_weekly_goal_is_set_from_home_not_the_tracker():
    home = HTML[HTML.index('id="view-dashboard"'):HTML.index('id="view-cvs"')]
    assert 'id="homeGoal"' in home
    assert "goal" not in _fn("renderTrackerMetrics").lower()
    goal = _fn("renderHomeGoal")
    assert "<input" in goal and '"/api/tracker/goal"' in goal
    assert "loadHomeGoal()" in _fn("loadDashboard")


def test_the_goal_home_saves_is_the_one_the_metrics_report(client):
    assert client.post("/api/tracker/goal", json={"target": 6}).status_code == 200
    assert client.get("/api/tracker/metrics").get_json()["goal"]["target"] == 6


def test_no_inbox_strip_and_every_inbox_action_still_wired():
    view = _tracker_view()
    assert 'id="trkInbox"' not in view and "renderInboxStrip" not in JS
    bind = _fn("inboxBind")
    for act in ("accept", "dismiss", "done", "undo", "reply", "draft", "copy"):
        assert f"data-sugg-{act}" in bind, act
    assert "inboxBind(host)" in _fn("trkRenderPanelInbox")
    assert 'id="trkMailChip"' in view[view.index('class="trk-toolbar"'):]
    assert "TRK_FILTER.mail" in _fn("trkVisible")
    assert '"/api/inbox/scan"' in _fn("inboxScan")             # Scan inbox still exists


def test_the_csv_download_is_in_the_more_menu(client):
    view = _tracker_view()
    start = view.index('id="trkMoreMenu"')
    menu = view[start:view.index("</div>", start)]
    assert 'role="menu"' in menu and 'href="/api/tracker/export.csv"' in menu and "download" in menu
    assert 'aria-controls="trkMoreMenu"' in view
    assert "unemployment" not in view.lower()
    for code in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / f"ui/static/locales/{code}.json").read_text(encoding="utf-8"))
        assert "unemploy" not in d["tracker.export"].lower(), code
    r = client.get("/api/tracker/export.csv")
    assert r.status_code == 200 and "csv" in r.headers.get("Content-Type", "")


def test_board_and_table_are_named_view_buttons():
    view = _tracker_view()
    for vid in ("trkViewBoard", "trkViewTable"):
        tag = re.search(rf'<button[^>]*id="{vid}"[^>]*>', view).group(0)
        assert "aria-label=" in tag and "title=" in tag and "aria-pressed=" in tag
    assert "trkMarkView()" in _fn("trkSetView")
