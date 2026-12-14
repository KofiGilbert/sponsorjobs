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

-- E-mail sign-in codes, one per address AND client network (src/signin.ts): a request from one
-- network never replaces another network's live code. `net` is a sha256 of the network. Replaces
-- email_codes, which the Worker no longer reads (codes live 10 minutes).
CREATE TABLE IF NOT EXISTS signin_codes (
    email TEXT NOT NULL,
    net TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    PRIMARY KEY (email, net)
);
CREATE INDEX IF NOT EXISTS signin_codes_expires ON signin_codes(expires);

-- Inbound mail (src/mail.ts): whether Email Routing confirmed the sender ("pass") or nothing did
-- ("none"). Mail the sender's own domain refuses is not taken in at all. '' = kept before this.
ALTER TABLE mail_messages ADD COLUMN sender_check TEXT NOT NULL DEFAULT '';
ALTER TABLE mail_events ADD COLUMN sender_check TEXT NOT NULL DEFAULT '';

-- What a payment bought (src/refunds.ts): a pass, an interview pack or a renewing plan's period,
-- by its Stripe PaymentIntent, so a refund or a dispute takes it back as far as unspent.
-- taken_ppm: the share taken back for good (millionths); dispute_ppm: the share an open dispute holds.
CREATE TABLE IF NOT EXISTS paid_grants (
    payment_intent TEXT PRIMARY KEY,
    user TEXT NOT NULL,
    kind TEXT NOT NULL,               -- "pass" | "pack" | "period"
    plan TEXT NOT NULL DEFAULT '',
    seconds INTEGER NOT NULL DEFAULT 0,
    packages INTEGER NOT NULL DEFAULT 0,
    days INTEGER NOT NULL DEFAULT 0,
    period_end INTEGER NOT NULL DEFAULT 0,
    taken_ppm INTEGER NOT NULL DEFAULT 0,
    dispute_ppm INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL
);
