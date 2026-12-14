"""Check first, connect inline, carry on (Kofi, test build 13, 2026-11-09).

A Home request that needs an integration (GitHub, the application address, the
browser extension) checks it FIRST. Not connected: one line and a card with one Connect button,
never menu steps, and nothing promised that needs it. Once it is connected, the agent carries on
with that same request by itself (/api/agent/connected), with no new turn, and only once.
"""
from __future__ import annotations

import time
from pathlib import Path

import pytest

import ui.app as app
from agent import home
from test_home_agent import _ask, ag  # noqa: F401  (ag is the shared fixture)

# Find-and-apply plans and the SponsorJobs address are the apply agent's (six tabs, 2026-11-24):
# with it off a batch request runs nothing and forms use the own email (tests/test_six_tabs.py).
pytestmark = pytest.mark.usefixtures("apply_agent_on")

ROOT = Path(__file__).resolve().parents[1]
REPLIES: list[str] = []


def _connected():
    d = app.app.test_client().post("/api/agent/connected", json={}).get_json()
    REPLIES.append(str(d.get("text") or ""))
    return d


def _say(text):
    d, code = _ask(text)
    assert code == 200
    REPLIES.append(str(d.get("text") or ""))
    return d



# --- GitHub on Home ------------------------------------------------------------------------

def _github(monkeypatch, state):
    monkeypatch.setattr(app, "_github_connection",
                        lambda: {"connected": state["on"], "login": "kofi" if state["on"] else ""})
    monkeypatch.setattr(app, "_github_token", lambda: "t" if state["on"] else "")
    import ui.github_repos as gr
    monkeypatch.setattr(gr, "list_repos", lambda login, token="": {
        "ok": True, "login": login, "repos": [{"name": "churn-model"}, {"name": "sql-dashboards"}]})


def test_github_on_home_checks_first_then_carries_on(ag, monkeypatch):
    state = {"on": False}
    _github(monkeypatch, state)
    d = _say("check my github for projects")
    assert d["intent"]["intent"] == "github"
    assert d["text"] == "GitHub isn't connected yet."
    assert d["connect"] == {"integration": "github", "label": "Connect GitHub"}
    assert _connected()["resumed"] is False
    state["on"] = True
    r = _connected()
    assert r["resumed"] is True
    assert r["text"] == ("Connected as kofi. I can see 2 repos, newest first: churn-model and "
                         "sql-dashboards.")
    assert [b["id"] for b in r["buttons"]] == ["open_projects"]
    assert _connected()["resumed"] is False                  # once


def test_github_connected_on_home_has_no_card(ag, monkeypatch):
    _github(monkeypatch, {"on": True})
    d = _say("what's on my GitHub?")
    assert "connect" not in d
    assert d["text"].startswith("Your GitHub is connected as kofi. I can see 2 repos")


# --- the extension ---------------------------------------------------------------------------

def test_extension_checks_first_then_carries_on(ag, monkeypatch):
    monkeypatch.setattr(app, "_EXT_SEEN", {})
    d = _say("help me apply on LinkedIn")
    assert d["intent"]["intent"] == "extension"
    assert d["connect"] == {"integration": "extension", "label": "How to load"}
    assert d["text"] == "The browser extension isn't loaded yet."
    app._EXT_SEEN["at"] = time.time()                        # the extension called in
    r = _connected()
    assert r["resumed"] is True and r["text"].startswith("The extension is connected.")


# --- the words and the page ----------------------------------------------------------------

def test_no_reply_gives_menu_steps():
    texts = REPLIES + [home.connect_reply(n)["text"] for n in home.INTEGRATIONS] + [
        home.plan_text(n=2, titles=["a"], min_fit=60, auto=0, auto_companies="", auto_reason="off",
                       packages_left=None)]
    for t in texts:
        assert "Settings, then" not in t and "Settings >" not in t, t
        assert "Connect it in" not in t, t
        assert "—" not in t and "–" not in t and " - " not in t, t


def test_the_page_renders_the_card_and_carries_on():
    js = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    for needle in ("function agentConnectCard", "/api/agent/connected", 'r.next === "go"',
                   "ghAppStart()",
                   "/api/extension/status", 'addEventListener("tailor:github", () => agentConnected())'):
        assert needle in js, needle
    start = js.index("function agentConnectCard")
    block = js[start:js.index("// One turn: the person's words", start)]
    assert "Settings, then" not in block
