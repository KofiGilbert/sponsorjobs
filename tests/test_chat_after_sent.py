"""After the application is sent, the resume chat stops offering things for it (2026-12-17).

Kofi: "why will i need that when it is already sent". Once the application a resume chat belongs
to is sent (the site confirmed it, the person said "Yes, I sent it", or its Tracker card is at
Applied or later), the chat drops Swap it in, the "+ skill" chips, the repo and ideas cards, Maud's
asks and the "Ready to send" lines, and ends on one line: "Sent to Appian, Dec 17." The state
comes from the server (/api/session/state carries ``sent``, /api/session/sent asks again), so it
holds after a restart. Autofill on the site's confirmation page fills nothing and says
"This one is already sent."

The page parts run under node (tests/js/test_chat_after_sent.js). Everyone here is made up.
"""
from __future__ import annotations

import importlib
import json
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
LOCALES = ("en", "de", "es", "fr", "pt")
KEYS = ("chat.sentTo", "chat.sentToNoDate", "chat.sentConfirmed", "fill.alreadySent")


def test_chat_after_sent_under_node():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_chat_after_sent.js")],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
    assert "all passed" in out.stdout


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod._SESSION.pop("s", None)
    yield mod
    mod._SESSION.pop("s", None)


class FakeBoard:
    def __init__(self, jobs):
        self.jobs = jobs

    def stage_of(self, sid):
        return (self.jobs.get(sid) or {}).get("stage")

    def board_job(self, sid):
        return self.jobs.get(sid)

    def close(self):
        pass


def _session(rid=None, job_id="", company="Appian"):
    return SimpleNamespace(company=company, _last_record_id=rid, job_id=job_id, source_job=None, jobname="s1")


def test_a_record_the_site_confirmed_is_sent(A, monkeypatch):
    monkeypatch.setattr(A, "_get_record", lambda rid: {"id": rid})
    monkeypatch.setattr(A, "_sent_state", lambda rec: {"applied": True, "applied_at": "2026-12-17T15:00:00Z",
                                                        "company": "Appian Corporation", "repost": False})
    assert A._session_sent(_session(rid=7)) == {"record_id": 7, "company": "Appian Corporation",
                                                 "applied_at": "2026-12-17T15:00:00Z"}


def test_a_record_not_sent_or_a_repost_is_not_sent(A, monkeypatch):
    monkeypatch.setattr(A, "_get_record", lambda rid: {"id": rid})
    monkeypatch.setattr(A, "_sent_state", lambda rec: {"applied": False, "repost": False})
    assert A._session_sent(_session(rid=7)) is None
    monkeypatch.setattr(A, "_sent_state", lambda rec: {"applied": True, "repost": True, "applied_at": "2026-11-01"})
    assert A._session_sent(_session(rid=7)) is None


def test_no_record_the_tracker_card_decides(A, monkeypatch):
    board = FakeBoard({"gh:1": {"stage": "applied", "company": "Appian", "applied_at": "2026-12-17"},
                       "gh:2": {"stage": "to_apply", "company": "Chewy"}})
    monkeypatch.setattr(A, "_watchlist", lambda: board)
    assert A._session_sent(_session(job_id="gh:1", company="")) == {"record_id": None, "company": "Appian",
                                                                    "applied_at": "2026-12-17"}
    assert A._session_sent(_session(job_id="gh:2")) is None
    assert A._session_sent(_session(job_id="gh:3")) is None
    assert A._session_sent(_session()) is None                     # a pasted description, no job


def test_a_broken_store_is_not_sent(A, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("no store")
    monkeypatch.setattr(A, "_get_record", boom)
    monkeypatch.setattr(A, "_watchlist", boom)
    assert A._session_sent(_session(rid=7, job_id="gh:1")) is None


def test_the_endpoint_and_the_payload(A, monkeypatch):
    c = A.app.test_client()
    r = c.get("/api/session/sent")
    assert r.status_code == 200 and r.get_json() == {"session_id": "", "sent": None}

    sent = {"record_id": 7, "company": "Appian", "applied_at": "2026-12-17"}
    monkeypatch.setattr(A, "_session_sent", lambda s: sent)
    A._SESSION["s"] = SimpleNamespace(jobname="s1")
    assert c.get("/api/session/sent").get_json() == {"session_id": "s1", "sent": sent}

    s = SimpleNamespace(jobname="s1", history=[], _state=lambda: {"asks": {"items": ["Add Kafka"]}}, job_id="", source_job=None)
    st = A._session_payload(s)
    assert st["sent"] == sent and st["asks"] is None              # nothing left to ask
    monkeypatch.setattr(A, "_session_sent", lambda s: None)
    st = A._session_payload(s)
    assert st["sent"] is None and st["asks"] == {"items": ["Add Kafka"]}


def test_the_shell_answers_is_this_the_confirmation_page():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert "async function paneSentPage()" in main
    assert 'ipcMain.handle("assist:page-sent", () => paneSentPage());' in main
    assert "appliedWatch.onSubmitted(" in main and "SENT_PAGES" in main
    assert "frameSuccess(wc, { probe: false })" in main            # never feeds the success watch
    pre = (ROOT / "shell-electron" / "preload.js").read_text(encoding="utf-8")
    assert 'pageSent: () => ipcRenderer.invoke("assist:page-sent")' in pre


def test_the_page_wires_it():
    js = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert "if (await fillOnSentPage(b)) return;" in js
    assert "chatSentOwn(" in js and "chatSentCheck" in js
    assert "!appSentNow()" in js                                    # Continue my application


def test_the_words_in_every_language():
    for lang in LOCALES:
        data = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        for k in KEYS:
            v = data.get(k)
            assert v and isinstance(v, str), (lang, k)
            assert "—" not in v and "–" not in v, (lang, k)
        assert "{c}" in data["chat.sentTo"] and "{d}" in data["chat.sentTo"], lang
        assert "{c}" in data["chat.sentToNoDate"], lang
