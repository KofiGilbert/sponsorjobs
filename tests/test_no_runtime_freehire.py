"""Nothing a user's machine runs calls freehire.me (owner decision, 2026-12-14), except its logo
image service, logo.freehire.me (owner approved 2026-12-18, for company logos by domain).

freehire's keyless API is for personal, non-commercial use only; showing its postings in a product
needs its paid API plan, and that key lives only in the feed build (scripts/build_feed.py). The
desktop app reads freehire's rows from the hosted feed, so the app, its local crawl, the job detail
view and the browser extension must never ask freehire anything themselves:

  * a keyword search that finds few jobs shows what the board holds, with no live lookup
  * a cut-off description is flagged as a preview, with no full-text lookup
  * the local crawl (first open, Refresh, the auto-updater) skips the freehire pulls
"""

from __future__ import annotations

import re
import urllib.request
from pathlib import Path

import pytest

import sourcing.ats as ats
from sourcing.watchlist import Watchlist

ROOT = Path(__file__).resolve().parent.parent

# What would reach freehire: its fetchers, the light refresh built on them, the build-only sponsor
# pass and company-website step, and its host. One exception (2026-12-18): its logo IMAGE service,
# logo.freehire.me, which the app asks for a company's logo by domain like any other logo source
# (ui/app.py _fetch_logo). That is not the job API: no postings, no search, no key.
FREEHIRE_CALLS = re.compile(
    r"freehire_(jobs|fulltext|bulk)\b|refresh_freehire_only|freehire_sponsors"
    r"|company_sites import|import company_sites|(?<!logo\.)freehire\.me/")


def test_only_the_logo_host_is_allowed():
    assert FREEHIRE_CALLS.search('API = "https://freehire.me/api/v1/companies"')
    assert FREEHIRE_CALLS.search("from sourcing.company_sites import resolve")
    assert not FREEHIRE_CALLS.search('_FH_LOGO = "https://logo.freehire.me/"')


def _runtime_sources() -> list[Path]:
    """The code that runs on a user's machine: the app (ui/), the static-feed client, the
    browser extension and the Electron shell."""
    files = sorted((ROOT / "ui").rglob("*.py"))
    files.append(ROOT / "sourcing" / "feedclient.py")
    for d in ("ui", "extension", "shell-electron"):
        files += [p for p in sorted((ROOT / d).rglob("*.js")) if "node_modules" not in p.parts]
    return files


def test_runtime_code_never_names_a_freehire_call():
    offenders = []
    for path in _runtime_sources():
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if FREEHIRE_CALLS.search(line):
                offenders.append(f"{path.relative_to(ROOT)}:{n}: {line.strip()}")
    assert not offenders, "runtime code calls freehire:\n" + "\n".join(offenders)


@pytest.fixture
def no_freehire(monkeypatch):
    """Every freehire entry point and every urllib request is recorded and refused, so a call
    from the code under test shows up in the list even where the caller swallows the error."""
    urls: list[str] = []

    def refuse(*_a, **_k):
        urls.append("freehire entry point")
        raise AssertionError("freehire was called at runtime")

    for name in ("freehire_jobs", "freehire_fulltext", "freehire_bulk"):
        monkeypatch.setattr(ats, name, refuse)
    monkeypatch.setitem(ats.AGGREGATORS, "freehire", refuse)

    def urlopen(req, *a, **k):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        urls.append(url)
        raise OSError("no network under test")

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    return urls


def _recording_fetch(seen):
    def fetch(url, **_k):
        seen.append(url)
        return {}
    return fetch


def test_the_local_crawl_skips_freehire_and_the_build_still_runs_it(monkeypatch):
    from sourcing.service import first_open_refresh, refresh_watchlist
    monkeypatch.setenv("FREEHIRE_GENERAL_BULK", "1")     # both freehire pulls would be on
    w = Watchlist(":memory:")
    seen: list[str] = []
    refresh_watchlist(w, _recording_fetch(seen), boards=[])
    first_open_refresh(w, _recording_fetch(seen), max_boards=1, max_minutes=0.01,
                       approvals=lambda c: 0, sleep=lambda s: None)
    assert not [u for u in seen if "freehire.me" in u]
    # the feed build (scripts/build_feed.py passes freehire=True) still pulls it
    refresh_watchlist(w, _recording_fetch(seen), boards=[], freehire=True)
    assert [u for u in seen if "freehire.me" in u]


def test_the_build_asks_for_the_freehire_pulls():
    src = (ROOT / "scripts" / "build_feed.py").read_text(encoding="utf-8")
    assert "freehire=True" in src


def test_a_thin_search_shows_only_the_board(tmp_path, monkeypatch, no_freehire):
    import ui.app as app
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "t.db"))
    r = app.app.test_client().get("/api/jobs?q=zzqx%20nothing%20matches")
    assert r.status_code == 200
    assert r.get_json()["jobs"] == []
    assert not [u for u in no_freehire if "freehire" in u]


def test_a_cut_off_description_is_a_preview_with_no_lookup(tmp_path, monkeypatch, no_freehire):
    import ui.app as app
    db = str(tmp_path / "t.db")
    monkeypatch.setattr(app, "DB_PATH", db)
    job = {"source_id": "adzuna:us:9", "source": "adzuna", "company": "Acme",
           "title": "Data Analyst", "location": "Austin, TX", "remote": "",
           "url": "https://www.example.com/jobs/9", "posted_at": "2026-12-10",
           "jd_text": "Analyse data with SQL and Python for the sales team. Strong…"}
    w = Watchlist(db)
    w.upsert_jobs([job])
    w.close()
    r = app.app.test_client().get("/api/jobs/detail?source_id=adzuna:us:9")
    assert r.status_code == 200
    d = r.get_json()
    assert d["jd_preview"] is True
    assert d["jd"].startswith("Analyse data with SQL")
    assert d["job"]["url"] == "https://www.example.com/jobs/9"    # the original posting stays linked
    assert not [u for u in no_freehire if "freehire" in u]


def test_an_aggregator_row_without_text_gets_none_from_the_board_lookup(no_freehire):
    from sourcing.feedclient import fetch_board_jd
    seen: list[str] = []
    assert fetch_board_jd({"source_id": "freehire::some-role", "title": "Engineer",
                           "company": "Acme"}, fetch=_recording_fetch(seen)) == ""
    assert fetch_board_jd({"source_id": "remotive::12", "title": "Engineer",
                           "company": "Acme"}, fetch=_recording_fetch(seen)) == ""
    assert seen == [] and no_freehire == []
