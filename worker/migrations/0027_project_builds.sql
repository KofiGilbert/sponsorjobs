-- Monthly caps on paid plans (owner decision 2026-12-10).
--
--   usage.project_builds   projects the AI built for a paid plan this calendar month (Projects
--                          tab): Student and Standard 3, Pro 6 (metering.ts Plan.projectBuilds).
--                          Counted when a build STARTS, in the same per-month row as the other
--                          counters, so it resets with the month. The free trial and pay as you
--                          go are not counted here: a build there is one tailored resume, as before.
--                          Existing rows start at 0.
--
-- Recorded practice interviews need no new column: usage.recorded_interviews (0017) now counts on
-- the paid plans too (Student and Standard 20 a month, Pro 40).
ALTER TABLE usage ADD COLUMN project_builds INTEGER NOT NULL DEFAULT 0;

-- One row per counted build (src/index.ts /projects/build), so a build that fails before it made
-- any files is given back ONCE (/projects/build/return), only by the account that started it, only
-- within BUILD_RETURN_SECONDS, and only into the month it was counted in. `id` is a random token
-- the app keeps with the project. Rows older than a week are dropped as new ones are written.
CREATE TABLE IF NOT EXISTS build_claims (
    id TEXT PRIMARY KEY,
    user TEXT NOT NULL,
    period TEXT NOT NULL,
    created INTEGER NOT NULL,
    returned_at INTEGER
);
CREATE INDEX IF NOT EXISTS build_claims_created ON build_claims(created);
