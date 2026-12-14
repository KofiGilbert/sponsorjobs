"""Not checked is not gone (2026-12-14). Since 2026-12-01 Workday answers 429 to the feed build's
runners, and the run's gate (workday.WorkdayRunGate) defers every board on a rate-limited instance:
in run 49189877630, 606 of the 672 Workday boards. Their rows keep the last_seen of their last
successful read, so the feed's 7-day "still listed" window (Watchlist.list_jobs seen_days) hid
every dated row older than 45 days on those boards as if the employer had taken it down: 96,185
Workday rows on that run's state, against 1,484 on boards that were read and no longer listed them.

The rule pinned here: a row whose board had no full read since the row was last seen was NOT
CHECKED and stays published; only a full read that no longer lists the row starts its unseen
clock. A board that stays unreadable keeps a row at most scheduler.NOT_CHECKED_MAX_DAYS after it
was last actually seen. Offline: tmp DBs, fake fetches, no network."""

from __future__ import annotations

import re
import urllib.error
from urllib.parse import urlsplit

import pytest

from sourcing import workday
from sourcing.scheduler import NOT_CHECKED_MAX_DAYS, PRUNE_DAYS
from sourcing.service import refresh_watchlist
from sourcing.watchlist import Watchlist

BOARD = "acme.wd5/Ext"
SID = f"workday:{BOARD}:JR1"
WINDOW = dict(since_days=45, seen_days=7)


def _job(sid, source="workday"):
    return {"source_id": sid, "source": source, "company": "Acme", "title": "Engineer",
            "location": "Austin, TX", "remote": "", "url": f"https://x/{sid}", "jd_text": "Build.",
            "posted_at": "2020-01-01"}                       # dated long ago: only "still listed" keeps it


def _seen_ago(w, sid, days):
    w._conn.execute("UPDATE sourced_job SET last_seen=datetime('now', ?) WHERE source_id=?",
                    (f"-{days} days", sid))
    w._conn.commit()


def _board_read_ago(w, board, days, ats="workday"):
    """A full read of `board` `days` ago (last_ok), as record_crawl would have stamped it then."""
    w.record_crawl(ats, board, True, rows=1)
    w._conn.execute("UPDATE board_crawl SET last_ok=datetime('now', ?) WHERE ats=? AND board_id=?",
                    (f"-{days} days", ats, board))
    w._conn.commit()


def _listed_then_blocked(tmp_path, days):
    """A row its board listed on a full read `days` ago; the board has not been read since."""
    w = Watchlist(tmp_path / "wl.db")
    w.upsert_jobs([_job(SID)])
    _board_read_ago(w, BOARD, days)
    _seen_ago(w, SID, days)                                  # the same read listed it
    return w


def _ids(w, **kw):
    return {j["source_id"] for j in w.list_jobs(**WINDOW, **kw)}


def test_the_cap_is_three_weeks_and_no_longer_than_the_delete_rule():
    assert NOT_CHECKED_MAX_DAYS == 21
    assert NOT_CHECKED_MAX_DAYS <= PRUNE_DAYS          # a kept row is never one already deleted


def test_a_blocked_board_keeps_its_jobs(tmp_path):
    w = _listed_then_blocked(tmp_path, 10)
    w.record_deferred("workday", BOARD, workday.DEFERRED_RATE_LIMITED)   # 429: skipped this run
    assert SID in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    assert SID not in _ids(w)                    # the old rule hid it as if it were gone
    assert w.prune_unlisted(7) == 0              # and neither delete rule touches it
    assert w.prune_stale(PRUNE_DAYS) == 0
    w.close()


def test_a_failed_or_partial_read_is_not_a_check_either(tmp_path):
    w = _listed_then_blocked(tmp_path, 10)
    w.record_crawl("workday", BOARD, False, error="timed out")
    assert SID in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    w.record_crawl("workday", BOARD, True, complete=False, error="stopped at a cap")
    assert SID in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    w.close()


def test_a_really_gone_job_on_a_board_read_in_full_still_goes(tmp_path):
    w = _listed_then_blocked(tmp_path, 10)
    w.record_crawl("workday", BOARD, True, rows=1)            # read in full now, and SID not listed
    assert SID not in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    assert w.prune_unlisted(7) == 1                            # the fast prune deletes it
    assert w.get_job(SID) is None
    w.close()


def test_a_job_the_last_full_read_listed_stays_when_that_read_is_a_week_old(tmp_path):
    # last_seen == last_ok: the read listed it. Not re-checked since is not unlisted.
    w = _listed_then_blocked(tmp_path, 8)
    assert SID in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    assert w.prune_unlisted(7) == 0
    w.close()


def test_an_unreadable_board_keeps_a_job_at_most_21_days(tmp_path):
    w = _listed_then_blocked(tmp_path, NOT_CHECKED_MAX_DAYS - 1)
    w.record_deferred("workday", BOARD, workday.DEFERRED_RATE_LIMITED)
    assert SID in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    _seen_ago(w, SID, NOT_CHECKED_MAX_DAYS + 1)
    assert SID not in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    assert w.prune_stale(PRUNE_DAYS) == 1                     # and the 21-day rule deletes it
    w.close()


def test_a_row_with_no_board_keeps_the_plain_seen_window(tmp_path):
    # Aggregator / career-site rows have no board read to wait for: unseen 10 days is unseen.
    w = Watchlist(tmp_path / "wl.db")
    w.upsert_jobs([_job("careersite:jobs.example.com:1", source="careersite")])
    _seen_ago(w, "careersite:jobs.example.com:1", 10)
    assert _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS) == set()
    w.close()


def test_other_boards_reads_do_not_count_for_this_one(tmp_path):
    w = _listed_then_blocked(tmp_path, 10)
    w.upsert_jobs([_job("workday:acme.wd5/Ext2:JR9")])        # a sibling board id sharing a prefix
    w.record_crawl("workday", "acme.wd5/Ext2", True, rows=1)   # read in full now
    w.record_deferred("workday", BOARD, workday.DEFERRED_RATE_LIMITED)
    assert SID in _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    w.close()


# -- end to end: a real refresh where Workday answers 429 ------------------------------------ #

def _posting(i):
    rid = f"JR{100 + i}"
    return {"title": f"Engineer {i}", "externalPath": f"/job/Austin-TX/Engineer_{rid}",
            "locationsText": "Austin, TX", "postedOn": "Posted Today", "bulletFields": [rid]}


class FakeWorkday:
    def __init__(self, limited=False, rows=2):
        self.limited, self.rows = limited, rows

    def __call__(self, url, timeout=20, data=None, raw=False):
        if not re.match(r"^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$", urlsplit(url).hostname or ""):
            raise urllib.error.HTTPError(url, 404, "not found", {}, None)
        if self.limited:
            raise urllib.error.HTTPError(url, 429, "Too Many Requests", {}, None)
        if url.endswith("/jobs"):
            return {"total": self.rows, "jobPostings": [_posting(i) for i in range(self.rows)]}
        return {"jobPostingInfo": {"jobDescription": "<p>Build things.</p>", "location": "Austin, TX",
                                   "startDate": "2020-01-01"}, "hiringOrganization": {"name": "Acme"}}


@pytest.fixture
def _no_waits(monkeypatch):
    monkeypatch.setattr(workday, "MAX_BACKOFF", 0.0)
    monkeypatch.setattr(workday, "REQUEST_GAP", 0.0)
    monkeypatch.delenv("WORKDAY_REQUEST_BUDGET", raising=False)


def test_a_rate_limited_crawl_keeps_the_rows_and_a_good_one_drops_the_unlisted(tmp_path, _no_waits):
    w = Watchlist(tmp_path / "wl.db")
    w.add_company("Acme", "workday", BOARD)
    w.set_criteria({"titles": [], "locations": [], "remote": "any", "aggregators": []})
    refresh_watchlist(w, fetch=FakeWorkday(rows=2), sleep=lambda s: None, include_aggregators=False)
    rows = [j["source_id"] for j in w.list_jobs() if j["source"] == "workday"]
    assert len(rows) == 2
    # Ten days pass: the rows were last seen (and the board last read in full) ten days ago.
    w._conn.execute("UPDATE sourced_job SET last_seen=datetime('now','-10 days'), posted_at='2020-01-01'")
    w._conn.execute("UPDATE board_crawl SET last_ok=datetime('now','-10 days')")
    w._conn.commit()

    s = refresh_watchlist(w, fetch=FakeWorkday(limited=True), sleep=lambda s: None,
                          include_aggregators=False)
    assert s["boards_deferred"] == 1 and s["errors"] == []
    assert _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS) == set(rows)     # 429: kept
    assert w.prune_unlisted(7) == 0

    refresh_watchlist(w, fetch=FakeWorkday(rows=1), sleep=lambda s: None, include_aggregators=False)
    kept = _ids(w, unchecked_days=NOT_CHECKED_MAX_DAYS)
    assert len(kept) == 1 and kept < set(rows)                # read in full: the unlisted one is out
    assert w.prune_unlisted(7) == 1
    w.close()
