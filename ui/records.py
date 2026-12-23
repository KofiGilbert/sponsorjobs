"""Local store for produced-CV records that populate the dashboard.

Separate from the PROFILE store (which holds the reusable answers): this records
each *output* — the job it was tailored to, the role/company, the JD-match, and
the path to the compiled PDF. Local SQLite, same local-first design as the rest.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from pathlib import Path


def _clean(row: dict) -> dict:
    """Older records carry the template name in the title ("Engineer \u00b7 Classic"). The
    template is a layout, not part of the role, so every read hands back the plain title."""
    from intake.template_manifest import strip_template_label
    for k in ("role", "jd_label"):
        if row.get(k):
            row[k] = strip_template_label(row[k])
    return row


@dataclass
class CVRecords:
    db_path: str | Path

    def __post_init__(self) -> None:
        self.db_path = str(self.db_path)
        if self.db_path != ":memory:":
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA secure_delete=ON")      # a deleted resume is gone from the file
        self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS cv_record (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                role       TEXT NOT NULL,
                company    TEXT,
                coverage   REAL,
                pdf_path   TEXT,
                jd_label   TEXT,
                data       TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        self._conn.commit()

    def add(self, role: str, company: str, coverage: float, pdf_path: str,
            jd_label: str = "", data: dict | None = None) -> int:
        cur = self._conn.execute(
            "INSERT INTO cv_record(role, company, coverage, pdf_path, jd_label, data) "
            "VALUES(?,?,?,?,?,?)",
            (role, company, coverage, pdf_path, jd_label, json.dumps(data or {})),
        )
        self._conn.commit()
        return int(cur.lastrowid)

    def list(self, limit: int = 30) -> list[dict]:
        rows = self._conn.execute(
            "SELECT * FROM cv_record ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
        return [_clean(dict(r)) for r in rows]

    def count(self) -> int:
        """How many resumes there are (the Resumes page's list)."""
        return int(self._conn.execute("SELECT COUNT(*) FROM cv_record").fetchone()[0])

    def get(self, record_id: int) -> dict | None:
        row = self._conn.execute(
            "SELECT * FROM cv_record WHERE id=?", (record_id,)
        ).fetchone()
        return _clean(dict(row)) if row else None

    def merge_data(self, record_id: int, patch: dict) -> dict:
        """Shallow-merge ``patch`` into a record's JSON ``data`` bag and persist it.
        The package screen keeps a record's cover letter, screening answers, coverage
        detail and applied-status here (no schema migration needed). Returns the merged
        data."""
        # The read and the write are one write transaction (BEGIN IMMEDIATE): two connections
        # merging into the same record at once (a page request and a background sweep) each see
        # the other's change, instead of the later write putting back the data it read before.
        conn = self._conn
        own = not conn.in_transaction
        if own:
            conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT data FROM cv_record WHERE id=?", (record_id,)).fetchone()
            if row is None:
                raise KeyError(f"no cv_record {record_id}")
            try:
                data = json.loads(row["data"] or "{}")
            except (TypeError, ValueError):
                data = {}
            if not isinstance(data, dict):
                data = {}
            data.update(patch)
            conn.execute("UPDATE cv_record SET data=? WHERE id=?", (json.dumps(data), record_id))
        except BaseException:
            if own:
                conn.rollback()
            raise
        if own:
            conn.commit()
        return data

    # What the one-page fit cut and the "What changed" list (ui/session.py accept) hold copies of
    # the person's own resume text, so Export lists them and Erase removes them.
    TAILORING_LOG_KEYS = ("trims", "changes")

    def tailoring_logs(self) -> list[dict]:
        """[{record_id, role, company, trims, changes}] for every record that keeps them."""
        out = []
        for r in self._conn.execute("SELECT id, role, company, data FROM cv_record ORDER BY id"):
            try:
                data = json.loads(r["data"] or "{}")
            except (TypeError, ValueError):
                continue
            if any(k in data for k in self.TAILORING_LOG_KEYS):
                out.append({"record_id": r["id"], "role": r["role"], "company": r["company"],
                            **{k: data.get(k) for k in self.TAILORING_LOG_KEYS if k in data}})
        return out

    def erase_tailoring_logs(self) -> int:
        """Remove the cuts and change lists from every record (secure_delete is on, and the caller
        vacuums the file). Returns how many records changed."""
        n = 0
        for r in self._conn.execute("SELECT id, data FROM cv_record").fetchall():
            try:
                data = json.loads(r["data"] or "{}")
            except (TypeError, ValueError):
                continue
            if any(k in data for k in self.TAILORING_LOG_KEYS):
                for k in self.TAILORING_LOG_KEYS:
                    data.pop(k, None)
                self._conn.execute("UPDATE cv_record SET data=? WHERE id=?", (json.dumps(data), r["id"]))
                n += 1
        self._conn.commit()
        return n

    def set_coverage(self, record_id: int, coverage: float) -> bool:
        """Update the JD-match column after an accepted edit changed the CV."""
        cur = self._conn.execute("UPDATE cv_record SET coverage=? WHERE id=?",
                                 (float(coverage), record_id))
        self._conn.commit()
        return cur.rowcount > 0

    def rename(self, record_id: int, role: str) -> bool:
        """Rename a record (the Saved CVs manager's inline rename)."""
        cur = self._conn.execute("UPDATE cv_record SET role=? WHERE id=?",
                                 (role, record_id))
        self._conn.commit()
        return cur.rowcount > 0

    def set_company(self, record_id: int, company: str) -> bool:
        """Fill a record's company (a record read from a page with none takes its job's, 2026-12-03)."""
        cur = self._conn.execute("UPDATE cv_record SET company=? WHERE id=?", (company, record_id))
        self._conn.commit()
        return cur.rowcount > 0

    def delete(self, record_id: int) -> bool:
        """Remove a record. Returns True if a row was deleted. (The caller cleans up the
        record's artifact files — the compiled CV / cover-letter PDF + text.)"""
        cur = self._conn.execute("DELETE FROM cv_record WHERE id=?", (record_id,))
        self._conn.commit()
        return cur.rowcount > 0

    def close(self) -> None:
        self._conn.close()
