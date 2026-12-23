"""(2026-12-23, the owner) A resume built from the Jobs page, then Back: the job still said "Tailor &
apply" and its card had no "Your resume" mark, so one more click could spend a second resume.

Three ways back kept a row without its session (reproduced on main in a browser, fake model):
  - a role opened from a Home card is pinned on top of Jobs (JOB_FOCUS) and is not in the list the
    page reloads, so it kept the Home card's copy, made before the resume existed;
  - the Saved list (/api/jobs?saved=1) never carried ``my_session`` at all;
  - while the list reloads, the pane drawn before the build stayed on screen with its old button.

Now the page learns the session the moment a resume starts and when it is built (noteJobSession,
/api/jobs/sessions), redraws that one row and pane in place, and the Saved list carries sessions like
the All list. The button reads "Open resume" (the owner, same black button) in every language."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

import ui.app as app

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
LOCALES = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (ROOT / "ui" / "static" / "locales").glob("*.json")}


def _fn(name: str) -> str:
    m = re.search(r"(?:async\s+)?function\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", JS)
    assert m, name
    i, depth = m.end(), 1
    while depth:
        depth += {"{": 1, "}": -1}.get(JS[i], 0)
        i += 1
    return JS[m.start():i]


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "m.db"))
    monkeypatch.setattr(app, "UPLOADS_DIR", tmp_path / "up")
    monkeypatch.setattr(app, "WORKDIR", tmp_path / "cv")
    monkeypatch.setattr(app, "PALACE_DIR", tmp_path / "palace")
    monkeypatch.setattr(app, "_feed_base_url", lambda: "")
    app._SESSION.pop("s", None)
    app._SESSION_SIG.clear()
    monkeypatch.setitem(app._SESSION_RESTORE, "tried", True)
    yield app.app.test_client()
    app._SESSION.pop("s", None)


def _job(sid="greenhouse::mercy-1", title="Data Analytics and AI Product Manager", company="Mercy Health"):
    w = app._watchlist()
    try:
        w.upsert_jobs([{"source_id": sid, "source": "greenhouse", "company": company, "title": title,
                        "location": "Chicago, IL", "remote": "", "url": "", "posted_at": "2026-12-20",
                        "jd_text": f"{title} at {company}. SQL, Python, Tableau, product management."}])
    finally:
        w.close()
    return sid


def test_the_saved_list_carries_a_roles_resume_session(client):
    sid = _job()
    assert client.post("/api/jobs/save", json={"source_id": sid, "saved": True}).status_code == 200
    assert client.post("/api/session/start_job", json={"source_id": sid}).status_code == 200
    other = _job("greenhouse::other-1", "Data Analyst", "Northwind")
    client.post("/api/jobs/save", json={"source_id": other, "saved": True})
    rows = {j["source_id"]: j for j in client.get("/api/jobs?saved=1").get_json()["jobs"]}
    assert rows[sid]["my_session"]["id"] == str(app._SESSION["s"].jobname)
    assert "my_session" not in rows[other]


def test_the_page_can_ask_for_one_roles_session(client):
    sid = _job()
    assert client.post("/api/jobs/sessions", json={"ids": [sid]}).get_json() == {"sessions": {}}
    assert client.post("/api/session/start_job", json={"source_id": sid}).status_code == 200
    got = client.post("/api/jobs/sessions", json={"ids": [sid, "nope::1", ""]}).get_json()["sessions"]
    assert list(got) == [sid]
    assert got[sid]["id"] == str(app._SESSION["s"].jobname) and got[sid]["status"] == "in_progress"
    assert client.post("/api/jobs/sessions", json={}).get_json() == {"sessions": {}}


def test_a_started_resume_marks_its_job_at_once():
    tj = _fn("tailorJob")
    # the session id from start_job goes onto the job's row and pane before anything else
    assert "noteJobSession(sid," in tj and "TAILOR_JOBS[String(st.session_id)]" in tj
    assert tj.index("noteJobSession(sid,") < tj.index("if (gen !== START_GEN) return;")
    # the built resume refreshes it (keyword match for the card's "Your resume · N%")
    assert "syncJobSessions([tj.sid])" in _fn("applyState")
    # the row and pane redraw in place: the card mark, the main button (wired), the Tailored line
    rp = _fn("repaintJobSession")
    assert "feedRowMark(j)" in rp and "fdMainBtn(j)" in rp and "wireFdBtn(nb)" in rp and "fdMineLine(j)" in rp
    assert "paintFeed" not in rp
    nj = _fn("noteJobSession")
    assert "JOB_FOCUS" in nj and "LAST_JOBS" in nj and "repaintJobSession(sid)" in nj


def test_every_way_back_keeps_the_session():
    lp = _fn("loadPage")
    # the role pinned from a Home card is not in the reloaded list: its session is asked for
    assert "syncJobSessions([pinned])" in lp
    assert lp.index("const pinned") < lp.index("paintFeed();\n      if (pinned)")
    # a session learned while the list was loading survives that list
    assert "k.at > asked" in lp
    # Maud's build ends: the job's own button becomes Open resume (not Tailor & apply again)
    assert "repaintJobSession(job)" in _fn("bgEnd")


def test_the_button_says_open_resume_in_every_language():
    btn = _fn("fdMainBtn")
    assert 'sjT("jobs.openResume", "Open resume")' in btn and "\\u2192" not in btn
    assert 'OT("orb.bg.btnOpen", "Open resume")' in _fn("bgJobBtns")
    assert set(LOCALES) >= {"en", "de", "es", "fr", "pt"}
    for lang, d in LOCALES.items():
        for key in ("jobs.openResume", "orb.bg.btnOpen"):
            assert d[key] == d["tracker.openResume"], (lang, key, d[key])
            assert "→" not in d[key] and "—" not in d[key] and "–" not in d[key], (lang, key)
    assert LOCALES["en"]["jobs.openResume"] == "Open resume"
