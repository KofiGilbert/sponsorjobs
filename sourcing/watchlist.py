"""Local storage for the company watchlist, match criteria, and sourced jobs.

Local-first (CLAUDE.md §5): plain SQLite in the app's db. Jobs are deduped by a
stable ``source_id`` and flagged ``is_new`` on first appearance so the dashboard
can highlight fresh matches.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path

from .board import PASTED_SOURCE, TAILORED_SOURCE, BoardMixin, migrate_board
from .sqlite_migrate import add_column
from .quality import is_list_only
from .location import clean_location

DEFAULT_CRITERIA = {"titles": [], "locations": [], "remote": "any"}


def _spon_int(v) -> int | None:
    """Normalize a sponsorship_stated value to the DB's tri-state int: 1 (stated yes), 0 (stated
    no), or None (posting silent / unknown). None never overwrites a known flag on re-ingest."""
    if v is None:
        return None
    return 1 if v else 0


def _spon_bool(v) -> bool | None:
    """The stored tri-state int back to True / False / None for the JSON the board serves."""
    return None if v is None else bool(v)


@dataclass
class Watchlist(BoardMixin):
    db_path: str | Path

    def __post_init__(self) -> None:
        self.db_path = str(self.db_path)
        if self.db_path != ":memory:":
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        # Concurrency: the crawler writes from a background thread while request threads read the SAME
        # file. In SQLite's default rollback-journal mode a writer BLOCKS every reader, which showed up
        # as "database is locked" 503s on the hosted feed once the fast refresh loop made writes
        # frequent. WAL lets readers keep serving the last committed snapshot WHILE a writer works;
        # busy_timeout makes the rare writer-vs-writer collision wait instead of failing immediately.
        # journal_mode=WAL persists on the file; the rest are per-connection. (:memory: can't use WAL
        # and has no cross-connection concurrency anyway, so it just gets the busy_timeout.)
        self._conn.execute("PRAGMA busy_timeout=8000")            # wait up to 8s for a lock
        if self.db_path != ":memory:":
            try:
                self._conn.execute("PRAGMA journal_mode=WAL")
                self._conn.execute("PRAGMA synchronous=NORMAL")   # safe under WAL, far less fsync stall
            except sqlite3.OperationalError:
                pass                                              # keep working even if a PRAGMA is refused
        c = self._conn
        c.execute("""CREATE TABLE IF NOT EXISTS watchlist (
            id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT NOT NULL,
            ats TEXT NOT NULL, board_id TEXT NOT NULL, active INTEGER DEFAULT 1,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(ats, board_id))""")
        c.execute("""CREATE TABLE IF NOT EXISTS criteria (
            id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)""")
        c.execute("""CREATE TABLE IF NOT EXISTS sourced_job (
            source_id TEXT PRIMARY KEY, source TEXT, company TEXT, title TEXT,
            location TEXT, remote TEXT, url TEXT, jd_text TEXT, posted_at TEXT,
            first_seen TEXT DEFAULT CURRENT_TIMESTAMP, is_new INTEGER DEFAULT 1,
            dismissed INTEGER DEFAULT 0, last_seen TEXT DEFAULT CURRENT_TIMESTAMP)""")
        # `last_seen` (added later) marks the most recent refresh that still saw a job, so the
        # auto-updater can prune roles that have disappeared (filled/closed). Back-fill on
        # older DBs so pruning has a sane baseline instead of deleting everything.
        cols = {r[1] for r in c.execute("PRAGMA table_info(sourced_job)")}
        if "last_seen" not in cols:
            add_column(c, "sourced_job", "last_seen", "TEXT")
            c.execute("UPDATE sourced_job SET last_seen=COALESCE(first_seen, CURRENT_TIMESTAMP)")
        # `salary` (added later): the aggregator feeds carry a pay string; older DBs just get an
        # empty column, so the board shows "Salary TBD" until the row is next refreshed.
        if "salary" not in cols:
            add_column(c, "sourced_job", "salary", "TEXT DEFAULT ''")
        # `saved` (added later): the user's personal bookmark. Lives locally (never in the shared
        # kitchen) -- saving a kitchen role snapshots it into this table so the Saved list survives
        # even after the role ages out of the live feed.
        if "saved" not in cols:
            add_column(c, "sourced_job", "saved", "INTEGER DEFAULT 0")
        # `sponsorship_stated` (added later): whether the POSTING itself states visa sponsorship
        # (from freehire's enrichment). Tri-state: 1 = stated yes, 0 = stated no, NULL = the posting
        # is silent (unknown). Distinct from the DOL sponsor-history badge; older rows stay NULL
        # until their next refresh re-ingests the flag.
        if "sponsorship_stated" not in cols:
            add_column(c, "sourced_job", "sponsorship_stated", "INTEGER")
        # The tracker board (added later): stage / stage_at / applied_at / follow_up_at / notes on
        # this table, plus the activity + contact side tables. See sourcing/board.py.
        migrate_board(c)
        # `board_crawl` (added 2026-10-24): how the last reads of each watched board went, stamped
        # by service.refresh_watchlist for every board it attempts. `last_ok` is the last read that
        # succeeded AND listed the whole board; `last_partial` one that succeeded but stopped at a
        # cap (the board may hold live rows it did not list); `last_error` the last read that
        # raised, `error` its message, `consecutive_errors` how many raised in a row. The fast
        # prune (prune_unlisted) trusts `last_ok` only: a row its board did not list on a full read
        # is gone from the board, while a board that failed to load says nothing about its rows.
        # `rows` is how many postings the last FULL read listed, so the next read can tell a board
        # that collapsed (a 200 with no rows, or a fifth of last time) from one that was read fine.
        c.execute("""CREATE TABLE IF NOT EXISTS board_crawl (
            ats TEXT NOT NULL, board_id TEXT NOT NULL, last_ok TEXT, last_partial TEXT,
            last_error TEXT, error TEXT DEFAULT '', consecutive_errors INTEGER DEFAULT 0,
            updated_at TEXT, rows INTEGER, PRIMARY KEY(ats, board_id))""")
        if "rows" not in {r[1] for r in c.execute("PRAGMA table_info(board_crawl)")}:
            add_column(c, "board_crawl", "rows", "INTEGER")
        # `display_name` (added 2026-10-30): the brand a job card shows ("Kraken"), kept apart
        # from `company`, the legal filing name the sponsor badge matches on ("Payward Inc").
        # Blank means "tidy the legal name" (sourcing/brands.py).
        if "display_name" not in {r[1] for r in c.execute("PRAGMA table_info(watchlist)")}:
            add_column(c, "watchlist", "display_name", "TEXT DEFAULT ''")
        # `closed_job` (added 2026-11-02): postings the free open-or-closed check
        # (sourcing/liveness.py) found closed by the employer. The Jobs board leaves them out, so
        # nobody tailors a resume for a dead posting twice.
        c.execute("""CREATE TABLE IF NOT EXISTS closed_job (
            source_id TEXT PRIMARY KEY, url TEXT DEFAULT '', phrase TEXT DEFAULT '',
            at TEXT DEFAULT CURRENT_TIMESTAMP)""")
        # A board on a disabled ATS (ats.DISABLED_ATS: SmartRecruiters, whose API robots.txt
        # disallows us, 2026-10-19) stays on the watchlist but inactive, so no crawl picks it up.
        from .ats import DISABLED_ATS
        # Read first: an UPDATE takes the write lock even when it changes nothing, and a reader
        # opened while the crawler writes must never wait on it (tests/test_scheduler.py).
        marks = ",".join("?" * len(DISABLED_ATS))
        if DISABLED_ATS and c.execute(f"SELECT 1 FROM watchlist WHERE active=1 AND ats IN ({marks}) "
                                      "LIMIT 1", tuple(DISABLED_ATS)).fetchone():
            c.execute(f"UPDATE watchlist SET active=0 WHERE active=1 AND ats IN ({marks})",
                      tuple(DISABLED_ATS))
        c.commit()

    # -- watchlist companies -------------------------------------------- #
    def add_company(self, company: str, ats: str, board_id: str, display_name: str = "") -> None:
        from .ats import ats_disabled, valid_board_id_for
        board_id = board_id.strip()
        if not valid_board_id_for(ats, board_id):   # never store a value that could escape the host on fetch
            raise ValueError(f"invalid board id {board_id!r}: must be a plain board slug")
        # A board on a disabled ATS (ats.DISABLED_ATS) is kept, but stored inactive: no crawl reads it.
        active = 0 if ats_disabled(ats) else 1
        # A blank display_name never clears a brand already stored for the board.
        self._conn.execute(
            "INSERT INTO watchlist(company, ats, board_id, active, display_name) VALUES(?,?,?,?,?) "
            "ON CONFLICT(ats, board_id) DO UPDATE SET company=excluded.company, active=excluded.active, "
            "display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name "
            "ELSE watchlist.display_name END",
            (company.strip(), ats.strip().lower(), board_id.strip(), active,
             str(display_name or "").strip()),
        )
        self._conn.commit()
        self._brands = None

    def remove_company(self, wid: int) -> None:
        self._conn.execute("DELETE FROM watchlist WHERE id=?", (wid,))
        self._conn.commit()

    def companies(self, active_only: bool = True) -> list[dict]:
        q = "SELECT * FROM watchlist"
        if active_only:
            q += " WHERE active=1"
        q += " ORDER BY company COLLATE NOCASE"
        return [dict(r) for r in self._conn.execute(q).fetchall()]

    _brands = None          # {legal name: brand} cache, reset by add_company (not a dataclass field)

    def brand_names(self) -> dict:
        """{legal company name: brand} for the watched boards that carry an explicit brand."""
        if self._brands is None:
            self._brands = {r[0]: r[1] for r in self._conn.execute(
                "SELECT company, display_name FROM watchlist WHERE display_name IS NOT NULL "
                "AND display_name <> ''")}
        return self._brands

    def _with_brand(self, d: dict, brands: dict) -> dict:
        from .brands import display_name
        d["display_name"] = display_name(d.get("company") or "", brands.get(d.get("company") or "", ""))
        return d

    def is_empty(self) -> bool:
        return self._conn.execute("SELECT COUNT(*) FROM watchlist").fetchone()[0] == 0

    # -- criteria ------------------------------------------------------- #
    def get_criteria(self) -> dict:
        row = self._conn.execute("SELECT data FROM criteria WHERE id=1").fetchone()
        if not row:
            return dict(DEFAULT_CRITERIA)
        data = json.loads(row[0])
        return {**DEFAULT_CRITERIA, **data}

    def set_criteria(self, criteria: dict) -> None:
        clean = {
            "titles": [t.strip() for t in criteria.get("titles", []) if t.strip()],
            "locations": [l.strip() for l in criteria.get("locations", []) if l.strip()],
            "remote": criteria.get("remote", "any") or "any",
        }
        # The central feed's keyword-aggregator terms when the board pass has no title filter.
        terms = [t.strip() for t in criteria.get("aggregator_terms") or [] if str(t).strip()]
        if terms:
            clean["aggregator_terms"] = terms
        # Which keyword aggregators refresh_watchlist may run (sourcing.service reads
        # criteria["aggregators"]; absent means its defaults, an empty list means none). The feed
        # build sets it from FEED_INCLUDE_AGGREGATORS, so it has to be stored or that setting is
        # silently ignored. A caller that does not mention it (the Jobs criteria form) keeps the
        # stored choice rather than wiping it.
        if "aggregators" in criteria:
            aggs = criteria.get("aggregators")
            if aggs is not None:
                clean["aggregators"] = list(dict.fromkeys(
                    str(a).strip().lower() for a in aggs if str(a).strip()))
        else:
            row = self._conn.execute("SELECT data FROM criteria WHERE id=1").fetchone()
            prev = json.loads(row[0]).get("aggregators") if row else None
            if prev is not None:
                clean["aggregators"] = prev
        self._conn.execute(
            "INSERT INTO criteria(id, data) VALUES(1, ?) "
            "ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            (json.dumps(clean),),
        )
        self._conn.commit()

    # -- sourced jobs --------------------------------------------------- #
    def upsert_jobs(self, jobs: list[dict]) -> tuple[int, int]:
        """Insert matched jobs; keep existing (dedupe by source_id). Returns
        (new_count, total_seen)."""
        new = 0
        for j in jobs:
            j = {**j, "location": clean_location(j.get("location"))}
            spon = _spon_int(j.get("sponsorship_stated"))
            exists = self._conn.execute(
                "SELECT location FROM sourced_job WHERE source_id=?", (j["source_id"],)
            ).fetchone()
            if exists:
                # refresh volatile fields + stamp last_seen (still live), keep first_seen /
                # is_new / dismissed. COALESCE keeps a known sponsorship flag if a later pull is
                # silent (NULL), so a stated-sponsor role never loses its badge on re-ingest.
                # A blank jd_text never overwrites a stored one: list-only feeds (SmartRecruiters,
                # Workday) re-ingest rows without the body their detail fetch already filled.
                jd = j.get("jd_text") or ""
                if is_list_only(j) and not jd.strip():
                    # ...except a stored location the US rule cannot place ("Springfield", stored
                    # before the Workday country fix) gives way to a list location that it can
                    # ("Springfield, United States", from the board's own US country filter).
                    stored = exists[0] or ""
                    loc = j["location"] or ""
                    if stored and loc and loc != stored:
                        from .sponsors import looks_us
                        if not looks_us(stored) and looks_us(loc):
                            self._conn.execute("UPDATE sourced_job SET location=? WHERE source_id=?",
                                               (loc, j["source_id"]))
                    # A list-only row WITHOUT a body is the bare list entry. Its url (the
                    # synthetic jobs.smartrecruiters.com/{board}/{id}), location ("3 Locations")
                    # and posted_at (the "30+ Days Ago" floor) are weaker than what the detail
                    # fetch already stored on this row, so they fill blanks only. A row that
                    # carries a body (the detail view persisting its enrichment) updates them.
                    self._conn.execute(
                        "UPDATE sourced_job SET title=?, "
                        "location=CASE WHEN location IS NULL OR location='' THEN ? ELSE location END, "
                        "remote=CASE WHEN remote IS NULL OR remote='' THEN ? ELSE remote END, "
                        "url=CASE WHEN url IS NULL OR url='' THEN ? ELSE url END, "
                        "posted_at=CASE WHEN posted_at IS NULL OR posted_at='' THEN ? ELSE posted_at END, "
                        "salary=?, sponsorship_stated=COALESCE(?, sponsorship_stated), "
                        "last_seen=CURRENT_TIMESTAMP WHERE source_id=?",
                        (j["title"], j["location"], j["remote"], j["url"], j["posted_at"],
                         j.get("salary", ""), spon, j["source_id"]),
                    )
                    continue
                self._conn.execute(
                    "UPDATE sourced_job SET title=?, location=?, remote=?, url=?, "
                    "jd_text=CASE WHEN ?<>'' THEN ? ELSE jd_text END, posted_at=?, salary=?, "
                    "sponsorship_stated=COALESCE(?, sponsorship_stated), "
                    "last_seen=CURRENT_TIMESTAMP WHERE source_id=?",
                    (j["title"], j["location"], j["remote"], j["url"],
                     jd, jd, j["posted_at"], j.get("salary", ""), spon, j["source_id"]),
                )
            else:
                new += 1
                self._conn.execute(
                    "INSERT INTO sourced_job(source_id, source, company, title, "
                    "location, remote, url, jd_text, posted_at, salary, sponsorship_stated) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                    (j["source_id"], j["source"], j["company"], j["title"],
                     j["location"], j["remote"], j["url"], j["jd_text"], j["posted_at"],
                     j.get("salary", ""), spon),
                )
        self._conn.commit()
        return new, len(jobs)

    def source_ids_by_url(self, source: str, urls) -> dict[str, str]:
        """{url: source_id} for the rows of `source` whose url is in `urls` (chunked IN query)."""
        urls = [u for u in urls if u]
        out: dict[str, str] = {}
        for i in range(0, len(urls), 500):
            chunk = urls[i:i + 500]
            q = f"SELECT url, source_id FROM sourced_job WHERE source=? AND url IN ({','.join('?' * len(chunk))})"
            out.update((r[0], r[1]) for r in self._conn.execute(q, (source, *chunk)).fetchall())
        return out

    def touch_seen(self, source_ids) -> int:
        """Stamp last_seen on rows a crawl saw listed again without re-reading them (a career
        site's sitemap still names the page), so the still-listed rule and the stale prune
        treat them as live. Returns how many rows were stamped."""
        ids = list(source_ids)
        n = 0
        for i in range(0, len(ids), 500):
            chunk = ids[i:i + 500]
            n += self._conn.execute(
                f"UPDATE sourced_job SET last_seen=CURRENT_TIMESTAMP WHERE source_id IN ({','.join('?' * len(chunk))})",
                chunk).rowcount
        self._conn.commit()
        return n

    # -- board crawl outcomes ------------------------------------------- #
    def record_crawl(self, ats: str, board_id: str, ok: bool, *, complete: bool = True,
                     error: str = "", rows: int | None = None) -> None:
        """Note how one read of a board went, AFTER its rows were upserted (so a `last_ok` is
        never older than the last_seen it stamped). ok and complete: the whole board was listed
        (`last_ok`, and `rows` postings were listed, kept for the next read's collapse check);
        ok but not complete: the read stopped at a cap or collapsed, so rows it did not list may
        still be live (`last_partial`, with `error` saying why); not ok: the read raised
        (`last_error`, `error`), nothing was seen. A success clears the error streak."""
        if ok and complete:
            self._conn.execute(
                "INSERT INTO board_crawl(ats, board_id, last_ok, error, consecutive_errors, updated_at, rows) "
                "VALUES(?,?,CURRENT_TIMESTAMP,'',0,CURRENT_TIMESTAMP,?) "
                "ON CONFLICT(ats, board_id) DO UPDATE SET last_ok=CURRENT_TIMESTAMP, error='', "
                "consecutive_errors=0, updated_at=CURRENT_TIMESTAMP, "
                "rows=COALESCE(excluded.rows, board_crawl.rows)", (ats, board_id, rows))
        elif ok:
            self._conn.execute(
                "INSERT INTO board_crawl(ats, board_id, last_partial, error, consecutive_errors, updated_at) "
                "VALUES(?,?,CURRENT_TIMESTAMP,?,0,CURRENT_TIMESTAMP) "
                "ON CONFLICT(ats, board_id) DO UPDATE SET last_partial=CURRENT_TIMESTAMP, "
                "error=excluded.error, consecutive_errors=0, updated_at=CURRENT_TIMESTAMP",
                (ats, board_id, str(error or "")[:500]))
        else:
            self._conn.execute(
                "INSERT INTO board_crawl(ats, board_id, last_error, error, consecutive_errors, updated_at) "
                "VALUES(?,?,CURRENT_TIMESTAMP,?,1,CURRENT_TIMESTAMP) "
                "ON CONFLICT(ats, board_id) DO UPDATE SET last_error=CURRENT_TIMESTAMP, "
                "error=excluded.error, consecutive_errors=board_crawl.consecutive_errors+1, "
                "updated_at=CURRENT_TIMESTAMP", (ats, board_id, str(error or "")[:500]))
        self._conn.commit()

    def record_deferred(self, ats: str, board_id: str, reason: str) -> None:
        """Note that a run skipped this board on purpose (workday.WorkdayRunGate: its instance was
        rate-limited, or the run's request budget was spent). Not a read: `last_ok`,
        `last_partial`, `last_error` and the error streak are untouched, so the board neither
        counts as failing nor as read (it goes first next run, service.fair_board_order); only
        `error` says why it was skipped, e.g. "deferred: host rate-limited"."""
        self._conn.execute(
            "INSERT INTO board_crawl(ats, board_id, error, consecutive_errors, updated_at) "
            "VALUES(?,?,?,0,CURRENT_TIMESTAMP) "
            "ON CONFLICT(ats, board_id) DO UPDATE SET error=excluded.error, updated_at=CURRENT_TIMESTAMP",
            (ats, board_id, str(reason or "")[:500]))
        self._conn.commit()

    def last_reads(self, ats: str) -> dict[str, str]:
        """{board_id: time of its last successful read} for one ATS: the later of `last_ok` and
        `last_partial`. Boards never read successfully are left out."""
        return {r[0]: r[1] for r in self._conn.execute(
            "SELECT board_id, max(coalesce(last_ok, ''), coalesce(last_partial, '')) FROM board_crawl "
            "WHERE ats=? AND (last_ok IS NOT NULL OR last_partial IS NOT NULL)", (ats,))}

    def board_crawls(self) -> list[dict]:
        """Every board's recorded crawl outcome (see record_crawl)."""
        return [dict(r) for r in self._conn.execute(
            "SELECT * FROM board_crawl ORDER BY ats, board_id").fetchall()]

    def last_full_count(self, ats: str, board_id: str) -> int:
        """How many postings the board's last full read listed (board_crawl.rows), or, before any
        read was recorded, how many of its rows are stored: the size a new read is compared with
        to spot a collapsed listing (service.listing_collapsed). Call it BEFORE the upsert."""
        r = self._conn.execute("SELECT rows FROM board_crawl WHERE ats=? AND board_id=?",
                               (ats, board_id)).fetchone()
        if r and r[0] is not None:
            return int(r[0])
        prefix = f"{ats}:{board_id}:"                       # the board's primary-key range, as in prune_unlisted
        return self._conn.execute(
            "SELECT COUNT(*) FROM sourced_job WHERE source=? AND source_id >= ? AND source_id < ?",
            (ats, prefix, prefix[:-1] + ";")).fetchone()[0]

    def prune_unlisted(self, days: int = 7) -> int:
        """The fast prune: delete a row its board no longer lists. A row goes once it has been
        unseen for `days` days AND its board had a full, successful read after the row was last
        seen (board_crawl.last_ok): the board answered, and the job was not on it, so it is filled
        or closed. A board that failed to load, was not reached, or stopped at a cap stamps no
        last_ok, so its rows wait for prune_stale's longer window: a live job is never dropped
        because its board was down. Rows of a source with no board row (the aggregators, the
        career sites) are left to prune_stale too. Saved, dismissed and tracked rows are never
        pruned, as in prune_stale. Returns how many rows were removed."""
        n = 0
        boards = self._conn.execute(
            "SELECT ats, board_id, last_ok FROM board_crawl WHERE last_ok IS NOT NULL").fetchall()
        for ats, board_id, last_ok in boards:
            # source_id is "{ats}:{board_id}:{job_id}" (ats._job), so a board's rows are one range
            # of the primary key: everything from "ats:board:" up to "ats:board;" (';' follows ':').
            prefix = f"{ats}:{board_id}:"
            n += self._conn.execute(
                "DELETE FROM sourced_job WHERE source=? AND source_id >= ? AND source_id < ? "
                "AND last_seen < datetime('now', ?) AND last_seen < ? "
                "AND saved=0 AND dismissed=0 AND (stage IS NULL OR stage='')",
                (ats, prefix, prefix[:-1] + ";", f"-{int(days)} days", last_ok)).rowcount
        self._conn.commit()
        return n

    def prune_stale(self, days: int = 21) -> int:
        """Delete jobs not seen by a refresh in `days` days: a role that has vanished from
        its board is filled or closed, so keeping it would feed people dead links. Uses
        last_seen (stamped on every refresh that re-sees a job). Conservative window so a
        single missed refresh never drops a live role: the safety net under prune_unlisted,
        which drops a row sooner when its board was read in full and did not list it.
        Returns how many were pruned."""
        # A bookmarked or tracked row is the person's own record (Saved list, tracker board), not
        # a feed entry that can age out, so it is never pruned. Nor is a dismissal: pruning it
        # would bring a role the person hid back onto their board.
        cur = self._conn.execute(
            "DELETE FROM sourced_job WHERE last_seen < datetime('now', ?) "
            "AND saved=0 AND dismissed=0 AND (stage IS NULL OR stage='')",
            (f"-{int(days)} days",))
        self._conn.commit()
        return cur.rowcount

    @staticmethod
    def unchecked_condition() -> str:
        """SQL (one `?`: the cap, e.g. '-21 days') true for a sourced_job row that was NOT CHECKED
        since it was last seen: its board has a board_crawl row with no full read (`last_ok`) after
        the row's last_seen (the read failed, was deferred by the Workday gate, did not reach the
        board, or stopped at a cap), and the row was last seen within the cap. Only a full read
        that no longer lists the row starts its unseen clock; a row's last_seen equals its board's
        last_ok when that read listed it (record_crawl stamps after the upsert). Rows with no board
        row (aggregators, career sites) are never "not checked": they keep the plain seen window.
        source_id is "{ats}:{board_id}:{job_id}" (ats._job), so the board id sits between the
        first two colons after the source."""
        board = ("substr(sourced_job.source_id, length(sourced_job.source) + 2, "
                 "instr(substr(sourced_job.source_id, length(sourced_job.source) + 2), ':') - 1)")
        return ("(last_seen >= datetime('now', ?) AND EXISTS (SELECT 1 FROM board_crawl b "
                f"WHERE b.ats = sourced_job.source AND b.board_id = {board} "
                "AND (b.last_ok IS NULL OR b.last_ok <= sourced_job.last_seen)))")

    def list_jobs(self, include_dismissed: bool = False, order: str = "default",
                  limit: int | None = None, since_days: int | None = None, seen_days: int | None = None,
                  saved_only: bool = False, unchecked_days: int | None = None) -> list[dict]:
        """List sourced jobs.

        order="recent" sorts by the POSTING date (newest first), not first_seen (when WE
        happened to crawl it) -- so a job posted 5 months ago never sits on page 1 just
        because we discovered its board yesterday. Undated rows sink below dated ones.
        since_days drops DATED rows older than the window (a 4-month-old posting is usually
        filled/dead; undated rows are kept since we can't judge them). saved_only returns just
        the user's bookmarked roles (newest-saved first). limit caps the result so the hosted
        feed stays fast and bounded instead of recomputing over tens of thousands of rows.
        unchecked_days (with seen_days): a dated row past since_days whose board has had no full
        read since the row was last seen (the board was rate-limited, timed out or not reached)
        was NOT CHECKED, not unseen, so it stays in for up to unchecked_days after it was last
        seen (unchecked_condition)."""
        # `has_jd`: whether the row holds a description, without shipping the description. A
        # list-only feed's row (Workday) is stored before its JD is fetched, and the accessibility
        # check reads the JD, so the board must know which rows have actually been checked
        # (sourcing.quality.is_jd_checked) -- the slim row carries that one bit, not the body.
        cols = ("source_id, source, company, title, location, remote, url, "
                "posted_at, salary, first_seen, is_new, dismissed, saved, sponsorship_stated, "
                "(jd_text IS NOT NULL AND jd_text <> '') AS has_jd")
        q = f"SELECT {cols} FROM sourced_job"
        conds, params = [], [TAILORED_SOURCE, PASTED_SOURCE]
        conds.append("source NOT IN (?, ?)")   # board-only rows (resume tailored from a pasted JD)
        if not include_dismissed:
            conds.append("dismissed=0")
            if not saved_only:          # a posting found closed leaves the board (not Saved)
                conds.append("source_id NOT IN (SELECT source_id FROM closed_job)")
        if saved_only:
            conds.append("saved=1")
        if since_days:
            # Fresh by posting date, OR still listed on its board: a role posted 60 days ago that
            # the crawler re-saw this week is open, whatever its date says (Kofi, 2026-10-11:
            # the 45-day rule alone hid 9,488 of 26,279 rows). `seen_days` is that window.
            if seen_days:
                extra = ""
                if unchecked_days:
                    extra = f" OR {self.unchecked_condition()}"
                conds.append("(posted_at IS NULL OR posted_at = '' "
                             "OR substr(posted_at, 1, 10) >= date('now', ?) "
                             f"OR last_seen >= datetime('now', ?){extra})")
                params += [f"-{int(since_days)} days", f"-{int(seen_days)} days"]
                if unchecked_days:
                    params.append(f"-{int(unchecked_days)} days")
            else:
                conds.append("(posted_at IS NULL OR posted_at = '' "
                             "OR substr(posted_at, 1, 10) >= date('now', ?))")
                params.append(f"-{int(since_days)} days")
        if conds:
            q += " WHERE " + " AND ".join(conds)
        if order == "recent":
            q += (" ORDER BY (posted_at IS NOT NULL AND posted_at != '') DESC, "
                  "posted_at DESC, first_seen DESC")
        else:
            q += " ORDER BY is_new DESC, first_seen DESC, company COLLATE NOCASE"
        if limit:
            q += f" LIMIT {int(limit)}"
        out = []
        brands = self.brand_names()
        for r in self._conn.execute(q, params).fetchall():
            d = dict(r)
            d["sponsorship_stated"] = _spon_bool(d.get("sponsorship_stated"))
            d["has_jd"] = bool(d.get("has_jd"))
            out.append(self._with_brand(d, brands))
        return out

    def get_job(self, source_id: str) -> dict | None:
        row = self._conn.execute(
            "SELECT * FROM sourced_job WHERE source_id=?", (source_id,)
        ).fetchone()
        if not row:
            return None
        d = dict(row)
        d["sponsorship_stated"] = _spon_bool(d.get("sponsorship_stated"))
        return self._with_brand(d, self.brand_names())

    def source_ids_with_jd(self, source: str) -> set[str]:
        """source_ids of one feed's rows that already hold a description -- what a list-only
        crawl (Workday) may skip fetching detail for."""
        return {r[0] for r in self._conn.execute(
            "SELECT source_id FROM sourced_job WHERE source=? AND jd_text<>''", (source,)).fetchall()}

    def fill_jd_texts(self, fills) -> int:
        """Store found descriptions: `fills` is [(source_id, jd_text, salary)]. The salary only
        fills a blank one. Used by the feed build's description backfill (sourcing/jd_backfill.py).
        Returns the rows updated."""
        n = 0
        for sid, jd, pay in fills:
            n += self._conn.execute(
                "UPDATE sourced_job SET jd_text=?, "
                "salary=CASE WHEN (salary IS NULL OR salary='') AND ?<>'' THEN ? ELSE salary END "
                "WHERE source_id=?", (jd, pay or "", pay or "", sid)).rowcount
        self._conn.commit()
        return n

    def get_jd_texts(self, source_ids) -> dict[str, str]:
        """{source_id: jd_text} for the given ids (chunked so a 50k-row list never exceeds SQLite's
        bound-parameter limit). Used by the static-feed builder to shard the descriptions."""
        ids = [s for s in source_ids if s]
        out: dict[str, str] = {}
        for i in range(0, len(ids), 500):
            chunk = ids[i:i + 500]
            marks = ",".join("?" * len(chunk))
            for sid, jd in self._conn.execute(
                    f"SELECT source_id, jd_text FROM sourced_job WHERE source_id IN ({marks})",
                    chunk).fetchall():
                out[sid] = jd or ""
        return out

    def backfill_salaries(self, extract) -> int:
        """Fill the salary column for rows that have a JD but no stored pay, using `extract`
        (salary_from_text). Network-free and cheap on repeat (only touches empty-salary rows), so
        a minimum-pay filter and top-paid sort work on rows stored before ingest-time extraction
        existed, without waiting for a full re-fetch. `extract` is injected to keep this module
        free of a sourcing.ats import. Returns how many rows were filled."""
        rows = self._conn.execute(
            "SELECT source_id, jd_text FROM sourced_job "
            "WHERE (salary IS NULL OR salary='') AND jd_text IS NOT NULL AND jd_text!=''"
        ).fetchall()
        n = 0
        for r in rows:
            s = extract(r["jd_text"])
            if s:
                self._conn.execute("UPDATE sourced_job SET salary=? WHERE source_id=?",
                                   (s, r["source_id"]))
                n += 1
        if n:
            self._conn.commit()
        return n

    def prune_source(self, source: str) -> int:
        """Delete unprotected rows from a given feed source. Used to retire Adzuna, whose API only
        licensed a ~500-char preview of each posting -- once we stop ingesting it, the existing
        truncated rows should go too rather than linger for the 21-day stale window. Saved,
        dismissed and tracked rows are never pruned, as in prune_stale. Returns how many were
        removed."""
        cur = self._conn.execute(
            "DELETE FROM sourced_job WHERE source=? "
            "AND saved=0 AND dismissed=0 AND (stage IS NULL OR stage='')", (source,))
        self._conn.commit()
        return cur.rowcount

    def dismiss(self, source_id: str) -> None:
        """Hide a role from the person's board. A role from the static feed has no local row yet,
        so a bare one is kept to hold the flag (the feed path filters on dismissed_ids())."""
        if not source_id:
            return
        self._conn.execute(
            "INSERT OR IGNORE INTO sourced_job (source_id, source) VALUES (?, 'dismissed')",
            (source_id,))
        self._conn.execute(
            "UPDATE sourced_job SET dismissed=1, saved=0 WHERE source_id=?", (source_id,))
        self._conn.commit()
        # A dismissed role leaves the Tracker too when it was only Saved there, the same rule as
        # un-saving. A role already past Saved (applied, interviewing...) is history and stays.
        if self.stage_of(source_id) == "saved":
            self.untrack(source_id, note="Dismissed on the Jobs page")

    def mark_closed(self, source_id: str, url: str = "", phrase: str = "") -> None:
        """Note a posting the open-or-closed check found closed (sourcing/liveness.py)."""
        if not source_id:
            return
        self._conn.execute(
            "INSERT OR REPLACE INTO closed_job (source_id, url, phrase) VALUES (?, ?, ?)",
            (source_id, str(url or "")[:1000], str(phrase or "")[:200]))
        self._conn.commit()

    def closed_ids(self) -> set[str]:
        """The source_ids found closed, to drop from a kitchen-sourced feed."""
        return {r[0] for r in self._conn.execute("SELECT source_id FROM closed_job")}

    def dismissed_ids(self) -> set[str]:
        """The source_ids the person dismissed, to drop from a feed whose rows come from the
        kitchen (which holds no personal state)."""
        return {r[0] for r in self._conn.execute(
            "SELECT source_id FROM sourced_job WHERE dismissed=1")}

    def set_saved(self, source_id: str, saved: bool, job: dict | None = None) -> None:
        """Bookmark (or un-bookmark) a role. When the row isn't in the local DB yet (it came
        straight from the shared kitchen), `job` carries a snapshot to insert first, so the Saved
        list can render it later even after it ages out of the live feed. Un-saving keeps the row
        (harmless) and just clears the flag."""
        if saved and job and job.get("source_id"):
            self.upsert_jobs([{
                "source_id": job["source_id"], "source": job.get("source", ""),
                "company": job.get("company", ""), "title": job.get("title", ""),
                "location": job.get("location", ""), "remote": job.get("remote", ""),
                "url": job.get("url", ""), "jd_text": job.get("jd_text", ""),
                "posted_at": job.get("posted_at", ""), "salary": job.get("salary", ""),
            }])
        self._conn.execute("UPDATE sourced_job SET saved=? WHERE source_id=?",
                           (1 if saved else 0, source_id))
        self._conn.commit()
        # The tracker board follows the bookmark: saving puts the job in its Saved column (if it
        # is not on the board already); un-saving a job that is still only Saved takes it off.
        # A job past Saved (applied, interviewing...) stays on the board whatever the bookmark.
        if saved:
            self.track_job(source_id, "saved", note="Saved from the Jobs page")
        elif self.stage_of(source_id) == "saved":
            self.untrack(source_id, note="Removed from saved jobs")

    def saved_ids(self) -> set[str]:
        """The set of currently-bookmarked source_ids, for overlaying `saved` onto a feed whose
        rows come from the kitchen (which holds no personal state)."""
        return {r[0] for r in self._conn.execute(
            "SELECT source_id FROM sourced_job WHERE saved=1")}

    def mark_seen(self, source_id: str) -> None:
        self._conn.execute(
            "UPDATE sourced_job SET is_new=0 WHERE source_id=?", (source_id,))
        self._conn.commit()

    def clear_new(self) -> None:
        self._conn.execute("UPDATE sourced_job SET is_new=0")
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()
