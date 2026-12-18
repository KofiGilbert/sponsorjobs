"""The job list loads from a snapshot at launch (2026-12-17).

Right after a restart the first Home list took 10 to 11 s: the engine re-read the whole
jobs.json.gz (351k rows, 8.5 s on the owner's Mac) with the GIL held, so every other request of
those seconds waited too. The parsed list is now also kept beside it as a snapshot, which loads in
well under a second. It must give back exactly the same rows, keep shared values shared, and be
ignored whenever it does not describe the current jobs.json.gz (a new download, a torn write).
"""
from __future__ import annotations

import gzip
import json
import os
import time

import pytest

from sourcing import feedclient
from sourcing.feedclient import SNAPSHOT_FILE, StaticFeed


def _rows(n=40):
    sponsor = {"cap_exempt": False, "h1b_approvals": 12}
    return [{"source_id": f"gh:acme:{i}", "company": "Acme" if i % 2 else "Globex",
             "title": f"Engineer {i}", "url": f"https://boards.greenhouse.io/acme/jobs/{i}",
             "posted_at": "2026-12-01", "visa": [{"code": "H1B", "count": 12}] if i % 2 else [],
             "sponsor": dict(sponsor)} for i in range(n)]


def _write(cache, rows, gen="2026-12-17T00:00:00Z"):
    cache.mkdir(parents=True, exist_ok=True)
    doc = {"feed_version": 1, "generated_at": gen, "count": len(rows), "attribution": {}, "jobs": rows}
    with gzip.open(cache / "jobs.json.gz", "wt", encoding="utf-8") as fh:
        json.dump(doc, fh)


def _feed(cache):
    return StaticFeed("", cache)          # no feed URL: never downloads, serves the cache


def _wait_for(path, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end and not path.exists():
        time.sleep(0.02)
    time.sleep(0.05)
    return path.exists()


def test_first_load_writes_a_snapshot_and_the_next_launch_uses_it(tmp_path, monkeypatch):
    cache = tmp_path / "feed_cache"
    _write(cache, _rows())
    jobs, header = _feed(cache).jobs()
    assert _wait_for(cache / SNAPSHOT_FILE)

    def no_json(*a, **k):
        raise AssertionError("the JSON was parsed again although the snapshot matches")
    monkeypatch.setattr(feedclient, "load_feed_file", no_json)
    jobs2, header2 = _feed(cache).jobs()          # a new launch
    assert jobs2 == jobs and header2 == header
    shared = [j["sponsor"] for j in jobs2]
    assert all(s is shared[0] for s in shared)    # repeated values stay one object (memory)


def test_a_new_download_is_never_served_from_an_old_snapshot(tmp_path):
    cache = tmp_path / "feed_cache"
    _write(cache, _rows(10))
    _feed(cache).jobs()
    assert _wait_for(cache / SNAPSHOT_FILE)
    _write(cache, _rows(3), gen="2026-12-18T00:00:00Z")
    st = (cache / "jobs.json.gz").stat()
    os.utime(cache / "jobs.json.gz", ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    jobs, header = _feed(cache).jobs()
    assert len(jobs) == 3 and header["generated_at"] == "2026-12-18T00:00:00Z"


@pytest.mark.parametrize("damage", ["truncate", "garbage", "empty"])
def test_a_damaged_snapshot_falls_back_to_the_list(tmp_path, damage):
    cache = tmp_path / "feed_cache"
    _write(cache, _rows(12))
    _feed(cache).jobs()
    snap = cache / SNAPSHOT_FILE
    assert _wait_for(snap)
    raw = snap.read_bytes()
    snap.write_bytes({"truncate": raw[: len(raw) // 2], "garbage": raw[:40] + b"x" * 200,
                      "empty": b""}[damage])
    jobs, _ = _feed(cache).jobs()
    assert len(jobs) == 12


def test_discarding_a_corrupt_list_also_drops_its_snapshot(tmp_path):
    cache = tmp_path / "feed_cache"
    _write(cache, _rows(5))
    sf = _feed(cache)
    sf.jobs()
    assert _wait_for(cache / SNAPSHOT_FILE)
    sf._discard_cached()
    assert not (cache / SNAPSHOT_FILE).exists()
