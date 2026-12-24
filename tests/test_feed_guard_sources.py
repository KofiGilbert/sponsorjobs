"""The per-source publish guard (2026-12-24, scripts/feed_state.py classify_sources / verdict,
scripts/feed_health.py, scripts/build_feed.py guard_build), the refused run's add-only state
(feed_state.py push --refused) and the run history row (scripts/feed_run_record.py).

The real case it fixes: on 2026-12-22 about 163,000 Workday rows reached the 21-day prune (Workday
has refused our crawler since 2026-12-01). The list fell from 370,116 to 278,874 jobs, the total-only
guard refused every run for two days, and the jobs the other sources found were never published.
Offline: no R2, no network."""

from __future__ import annotations

import datetime
import json
import shutil
import sqlite3
from pathlib import Path

import pytest

from sourcing.feedfile import loads_maybe_gz

ROOT = Path(__file__).resolve().parents[1]
_TODAY = datetime.date.today().isoformat()
_BOARDS = [f"co{i:02d}" for i in range(12)]
_QUIET = dict(log=lambda *a: None)


def _src(prev, built, aged=0, not_listed=0, unexplained=0, sp=None):
    """A source report the way scripts/feed_health.analyse writes it (sponsor numbers optional)."""
    sp = sp or {}
    return {"prev": prev, "built": built, "published": built, "aged_out": aged, "not_listed": not_listed,
            "unexplained": unexplained, "aged_out_sponsor": sp.get("aged", 0), "not_listed_sponsor": sp.get("not_listed", 0)}


# -- the rules ------------------------------------------------------------------------------- #

def test_source_status_rules():
    from scripts.feed_state import source_status
    assert source_status(100_000, 85_000, 0) == "ok"                 # within 20%
    assert source_status(0, 5_000, 0) == "ok"                        # a new source
    assert source_status(150, 10, 0) == "ok"                         # under MIN_SOURCE_DROP jobs: noise
    assert source_status(180_000, 17_000, 163_000) == "expected"     # Workday, 2026-12-22
    assert source_status(180_000, 17_000, 100_000) == "held"         # only partly explained
    assert source_status(95_000, 60_000, 2_000) == "held"            # left while still seen


def _dec22():
    """The 2026-12-22 run: Workday aged out, every other source grew."""
    from scripts import feed_state
    sources = {
        "workday": _src(180_000, 17_000, aged=163_000, sp={"aged": 150_000}),
        "greenhouse": _src(95_000, 97_000),
        "lever": _src(30_000, 31_000),
        "ashby": _src(25_116, 26_000),
        "freehire": _src(40_000, 107_874),
    }
    return feed_state.classify_sources(sources)


def test_the_dec_22_workday_age_out_publishes_with_a_note():
    from scripts import feed_state
    sources = _dec22()
    assert sum(s["prev"] for s in sources.values()) == 370_116
    assert sum(s["built"] for s in sources.values()) == 278_874
    # The old total-only guard refused it (and every run after it for two days).
    assert not feed_state.check_drop(278_874, 370_116)[0]
    assert sources["workday"]["status"] == "expected"
    assert all(sources[n]["status"] == "ok" for n in ("greenhouse", "lever", "ashby", "freehire"))
    v = feed_state.verdict(sources, 370_116, 320_291, 278_874, 229_031)
    assert v["result"] == "pass" and v["expected"] == ["workday"] and v["held"] == []
    assert "workday: 17,000 jobs vs 180,000 last time; 163,000 aged out" in v["message"]
    assert "expected, published" in v["message"]


def test_a_source_that_drops_without_explanation_is_held_and_the_rest_publishes():
    from scripts import feed_state
    sources = _dec22()
    # Greenhouse loses 35,000 rows the crawl still sees (a filter bug): held.
    sources["greenhouse"] = _src(95_000, 60_000, not_listed=2_000, unexplained=33_000)
    feed_state.classify_sources(sources)
    assert sources["greenhouse"]["status"] == "held"
    sources["greenhouse"]["published"] = 95_000                         # its last rows put back
    published = sum(s["published"] for s in sources.values())
    v = feed_state.verdict(sources, 370_116, None, published, None)
    assert v["result"] == "warn" and v["held"] == ["greenhouse"] and v["held_rows"] == 35_000
    assert "held: its last published jobs are kept" in v["message"]


def test_a_broken_run_still_blocks_like_oct_30():
    from scripts import feed_state
    # An empty restore: every source a third down, nothing explained. Holding would put back a
    # third of the list from the old copy: over the quarantine limit, so the run is refused.
    sources = feed_state.classify_sources({
        "greenhouse": _src(120_000, 81_000), "workday": _src(80_000, 54_500), "lever": _src(33_496, 23_035)})
    assert {s["status"] for s in sources.values()} == {"held"}
    for s in sources.values():
        s["published"] = s["prev"]
    v = feed_state.verdict(sources, 233_496, None, 233_496, None)
    assert v["result"] == "block" and "broken run" in v["message"]


def test_the_total_safety_net_blocks_an_unexplained_drop():
    from scripts import feed_state
    # Many sources each a little under 20% down, none held: the total is still 25% down and only a
    # sliver of it is explained. Refused, as the old guard did.
    sources = feed_state.classify_sources({f"s{i}": _src(10_000, 7_600 if i < 5 else 8_100, aged=100)
                                           for i in range(10)})
    assert all(s["status"] in ("ok", "held") for s in sources.values())
    for s in sources.values():
        s["published"] = s["prev"] if s["status"] == "held" else s["built"]
    published = sum(s["published"] for s in sources.values())
    v = feed_state.verdict(sources, 130_000, None, published, None)
    assert v["result"] == "block" and "under 80%" in v["message"]
    # The sponsor count has its own net: sponsor rows down a third, unexplained.
    ok = feed_state.classify_sources({"a": _src(100_000, 99_000)})
    assert feed_state.verdict(ok, 100_000, 80_000, 99_000, 50_000)["result"] == "block"


# -- the CLI step ---------------------------------------------------------------------------- #

def _health(sources, **kw):
    return {"format": 1, "sources": sources, "verdict": {"result": "pass", "message": ""}, "pruned": True, **kw}


def test_cli_guard_reads_the_health_report_and_writes_its_result(tmp_path, monkeypatch):
    from scripts import feed_state
    man, health, out = tmp_path / "manifest.json", tmp_path / "health.json", tmp_path / "guard.json"
    man.write_text(json.dumps({"count": 278_874, "sponsor_count": 229_031}))
    health.write_text(json.dumps(_health(_dec22())))
    monkeypatch.setattr(feed_state, "previous_count", lambda url, sm=None, fetch=None: 370_116)
    monkeypatch.setattr(feed_state, "previous_sponsor_count", lambda url, sm=None, fetch=None: 320_291)
    args = ["guard", "--manifest", str(man), "--health", str(health), "--result-out", str(out)]
    assert feed_state.main(args, **_QUIET) == 0
    assert json.loads(out.read_text())["result"] == "pass"
    # Without the report the old total-only guard refuses the same numbers.
    assert feed_state.main(["guard", "--manifest", str(man)], **_QUIET) == 3
    # A build that refused on its own baseline keeps the step refusing.
    health.write_text(json.dumps(_health(_dec22(), verdict={"result": "block", "message": "too small"})))
    assert feed_state.main(args, **_QUIET) == 3
    assert json.loads(out.read_text())["result"] == "block"
    # allow_drop needs a reason; with one the refusal is overridden and the reason recorded.
    monkeypatch.delenv("FEED_DROP_REASON", raising=False)
    assert feed_state.main(args + ["--allow-drop"], **_QUIET) == 2
    assert feed_state.main(args + ["--allow-drop", "--reason", "Workday is gone for now"], **_QUIET) == 0
    got = json.loads(out.read_text())
    assert got["result"] == "override" and got["reason"] == "Workday is gone for now"
    monkeypatch.setenv("FEED_DROP_REASON", "from the workflow input")
    assert feed_state.main(args + ["--allow-drop"], **_QUIET) == 0


# -- the build ------------------------------------------------------------------------------- #

@pytest.fixture
def world(tmp_path, monkeypatch):
    import backend.feed as feed
    import sourcing.service as service
    from scripts import feed_state
    from sourcing.sponsors import SponsorDB
    seed = tmp_path / "seed.csv"
    seed.write_text("company,ats,board_id\n" + "".join(f"Co {b},greenhouse,{b}\n" for b in _BOARDS))
    monkeypatch.setattr(service, "SEED_WATCHLIST", seed)
    monkeypatch.setattr(feed, "_sponsors", lambda path: SponsorDB(str(tmp_path / "s.db")))
    monkeypatch.setenv("FREEHIRE_SPONSOR_ROWS", "0")
    monkeypatch.setenv("CAREERSITE_LANE", "0")
    monkeypatch.setattr(feed_state, "MIN_SOURCE_DROP", 0)            # a 12-board world: every job counts

    def fetch(url, timeout=20):
        if "greenhouse.io" in url:
            board = url.split("/boards/")[1].split("/")[0]
            return {"jobs": [{"id": 1, "title": "Software Engineer", "location": {"name": "New York, NY"},
                              "absolute_url": f"https://boards.greenhouse.io/{board}/jobs/1",
                              "content": f"<p>Build {board}.</p>", "first_published": _TODAY}]}
        if "remotive.com" in url:
            return {"jobs": [{"id": 77, "company_name": "Remote Co", "title": "Software Engineer",
                              "candidate_required_location": "USA", "url": "https://remotive.com/j/77",
                              "description": "Remote role.", "publication_date": _TODAY}]}
        return {}
    from scripts import build_feed
    base = tmp_path / "base"
    build_feed.build(tmp_path / "published", base, fetch=fetch, **_QUIET)   # the live list
    # An empty shard delta: this run's crawl changed nothing, so only the guard's choices differ.
    shutil.copytree(base, tmp_path / "shard")
    build_feed.export_delta(tmp_path / "shard" / "resume_agent.db", tmp_path / "shard", "2999-01-01 00:00:00",
                            tmp_path / "shards" / "shard-0.db")
    return tmp_path, base


def _ids(out):
    return sorted(j["source_id"] for j in loads_maybe_gz((out / "jobs.json.gz").read_bytes())["jobs"])


def _sql(db, q, args=()):
    c = sqlite3.connect(db)
    try:
        r = c.execute(q, args).fetchall()
        c.commit()
        return r
    finally:
        c.close()


def _greenhouse(db, n):
    return [r[0] for r in _sql(db, "SELECT source_id FROM sourced_job WHERE source='greenhouse' ORDER BY source_id LIMIT ?", (n,))]


def _merge(tmp, base, name):
    from scripts import build_feed
    health = tmp / f"{name}.json"
    build_feed.build(tmp / name, base, crawl=False, merge=[tmp / "shards" / "shard-0.db"],
                     guard={}, health_out=health, **_QUIET)
    return json.loads(health.read_text())


def test_build_publishes_an_expected_age_out_and_prunes_it(world):
    tmp, base = world
    db = base / "resume_agent.db"
    before = _ids(tmp / "published")
    gone = _greenhouse(db, 6)                                          # their boards went unread
    _sql(db, f"UPDATE sourced_job SET last_seen=datetime('now','-30 days') WHERE source_id IN ({','.join('?' * 6)})", gone)
    h = _merge(tmp, base, "run1")
    gh = h["sources"]["greenhouse"]
    assert (gh["prev"], gh["built"], gh["aged_out"], gh["status"]) == (12, 6, 6, "expected")
    assert h["verdict"]["result"] == "pass" and h["pruned"] and h["pruned_stale"] + h["pruned_unlisted"] == 6
    assert _ids(tmp / "run1") == sorted(set(before) - set(gone))
    assert not _sql(db, f"SELECT 1 FROM sourced_job WHERE source_id IN ({','.join('?' * 6)})", gone)
    assert not _sql(db, "SELECT 1 FROM sqlite_master WHERE name='prune_stash'")   # stash dropped
    assert h["outflow"] == 6 and h["outflow_aged"] == 6 and h["fresh_7d_pct"] == 100.0


def test_build_holds_a_source_that_lost_rows_it_still_sees(world):
    tmp, base = world
    db = base / "resume_agent.db"
    before = _ids(tmp / "published")
    lost = _greenhouse(db, 3)                                         # still seen, yet off the list
    _sql(db, f"UPDATE sourced_job SET dismissed=1 WHERE source_id IN ({','.join('?' * 3)})", lost)
    h = _merge(tmp, base, "run1")
    gh = h["sources"]["greenhouse"]
    assert (gh["built"], gh["unexplained"], gh["status"], gh["published"]) == (9, 3, "held", 12)
    assert h["verdict"]["result"] == "warn" and h["held_rows"] == 3 and h["pruned"]
    assert _ids(tmp / "run1") == before                                 # its last rows went out again
    # The held list is now the baseline: the stable layout was saved.
    from scripts.feed_health import previous_rows
    assert len(previous_rows(base / "feed-prev")) == len(before)


def test_build_refused_prunes_nothing_and_keeps_the_live_layout(world):
    tmp, base = world
    db = base / "resume_agent.db"
    from scripts.feed_health import previous_rows
    layout = sorted(r["source_id"] for r in previous_rows(base / "feed-prev"))
    rows = _greenhouse(db, 12)
    _sql(db, f"UPDATE sourced_job SET dismissed=1 WHERE source_id IN ({','.join('?' * 9)})", rows[:9])
    _sql(db, "UPDATE sourced_job SET last_seen=datetime('now','-30 days') WHERE source_id=?", (rows[11],))
    n = _sql(db, "SELECT COUNT(*) FROM sourced_job")[0][0]
    h = _merge(tmp, base, "run1")
    assert h["verdict"]["result"] == "block" and h["pruned"] is False and h["pruned_stale"] == 0
    assert _sql(db, "SELECT COUNT(*) FROM sourced_job")[0][0] == n     # the aged row was put back
    assert sorted(r["source_id"] for r in previous_rows(base / "feed-prev")) == layout


def test_allow_drop_publishes_as_built(world):
    from scripts import build_feed
    tmp, base = world
    db = base / "resume_agent.db"
    lost = _greenhouse(db, 3)
    _sql(db, f"UPDATE sourced_job SET dismissed=1 WHERE source_id IN ({','.join('?' * 3)})", lost)
    build_feed.build(tmp / "run1", base, crawl=False, merge=[tmp / "shards" / "shard-0.db"],
                     guard={"allow_drop": True}, health_out=tmp / "h.json", **_QUIET)
    h = json.loads((tmp / "h.json").read_text())
    assert h["allow_drop"] and h["held_rows"] == 0 and h["pruned"]
    assert not set(lost) & set(_ids(tmp / "run1"))


# -- the refused run's state ---------------------------------------------------------------- #

class _S3:
    def __init__(self):
        self.objects: dict[str, bytes] = {}

    def put_object(self, Bucket, Key, Body, **kw):
        self.objects[Key] = bytes(Body)

    def get_object(self, Bucket, Key):
        import io
        return {"Body": io.BytesIO(self.objects[Key])}

    def upload_file(self, Filename, Bucket, Key):
        self.objects[Key] = Path(Filename).read_bytes()

    def list_objects_v2(self, Bucket, Prefix, ContinuationToken=None):
        return {"Contents": [{"Key": k} for k in sorted(self.objects) if k.startswith(Prefix)], "IsTruncated": False}

    def delete_objects(self, Bucket, Delete):
        for o in Delete["Objects"]:
            self.objects.pop(o["Key"], None)


def test_a_refused_run_saves_its_add_only_state(world):
    from scripts import feed_state
    tmp, base = world
    db = base / "resume_agent.db"
    restored = tmp / "restored.json"
    restored.write_text(json.dumps({"id": "41", "rows": _sql(db, "SELECT COUNT(*) FROM sourced_job")[0][0],
                                    "feed_count": 13, "feed_sponsor_count": 13, "created_at": "2026-12-22T04:27:00Z"}))
    _sql(db, "INSERT INTO sourced_job (source_id, source, company, title, first_seen, last_seen) "
             "VALUES ('greenhouse:new:1', 'greenhouse', 'New Co', 'Analyst', datetime('now'), datetime('now'))")
    health = tmp / "h.json"
    args = ["push", "--refused", "--data", str(base), "--id", "42", "--health", str(health),
            "--state-manifest", str(restored)]
    s3 = _S3()
    health.write_text(json.dumps({"pruned": True}))                     # a pruned build: not saved
    assert feed_state.main(args, client=s3, bucket="b", **_QUIET) == 0
    assert not s3.objects
    health.write_text(json.dumps({"pruned": False}))
    assert feed_state.main(args, client=s3, bucket="b", **_QUIET) == 0
    latest = json.loads(s3.objects["state/latest.json"])
    assert latest["id"] == "42" and latest["published"] is False and latest["base"] == "41"
    assert latest["feed_count"] == 13                                   # still the live list's count
    assert latest["rows"] == json.loads(restored.read_text())["rows"] + 1   # one new row, nothing lost
    # Fewer rows than the restored state: never saved.
    restored.write_text(json.dumps({"id": "41", "rows": 10_000}))
    s3b = _S3()
    assert feed_state.main(args, client=s3b, bucket="b", **_QUIET) == 0 and not s3b.objects


# -- the run history row --------------------------------------------------------------------- #

class _FakeD1:
    def __init__(self):
        self.db = sqlite3.connect(":memory:")
        for m in sorted((ROOT / "worker" / "migrations-search").glob("*.sql")):
            self.db.executescript(m.read_text(encoding="utf-8"))

    def query(self, sql, params=None):
        cur = self.db.execute(sql, params or [])
        cols = [c[0] for c in cur.description or []]
        out = [dict(zip(cols, r)) for r in cur.fetchall()]
        self.db.commit()
        return out


def _steps(**outcomes):
    return {k: {"outcome": v, "conclusion": v} for k, v in outcomes.items()}


def test_the_run_row_for_each_way_a_run_ends():
    from scripts import feed_run_record as R
    health = {"built_total": 278_874, "built_sponsor": 229_031, "previous_total": 370_116, "inflow": 7_400,
              "outflow": 98_642, "outflow_aged": 95_000, "manifest_count": 278_874, "manifest_sponsor_count": 229_031,
              "fresh_7d_pct": 12.5, "median_age_days": 16.0, "newest_at": "2026-12-24T11:58:00Z",
              "sources": {"workday": {"prev": 180_000, "built": 17_000, "status": "expected", "note": "aged out"}},
              "funnel": {"in_db": 437_031, "kept": 279_580}}
    ok = _steps(restore="success", build="success", guard="success", save="success", sponsors="success", upload="success", pages="skipped")
    r = R.row(run_id="1", attempt=1, health=health, guard={"result": "pass", "message": "fine"}, steps=ok, started_at=None)
    assert (r["result"], r["published"], r["published_total"], r["failed_step"]) == ("published", 1, 278_874, None)
    assert json.loads(r["sources"])["workday"]["status"] == "expected"
    refused = _steps(restore="success", build="success", guard="failure", keep="success")
    r = R.row(run_id="2", attempt=1, health=health, guard={"result": "block", "message": "too small"}, steps=refused, started_at=None)
    assert (r["result"], r["published"], r["guard_message"]) == ("refused", 0, "too small")
    failed = _steps(restore="failure")
    r = R.row(run_id="3", attempt=1, health=None, guard=None, steps=failed, started_at=None)
    assert (r["result"], r["failed_step"], r["built_total"]) == ("failed", "Restore the crawl state", None)
    r = R.row(run_id="4", attempt=1, health=health, guard={"result": "override", "reason": "Workday gone"},
              steps=ok, started_at=None)
    assert (r["result"], r["override_reason"]) == ("override", "Workday gone")
    r = R.row(run_id="5", attempt=1, health=health, guard={"result": "warn"}, steps=ok, started_at=None)
    assert r["result"] == "warn"
    # Written to a database with the search migrations; a re-run of the same attempt replaces it.
    d1 = _FakeD1()
    assert R.record(d1, r, out=open("/dev/null", "w"))
    assert R.record(d1, {**r, "result": "published"}, out=open("/dev/null", "w"))
    got = d1.query("SELECT run_id, result, fresh_7d_pct, previous_total FROM feed_run")
    assert got == [{"run_id": "5", "result": "published", "fresh_7d_pct": 12.5, "previous_total": 370_116}]


# -- the workflow ---------------------------------------------------------------------------- #

def test_the_workflow_records_every_run_and_keeps_a_refused_runs_jobs():
    import yaml
    wf = yaml.safe_load((ROOT / ".github" / "workflows" / "feed.yml").read_text())
    inputs = wf[True]["workflow_dispatch"]["inputs"] if True in wf else wf["on"]["workflow_dispatch"]["inputs"]
    assert "reason" in inputs
    crawl = wf["jobs"]["crawl"]["steps"]
    assert "inputs.reason == ''" in crawl[0]["if"]                       # allow_drop needs a reason
    steps = wf["jobs"]["build-and-upload"]["steps"]
    by = {s.get("id"): s for s in steps if s.get("id")}
    assert "--health-out" in by["build"]["run"] and "--allow-drop" in by["build"]["run"]
    assert "--health" in by["guard"]["run"] and "--result-out" in by["guard"]["run"]
    assert by["guard"]["env"]["FEED_DROP_REASON"] == "${{ inputs.reason }}"
    assert "steps.guard.outcome == 'failure'" in by["keep"]["if"] and "--refused" in by["keep"]["run"]
    last = steps[-1]
    assert last["if"] == "${{ always() }}" and last.get("continue-on-error") is True
    assert "feed_run_record.py" in last["run"] and last["env"]["SEARCH_D1_TOKEN"] == "${{ secrets.SEARCH_D1_TOKEN }}"
    names = [s.get("id") for s in steps]
    assert names.index("guard") < names.index("keep") < names.index("save")


# -- the analysis ---------------------------------------------------------------------------- #

def test_analyse_says_why_each_job_left(tmp_path):
    from scripts import feed_health
    db = tmp_path / "j.db"
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE sourced_job (source_id TEXT PRIMARY KEY, source TEXT, last_seen TEXT)")
    c.execute("CREATE TABLE prune_stash (source_id TEXT PRIMARY KEY, source TEXT, last_seen TEXT)")
    now = datetime.datetime(2026, 12, 22, 12, tzinfo=datetime.timezone.utc)
    c.executemany("INSERT INTO sourced_job VALUES (?, ?, ?)", [
        ("workday:a:1", "workday", "2026-12-01 10:00:00"),       # unseen 21 days: aged out
        ("greenhouse:b:1", "greenhouse", "2026-12-12 10:00:00"),  # unseen 10 days: no longer listed
        ("greenhouse:b:2", "greenhouse", "2026-12-21 10:00:00"),  # seen yesterday, yet off the list
    ])
    c.execute("INSERT INTO prune_stash VALUES ('workday:a:2', 'workday', '2026-11-20 00:00:00')")   # pruned this run
    c.commit()
    c.close()
    prev = [{"source_id": s, "source": s.split(":")[0], "sponsor_relevant": True} for s in
            ("workday:a:1", "workday:a:2", "workday:a:3", "greenhouse:b:1", "greenhouse:b:2", "greenhouse:b:3", "lever:c:9")]
    new = [{"source_id": "workday:a:3", "source": "workday", "sponsor_relevant": True},
           {"source_id": "greenhouse:b:3", "source": "greenhouse"},
           {"source_id": "ashby:d:1", "source": "ashby", "first_seen": "2026-12-22 08:00:00"}]
    out = feed_health.analyse(prev, new, db, now=now, also="prune_stash")
    assert (out["workday"]["prev"], out["workday"]["built"], out["workday"]["aged_out"]) == (3, 1, 2)
    assert (out["greenhouse"]["not_listed"], out["greenhouse"]["unexplained"]) == (1, 1)
    assert out["lever"]["unexplained"] == 1                        # gone from the DB altogether
    assert (out["ashby"]["prev"], out["ashby"]["added"]) == (0, 1)
    assert out["workday"]["aged_out_sponsor"] == 2
    rows, back = feed_health.apply_holds(new, prev, ["greenhouse"])
    assert back == 2 and {r["source_id"] for r in rows} >= {"greenhouse:b:1", "greenhouse:b:2"}
    f = feed_health.freshness([{"first_seen": "2026-12-22 08:00:00"}, {"first_seen": "2026-11-22 08:00:00"},
                               {"first_seen": "2026-12-20 08:00:00"}], now=now)
    assert f["fresh_7d_pct"] == pytest.approx(66.67) and f["median_age_days"] == pytest.approx(2.17, abs=0.01)
    assert f["newest_at"] == "2026-12-22T08:00:00Z"
