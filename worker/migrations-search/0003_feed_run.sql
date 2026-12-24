-- The job feed's run history, for the admin dashboard (the Job list page, and the hourly feed check
-- that raises an admin alert: src/feed_health.ts). Counters and dates only: nothing about any
-- person or search.
--
-- One row per run of the `feed` workflow, written at the end of its build-and-upload job by
-- scripts/feed_run_record.py with the same D1 token the search loader and the Cloudflare usage
-- snapshot use (also when the guard refuses the run or a step fails: then what is known). About 8
-- rows a day. A re-run of the same workflow run is its own row (attempt).
CREATE TABLE IF NOT EXISTS feed_run (
    run_id              TEXT NOT NULL,      -- the GitHub Actions run id
    attempt             INTEGER NOT NULL DEFAULT 1,
    started_at          TEXT,               -- when the workflow run started (ISO, UTC)
    finished_at         TEXT NOT NULL,      -- when this row was written (ISO, UTC)
    result              TEXT NOT NULL,      -- published | warn (published, a source held) |
                                            -- override (published with allow_drop) | refused | failed
    published           INTEGER NOT NULL DEFAULT 0,   -- 1 when this run's list went out
    built_total         INTEGER,            -- jobs this build listed (before any held rows)
    built_sponsor       INTEGER,
    published_total     INTEGER,            -- jobs in the list it published (held rows included);
    published_sponsor   INTEGER,            -- for a refused run, what it would have published
    previous_total      INTEGER,            -- the list it was compared with (the live one)
    previous_sponsor    INTEGER,
    inflow              INTEGER,            -- jobs on this list that were not on the last one
    inflow_db           INTEGER,            -- jobs the crawl saw for the first time this run
    outflow             INTEGER,            -- jobs on the last list that are not on this one:
    outflow_aged        INTEGER,            --   not seen for 21 days (aged out)
    outflow_not_listed  INTEGER,            --   not seen for 7 days (no longer listed)
    outflow_unexplained INTEGER,            --   left while still seen (what the guard holds)
    pruned_stale        INTEGER,            -- rows the merge deleted: unseen 21 days...
    pruned_unlisted     INTEGER,            -- ...and unseen 7 days on a board read in full
    held_rows           INTEGER,            -- rows put back from the last list (held sources)
    sources             TEXT,               -- JSON {source: {prev, built, published, status, ...}}
    funnel              TEXT,               -- JSON: the build's funnel counts (in_db, kept, ...)
    newest_at           TEXT,               -- the newest first-seen time on the list (ISO, UTC)
    fresh_7d_pct        REAL,               -- % of the list first seen in the last 7 days
    median_age_days     REAL,               -- median days since a listed job was first seen
    guard_result        TEXT,               -- pass | warn | block | override | failed (NULL: no guard ran)
    guard_message       TEXT,
    override_reason     TEXT,               -- the reason typed with allow_drop
    failed_step         TEXT,               -- the first step that failed, in plain words
    run_url             TEXT,
    PRIMARY KEY (run_id, attempt)
);
CREATE INDEX IF NOT EXISTS feed_run_finished ON feed_run (finished_at);
