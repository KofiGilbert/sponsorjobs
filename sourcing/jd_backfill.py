"""Fill in missing job descriptions at feed build time (2026-12-19).

About 4% of the feed's rows had no description, or one too short to read (under
filters.NO_JD_CHARS characters of text): mostly old Workday rows, whose detail pages we can no
longer read (Workday answers our crawler with Cloudflare challenges since 2026-12-01, so this
module never asks a Workday site anything). freehire often holds the same posting with its full
text, so the feed build's merge step asks it, once per row, with ats.freehire_fulltext: the same
COMPANY + title match the app used for cut-off previews, conservative by design (the employer must
match, the title must share a real word, else no answer). A found text is stored in the jobs DB
(sourced_job.jd_text), so the JD shards carry it and the row is never asked about again.

A row freehire has no confident answer for is a MISS: written down in MISS_FILE in the data dir
({source_id: "YYYY-MM-DD"}, saved with the crawl state like the cursor files) and asked again only
after RETRY_DAYS. Rows never asked go first, newest first (the feed's own order), then old misses,
oldest first, so the backlog rotates.

Bounded per build: at most JD_BACKFILL_MAX lookups (default 3000) inside JD_BACKFILL_MINUTES
(default 10), JD_BACKFILL_WORKERS requests in flight (default 2, at most 4), each request spaced
ats.FREEHIRE_PAGED_INTERVAL apart across all workers (freehire limits searches carrying an
offset to 2 a second per IP, paid plan included; its overall limit is 1,200 a minute). A 429 is
waited out (Retry-After); a third one, or a run of failed requests, stops the step for this build.
A failed request is never written down as a miss. JD_BACKFILL=0 switches the step off.

Feed build only, and only with the paid API plan key in use (ats.freehire_keyed): the desktop
app never asks freehire anything (tests/test_no_runtime_freehire.py).
"""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
from datetime import date, datetime, timezone
from pathlib import Path

MISS_FILE = "jd_backfill_misses.json"
RETRY_DAYS = 14
DEFAULT_MAX = 3000
DEFAULT_MINUTES = 10.0
DEFAULT_WORKERS = 2
MAX_WORKERS = 4
# freehire's recency window for the lookup: the feed keeps rows posted up to 45 days ago
# (backend/feed.py FEED_FRESH_DAYS), so a 14-day search (the aggregator default) would miss most
# of the old rows this step exists for.
DEFAULT_DAYS = 45
RATE_LIMIT_STOP = 3            # the third 429 in one build stops the step
SAFE_DAYS = 14                 # the window every other freehire call already uses in production
FAIL_STREAK_STOP = 10          # this many failed requests in a row stop the step


def settings(env=None) -> dict:
    """The step's caps from the environment, each falling back to its default on a bad value."""
    env = os.environ if env is None else env

    def num(name, default, cast):
        try:
            v = cast(str(env.get(name) or "").strip() or default)
            return v if v >= 0 else default
        except (TypeError, ValueError):
            return default

    on = str(env.get("JD_BACKFILL", "1") or "1").strip().lower() not in ("0", "off", "false", "no")
    return {"on": on, "max": num("JD_BACKFILL_MAX", DEFAULT_MAX, int),
            "minutes": num("JD_BACKFILL_MINUTES", DEFAULT_MINUTES, float),
            "workers": max(1, min(MAX_WORKERS, num("JD_BACKFILL_WORKERS", DEFAULT_WORKERS, int))),
            "days": max(1, num("JD_BACKFILL_DAYS", DEFAULT_DAYS, int))}


def load_misses(data_dir) -> dict[str, str]:
    try:
        d = json.loads((Path(data_dir) / MISS_FILE).read_text())
    except (OSError, ValueError):
        return {}
    return {str(k): str(v) for k, v in d.items() if k and v} if isinstance(d, dict) else {}


def save_misses(data_dir, misses: dict[str, str]) -> None:
    path = Path(data_dir) / MISS_FILE
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(sorted(misses.items())), separators=(",", ":")) + "\n")
    tmp.replace(path)


def _age_days(day: str, today: date) -> int:
    try:
        return (today - date.fromisoformat(day[:10])).days
    except ValueError:
        return RETRY_DAYS                              # an unreadable date: due again now


def plan(rows: list[dict], jd_by_id: dict, misses: dict[str, str], today: date) -> dict:
    """Which rows to ask about this build, in order: never asked first (feed order, newest
    first), then misses older than RETRY_DAYS (oldest first). Also how many short rows are left
    alone: `held` (a miss younger than RETRY_DAYS) and `unmatchable` (no title or company to
    match on, so nothing to ask)."""
    from sourcing.filters import jd_missing
    fresh, due, held, unmatchable, short = [], [], 0, 0, set()
    for r in rows:
        sid = r.get("source_id")
        if not sid or not jd_missing(jd_by_id.get(sid) or ""):
            continue
        short.add(sid)
        if not str(r.get("title") or "").strip() or not str(r.get("company") or "").strip():
            unmatchable += 1
            continue
        if sid in misses:
            if _age_days(misses[sid], today) < RETRY_DAYS:
                held += 1
            else:
                due.append(r)
        else:
            fresh.append(r)
    due.sort(key=lambda r: misses.get(r["source_id"], ""))
    return {"order": fresh + due, "held": held, "unmatchable": unmatchable, "short": short}


class _Pacer:
    """Spaces requests `interval` seconds apart across every worker; a 429 pushes the next slot
    back by the wait freehire asked for."""

    def __init__(self, interval: float, clock=time.monotonic, sleep=time.sleep):
        self.interval, self.clock, self.sleep = interval, clock, sleep
        self._lock = threading.Lock()
        self._next = 0.0

    def wait(self) -> None:
        with self._lock:
            now = self.clock()
            slot = max(now, self._next)
            self._next = slot + self.interval
        if slot > now:
            self.sleep(slot - now)

    def back_off(self, seconds: float) -> None:
        with self._lock:
            self._next = max(self._next, self.clock() + seconds)


def backfill(rows: list[dict], jd_by_id: dict, data_dir, store, *, fetch=None, env=None,
             log=print, clock=time.monotonic, sleep=time.sleep, today: date | None = None) -> dict:
    """Ask freehire for the full text of this build's rows that have none, store what it finds
    (`store.fill_jd_texts`, a Watchlist) and update `jd_by_id` (and a found salary on the row)
    in place, so the feed written next carries it. Returns the summary the log line prints.
    `fetch` replaces ats.fetch_json (tests). Never raises a lookup failure."""
    from sourcing.ats import (FREEHIRE_PAGED_INTERVAL, fetch_json, freehire_fulltext, looks_truncated,
                              retry_after_seconds, salary_from_text, strip_teaser_tail)
    from sourcing.filters import jd_missing
    cfg = settings(env)
    today = today or datetime.now(timezone.utc).date()
    misses = load_misses(data_dir)
    p = plan(rows, jd_by_id, misses, today)
    order = p["order"]
    s = {"candidates": len(p["short"]), "looked_up": 0, "filled": 0, "misses": 0,
         "skipped_by_cap": 0, "held": p["held"], "unmatchable": p["unmatchable"], "errors": 0,
         "rate_limited": 0, "stopped": ""}
    deadline = clock() + cfg["minutes"] * 60
    pacer = _Pacer(FREEHIRE_PAGED_INTERVAL, clock=clock, sleep=sleep)
    base = fetch or fetch_json
    lock = threading.Lock()
    local = threading.local()
    state = {"next": 0, "streak": 0, "days": cfg["days"]}
    found: dict[str, str] = {}
    missed: list[str] = []

    def guarded(url, **kw):
        pacer.wait()
        try:
            return base(url, **kw)
        except urllib.error.HTTPError as exc:
            local.failed = exc.code
            if exc.code == 429:
                pacer.back_off(min(60.0, retry_after_seconds(exc) or 5.0))
            raise
        except Exception:                               # noqa: BLE001 - timeouts, resets
            local.failed = -1
            raise

    def take():
        with lock:
            if s["stopped"]:
                return None
            if state["next"] >= len(order) or s["looked_up"] >= cfg["max"]:
                return None
            if clock() >= deadline:
                s["stopped"] = "time cap"
                return None
            r = order[state["next"]]
            state["next"] += 1
            s["looked_up"] += 1
            return r

    def work():
        while True:
            r = take()
            if r is None:
                return
            local.failed = None
            sid = r["source_id"]
            with lock:
                days = state["days"]
            text = freehire_fulltext(r.get("title", ""), r.get("company", ""), fetch=guarded,
                                     days=days)
            failed = local.failed
            with lock:
                if failed is not None:
                    s["errors"] += 1
                    if failed in (400, 422) and days > SAFE_DAYS:
                        # the wider window is untested against the live API: a refusal drops
                        # to the window production already uses, for the rest of this build
                        if state["days"] > SAFE_DAYS:
                            state["days"] = SAFE_DAYS
                            s["days_fallback"] = f"{days}->{SAFE_DAYS}"
                        continue
                    state["streak"] += 1
                    if failed == 429:
                        s["rate_limited"] += 1
                        if s["rate_limited"] >= RATE_LIMIT_STOP:
                            s["stopped"] = s["stopped"] or "rate limited"
                    if state["streak"] >= FAIL_STREAK_STOP:
                        s["stopped"] = s["stopped"] or f"{FAIL_STREAK_STOP} failed requests in a row"
                    continue
                state["streak"] = 0
                full = strip_teaser_tail(text or "").strip()
                have = (jd_by_id.get(sid) or "").strip()
                if (full and not jd_missing(full) and not looks_truncated(r, full)
                        and len(full) > len(have)):
                    found[sid] = full
                else:
                    missed.append(sid)

    threads = [threading.Thread(target=work, name=f"jd-backfill-{i}", daemon=True)
               for i in range(min(cfg["workers"], max(1, len(order))))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    fills = []
    for r in rows:
        sid = r.get("source_id")
        if sid in found:
            pay = ""
            if not str(r.get("salary") or "").strip():
                try:
                    pay = salary_from_text(found[sid])
                except Exception:                       # noqa: BLE001 - an odd text keeps no pay
                    pay = ""
                if pay:
                    r["salary"] = pay
            fills.append((sid, found[sid], pay))
            jd_by_id[sid] = found[sid]
    if fills:
        store.fill_jd_texts(fills)
    stamp = today.isoformat()
    for sid in missed:
        misses[sid] = stamp
    # Only rows still short in this feed are worth remembering: a filled or gone row leaves.
    keep = p["short"] - set(found)
    save_misses(data_dir, {k: v for k, v in misses.items() if k in keep})
    s["filled"], s["misses"] = len(found), len(missed)
    s["skipped_by_cap"] = len(order) - s["looked_up"]
    return s


def summary_line(s: dict) -> str:
    return (f"[build_feed] jd backfill: candidates={s.get('candidates', 0)} "
            f"looked_up={s.get('looked_up', 0)} filled={s.get('filled', 0)} misses={s.get('misses', 0)} "
            f"skipped_by_cap={s.get('skipped_by_cap', 0)} held_misses={s.get('held', 0)} "
            f"unmatchable={s.get('unmatchable', 0)} errors={s.get('errors', 0)} "
            f"rate_limited={s.get('rate_limited', 0)}"
            + (f" window: {s['days_fallback']} days (freehire refused the wider one)"
               if s.get("days_fallback") else "")
            + (f" stopped: {s['stopped']}" if s.get("stopped") else ""))
