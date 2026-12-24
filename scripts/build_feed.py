#!/usr/bin/env python3
"""Build the STATIC job feed: run the same crawl the hosted kitchen ran, then write the slim list,
the sharded descriptions and a manifest into an output directory for scripts/upload_feed.py.

    python scripts/build_feed.py --data .feed-data --out .feed-out \\
        --jobs-url https://tailor.example/feed/jobs.json.gz

Runs from a scheduled GitHub Action (.github/workflows/feed.yml). `--data` is the crawl's
persistent state (the jobs DB + sponsor overlay); keep it between runs (scripts/feed_state.py
saves it in R2) so first_seen, dedup and the 21-day prune behave as they did on the server.
Reuses, never copies: sourcing.service.refresh_watchlist for the crawl and
backend.feed.feed_jobs for the sponsor-tagging / US-only / freshness shaping. GREEN-lane sources only (CLAUDE.md §6).

Aggregator policy (details + sources in docs/feed.md): keyless feeds whose API notices invite
sharing with attribution (Remotive, Remote OK) are always in, and so is freehire, whose paid API
plan (key FREEHIRE_API_KEY, this script only) licenses showing its postings in our product.
Hacker News "Who is hiring?" (facts plus a link back, sourcing/hackernews.py) is OFF unless
HN_WHOISHIRING=1: Y Combinator's terms restrict commercial use of HN content.
Keyed aggregators are governed by FEED_INCLUDE_AGGREGATORS: JSearch's publisher (OpenWeb Ninja)
grants redistribution inside a broader product, so it is included by default when RAPIDAPI_KEY is
set; Adzuna's developer terms forbid redistribution without written consent, so it is refused.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Always in the public file (terms permit sharing further; see docs/feed.md).
PUBLIC_OK_AGGREGATORS = ("remotive", "remoteok", "freehire")
# Opt-in keyless sources: in the public file only when their switch is on (HN_WHOISHIRING=1).
OPT_IN_AGGREGATORS = ("hackernews",)
# Keyed aggregators that MAY be included when FEED_INCLUDE_AGGREGATORS names them.
REDISTRIBUTABLE_KEYED = ("jsearch",)
DEFAULT_INCLUDE = "jsearch"
# The board pass stops after this many minutes so the run always finishes inside the workflow's
# 120-minute limit. A run the limit kills saves nothing (actions/cache only saves on success), so
# every later run would start from zero and be killed too -- the first run on 2026-10-06 did that.
DEFAULT_CRAWL_MINUTES = 140
CURSOR_FILE = "crawl_cursor.json"     # where the next run resumes in the board list, under --data
CAREERSITE_CURSOR_FILE = "careersite_cursor.json"   # the same for the career-site table
# The freehire search-by-sponsor pass (sourcing/freehire_sponsors.py) keeps its place in the
# employer list and its company-slug answers here; shard 0 owns both, like the career-site cursor.
FREEHIRE_SPONSOR_FILES = ("freehire_sponsor_cursor.json", "freehire_sponsor_slugs.json")
# Crawl shards (2026-10-13): the workflow splits the board list across parallel jobs, each crawling
# its own slice into a copy of the shared DB, then ONE merge job folds every shard's changes back
# into the shared DB and publishes. FEED_SHARD_INDEX / FEED_SHARD_COUNT pick the slice; the default
# 0 of 1 is the old single-job build (local runs and tests unchanged).
DELTA_SINCE_SLACK = "-5 seconds"     # export rows touched from a hair before the crawl started


def shard_config(env=None) -> tuple[int, int]:
    """(index, count) of this build's crawl shard from FEED_SHARD_INDEX / FEED_SHARD_COUNT.
    Unset means (0, 1): one shard holding every board. Raises on a nonsense pair, so a typo in
    the workflow fails the job instead of silently crawling the wrong slice."""
    env = os.environ if env is None else env
    count = int(env.get("FEED_SHARD_COUNT") or 1)
    index = int(env.get("FEED_SHARD_INDEX") or 0)
    if count < 1 or not 0 <= index < count:
        raise ValueError(f"bad crawl shard {index} of {count}")
    return index, count


def board_shard(board: dict, count: int) -> int:
    """Which of `count` shards crawls this board: a stable hash of (ats, board_id), the board's
    unique key in the watchlist. Not Python's hash() (salted per process) and not the company
    name (a seed sync can rename it), so a board stays in the same shard run after run, and a
    board added to the seed lands in one shard without moving any other."""
    if count <= 1:
        return 0
    key = f"{str(board.get('ats') or '').lower()}:{str(board.get('board_id') or '')}"
    return int(hashlib.sha1(key.encode("utf-8")).hexdigest()[:8], 16) % count


def shard_boards(boards: list[dict], index: int, count: int) -> list[dict]:
    """This shard's boards, in the watchlist's own (company-sorted) order."""
    if count <= 1:
        return list(boards)
    return [b for b in boards if board_shard(b, count) == index]


def cursor_file_for(index: int, count: int) -> str:
    """The resume-cursor file of one shard. A single-shard build keeps the original name, so the
    cursor a pre-shard run saved is still read; each real shard has its own file, so two shards
    never overwrite each other's place in the list."""
    return CURSOR_FILE if count <= 1 else f"crawl_cursor.s{index}of{count}.json"


def owns_lanes(index: int) -> bool:
    """Only the first shard runs the lanes that are not split by board (the career-site lane and
    the aggregator APIs), so a sharded run never crawls a site or calls an API twice."""
    return index == 0


def _board_key(b: dict) -> list[str]:
    """A board's place in the watchlist order (Watchlist.companies sorts by company, case-blind)."""
    return [str(b.get("company") or "").lower(), str(b.get("ats") or ""), str(b.get("board_id") or "")]


def rotate_boards(boards: list[dict], data_dir, cursor_file: str = CURSOR_FILE,
                  fallback_file: str | None = None) -> tuple[list[dict], int]:
    """The boards in crawl order for this run, starting where the last run stopped, and that start
    index. A capped run that always began at "A" would never reach the end of the list.

    The cursor remembers the next board ITSELF, not just its index: the watchlist is sorted by
    company, so a seed sync that adds boards (the 2026-10 growth roughly tripled it) shifts every
    index after the new names, and an index-only cursor would silently skip a stretch of boards
    for a whole lap. When the remembered board has gone, the run starts at the first board after
    where it sorted. An old index-only cursor still works.

    `fallback_file` is read when `cursor_file` does not exist yet: a shard's first run starts
    where the single-job crawl stopped (its remembered board, or the first after it in this
    shard's slice) rather than back at "A"."""
    if not boards:
        return [], 0
    path = Path(data_dir) / cursor_file
    if fallback_file and not path.exists():
        path = Path(data_dir) / fallback_file
    try:
        cur = json.loads(path.read_text())
        start = int(cur["next"]) % len(boards)
    except (OSError, ValueError, KeyError, TypeError):
        return list(boards), 0
    key = cur.get("key") if isinstance(cur, dict) else None
    if isinstance(key, list) and len(key) == 3:
        keys = [_board_key(b) for b in boards]
        if key in keys:
            start = keys.index(key)
        else:
            start = next((i for i, k in enumerate(keys) if k > key), 0)
    return boards[start:] + boards[:start], start


def save_cursor(data_dir, start: int, crawled: int, total: int, order: list[dict] | None = None,
                cursor_file: str = CURSOR_FILE) -> None:
    """Remember where the next run starts: `crawled` boards into this run's `order` (the rotated
    list rotate_boards returned), by index and, when the order is given, by the board's key."""
    nxt = (start + crawled) % total if total else 0
    cur: dict = {"next": nxt}
    if order and total:
        cur["key"] = _board_key(order[crawled % len(order)])
    (Path(data_dir) / cursor_file).write_text(json.dumps(cur) + "\n")


# -- shard output ("delta") and the merge --------------------------------------------------- #

def _has_table(conn, schema: str, name: str) -> bool:
    return conn.execute(f"SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=?",
                        (name,)).fetchone() is not None


def export_delta(jobs_db, data_dir, since: str, delta_path, *, index: int = 0, count: int = 1) -> dict:
    """Write what this shard's crawl changed into `delta_path` (a small SQLite file the workflow
    hands to the merge job): every sourced_job row stamped at or after `since` (inserted, updated
    or seen again), the career-site skip memory touched today, and this shard's cursor files.
    Rows the crawl did not touch are already in the shared DB, so they are not copied."""
    delta_path = Path(delta_path)
    delta_path.parent.mkdir(parents=True, exist_ok=True)
    if delta_path.exists():
        delta_path.unlink()
    conn = sqlite3.connect(str(jobs_db))
    try:
        conn.execute("ATTACH DATABASE ? AS d", (str(delta_path),))
        conn.execute("CREATE TABLE d.sourced_job AS SELECT * FROM main.sourced_job "
                     "WHERE last_seen >= datetime(?, ?) OR first_seen >= datetime(?, ?)",
                     (since, DELTA_SINCE_SLACK, since, DELTA_SINCE_SLACK))
        if _has_table(conn, "main", "careersite_skip"):
            conn.execute("CREATE TABLE d.careersite_skip AS SELECT * FROM main.careersite_skip "
                         "WHERE at >= substr(?, 1, 10)", (since,))
        if _has_table(conn, "main", "board_crawl"):
            # The outcome of every board this shard read (Watchlist.record_crawl), so the merge's
            # fast prune knows which boards answered in full this run.
            conn.execute("CREATE TABLE d.board_crawl AS SELECT * FROM main.board_crawl "
                         "WHERE updated_at >= datetime(?, ?)", (since, DELTA_SINCE_SLACK))
        conn.execute("CREATE TABLE d.delta_meta (k TEXT PRIMARY KEY, v TEXT)")
        files = [cursor_file_for(index, count)] + (
            [CAREERSITE_CURSOR_FILE, *FREEHIRE_SPONSOR_FILES] if owns_lanes(index) else [])
        for name in files:
            f = Path(data_dir) / name
            if f.exists():
                conn.execute("INSERT INTO d.delta_meta VALUES (?, ?)", (f"file:{name}", f.read_text()))
        conn.execute("INSERT INTO d.delta_meta VALUES ('shard', ?)", (f"{index}/{count}",))
        conn.execute("INSERT INTO d.delta_meta VALUES ('since', ?)", (since,))
        conn.commit()
        rows = conn.execute("SELECT COUNT(*) FROM d.sourced_job").fetchone()[0]
        conn.execute("DETACH DATABASE d")
    finally:
        conn.close()
    return {"rows": rows, "path": str(delta_path)}


def merge_delta(jobs_db, data_dir, delta_path, log=print) -> dict:
    """Fold one shard's delta into the shared DB: each row is inserted, or replaces the stored
    copy when it was seen at least as recently (so merging the same delta twice, or two deltas
    in either order, ends the same). first_seen keeps the earlier of the two, so a role never
    looks newer than it is. The shard's cursor files are written into `data_dir`, which moves
    that shard's place in the board list forward; a shard that produced no delta keeps its old
    cursor and simply resumes from there next run."""
    from sourcing.watchlist import Watchlist
    Watchlist(str(jobs_db)).close()                       # the shared DB exists, fully migrated
    conn = sqlite3.connect(str(jobs_db))
    try:
        conn.execute("ATTACH DATABASE ? AS d", (str(delta_path),))
        if not _has_table(conn, "d", "sourced_job"):
            raise ValueError(f"{delta_path} is not a crawl-shard delta")
        main_cols = [r[1] for r in conn.execute("PRAGMA main.table_info(sourced_job)")]
        cols = [c for c in (r[1] for r in conn.execute("PRAGMA d.table_info(sourced_job)")) if c in main_cols]
        upd = [c for c in cols if c not in ("source_id", "first_seen")]
        # A shard that started from the SLIM state (scripts/feed_state.py) holds JD_HELD in place
        # of each stored description: its row keeps the description this DB already has.
        from scripts.feed_state import JD_HELD
        held = "'" + JD_HELD.replace("'", "''") + "'"
        sets = ", ".join(f"{c}=CASE WHEN excluded.{c} = {held} THEN sourced_job.{c} ELSE excluded.{c} END"
                         if c == "jd_text" else f"{c}=excluded.{c}" for c in upd)
        if "first_seen" in cols:
            sets += (", first_seen=CASE WHEN sourced_job.first_seen IS NULL OR excluded.first_seen "
                     "< sourced_job.first_seen THEN excluded.first_seen ELSE sourced_job.first_seen END")
        cl = ", ".join(cols)
        cur = conn.execute(
            f"INSERT INTO main.sourced_job ({cl}) SELECT {cl} FROM d.sourced_job WHERE true "
            f"ON CONFLICT(source_id) DO UPDATE SET {sets} "
            "WHERE sourced_job.last_seen IS NULL OR excluded.last_seen >= sourced_job.last_seen")
        rows = cur.rowcount
        if "jd_text" in cols:
            heldq = f"SELECT source_id FROM d.sourced_job WHERE jd_text = {held}"
            # A held row this DB did not have (a state mismatch: it was pruned here) has no text to
            # keep; it is stored without one, so the next crawl fetches the description again.
            conn.execute(f"UPDATE main.sourced_job SET jd_text='' WHERE jd_text = {held} "
                         f"AND source_id IN ({heldq})")
            # The shard's salary backfill (service.refresh_watchlist -> backfill_salaries) reads
            # the description, which a slim shard does not hold: re-run it here for those rows,
            # so the stored salary is what a shard on the full state would have written.
            from sourcing.ats import salary_from_text
            for sid, jd in conn.execute(
                    f"SELECT source_id, jd_text FROM main.sourced_job WHERE source_id IN ({heldq}) "
                    "AND (salary IS NULL OR salary = '') AND jd_text IS NOT NULL AND jd_text <> ''"
                    ).fetchall():
                try:
                    pay = salary_from_text(jd)
                except Exception:  # noqa: BLE001 - one odd description never stops the build
                    pay = ""
                if pay:
                    conn.execute("UPDATE main.sourced_job SET salary=? WHERE source_id=?", (pay, sid))
        if _has_table(conn, "d", "careersite_skip"):
            conn.execute("CREATE TABLE IF NOT EXISTS main.careersite_skip ("
                         "url TEXT PRIMARY KEY, host TEXT, reason TEXT, at TEXT)")
            conn.execute("INSERT OR REPLACE INTO main.careersite_skip (url, host, reason, at) "
                         "SELECT url, host, reason, at FROM d.careersite_skip")
        if _has_table(conn, "d", "board_crawl"):
            # Newer wins, per column: each timestamp keeps the later of the two, and the error
            # text and streak come from the copy stamped last. Idempotent and order-free, like
            # the rows above. A delta from a build before the table existed simply has none.
            # `rows` (the last full read's count) follows the later last_ok. Columns a delta
            # from an older build lacks are left as they are.
            bcols = [r[1] for r in conn.execute("PRAGMA d.table_info(board_crawl)")]
            later = "excluded.updated_at >= coalesce(board_crawl.updated_at, '')"
            later_ok = "coalesce(excluded.last_ok, '') >= coalesce(board_crawl.last_ok, '')"
            sets = [f"{c}=nullif(max(coalesce(board_crawl.{c}, ''), coalesce(excluded.{c}, '')), '')"
                    for c in ("last_ok", "last_partial", "last_error", "updated_at")]
            sets += [f"error=CASE WHEN {later} THEN excluded.error ELSE board_crawl.error END",
                     f"consecutive_errors=CASE WHEN {later} THEN excluded.consecutive_errors "
                     "ELSE board_crawl.consecutive_errors END"]
            if "rows" in bcols:
                sets.append(f"rows=CASE WHEN {later_ok} THEN excluded.rows ELSE board_crawl.rows END")
            cl = ", ".join(c for c in ("ats", "board_id", "last_ok", "last_partial", "last_error", "error",
                                       "consecutive_errors", "updated_at", "rows") if c in bcols)
            conn.execute(
                f"INSERT INTO main.board_crawl ({cl}) SELECT {cl} FROM d.board_crawl WHERE true "
                "ON CONFLICT(ats, board_id) DO UPDATE SET " + ", ".join(sets))
        meta = dict(conn.execute("SELECT k, v FROM d.delta_meta").fetchall()) \
            if _has_table(conn, "d", "delta_meta") else {}
        conn.commit()
        conn.execute("DETACH DATABASE d")
    finally:
        conn.close()
    for k, v in meta.items():
        if k.startswith("file:"):
            name = Path(k[5:]).name                        # a bare file name, never a path
            if name.endswith(".json"):
                (Path(data_dir) / name).write_text(v)
    log(f"[build_feed] merged shard {meta.get('shard', '?')}: {rows} rows from {delta_path}")
    return {"rows": rows, "shard": meta.get("shard")}


def prune_rows(w, log=print, where: str = "crawl") -> tuple[int, int]:
    """Both prune rules, the fast one first, with one log line so each run shows their effect:
    a row unseen FAST_PRUNE_DAYS whose board was read in full since goes (Watchlist.prune_unlisted:
    the board answered and did not list it), then every row unseen PRUNE_DAYS goes
    (prune_stale, the safety net for boards that failed to load and for sources with no board).
    Returns (unlisted, stale)."""
    from sourcing.scheduler import FAST_PRUNE_DAYS, PRUNE_DAYS
    unlisted = w.prune_unlisted(FAST_PRUNE_DAYS)
    stale = w.prune_stale(PRUNE_DAYS)
    log(f"[build_feed] {where}: pruned unlisted={unlisted} (unseen {FAST_PRUNE_DAYS} days on a board "
        f"read in full since) stale={stale} (unseen {PRUNE_DAYS} days)")
    return unlisted, stale


PRUNE_STASH = "prune_stash"   # the merge's pruned rows, until the publish guard has decided


def prune_with_stash(jobs_db, log=print) -> tuple[int, int]:
    """The merge's prune (prune_rows), with every deleted row copied to PRUNE_STASH first (a
    temporary trigger on this connection), so the publish guard can put rows back: a held source's
    (unstash with its name) or all of them for a run it refuses (an add-only state). The feed is
    still built from the pruned DB, exactly as before. Returns (unlisted, stale)."""
    from sourcing.watchlist import Watchlist
    w = Watchlist(jobs_db)
    c = w._conn
    try:
        cols = [r[1] for r in c.execute("PRAGMA main.table_info(sourced_job)")]
        cl = ", ".join(f'"{x}"' for x in cols)
        c.execute(f"DROP TABLE IF EXISTS main.{PRUNE_STASH}")
        c.execute(f"CREATE TABLE main.{PRUNE_STASH} AS SELECT * FROM main.sourced_job WHERE 0")
        c.execute(f"CREATE TEMP TRIGGER prune_stash_copy BEFORE DELETE ON main.sourced_job BEGIN "
                  f"INSERT INTO main.{PRUNE_STASH} ({cl}) VALUES ({', '.join('OLD.' + chr(34) + x + chr(34) for x in cols)}); END")
        try:
            return prune_rows(w, log, "merge")
        finally:
            c.execute("DROP TRIGGER IF EXISTS temp.prune_stash_copy")
            c.commit()
    finally:
        w.close()


def unstash(jobs_db, sources=None, log=print) -> int:
    """Put pruned rows back from PRUNE_STASH: those of `sources`, or every one when sources is
    None; then drop the stash. Returns how many rows came back."""
    conn = sqlite3.connect(str(jobs_db))
    try:
        if not _has_table(conn, "main", PRUNE_STASH):
            return 0
        cols = ", ".join(f'"{r[1]}"' for r in conn.execute(f"PRAGMA main.table_info({PRUNE_STASH})"))
        n = 0
        if sources is None or sources:
            where = "" if sources is None else f" WHERE source IN ({','.join('?' * len(sources))})"
            n = conn.execute(f"INSERT OR IGNORE INTO main.sourced_job ({cols}) SELECT {cols} FROM main.{PRUNE_STASH}{where}",
                             tuple(sources or ())).rowcount
        conn.execute(f"DROP TABLE main.{PRUNE_STASH}")
        conn.commit()
    finally:
        conn.close()
    if n:
        log(f"[build_feed] merge: put back {n} pruned rows ("
            + ("the run is refused: nothing is removed" if sources is None else f"held: {', '.join(sources)}") + ")")
    return n


def guard_build(rows: list[dict], jobs_db, data_dir, guard: dict, log=print, now=None) -> tuple[dict, list[dict], list[str]]:
    """The publish guard, per source (scripts/feed_state.py classify_sources / verdict), run in the
    merge job after the prune, while its rows are still in PRUNE_STASH (prune_with_stash). Compares this
    build's `rows` with the last published list (the stable layout in the data dir), puts a held
    source's last published rows back (unless allow_drop), and returns (health, rows, held). The
    health report is what the workflow records (scripts/feed_run_record.py) and the guard step
    re-checks against the live manifest."""
    from scripts import feed_health, feed_state
    from sourcing.feedfile import STABLE_STATE_DIR
    allow = bool(guard.get("allow_drop"))
    prev = feed_health.previous_rows(Path(data_dir) / STABLE_STATE_DIR)
    sources = feed_state.classify_sources(feed_health.analyse(prev, rows, jobs_db, now=now, also=PRUNE_STASH))
    built, built_sp = len(rows), sum(1 for r in rows if r.get("sponsor_relevant"))
    held = sorted(n for n, s in sources.items() if s["status"] == "held")
    put_back = 0
    if held and not allow:
        rows, put_back = feed_health.apply_holds(rows, prev, held)
    feed_health.set_published(sources, rows)
    previous = feed_state.previous_count(guard.get("previous_url") or "", guard.get("state_manifest") or None)
    previous_sp = feed_state.previous_sponsor_count(guard.get("previous_url") or "", guard.get("state_manifest") or None)
    if previous is None and prev is not None:
        previous = len(prev)
        previous_sp = sum(1 for r in prev if r.get("sponsor_relevant"))
    published_sp = sum(1 for r in rows if r.get("sponsor_relevant"))
    v = feed_state.verdict(sources, previous, previous_sp, len(rows), published_sp)
    restored = {}
    try:
        if guard.get("state_manifest"):
            restored = json.loads(Path(guard["state_manifest"]).read_text())
    except (OSError, ValueError):
        restored = {}
    removed = sum(s["removed"] for s in sources.values())
    health = {
        "format": 1, "verdict": v, "sources": sources, "allow_drop": allow,
        "previous_total": previous, "previous_sponsor": previous_sp,
        "built_total": built, "built_sponsor": built_sp,
        "published_total": len(rows), "published_sponsor": published_sp, "held_rows": put_back,
        "inflow": sum(s["added"] for s in sources.values()),
        "inflow_db": feed_health.first_seen_since(jobs_db, restored.get("created_at")),
        "outflow": removed,
        "outflow_aged": sum(s["aged_out"] for s in sources.values()),
        "outflow_not_listed": sum(s["not_listed"] for s in sources.values()),
        "outflow_unexplained": sum(s["unexplained"] for s in sources.values()),
        "had_previous_list": prev is not None,
        **feed_health.freshness(rows, now=now),
    }
    for n in v["expected"] + v["held"]:
        log(f"[build_feed] guard: {sources[n]['note']}")
    level = {"block": "::error::", "warn": "::warning::"}.get(v["result"], "")
    log(f"{level}[build_feed] guard: {v['result']}: {v['message']}"
        + (" (allow_drop: publishing anyway, nothing held)" if allow and v["result"] != "pass" else ""))
    return health, rows, ([] if allow else held)


def all_roles_enabled(env=None) -> bool:
    """Does this build keep EVERY role its sources list, including the ones a visa holder cannot
    take (a clearance-heavy employer, an ad that says it will not sponsor or needs citizenship)?
    On by default since 2026-11-25: the board serves every job seeker, and such a row is published
    as a general row with what its ad says, never as a sponsor role. FEED_ALL_ROLES=0 restores the
    crawl that stored accessible roles only."""
    env = os.environ if env is None else env
    return str(env.get("FEED_ALL_ROLES", "1") or "1").strip().lower() not in ("0", "off", "false", "no")


def aggregators_for_feed(env=None, log=print) -> list[str]:
    """The aggregator feeds this build may crawl into the PUBLIC file."""
    env = os.environ if env is None else env
    raw = (env.get("FEED_INCLUDE_AGGREGATORS", DEFAULT_INCLUDE) or "").strip()
    keyed: list[str] = []
    if raw.lower() not in ("", "0", "off", "none", "false"):
        for name in (x.strip().lower() for x in raw.split(",")):
            if not name:
                continue
            if name in REDISTRIBUTABLE_KEYED:
                keyed.append(name)
            elif name == "adzuna":
                log("[build_feed] refusing to include adzuna: its developer terms forbid "
                    "redistributing results without written consent (docs/feed.md)")
            else:
                log(f"[build_feed] ignoring unknown aggregator {name!r}")
    from sourcing.hackernews import enabled as hn_enabled
    opt_in = ["hackernews"] if hn_enabled(env) else []
    return [*PUBLIC_OK_AGGREGATORS, *opt_in, *keyed]


def why_line(why) -> str:
    """"no link 900, linkedin.com 40": the reasons rows had no employer link, largest first."""
    top = sorted((why or {}).items(), key=lambda kv: (-kv[1], kv[0]))[:8]
    return ", ".join(f"{k} {v}" for k, v in top) or "none"


def freehire_sponsor_pass(w, data_dir, log=print, **kw) -> dict:
    """The freehire search-by-sponsor pass (sourcing/freehire_sponsors.py): at most
    FREEHIRE_SPONSOR_PASS_REQUESTS requests (default 200, 0 = off; the workflow sets more with the
    paid key) asking freehire for the fresh
    US roles of H-1B employers our own crawl does not cover. Shard 0 only (owns_lanes), so the
    API is never asked twice in one run. Best-effort: a failure is logged, never fatal."""
    import backend.feed as feed
    from sourcing.freehire_sponsors import run_pass
    try:
        s = run_pass(w, data_dir, feed._sponsors(feed._paths()[1]).tag_jobs, log=log, **kw)
    except Exception as exc:                             # noqa: BLE001 - never kill the build
        log(f"[build_feed] freehire sponsor pass failed: {exc}")
        return {}
    log(f"[build_feed] freehire sponsor pass: requests={s['requests']} employers={s['employers']} "
        f"(with freehire slugs {s['employers_with_slugs']}, list {s['list_size']} from #{s['start']}) "
        f"fetched={s['fetched']} new={s['new']} already_held={s['already_held']} "
        f"cross_feed_duplicates={s['duplicates']} not_sponsor={s['not_sponsor']} no_employer_url={s['no_employer_url']} "
        f"({why_line(s.get('no_employer_url_why'))}) rate_limited={s['rate_limited']} retried={s.get('retried', 0)}"
        + (f" stopped: {s['stopped']}" if s["stopped"] else ""))
    return s


def company_sites_step(rows: list[dict], data_dir, log=print) -> dict:
    """{company key: domain} for the feed's companies (sourcing/company_sites.py): the saved
    answers, plus up to COMPANY_SITES_PER_RUN new lookups (default 0: none; the workflow's merge
    job sets it) asked of freehire's company search with the API plan key (none without the
    key: the step then only publishes what is saved), most jobs first. Companies it has no
    answer for get the site they post their own jobs on, read from the feed's rows at no cost
    (sourcing/employer_domain.domains_from_rows, 2026-12-18); a looked-up answer wins. Never
    raises and never stops the feed: a failure publishes the feed with what is already known."""
    domains: dict = {}
    try:
        from sourcing.company_sites import resolve
        domains, _ = resolve(rows, data_dir, log=log)
    except Exception as exc:                             # noqa: BLE001 - never kill the build
        log(f"[build_feed] company websites skipped: {type(exc).__name__}: {exc}")
    try:
        from sourcing.employer_domain import domains_from_rows
        own = domains_from_rows(rows)
        added = sum(1 for k in own if k not in domains)
        domains = {**own, **domains}
        log(f"[build_feed] company websites from the rows' own sites: {len(own)} "
            f"({added} not known from the lookups)")
    except Exception as exc:                             # noqa: BLE001 - never kill the build
        log(f"[build_feed] company websites from rows skipped: {type(exc).__name__}: {exc}")
    return domains


def jd_backfill_step(rows: list[dict], jd_by_id: dict, data_dir, w, log=print, fetch=None) -> dict:
    """Fill in the descriptions this feed's rows lack from freehire (sourcing/jd_backfill.py),
    before the feed is written, so the JD shards carry them. Only where the feed is written (the
    merge job, or a one-job build) and only with the paid API plan key in use: without it the step
    asks nothing. Capped per build (JD_BACKFILL_MAX lookups, JD_BACKFILL_MINUTES); JD_BACKFILL=0
    switches it off. One summary line. Never raises and never stops the feed."""
    from sourcing.ats import freehire_keyed
    from sourcing.jd_backfill import backfill, settings, summary_line
    if not settings()["on"]:
        log("[build_feed] jd backfill: off (JD_BACKFILL=0)")
        return {}
    if not freehire_keyed():
        log("[build_feed] jd backfill: skipped, no freehire API key in use")
        return {}
    try:
        s = backfill(rows, jd_by_id, data_dir, w, fetch=fetch, log=log)
    except Exception as exc:                             # noqa: BLE001 - never kill the build
        log(f"[build_feed] jd backfill failed: {type(exc).__name__}: {exc}")
        return {}
    log(summary_line(s))
    return s


def workday_gate_line(summary: dict, index: int = 0, count: int = 1) -> str:
    """The log line for one crawl's Workday gate (sourcing/workday.py WorkdayRunGate): requests
    used against the run's budget, the instances closed after a persistent 429, and how many
    boards were deferred to the next run, by reason. Deferred boards are not errors."""
    wd = summary.get("workday") or {}
    reasons: dict[str, int] = {}
    for d in summary.get("deferred") or []:
        reasons[d.get("reason", "")] = reasons.get(d.get("reason", ""), 0) + 1
    by = ", ".join(f"{n} {r}" for r, n in sorted(reasons.items())) or "none"
    return (f"[build_feed] {'shard %d/%d ' % (index, count) if count > 1 else ''}"
            f"workday: requests {wd.get('requests', 0)}/{wd.get('budget', '?')}, "
            f"rate-limited hosts {wd.get('rate_limited_hosts') or []}, "
            f"boards deferred {summary.get('boards_deferred', 0)} ({by})")


class _CareerSiteLane:
    """Runs sourcing.careersite.crawl_sites in a background thread for the feed build."""

    def __init__(self, db_path, log, cursor_path=None, all_roles: bool = False):
        from sourcing.careersite import crawl_sites
        self.summaries: list[dict] = []
        self._thread = threading.Thread(
            target=lambda: self.summaries.extend(crawl_sites(db_path, cursor_path=cursor_path, log=log,
                                                             all_roles=all_roles)),
            name="careersite-lane", daemon=True)

    def start(self):
        self._thread.start()

    def join(self):
        self._thread.join()


def build(out_dir, data_dir, *, crawl: bool = True, fetch=None, jobs_url: str = "",
          limit: int | None = None, log=print, crawler=None,
          crawl_minutes: float | None = None, shard: tuple[int, int] = (0, 1),
          delta_out=None, merge=(), guard: dict | None = None, health_out=None) -> dict:
    """Crawl (unless crawl=False) into the DB under `data_dir`, then write the feed files into
    `out_dir`. Returns the manifest. `fetch` is injectable so tests run against canned JSON.
    `crawler(watchlist) -> summary` replaces the full refresh_watchlist crawl (e.g. the bounded,
    polite first_open_refresh). `crawl_minutes` caps the board
    pass; the next build resumes where this one stopped (rotate_boards).

    Sharded runs: `shard=(i, n)` crawls only board slice i of n (shard 0 also runs the career-site
    lane and the aggregators); with `delta_out` the build stops after the crawl and writes what it
    changed there instead of a feed (export_delta). `merge` (paths of shard deltas) folds them into
    the DB first (merge_delta), then prunes and writes the feed from the whole DB, as one build.
    In a merge, `guard` ({previous_url, state_manifest, allow_drop}) feeds the per-source publish
    guard (guard_build) and `health_out` is where its report is written (JSON)."""
    index, count = shard
    data_dir = Path(data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    os.environ["JOBS_DATA_DIR"] = str(data_dir)         # backend.feed derives its DB paths from this
    import backend.feed as feed
    from sourcing.feedfile import dedupe_rows, write_feed
    from sourcing.service import feed_detail_budgets, refresh_watchlist, seed_if_empty, sync_seed
    from sourcing.watchlist import Watchlist

    if limit:
        feed.FEED_LIMIT = int(limit)
    jobs_db, _ = feed._paths()
    t0 = time.time()
    since = None
    if crawl and delta_out is not None:
        c = sqlite3.connect(str(jobs_db))
        since = c.execute("SELECT CURRENT_TIMESTAMP").fetchone()[0]   # the clock the rows are stamped by
        c.close()
    w = Watchlist(jobs_db)
    try:
        seed_if_empty(w)
        sync_seed(w)                                     # boards added to the seed since the DB was made
        criteria = w.get_criteria()
        criteria["aggregators"] = aggregators_for_feed(log=log)
        # The seeded title list (engineer, developer, AI...) is a ONE-PERSON search filter. The
        # public board serves accountants, nurses, consultants, analysts and researchers too (the
        # template library has a resume for each), so the board pass keeps every title and the
        # sponsor-relevance / accessibility rules do the filtering. The keyword aggregators still
        # need terms. FEED_TITLE_FILTER=1 restores the old narrowing.
        if os.environ.get("FEED_TITLE_FILTER", "0") != "1":
            if criteria.get("titles"):
                criteria["aggregator_terms"] = list(criteria["titles"])
            criteria["titles"] = []
        w.set_criteria(criteria)
        all_roles = all_roles_enabled()
        if crawl:
            # The build has time to spare, so every list-only (Workday, SmartRecruiters) row it
            # keeps gets its description fetched and checked (WORKDAY_MAX_DETAIL_FEED /
            # SMARTRECRUITERS_MAX_DETAIL_FEED, default 2000 per board); rows past that budget are
            # left for the next build, never published unchecked.
            # The career-site lane (sourcing/careersite.py) runs beside the board pass in its own
            # threads and connections: different hosts, so neither slows the other's politeness.
            lane = None
            if (crawler is None and fetch is None and owns_lanes(index)
                    and os.environ.get("CAREERSITE_LANE", "1") != "0"):
                lane = _CareerSiteLane(jobs_db, log, cursor_path=data_dir / CAREERSITE_CURSOR_FILE,
                                       all_roles=all_roles)
                lane.start()
            if crawler is not None:
                summary = crawler(w)
            else:
                cfile = cursor_file_for(index, count)
                boards, start = rotate_boards(shard_boards(w.companies(active_only=True), index, count),
                                              data_dir, cfile,
                                              fallback_file=CURSOR_FILE if count > 1 else None)
                summary = refresh_watchlist(w, **({"fetch": fetch} if fetch else {}),
                                            detail_budgets=feed_detail_budgets(), boards=boards,
                                            time_budget=crawl_minutes * 60 if crawl_minutes else None,
                                            include_aggregators=owns_lanes(index),
                                            all_roles=all_roles, freehire=True)
                save_cursor(data_dir, start, summary.get("boards_crawled", 0), len(boards), boards,
                            cursor_file=cfile)
                log(f"[build_feed] {'shard %d/%d ' % (index, count) if count > 1 else ''}"
                    f"boards {summary.get('boards_crawled')}/{len(boards)} from #{start}"
                    + (" (stopped at the time cap; the next run continues)"
                       if summary.get("stopped_early") else ""))
                log(workday_gate_line(summary, index, count))
            if crawler is None and fetch is None and owns_lanes(index):
                freehire_sponsor_pass(w, data_dir, log=log)
            if lane is not None:
                lane.join()
                log(f"[build_feed] careersite: sites={len(lane.summaries)} "
                    f"kept={sum(x['kept'] for x in lane.summaries)} "
                    f"known={sum(x['known'] for x in lane.summaries)} "
                    f"fetched={sum(x['fetched'] for x in lane.summaries)} "
                    f"blocked={[x['host'] for x in lane.summaries if x['blocked']]}")
            pruned = sum(prune_rows(w, log, "crawl"))
            log(f"[build_feed] crawl: fetched={summary.get('fetched')} matched={summary.get('matched')} "
                f"new={summary.get('new')} duplicates={summary.get('duplicates')} pruned={pruned} "
                f"unchecked={summary.get('unchecked')} "
                f"errors={len(summary.get('errors') or [])} in {time.time() - t0:.0f}s")
    finally:
        w.close()

    if delta_out is not None and since is not None:
        d = export_delta(jobs_db, data_dir, since, delta_out, index=index, count=count)
        log(f"[build_feed] shard {index}/{count}: wrote {d['rows']} changed rows to {delta_out} "
            f"({time.time() - t0:.0f}s total)")
        return {"delta": d["path"], "rows": d["rows"], "shard": f"{index}/{count}"}

    pruned = (0, 0)
    if merge:
        for p in merge:
            merge_delta(jobs_db, data_dir, p, log=log)
        pruned = prune_with_stash(jobs_db, log=log)

    fj = feed.feed_jobs()
    rows = dedupe_rows(fj)[:feed.FEED_LIMIT]    # tagged, US-only, fresh, recent-sorted
    health, blocked = None, False
    if merge:
        # The per-source guard, while the pruned rows are still in the stash. A held source's rows
        # go back into the DB (its last published jobs are published again and kept for the next
        # run). A run the guard will refuse puts EVERY pruned row back: its new and re-seen rows
        # are then saved as an add-only state (feed_state.py push --refused) and the next run builds
        # on them, so the jobs it found are not thrown away; the live list and its stable layout
        # stay as they are.
        health, rows, held = guard_build(rows, jobs_db, data_dir, guard or {}, log=log)
        blocked = health["verdict"]["result"] == "block" and not health["allow_drop"]
        back = unstash(jobs_db, None if blocked else held, log=log)
        health["pruned"] = not blocked
        health["pruned_unlisted"], health["pruned_stale"] = (0, 0) if blocked else pruned
        health["unpruned_held"] = 0 if blocked else back
    w = Watchlist(jobs_db)
    try:
        total = w._conn.execute("SELECT COUNT(*) FROM sourced_job").fetchone()[0]
    except Exception:
        total = -1
    finally:
        w.close()
    log(f"[build_feed] funnel: in_db={total} {feed.FUNNEL} duplicates_removed={len(fj) - len(dedupe_rows(fj))} written={len(rows)}")
    # What the dropped rows look like, so a filter is loosened on evidence, not a hunch.
    from collections import Counter
    for name, sample in (feed.FUNNEL_SAMPLES or {}).items():
        locs = Counter((r.get("location") or "<empty>")[:60] for r in sample)
        log(f"[build_feed] dropped:{name} n={len(sample)} top_locations={locs.most_common(40)}")
        log(f"[build_feed] dropped:{name} sample={[(r.get('company'), r.get('title'), r.get('location'), r.get('posted_at')) for r in sample[:25]]}")
    w = Watchlist(jobs_db)
    try:
        jd_by_id = w.get_jd_texts([r["source_id"] for r in rows])
        jd_backfill_step(rows, jd_by_id, data_dir, w, log=log)
    finally:
        w.close()
    from sourcing.feedfile import read_workers
    log(f"[build_feed] writing: reading {len(rows)} ads in {read_workers(len(rows))} process(es)")
    tw = time.time()
    # The last build's stable parts live in the data dir (cached between runs), so this build
    # re-sends only the parts whose rows changed (sourcing/feedfile.write_stable).
    from sourcing.feedfile import STABLE_STATE_DIR, save_stable_state
    prev_dir = Path(data_dir) / STABLE_STATE_DIR
    companies = company_sites_step(rows, data_dir, log=log)
    manifest = write_feed(out_dir, rows, jd_by_id, jobs_url=jobs_url, prev_dir=prev_dir,
                          companies=companies)
    if not blocked:
        # feed-prev stays the layout of the list people have: a refused build never replaces it.
        save_stable_state(out_dir, prev_dir)
    cs = manifest.get("companies") or {}
    log(f"[build_feed] company websites: {cs.get('count', 0)} names in {cs.get('url', 'no file')} "
        f"({cs.get('bytes', 0)} bytes)")
    st = manifest.get("stable") or {}
    log(f"[build_feed] stable layout: {len(st.get('files') or [])} parts, "
        f"{(st.get('removed') or {}).get('count', 0)} removed rows, version {st.get('version')}")
    sl = manifest.get("slice") or {}
    log(f"[build_feed] slice: {sl.get('count', 0)} roles first seen in the last "
        f"{sl.get('days', 0)} days, {len(sl.get('files') or [])} parts, "
        f"{sl.get('total_bytes', 0)} bytes")
    parts = manifest.get("parts") or {}
    log(f"[build_feed] wrote {manifest['count']} jobs ({len(parts.get('files') or [])} list parts, "
        f"version {parts.get('version')}) + {manifest['jd_shard_count']} JD shards to "
        f"{out_dir} in {time.time() - tw:.0f}s ({time.time() - t0:.0f}s total)")
    if health is not None:
        health["funnel"] = {**{k: v for k, v in (feed.FUNNEL or {}).items() if isinstance(v, (int, float))},
                            "in_db": total, "written": manifest.get("count")}
        health["manifest_count"], health["manifest_sponsor_count"] = manifest.get("count"), manifest.get("sponsor_count")
        if health_out:
            Path(health_out).parent.mkdir(parents=True, exist_ok=True)
            Path(health_out).write_text(json.dumps(health, indent=1, sort_keys=True))
            log(f"[build_feed] health report: {health_out}")
    return manifest


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", default=os.environ.get("FEED_DATA_DIR", ".feed-data"),
                    help="persistent crawl state dir (jobs DB + sponsor overlay)")
    ap.add_argument("--out", default=os.environ.get("FEED_OUT_DIR", ".feed-out"),
                    help="where to write jobs.json.gz, parts/, jd/, manifest.json")
    ap.add_argument("--jobs-url", default=os.environ.get("FEED_JOBS_URL", ""),
                    help="absolute URL of jobs.json.gz, recorded in manifest.json")
    ap.add_argument("--limit", type=int, default=None, help="cap rows (default JOBS_FEED_LIMIT, 1000000)")
    ap.add_argument("--no-crawl", action="store_true", help="skip the crawl; publish what the DB holds")
    ap.add_argument("--crawl-minutes", type=float,
                    default=float(os.environ.get("FEED_CRAWL_MINUTES", DEFAULT_CRAWL_MINUTES)),
                    help=f"stop the board pass after this long (default {DEFAULT_CRAWL_MINUTES}; "
                         "0 = no cap); the next run resumes where it stopped")
    ap.add_argument("--export-delta", metavar="PATH", default=None,
                    help="crawl shard mode: crawl this shard's boards (FEED_SHARD_INDEX of "
                         "FEED_SHARD_COUNT), write the changed rows to PATH, write no feed")
    ap.add_argument("--merge-dir", metavar="DIR", default=None,
                    help="merge mode: fold every shard delta (*.db) under DIR into the DB, then "
                         "write the feed (no crawl). Fails when DIR holds no delta")
    ap.add_argument("--previous-url", default="",
                    help="merge mode: the live manifest.json, for the publish guard's baseline")
    ap.add_argument("--state-manifest", default="",
                    help="merge mode: the restored state's manifest (the guard's fallback baseline)")
    ap.add_argument("--allow-drop", action="store_true",
                    help="merge mode: publish whatever the guard says (nothing held, everything pruned)")
    ap.add_argument("--health-out", default="",
                    help="merge mode: write the guard's per-source health report (JSON) here")
    a = ap.parse_args(argv)
    shard = shard_config()
    if a.export_delta and a.merge_dir:
        ap.error("--export-delta and --merge-dir are separate steps")
    merge: list[Path] = []
    if a.merge_dir:
        merge = sorted(Path(a.merge_dir).rglob("*.db"))
        if not merge:
            # Every shard failed: publishing now would only re-publish the old DB, and saving the
            # state would pretend a run happened. Fail loudly instead; the last feed stays up.
            print(f"[build_feed] no shard delta under {a.merge_dir}: refusing to publish", file=sys.stderr)
            return 2
    # The freehire API plan key (GitHub secret FREEHIRE_API_KEY, the crawl step only): switched on
    # HERE and nowhere a user's machine runs, so the desktop app and extension stay keyless
    # (sourcing/ats.py enable_freehire_key). Only whether it is on is logged, never the key.
    from sourcing.ats import enable_freehire_key
    print(f"[build_feed] freehire: {'API plan key' if enable_freehire_key() else 'keyless'}")
    build(a.out, a.data, crawl=not (a.no_crawl or a.merge_dir), jobs_url=a.jobs_url, limit=a.limit,
          crawl_minutes=a.crawl_minutes, shard=shard, delta_out=a.export_delta, merge=merge,
          guard={"previous_url": a.previous_url, "state_manifest": a.state_manifest, "allow_drop": a.allow_drop},
          health_out=a.health_out or None)
    return 0


if __name__ == "__main__":
    sys.exit(main())
