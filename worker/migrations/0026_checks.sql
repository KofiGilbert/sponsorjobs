-- Apply runs (src/botauth.ts): /agent/sign signs only inside a run the account opened with
-- /agent/run. The run id is stored hashed; a row lives 4 hours and is swept on the next insert.
CREATE TABLE IF NOT EXISTS agent_runs (
    run_hash TEXT PRIMARY KEY,
    user TEXT NOT NULL,
    site TEXT NOT NULL,
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_runs_expires ON agent_runs(expires);
