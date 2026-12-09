"""The 10-job preview, Home and the Tracker for an account with no trial and no plan (2026-12-08,
three bugs the owner hit in rc18). Offline: a fake broker origin, a temp data dir per test.

  1. Jobs said "Showing 0 jobs that sponsor visas" and "No roles match your filters" while the
     broker's preview list held 10 jobs. Any failure to read the broker (search index not loaded,
     preview file busy, a rate limit) became an EMPTY answer with total 0, nothing was kept to fall
     back on, and an empty search page was trusted (and kept for the life of the engine).
  2. Home said "No roles yet, open Jobs to add sources." Nobody adds sources any more.
  3. The Tracker showed 0 cards in every column while its numbers said 52 applied: the board and
     its numbers both pulled every record onto the board at the same moment, and a failed board
     load rendered an empty board.
"""
from __future__ import annotations

import gzip
import importlib
import io
import json
import re
import threading
import time
import urllib.error
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")


def _rows(n):
    return [{"source_id": f"greenhouse:acme:{i}", "source": "greenhouse", "company": f"Acme {i}",
             "title": f"Data Engineer {i}", "location": "Austin, TX", "us": True,
             "sponsor_relevant": True, "url": f"https://acme.example/{i}",
             "posted_at": "2026-12-01", "jd_text": f"About role {i}"} for i in range(n)]


class _Origin:
    """A fake broker feed route: manifest, preview file, and a switch to make it fail."""

    def __init__(self):
        self.down = False
        self.calls: list[str] = []

    def fetch(self, url, headers):
        self.calls.append(url)
        if self.down:
            raise urllib.error.HTTPError(url, 503, "Unavailable", {}, io.BytesIO(b'{"reason":"no_index"}'))
        if url.endswith("manifest.json"):
            return 200, {}, json.dumps({"count": 254813}).encode()
        if url.endswith("preview.json.gz"):
            return 200, {}, gzip.compress(json.dumps({"count": 10, "jobs": _rows(10)}).encode())
        raise urllib.error.HTTPError(url, 403, "Forbidden", {}, io.BytesIO(b'{"reason":"preview_only"}'))


def _feed(tmp_path, origin, clock=None):
    from sourcing.feedclient import StaticFeed
    kw = {"clock": clock} if clock else {}
    return StaticFeed("https://b.example/v1/feed", tmp_path / "fc", fetch=origin.fetch,
                      token=lambda: "tok", **kw)


# --------------------------------------------------------------------------- the feed client
def test_a_failed_preview_read_serves_the_last_copy_read(tmp_path):
    o, now = _Origin(), [1000.0]
    sf = _feed(tmp_path, o, clock=lambda: now[0])
    rows, head = sf.preview_rows()
    assert len(rows) == 10 and not head.get("stale") and not sf.preview_failed
    o.down = True
    now[0] += 3600                                            # past the reuse window
    rows, head = sf.preview_rows()
    assert len(rows) == 10 and head.get("stale") is True and sf.preview_failed


def test_the_preview_copy_survives_a_restart_while_the_broker_is_down(tmp_path):
    o = _Origin()
    _feed(tmp_path, o).preview_rows()
    o.down = True
    sf2 = _feed(tmp_path, o)                                  # a new engine, same data folder
    rows, head = sf2.preview_rows()
    assert len(rows) == 10 and head.get("stale") is True
    assert sf2.jd_or_limit(rows[3]["source_id"]) == ("About role 3", False)


def test_nothing_ever_read_and_the_broker_down_is_a_failure_not_an_empty_list(tmp_path):
    o = _Origin()
    o.down = True
    sf = _feed(tmp_path, o)
    assert sf.preview_rows() == ([], {}) and sf.preview_failed is True


def test_a_failed_preview_read_is_not_retried_on_every_request_until_retry(tmp_path):
    o = _Origin()
    o.down = True
    sf = _feed(tmp_path, o)
    sf.preview_rows()
    n = len(o.calls)
    sf.preview_rows()
    assert len(o.calls) == n                                  # backed off for a moment
    o.down = False
    sf.retry_preview()                                        # the Retry button
    assert len(sf.preview_rows()[0]) == 10


def test_the_board_size_is_kept_for_when_the_manifest_cannot_be_read(tmp_path):
    o, now = _Origin(), [1000.0]
    sf = _feed(tmp_path, o, clock=lambda: now[0])
    assert sf.board_total() == 254813
    o.down = True
    sf2 = _feed(tmp_path, o, clock=lambda: now[0] + 7200)
    assert sf2.board_total() == 254813


def test_an_empty_preview_search_page_is_never_kept():
    from sourcing.remotesearch import RemoteSearch
    answers = [b'{"jobs": [], "count": 0, "preview": true}',
               b'{"jobs": [{"source_id": "greenhouse:a:1"}], "count": 9, "preview": true}']
    rs = RemoteSearch("https://b.example", "/tmp", fetch=lambda u, h, t: (200, answers.pop(0)))
    assert rs.search({"q": ""}, limit=10)["jobs"] == []
    assert len(rs.search({"q": ""}, limit=10)["jobs"]) == 1   # asked again, not the kept empty page


# --------------------------------------------------------------------------- /api/jobs (preview)
@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.delenv("JOBS_SEARCH", raising=False)
    import ui.app as app_mod
    importlib.reload(app_mod)
    return app_mod


PREVIEW = {"access": "preview", "trial": {"state": "none"}, "preview_size": 10}


def _app(A, monkeypatch, sf, search):
    from sourcing.remotesearch import SearchUnavailable
    monkeypatch.setenv("TAILOR_EDITION", "official")
    monkeypatch.setattr(A, "_feed_base_url", lambda: A.BROKER_URL + "/v1/feed")
    monkeypatch.setattr(A, "_static_feed", lambda: sf)
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, PREVIEW))

    class _RS:
        retried = 0

        def search(self, facets, limit=30):
            if search is None:
                raise SearchUnavailable("503 no_index")
            return search(facets, limit)

        def retry(self):
            _RS.retried += 1
    rs = _RS()
    monkeypatch.setattr(A, "_remote_search", lambda: rs)
    A._ACCESS_CACHE.update(at=0.0, val=None, seen=None)
    return A.app.test_client(), rs


def test_bug1_an_empty_search_page_falls_back_to_the_preview_file(A, monkeypatch, tmp_path):
    sf = _feed(tmp_path, _Origin())
    c, _ = _app(A, monkeypatch, sf, lambda f, n: {"jobs": [], "count": 0, "preview": True})
    d = c.get("/api/jobs?scope=sponsors").get_json()
    assert d["preview"] is True and len(d["jobs"]) == 10 and d["total"] == 254813
    assert not d["unavailable"]


def test_bug1_broker_down_with_a_copy_kept_still_shows_the_ten(A, monkeypatch, tmp_path):
    o = _Origin()
    _feed(tmp_path, o).preview_rows()                         # read once, earlier
    o.down = True
    sf = _feed(tmp_path, o)                                   # the app was restarted
    c, _ = _app(A, monkeypatch, sf, None)
    d = c.get("/api/jobs").get_json()
    assert len(d["jobs"]) == 10 and d["total"] == 254813 and not d["unavailable"]
    h = c.get("/api/jobs?home=1").get_json()                  # Home's Today strip too
    assert len(h["jobs"]) == 10


def test_bug1_nothing_readable_says_unavailable_and_retry_reads_again(A, monkeypatch, tmp_path):
    o = _Origin()
    o.down = True
    sf = _feed(tmp_path, o)
    c, rs = _app(A, monkeypatch, sf, None)
    d = c.get("/api/jobs").get_json()
    assert d["jobs"] == [] and d["unavailable"] is True       # not an empty "no match"
    o.down = False
    r = c.post("/api/jobs/feed-retry", json={})
    assert r.status_code == 200 and type(rs).retried == 1
    d = c.get("/api/jobs").get_json()
    assert len(d["jobs"]) == 10 and not d["unavailable"]


def test_bug1_a_real_no_match_is_not_unavailable(A, monkeypatch, tmp_path):
    sf = _feed(tmp_path, _Origin())
    c, _ = _app(A, monkeypatch, sf, None)
    d = c.get("/api/jobs?q=zzzz-no-such-role").get_json()
    assert d["jobs"] == [] and d["unavailable"] is False


def test_bug1_the_page_shows_retry_not_no_roles_match_when_unavailable():
    assert "r.preview && r.unavailable" in APP_JS
    note = APP_JS.split("function renderNote()", 1)[1][:900]
    # the failure line is said once, in the list: the count line stays quiet ahead of the preview's
    assert note.index("if (FEED_DL || FEED_FAIL)") < note.index("if (FEED_PREVIEW && window.SJTrial)")


# --------------------------------------------------------------------------- bug 2: Home
def test_bug2_no_add_sources_copy_anywhere():
    for f in [ROOT / "ui" / "static" / "app.js", ROOT / "ui" / "templates" / "index.html",
              *sorted((ROOT / "ui" / "static" / "locales").glob("*.json"))]:
        assert not re.search(r"add (job )?sources", f.read_text(encoding="utf-8"), re.I), f.name


def test_bug2_home_says_unavailable_with_retry_and_a_plain_empty_line():
    body = APP_JS.split("async function loadHomeToday(", 1)[1][:3200]
    assert "feedFailed(r.feed) || r.unavailable" in body and "wireFeedRetry(el, loadHomeToday)" in body
    assert 'sjT("home.noNewRoles", "No new roles today.")' in body
    assert "el.innerHTML = feedLoadingHtml()" in body             # the loading state while it comes


# --------------------------------------------------------------------------- bug 3: Tracker
def test_bug3_board_and_numbers_never_pull_records_at_the_same_time(A, monkeypatch):
    inside, peak = [0], [0]
    lock = threading.Lock()

    def slow(w):
        with lock:
            inside[0] += 1
            peak[0] = max(peak[0], inside[0])
        time.sleep(0.05)
        with lock:
            inside[0] -= 1
        return {}
    monkeypatch.setattr(A, "_board_reconcile", slow)
    A._RECONCILE_AT["t"] = 0.0
    c = A.app.test_client()
    ts = [threading.Thread(target=lambda p=p: c.get(p)) for p in ["/api/tracker/board", "/api/tracker/metrics"] * 3]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert peak[0] == 1


def test_bug3_the_numbers_reuse_a_pull_the_board_just_made(A, monkeypatch):
    n = [0]

    def count(w):
        n[0] += 1
        return {}
    monkeypatch.setattr(A, "_board_reconcile", count)
    monkeypatch.setattr(A, "RECONCILE_REUSE", 600.0)          # a first board call also opens the sponsor data
    A._RECONCILE_AT["t"] = 0.0
    c = A.app.test_client()
    assert c.get("/api/tracker/board").status_code == 200
    assert c.get("/api/tracker/metrics").status_code == 200
    assert n[0] == 1


def test_bug3_cards_do_not_depend_on_plan_or_job_list(A, monkeypatch, tmp_path):
    # a preview account whose job list cannot be read at all still gets every card it tracked
    o = _Origin()
    o.down = True
    sf = _feed(tmp_path, o)
    sf.set_preview(True)
    c, _ = _app(A, monkeypatch, sf, None)
    for i, stage in enumerate(["applied", "applied", "interviewing", "offer", "saved"]):
        job = {"source_id": f"greenhouse:mine:{i}", "company": f"Mine {i}", "title": "Analyst",
               "url": f"https://mine.example/{i}"}
        assert c.post("/api/tracker/move", json={"source_id": job["source_id"], "stage": stage,
                                                 "job": job}).status_code == 200
    d = c.get("/api/tracker/board").get_json()
    got = {s: len(v) for s, v in d["columns"].items() if v}
    assert got == {"applied": 2, "interviewing": 1, "offer": 1, "saved": 1}
    assert c.get("/api/tracker/metrics").get_json()["applied_total"] == 4


def test_bug3_a_failed_board_load_keeps_the_cards_with_retry():
    lt = APP_JS.split("async function loadTracker()", 1)[1][:1200]
    # paints the kept copy at once, and the cards do not wait for the numbers
    assert "trkCached()" in lt and "trkFetchBoard().then" in lt
    fb = APP_JS.split("async function trkFetchBoard()", 1)[1][:900]
    assert "TRK_LOAD_FAIL = true" in fb and "TRK_CARDS = []" not in fb
    assert 'trkT("tracker.boardLoadFail", "Couldn\'t load your tracker.")' in APP_JS
    assert "trkRenderLoadErr();" in APP_JS.split("function renderTracker()", 1)[1][:400]


# --------------------------------------------------------------------------- the gate modal
def test_the_plan_prompt_has_no_sparkle_icon():
    box = INDEX.split('id="planPrompt"', 1)[1].split('id="planPromptClose"', 1)[0]
    assert "<svg" not in box and "down-mark" not in box


def test_the_new_tracker_helpers_do_not_shadow_another_function():
    # a second `function trkKeep` (the panel's Keep button) once silently replaced the board's copy
    for name in ("trkCached", "trkKeepBoard", "trkFetchBoard", "trkRenderLoadErr"):
        assert len(re.findall(rf"function {name}\(", APP_JS)) == 1, name
