"""Missing job descriptions (2026-12-19): the feed build fills them from freehire, and a row that
still has none is listed after the rest, never hidden. Every freehire call here is a fake fetch:
no network, no key."""

from __future__ import annotations

import datetime
import json
import urllib.error
from datetime import date, timedelta

import pytest

import sourcing.ats as ats
from sourcing import jd_backfill as jb
from sourcing.feedfile import loads_maybe_gz, preview_rows, shard_for, write_feed
from sourcing.filters import NO_JD_CHARS, apply_facets, jd_missing, sink_no_jd
from sourcing.watchlist import Watchlist

TODAY = date(2026, 12, 19)
LONG = "Design and build data pipelines in Python and SQL for the analytics team. " * 12


@pytest.fixture(autouse=True)
def keyless_after():
    yield
    ats.disable_freehire_key()


# -- what counts as missing, and the order -------------------------------------------------- #

def test_missing_means_empty_or_under_400_characters_of_text():
    assert NO_JD_CHARS == 400
    assert jd_missing("") and jd_missing(None) and jd_missing("   ")
    assert jd_missing("x" * 399) and not jd_missing("x" * 400)
    # markup does not count: 500 characters of tags around one short line is still missing
    assert jd_missing("<div class='a-long-class-name'>" * 15 + "Apply now." + "</div>" * 15)
    assert not jd_missing(LONG)


def test_flagged_rows_go_last_in_every_order_and_none_is_hidden():
    rows = [{"source_id": "a", "nojd": 1, "salary": "$200k/yr"},
            {"source_id": "b", "salary": "$90k/yr"},
            {"source_id": "c", "nojd": 1, "salary": "$50k/yr"},
            {"source_id": "d", "salary": "$150k/yr"}]
    assert [r["source_id"] for r in apply_facets(rows)] == ["b", "d", "a", "c"]
    assert [r["source_id"] for r in apply_facets(rows, sort="pay")] == ["d", "b", "a", "c"]
    plain = [{"source_id": "x"}, {"source_id": "y"}]
    assert sink_no_jd(plain) is plain


def test_the_feed_flags_only_rows_without_a_description(tmp_path):
    def row(sid, posted):
        return {"source_id": sid, "source": "greenhouse", "company": "Acme", "title": "Engineer",
                "location": "Austin, TX", "url": f"https://acme.example/{sid}", "posted_at": posted,
                "us": True, "visa": [{"code": "H-1B"}], "sponsor": {"h1b_approvals": 5}}
    rows = [row("g:1", "2026-12-18"), row("g:2", "2026-12-17"), row("g:3", "2026-12-16")]
    write_feed(tmp_path, rows, {"g:1": "Short.", "g:2": LONG, "g:3": ""},
               generated_at="2026-12-19T00:00:00+00:00")
    jobs = {j["source_id"]: j for j in loads_maybe_gz((tmp_path / "jobs.json.gz").read_bytes())["jobs"]}
    assert jobs["g:1"]["nojd"] == 1 and jobs["g:3"]["nojd"] == 1
    assert "nojd" not in jobs["g:2"]                 # omitted when false: the file stays small


def test_the_preview_prefers_rows_with_a_description():
    slim = [{"source_id": f"s{i}", "posted_at": f"2026-12-{i + 1:02d}", "sponsor_relevant": True,
             **({"nojd": 1} if i % 3 == 0 else {})} for i in range(15)]
    got = [r["source_id"] for r in preview_rows(slim, {})]
    assert len(got) == 10 and all(int(s[1:]) % 3 for s in got)


# -- the backfill --------------------------------------------------------------------------- #

def _row(sid, title="Data Engineer", company="Acme Corp", **kw):
    return {"source_id": sid, "source": "workday", "company": company, "title": title,
            "location": "Austin, TX", "remote": "", "url": f"https://acme.example/{sid}",
            "jd_text": "", "posted_at": "2026-11-20", "salary": "", **kw}


def _store(tmp_path, rows):
    w = Watchlist(str(tmp_path / "jobs.db"))
    w.upsert_jobs([dict(r) for r in rows])
    return w


class FakeFreehire:
    """freehire's agent search: every request answers the same postings (freehire_fulltext picks
    the matching employer); `fail` scripts HTTP errors (0 = answer). Records every URL asked."""

    def __init__(self, by_company=None, fail=None):
        self.by_company, self.fail, self.urls = by_company or {}, list(fail or []), []

    def __call__(self, url, **_k):
        self.urls.append(url)
        if self.fail:
            code = self.fail.pop(0)
            if code:
                raise urllib.error.HTTPError(url, code, "x", {"Retry-After": "1"}, None)
        return {"data": [{"company": co, "title": title, "public_slug": co[:3],
                          "url": "https://acme.example/apply", "description": desc}
                         for co, (title, desc) in self.by_company.items()]}


def _run(rows, jd, tmp_path, w, fetch, env=None, today=TODAY, **kw):
    return jb.backfill(rows, jd, tmp_path, w, fetch=fetch, env=env or {}, log=lambda *a: None,
                       sleep=lambda s: None, today=today, **kw)


def test_a_found_description_is_stored_and_shipped_and_a_miss_is_remembered(tmp_path):
    rows = [_row("wd:1"), _row("wd:2", company="Beta Labs", title="Nurse"),
            _row("wd:3", jd_text=LONG)]
    w = _store(tmp_path, rows)
    jd = w.get_jd_texts([r["source_id"] for r in rows])
    fh = FakeFreehire({"Acme Corp": ("Senior Data Engineer",
                                     LONG + " The base pay for this position is $120,000 - $150,000.")})
    s = _run(rows, jd, tmp_path, w, fh)
    assert (s["candidates"], s["looked_up"], s["filled"], s["misses"]) == (2, 2, 1, 1)
    assert len(fh.urls) == 2 and all("freehire.me" in u for u in fh.urls)
    assert jd["wd:1"].startswith("Design and build") and rows[0]["salary"]
    assert w.get_jd_texts(["wd:1"])["wd:1"] == jd["wd:1"]          # in the jobs DB for good
    assert jb.load_misses(tmp_path) == {"wd:2": "2026-12-19"}
    # the next build asks nothing: the filled row is no longer short, the miss is held
    fh2 = FakeFreehire()
    s2 = _run(rows, jd, tmp_path, w, fh2, today=TODAY + timedelta(days=3))
    assert fh2.urls == [] and s2["held"] == 1 and s2["looked_up"] == 0
    # ...until 14 days have passed
    s3 = _run(rows, jd, tmp_path, w, fh2, today=TODAY + timedelta(days=14))
    assert s3["looked_up"] == 1 and len(fh2.urls) == 1
    assert jb.load_misses(tmp_path) == {"wd:2": "2027-01-02"}
    w.close()


def test_the_lookup_widens_freehire_s_window_to_the_feed_s_own():
    fh = FakeFreehire()
    ats.freehire_fulltext("Data Engineer", "Acme", fetch=fh, days=45)
    ats.freehire_fulltext("Data Engineer", "Acme", fetch=fh)
    assert "posted_within_days=45" in fh.urls[0] and "posted_within_days=14" in fh.urls[1]


def test_another_employer_or_a_cut_off_text_is_never_used(tmp_path):
    rows = [_row("wd:1"), _row("wd:2", company="Beta Labs")]
    w = _store(tmp_path, rows)
    jd = {"wd:1": "", "wd:2": ""}
    fh = FakeFreehire({"Initech": ("Data Engineer", LONG),               # another employer
                       "Beta Labs": ("Data Engineer", LONG[:600] + "...")})
    s = _run(rows, jd, tmp_path, w, fh)
    assert s["filled"] == 0 and s["misses"] == 2 and jd == {"wd:1": "", "wd:2": ""}
    w.close()


def test_a_failed_request_is_not_a_miss_and_a_run_of_them_stops_the_step(tmp_path):
    rows = [_row(f"wd:{i}") for i in range(30)]
    w = _store(tmp_path, rows)
    jd = {r["source_id"]: "" for r in rows}
    s = _run(rows, jd, tmp_path, w, FakeFreehire(fail=[500] * 30), env={"JD_BACKFILL_WORKERS": "1"})
    assert s["errors"] == jb.FAIL_STREAK_STOP and "in a row" in s["stopped"]
    assert jb.load_misses(tmp_path) == {}            # asked again next build
    assert s["skipped_by_cap"] == 30 - jb.FAIL_STREAK_STOP
    w.close()


def test_a_refused_wide_window_drops_to_14_days_and_carries_on(tmp_path):
    # the 45-day window is untested against the live API: a 400 or 422 for it is not a run of
    # failures, the rest of the build asks with the 14 days every other freehire call uses
    rows = [_row("wd:1"), _row("wd:2", company="Beta Labs", title="Nurse")]
    w = _store(tmp_path, rows)
    jd = {"wd:1": "", "wd:2": ""}
    fh = FakeFreehire({"Beta Labs": ("Nurse", LONG)}, fail=[422])
    s = _run(rows, jd, tmp_path, w, fh, env={"JD_BACKFILL_WORKERS": "1"})
    assert "posted_within_days=45" in fh.urls[0] and "posted_within_days=14" in fh.urls[1]
    assert s["days_fallback"] == "45->14" and not s["stopped"] and s["filled"] == 1
    assert jb.load_misses(tmp_path) == {}            # the refused row is asked again next build
    assert "window: 45->14 days" in jb.summary_line(s)
    w.close()


def test_429s_are_waited_out_and_the_third_stops(tmp_path):
    rows = [_row(f"wd:{i}") for i in range(10)]
    w = _store(tmp_path, rows)
    waits = []
    s = jb.backfill(rows, {r["source_id"]: "" for r in rows}, tmp_path, w,
                    fetch=FakeFreehire(fail=[429, 0, 429, 429]), env={"JD_BACKFILL_WORKERS": "1"},
                    log=lambda *a: None, sleep=waits.append, today=TODAY)
    assert s["rate_limited"] == 3 and s["stopped"] == "rate limited" and s["looked_up"] == 4
    assert s["misses"] == 1 and any(x >= 0.9 for x in waits)        # Retry-After: 1 honoured
    w.close()


def test_the_count_cap_rotates_through_the_backlog(tmp_path):
    rows = [_row(f"wd:{i}") for i in range(7)]
    w = _store(tmp_path, rows)
    jd = {r["source_id"]: "" for r in rows}
    asked = []
    for day in range(3):
        fh = FakeFreehire()
        s = _run(rows, jd, tmp_path, w, fh, env={"JD_BACKFILL_MAX": "3"},
                 today=TODAY + timedelta(days=day))
        asked.append(s["looked_up"])
    assert asked == [3, 3, 1]                        # never-asked rows first, each once
    assert set(jb.load_misses(tmp_path)) == {r["source_id"] for r in rows}
    w.close()


def test_the_time_cap_and_the_spacing_hold(tmp_path):
    rows = [_row(f"wd:{i}") for i in range(50)]
    w = _store(tmp_path, rows)
    now = [0.0]

    def sleep(sec):
        now[0] += sec
    s = jb.backfill(rows, {r["source_id"]: "" for r in rows}, tmp_path, w, fetch=FakeFreehire(),
                    env={"JD_BACKFILL_MINUTES": "0.1", "JD_BACKFILL_WORKERS": "1"},
                    log=lambda *a: None, clock=lambda: now[0], sleep=sleep, today=TODAY)
    # 6 seconds at one request every FREEHIRE_PAGED_INTERVAL (0.55 s): about 11 requests
    assert s["stopped"] == "time cap" and 9 <= s["looked_up"] <= 13
    assert s["skipped_by_cap"] == 50 - s["looked_up"]
    w.close()


def test_settings_defaults_and_bad_values():
    d = jb.settings({})
    assert d == {"on": True, "max": 3000, "minutes": 10.0, "workers": 2, "days": 45}
    assert jb.settings({"JD_BACKFILL": "0"})["on"] is False
    assert jb.settings({"JD_BACKFILL_MAX": "lots", "JD_BACKFILL_WORKERS": "64"})["max"] == 3000
    assert jb.settings({"JD_BACKFILL_WORKERS": "64"})["workers"] == jb.MAX_WORKERS


# -- in the feed build ---------------------------------------------------------------------- #

def test_without_the_key_the_build_step_asks_nothing(tmp_path):
    from scripts.build_feed import jd_backfill_step
    rows = [_row("wd:1")]
    w = _store(tmp_path, rows)
    logs = []

    def refuse(url, **_k):
        raise AssertionError("asked freehire without the key")
    assert jd_backfill_step(rows, {"wd:1": ""}, tmp_path, w, log=logs.append, fetch=refuse) == {}
    assert logs == ["[build_feed] jd backfill: skipped, no freehire API key in use"]
    w.close()


def test_the_build_fills_a_short_description_before_writing_the_feed(tmp_path, monkeypatch):
    import backend.feed as feed
    import sourcing.service as service
    from scripts import build_feed
    from sourcing.sponsors import SponsorDB
    monkeypatch.setattr(service, "SEED_WATCHLIST", tmp_path / "nope.csv")
    monkeypatch.setattr(feed, "_sponsors", lambda path: SponsorDB(str(tmp_path / "s.db")))
    monkeypatch.setenv("FREEHIRE_SPONSOR_ROWS", "0")
    monkeypatch.setenv("COMPANY_SITES_PER_RUN", "0")
    today = datetime.date.today().isoformat()
    gh_job = {"id": 11, "title": "Software Engineer", "location": {"name": "New York, NY"},
              "absolute_url": "https://boards.greenhouse.io/dropbox/jobs/11",
              "content": "<p>Build sync.</p>", "first_published": today}

    def crawl_fetch(url, timeout=20):
        return {"jobs": [gh_job]} if "greenhouse.io" in url else ([] if "lever.co" in url else {})

    asked = []

    def freehire(url, **_k):
        asked.append(url)
        assert "freehire.me" in url and "workday" not in url
        return {"data": [{"company": "Dropbox", "title": "Software Engineer", "public_slug": "d",
                          "url": "https://dropbox.example/11", "description": LONG}]}
    monkeypatch.setattr(ats, "fetch_json", freehire)
    assert ats.enable_freehire_key({"FREEHIRE_API_KEY": "test-key-123"})
    logs = []
    build_feed.build(tmp_path / "out", tmp_path / "data", fetch=crawl_fetch, log=logs.append)
    sid = "greenhouse:dropbox:11"
    sh = loads_maybe_gz((tmp_path / "out" / "jd" / f"{shard_for(sid)}.json.gz").read_bytes())
    assert sh[sid].startswith("Design and build") and len(asked) == 1
    head = loads_maybe_gz((tmp_path / "out" / "jobs.json.gz").read_bytes())
    assert [j for j in head["jobs"] if j["source_id"] == sid and "nojd" not in j]
    line = [x for x in logs if "jd backfill:" in str(x)]
    assert line and "candidates=1 looked_up=1 filled=1 misses=0 skipped_by_cap=0" in line[0]
    assert "test-key-123" not in " ".join(map(str, logs))
    # the next build asks nothing: the text is in the jobs DB now
    build_feed.build(tmp_path / "out2", tmp_path / "data", crawl=False, log=logs.append)
    assert len(asked) == 1
    assert json.loads((tmp_path / "data" / jb.MISS_FILE).read_text()) == {}


def test_the_merge_job_sets_the_caps_and_the_shards_do_not_run_it():
    from pathlib import Path
    root = Path(__file__).resolve().parent.parent
    wf = (root / ".github" / "workflows" / "feed.yml").read_text()
    merge = wf.split("build-and-upload:", 1)[1]
    assert "JD_BACKFILL_MAX" in merge and "JD_BACKFILL_MINUTES" in merge
    assert "JD_BACKFILL" not in wf.split("build-and-upload:", 1)[0]
    src = (root / "scripts" / "build_feed.py").read_text()
    # the step sits after the shard's early return, where the feed is written
    assert src.index("return {\"delta\"") < src.index("jd_backfill_step(rows, jd_by_id")


def test_home_and_the_server_search_list_rows_with_a_description_first():
    import inspect
    from pathlib import Path

    import ui.app as app
    root = Path(__file__).resolve().parent.parent
    assert "(a.nojd ? 1 : 0) - (b.nojd ? 1 : 0)" in (root / "ui" / "static" / "app.js").read_text()
    assert "sink_no_jd(rank(" in inspect.getsource(app._home_fit_rank)
    assert 'sink_no_jd(server["jobs"])' in inspect.getsource(app._jobs_search_view)
    assert "sinkNoJd(page.map(" in (root / "worker" / "src" / "search.ts").read_text()
