# Admin dashboard (admin.sponsorjobs.ai)

A private dashboard that shows how SponsorJobs is doing and lets the founder handle the few support
jobs that come up: revenue, users, AI and interview costs, the free AI limit, and the health of every
outside service. It lives in the same Cloudflare Worker as the broker (`worker/src/admin.ts`, with
`admin_ui.ts`, `admin_pages.ts`, `admin_data.ts`, `admin_actions.ts`) and only answers on
`admin.sponsorjobs.ai`. The look is ByeWind's free "Dashboard UI Kit" (SnowUI) from Figma
Community, CC BY 4.0, credited in the page footer. Every size, colour, radius, gap and type style
was read from the kit's own Figma file (its "Dashboard Overview" light and dark frames) through
Figma's plugin API and is listed at the top of `worker/src/admin_ui.ts`. Font: Inter (Google Fonts).
Icons: Phosphor, the kit's set (MIT, `worker/src/admin_icons.ts`). Where the kit shows a control we
have no use for (the theme switch, the favourites list, the "Today" range), it is left out rather
than shown as a button that does nothing.

How it must look (the kit's measurements, colours, blocks, wording and how to check against the
Figma file) is in `docs/admin-design.md`; read it before changing anything on screen.

**Cost: $0.** Cloudflare Access (Zero Trust) is free for up to 50 users, and the Worker route uses
the plan you already have.

## How it stays private (two locks)

1. **Cloudflare Access** stands in front of `admin.sponsorjobs.ai`. Before anyone sees the page,
   Cloudflare asks them to log in, and only your e-mail is allowed.
2. **The Worker checks again.** Access adds a signed token to every request it lets through. The
   Worker verifies that token itself (signature, the application's AUD tag, the team, the expiry)
   and answers **403 Forbidden** if anything is off, or if the two settings below are still empty.
   So the page is closed by default, and a mistake in the Access policy alone cannot open it.

The pages never show tokens, token hashes, sign-in code hashes, or a forwarded mail's code or link.
E-mails are masked (`ka***@gmail.com`) everywhere except one person's page after **Show full e-mail**,
and that reveal is written to the audit log. The application e-mail alias is masked the same way,
because it carries the person's name.

## What it shows

The layout is the kit's, item for item.

**Left sidebar**
- **Favorites / Recently.** Favorites are the pages you starred with the header's star; Recently
  is the last six pages you opened, with people shown masked.
- **Dashboards.** Overview; Revenue (Payments, Products, Checks); Usage & costs (Free AI, Top users,
  Sign-ups).
- **Pages.** Users (Overview, On a pass, Free, E-mail sign-in, Suspended); Health; Job list; Audit
  log; Alerts.

**Header**
- **Left:** the sidebar button (hide or show it), the star (favorite this page), the breadcrumb.
- **Search:** the search box finds a person by e-mail or id, and ⌘K focuses it.
- **Right:** the sun (switch light, dark or follow the Mac), the clock (Audit log), the bell
  (Alerts; a red dot when something is failing), the right-sidebar button.

These choices live in one cookie (`sj_admin`) and never touch the database.

**Right sidebar (every page)**
- **Notifications:** what needs you (AI key, feed, GitHub runs, free AI, Resend, disputes, Stripe
  mode, AI outage alerts, suspended accounts).
- **Activities:** sign-ups, e-mail sign-ins, paid checkouts, admin actions.
- **Contacts:** recent e-mail sign-ins, masked.

**The pages**
- **Overview**, the kit's frame block for block:
  - The **"Today" menu** sets the range for the four cards (Revenue, New Users, Sign-ins,
    Purchases), each compared with the range before it.
  - The **line chart** has the kit's tabs (Total Users, Revenue, AI Cost), drawn by month, this
    year against last year.
  - The **"Traffic by Website" list** is Top AI Users.
  - The **"Traffic by Device" bars** are this month's revenue, free and pass AI, Tavus, refunds and
    margin.
  - The **"Traffic by Location" donut** is users by plan.
  - The **"Marketing & SEO" bars** are free AI per day.
- **Users and a person:** as before, with the support actions.
- **Revenue:** net over 7, 30 and 90 days, payments with Stripe links, products, the
  Stripe-against-webhook check.
- **Usage & costs:** costs, cost per user with p95, the free AI chart and its limit control, top
  users, monthly totals, sign-ups per hashed network, e-mail domains.
- **Health:** each outside service.
- **Job list** (`/feed`, 2026-12-24): read from the feed's run history (`feed_run`, search database).
  Live jobs and sponsor jobs (change vs yesterday and 7 days ago), jobs in and out in the last 24
  hours, net change per day, share first seen in 7 days, last good publish with the last 5 runs,
  sources healthy, and progress to 500,000 with the date at the 7-day trend ("Not on track" when it
  does not grow). Charts: live jobs over 30 days (goal line, refused runs in red), jobs in vs out per
  day, jobs by source. Then each source's state, the recent runs with the guard's reason, and the
  latest GitHub `feed`, `grow-boards`, `tests` and `release` runs.
- **Publish anyway** (Job list page): type a reason and the Worker starts the feed workflow with
  `allow_drop` and that reason (it lands in the run history). Every try is in the audit log. It needs
  the Worker secret `GITHUB_TOKEN`: a fine-grained token on `KofiGilbert/sponsorjobs` with
  **Actions: Read and write** (`npx wrangler secret put GITHUB_TOKEN`). Without it, or once GitHub
  refuses that token, the button is off and the page says why.
- **Alerts:** the company AI key's state, when you were last alerted, and the test alert with its
  history.
- **Audit log:** every action.
- The overview numbers as JSON at `https://admin.sponsorjobs.ai/admin/api/stats`.

Stripe (last 400 days), the feed and GitHub are fetched at most every 5 to 10 minutes per Worker
instance, and a page still loads when any of them is down.

## Actions

Every action:
- is a form on the dashboard
- is accepted only from the dashboard itself (another site's form gets 403)
- needs a typed reason
- writes an audit row in the same database transaction as the change

| Action | Where | What it does |
|---|---|---|
| Give a pass | a person | Starts a Job Hunt or Season Pass now, or adds to an active one. No charge; not counted as a Stripe purchase. |
| Add live interviews | a person | 1 to 10 interviews (20 minutes each) as credit that never expires. |
| Suspend | a person | Type `SUSPEND`. The account's tokens stop working, so the app is signed out everywhere and cannot use AI, until restored. Nothing is deleted. |
| Restore | a person | The same tokens work again. |
| Show full e-mail | a person | Shows the full e-mail and alias once, and logs it. |
| Free AI limit | Usage & costs | Set a daily token limit, go back to the deploy's `FREE_POOL_DAILY_TOKENS`, or pause the free AI (type `PAUSE`). Takes effect on the next request with no deploy; pass holders are never affected. |
| Send test alert | Alerts | One test alert on the dashboard (Notifications and Recent Alerts), logged. |

A suspended anonymous account can register a new anonymous one. Suspension is meant for e-mail
accounts and obvious abuse. The free AI limit and the per-network sign-up limit are what stop
scripts.

## Deploying a change that adds tables

Migration `0011_admin_actions.sql` adds `admin_actions`, `admin_settings` and
`accounts.suspended_at`, and the Worker reads them on every request. **Apply the migration BEFORE
deploying the code**, or every AI request and every sign-in fails until it is applied:

```
cd ~/sponsorjobs/worker
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

## Setup, step by step

Do these in order. You need the Cloudflare account that holds `sponsorjobs.ai` (BlackOrigin).

### 1. The address (already done in the code)

`worker/wrangler.jsonc` now has a second route:

```jsonc
"routes": [
  { "pattern": "api.sponsorjobs.ai", "custom_domain": true },
  { "pattern": "admin.sponsorjobs.ai", "custom_domain": true }
],
```

You do not need to touch DNS. When you deploy (step 4), Cloudflare creates `admin.sponsorjobs.ai`
for the Worker by itself.

### 2. Create the Cloudflare Access application

1. Go to <https://one.dash.cloudflare.com> and pick the BlackOrigin account.
   - If it is your first time, Cloudflare asks you to choose a **team name** (for example
     `sponsorjobs`) and the **Free** plan. Choose Free; it asks for a card but charges $0.
2. In the left menu click **Access** → **Applications** → **Add an application** → **Self-hosted**.
3. Fill in:
   - **Application name:** `SponsorJobs admin`
   - **Session duration:** `24 hours` (how often you log in again)
   - **Public hostname:** subdomain `admin`, domain `sponsorjobs.ai`, path empty.
4. **Policies** → **Add a policy**:
   - **Policy name:** `Only Kofi`
   - **Action:** `Allow`
   - **Include** → selector **Emails** → value: your own e-mail address.
   - Add nothing else. Save the policy.
5. **Login methods:** keep **One-time PIN** ticked. That is the simplest: Cloudflare e-mails you a
   code each time you log in. (Optional: to use "Sign in with Google" instead, first add Google
   under **Settings** → **Authentication** → **Login methods** → **Add new** → **Google** and follow
   Cloudflare's instructions, then tick it here.)
6. Click through to **Save** / **Add application**.

### 3. Copy the two values into the Worker settings

You need two things from the Cloudflare dashboard:

- **Team domain:** **Settings** → **Custom pages** (or **Settings** → **General**) shows
  `<your-team>.cloudflareaccess.com`. You only need the `<your-team>` part (the full
  `xxx.cloudflareaccess.com` also works).
- **AUD tag:** **Access** → **Applications** → `SponsorJobs admin` → **Configure** →
  **Overview** (or **Basic information**) → **Application Audience (AUD) Tag**. Click the copy icon.
  It is a long string of letters and numbers.

Neither is a secret, so they go in the settings file. Open `worker/wrangler.jsonc`, find these lines
near the bottom and fill them in:

```jsonc
"ACCESS_TEAM_DOMAIN": "your-team",
"ACCESS_AUD": "paste-the-aud-tag-here"
```

The extra lock, the e-mails allowed in even if the Access policy is loosened, is a secret so your
address never sits in this public file: `npx wrangler secret put ADMIN_EMAILS` and type
`you@example.com` (comma-separated for more than one). Without it the dashboard stays closed.

Save the file. (Settings typed into the Cloudflare dashboard are overwritten by the next deploy, so
keep them in this file.)

### 4. Update the database, then deploy

From the `worker` folder, in your own terminal:

```bash
cd worker
npx wrangler d1 migrations apply DB --remote   # FIRST: adds the new date columns and counters
npx wrangler deploy                            # THEN: the new code, and admin.sponsorjobs.ai
```

The order matters: the new code writes to the new columns, so the database must have them before
the code goes live. Type `y` if wrangler asks to confirm the migration.

### 5. Check it

1. Open <https://admin.sponsorjobs.ai> in a private window. Cloudflare's login page should appear.
   Enter your e-mail, then the code it sends you. The dashboard opens.
2. Try with any other e-mail: Cloudflare should refuse to send a code (or show "access denied").
3. If you see a plain **Forbidden** after logging in, the Worker refused the token: check that
   `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.jsonc` match step 3 exactly (and
   `ADMIN_EMAILS`, if set, has your e-mail), then deploy again.
4. `https://api.sponsorjobs.ai/health` should still answer as before. The app is not affected.

## When the company AI key fails (`worker/src/outage.ts`)

On 2026-11-01 the company Anthropic organization ran out of credits: every model call failed, the
app told people "this one needs you", and nobody was told. Now:

- The broker classifies each failed model call. No credit, billing, a disabled organization or an
  invalid key is **ours** ("company"); a rate limit, an overload or a 5xx is **transient**. The app
  gets `503 {"error": "ai_unavailable", "reason": "company" | "transient", "retry_after"?: n}`, never
  Anthropic's words. People see "SponsorJobs' AI is temporarily unavailable. Your pass and packages
  are not affected." with no upgrade button; the person's own limits (packages, pass, token cap) keep
  their usual messages. A transient answer is retried by the app a few times before it says "busy".
- On the first company failure the dashboard gets ONE alert (a `system` row in `admin_actions`,
  action `ai_outage`) with the cause and the billing link
  (`https://console.anthropic.com/settings/billing`), and one `ai_recovered` row when a call goes
  through again. While it lasts, Notifications shows the live outage; for a day after, it shows that
  the key failed and works again. The Alerts page lists the last 7 days. Every outage is also in the
  Worker log (`npx wrangler tail`). Nothing is sent outside the dashboard, and nothing needs setting up.
- **Check it works:** press **Send test alert** on the Alerts page. It writes one test alert, which
  shows under Notifications for ten minutes and in the Recent Alerts list.
- Apply the migration before deploying: `npx wrangler d1 migrations apply DB --remote`, then
  `npx wrangler deploy` (both from the `worker` folder).

## When the job feed goes wrong (`worker/src/feed_health.ts`)

The feed workflow writes one row per run to `feed_run` in the search database (`SEARCH_DB`), also for
refused and failed runs. Every hour the Worker reads it and opens ONE incident when the last run was
refused or failed, no list was published for 8 hours, a source was held from the list, or the list
shrank two runs in a row. The incident shows at the top of Overview and under Notifications, is
logged on the Alerts page, and is e-mailed once to `FEED_ALERT_TO` (or the first `ADMIN_EMAILS`
address) inside the daily e-mail limit. It clears by itself after a good publish.

- Apply both migrations before deploying: `npx wrangler d1 migrations apply DB --remote` (adds
  `feed_alert`) and `npx wrangler d1 migrations apply SEARCH_DB --remote` (adds `feed_run`), then
  `npx wrangler deploy` (all from the `worker` folder).

## Changing things later

- Different cost rates or the Resend thresholds: constants at the top of `worker/src/admin.ts`.
- Another admin: add their e-mail to the Access policy **and** to `ADMIN_EMAILS` (comma-separated).
