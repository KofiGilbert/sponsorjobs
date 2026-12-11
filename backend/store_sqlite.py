"""SQLite-backed UsageStore for the managed-AI broker (backend/metering.py).

InMemoryStore is the offline test double; this is the persistent store a real deployment uses so
a user's pass, usage, and purchased credits survive a broker restart. It implements the exact
same UsageStore contract, so the Meter and broker are unchanged: swap InMemoryStore for this and
nothing else moves. SQLite matches the app's existing local-state choice (CLAUDE.md sec 5).

Connections are opened per operation (metering write volume is tiny) so it is safe under Flask's
threaded dev server without a shared-connection thread guard. Counters use upserts; credits are
clamped at zero, mirroring InMemoryStore semantics exactly.
"""

from __future__ import annotations

import sqlite3

from backend.metering import DEFAULT_PLAN, LEGACY_PLANS, UsageStore


def _add_column(c: sqlite3.Connection, table: str, name: str, ddl: str) -> None:
    """ALTER TABLE ADD COLUMN that tolerates a second connection having just added it: two opens of
    a fresh database at once both see the column missing, and the second ALTER then fails with
    "duplicate column name" (2026-12-06). The column is there either way; anything else is raised."""
    try:
        c.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")
    except sqlite3.OperationalError as exc:
        if "duplicate column" not in str(exc).lower():
            raise

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    user           TEXT PRIMARY KEY,
    plan           TEXT NOT NULL DEFAULT '{default}',
    credit_seconds INTEGER NOT NULL DEFAULT 0,
    pass_until     INTEGER NOT NULL DEFAULT 0,
    pass_seconds   INTEGER NOT NULL DEFAULT 0,
    pass_packages  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS usage (
    user        TEXT NOT NULL,
    period      TEXT NOT NULL,
    avatar_used INTEGER NOT NULL DEFAULT 0,
    llm_tokens  INTEGER NOT NULL DEFAULT 0,
    packages    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user, period)
);
CREATE TABLE IF NOT EXISTS processed_events (
    key  TEXT PRIMARY KEY,
    at   INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
""".format(default=DEFAULT_PLAN)


class SqliteUsageStore(UsageStore):
    def __init__(self, path: str) -> None:
        self.path = str(path)
        with self._conn() as c:
            c.executescript(_SCHEMA)
            self._migrate(c)

    @staticmethod
    def _migrate(c: sqlite3.Connection) -> None:
        """Bring a DB made before the passes (2026-10-02) up to date: add the pass columns and the
        free-package counter, and move accounts on a retired subscription tier to free."""
        def cols(table):
            return {r[1] for r in c.execute(f"PRAGMA table_info({table})")}
        have = cols("users")
        for col in ("pass_until", "pass_seconds", "pass_packages"):
            if col not in have:
                _add_column(c, "users", col, "INTEGER NOT NULL DEFAULT 0")
        if "packages" not in cols("usage"):
            _add_column(c, "usage", "packages", "INTEGER NOT NULL DEFAULT 0")
        # The free plan's scored recorded practice interviews this month (2026-11-25).
        if "recorded_interviews" not in cols("usage"):
            _add_column(c, "usage", "recorded_interviews", "INTEGER NOT NULL DEFAULT 0")
        marks = ",".join("?" for _ in LEGACY_PLANS)
        c.execute(f"UPDATE users SET plan=? WHERE plan IN ({marks})", (DEFAULT_PLAN, *LEGACY_PLANS))

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.path)
        c.execute("PRAGMA journal_mode=WAL")   # concurrent readers while a writer commits
        return c

    # -- plan --------------------------------------------------------------- #
    def get_plan_name(self, user: str) -> str:
        with self._conn() as c:
            row = c.execute("SELECT plan FROM users WHERE user=?", (user,)).fetchone()
        return row[0] if row else DEFAULT_PLAN

    def set_plan_name(self, user: str, plan: str) -> None:
        with self._conn() as c:
            c.execute(
                "INSERT INTO users(user, plan) VALUES(?, ?) "
                "ON CONFLICT(user) DO UPDATE SET plan=excluded.plan",
                (user, plan))

    # -- the pass (per-user; does not reset with the month) ------------------ #
    def get_pass(self, user: str) -> dict:
        with self._conn() as c:
            row = c.execute("SELECT plan, pass_until, pass_seconds, pass_packages FROM users "
                            "WHERE user=?", (user,)).fetchone()
        if not row:
            return {"name": DEFAULT_PLAN, "until": 0, "seconds": 0, "packages": 0}
        return {"name": row[0], "until": row[1], "seconds": row[2], "packages": row[3]}

    def set_pass(self, user: str, name: str, until: int, seconds: int, packages: int) -> None:
        with self._conn() as c:
            c.execute(
                "INSERT INTO users(user, plan, pass_until, pass_seconds, pass_packages) "
                "VALUES(?, ?, ?, MAX(0, ?), MAX(0, ?)) ON CONFLICT(user) DO UPDATE SET "
                "plan=excluded.plan, pass_until=excluded.pass_until, "
                "pass_seconds=excluded.pass_seconds, pass_packages=excluded.pass_packages",
                (user, name, int(until), int(seconds), int(packages)))

    def add_pass_balance(self, user: str, seconds: int, packages: int) -> None:
        with self._conn() as c:   # one atomic statement, clamped at zero
            c.execute("UPDATE users SET pass_seconds = MAX(0, pass_seconds + ?), "
                      "pass_packages = MAX(0, pass_packages + ?) WHERE user=?",
                      (int(seconds), int(packages), user))

    # -- per-period counters ------------------------------------------------ #
    def get_avatar_used(self, user: str, period: str) -> int:
        return self._get_counter(user, period, "avatar_used")

    def add_avatar_used(self, user: str, period: str, seconds: int) -> None:
        self._add_counter(user, period, "avatar_used", seconds)

    def get_llm_tokens(self, user: str, period: str) -> int:
        return self._get_counter(user, period, "llm_tokens")

    def add_llm_tokens(self, user: str, period: str, tokens: int) -> None:
        self._add_counter(user, period, "llm_tokens", tokens)

    def get_packages_used(self, user: str, period: str) -> int:
        return self._get_counter(user, period, "packages")

    def add_packages_used(self, user: str, period: str, n: int) -> None:
        self._add_counter(user, period, "packages", n)

    def get_recorded_used(self, user: str, period: str) -> int:
        return self._get_counter(user, period, "recorded_interviews")

    def add_recorded_used(self, user: str, period: str, n: int) -> None:
        self._add_counter(user, period, "recorded_interviews", n)

    _COUNTER_COLS = ("avatar_used", "llm_tokens", "packages", "recorded_interviews")

    def _get_counter(self, user: str, period: str, col: str) -> int:
        assert col in self._COUNTER_COLS   # col is a fixed internal literal, never user input; guard anyway
        with self._conn() as c:
            row = c.execute(
                f"SELECT {col} FROM usage WHERE user=? AND period=?", (user, period)).fetchone()
        return row[0] if row else 0

    def _add_counter(self, user: str, period: str, col: str, amount: int) -> None:
        assert col in self._COUNTER_COLS   # col is a fixed internal literal (avatar_used | llm_tokens | packages)
        with self._conn() as c:
            c.execute(
                f"INSERT INTO usage(user, period, {col}) VALUES(?, ?, ?) "
                f"ON CONFLICT(user, period) DO UPDATE SET {col} = {col} + excluded.{col}",
                (user, period, amount))

    # -- purchased credits (per-user, do not reset; clamp at zero) ---------- #
    def get_credit_seconds(self, user: str) -> int:
        with self._conn() as c:
            row = c.execute("SELECT credit_seconds FROM users WHERE user=?", (user,)).fetchone()
        return row[0] if row else 0

    def add_credit_seconds(self, user: str, seconds: int) -> None:
        # One atomic statement (clamp + increment in SQL) so a concurrent purchase and heartbeat
        # deduction can't lose an update via read-modify-write. Insert clamps; conflict increments.
        with self._conn() as c:
            c.execute(
                "INSERT INTO users(user, credit_seconds) VALUES(?, MAX(0, ?)) "
                "ON CONFLICT(user) DO UPDATE SET credit_seconds = MAX(0, credit_seconds + ?)",
                (user, seconds, seconds))

    # -- idempotency for Stripe webhooks (a credit pack is granted once per session id) -- #
    def has_processed(self, key: str) -> bool:
        with self._conn() as c:
            return c.execute("SELECT 1 FROM processed_events WHERE key=?", (key,)).fetchone() is not None

    def mark_processed(self, key: str) -> bool:
        """Record ``key`` atomically; True when it was new, False when already processed (so two
        concurrent deliveries of the same event cannot both grant the pack)."""
        with self._conn() as c:
            cur = c.execute("INSERT OR IGNORE INTO processed_events(key) VALUES(?)", (key,))
            return cur.rowcount == 1
