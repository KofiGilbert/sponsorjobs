"""One startup step every local database shares: add a column a newer version needs.

The "check the columns, then ALTER TABLE ADD COLUMN" step races when two connections open the same
fresh database at once (the app's request thread and a background check, or two test clients): both
see the column missing, the first adds it, the second fails with "duplicate column name" (CI,
2026-12-06: tests/test_one_card_per_job.py). Adding a column that is already there is the outcome we
wanted, so that one error is taken as done; anything else is raised as before."""
from __future__ import annotations

import sqlite3


def add_column(c: sqlite3.Connection, table: str, name: str, ddl: str) -> bool:
    """ALTER TABLE <table> ADD COLUMN <name> <ddl>. True when this call added it, False when another
    connection had (the column is there either way)."""
    try:
        c.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")
        return True
    except sqlite3.OperationalError as exc:
        if "duplicate column" in str(exc).lower():
            return False
        raise
