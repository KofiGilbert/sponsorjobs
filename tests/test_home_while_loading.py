"""Home while the whole list's first download runs (2026-12-18). Right after sign-in it is tens of
MB, minutes on a slow link, and the strip showed grey cards all that time. Home now answers at once
with the preview's real jobs, marked loading, and swaps in the full list when it lands. Offline.
"""
from __future__ import annotations

import importlib
from pathlib import Path

import pytest

from sourcing.feedclient import FeedLoading

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def _rows(n):
    return [{"source_id": f"greenhouse:acme:{i}", "source": "greenhouse", "company": "Acme",
             "title": f"Data Engineer {i}", "location": "Austin, TX", "us": True, "visa": [],
             "url": f"https://acme.example/{i}", "posted_at": "2026-12-01"} for i in range(n)]


# --------------------------------------------------------------------------- Home while loading
class _LoadingFeed:
    """The bits of StaticFeed /api/jobs reads, with the whole list's first download running."""

    preview_only = False
    preview_failed = False

    def __init__(self, preview):
        self._preview = preview
        self.remembered: list = []

    def jobs(self):
        raise FeedLoading("the job list is still downloading")

    def preview_rows(self):
        return list(self._preview), {"generated_at": "2026-12-18T12:00:00+00:00"}

    def board_total(self):
        return 356133

    def remember(self, rows):
        self.remembered.extend(rows)

    def set_preview(self, on):
        self.preview_only = bool(on)

    def start_refresh(self, force=False):
        return True

    def status(self):
        return {"configured": True, "has_cache": False, "downloading": True, "failing": False,
                "preview_only": False, "error": ""}


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("TAILOR_EDITION", "official")
    monkeypatch.delenv("JOBS_SEARCH", raising=False)
    import ui.app as app_mod
    importlib.reload(app_mod)
    return app_mod


def _loading_app(A, monkeypatch, feed, usage):
    from sourcing.remotesearch import SearchUnavailable

    class _RS:
        def search(self, facets, limit=30):
            raise SearchUnavailable("down")                    # the preview file answers

    monkeypatch.setattr(A, "_feed_base_url", lambda: A.BROKER_URL + "/v1/feed")
    monkeypatch.setattr(A, "_static_feed", lambda: feed)
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, usage))
    monkeypatch.setattr(A, "_remote_search", lambda: _RS())
    A._ACCESS_CACHE.update(at=0.0, val=None, seen=None)
    return A.app.test_client()


TRIAL = {"access": "trial", "preview_size": 10,
         "trial": {"state": "active", "ends_at": "2026-12-25T12:00:00Z", "resumes_left": 3,
                   "resumes_total": 3}}


def test_home_shows_the_preview_jobs_while_the_whole_list_downloads(A, monkeypatch):
    feed = _LoadingFeed(_rows(12))
    c = _loading_app(A, monkeypatch, feed, TRIAL)
    d = c.get("/api/jobs?home=1&per_page=60").get_json()
    assert d["loading"] is True and d["feed"]["downloading"] is True
    assert len(d["jobs"]) == 10 and d["total"] == 356133     # real jobs now, not grey cards
    assert len(feed.remembered) == 10                          # so a card opens in full


def test_home_while_loading_with_no_preview_still_says_loading(A, monkeypatch):
    c = _loading_app(A, monkeypatch, _LoadingFeed([]), TRIAL)
    d = c.get("/api/jobs?home=1&per_page=60").get_json()
    assert d["loading"] is True and d["jobs"] == []


def test_the_jobs_page_keeps_its_loading_answer(A, monkeypatch):
    c = _loading_app(A, monkeypatch, _LoadingFeed(_rows(12)), TRIAL)
    d = c.get("/api/jobs?per_page=30").get_json()
    assert d["loading"] is True and d["jobs"] == [] and d["per_page"] == 30


def test_the_home_strip_shows_loading_rows_and_keeps_watching():
    i = APP_JS.index("async function loadHomeToday(")
    body = APP_JS[i:APP_JS.index("\n  }\n", i)]
    # grey cards only when the loading answer has no jobs; the download is watched either way
    assert "if (r.loading) watchFeedDownload(loadHomeToday);" in body
    assert "if (r.loading && !(r.jobs || []).length)" in body
    # a loading answer whose employers have no logo is not "No new roles today"
    assert body.index("if (!jobs.length && r.loading)") < body.index('"home.noNewRoles"')
