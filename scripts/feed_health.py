#!/usr/bin/env python3
"""What a feed build changed, per source, for the publish guard and the admin's run history
(2026-12-24). Called by scripts/build_feed.py in the merge job, before the prune:

  previous_rows   the last PUBLISHED list: the stable layout in the data dir (feed-prev/), which a
                  build only replaces when its feed is published
  analyse         per source: jobs last time and now, how many came and went, and WHY each one
                  that left did (aged out / no longer listed / left while still seen)
  apply_holds     put a held source's last published rows back into this build's list
  freshness       share of the list first seen in the last 7 days, the median age, the newest row

The rules that judge these numbers (ok / expected / held, and the run's verdict) are in
scripts/feed_state.py. Nothing here touches the network.
"""

from __future__ import annotations

import json
import sqlite3
import statistics
from datetime import datetime, timedelta, timezone
from pathlib import Path

SEEN_DAYS = 7          # backend.feed FEED_SEEN_DAYS: the crawl re-saw it this recently = still live
STALE_DAYS = 21        # sourcing.scheduler PRUNE_DAYS / NOT_CHECKED_MAX_DAYS: aged out
FRESH_DAYS = 7         # "fresh": first seen in the last 7 days
_TS = "%Y-%m-%d %H:%M:%S"   # how SQLite's CURRENT_TIMESTAMP stamps first_seen / last_seen (UTC)


def _now(now: datetime | None) -> datetime:
    return now or datetime.now(timezone.utc)


def _ts(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime(_TS)


def _parse(s) -> datetime | None:
    s = str(s or "").strip().replace("T", " ").rstrip("Z")
    if not s:
        return None
    for fmt in (_TS, "%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d"):
        try:
            return datetime.strptime(s[:26], fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def source_of(row: dict) -> str:
    return str(row.get("source") or "unknown").strip().lower() or "unknown"


def is_sponsor(row: dict) -> bool:
    return bool(row.get("sponsor_relevant"))


def previous_rows(state_dir) -> list[dict] | None:
    """The rows of the last published list, from its stable layout in `state_dir` (feed-prev/),
    or None when there is no readable one (a first run, or a damaged copy)."""
    from sourcing.feedfile import load_stable_state
    st = load_stable_state(state_dir) if state_dir and Path(state_dir).exists() else None
    if not st:
        return None
    _block, parts, removed, _d = st
    out: list[dict] = []
    for url, rows in parts.items():
        gone = removed.get(url) or set()
        out += [json.loads(r) for i, r in enumerate(rows) if i not in gone]
    return out


def counts(rows) -> dict[str, list[int]]:
    """{source: [jobs, sponsor jobs]}."""
    out: dict[str, list[int]] = {}
    for r in rows:
        c = out.setdefault(source_of(r), [0, 0])
        c[0] += 1
        c[1] += 1 if is_sponsor(r) else 0
    return out


def last_seen(jobs_db, ids: list[str], chunk: int = 900, also: str | None = None) -> dict[str, str]:
    """{source_id: last_seen} for the ids in the jobs DB's sourced_job, or in the table `also` (the
    merge's prune stash: rows this run pruned, scripts/build_feed.py prune_with_stash)."""
    out: dict[str, str] = {}
    if not ids:
        return out
    conn = sqlite3.connect(str(jobs_db))
    try:
        tables = ["sourced_job"]
        if also and conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (also,)).fetchone():
            tables.append(also)
        for t in tables:
            for i in range(0, len(ids), chunk):
                part = ids[i:i + chunk]
                q = f'SELECT source_id, last_seen FROM "{t}" WHERE source_id IN ({",".join("?" * len(part))})'
                for a, b in conn.execute(q, part):
                    out.setdefault(str(a), str(b or ""))
    finally:
        conn.close()
    return out


def analyse(prev: list[dict] | None, new: list[dict], jobs_db, now: datetime | None = None,
            also: str | None = None) -> dict:
    """Per source: {prev, prev_sponsor, built, built_sponsor, added, removed, aged_out, not_listed,
    unexplained (and each _sponsor)}. A job that left the list is
      aged_out     not seen by the crawl for STALE_DAYS (the 21-day prune; e.g. a board we cannot read)
      not_listed   not seen for SEEN_DAYS (its board no longer lists it, or an old posting stopped
                   being re-seen)
      unexplained  still seen in the last SEEN_DAYS, or gone from the jobs DB: it should still be
                   on the list (a filter change, a lost state, a bug)
    With no previous list every source is new (prev 0)."""
    t = _now(now)
    stale_cut, seen_cut = _ts(t - timedelta(days=STALE_DAYS)), _ts(t - timedelta(days=SEEN_DAYS))
    prev = prev or []
    new_ids = {str(r.get("source_id")) for r in new}
    departed = [r for r in prev if str(r.get("source_id")) not in new_ids]
    seen = last_seen(jobs_db, [str(r.get("source_id")) for r in departed], also=also) if departed else {}
    prev_ids = {str(r.get("source_id")) for r in prev}
    out: dict[str, dict] = {}

    def slot(name: str) -> dict:
        return out.setdefault(name, {k: 0 for k in (
            "prev", "prev_sponsor", "built", "built_sponsor", "added", "added_sponsor", "removed",
            "removed_sponsor", "aged_out", "aged_out_sponsor", "not_listed", "not_listed_sponsor",
            "unexplained", "unexplained_sponsor")})

    def bump(s: dict, key: str, row: dict) -> None:
        s[key] += 1
        if is_sponsor(row):
            s[key + "_sponsor"] += 1

    for r in prev:
        bump(slot(source_of(r)), "prev", r)
    for r in new:
        s = slot(source_of(r))
        bump(s, "built", r)
        if str(r.get("source_id")) not in prev_ids:
            bump(s, "added", r)
    for r in departed:
        s = slot(source_of(r))
        bump(s, "removed", r)
        ls = seen.get(str(r.get("source_id")))
        if ls is None:
            bump(s, "unexplained", r)
        elif ls < stale_cut:
            bump(s, "aged_out", r)
        elif ls < seen_cut:
            bump(s, "not_listed", r)
        else:
            bump(s, "unexplained", r)
    return out


def apply_holds(new: list[dict], prev: list[dict] | None, held) -> tuple[list[dict], int]:
    """This build's rows plus every row of a `held` source that was on the last published list and
    is not on this one. Returns (rows in the board's recency order, rows put back)."""
    held = set(held or ())
    if not held or not prev:
        return new, 0
    have = {str(r.get("source_id")) for r in new}
    back = [dict(r) for r in prev if source_of(r) in held and str(r.get("source_id")) not in have]
    if not back:
        return new, 0
    from sourcing.feedfile import recency_key
    return sorted(new + back, key=recency_key, reverse=True), len(back)


def set_published(sources: dict, rows: list[dict]) -> dict:
    """Record what each source publishes (held rows included) on its report."""
    c = counts(rows)
    for name, s in sources.items():
        s["published"], s["published_sponsor"] = c.get(name, [0, 0])
    return sources


def freshness(rows: list[dict], now: datetime | None = None) -> dict:
    """{fresh_7d_pct: share of rows first seen in the last FRESH_DAYS (0-100), median_age_days,
    newest_at (ISO, UTC)} over the rows' first_seen; None values when no row has a date."""
    t = _now(now)
    ages, newest = [], None
    for r in rows:
        d = _parse(r.get("first_seen"))
        if d is None:
            continue
        ages.append(max(0.0, (t - d).total_seconds() / 86_400))
        newest = d if newest is None or d > newest else newest
    if not ages:
        return {"fresh_7d_pct": None, "median_age_days": None, "newest_at": None}
    fresh = sum(1 for a in ages if a <= FRESH_DAYS)
    return {"fresh_7d_pct": round(100 * fresh / len(ages), 2),
            "median_age_days": round(statistics.median(ages), 2),
            "newest_at": newest.strftime("%Y-%m-%dT%H:%M:%SZ")}


def first_seen_since(jobs_db, since_iso: str | None) -> int | None:
    """Rows of the jobs DB first seen after `since_iso` (the restored state's created_at): the
    jobs this run found. None when there is no usable time."""
    d = _parse(since_iso)
    if d is None:
        return None
    conn = sqlite3.connect(str(jobs_db))
    try:
        return int(conn.execute("SELECT COUNT(*) FROM sourced_job WHERE first_seen > ?", (_ts(d),)).fetchone()[0])
    except sqlite3.Error:
        return None
    finally:
        conn.close()
