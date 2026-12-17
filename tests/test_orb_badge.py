"""The number on Maud (2026-12-17, Kofi): only what started waiting after the person last opened
her chat, plus the team's unread replies (added by the page). The chat's list keeps every item.
Offline: no broker, no model."""
from __future__ import annotations

import re
from datetime import datetime, timedelta
from pathlib import Path

import pytest

import ui.app as app
from orb.store import OrbStore

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture()
def orb(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    for k in ("SJ_ORB", "SJ_ORB_NUDGES", "TAILOR_BROKER_URL"):
        monkeypatch.delenv(k, raising=False)
    app._ORB_REMOTE.clear()
    app._ORB_MATCHES.clear()
    monkeypatch.setattr(app, "_orb_quiet", lambda now: False)
    clock = {"now": datetime(2026, 12, 17, 9, 0, 0)}
    monkeypatch.setattr(app, "_orb_now", lambda: clock["now"])
    state = {"cands": []}
    monkeypatch.setattr(app, "_orb_candidates", lambda now: list(state["cands"]))
    c = app.app.test_client()
    c.state, c.clock = state, clock
    return c


def _f(i):
    return {"type": "followup", "key": f"followup:s{i}:2026-12-01", "text": f"Follow up with Co{i}",
            "action": {"do": "draft", "sid": f"s{i}", "label": "Draft email"}}


def _tick(orb, minutes=1):
    orb.clock["now"] += timedelta(minutes=minutes)


def _badge(orb):
    return orb.get("/api/orb/nudge?peek=1").get_json()


def test_first_run_with_a_backlog_shows_zero_and_sets_the_seen_time(orb):
    orb.state["cands"] = [_f(i) for i in range(65)]
    r = _badge(orb)
    assert r["badge"] == 0 and r["count"] == 65 and len(r["waiting"]) == 3     # the list is unchanged
    st = OrbStore(app.DB_PATH)
    try:
        assert st.pref("chat_seen_at") == "2026-12-17T09:00:00"
    finally:
        st.close()
    _tick(orb, 30)
    assert _badge(orb)["badge"] == 0                                           # still nothing new


def test_a_new_item_after_the_look_counts_and_opening_the_chat_clears_it(orb):
    orb.state["cands"] = [_f(i) for i in range(5)]
    assert _badge(orb)["badge"] == 0
    _tick(orb)
    orb.state["cands"].append(_f(99))
    r = _badge(orb)
    assert r["badge"] == 1 and r["count"] == 6
    _tick(orb)
    assert orb.post("/api/orb/seen").get_json() == {"ok": True, "badge": 0}
    r = _badge(orb)
    assert r["badge"] == 0 and r["count"] == 6                                 # seen, still listed
    _tick(orb)
    orb.state["cands"] += [_f(100), _f(101)]
    assert _badge(orb)["badge"] == 2


def test_an_item_that_comes_back_or_repeats_is_not_new(orb):
    orb.state["cands"] = [_f(1)]
    _badge(orb)
    _tick(orb)
    orb.state["cands"] = []
    _badge(orb)                                                                 # gone (expired)
    _tick(orb)
    orb.state["cands"] = [_f(1)]
    assert _badge(orb)["badge"] == 0                                           # first seen before the look


def test_twelve_new_items_show_nine_plus():
    js = (ROOT / "ui/static/orb.js").read_text()
    assert 'badge.textContent = n > 9 ? "9+" : String(n);' in js
    assert "badge.hidden = !n" in js                                           # hidden at 0


def test_twelve_new_items_count_twelve(orb):
    orb.state["cands"] = [_f(i) for i in range(3)]
    _badge(orb)
    _tick(orb)
    orb.state["cands"] += [_f(i) for i in range(10, 22)]
    assert _badge(orb)["badge"] == 12


def test_the_page_adds_the_teams_unread_replies_and_clears_on_opening_the_chat():
    js = (ROOT / "ui/static/app.js").read_text()
    assert "count: (ORB.badge || 0) + supportUnread()" in js                  # team replies still count
    assert re.search(r"MINI\.open = true; MINI\.back = \"\";\s*\n\s*orbSeen\(\);", js)   # the small chat
    assert "if (host && !CHAT_DOCKED && typeof orbSeen === \"function\") orbSeen();" in js   # the resume panel
    assert 'orbApi("/api/orb/seen", {})' in js
    assert "Math.min(3, ORB.count)" not in js                                 # never the standing list


def test_maud_own_lines_are_not_counted(orb):
    """A page intro or the daily message is not a waiting item: only the waiting kinds count."""
    orb.state["cands"] = [_f(1)]
    _badge(orb)
    _tick(orb)
    orb.state["cands"].append({"type": "intro", "key": "intro:jobs", "text": "This is Jobs"})
    orb.state["cands"].append({"type": "daily", "key": "daily:2026-12-17", "text": "Good morning"})
    assert _badge(orb)["badge"] == 0


def test_erasing_maud_data_starts_the_badge_afresh(orb):
    orb.state["cands"] = [_f(i) for i in range(4)]
    _badge(orb)
    st = OrbStore(app.DB_PATH)
    try:
        st.erase()
    finally:
        st.close()
    _tick(orb)
    assert _badge(orb)["badge"] == 0
