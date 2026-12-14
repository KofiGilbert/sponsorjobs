"""The startup step that adds a newer column to an existing database tolerates another connection
having just added it (CI, 2026-12-06: tests/test_one_card_per_job.py failed once with
"duplicate column name: sponsorship_stated" when two connections opened the same fresh database at
once: both saw the column missing, the second ALTER TABLE lost the race)."""
from __future__ import annotations

import sqlite3
import threading

import pytest

from sourcing.sqlite_migrate import add_column


def test_adding_a_column_that_is_already_there_is_done_not_an_error(tmp_path):
    db = str(tmp_path / "t.db")
    a, b = sqlite3.connect(db), sqlite3.connect(db)
    try:
        a.execute("CREATE TABLE t (id INTEGER)")
        a.commit()
        assert add_column(a, "t", "x", "INTEGER") is True
        a.commit()
        assert add_column(b, "t", "x", "INTEGER") is False          # the other connection's: fine
        assert "x" in {r[1] for r in b.execute("PRAGMA table_info(t)")}
        with pytest.raises(sqlite3.OperationalError):                 # any other error still raises
            add_column(b, "no_such_table", "x", "INTEGER")
    finally:
        a.close(); b.close()


def _race(open_one, n=6):
    """Open the same database from n threads at the same moment; the errors they raised."""
    gate, errors = threading.Barrier(n), []

    def run():
        try:
            gate.wait()
            s = open_one()
            close = getattr(s, "close", None)
            if close:
                close()
        except Exception as exc:                                      # noqa: BLE001 - collected
            errors.append(exc)

    threads = [threading.Thread(target=run) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return errors


def test_two_watchlists_opening_an_old_database_at_once(tmp_path):
    db = tmp_path / "watch.db"
    # an OLD database: sourced_job without the columns added later (last_seen, salary, saved,
    # sponsorship_stated), board_crawl without rows, watchlist without display_name
    c = sqlite3.connect(db)
    c.executescript("""
        CREATE TABLE watchlist (id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT NOT NULL,
            ats TEXT NOT NULL, board_id TEXT NOT NULL, active INTEGER DEFAULT 1,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(ats, board_id));
        CREATE TABLE sourced_job (source_id TEXT PRIMARY KEY, source TEXT, company TEXT, title TEXT,
            location TEXT, remote TEXT, url TEXT, jd_text TEXT, posted_at TEXT,
            first_seen TEXT DEFAULT CURRENT_TIMESTAMP, is_new INTEGER DEFAULT 1, dismissed INTEGER DEFAULT 0);
        CREATE TABLE board_crawl (ats TEXT NOT NULL, board_id TEXT NOT NULL, last_ok TEXT, last_partial TEXT,
            last_error TEXT, error TEXT DEFAULT '', consecutive_errors INTEGER DEFAULT 0, updated_at TEXT,
            PRIMARY KEY(ats, board_id));
    """)
    c.close()
    from sourcing.watchlist import Watchlist
    # the race runs many times over fresh old databases: a lost ALTER is a matter of timing (without
    # the tolerant add, about one round in three lost it)
    for k in range(20):
        fresh = tmp_path / f"watch{k}.db"
        fresh.write_bytes(db.read_bytes())
        assert _race(lambda: Watchlist(str(fresh))) == []
    assert _race(lambda: Watchlist(str(db))) == []
    c = sqlite3.connect(db)
    try:
        cols = {r[1] for r in c.execute("PRAGMA table_info(sourced_job)")}
        assert {"last_seen", "salary", "saved", "sponsorship_stated"} <= cols
        assert "rows" in {r[1] for r in c.execute("PRAGMA table_info(board_crawl)")}
        assert "display_name" in {r[1] for r in c.execute("PRAGMA table_info(watchlist)")}
    finally:
        c.close()


def test_every_startup_column_step_goes_through_the_tolerant_add():
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    for f in ("sourcing/watchlist.py", "sourcing/strategies.py", "sourcing/sponsors.py", "sourcing/board.py", "backend/store_sqlite.py"):
        src = (root / f).read_text(encoding="utf-8")
        bare = [l for l in src.splitlines() if "ADD COLUMN" in l.upper() and "def " not in l and '"""' not in l
                and "ALTER TABLE {table} ADD COLUMN {name} {ddl}" not in l and not l.strip().startswith("#")]
        assert not bare, f"{f}: a bare ALTER TABLE ADD COLUMN: {bare}"
