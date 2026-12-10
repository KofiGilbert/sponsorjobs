// The bindings and settings the Worker runs with. Plain `vars` come from wrangler.jsonc (always
// strings); ANTHROPIC_API_KEY is a secret set with `wrangler secret put` and never committed.
export interface Env {
  DB: D1Database;
  ANTHROPIC_API_KEY?: string;
  REGISTER_PER_IP_PER_DAY?: string;
  // "1" turns the desktop app's assistant (the Orb) off everywhere: the remote switch, read from /health.
  ORB_OFF?: string;
  FREE_POOL_DAILY_TOKENS?: string;
  TAILOR_FREE_MODEL?: string;
  TAILOR_PASS_MODEL?: string;
  // "1" lets an X-Tailor-User header stand in for a bearer token. Local dev only: in production
  // anyone could type any user id into that header and spend someone else's plan.
  DEV_HEADER_AUTH?: string;
  // Live interviews on the company Tavus account. The key is a secret (`wrangler secret put
  // TAVUS_API_KEY`); without it the avatar routes answer "not configured", as before.
  TAVUS_API_KEY?: string;
  TAVUS_FACE_ID?: string;   // the interviewer's face; defaults to the stock one the app uses
  TAVUS_PAL_ID?: string;    // optional: a PAL created once on the company account
  // Stripe billing (renewing plans, extra-interview packs, the retired passes), the same names
  // backend/server.py reads. All set with `wrangler secret put`. Without a secret key AND at least
  // one plan or pass price, every /billing/* route answers "billing is not configured".
  STRIPE_SECRET_KEY?: string;       // live key (sk_live_...); wins over the test key
  STRIPE_TEST_SECRET_KEY?: string;  // sandbox key (sk_test_...), used only when no live key is set
  STRIPE_TEST_ACCOUNTS?: string;   // test mode only: account ids allowed to see billing (comma-separated)
  STRIPE_WEBHOOK_SECRET?: string;   // whsec_...: proves a /billing/webhook call came from Stripe
  STRIPE_PORTAL_CONFIG?: string;    // bpc_...: the billing portal settings scripts/stripe_setup.py made
  // The renewing plans: recurring price ids. An unset one is simply not offered. Only the monthly
  // two are sold (2026-11-25); the every-3-months ids matter only for a subscription already on one.
  STRIPE_PRICE_STUDENT_MONTHLY?: string;     // $29 every month
  STRIPE_PRICE_STUDENT_QUARTERLY?: string;   // $69 every 3 months (not sold unless SELL_QUARTERLY=1)
  STRIPE_PRICE_STANDARD_MONTHLY?: string;    // $49 every month
  STRIPE_PRICE_STANDARD_QUARTERLY?: string;  // $119 every 3 months (not sold unless SELL_QUARTERLY=1)
  STRIPE_PRICE_PRO_MONTHLY?: string;         // $119 every month (Pro, 2026-12-09; never student-priced)
  // Credit (pay as you go, 2026-12-09): one-time price ids. An unset one is simply not offered.
  STRIPE_PRICE_CREDIT_15?: string;           // $15 of credit
  STRIPE_PRICE_CREDIT_30?: string;           // $30 of credit
  STRIPE_PRICE_CREDIT_60?: string;           // $60 of credit
  // What is on sale (src/metering.ts). Plain vars, both off unless "1". Off stops new sales only.
  SELL_QUARTERLY?: string;          // "1" sells the every-3-months plans again
  SELL_PASSES?: string;             // "1" sells the retired one-time passes again
  // The retired one-time passes: never sold unless SELL_PASSES=1. Anyone who bought a pass keeps it
  // until it ends.
  STRIPE_PRICE_PASS30?: string;     // price_... ids; an unset one is simply not offered
  STRIPE_PRICE_PASS90?: string;
  STRIPE_PRICE_PACK_1?: string;     // retired 2026-12-09 (credit replaced the packs): read but never offered
  STRIPE_PRICE_PACK_3?: string;     // retired 2026-12-09: read but never offered
  STRIPE_PRICE_PACK_5?: string;     // retired 2026-11-25: read but never offered
  // Where Stripe sends the person back after paying (+ "/?checkout=success|cancel"). Defaults to
  // the desktop app's local address, as in backend/server.py.
  TAILOR_APP_URL?: string;
  CHECKOUT_RETURN_URL?: string;
  APP_CALLBACK_PORTS?: string;      // the engine's loopback ports, comma-separated (default 57000,57010,57100)
  // Passwordless sign-in (src/signin.ts). E-mail codes are sent through Resend when its key is set
  // (a secret), or through Cloudflare Email Service when an EMAIL send_email binding exists; with
  // neither, /account/email/* answers "email sign-in is not configured".
  RESEND_API_KEY?: string;
  EMAIL?: import("./mailer").SendEmailBinding;
  EMAIL_FROM?: string;              // default "SponsorJobs <no-reply@sponsorjobs.ai>"
  // Inbound mail limits (src/mail.ts). Optional plain vars; the defaults are in mail.ts mailLimits.
  MAIL_DAILY_SEND_LIMIT?: string;   // e-mails the provider sends a day (Resend free: 100)
  MAIL_SIGNIN_RESERVE?: string;     // of those, kept for sign-in, trial and billing mail
  MAIL_FORWARDS_PER_ALIAS_PER_DAY?: string;
  MAIL_INBOUND_PER_ALIAS_PER_DAY?: string;
  MAIL_INBOUND_PER_DAY?: string;
  MAIL_STORED_PER_ALIAS?: string;
  MAIL_STORED_BYTES_PER_ALIAS?: string;
  MAIL_STORED_BYTES_TOTAL?: string;
  // "Continue with Google": both secrets, or /account/google/* answers "not configured".
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Optional: the callback registered with Google. Defaults to <this host>/account/google/callback.
  GOOGLE_REDIRECT_URI?: string;
  // The apply agent's request-signing key (src/botauth.ts, docs/signed-agent.md): an Ed25519
  // private key's 32-byte seed, base64url, set with `wrangler secret put`. Without it /agent/sign
  // and the key directory answer 503 not_configured and the agent's requests go out unsigned.
  AGENT_SIGNING_KEY?: string;
  // Daily caps on /agent/sign (src/botauth.ts); plain vars, each optional with a default.
  SIGNS_PER_ACCOUNT_PER_DAY?: string;   // default 3000
  SIGNS_PER_IP_PER_DAY?: string;        // default 10000
  SIGN_SITES_PER_DAY?: string;          // distinct application sites per account, default 60
  // The official SponsorJobs Telegram bot (src/telegram.ts, docs/notify.md). All three are secrets
  // set by scripts/telegram-setup.sh; until ALL are set every /notify/telegram/* route and the
  // webhook answer 503 telegram_not_configured.
  TELEGRAM_BOT_TOKEN?: string;      // from @BotFather
  TELEGRAM_BOT_USERNAME?: string;   // e.g. "SponsorJobsBot" (a leading @ is fine)
  TELEGRAM_WEBHOOK_SECRET?: string; // proves a /telegram/webhook call came from Telegram
  // Where the owner is told the company AI key has stopped working (src/outage.ts): the owner's
  // Telegram chat id with the official bot (a secret: `wrangler secret put OWNER_TELEGRAM_CHAT_ID`).
  // Without it, the first ADMIN_EMAILS address's linked chat is used; with neither, only the log.
  OWNER_TELEGRAM_CHAT_ID?: string;
  // "Connect GitHub" through the SponsorJobs GitHub App (src/github.ts, docs/github-app.md). The
  // Client ID and the App's URL name (slug) are plain vars; the client secret is a secret
  // (`wrangler secret put GITHUB_APP_CLIENT_SECRET`). Until all three are set every /github/*
  // route answers 503 not_configured and the desktop app keeps its fallback.
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  GITHUB_APP_SLUG?: string;         // github.com/apps/<slug>
  // Optional: the callback registered on the App. Defaults to <this host>/github/callback.
  GITHUB_APP_REDIRECT_URI?: string;
  // The founder's admin dashboard (src/admin.ts, docs/admin-dashboard.md). Plain vars. Without both
  // ACCESS_* values every request to the admin host answers 403.
  ACCESS_TEAM_DOMAIN?: string;      // the Cloudflare Zero Trust team, e.g. "sponsorjobs" (.cloudflareaccess.com)
  ACCESS_AUD?: string;              // the Access application's Audience (AUD) tag
  ADMIN_EMAILS?: string;            // optional extra lock: comma-separated e-mails allowed in
  ADMIN_HOST?: string;              // default "admin.sponsorjobs.ai"
  // Job search (src/search.ts, docs/server-search-plan.md). ALL optional: until the search database
  // is created and bound (the commented block in wrangler.jsonc), /v1/jobs/* answers 503 no_index
  // and nothing else changes. The index lives in its OWN D1 database (migrations-search/): a D1
  // database runs one query at a time, and search must not queue behind billing and sign-ins.
  // The rate limiters are `ratelimits` bindings. The cursor secret is optional (`wrangler secret
  // put SEARCH_CURSOR_SECRET`): without it cursors are signed with a public key. The two daily
  // limits keep search inside its share of the free plan (defaults in search.ts; "0" = no limit).
  // Both /v1/jobs/* routes need a valid account token (src/installauth.ts); the account limiter is
  // keyed on the account id.
  SEARCH_DB?: D1Database;
  SEARCH_ACCOUNT_LIMITER?: RateLimit;
  SEARCH_IP_LIMITER?: RateLimit;
  SEARCH_CURSOR_SECRET?: string;
  SEARCH_DAILY_ROWS_READ?: string;
  SEARCH_DAILY_REQUESTS?: string;
  // The locked job list (src/feed.ts, docs/feed.md "The locked route"): GET /v1/feed/<file> for
  // installs with a valid account token, streamed from the feed bucket through this binding (the
  // existing sponsorjobs-feed bucket, wrangler.jsonc "r2_buckets"; no secret). Without the binding
  // every file answers 503 feed_not_configured.
  FEED_BUCKET?: R2Bucket;
  FEED_R2_PREFIX?: string;              // key prefix in the bucket; default "feed" (the workflow's R2_PREFIX)
  FEED_ACCOUNT_LIMITER?: RateLimit;     // Workers rate limits (wrangler.jsonc "ratelimits")
  FEED_IP_LIMITER?: RateLimit;
  // The free trial (src/trial.ts): description shards a PREVIEW account (no trial running, no plan)
  // may read a day; default 30. Plain var.
  PREVIEW_JD_PER_DAY?: string;
}

/** A numeric var with a fallback, so a missing or mistyped value never turns into NaN limits. */
export function intVar(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
}
