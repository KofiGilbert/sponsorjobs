"""Workday rate limits (2026-12-08): since 2026-12-01 Workday has answered 429 to the feed build's
GitHub runners for about half the watched boards, across wd1 / wd3 / wd5. The crawl honoured each
429's back-off and then went straight on to the next board on the same instance, tripping the limit
for the rest of the run and counting every skipped board as a failure.

Pinned here, offline (fake fetches, an in-memory or tmp DB, no network):
  * the run's gate (workday.WorkdayRunGate) closes an instance once a request's retries all
    answered 429, and the rest of that instance's boards are not asked at all this run;
  * those boards are DEFERRED, not failed: no error streak, no errors entry, a distinct reason;
  * the Workday boards are read longest-unread first, in their own places of the list;
  * a per-run request budget stops Workday requests, and Retry-After is still honoured.
"""

from __future__ import annotations

import re
import urllib.error
from urllib.parse import urlsplit

import pytest

from sourcing import service, workday
from sourcing.service import fair_board_order, refresh_watchlist
from sourcing.watchlist import Watchlist
from sourcing.workday import (DEFERRED_BUDGET, DEFERRED_RATE_LIMITED, HostDeferred, WorkdayRunGate,
                              instance_of)

CRITERIA = {"titles": [], "locations": [], "remote": "any", "aggregators": []}


def _429(url, retry_after=None):
    return urllib.error.HTTPError(url, 429, "Too Many Requests",
                                  {"Retry-After": retry_after} if retry_after else {}, None)


def _posting(tenant, i):
    rid = f"JR{100 + i}"
    return {"title": f"Engineer {tenant} {i}", "externalPath": f"/job/Austin-TX/Engineer_{rid}",
            "locationsText": "Austin, TX", "postedOn": "Posted Today", "bulletFields": [rid]}


class FakeWorkday:
    """Every tenant lists `rows` postings; the instances in `limited` answer 429 to everything,
    and with `detail_limited` only the detail reads of those instances do."""

    def __init__(self, limited=(), rows=2, detail_limited=()):
        self.limited = set(limited)
        self.detail_limited = set(detail_limited)
        self.rows = rows
        self.urls: list[str] = []

    def __call__(self, url, timeout=20, data=None, raw=False):
        self.urls.append(url)
        host = urlsplit(url).hostname or ""
        m = re.match(r"^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$", host)
        if not m:
            raise urllib.error.HTTPError(url, 404, "not found", {}, None)
        tenant, inst = m.groups()
        is_list = url.endswith("/jobs")
        if inst in self.limited or (inst in self.detail_limited and not is_list):
            raise _429(url)
        if is_list:
            return {"total": self.rows, "jobPostings": [_posting(tenant, i) for i in range(self.rows)]}
        return {"jobPostingInfo": {"jobDescription": f"<p>Build things at {tenant}.</p>",
                                   "location": "Austin, TX", "startDate": "2026-12-01"},
                "hiringOrganization": {"name": tenant}}

    def asked(self, tenant):
        return [u for u in self.urls if urlsplit(u).hostname.startswith(tenant + ".")]


@pytest.fixture(autouse=True)
def _no_real_waits(monkeypatch):
    monkeypatch.setattr(workday, "MAX_BACKOFF", 0.0)         # the back-off still runs, for 0 seconds
    monkeypatch.setattr(workday, "REQUEST_GAP", 0.0)
    monkeypatch.delenv("WORKDAY_REQUEST_BUDGET", raising=False)


def _store(boards):
    w = Watchlist(":memory:")
    for company, board in boards:
        w.add_company(company, "workday", board)
    w.set_criteria(dict(CRITERIA))
    return w


def _crawl(w, board):
    return {r["board_id"]: r for r in w.board_crawls()}.get(board)


# -- the gate itself ------------------------------------------------------------ #

def test_instance_of_names_the_workday_instance_and_nothing_else():
    assert instance_of("nvidia.wd5.myworkdayjobs.com") == "wd5.myworkdayjobs.com"
    assert instance_of("https://intel.wd1.myworkdayjobs.com/wday/cxs/intel/Ext/jobs") == "wd1.myworkdayjobs.com"
    assert instance_of("https://boards.greenhouse.io/acme") == ""
    assert instance_of("https://evil.example/x.wd1.myworkdayjobs.com") == ""


def test_the_breaker_trips_after_a_request_used_its_retries_on_429s():
    fake = FakeWorkday(limited={"wd1"})
    gate = WorkdayRunGate(budget=100)
    gated = gate.wrap(fake)
    url = "https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Ext/jobs"
    with pytest.raises(urllib.error.HTTPError):
        workday._request(gated, url, lambda s: None, data={})           # 1 try + MAX_RETRIES
    assert len(fake.urls) == workday.MAX_RETRIES + 1
    assert "wd1.myworkdayjobs.com" in gate.tripped
    # The instance is closed for the run: another tenant on it is not asked at all.
    with pytest.raises(HostDeferred) as hit:
        gated("https://beta.wd1.myworkdayjobs.com/wday/cxs/beta/Ext/jobs", data={})
    assert hit.value.reason == DEFERRED_RATE_LIMITED
    assert len(fake.urls) == workday.MAX_RETRIES + 1
    assert gate.deferral("beta.wd1/Ext") == DEFERRED_RATE_LIMITED
    # Other instances are untouched, and a non-Workday URL passes through uncounted.
    assert gate.deferral("gamma.wd5/Ext") == ""
    assert gated("https://gamma.wd5.myworkdayjobs.com/wday/cxs/gamma/Ext/jobs", data={})["total"] == 2
    used = gate.used
    with pytest.raises(urllib.error.HTTPError):
        gated("https://boards.greenhouse.io/x")
    assert gate.used == used


def test_a_429_that_clears_on_retry_does_not_trip_and_retry_after_is_honoured():
    calls = {"n": 0}

    def flaky(url, **kw):
        calls["n"] += 1
        if calls["n"] in (1, 3, 4):
            raise _429(url, "3")
        return {"total": 0, "jobPostings": []}

    gate = WorkdayRunGate(budget=100)
    gated = gate.wrap(flaky)
    url = "https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Ext/jobs"
    sleeps: list[float] = []
    workday._request(gated, url, sleeps.append, data={})                 # 429, then 200
    workday._request(gated, url, sleeps.append, data={})                 # 429, 429, then 200
    assert sleeps == [0.0, 0.0, 0.0]          # Retry-After 3, capped by the (patched) MAX_BACKOFF
    assert gate.tripped == {} and gate.used == 5


def test_retry_after_reaches_the_sleep_through_the_gate(monkeypatch):
    monkeypatch.setattr(workday, "MAX_BACKOFF", 60.0)
    calls = {"n": 0}

    def once(url, **kw):
        calls["n"] += 1
        if calls["n"] == 1:
            raise _429(url, "7")
        return {"total": 0, "jobPostings": []}

    sleeps: list[float] = []
    workday._request(WorkdayRunGate(budget=10).wrap(once),
                     "https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/Ext/jobs", sleeps.append, data={})
    assert sleeps == [7.0]


# -- the crawl: a rate-limited instance defers its boards, it does not fail them ------- #

def test_a_rate_limited_instance_is_skipped_for_the_rest_of_the_run_and_not_counted_as_errors():
    w = _store([("Acme", "acme.wd1/Ext"), ("Beta", "beta.wd1/Ext"), ("Cora", "cora.wd1/Ext"),
                ("Dyna", "dyna.wd5/Ext")])
    w.record_crawl("workday", "beta.wd1/Ext", False, error="HTTP Error 429: Too Many Requests")
    w.record_crawl("workday", "beta.wd1/Ext", False, error="HTTP Error 429: Too Many Requests")
    fake = FakeWorkday(limited={"wd1"})
    s = refresh_watchlist(w, fetch=fake, sleep=lambda s: None, include_aggregators=False)

    assert len(fake.asked("acme")) == workday.MAX_RETRIES + 1    # the board that found the limit
    assert fake.asked("beta") == [] and fake.asked("cora") == []  # never asked this run
    assert fake.asked("dyna")                                     # another instance still read
    assert s["errors"] == []
    assert s["boards_deferred"] == 3 and s["boards_crawled"] == 4
    assert {d["board_id"] for d in s["deferred"]} == {"acme.wd1/Ext", "beta.wd1/Ext", "cora.wd1/Ext"}
    assert s["workday"]["rate_limited_hosts"] == ["wd1.myworkdayjobs.com"]

    for board in ("acme.wd1/Ext", "cora.wd1/Ext"):
        r = _crawl(w, board)
        assert r["error"] == DEFERRED_RATE_LIMITED and r["consecutive_errors"] == 0
        assert not r["last_error"] and not r["last_ok"]
    beta = _crawl(w, "beta.wd1/Ext")                              # its old streak is left as it was
    assert beta["error"] == DEFERRED_RATE_LIMITED and beta["consecutive_errors"] == 2
    assert _crawl(w, "dyna.wd5/Ext")["last_ok"]
    assert len([j for j in w.list_jobs() if j["source_id"].startswith("workday:dyna.wd5/Ext:")]) == 2


def test_a_429_on_the_detail_reads_closes_the_instance_too():
    w = _store([("Acme", "acme.wd1/Ext"), ("Beta", "beta.wd1/Ext")])
    fake = FakeWorkday(detail_limited={"wd1"}, rows=5)
    s = refresh_watchlist(w, fetch=fake, sleep=lambda s: None, include_aggregators=False)
    details = [u for u in fake.asked("acme") if not u.endswith("/jobs")]
    # The first detail read used its retries; the gate stopped every other detail read of the
    # board (they used to be swallowed one by one, each with its own retries).
    assert len(details) == workday.MAX_RETRIES + 1
    assert fake.asked("beta") == []
    assert s["errors"] == [] and [d["board_id"] for d in s["deferred"]] == ["beta.wd1/Ext"]
    assert _crawl(w, "beta.wd1/Ext")["consecutive_errors"] == 0


def test_a_real_failure_is_still_an_error():
    w = _store([("Acme", "acme.wd1/Ext")])

    def down(url, **kw):
        raise urllib.error.HTTPError(url, 404, "not found", {}, None)

    s = refresh_watchlist(w, fetch=down, sleep=lambda s: None, include_aggregators=False)
    assert [e["company"] for e in s["errors"]] == ["Acme"] and s["boards_deferred"] == 0
    assert _crawl(w, "acme.wd1/Ext")["consecutive_errors"] == 1


# -- the request budget --------------------------------------------------------------- #

def test_the_budget_stops_workday_requests_and_defers_the_rest():
    w = _store([("Acme", "acme.wd1/Ext"), ("Beta", "beta.wd5/Ext"), ("Cora", "cora.wd3/Ext")])
    w.add_company("Gree", "greenhouse", "gree")
    fake = FakeWorkday(rows=2)                     # one list request + 2 details = 3 a board

    def fetch(url, **kw):
        if "greenhouse" in url:
            fake.urls.append(url)
            return {"jobs": []}
        return fake(url, **kw)

    gate = WorkdayRunGate(budget=4)
    s = refresh_watchlist(w, fetch=fetch, sleep=lambda s: None, include_aggregators=False,
                          workday_gate=gate)
    wd_urls = [u for u in fake.urls if "myworkdayjobs" in u]
    assert len(wd_urls) == 4 and gate.used == 4
    assert any("greenhouse" in u for u in fake.urls)       # other ATSs are not on the budget
    assert s["workday"] == {"requests": 4, "budget": 4, "rate_limited_hosts": []}
    assert [d["board_id"] for d in s["deferred"]] == ["cora.wd3/Ext"]
    assert s["deferred"][0]["reason"] == DEFERRED_BUDGET and s["errors"] == []
    assert _crawl(w, "cora.wd3/Ext")["error"] == DEFERRED_BUDGET


def test_the_budget_comes_from_the_environment(monkeypatch):
    monkeypatch.setenv("WORKDAY_REQUEST_BUDGET", "17")
    assert WorkdayRunGate().budget == 17
    monkeypatch.delenv("WORKDAY_REQUEST_BUDGET")
    assert WorkdayRunGate().budget == workday.DEFAULT_REQUEST_BUDGET
    assert WorkdayRunGate(budget=0).deferral("acme.wd1/Ext") == DEFERRED_BUDGET


# -- fair order: longest-unread Workday boards first ------------------------------------ #

def _read_at(w, board, when, column="last_ok"):
    w.record_crawl("workday", board, True)
    w._conn.execute(f"UPDATE board_crawl SET last_ok=NULL, {column}=? WHERE board_id=?", (when, board))
    w._conn.commit()


def test_workday_boards_go_longest_unread_first_in_their_own_places():
    w = Watchlist(":memory:")
    boards = [{"company": "A", "ats": "workday", "board_id": "a.wd1/X"},
              {"company": "B", "ats": "greenhouse", "board_id": "b"},
              {"company": "C", "ats": "workday", "board_id": "c.wd5/X"},
              {"company": "D", "ats": "workday", "board_id": "d.wd3/X"},
              {"company": "E", "ats": "lever", "board_id": "e"},
              {"company": "F", "ats": "workday", "board_id": "f.wd1/X"}]
    _read_at(w, "a.wd1/X", "2026-12-08 09:00:00")
    _read_at(w, "c.wd5/X", "2026-12-01 09:00:00")
    _read_at(w, "f.wd1/X", "2026-12-05 09:00:00", column="last_partial")   # a capped read counts
    # d was never read (deferred every run): it goes first.
    out = fair_board_order(boards, w)
    assert [b["board_id"] for b in out] == ["d.wd3/X", "b", "c.wd5/X", "f.wd1/X", "e", "a.wd1/X"]
    assert sorted(map(id, out)) == sorted(map(id, boards))      # same boards, nothing added or lost


def test_a_deferred_board_is_read_first_by_the_next_run():
    w = _store([("Acme", "acme.wd1/Ext"), ("Beta", "beta.wd5/Ext")])
    refresh_watchlist(w, fetch=FakeWorkday(), sleep=lambda s: None, include_aggregators=False)
    # Next run, with a budget of one request (the JDs are stored, so a board is one list read):
    # Beta's read is made the older one, so Beta goes first and Acme is deferred by the budget;
    # the run after reads Acme first, since its read is now the older.
    w._conn.execute("UPDATE board_crawl SET last_ok='2026-12-01 00:00:00' WHERE board_id='beta.wd5/Ext'")
    w._conn.commit()
    fake = FakeWorkday()
    s = refresh_watchlist(w, fetch=fake, sleep=lambda s: None, include_aggregators=False,
                          workday_gate=WorkdayRunGate(budget=1))
    assert fake.asked("beta") and not fake.asked("acme")
    assert [d["board_id"] for d in s["deferred"]] == ["acme.wd1/Ext"]
    fake = FakeWorkday()
    refresh_watchlist(w, fetch=fake, sleep=lambda s: None, include_aggregators=False,
                      workday_gate=WorkdayRunGate(budget=1))
    assert fake.asked("acme") and not fake.asked("beta")


def test_shard_assignment_is_untouched_by_the_order():
    from scripts.build_feed import board_shard, shard_boards
    boards = [{"company": f"C{i}", "ats": "workday", "board_id": f"t{i}.wd1/X"} for i in range(40)]
    w = Watchlist(":memory:")
    for i in range(0, 40, 3):
        _read_at(w, f"t{i}.wd1/X", f"2026-12-0{1 + i % 8} 00:00:00")
    for index in range(4):
        mine = shard_boards(boards, index, 4)
        out = fair_board_order(mine, w)
        assert {b["board_id"] for b in out} == {b["board_id"] for b in mine}
        assert all(board_shard(b, 4) == index for b in out)


def test_the_build_log_line_says_requests_budget_and_deferrals():
    from scripts.build_feed import workday_gate_line
    line = workday_gate_line({"workday": {"requests": 812, "budget": 6000,
                                          "rate_limited_hosts": ["wd1.myworkdayjobs.com"]},
                              "boards_deferred": 3,
                              "deferred": [{"reason": DEFERRED_RATE_LIMITED}] * 2 + [{"reason": DEFERRED_BUDGET}]},
                             index=1, count=4)
    assert "shard 1/4" in line and "requests 812/6000" in line and "wd1.myworkdayjobs.com" in line
    assert "boards deferred 3" in line and f"2 {DEFERRED_RATE_LIMITED}" in line and f"1 {DEFERRED_BUDGET}" in line
