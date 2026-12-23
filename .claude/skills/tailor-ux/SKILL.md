---
name: tailor-ux
description: The UI/UX design system, principles, and hard rules for SponsorJobs (this resume app). Invoke BEFORE any visual/UX work in ui/ — new screens, redesigns, copy, layout, or CSS. Keep it updated as decisions are made.
---

# SponsorJobs UI/UX

This is the living design language for SponsorJobs. Read it before touching anything the
user sees. When a UI decision is made or a mistake is corrected, **append it here** so
the next change stays consistent. This file is the source of truth over habit.

## 1. Aesthetic DNA (the one-line brief)

**Dark, minimal, almost no colour, generous space, few words.** The reference point is
Cursor: a calm near-black canvas where content sits in quiet framed cards and the eye is
never fought for. The user has said this repeatedly. When in doubt, remove.

- **Colour is rationed.** Neutral greys on near-black. The one accent (a near-white pill
  on dark, `--accent` / `--accent-ink`) is spent in *one* place per screen: the single
  primary action, or one "Recommended" badge. Never two competing pops.
- **Type carries hierarchy, not colour.** Size and weight separate levels. Titles
  `~22-26px/650`, body `~13-14px`, muted meta `~11.5-12.5px`.
- **Space does the grouping.** Related things sit in a card; unrelated things get air.

## 2. Copy rules (hard)

- **A title is never broken onto two lines when it can fit on one** (owner, 2026-11-25: "you know I
  don't like it when we break text into 2"). No `text-wrap: balance` and no narrow max line length
  on headings or titles. Size the title to fit one line (step the size down to a sensible minimum)
  and let it wrap only when it truly cannot fit at that minimum. If a title is long because it
  joins two things ("Role at Company"), split it into a title and a quiet second line instead.
  The one exception is a long interview QUESTION, which is meant to sit on two or three balanced
  lines. On the interview stage `r1FitTitles` does this for every `.r1-h`.

- **No em or en dashes in any user-facing text.** They read as AI-written. Enforced by
  `tests/test_no_dashes.py` (scans index.html, app.js, copy modules, and mdash/ndash
  entities). Use `&rarr;` for arrows, a comma or full stop otherwise. Hyphens are fine.
- **"Resume", never "CV"** in English UI. Code internals (cv ids, routes, i18n keys) stay
  as-is; non-English locales keep their native term.
- **One line, not a paragraph.** Users scan. If a sentence explains what the screen
  obviously is ("A one-way recorded screen where you answer on camera..."), cut it.
- **Do not narrate the obvious.** Redundant labels ("Recorded Interview" written three
  times across a stepper, a header, and a title) are clutter. Say a thing once.
- **A control says what it does.** Button = the verb ("Start interview", "Get started"),
  and the result confirms in the same words.

## 3. Layout system

- **One centered column, 1040px.** `.page-head` is `max-width:1040px; margin:0 auto`.
  Every view's content must share that column so headings and content left-align. When a
  panel needs a narrower inner width (e.g. a 720px recording grid), keep the OUTER
  container at the centered 1040 and cap the INNER content, so the left edge still matches
  the page title at every viewport width. (Left-aligning a narrower panel instead only
  *looks* aligned at the current window size and drifts when resized. This bit us once.)
- **Cards are the unit of grouping.** Surface bg, 1px border, `--r-lg` (14px) radius,
  ~28-32px padding: `background:var(--surface); border:1px solid var(--border);
  border-radius:var(--r-lg); padding:30px 32px`. A bare form floating on the page
  background reads as broken next to the carded landing. Frame it.
- **Progressive disclosure.** Show the one decision this step needs; defer the rest to the
  step that needs it. Don't front-load every option on the first screen.

## 4. Domain fidelity (training screens must feel like the real thing)

When a screen simulates a real product the user is practicing for (a one-way recorded
video interview, a live interview, an ATS form), **mirror that product's real UX flow** so
using ours builds muscle memory for the real one. Study the real flow (web research / the
product's own help center) before designing.

**Interview prep has exactly two rounds and two entry paths (approved 2026-10-02).** The
landing offers "Full mock interview" (Recommended: Round 1, then Round 2) plus "Round 1 only" and
"Round 2 only"; each opens its setup page (role, JD, optional resume) first (2026-10). The progress
tracker reads "Round 1 / Round 2". There is no local voice-only fallback round and no text
practice or typed mock; those were removed.

**Round 1 reference flow, a HireVue-style one-way recorded interview.** Never use the name in
a feature name, icon or heading; the only mention is the one-line disclaimer on the landing
("Practice for a HireVue-style one-way video interview. Not affiliated with HireVue, Inc.").
Our Round 1 tracks the real candidate flow screen by screen:
1. **Intro** (ONE screen, the old welcome and "Before you begin" merged; the real product also
   opens on a single page that walks through the interview's requirements). Four parts, parted by
   whitespace and hairlines: WHO (the label "ROUND 1 · RECORDED INTERVIEW", the company mark, the
   role as a ONE-LINE title, the company as a quiet line under it); THE FACTS as a stat row, never a
   sentence ("5 / questions", "~20 min / in total", "30 sec / to prepare", "2 min / to answer": a
   large tabular number over a small label, from `GET /api/screens/config`, never typed into the
   copy; two by two when narrow), with "1 retake per question" as one quiet line; THE SETTING ("Need extra time?" in its own row with a checkbox at the
   right end; a checkbox, not a switch, because it applies on Get started); THE ACTION ("Get
   started", left aligned, the last thing in the card). The disclaimer sits under the card. Exit (in
   the bar) is the way out: no Back, no "Not now".
2. (merged into 1.)
3. **Device check**: left "SET UP", the one-line heading, a Camera menu and a Microphone menu (real
   devices, switched live, remembered); right "CAMERA PREVIEW", the strip with the two tips ("Light
   in front of you. Somewhere quiet.") and the action ("Try a practice question"), the video, the
   microphone level under it. A good connection says nothing.
4. **Practice**: unlimited practice questions in the exact real format, unscored, never saved. The
   take can be played back to check picture and sound, then "Another practice question" or "Start
   the interview".
5. **Each question**: left the label ("QUESTION 2 OF 5" or "PRACTICE QUESTION · NOT SAVED"), the
   question right under it, one hint line during prep, "Settings" at the bottom; right "YOUR
   RESPONSE" with the "Not recording" / red-dot "Recording" pill at the end of its line, then the
   strip ("Prep time 0:27" or "Response time 1:57", a draining bar, "Start recording" or "Done
   answering"), the video, the microphone level. Auto-start when prep ends, a 3-2-1 overlay,
   auto-submit at time-out, "Retake (1 left)" once per question, then "Next question". No back button.
6. **All done** with a spinner while answers save, transcribe (on this computer) and score, then
   straight to the report. **Never ask the person to type or paste their answers** (owner,
   2026-11-25: they could paste an AI answer, and it teaches nothing about thinking on your feet).
   An answer that could not be heard is scored as not answered and the report says "We couldn't
   hear this answer." with the tip "Check your microphone in Settings next time." If speech to
   text is not ready at all, this screen says so in one line and offers "Try transcribing again",
   never a text box. The intro shows the one-time speech model download as one quiet line
   ("Getting the speech model ready, 140 MB, one time.") and says nothing once it is ready.
7. **Report**: score/100, passed at 70, why, do this next, competency bars, per-answer feedback
   with fillers and hedges highlighted, "See a stronger version" (not on an unheard answer), .docx,
   delete recordings, and the API's `disclaimer`.
Screens 1 to 6 are **one stage** (`.r1-stage`, tokens `--r1-*`): a very light page with ONE
composed card on it (white card in the light theme, the app's dark surfaces in the dark theme), laid
out like the real product's recording screen. We take the layout and the hierarchy, never the
brand: the app's own fonts and neutral palette, red only while recording. Rules (2026-11-25, pinned
by `tests/test_interview_stage.py`):
- **Focus mode.** While a stage is on screen the side menu, page title, round tracker, footer line
  and the closed panel rail are hidden (pure CSS `:has(.r1-stage)`, so nothing can leave it stuck).
  A slim bar holds only Exit, which asks before a recording or saved answers are left; Escape asks
  too and never ends a recording.
- **A composed card, not things floating.** The card sits in the upper middle and follows the
  window (width from the height too, so it always fits whole); its type and video scale with it
  through container units. Two columns, about 40/60, that START ON ONE LINE, each under a small
  uppercase tracked label with a hairline. Below 820px wide the columns stack.
- **Controls attached to the video.** One rounded frame holds the strip (clock, progress bar, the
  action at its right end) and the video; the microphone level is directly under it, the same
  width. The action is in the same spot on every step. Nothing sits on its own below the video.
- **The question is calm.** About 22 to 26px at a normal window, weight 500, line height about 1.36,
  about 38 characters a line, `text-wrap: balance`, top aligned right under its label. Only a very
  long question steps down (`SJStage.questionTier`, `.r1-q[data-size]`); never truncated. A big
  bold question centred in an empty pane was the rejected look.
- **One place per thing.** The status pill and the clock never move between states; one clock.
- **Every text earns its place.** Say a thing once, one short hint line or none, a status only
  when there is a problem, sentence case, inline SVG icons (no emoji).
- **Device choice.** `ui/static/interview_stage.js` holds the rules (default first, pseudo devices
  folded, one device shown as plain text, exact device ids, fallback to the default with one quiet
  line, "No sound from this microphone..." after five quiet seconds on the check). Settings is
  locked while recording.

**Round 2 is one live interview with the Tavus interviewer (20 minutes)** on the SAME stage as
Round 1 (2026-11-25): focus mode, `r1Stage`, the `r1-*` card, labels, buttons and device menus,
drawn into `#liveStage`. No second design system. The steps:
1. **Intro** (Round 1's intro card): "ROUND 2 · LIVE INTERVIEW", the company mark, the role on ONE
   line, the company on a quiet line; a stat row from `GET /api/interview/round2/config` ("20 min /
   live, on video", "4 to 6 / questions, with follow-ups", "1 / scored report"); "N live interviews
   left" as one quiet line; no data-handling points (2026-12-08: the privacy policy is the only place
   that describes data handling). One primary, "Get started".
2. **No live interview left**: the same card; the action area is one line and ONE primary. No plan
   cards and no prices on this screen, ever (owner, 2026-11-25): prices live in ONE place, the
   plans panel. No plan: "Live interviews are part of every plan." + "See plans" (opens the plans
   panel) + a quiet "Not now". Used up: "You've used this period's live interviews. They refill on
   <date>." + "Buy more interviews" (the same panel, which sells the packs) when packs are on sale.
   Unreachable: "Check again" + "Not now". The panel closing, or the window regaining focus,
   checks again.
3. **Device check**: Round 1's card (`r1CheckBody`), "Join interview" where Round 1 has its
   practice question. The camera and microphone remembered from either round (`sj.r1.cam/mic`)
   open first, and the ones chosen here are handed to the call (`videoSource`/`audioSource`). No
   camera: one line "No camera found. You can still join with your voice.", the preview shows the
   crossed camera, and the call joins voice only with no camera control.
4. **The call**: the bar keeps Exit and centres a "● Live interview 19:32" pill (time left); the
   interviewer fills one 16:9 tile sized to the window; you are a small self view in its bottom
   right corner (the one-to-one view of Google Meet and Zoom; HireVue's stacked tiles suit its
   narrow widget, not a landscape window); a thin green outline marks whoever is speaking (from
   the interviewer's own speaking events); one row of round icon buttons under the video:
   microphone, camera, settings (the device menus, switched on the call and remembered), and a red
   end button that asks first ("End the interview now?"). Exit and Escape ask too; Escape never
   ends it. No question text: the engine does not know which question is being asked.
5. **All done** on the same card ("Scoring your interview. This takes a minute."), then Round 1's
   report layout. No typing anywhere. Nothing said: "The call closed before your interview began"
   with "Join again".
It is PAID ONLY (2026-10-14): a plan or a prepaid pack, on the company Tavus key held by the
broker; there is no own-key box anywhere. In the full mock, a pass on Round 1 shows "Start Round 2"
under the report, and the Round 2 intro says what a live interview needs. "Round 2 only" calls
cvi/start with `skip_screen: true`.
Sources: hirevue.com/candidates, HireVue Candidate Help Center (Zendesk), platform.tavus.io.

## 5. Verification workflow (how to prove a UI change, not guess)

- **Measure geometry over CDP; do not trust screenshots for alignment.** Connect to the
  Electron page target on `127.0.0.1:9223` (`suppress_origin=True`), and read
  `getBoundingClientRect()` via `Runtime.evaluate`. Pin a fixed viewport with
  `Emulation.setDeviceMetricsOverride` (e.g. 1200x900) so numbers are reproducible. A
  faint overflow once looked fine in a screenshot and shipped broken twice (#137/#138).
- **Hard-reload to pick up edits.** `Page.reload {ignoreCache:true}`. app.js/styles.css
  serve fresh, **but editing `index.html` requires an engine restart** (Jinja caches it).
- **Capture console + exceptions.** Enable `Runtime`, watch `exceptionThrown`. A silent
  null-ref (`$("#removedEl").hidden = ...`) can leave a screen blank with no visible error.
- **Selectors over CDP**: use unquoted attribute selectors like `[data-nav=prep]` to dodge
  shell/JSON/JS quote-escaping. `Page.captureScreenshot` has wedged in this env; prefer
  DOM eval.
- Run `node -c ui/static/app.js` and the relevant pytest (`test_no_dashes`,
  `test_interview_prep`) before committing.

## 6. Decision log (append here as we go)

- 2026-08: Interview prep landing is memory-first: a "Full mock" guided card (Recommended)
  over two à-la-carte tiles (Recorded / Live), seeded from built resumes. Minimal, no form.
- 2026-08: Recorded Interview rebuilt to the HireVue flow (§4): minimal welcome → equipment
  check (camera preview + mic meter + mode choice) → warm-up → questions. The old
  intro dumped an explanation, fact chips, and the mode picker onto the welcome; all cut.
- 2026-08: Resume *variant labels* (", A: experience-first") must be stripped from
  role titles shown in the interview UI (`prepRole()` in app.js). They are internal.
- 2026-08: Interview prep entry is two steps (progressive disclosure): step 1 picks the
  role (it shapes the whole mock), step 2 reveals the format choices with the role
  confirmed + a Change link back. A prerequisite decision comes before the choices it
  governs. Most recent resume pre-selected so step 1 is one click in the common case.
- 2026-08: Serve local assets `no-store` (SEND_FILE_MAX_AGE_DEFAULT=0 + after_request) or the
  Electron shell caches stale app.js/styles.css and UI changes only show after a forced reload.
- 2026-08 (supersedes the picker): prep step 1 is a PLAIN MANUAL form by preference: type the
  role, paste the JD, attach the CV, Continue (role + JD required, CV optional). The earlier
  memory-first resume dropdown / select-or-create control was removed. Lesson: the researched
  "best" pattern still lost to what the owner wanted; propose, but let preference decide.
- 2026-10: Jobs board notices are one muted line in the `.feed-note` family, dismissible with a
  quiet x, never a modal (`showBoardNotice` in app.js; the H-1B data vintage after a refresh uses it).
  Only a real failure takes `--flag`; "USCIS never published this year" is a note, not an error.
  Aggregator credit ("via Remotive") is a muted fact on the card and a follow link in the detail,
  because the card is a `<button>` and a nested link would be invalid markup.
- 2026-10-02: Interview prep converged to two rounds, two paths (§4). Round 1 rebuilt to the
  HireVue-style candidate flow with a LIGHT, white stage for the device check through "All done"
  (the owner chose light over the app theme there), an "I need extra time" checkbox instead of
  Realistic/Relaxed, unlimited unsaved practice questions, one retake per question, no back
  button. Round 2 is Tavus only, on the person's own free key, with a Settings block and a gate
  screen; the local voice-only fallback round, the text practice and typed mock modes, and the
  heartbeat-metered broker minutes were removed. Every new string carries a locale key in all
  five locales (`T(key, fallback)` in app.js, `data-i18n` in index.html).
- 2026-12-11: Telegram was removed from the app (the Notifications tab, the Telegram rows on
  Auto-apply and Connections, the QR code). The Telegram entries below are history.
- 2026-10-02: Telegram moved out of Connections into its own Settings tab, "Notifications": one
  "Connect Telegram" action (official bot: t.me link button plus a client-side QR from
  `ui/static/qr.js`, no CDN; own-bot setup only as the fallback, in three numbered steps), then
  switches for "New job matches" / "Application updates", a 1/3/5 segmented cap, and quiet-hour
  selects. Telegram buttons are honest: "Apply for me" only on the verified auto allowlist with
  autonomous submission on, otherwise "Tailor and queue" with "you click submit" said in the message.
- 2026-10-02: Telegram CV review is preview first. After a tailoring the chat started, the bot sends
  a picture of page 1 with the contact line under a solid bar (name visible; Settings, Notifications,
  "Show my contact details in Telegram previews", default off), a caption that says what changed
  ("Tailored for {Role} at {Company}: 2 bullets reworded, summary updated. Added the job's terms:
  PnL, ETL. Missing: Kafka."), and Show changes / Send PDF / Edit / Looks good. Media always goes
  with protect_content, and the first Send PDF says plainly that bot chats live on Telegram's
  servers and can only be deleted by the bot within 48 hours. Grounding: bot chats are cloud
  chats, not end to end encrypted.
- 2026-10-02: Chat edits are scoped and verifiable (InkSync UIST 2024: scoped inline edits plus
  flagging new information; Vasconcelos CSCW 2023: make AI output verifiable; FineEdit 2025: LLMs
  over-edit). Every part of the page has a stable id (S, E1.2, E1.title, P3.1, ED1.degree, K2),
  "Show changes" lists them with Before / After, an edit touches only the named ids (anything
  else changing rejects it), new skills or figures are flagged as "Check:" lines, and every edit
  comes back as a preview with Accept / Undo; nothing is saved before Accept. A fact (dates,
  titles, employer, education) always asks first: "This CV only / Also update my profile /
  Cancel". Accept never submits; the submit line follows the per-site policy.
- 2026-10: Prep landing shows the choices first (Full mock card + Recorded / Live tiles, unchanged look; no
  "Interviewing for" line). Start on any opens a setup page per choice ("Set up your full mock /
  recorded / live interview") with an "Interview prep" back link above the title (the `.tpl-back`
  pattern, never a close x): role + JD required, resume optional, one "Start interview". Fields are
  pre-filled from the newest tailored resume or Tracker job (`GET /api/preps/prefill`, its tailored
  resume attached when there is one), so most people just click Start. The STAR story bank was
  removed (UI, routes, `suggest_star_stories`). Supersedes the 2026-08 two-step and plain-form entries.
- 2026-10: Application status must be TRUE. One stage model (`submit/stages.py`) feeds Review,
  Ready to apply and the Tracker: To review -> Approved (not submitted) -> Submitted (by the auto
  lane or by you) or Needs you (an auto attempt came back, with a reason: posting closed, form
  needs you, sign-in or verification, site error). Approving keeps the card on Review and changes
  its pill at once; Ready to apply lists approved-not-submitted; the Tracker has an Approved
  column. Never say "filled" unless a form was actually filled. The template name is a layout,
  never part of a role title; it shows as its own meta on Resumes only.
- 2026-10: Auto-apply page = stage tiles + row list + Today panel + detail drawer; Review folded in.
  Header: title, one-line subtitle, "How it applies" popover (3 sentences), one primary "Tailor &
  queue N". Run settings sit in the Jobs filter bar classes. Four clickable tiles with real counts from
  submit/stages.py (To review, Waiting on you, Submitted, Needs you with a reason summary); the
  selected tile uses the Jobs selected-card border and fills a slim row list (logo, title, company and
  location, one sponsorship chip, stage text, match, ONE outlined action named for the stage). Up next
  shows what the next run tailors (saved first; x skips a role for the run only, it stays on Jobs).
  The Today panel shows auto sends against the daily cap, the Autonomous submit switch, Telegram (a
  quiet Connect when not set up), the inbox only when Gmail can actually be used, and recent sends. A
  row opens a right drawer (scrim, close x, Esc, focus trapped) with the stage's actions, what will
  be sent (resume terms, letter, screening answers), the timeline from the record's own timestamps,
  and site/lane/posted. Unknowns are left out, never estimated. The Review nav item is gone: approve
  (one or all), skip, edit and Send to Telegram live here, "One-tap approve all" moved to Settings,
  Notifications, and an old "review" destination opens Auto-apply on To review.
- 2026-10: "Your answers" is its own page (`view-answers`, 1040 column, `.tpl-back` back link named
  for where you came from: Auto-apply, Your profile, Application). Two surface cards: Work
  authorization (country switch US / UK / Canada / Australia / EU, status select, Yes/No segmented
  controls for authorized, sponsorship now, sponsorship in the future, relocate, a permit end date
  only for dated statuses, EEO decline; one primary Save) and Saved answers (search, Add answer,
  rows with Edit / Delete, a dashed "Drafted" tag on answers drafted from the profile). A citizen
  or permanent resident sees authorized Yes / sponsorship No locked, shown not asked. Doors: a
  Today-panel row on Auto-apply, a "Your answers" button on the drawer's Screening answers card
  and on the package page's Screening card, and the profile's Application answers card. Screening
  answers on the package page are editable in place; a saved edit also lands in Your answers
  unless the question is about that one company.
- 2026-10: Skip with a reason (AIApply "decline with a reason" pattern). Every skip stays one click
  (Up next x, the drawer's Skip, Jobs Dismiss); a small bottom bar then offers one-tap reasons
  (Wrong role, Too senior, Too junior, Location, Pay too low, Company, No sponsorship, Other with an
  optional note) and fades if ignored. "Company" asks once "Skip all roles at X?". Reasons shape the
  next runs (autoapply/learning.py): similar titles, levels and places move to the back, a known-pay
  floor and "no sponsorship" employers are left out. A Preferences card under Today holds "Never
  apply to" and "Prioritize" chips and "What I've learned" lines, each with Undo, plus one line when
  citizen-only and clearance roles are hidden (needs sponsorship). On Jobs a "Never apply to"
  company's roles stay listed, dimmed with a quiet "Never apply" fact: hiding them would make a
  search for that company look broken. Citizen-only / clearance / will-not-sponsor ads are hidden
  on Jobs and in runs while the person needs sponsorship.
- 2026-10-20 (design pass 15): Back links (`.tpl-back`) put their chevron flush with the page
  title's left edge (margin-left: -9px cancels the 8px padding + 1px border; the chip hangs into
  the gutter) on every page that has one. Every `.view` reserves its scrollbar gutter so a long
  page (Jobs) and a short one share the same left edge. Resumes has a page title like every view.
  The Jobs note is muted when quiet and red only after 24 hours with nothing new (never while a newer
  list downloads); an empty Jobs list hides the detail pane. A Home job card OPENS the role on Jobs
  (selected), "Tailor & apply" stays the explicit action. The package page never repeats its resume
  in the side panel. The builder has one download control (the footer's). A recorded interview's
  Quit asks in the page ("Leave the interview? Your answers so far are kept.") once an answer is
  recorded. A quiet outlined "Pass" marks the live round (Live tile, Full mock) without a pass. The
  Tracker's weekly bars are a muted fill on an axis of at least 5. Match scores count stated skills,
  and an ad naming fewer than 8 skills blends toward title similarity (lowered for a senior title
  when the person has none), so a thin ad can't read as a 100% fit.
- **2026-10-27 Home suggestions, not example text.** The Home box keeps a plain hint; example text
  inside a box (or rotating placeholders) is an anti-pattern. The requests it understands open as a
  list under the box on focus while it is empty ("Ask me to", arrows/Enter/Escape, overlays the
  roles), plus one quiet right-aligned "See examples" link. Home's roles leave out ones closed to a
  visa holder by title too ("USC & GC only"), via `/api/jobs?home=1`.
- **2026-10-30 Answers every form asks.** Your answers has a third card between Work authorization
  and Saved answers, in the Work authorization card's grammar (`.ans-card`, the 3-column `.ans-grid`,
  `.ans-field`, `.ans-seg`, `select.fld`): country of citizenship (a select; "Add another" reveals a
  second one), desired annual salary (USD), then the "Decline to self-identify" checkbox, moved here
  from Work authorization because it governs these rows and placed ABOVE them so the box never moves
  under the pointer when ticked, then Gender (segmented, spans two columns so it stays one row),
  Hispanic or Latino and Disability (segmented), Race and Veteran status (selects: long labels). With
  the decline on, the five rows fold into one muted line aligned with the checkbox text. One accent
  per page: Work authorization keeps the primary Save; this card's Save is outline and confirms
  "Saved" only after the list below has refreshed. The title carries "n of 7"; Auto-apply's Today row
  says "n of 7 form answers saved". Before the agent's first run of a session with answers missing,
  the agent bar says "Before I apply: n questions every form asks." with Answer them (Your answers at
  this card, focus on the first open answer, back returns to Auto-apply) and Apply anyway; never sent
  to Telegram. The bar sits on the browser chrome, dark in both themes, so `.bb-fill` carries the dark
  tokens (the light theme's near-black primary had vanished into it). Measured at 1893x1183@2x and
  2490x1556@1.52 (76% zoom), dark and light: card left = title left, no sideways scroll, bar contrast
  over 7:1. Screens: docs/design/answers/.
- 2026-10-30: Setup asks the answers every form asks as its last step, right after "A few details to finish your
  profile": the Your answers card itself is lent to the wizard (moved into the panel, handed back on close), so
  there is one set of rows, one decline choice and one save. Only rows still missing show; none missing, the step
  never opens. Skip (ghost, left) saves nothing and never blocks; Save is the one primary. In the 620px wizard the
  card drops its frame, heading and own Save, and its grid goes to two columns. "Not now" on the details step moves
  setup on to this step instead of closing it. The "Before I apply" prompt stays as the safety net. Screens:
  docs/design/onboarding/.
- 2026-10-30: Two saved values that disagree are ONE "Needs a look" line, never two questions. On Your
  answers it sits under the "Answers every form asks" title, aligned to the card's grid: a surface-2 framed
  row with a 7px --flag dot beside the words "Needs a look", the question in one line ("Forms say $90,000
  (April); you also saved $120,000. Which one?", or "You saved 3 different salaries. Which one is right?"
  when the amounts are the buttons anyway), and one ghost button per value. No accent (the page's one
  primary stays Work authorization's Save). Hidden while the card is lent to setup. Measured at 1893x1183
  DSF 2 and 2490x1556 DSF 1.52, dark and light: 44px tall, inside the card, no sideways scroll.
- 2026-10-30 (applicant brain Phase 4): the apply agent's bar puts a question longer than about a
  line (`bb-stack`, over 90 characters: a new wording to confirm, "After ..., the application
  asks: ...") on its own full-width row, with the choices and the answer box under it. Beside three
  choices and the box it was squeezed into a 207px column of five lines (eight for a long
  wording). The one-tap confirm reads "New wording: "<question>" If it means "<what you answered
  before>", use your saved answer. If not, pick an answer.", its first choice "Use my saved answer"
  as a ghost button (the bar's one primary stays Answer). It never names the saved value, so the
  same words can go to Telegram. Measured at 1893x1183 DSF 2 and 2490x1556 DSF 1.52, dark and
  light: 759px bar, 90px tall, text 735px on two lines, no overflow, nothing outside the bar.
- 2026-10-30 (applicant brain Phase 5, resume choices): the builder's edit page ("Edit", was "Edit
  bullets") puts a quiet strip above each role and project, in the app's sans type on the paper's
  own colours: a "Show on this resume" switch (ink track when on, no accent), "Swap for X" on the
  right when another role overlaps it in time and is not shown, and one muted line saying why a
  choice decided it ("Hidden for bank and finance jobs. Change", Change opens the choice on Your
  answers with a back link named "Resume"). A role that is off stays on the edit page at 38%
  opacity so it can come back; the switch updates the page and the PDF in place and the edit page
  stays open. After a change ONE line sits under the preview, above the accept bar, on surface-2
  ("Hide Viva for other bank and finance jobs too?" with ghost buttons Yes, bank and finance jobs /
  Only Acme Bank / Just this time); the same slot asks once, ever, about two overlapping roles
  (Both / One per job). The panel's one primary stays Accept & Save. A choice said in chat is a
  chip in the agent's bubble with ghost Save and Not quite. Your answers gains a fourth card,
  "Resume choices", in the Saved answers row grammar (sentence, "Used on N resumes", Edit / Pause /
  Delete; the inline editor is two selects, What it does and For which jobs). Measured at 1893x1183
  DSF 2 and 2490x1556 DSF 1.52, dark and light: the line is 759x43 inside the 760 panel, no
  sideways scroll on the page or the paper, the card's left edge equals the title's. Screens:
  docs/design/choices/.
- 2026-10-30: Inbox replies on the Tracker stay in the strip's grammar (one row per message, quiet
  meta under the subject, ghost buttons on the right). Each row says its label (Interview request,
  Rejection, Offer, Question, Acknowledgement), the deciding phrase AND how the mail was tied to the
  job ("Matched by email thread / sender's domain / company name"), so a wrong match is visible.
  A confirmed interview time is one line in ink; questions are a short list. A drafted reply opens
  inline at letter width (760px, never the full 1320 strip), unanswered questions are bracketed
  "[Add your answer: ...]" placeholders in the body plus ONE quiet line counting them (never a second
  list repeating the questions). The only move the app makes by itself is a plain acknowledgement,
  shown as "Moved to Applied" with Undo and OK. Every stage move (drag, picker, inbox) toasts with an
  Undo action; the panel's Timeline has "Undo last change" and a quiet "Got as far as <stage>" line
  when the card has moved back. The job panel stops at the 42px icon rail (it used to sit under it,
  clipping its right edge). Measured at 1893x1183 DSF 2 and 2490x1556 DSF 1.52, dark and light.
- 2026-10-30 (applicant brain Phase 6, the memory page): "What SponsorJobs knows about you" replaced
  the profile form AND Your answers (the old `#view-profile`, so every door lands there). One 1040
  reading column, a row of quiet pill jump links under the title, then `.ans-card` cards with
  `.ans-row` rows that read across: label (200px), value, and under it where it came from and when
  in words ("From your resume, Oct 5", "You, on Telegram, Oct 28"), then ghost Edit and Forget.
  Forget confirms in the row ("Forget your email? Forms and resumes stop using it.", plus "Also
  delete the chat lines where I said this" when a chat line said it), never a dialog. Self-
  identification rows read "Saved" (a muted dot) until Show; Edit reveals that one row. The chat's
  proposals are "I noted from your chats" chips (surface-2, Save / Not quite); a value that
  disagrees with a saved one is the one "Needs a look" line instead, never also a chip. Your answers
  is a door: it opens the page at Form answers with a back link named for the door (none from the
  account menu). The work authorization editor opens as an inset surface-2 panel inside Work and
  visa (header button toggles to Done). Erase asks in the page with the "and my resumes and
  applications" tick. No accent while nothing is being edited; the empty memory's Upload resume is
  the page's one primary. Borrowed: ChatGPT's Manage memories (a plain list, per-item delete,
  delete-all behind a confirm; we add "also delete the chat lines", which ChatGPT leaves to a
  second step), Teal's master profile (per-entry Edit and Add per section, upload or type),
  Simplify's grouped profile tabs (contact, work authorization, self-identification apart; we
  hide the values until Show where Simplify shows them). Measured at 1893x1183 DSF 2 and 2490x1556
  DSF 1.52, dark and light: card left = title left (453 / 752), cards 1040 wide, no sideways
  scroll. Screens: docs/design/memory/.
- 2026-10-30 (honest tailoring): the builder's side panel gains ONE quiet block under the preview
  toolbar, `.tw`: a "Refine" row of outline pill chips ("Work in Kubernetes", up to four, the
  coverage gaps the person's material supports; a chip runs Add this keyword, so the before/after
  card opens as before), then a one-line "What changed" toggle ("12 reworded · skills reordered ·
  1 cut to fit", an SVG chevron, collapsed by default) that opens to the list and to "Cut to fit
  one page", one surface-2 row per cut with a ghost "Put back" (it re-runs the one-page fit; what
  went instead is listed with its own Put back). The list is built in code (tailoring/changes.py),
  never by a model. Neutral greys only; Accept & Save stays the panel's one primary; hidden in the
  package context. Job cards show the brand (`coName(j)`: display_name, else the legal name), the
  sponsor badge still matches the legal filing name. Measured at 1893x1183 DSF 2 and 2490x1556 DSF
  1.52, dark and light: the block is 759px wide inside the 760 panel, chips 26px tall on one 36px
  row, the toggle 37px, the open list 157px (scrolls past 38vh), cut rows 711x51, no sideways
  scroll on the page, the panel or the block, no console errors.
- 2026-10-31: A job the apply agent cannot finish without the person is PAUSED, never dropped. Its
  Auto-apply row moves to Needs you with "Paused: needs you." plus the exact question (or "This page
  has a captcha. Solve it on the page, then press Continue."), and ONE row action: "Answer and
  continue" (the question on the bar, the same choices and box as a live question) or "Continue".
  The bar says "Paused: waiting on your answer." and keeps the choices; an answer says "I carry on
  with the application for X as soon as the browser is free." The standing choice on terms a site
  requires is ONE bar question before the first run ("Yes, accept them for me" primary, "No, ask me
  first" ghost), never mid-run and never ticked for the person. "Assisted apply to all N" is a link
  button on Waiting on you beside Approve all; the batch ends with one bar line ("Done with 3
  applications: 1 ready to send, 2 paused, waiting on you.") and "See them" (Needs you).
  A job left Ready to send keeps a "Send" row action on Waiting on you; when its page is gone, that
  one Send fills it again and submits it ("Filling it in again to send it"), or pauses it, never a
  second click.
- 2026-11-01: The live activity feed (OpenHands style). While the apply agent runs, the bar above the
  pane is ONE live line: a 12px ring spinner (a still dot under prefers-reduced-motion), the verb in
  the accent and bold ("Clicking"), the summary in ink-2, then the job and page in muted text; the
  job's name truncates first, "page 2 of 4" never does, and a long role drops the company. The bar is
  neutral surface while it runs (the green stays for Ready to send and fills). A "Steps 7" outline
  toggle with a chevron opens the timeline UNDER the bar, in the page flow so the native pane gets
  shorter instead of covering it: 76px time column, a 14px marker (✓ muted, ↻ --flag, • accent),
  the step in the past tense when done ("Opened the job"), muted detail after it, and a hairline
  footer "Steps 14 of 40 · Nothing sent without you". The resume builder shows the same line as a
  quiet strip above the preview (the "What changed" grammar) while it builds, then "✓ Built <role>"
  for four seconds; a request that only asked a question leaves no line. Measured at 1893x1183 DSF 2
  and 2490x1556 DSF 1.52, dark and light: the bar 759x37, the timeline 759 wide, the builder strip
  759 wide, no sideways scroll, no console errors. Screens: docs/design/activity/.
- 2026-11-01: Consent lives in the Terms, not in clicks. "Applying on your behalf" (accept the notices a
  site requires, create a site account with the SponsorJobs email, fill with saved answers) is in the Terms
  of Use; the person agrees with one fine-print line under the sign-in buttons ("By continuing, you agree
  to the Terms of Use, including ..."), recorded with its version when sign-in finishes. Someone who agreed
  to an older version sees ONE quiet line on Auto-apply under the run bar, muted with an underlined "Turn
  off", never a modal and never in the way of a run; showing it records the version. Every item is a
  switch on the memory page's "What I may do for you" card. No up-front bar question, no setup checkbox,
  no consent sheet (a sheet was built and dropped the same day: "people don't have time to be clicking around").
- 2026-11-05: No button that cannot act. While the builder's required-sections question (Extracurricular,
  Interests) is open, "Tailor from my profile, build it for me" is not offered: it could only ask again,
  and a person pressed it in a loop. One ghost button sits under the question instead, "None, leave it
  off" (hint "Builds without Extracurricular and Interests. Or answer below."), which records a real
  decline of exactly those sections and builds; the text box stays the way to answer. A build request
  typed anyway gets one plain line naming both ways forward, never the same question again and never a
  thank-you for material nobody gave. The Keywords bar hides when the job ad has no measurable terms.
- 2026-11-06: the apply agent's bar asks SEVERAL questions one at a time, never as one paragraph
  with one box ("1. first answer, 2. second answer" let a bare "no" land on a background-check
  consent). `bb-qhead`: "Question 2 of 4" muted at 11.5px over the question in ink, the engine's
  reply only when it took nothing (`bb-note`, ink-2), the choices as ghost buttons (the picked one
  outlined in ink, `aria-pressed`), the box, Answer (the bar's one primary), Back (ghost). Under it
  "Your answers:" with each answer a quiet underlined link back to its question. No new colour.
  The bar stacks (`bb-stack`) whenever there are several questions. Checked in a 483px browser
  pane and at 560px, dark (the bar is dark in both themes).
- 2026-11-06 (reverses 2026-10-09): a short resume page keeps the template's own type size,
  margins and spacing, always. The page-filling layout ladder (up to 12pt type, 2.54cm margins,
  \flushbottom with stretch glue between sections) is removed; Kofi compared it with his own
  resume and rejected it. A short page simply ends earlier, white space at the bottom. What fills
  a short page now is bullets by recency: the most recent role shows 3 to 5, the second 3 to 4,
  older roles 2 to 3, filled most recent first (the person's own left-out bullets, then splits of
  merged bullets, then bullets written from that role's own material only) and re-measured after
  each one; overflow cuts the oldest roles' bullets first. Every written bullet is listed under
  What changed ("Written from your material, check these", `#twWritten`) and named in the build
  message, so the person checks it before sending. The "lighter side" invite still appears when
  even the filled page is short.
- **2026-11-08 Build from the resume chat; one line per project.** "Build me a project for this
  job" gives an ideas card under the reply: the Projects page's own compact idea cards (no example
  repos, no bookmark), three shown and "Show 3 more", each with a ghost "Build this for this job"
  (the composer keeps the one primary), and one muted line saying a build reaches the resume only
  after Learn it and the quiz. A click starts the build (one package) and a slim progress card
  follows it (title, state on the right, a 3px bar while building, then ghost Learn it / Defend it
  that open that project's step on Projects). A pass on a project built for the open resume adds it
  there, says "You passed X, N of 20. I added it to your resume for ROLE at COMPANY." in the chat,
  and the quiz result reads "Passed. Added to your resume for ..." with "Back to your resume". On
  the resume every project is ONE line like Kofi's own: small-caps name with the link arrow left,
  tools bold right, never a "Personal Project" line; tools in brackets after an old stored name
  move to the right slot.
- **2026-11-08 One proactive projects offer; no placeholder projects (agent flag on).** At the
  first build in a resume chat, when the job asks for skills the resume does not show and its
  projects name none of the job's skills (or there are none), the chat adds ONE line ("This job
  asks for X and Y, and your resume does not show them yet. A project can. ...") with two ghost
  buttons, "Check my GitHub" and "Build a project for this job". Nothing is fetched or asked of
  the model until a click; it never repeats in that chat. "Suggest projects" no longer drops
  flagged sample projects on the page: ideas come as the ideas card (2026-11-08 above).
- **Connect GitHub is Sign in with GitHub, never a token box (2026-11-09).** Kofi: no normal
  user should ever see a personal access token field. Connect starts GitHub's device flow (the
  `gh auth login` pattern): the code shows large and monospaced with Copy (copied on show too),
  "Open GitHub" is the one primary and opens github.com/login/device in the person's own browser,
  one quiet "Waiting for you to approve on GitHub" line, then the pill reads "Connected as
  <login>" and the row button becomes Disconnect. Errors are one plain line ("That code expired.
  Try again.", "You cancelled on GitHub.") with Try again. The token box survives only behind
  "Advanced: use a token instead", and as the fallback in a build without the Client ID.
- 2026-11-09: A build is told in the CHAT, not over the preview (Kofi: "i was expecting to see the
  updates you are making to the resume in the chat side, similar to how chatgpt and claude work").
  Claude shows tool steps inline and collapsible; ChatGPT canvas leaves an "Edited" note in the chat
  with the document beside it. Each build or rebuild (first draft, rebuild after an answer, template
  switch, keyword ADD, projects added, put back) is ONE agent message: while it runs, a muted
  "Working on your resume…" with the act spinner and the steps appearing one per line with a check,
  no times (it stands in for the plain "Working…" bubble); done, one summary line with a chevron,
  "Built your resume · 5 bullets reworded · 3 written for you · 49% of the page", made in code from
  the change data. A rebuild names what it did and only the counts that moved ("Updated your resume
  · Excel added · one page"). Open: the steps, What changed (each reworded bullet, "Reworded a
  BlackOrigin bullet to mention Power BI"), the bullets written for the person to check, what the
  fit cut with Put back (newest build only), "7 steps · took 3 s". The honesty flag sits under the
  summary. The message has no bubble frame. It is kept in the history, so a restored chat shows the
  summary. The pane is the resume: Live preview, Edit, Keywords, the PDF, Download, Accept & Save;
  the step strip, the What changed panel, the refine chips (the Keywords panel's Add does the same)
  and the honesty strip left it. No "Here's a first draft" line repeats the summary; a short page
  keeps one follow-up, "I'll ask for a few more real things to fill the page." Screens:
  1440x900 dark, mid build, collapsed, open, rebuild, restored, pane.
- 2026-11-10: One voice, one response per turn (Kofi: "why don't we let our app write like AI
  does [instead of] multiple pop ups?"). The code decides WHAT a turn says (a brief of facts:
  what is missing, the page fill, what changed or was cut, connections, buttons); the AI writes
  ONE message from it (agent/narrate.py, WebIntake._speak), with the fixed lines only as the
  fallback. The chat renders that message the way Claude, ChatGPT and Gemini answer: flowing
  text across the chat column, 14px/1.6 in --ink, no bubble and no avatar on any message (still
  true with the Orb, 2026-11-26: the Orb floats, the chat's messages never carry it); the
  build row (the quiet "Updated your resume · ..." line) and the buttons and cards sit inline in
  the same turn with no left indent; the person's words stay the right-aligned pill. A little
  markdown (paragraphs, bold, "- " and "1. " lists, line breaks) is rendered AFTER escaping, so a
  model can never put raw HTML on the page. An older saved chat merges consecutive assistant
  lines into one response when restored. Screens: 1893x1183 at 100% and 76%, dark and light.
- 2026-11-10: The JOB is the unit, not the chat. Every resume session is kept (ui/builder_sessions.py)
  and belongs to one tracker job (a pasted description gets its own "pasted:" job). No new sidebar item:
  Home, Jobs, Resumes and Tracker open the same job workspace (the builder with that session restored).
  Tracker has an optional "In progress" column between Saved and Ready to apply; a card with a session
  reads "Resume 96% · page 95%" and "Chat · 2h ago" and opens the workspace; a closed posting goes to
  Closed as "Posting closed Nov 9", never Rejected. Jobs: "Open resume" (2026-12-23, shown whenever the resume exists) plus one --good-dot line
  ("You tailored a resume for this role 2h ago · 96% keyword match · not sent yet") and a "Your resume ·
  96%" chip on the card. Resumes: a row opens its workspace; Download is a hover action; a chat glyph
  marks rows with a session. Home: "Continue tailoring · 2" beside See examples (pairs with Start
  tailoring; hidden at 0) opens a list in the examples list's own style: "In progress", "Recent", then
  "All jobs in Tracker →". "In progress" is the state's one name everywhere (LinkedIn's tracker word);
  "Resume" is never a verb. A closed job's chat opens with one quiet note (company and date from the
  job's record) and Reuse / Download, and hides Accept. Screens: scratchpad continue/*.png.
- 2026-11-16: Ready to send has **Review answers** beside Send (an `act-toggle` like Steps, with the
  count and "N to check"). It opens a list under the bar in the Steps chrome: page headings, then
  one row per field (question, what went in, where it came from in muted text); a line that
  deserves a look carries a small "!" and its reason in `--flag` under it. Files last, each with the
  application it was tailored for. One panel under the bar at a time (Steps or Review answers).
  The Ready line itself stays one short line. Self-identification values appear only here.
- 2026-11-17: Apply setup is a page of its own (`#view-setup`), not a modal: the back link names the
  page it came from (My profile or Auto-apply; none on the first run), "Step n of 7" with the quiz's
  3px bar sits right of the title, a quiet row of step names jumps anywhere, and one card holds the
  step in the Your answers card's own controls (`ans-grid`, `ans-seg`, `fld`). One primary (Save and
  continue, Done on the last step); Back and Skip this step are ghost. A step saves only what the
  person changed; a second tap on a chosen segment clears it. The finish step counts real saved
  answers only ("The agent can now answer N of the M questions forms usually ask"), lists the open
  ones with an Answer jump, and always shows LinkedIn, GitHub and website, "None" when the person said
  they have none. No countdowns, no pressure copy.
- 2026-11-17 (fill-through): the apply agent no longer asks mid-form. While questions wait for the
  person the bar's line reads "Filling everything I can; I'll ask what only you know at the end".
  The run's ONE ask at its end ("I filled everything I could; these N need you.") is a numbered list
  under the line (`bb-batch`), each question with the page's choices as ghost buttons and its own
  box, so an answer can only land on its own question; Answer is the primary on the first question
  still open, ghost on the rest; an answered question folds to its answer as a quiet underlined
  link to change it. Review answers adds "Chose “X”: nothing saved answers this.", "Needs you"
  and "Left empty: optional." (the last shown, never counted in "N to check"). Not yet checked at
  Kofi's window (no app run on the 8 GB builder); check at 76% zoom and 100% before release.
- 2026-11-17: Three apply modes, one choice in two places. "How to apply" is a three-way segment
  (Auto, Assisted, Hybrid) in Apply setup step 6 and at the top of Auto-apply's Today panel (it
  replaced the Autonomous submit switch), with ONE honest line under it: Auto says how many sites
  it can send on by itself today (from the allowlist, never a made-up number) and that the rest
  waits for Send all. Auto shows nothing while it works (no Browser tab, no bar); its only trace
  on the page is a muted "Working in the background." under the mode and the daily summary line
  (a `.feed-note` above the list: the counts, Send all, Hide). Send all is a ghost button, not the
  accent: Tailor & queue stays the page's one primary.
- 2026-11-17: The Auto-apply title never wraps. With the right panel open the header's three
  actions squeezed the H1 into "Auto-" / "apply". The title is `white-space: nowrap`, the title
  block keeps 340px, and the action row wraps under it instead.
- 2026-11-17: The agent's questions are answered ON THE PAGE, not on the bar. The bar is one slim
  line ("3 fields need you. 1 of 3", Next, Skip this job); the field itself is scrolled to and
  outlined in the pane (3px amber outline with a soft glow, removed once it has a value). No
  question list and no answer box over the Browser pane. A dead end is never acceptable: every
  ask has a way on (answer, Next, Skip this job). Not yet checked at Kofi's window (no app run on
  the 8 GB builder); check at 76% zoom and 100% before release.
- 2026-11-17: Apply setup, Form questions, asks ONE new question in plain words: "Do any of your
  relatives work at companies you apply to?" with **No** and **Yes, ask me each time**. No choice
  is preselected (the agent never invents this answer); it sits full width under the non-compete
  row, the same segmented control as its neighbours. Review answers gains one source label, "Your
  tracker" (an "applied here before" answer from the person's earlier applications). Not yet
  checked at Kofi's window (no app run on the 8 GB builder); check at 76% zoom and 100% before
  release.
- 2026-11-18: The Inbox is its own sidebar item between Tracker and Projects (an envelope, with
  the unread count in the `nav-badge`; the badge's ink is now `--accent-ink`, white on the dark
  theme's near-white accent could not be read). The page is the Jobs board's 1320 column: title,
  one line naming the address with an underlined "Copy address", the Jobs filter bar (search,
  "Unread only" outlined in ink when on, Mark all read, Refresh), then the label filter as a row
  of quiet pills with counts (All, Application received, Not this time, Interview request, Action
  needed, Other) and Archived at the far end. Two panes that fill the height and scroll inside
  themselves: a framed row list in the Auto-apply grammar (hairlines, selected row on surface-2
  with the ink edge; unread is an ink dot, a heavier name and subject, and a word for screen
  readers) and a reader in the Jobs detail card. Label chips use existing tokens only: received
  `--good`, a rejection muted and worded "Not this time" (never red), interview in ink with an
  ink-2 outline, action `--flag`, other neutral. A mail body sits on a WHITE page with dark text
  in both themes (mail HTML assumes white), in a sandboxed frame fitted to its content. Delete
  asks in the page in a surface-2 row ("Delete this message? This cannot be undone."), never a
  dialog; Archive toasts with Undo. No reply or compose, and no button that cannot act. Empty
  states are a title, one line, at most one button: no address ("Get an address", the page's
  one primary, opens Settings, Connections, Email), no mail yet, nothing matches ("Show all
  mail", ghost). Offline is one muted `.feed-note` line. Under 860px of page width it is one
  pane with an "Inbox" back link (`.tpl-back`), by container query so it also holds beside the
  in-app browser. Tracker's job panel gains an underlined "N messages" link that opens the Inbox
  on that application's mail; Settings, Connections, Email gains "Copies to my own e-mail".
  Not yet checked at Kofi's window (no app run on the 8 GB builder); check at 76% zoom and 100%,
  dark and light, before release.
- 2026-11-19: An application waiting at Ready to send shows its **Answers** in its Auto-apply panel,
  under "What will be sent" in the same column (above Progress once the panel stacks): the `.aa-h`
  heading "Answers" with the count in `--faint` and "N to check" in `--flag`, then one `.aa-item`
  holding the bar's own Review answers rows (`aaAnsRowHTML`, the same origin words and reasons: "Best
  guess: <reason>. Check it."). The lines to check come first, then the rest page by page, files
  last; over 8 lines it shows only the lines to check and an underlined "Show all N" ("Show fewer"
  back). The list is kept on the record (agent_ready.answers) so a quiet Auto run can be checked;
  a self-identification value never reaches the engine, so it shows while the shell still holds
  the run and reads "Hidden for privacy" (muted) after a restart. The Waiting on you row carries a
  small "N to check" in `--flag` beside the chip (the stage line then drops its own "answers need
  your check", said once). Send all's "Review them first" opens this panel scrolled to Answers.
  The bar's list CSS is now scoped to `.ans-box` (the memory page's `.ans-row` used to override it).
  Read-only for now. Not yet checked at Kofi's window (no app run on the 8 GB builder); check at
  76% zoom and 100%, dark and light, before release.
- 2026-11-24 (assisted apply, supersedes the four tiles while the apply agent is off): Applications
  is ONE list, "Ready to apply" (subtitle "Jobs with a tailored resume, ready for you to apply.").
  Every open, unsent, not-skipped job with a tailored resume (`submit.stages.is_ready_to_apply`),
  one row per job: logo, company (a quiet outlined "New" pill until it is first opened), role and
  place, one sponsorship chip, the match, and ONE outlined "Autofill application" (hover: "Fills the
  form from your profile. You check it and submit."). No approve step: opening a row or pressing
  Autofill moves a new one on silently. The drawer says "Look over your resume before you apply.";
  Skip stays there. A closed posting never shows: one `.feed-notice` line, "3 jobs closed before you
  applied. Removed from your list." with a quiet x, once per batch; on the Tracker it is in Closed
  with "Job closed Nov 9", never "Needs you". Under the list one muted line, "22 applied. See them in
  Tracker." (the Tracker's own applied count). After an Autofill, a row still not applied asks inline
  "Did you submit it?" with ghost Yes / Not yet (Not yet waits for the next Autofill). An ad naming
  fewer than 5 skills shows a muted "Not enough in the ad to score", never a percent (Jobs detail
  too). The Browser bar button is "Autofill this page". The tiles stay for the agent only
  (`data-agent-only`). The Tracker's approved column reads "Ready to apply" and counts the same jobs
  (2026-11-25: those jobs are now "Resume ready" cards in the Tracker's To apply column).
- 2026-11-24 (six tabs, the apply agent off): the side menu is six items, Home, Resumes, Jobs,
  Tracker, Projects, Interview. Applications, Inbox and the live Building item are the agent's
  (`data-agent-only`, `paintLiveNav` paints nothing while it is off) and come back with
  SJ_APPLY_AGENT=1. No door may land on a hidden page: `navTo` maps Applications to the Tracker
  (`navDest`), a click on the hidden nav item does the same, and every back link and chat button
  goes through `navTo` ("Open Tracker" in the Home chat). The flow is one job at a time: on Home,
  paste a job or pick a suggested one, tailor in the chat, press Apply at the end (the Browser tab
  opens and autofills). Home's "Ask me to" list is ONE row, "Tailor my resume for a job I paste",
  which readies the box for the paste instead of sending its words; a batch request typed anyway
  gets "Paste a job here, or pick one on Home, and I will tailor your resume for it." in the
  assistant chat and runs nothing; a posting pasted in that chat starts its tailoring.
  "Continue tailoring" is the only way back to an unfinished resume chat, so it lists every one
  (no cap). Resumes is templates and resumes only: the follow-up banner left (follow-up dates
  live on Tracker cards; the per-row "Follow up due" stays). Forms get the person's own email;
  the Settings Email block (the SponsorJobs address) is the agent's. Settings, Applying shows in
  both modes: Your answers and Apply setup rows (ghost Open, the Data & privacy row grammar), and,
  only when that mailbox has mail, "Mail to your SponsorJobs address" (the message count) which
  opens the old Inbox read only, without the address line or Get an address, under a `.tpl-back`
  named for where it came from (Settings, or Tracker from a card's "N messages").
- 2026-11-24 (Tracker, "just learn from Jira"; the owner's Jira board screenshot is the reference):
  the Tracker is a Jira-style board. Top to bottom: the title with ONE quiet numbers line under it
  ("5 applied · 1 interview · 0 offers · 5 of [10] this week", the goal editable in place; no tiles,
  no sparkline), the inbox strip only when it has items (one compact row per message, why and the
  questions on hover), the closed-jobs `.feed-notice` line, then ONE toolbar row: search box (company
  or job title, client side) and a "Follow-ups due N" quick-filter chip (only while some are due) on
  the left, Board/Table and Export on the right. The board takes the rest of the window (the view is
  a flex column; no JS sizing), spans the full width (no 1680px reading cap), and scrolls sideways
  inside its own box only. Columns are soft tinted panels (`--trk-col-bg`, a shade off the page, 8px
  radius, no border) with an uppercase muted name and a count; an empty column stays narrow
  (flex 0.6) with a one-line hint. Cards are white on the tint (dark: `--surface-2` with a hairline),
  8px radius, a light shadow, 12px 14px padding, 8px apart, the SAME shape everywhere: the title
  (500 weight, two lines max), at most one chip (one visa, or "Sponsorship available") plus "New" on
  a never-opened package, then a footer with the logo and company on the left and ONE date chosen by
  stage on the right ("Tailored / Applied / Follow up (flag, dot) / Since / Job closed / Not
  selected / Archived"). In a column under 250px the date drops its label (on hover) and Ready to
  apply keeps only Apply, so company and date stay on one row. No links on a card: the whole card
  opens the side panel (Enter opens, Escape closes), which holds Apply (primary), Resume, Cover
  letter, Chat (the resume session), Job posting, Move to, follow-up, notes, contacts, email, files
  and the timeline. Ready to apply cards (and table rows) have one small "Apply" (hover: "Opens the
  application and fills it from your profile. You check it and submit."), the Applications row's
  Autofill (aaSilentApprove, then aaFill); after an Autofill the card asks "Did you submit it?"
  Yes / Not yet on its own line. Verified with a throwaway engine on made-up cards at 1440x900 and at
  the owner's 76% window (2491x1557 CSS px), light and dark.
- 2026-11-25 (Tracker v2, supersedes the 2026-11-24 card and columns): **a board shows states; the
  panel acts.** Five columns, always all five, always fitting (a 5-column grid, min 168px each, no
  sideways scroll from 1280px): **To apply** (Jira's To do: the saved, in_progress and approved
  stage keys together), **Applied**, **Interviewing**, **Offer** (a quiet green check), **Closed**
  (rejected and archived). The eight stage keys and their data are unchanged. A card carries
  information only, never a button or a link: the title (14/20, 500, two lines max); ONE row of at
  most two 18px lozenges, the state inside the column ("Resume ready" green, "Tailoring" blue, "No
  resume yet" neutral, "Did you submit?" amber, "Follow up due" amber, "Not selected" / "Job closed"
  / "Archived" neutral; sentence case) then one sponsorship tag in its own green; then a footer with
  the 18px logo and company (12/16, muted) on the left and ONE date with a 14px icon on the right
  (calendar; a flag in amber when a follow-up is due), tabular numbers, on a common right edge.
  Two type sizes on a card, 12px padding, 8px gaps, 8px radius. Columns are a sunken surface
  (darker than the page in dark, greyer in light), cards are raised on it (white in light), hover
  lifts the shadow, the dragged picture is lifted and tilted, focus is a 2px ink ring. One icon set
  (`TRK_IC`, 16px grid, 1.5px round strokes, currentColor), no emoji. Tracker lozenge colours are
  the page's only hues (`--trk-loz-*`), each tied to a meaning. Actions live in the side panel:
  logo, company and title, the column name with the lozenges, "Did you submit it?" Yes / Not yet
  (amber block), ONE action row whose primary is named for the state ("Apply", "Continue
  tailoring", "Tailor resume"; none once applied) with quiet icon links (Resume, Cover letter,
  Chat, Job posting), then Status and Follow-up side by side, Notes, Contacts, Email, Files,
  Timeline, all on 24px section gaps with 12px uppercase labels. Drops map to stages (`trkDropStage`):
  To apply = approved with a resume, in_progress with only a chat, else saved; Closed = archived when
  never applied, else rejected. The toolbar adds a "Resume ready N" quick filter beside "Follow-ups
  due N". "From your inbox" is ONE 40px line (label, first message, its buttons; "N more" opens the
  rest). The table has the same lozenges and a chevron, no controls. The view never scrolls and ends
  above the fixed "Local." line (`--trk-foot`), and each column scroller has 12px under its last
  card. "Ready to apply" is retired everywhere: the column is "To apply", the state is "Resume
  ready". Sources: Atlassian elevation, spacing, typography, lozenge and tag pages; Atlassian "What
  is a kanban board"; Linear board layout; Trello due-date badges; Huntr and Teal stage names.
  Measured on a throwaway engine with 30 made-up jobs at 1440x806 and 2491x1557, light and dark.
- 2026-11-24: **At most 3 projects, jobs keep their bullets.** A resume shows at most 3 projects,
  at most 2 once the person has 3 or more years of work (roles' date ranges merged, "Present" is
  today; internships and placeholder dates like "20XX" count for nothing, so the gallery's John Doe
  keeps 3). The most relevant to the job stay (the job's terms each names, then recency); the rest
  are in the build's "cut to fit" list with Put back. When the page overflows, the least relevant
  project goes first, then project bullets down to one each, and only then job bullets; every job
  keeps 2 while a course, a skills line or a school can still go, and room on the page goes to the
  jobs' staircase (5, 4, 3, 2) first. A project the person names in the chat ("use these 4
  projects"), adds from GitHub, switches on, or puts back stays past the cap
  (tailoring/assembler.py `project_cap`, `_cap_projects`, `_shrink_once`).
- 2026-11-30: **At least 2 projects, at most 2 bullets each, no claim twice.** A page with a
  Projects section shows at least 2 when the person has 2 or more (the most relevant to the job);
  the fit trims project bullets, then job bullets, but never takes the page below 2 projects
  (`PROJECTS_MIN`). A project carries at most 2 bullets (`PROJECT_BULLETS_MAX`); the rest are in
  "cut to fit" with Put back, and spare room goes to the jobs' staircase. No two bullets anywhere
  on the page may make the same claim, reworded or not (tailoring/filler.py `near_duplicate`,
  assembler `_dedupe_page_bullets`). Seen: one project with four bullets, two of them the other
  two reworded, while the person had nine repositories.
- 2026-11-25: **Recorded interview: full-window stage, device choice, less text** (owner: "do they
  squeeze the video in the middle like we have, or use the entire screen?", "every text must earn
  its place"). The session (device check to All done) left the 880px card for one stage that fills
  the window with the app's chrome hidden, the question large on the left and the video on the
  right (see §4 for the rules). Camera and Microphone menus were added because the desktop window has
  no browser device picker; the real product has a Settings link for the same job. Cut: the page
  title, subtitle, Quit, divider and Past interviews during a session; the second "practice" label;
  the third tip and the device-check sentence; "Connection: looks good"; the helper lines while
  counting down and recording; the retakes footnote (the Retake button says it); the timer on the
  video. Added on purpose: playback of a practice take. The stage now follows the dark theme
  (a full window of white inside a dark app is a flash); the light theme keeps the white stage.
- 2026-11-25 (later the same day, supersedes the floating two-pane stage): the owner rejected the
  first full-window stage ("not there yet, do your homework well") and sent the real product's
  recording screen. What was wrong: a very large bold question floating in the vertical centre of
  an empty pane, a bar carrying the step, clock and status far from the video, and the button on
  its own below the video. What the reference does, and we now do: one contained card; two columns
  starting on one line under small labels; a medium, regular-weight question top aligned under
  "Question 2 of 6"; the clock, a progress bar and "Done Answering" in a strip attached to the top
  of the video; the microphone level directly under it; quiet Settings at the bottom left. The
  welcome and "Before you begin" moved into the same card and focus mode. Lesson: when a screen
  mirrors a real product, get the product's actual screen in front of you before designing; a help
  article's description of it is not enough.
- 2026-11-25 (intro): the owner asked whether "Before you begin" was presented well and whether the
  real product has such a screen. It does (one requirements page, then terms, then attempts), but
  ours was a second click-through for three lines and a tick box, in a 640px card with 14px text
  lost in the window. Now ONE intro screen, at the stage's scale: card about 740 to 780px at a
  normal window and growing with it (never a small box on a big screen), heading 26px and up, body
  16px and up. A primary button never looks disabled while enabled: in flight it keeps its colour
  (`is-busy`), and only after about 300 ms shows a spinner and "Starting...".
- 2026-11-25 (intro, second pass): the owner rejected the first merged intro for two things: the
  title "Product Manager at Ochsner Clinic Foundation" was balanced onto two lines although it fit
  on one, and the facts ("5 questions · about 20 minutes · 30 seconds to prepare, 2 minutes to answer
  · 1 retake") were one lumped sentence. Fixed with the one-line title rule (§2), role and company
  on separate lines, and a four-item stat row. References: NN/g on chunking ("Presenting content in
  chunks makes scanning easier") and on scanning; the number-over-label statistic pattern (UK MoJ
  "numeric data", HubSpot "statistics", at most four side by side); HackerRank's test intro (duration
  and number of questions as separate facts); LukeW on aligning the primary action with the
  content's left edge; NN/g toggle guidelines (a switch must take effect at once, so this is a
  checkbox); Apple HIG ("Aim to keep titles short enough to display on a single line").
- 2026-11-25: **Live interview: the same stage as the recorded round** (owner: "give the live
  interview the same uplift"). Round 2 left its own green room, its boxed call and its gate card
  with four same-weight pills for Round 1's stage (§4). The paywall lists no plans and no prices:
  every paid plan includes live interviews, so the screen sends the person to the plans panel, the
  one place prices live. The call follows HireVue's live layout and the one-to-one view of Google
  Meet and Zoom: a large interviewer tile, a small self view, a centred row of round icon buttons,
  a red end button that asks first, a thin outline on the speaker (Zoom's green active-speaker
  cue). The intro's button says "Get started", not "Join interview": joining happens on the device
  check, and two "Join interview" buttons in a row would each claim to join.
- 2026-11-26 (Tracker lifecycle, approved by the owner; extends the 2026-11-25 board): the five
  columns stay. **To apply** fills itself (saved or tailored). **Applied** fills itself: after an
  Autofill the Browser pane is watched for ~30 minutes (or until it leaves the site: one page
  elsewhere is still read, the second ends it), and when the page changes after a navigation or a
  form submit, the model reads its visible text once (`shell-electron/applied_watch.js`,
  `/api/autofill/confirm-check`, cached per page, at most 12 reads a fill) and a confirmed page
  moves the card with today's date. The brain decides from meaning, never a word list. When it
  cannot tell, the card asks "Did you submit?" Yes / No ONCE per application (No keeps it in To
  apply). Interviewing and Offer are the person's drags. **Closed always says why**, one neutral
  lozenge: "Job closed" (the posting expired before an application; automatic, the free posting
  check runs over every To apply job), "Not selected" (a drag from Applied on, or the inbox),
  "No response", "Passed" (a drag from To apply, or Close). The panel's Status picker is the four
  open columns then a "Closed" group of the four reasons. An accepted offer stays in Offer with a
  green "Accepted" (the finish line); the panel asks "Did you accept it?" / "Mark as accepted".
  Thirty quiet days ask, as an amber lozenge and a panel question: "Still interested?" (To apply,
  only once the posting was checked open; Keep / Close, plus "Add job link" when there is no link
  to check) and "No response?" (Applied; Close as No response / Keep). A closed posting's panel
  says "This job is no longer open." with Remove, never Apply. Apply shows only with a usable
  link; otherwise the primary is "Add job link" (an inline https field), never a button that
  cannot work. Every other panel ends with a quiet "Remove from tracker": no confirm, an Undo
  toast for 6 seconds, and the card never comes back on its own (the person saving, tailoring or
  dragging it again does). The Closed column shows the last 14 days, newest first, with a quiet
  "Show older (N)" link under its cards; the header counts them all; a search and the Table view
  show everything. Old cards were given reasons once: archived = Passed, a closed posting = Job
  closed, rejected = Not selected.
- 2026-11-26 (owner decision): the Orb, the app's assistant, is the ONE floating thing in the app.
  Look: option B of the avatar study, a ball with a face (violet, blue #1E5BFF since 2026-12-16) in the pointer token --sj-pointer
  (#1E5BFF), 56 px (64 while it talks), a slow glow; states idle, attention (one bounce on a real
  nudge), thinking (eyes up, orbiting dots), talking, working (pulse ring during Autofill), needs
  you (eyes wide, a soft chime unless muted), celebrating (once: submitted, interview booked,
  resume saved), sleeping (quiet hours), offline (grey). Reduced motion keeps only the face and
  the glow. It lives in its own small transparent view above the app and the in-app browser
  (shell-electron/orb_view.js, the pane is native so nothing in the page can sit above it), bottom
  right of the window, docked to the Browser pane while that shows; drag with a 4 px threshold,
  the spot kept per anchor, Shift and the arrows move it, right click for Mute, Put back in the
  corner and Hide the assistant (2026-12-02: no double click on the Orb any more). ONE message surface at a time: during Autofill its bubble IS the Browser
  bar's status line (the same words and buttons; #bbFill hides while the Orb is on and comes back
  exactly as before when it is off). The bubble is blue with white words, one short line and up
  to three buttons, the line on top and the buttons under it on the right. Chat messages stay
  avatar-less: a click on the Orb opens his mini chat (2026-12-02, below; "Open full chat" there is
  the existing chat with what is waiting first and suggested questions as quiet ghost buttons). Nudges only from real data, at most 3 unasked
  bubbles a day, one per 30 minutes, never while typing or during Autofill, and the person clicks:
  the Orb never acts on its own. Off three ways: SJ_ORB=0, Settings, Appearance, or the broker's
  ORB_OFF remote switch. Rules: orb/rules.py.
- 2026-11-27 (Orb QA, owner): what the Orb says is always CONCRETE, one thing a line with one
  action: "Follow up with Acme (applied Nov 23)" [Draft email], "Practice for your Acme interview"
  [Practice], "Resume ready for Acme" [Apply], the top three one kind at a time, then "and N more
  on your Tracker" as a quiet link. Never a total ("40 things wait on you"). The badge counts at
  most those three. The Orb never covers the pointer, the field it names, the needs-you field, the
  site's Submit or the app's own chat input: it glides to the nearest free spot (the smallest
  step first) and back. Pointer labels always stay whole inside the pane (left under the arrow,
  or above it). Celebrations: the Orb hops once per confirmed submit, plus a short click-through
  confetti burst over the window (light for a routine submit, bigger for the first application,
  every 10th, an interview or an offer); none with reduced motion; off in Settings, Appearance,
  Celebrations.
- 2026-11-26 (owner, watching the Orb on a real Stripe form): the apply agent's guided ask names
  the item in plain words like the guided Autofill does, "1 needs you: remote or office?" (common
  questions by meaning, else the page's words cut at a word; the full question is the tooltip),
  and the pointer on the field says what to do ("Pick one, it moves on by itself"). A list picked
  on the page closes and the ask moves on by itself; after the last one the pointer rests on the
  site's Submit with "All done. Press Submit when you're happy". Remote, hybrid or office is a
  standing preference: asked once, kept in Memory (Where you want to work, Edit / Forget), reused
  on later forms by meaning.
- 2026-12-02 (owner: "the job board [should] cover the whole app screen when the user clicks Apply
  ... such that we can keep the orb on the application screen"): **Apply mode.** Every Apply (the
  resume chat's Apply, the Tracker's Apply, the Orb's Apply; all run `aaFill`) gives the job site the
  whole content area right of the side menu. The side menu stays (it is the app's constant place and
  costs 104px); the side panel's tabs, close, grip and the right icon rail step aside, so the
  Browser bar is the only chrome: "Back to my resume" on the left (a back link named for where Apply
  was pressed: Back to Tracker, Back to Jobs ...; never a close), a hairline, the site's back /
  forward / reload, the address (compact, 560px), then Resume, Autofill this page and Open in
  browser at the right end. Back returns to the split exactly as it was: the page underneath is never
  re-laid out while covered, only made inert, so the chat's session and scroll are where they were.
  Resume opens the tailored resume (PDF and Download) as a drawer from the right, under the bar,
  about a third of the site area (`max(420px, 36%)`, so it is the same size at 76% zoom); the native
  pane ends where the drawer begins (the site stays live beside it); Escape, its x or a click outside
  (on the bar, or on the site) closes it. Escape never leaves Apply mode (forms use Escape). The Orb
  docks to the visible site and keeps dodging what it must not cover. Opening the Browser by hand
  stays beside the chat (looking something up while you work); an expand icon at the end of its bar
  gives the application the whole screen again. Another page opened in the app returns to the split;
  the session remembers Apply mode (cleared by Back), so the Orb's pick-up lands back on the full
  site. Research: agent browsers (Claude in Chrome, Gemini in Chrome, Simplify) give the site the
  space and put the assistant on top or at the side; a floating helper must never cover the control
  in use; switching views costs attention (NN/g, serial task switching). Rules:
  ui/static/apply_mode.js. Measured on a hidden window at 1893x1183, 100% and 76% zoom, light and
  dark: pane 104..1893 x 45..1183 (79..1893 x 34..1183 at 76%), with the drawer the pane ends at the
  drawer's left edge (1249 / 1240 points). Screens: code/orb-assets/review_apply/.
- 2026-12-02: Saved sign-ins. A job-site sign-in that worked in the Browser is saved by itself, with
  no prompt and no line (the owner, after a live check: "I don't think we need to ask, just save
  it"); a changed password replaces it. Settings, Applying lists them as quiet surface-2 rows
  (company over username, "Used Dec 2", Remove, the only control), never a password, and "Sign out
  of all job sites" asks in its own row ("Sign out of every job site now?" Cancel / Sign out), never
  a dialog. Any line about a site names the company the app knows, never its host. A toast never
  repeats a line the bar (or the Orb's bubble, which stands in for the bar while the Orb is on)
  already shows. Desktop app only.
- 2026-12-02 (owner approved): **the Orb's mini chat.** ONE click on the Orb opens a small chat panel
  next to him; there is no double click anywhere on the Orb (hidden from people, fires by accident,
  Baymard: over half of users 40+ double-click links, and it made every single click wait 240 ms).
  The second click of a habitual double click is ignored, never a toggle back. Cmd+J (Ctrl+J) toggles
  it from anywhere in the window, the site in the pane included; Escape or its x closes it. Reference:
  Chewy's "Scout" widget and Intercom's launcher. It is NOT a second chat (split histories annoy
  people, ChatGPT's companion window): it shows the last eight messages of the chat the person is on
  (the resume chat, or the assistant), and a line typed there goes through the main chat's own send,
  so it shows in both. The panel (340 px, the app's card: surface, hairline, 14 px radius): his face
  cropped from the rest still and his name on ONE line with the chat's name as a quiet second line,
  "Open full chat" (a link, to that chat full size; in Apply mode it goes Back to the split first),
  the x; the messages (the person's words as the near-white pill, his as flowing text, a message's
  own buttons under it, three at most); his status line folded in as the last row (the blue bubble
  with the same words and buttons: the bubble and the panel are one thing, and a click on the
  bubble's words opens the panel at that row); quick replies for what is happening, three at most
  (filling: Pause, only when the run has a Stop, which then leaves the row so one action has one
  control, and "Why did you skip that?" once something was left; idle on an application: "Continue my
  application"; a job open on Jobs: "Tailor for this job", "Similar jobs"; nothing going on outside a
  resume chat: "What's waiting on me?"); "Ask anything" with the near-white Send. It lives in the
  Orb's own view; the Orb never moves for it (2026-12-03, Kofi: "stop shifting the orb around"):
  over what the app reports it would cover (the chat's input box) it folds at once to ONE line (the
  latest words, Open full chat, the x) and opens out again only after it has fitted for 1.2 s. A press beside the panel (the view's clear part) goes on
  to the site under it. It never opens by itself (Clippy's lesson), and it takes the keyboard only
  when the person opened it; new messages never move the focus; closing gives the keys back to the
  site or the app. The Orb's menu: Mute sounds, Put back in the corner, Hide the assistant (the old
  "Turn off", same switch as Settings). Rules: ui/static/orb_chat_core.js, ui/static/orb_chat.js,
  shell-electron/orb_view.js (chatCompact). Screens: code/orb-assets/review_minichat/.
- 2026-12-02 (learn from your answers): what the person answers on an application page is saved
  when they move on and reused on later forms, SILENTLY (owner: no "Learned N answers" line, no
  "from your earlier answer" words on the pointer or the bar). The only place it shows is the
  memory page's Other answers: the row's meta line says where ("You, on jobs.example.com, Dec 2"),
  a dashed "Learned" tag (the Drafted tag's grammar, with a tooltip), and the row's existing Forget
  removes it. Self-identification answers stay behind Show as before.
- 2026-12-03: While a resume builds, the chat shows ONE live line (Kofi: "the way Claude Code does
  it"), replacing the 2026-11-09 growing ✓ checklist: the act spinner and the step it is on now, a
  short plain present-tense phrase ending in "…" ("Crafting bullets in the job's own words…",
  "Fitting the page…", "Compiling the PDF…"), keyed by the engine's verb in `BM_NOW` (app.js, locale
  keys `bm.now.*`; tests/test_build_line.py fails when an engine verb has no line). The next step
  REPLACES the line with a 0.24s fade-in (none under prefers-reduced-motion, where the spinner is a
  still dot); finished steps leave nothing behind. When the build ends the line goes and the summary
  row takes over; the past-tense steps stay where they were, inside that row's chevron. An error is
  the usual flag-coloured chat line. Engine summaries must read as one sentence after their verb in
  the past tense ("Fitted the page and kept the new version, ..."), never "verb kept: ...".
  Screens: docs/design/build-line/contact-sheet.png (1893x1183 dark and light, 390 wide).
- 2026-12-03 (after applying): when the site's own confirmation marked an application Applied (the
  sent detector fired AND the engine matched the record: `assist:applied` with `matched: true`; or
  the apply agent's run ended on the confirmation: a `submitted` line with `confirmed: true`, e.g. the
  builder's Apply), the Orb puts his computer away and celebrates once (the ribbons), then after 3 s the Browser and Apply mode close and the Tracker opens full
  width with that card ringed in Applied (`.is-just-moved`, a --good ring that fades; still under
  reduced motion) and one toast, "{Company} moved to Applied", whose action "See the page" reopens
  the Browser (the page is kept, never thrown away). No prompt, no dialog. Never on a less sure
  signal (no match, the agent's "no confirmation" send, the person's "Yes, I sent it", a quiet Auto
  run); the close never under a visible batch (it opens its next job in the pane), and not if the
  person opened another page or closed the Browser during the wait
  (ui/static/after_apply.js). Home's Today strip leaves out every job acted on (applied,
  interviewing, offer, rejected, closed), by the record's job key and its address, and refills from
  the next roles; the Jobs page keeps them with a quiet outlined "Applied" tag (`.fr-applied`, in
  place of the "Your resume · N%" chip). Pattern: a recommendation feed drops what you acted on, a
  search list marks it (LinkedIn marks "Applied" on search cards; people install extensions to
  hide them, which says hiding belongs only where the list is a suggestion).
- 2026-12-07: **The resume workspace** (`ui/static/resume_workspace.js`, rules in `resume_guard.js`).
  A finished chat build lands on a Ready view (the real page picture, a "Ready to send" card, Back
  to chat / Download / Edit / Apply as the one primary). Edit opens Outline | the page | Fit. The page
  is the compiled PDF (`/api/cv.png`) with clickable line boxes from `/api/session/layout`; the
  outline and the page select together. Guardrails: typing past a line's space is undone with "Line
  full. Shorten something to add more." (aria-live polite); a long paste is kept, its extra words
  marked, with "Over by N words" and "Cut the marked words"; Apply is aria-disabled with "Fix 1 line
  to apply" and names the line; "Add a line" and "Add a section" stay visible, greyed, with the
  reason on hover and focus. No control without an engine route behind it (no "Shorten to fit", no
  per-line hide or reorder yet). The workspace is full window width (no 1680px cap), and an engine
  without the layout route keeps the old editor.
- 2026-12-07 (supersedes the Ready view and the three-column workspace): the resume editor is ONE
  screen, direction A "Toolbar on top" (Kofi picked it from three mockups after rejecting a text-heavy
  rail layout, a page with a floating dock, "nothing tells me it is a page where editing happens", and
  a card rail, "looks like a word matching page"). Rule: the editing tools are in view from the first
  second and job match is secondary. Top bar (back, role, Versions, Download PDF, the one primary
  Apply), then a row of tools that are always a word with an icon (Undo, Redo, Edit text, Rewrite,
  Shorten, Move up, Move down, Hide, Add line, Jobs and projects, and "Job words n of m" at the right),
  grey with "Click a line first." until a line is clicked. A click on a line puts the cursor in it. One
  panel at the right, closed until asked for (Job words, Jobs and projects, Versions). The page sits on
  a quiet canvas at a real zoom (minus, percent, plus; the percent fits the whole page). Violet is the
  AI's colour (Rewrite, Shorten, a draft with Use this / Try again / Keep mine), amber marks a reworded
  line (named once under the page: "Reworded for this job"), green a job word that is on the page.
  First-click test fixes: "Sections" became "Jobs and projects", "Job match" became "Job words",
  "Download" became "Download PDF", "Add line" opens the job's missing words plus the Orb, Hide says
  where the line went. Screens: docs/design/workspace/a-*.png.
- 2026-12-07 (night): One editor, no second one. The workspace no longer links to the old side-by-side
  editor ("Names, dates, headings" is gone from the menu and the panel foot). A name, an employer, a
  title, a place or a date is clicked and typed over on the page like a bullet line, saved through the
  same field and date routes, and is a step for Undo. With one selected, the bullet tools are grey and
  say "This tool works on bullet lines." Change template opens the picker and its Back returns to the
  page being edited, not the chat. Not yet on the page: section headings (they come from the template),
  and a field the page does not show as typed (a link shown as "In").
- 2026-12-07 (night): The small chat is the chat. The Orb's mini chat has no "Open full chat" link, the
  editor's back link reads "Back" and returns to the page the person came from (Home, Resumes, Jobs, the
  Tracker), and the editor's "Write a new line" opens the mini chat with the words to start from in its
  box. Nothing in the editor or the mini chat leads to a full-page chat. Still owed: the first build of a
  resume (Start tailoring, Tailor and apply, New Resume) still runs on the old chat screen.
- 2026-12-07 (night): No full-page chat while a resume is built either. Every start, reopen and return
  (Start tailoring, Tailor and apply, New Resume, Continue tailoring, a template switch, a variant, the
  assistant) goes through showBuild: the resume page, showing its page when there is one, else a
  building state (Back, the role and company, a blank sheet with ONE live line of what the Orb is doing,
  Upload a file, the tools grey with "Your resume is being written."). The conversation is the Orb's
  small chat: it opens for the person's own start, shows every button and chip of a message and a long
  question in full, and has a Bigger / Smaller button (a wider panel, never the window). With the small
  chat shut and a question waiting, the sheet shows Answer. Without the Orb (switched off, or the app in
  a browser) the same chat sits in the page's right panel. The paste gate sits over the resume page.
  The old chat screen's markup stays in the page as the chat's home and is never shown; a test fails if
  any code calls showView("builder").
- 2026-12-08: No separate "Paste the job description" page. New Resume (after its template), a link
  that could not be read, and "Reuse for a similar job" all land on Home with its own box empty and
  focused; a one-line note above the box says why when there is a reason. What is typed there then is
  the job, whatever its length.
- 2026-12-07 (night): The Orb's chat copies Chewy's Scout (Kofi's reference), measured in his Chrome:
  360 wide, as tall as the window allows above the Orb (19 from the top), radius 24, white, soft shadow,
  no border; a 69 px header (36 px round face, name 18/600, close); bot words in a pale blue bubble,
  the person's in a grey one on the right; offered answers as white pills one per row (radius 30); a
  floating 48 px input pill at the foot. No Bigger/Smaller switch: it was never asked for. Lesson: a
  named reference is the spec; measure it and copy it, and propose any extra control first.
- **2026-12-07 - Everything on the page is edited in place (PR "page-edit-all").** Section
  headings, the contact links, the summary, each skills line and the Interests line open the same
  edit box on their own words as a bullet or a title does; there is no second editor. A heading
  types in its own bold small capitals at its own size and saves a rename for this resume only
  (empty gives the template's heading back). A link's box shows the full address over the word the
  page prints ("In", "GitHub"); the word stays the template's choice, and an empty address removes
  the link. A skills line is "Category: items" in one box. The Interests box shows the person's
  own interests; hobby words folded in from their activities stay with those activities. With any
  of these selected, Edit text is on and the bullet tools say "This tool works on bullet lines."
  Undo of a skills line puts the whole Skills block back, since one term lives on one line.
- 2026-12-07 (night): Tailor & apply keeps the person where they clicked it (Kofi: "why not stay on the
  job board ... and just use the bubble updates on top of her head"). NN/g: let long processes run in the
  background; a spinner alone does not tell people whether to wait. With Maud on, the build runs in the
  background: the bubble over Maud is the build's one line (the step with an inline spinner; a waiting
  question's own sentence with Answer, plus one look and one chime; "Your resume for X is ready." with
  Open and Not now), and the job's own button says the same (Writing your resume..., Answer Maud's
  question, Open resume). Done while still on that page: the resume page opens. Moved on: never
  pulled away, the bubble offers Open. The bubble steps aside while the small chat or the resume page is
  on screen. Maud's chat has the old chat screen's upload (Scout's left icon in the input pill, same
  file types, same route, drop on the panel too). Without Maud the building page shows the build as before.
  e2e: shell-electron/e2e-maud-bg.mjs. Screens: docs/design/maud-bg/.
- 2026-12-07 (night, supersedes "Answer Maud's question"): No questions while tailoring from a saved
  profile (Kofi: the button should say Tailoring, and a real question is asked in the bubble with a place
  to answer). The click on Tailor & apply IS the "build it from my profile" answer, so a saved profile
  builds at once (the old "anything new, or should I tailor what I have?" opener is skipped). The job's
  button only ever says "Tailoring..." (spinner) until "Open resume", including the moment the page
  is opening. A real question (someone new with nothing saved, or a template section the profile lacks)
  stops the step updates: the bubble shows Maud's own sentences (whole sentences, never a cut word), a
  "Type your answer" box with Send, "Leave it off" for a missing section, "Upload a resume" only for
  someone new. After an answer the bubble says "Reading your answer...". Opening a finished resume never
  opens the chat by itself.
- 2026-12-08: A job pasted in Home's box is written in the background the same way: Home stays on screen,
  Maud's bubble says the step, the resume page opens when it is done (or the bubble offers Open if the
  person moved on); a failed start is a toast, not a line in a hidden chat. The Tracker no longer calls a
  built-but-unsaved resume "Tailoring": its card says "Resume ready" and its button "Open resume".
- 2026-12-08: The Browser is never side by side with a page (the owner: "why this side by side view when we
  stopped it !"). Autofill this page entered no Apply mode, and Back (or another page opening) left Apply
  mode with the site still beside the resume editor. Now opening the Browser by any route (the rail, a
  link, Autofill this page, Apply) is Apply mode, the site over the whole content area, and leaving Apply
  mode closes the Browser. Supersedes the 12-02 "Back returns to the split" and "opening the Browser by
  hand stays beside the chat".
- **2026-12-08, the free trial in the app (owner's pricing change).** No monthly free plan: one trial
  (3 tailored resumes or 7 days), started by the email-code sign-in. Before a trial and after it the
  Jobs page is a PREVIEW (modelled on Migrate Mate's page for people who have not paid): the first 10
  jobs of the search as normal full cards, no blur anywhere, no page numbers; a count line under the
  filters ("Showing 10 of 254,813 jobs that sponsor visas", at the right "Start your free trial" or
  "Your free trial has ended. See plans"); one primary "Get all 254,813 jobs" under the 10th card;
  every filter still works; the saved-searches row shows one locked pill ("Daily alerts for new
  sponsor jobs come with a plan") and no "Save this search"; a job opens in full but its main button
  (detail and sticky header) reads "Sign up to apply" and View posting is gone. Maud's chat, Autofill,
  assisted apply and the apply agent are paid only, the trial included: a click opens the small plan
  prompt (one heading, one line, one button), never an error; without a plan the resume chat sits in
  the resume page's own panel, as with Maud off. One quiet trial line on Home and Jobs ("Free trial: 2
  resumes left, ends Dec 15"; from 24 h before the end "Your free trial ends tomorrow"). No own AI key
  anywhere in the official app. Words and rules: ui/static/trial_core.js.
- **2026-12-08, sign up first (owner).** No in-between preview after install: the official app opens
  on the existing sign-in screen, before Home, whenever the account has no email (confirming one starts
  the trial, no card). In that mode (`.signin.is-first`) the title is "Start your free trial" with one
  `.signin-sub` line "7 days free. No card.", the close button is gone and Esc does nothing; the rest of
  the screen is unchanged. The engine decides (`/api/account/status` `signup_first`) and paints it from
  the first frame; an email account, a running or ended trial, a plan and the community edition never
  see it; signing out shows it again; the broker unreachable still shows it. From the account menu or a
  gate any other time the screen stays "Sign in to SponsorJobs" with its close button. After the code it
  lands on Home with the trial running. e2e: shell-electron/e2e-signup-at-launch.mjs.
- 2026-12-08 (legal rewrite, no promises): the privacy policy (site/privacy.html) is the ONLY place
  that describes data handling. No reassurance copy anywhere in the app, emails, bot or extension:
  no "stays on this computer", "never", "only", "not kept", "no facial analysis", "nothing is sent".
  Keep the instruction, drop the reassurance ("Check it and click Submit.", not "...I never submit
  for you"). The interview intros carry no privacy points; the bottom "Local." line is gone and the
  bar shows only while the update note does. Suppliers are never named in the UI.
- **2026-12-09, trial notice and the job load error (owner disliked both).** Home has NO trial line
  any more (supersedes "one quiet trial line on Home" of 12-08; Jobs keeps its line and count line).
  A trial that really ran out (`ended_reason` time or resumes) gets ONE small dialog the first time
  the app sees it, the existing plan prompt (`trial_notice`): "Your free trial has ended", "Choose a
  plan to keep using SponsorJobs." (owner 12-09: standard wording; never "A plan keeps you
  tailoring", it sounds like tailoring is all we do), See plans (the one primary) and
  Not now; remembered per account in localStorage (`sj.trialNoticeSeen.<email>`) once it closes by
  any way (buttons, x, Esc, outside); never over another dialog, the sign-in screen or the interview
  stage. An account that never could have a trial here (`paid_before`, `email`, `device`; the engine
  now keeps `paid_before`) never hears "trial ended": no dialog, "Choose a plan" in the sidebar, on
  the Jobs count line and in the plan prompt ("Choose a plan", "Get full access to SponsorJobs."). The plan's status lives at the bottom of the 104px
  rail above the profile picture, two centred muted lines, never the accent: "Free trial / 2 resumes
  left" (or "Ends tomorrow"), "Trial ended / See plans", or one "Choose a plan"; nothing on a plan;
  a click opens the plans (`SJTrial.sideStatus`). A job list that cannot load is ONE centred block
  (Primer / Polaris / ContentUnavailableView empty state): a grey wifi-off icon, "Couldn't load
  jobs", "Check your connection and try again.", one outline "Try again" that spins and disables
  while it retries. On Jobs the board is cut to the window while it shows (`fitFeedFail`) so the
  block sits in the middle of the visible list area with no page scroll; the count line is quiet
  and no detail pane shows; the filters stay as they are (a filter change is also a retry, and
  hiding them would make the page jump when the list returns). On Home it sits in the middle of the
  roles area under its heading. Measured with getBoundingClientRect at 1893x1183 and 2490x1556 (76%),
  dark and light: dialog and blocks centred to 0 to 1 px. e2e: shell-electron/e2e-trial-notice.mjs.
- **2026-12-09, second pass: Upgrade in the header, a bottom fade, a rail that matches the theme.**
  Supersedes the sidebar plan status above. No app puts an upsell in a narrow icon rail (ChatGPT
  free: a quiet "Upgrade" top right of the header, the plan in the profile area; Figma: a "Free"
  tag), so the rail has NO plan pill and the avatar's tooltip names the person, never the plan.
  ONE quiet ghost button "Upgrade" sits 10px left of "+ New Resume" on Home, the same height
  (`.home-head-acts` stretch), never the accent, for any account without a plan, the running trial
  included (`SJTrial.upgradeShown`); it opens the plans; a head under 340px drops it (container
  query). The profile menu's FIRST item is "Choose a plan" without a plan ("Your plan" goes back
  after My profile on one); a running trial's status is the muted line under "Free trial" in the
  menu head ("2 resumes left", "Ends tomorrow"). The trial-ended dialog is unchanged. The empty
  bottom strip is replaced by a 40px mask-image fade (`.edge-fade.fade-more`) on Home's roles and
  on Jobs' page and list, only while there is more to scroll (`edgeFade` in app.js), lifted over the
  list's sticky pager and the update note; at the end nothing fades the last row. Not on the
  builder, package, resume or split views. The right icon rail and the side panel's head use the
  left sidebar's `--sidebar` surface, a `--border` hairline on the inner edge, muted icons and
  token hover/active states (no hex). e2e: shell-electron/e2e-upgrade-fade-rail.mjs.
- **2026-12-09, the profile menu's status line (owner, on PR #460): there is NO free plan**, only the
  free trial and the paid plans ("preview" is internal). The menu head has no grey box in any state,
  just a plain line under the email: "Free trial" with what is left under it (muted), "Trial ended"
  (a trial that is over: time, resumes, email, device or no reason), "Plan ended" (`paid_before`),
  or the plan's name (with its usage and renew lines). Nothing before any trial. "Choose a plan" is
  the first item whenever there is no active paid plan. Never "No plan" or "Free plan" anywhere in
  the UI (`SJTrial.menuStatus`; the old `trial.noPlan` / `upg.freeName` keys are gone).
- **2026-12-09, the account menu redesign (owner-approved, after ChatGPT, Claude, Slack, Apple HIG and
  Baymard).** Head (superseded by the fourth pass below): the profile name in bold (else the email in bold), the email muted under a
  name (never twice), no "Signed in" label, then the plan status line. Then three groups, six
  items: [Upgrade plan, or Manage plan on an active paid plan, same first place, both open the
  plans] / [My profile, Settings, Language >, Help] / [Sign out]. "Lock app" joins the last group
  only once a passcode is set (`paintLockItem`). "Change photo" left the menu: it is a small
  ghost action with the picture on My profile (`#memPhoto`). "Help and support" is "Help" in the
  menu (the panel keeps its heading).
- **2026-12-09 (PR #460, fourth pass: matched to Claude, ChatGPT and Gemini; superseded by the fifth pass below).** Kofi found the
  menu head boring and wordy. The plan now sits as one short word UNDER the sidebar avatar, in
  the nav labels' exact type (11.5px, 500, `--muted`, one line): "Free trial", "Trial ended",
  "Plan ended", the plan's short name ("Standard"), nothing before any trial (`rail.*` keys, all
  fit the rail in every language at 76%). The menu's top line is the email ALONE, small and
  muted; no name, no status, no "left" counts, no renewal line (renewal and Cancel live on the
  plans screen, reached by "Manage plan"). "Upgrade plan" and the header "Upgrade" carry a
  four-point sparkle in `--spark` (the editor's AI violet); "Manage plan" a plain card icon.
- **2026-12-09 (PR #460, fifth pass, Kofi's calls).** Under the sidebar avatar: the person's
  FIRST NAME in the nav labels' type ("Account" without one), one line, never wrapping. A long
  name fades at its right edge (a mask, never an ellipsis) and, on hover or keyboard focus,
  scrolls once to its end at about 30px a second, holds a second and comes back; under reduced
  motion it stays put and the tooltip (full name, else email) carries it. The menu opens with a
  Google-style account card: the avatar (36px), the email (13px, ink) over the plan (12px,
  muted: "Free trial", "Trial ended", "Plan ended", "Standard plan"; none before any trial). The
  two avatars always match: the photo, else the grey person icon. NEVER letter initials. NO
  sparkle or star icons anywhere for Upgrade (they read as "AI"); "Upgrade plan" uses the
  neutral up-arrow circle. The Home header shows ONE button: "Upgrade" (filled, plain word, in
  New Resume's place) without a paid plan, "+ New Resume" on one. A new resume still starts
  from Home's paste box and the Resumes page's templates.
- **2026-12-09, third pass: plans, renew wording, school email only.** Words follow the account
  state like real subscription apps; only someone with NO account hears "Sign up". A trial that
  ended (or none allowed here) says "Upgrade" ("Upgrade to apply" on a job). A cancelled plan
  (`paid_before`) says "Renew" everywhere: header "Renew", menu line "Subscription cancelled",
  menu item "Renew plan" (a neutral circular arrow), "Renew to apply", "Renew plan" on the Jobs
  count line, "Renew to ..." lock headings, and its own once-only dialog "Your subscription was
  cancelled / Renew to keep using SponsorJobs. / Renew". "Plan ended" is gone. The plans panel
  never says a plan is not on sale, and a checkout that cannot start says so in ONE line under
  the button after the click ("Checkout isn't available right now. Try again in a little
  while."). The student check is the school email only (no graduation month); the price holds
  12 months, then the Student button reads "Confirm student email". NO stars or sparkles anywhere:
  the Standard card wears a briefcase like the Student cap, Save / Saved a bookmark, a default
  saved search a pin. The state-by-place words live in trial_core.js (who, applyLabel,
  headerLabel, menuItem, sideLink, cancelledNotice).
- **2026-12-09, plans screen, fourth pass (Kofi: "text text text everywhere... is this how
  ChatGPT, Google, Claude present theirs").** Built against his captures of ChatGPT's "Upgrade
  your plan" and Claude's plan picker. The plans view is FULL WINDOW on the page background, X
  top right, Esc closes. The block (title + cards, or the student step with its "< Plans") sits
  in the MIDDLE of the window, both ways; a window too short for it scrolls from 48px down
  rather than clipping or sliding under the X. ONE centred title, "Upgrade your plan" (30px, 600), nothing under it.
  Two equal cards, 350px each, 18px apart, 16px radius, 28px padding, hairline border, no colour
  or badge difference. Each card: a 40px outline icon, the name (20px), the price ("$29" at
  32px, then a muted "/ month"), ONE full-width 40px button ("Get Student" / "Get Standard",
  10px radius), one tiny muted line under it ("Cancel anytime", like Claude's "No commitment ·
  Cancel anytime"), a hairline, then the four ticks. NO subtitles ("For students"), NO renewal
  terms paragraph, NO consent checkbox, NO disabled button, NO footer line: Stripe's checkout
  shows the full renewal terms and its consent next to its pay button, and the "Get ..." click
  is what the broker records as consent (the app sends `{interval, consent: true}`). The plan
  someone has: its button becomes an outlined "Manage plan" (Stripe's customer portal: cancel,
  resume, card, invoices) with "Renews Dec 29" or "Ends Dec 29" under it; no "Current plan"
  badge, no green border, no grey "Your plan" box, no counts. The STUDENT CHECK IS ITS OWN STEP
  (Spotify, Apple Music, Google): "Get Student" swaps the cards for one centred 360px column:
  "< Plans" back link, "Confirm you're a student", the school email, Continue; then "Enter the
  code we sent to {email}" (one line), the code, Confirm, "Use another email"; on success
  Stripe's checkout for Student starts by itself. A verified student skips the step. Fewer
  words wins: about 67 words on the whole view, below ChatGPT's and Claude's.
- **2026-12-09: Pay as you go, Standard, Pro, and the top-up pop-up.** When the broker offers
  Pro or credit packs the plans view has THREE cards: Pay as you go first (Sonix puts its
  per-use card beside the plans), Standard, Pro. Student leaves the cards for one line under
  them (Google One's student line): "Students get Standard for $29 a month." + "Confirm student
  email"; once verified the Standard card shows $29 with a small "Student price" tag. Pro reads
  "Everything in Standard, plus:" (ElevenLabs) then its numbers from the plan data; it never
  claims a better model. ONE filled button per screen (Google One): "Get Standard" without a
  plan, "Switch to Pro" on Standard; everything else outlined. The credit card: $1.50 / resume,
  the three amounts as a segmented row, an outlined "Buy $15 credit", "Balance $30" under it,
  then what it costs, "Use your credit within 12 months" (never "never expires") and one crossed
  row for what needs a plan. Running out (402 out_of_credit) opens a small pop-up at the point of
  need (Lovable, LobeHub): heading by the broker's `cause` (the month used, the trial ended, or
  "Add credit to keep going"), one line with the price and the balance, the amounts, Buy, and a
  quiet "See plans". A credit-only account whose resume AI is used gets one line, in Maud's chat
  when the chat is where it happened. Cards stay level (price, button, features, height) in every
  state, and the view fits without scrolling at 1440x806 and 1893x1183, 100% and 76%. With
  neither Pro nor credit on offer (an older broker) the two cards are unchanged.
- 2026-12-15, the sign-in art panel (owner, like Rive's login): the sign-in screen is two halves.
  Left, a light panel (#fff, the video's own background as Chromium draws it, so no seam) with the
  owner's walking character (`ui/static/media/signin-walker.mp4`, a Higgsfield clip: never redraw,
  warp or re-animate it, only place it) at `object-fit: contain; object-position: 50% 100%`, so
  the whole frame shows, the character on the bottom edge and reaching the window edges. The panel
  stays light in the dark theme. Right, the card exactly as before, centred; the close button top
  right. It plays only while the screen shows (app.js follows the screen's `hidden`), never under
  reduced motion (first frame), and is decoration only (aria-hidden, no controls, not focusable).
  Below 900px wide the panel goes and the form is as before. Pinned by tests/test_signin_walker.py.
- 2026-12-15, the job pane ("At a glance", owner approved the live mock): the Jobs page's right
  pane is drawn by `ui/static/job_pane.js` (styles under `.pz` in styles.css). Header: logo,
  company with its industry under it, then the "..." menu (Not interested), the bookmark and ONE
  filled button (Tailor & apply); the title; one grey meta line (the feed's category, "Posted ...",
  View posting, and any "Tailored ... sent ..." line). Body in two columns: the ad on the left,
  split into What you'll do / What you need / Nice to have with a "Key parts | Full ad" switch
  (the full ad keeps every section; nothing is rewritten, only spacing and sentence-case
  headings), and a quiet facts column on the right: At a glance (Visa, Pay, Place, Type, Level,
  Experience, Education: each row only when the ad plainly says it, never guessed), Skills (You
  have / Missing from the resume match, "How do I close these gaps?" opens the plan in place;
  without a resume the ad's skills and "Add your resume"), Benefits. The visa record and Past pay
  wait closed at the bottom of the ad and open in the pane only; every visa figure carries its
  window ("395, 2020 to 2023"; denial rate over the same years; green cards from the per-year
  certifications), and a fiscal year the data holds only part of is left out of the bars. Under
  ~880px of pane the columns fold: three facts in one row above the ad, the rest below it. The
  facts come from `sourcing/glance.py` (in /api/jobs/detail `glance`), tested in
  tests/test_glance.py; the pane's own logic in tests/js/test_job_pane.js.
- 2026-12-16: Sheets slide; they never just appear. Kofi: the Tracker drawer "just appears", and a
  narrow job pane needs a button to slide At a glance in. Cause, measured per animation frame: the
  Tracker panel (`#trkPanel`, `.trk-panel`) only flipped `hidden`, with no transform and no
  transition, so it went from display:none to fully in place in one frame (open and close). Now
  ONE helper, `ui/static/slide_sheet.js` (`SJSlide.slide(sheet, scrim, open, {now, onHidden})`),
  times every right-edge sheet: unhide, add `.is-in` two frames later (adding it in the unhide
  frame lets the browser skip the slide), drop `.is-in` and hide on the sheet's own transitionend
  (or a timer), and a re-open mid-close re-targets from where it is. The CSS owns the look: the
  sheet's rule is "out" (`translateX(100%)`), `.is-in` is "in", 340ms on `--ease`, the scrim fades
  in step and lets clicks through while it fades out; under prefers-reduced-motion it is a 160ms
  cross-fade. The Tracker panel, the Applications drawer and the job pane all use it.
  Job pane, folded (under 760px of pane): the fact row stays above the ad; a quiet outline "At a
  glance" button (panel icon plus label, the icon buttons' 36px height; the accent stays on
  Tailor & apply) sits in the HEADER, left of the "..." menu, not at the end of the fact row: at
  Kofi's 1214px window the pane is 601px and the three facts already take ~500px of its 545, so
  the button would wrap onto a line of its own, and the sticky header keeps it reachable while
  reading the ad. Under 560px of pane it drops its label (the name stays as aria-label). It slides
  the whole side column in from the pane's right edge, INSIDE the pane (`min(320px, 90%)`), over a
  scrim on the rest of the pane, with a close X, Esc, a scrim click, focus to the X and back to
  the button, Tab kept inside, scrolling inside the sheet. The column node itself moves into the
  sheet and back after it slides out, so the facts, skills, gaps plan and benefits exist once.
  Skills and benefits no longer repeat under the ad (`.pz-nar-bot` removed): say a thing once.
  A new job or a pane grown past the fold closes it at once. The sheet sits in a sticky
  zero-height dock at the top of the pane's scroll whose inner box clips it, so a sheet waiting
  off the edge never adds a sideways scroll. Wide panes are unchanged. tests/test_slide_sheet.py
  and tests/js/test_slide_sheet.js.
- 2026-12-16: Maud's chat zooms out of Maud and back into Maud (Kofi, after OJO's Glim on ojo.art).
  Before, a click on Maud put the panel ABOVE Maud and it faded up 6 px; the panel took extra room
  beside Maud. Now the panel takes Maud's spot: Maud is hidden while the chat is open and shows again,
  at once and in the same place, after the close. Copied from OJO, measured: open `.39s
  cubic-bezier(.2,.8,.2,1)` from `scale(.075)`, opacity 0 and a round shape (opacity .9 by 22%) to
  the panel's own radius; the panel's words wait until 24% then fade in (`.39s ease-out`); close
  `.31s cubic-bezier(.4,0,.8,.2)` back to the small round shape (opacity .6 at 70%) with no clicks.
  The origin is Maud's centre relative to the panel (`--oc-ox` / `--oc-oy`), from the view's bounds
  and Maud's box the shell sends after every resize (`orb:view`, `viewInfo` in orb_view.js). The
  native view resize never lands mid-animation: open = hide Maud in place, one frame later lay the
  panel out unseen so the view grows, start the zoom only when the page fills the new view; close =
  zoom out, then hide the panel so the view shrinks, then show Maud. Phases sit on `#orbRoot`
  `data-chat` (closed, hiding, sizing, opening, open, closing, returning). Reduced motion: the same
  steps, no zoom. Maud is never drawn or animated, never moves: open and closed, the shell's ball box
  is the same, and the open panel is clamped inside the window wherever Maud was dragged. The panel's
  design is unchanged (Scout), except its height: with Maud no longer under it, it runs from 19 px
  under the window's top to Maud's corner (`room.h - 47`, still 380 to 760). Verified in the real
  app over CDP, every frame logged, at 1214x806, 1440x806 and Kofi's 76% (plus 68% for a 1184 px
  high page), light and dark, Maud bottom right and dragged up-left: 23 zoom frames open, 19 close,
  no frame where Maud or the panel shows at a stale view size, Maud back on the same point. Tests:
  tests/js/test_orb_chat.js (the zoom, the reduced-motion path, Maud never moves).
- 2026-12-16 (owner approved, mock R): a job with many places never prints the whole string. One
  formatter (ui/static/places.js) splits on the feed's own separators (";", "|", new line, " / "),
  writes US places as "City, ST" from every board spelling ("Atlanta, Georgia", "Illinois - Chicago",
  "Denver, Colorado, USA"), remote entries as "Remote (US)" / "Remote (California only)", drops exact
  repeats and keeps any part it cannot read as written. The person's own city (the saved profile's
  address, /api/profile `city`) goes first, else the place the Jobs location filter names, else the
  first US place listed. Cards (Jobs list, Home Today) read "Chicago, IL +12 more" in the SAME grey
  as the place (testers clicked a darker "+N more"; it is not a button), one line with the ellipsis;
  one place reads exactly as before. At a glance: 2 to 3 places one per line under Place; 4 or more
  become "Locations" at the BOTTOM of the spec list, three lines (a 12px --good "your city" beside
  the first only when it is the profile city), then a link-style "Show all N locations" that opens
  the full list in place (remote last) and turns into "Show fewer", aria-expanded, keyboard
  reachable, in the side column and inside the folded pane's At a glance sheet alike. The folded
  fact row shows "<first> +N more" if it shows Place at all. A list written with commas only (the
  Software Mind [8SO] job: ~46 countries) splits too when it has 4+ comma parts and nothing else
  separates it, so "City, ST" and "City, ST, Country" stay whole; anything that reads as one
  address (a number, a county, "Inc., City, ST, US", one place said twice) stays one string.
- 2026-12-16: The At a glance way in is an EDGE TAB, not a header button (Kofi's pick, design 1 of
  3: he found the header button easy to miss). A drawer handle on the job pane's outer right edge
  that sticks out into the gutter (`#glanceTab`, `.pz-tab`): the pane's surface colour, a 1px
  `--border-strong` border open on the side that meets the pane, radius 0 10px 10px 0, 30px wide, a
  soft shadow, a left chevron over the words "At a glance" written vertically (12.5px/600, `--ink`),
  centred on the visible part of the pane. Shown only when the side column is folded away (under
  760px of pane); the header button is removed. It is a real button (aria-expanded,
  aria-controls="pzGlance", Enter/Space). While the sheet is open it rides on the sheet's left edge,
  turned to face the other way, chevron pointing right, moving in the same 340ms slide (SJSlide's
  `ride` option gives it `.is-in` in the sheet's frame), and a click on it closes the sheet; Esc, the
  X and the scrim still close it, Tab loops through the tab and the sheet, focus returns to the tab.
  Reduced motion: no slide, same states. It lives in the Jobs view outside the rounded list-and-pane
  box (whose clip would cut it) and is placed from measured edges (JobPane.tabPlace, pure and
  tested): never past the view's right edge (scrollbar, rail), lifted clear of Maud's default
  bottom right seat, the open tab never over the list. Measured at 1096x690 and 1214x806 (folded),
  1440x806 and 1893x1183 (column shows, tab hidden), light and dark. tests/test_slide_sheet.py
  test_glance_edge_tab, tests/js/test_job_pane.js, tests/js/test_slide_sheet.js.
- 2026-12-16: Pop-ups reuse the welcome pop-up's card; upgrades need a tick box (Kofi picked "E2"
  after an OJO-style mock round with the welcome pop-up shown beside it). A new pop-up is built from
  the existing one's parts, never a new look: `.welcome-pass` (500px, 20px radius), its x,
  `.welcome-pass-h` / `-sub`, `.btn-primary` / `.btn-ghost`, the tokens. The upgrade confirm
  (#upgConfirm) adds only its lines box (the new plan until the renewal, the credit for the plan
  already paid with its dates, Due today in bold, the card on file with Change), a tick box with the
  terms in bold ("I agree to pay $X today, then **$119 a month from Jan 15** until I cancel. I can
  cancel any time in Your plan."; nothing due today drops the "pay ... today" part), and Cancel /
  Upgrade side by side. Upgrade stays off until the box is ticked ("Tick the box to continue" under
  it until then); Cancel has the focus on open with a quiet ring, so Enter on open never pays; Esc
  and x close only the pop-up. Any move up uses it (real names, prices, dates); a move down never
  does (it keeps "Changes to X on date / Keep X"). Tests: tests/test_upgrade_confirm.py.
- 2026-12-16: The At a glance edge tab steps away while its sheet is open (Kofi): the sheet closes on a press anywhere outside it, Esc or its X, and the tab fades back after the slide. A handle that stays on screen beside an open drawer is one more thing to read.
- 2026-12-16: Maud's questions after tailoring (skills to add, the two-projects offer) are shown where people look, not only in the chat (Kofi: "Add to your resume"). One shared state per resume in the engine (ui/session.py `asks`, POST /api/session/asks), so an answer anywhere answers everywhere and survives a reload. (A) the resume page: a side panel titled "Add to your resume" when the page fits beside it, else a card above the page; "+ X" chips add to Skills, "None of these" / "No thanks" are real outlined buttons, "Build 2 projects" the one primary; answered items leave, the panel closes when none are left. (B) elsewhere: Maud's own bubble names the question ("Have you used VS Code or Bitbucket? Tap to add it to your <Company> resume.") with the answers, "All questions" and "Not now"; it stands aside while the Apply check is open, and an add from it never flips the job's site to the Resume tab. (C) Apply: "Before you apply" in the upgrade pop-up's card, once per resume, "Apply without answering" always there. The chat never opens by itself (only "All questions" opens it). Never "Questions from Maud".
- 2026-12-16: Delete account lives in Settings, Data & privacy as a quiet danger-ghost row; its
  pop-up is the upgrade confirm card (welcome-pass cf, 500px, cf-lines box, cf-agree checkbox,
  Cancel + primary pair) with the email typed to confirm and "Also erase everything on this
  computer" ticked by default. The sub-line says a paid plan is cancelled now and the account can't
  be recovered; never name the payment company. The site-terms switch moved from the hidden agent
  card to Settings, Applying (same consent.terms setting). The lock screen offers "Forgot your
  passcode?" only when it can help: email code for a signed-in account, support address otherwise;
  in that mode the passcode sub-line hides so one instruction shows. Tests: tests/test_account_delete.py.
- 2026-12-17: Colour rule for the app AND the website (the owner): black and white everywhere. The logo blue (#1E5BFF) is for the logo, Maud and Maud's Autofill pointer and bubble only, never a band, card or button elsewhere (the onboarding profile band went neutral). Main buttons are black. Green (--good) only for visa signals and "ready" states. 60-30-10: neutral base, text and panels, a rationed accent.
- 2026-12-17: The browser bar's "Autofill this page" button is solid Maud blue (#1E5BFF, white text, hover #1849D6) in light and dark (the owner, after VS Code's blue Update button). Autofill is Maud's skill, so the colour rule's blue now covers the logo, Maud, and Maud's Autofill pointer, bubble AND button. It stays the only filled button on the bar.
- 2026-12-18: First run. Onboarding opens after the FIRST sign-in on every path (signedIn no longer returns early on the first-launch screen). When it closes (or never opens), Maud welcomes once per computer: "Thank you for choosing SponsorJobs. I'm Maud, your assistant. Want a quick look around?" with Show me around / Not now. The tour is person-started, six steps (Home, Resumes, Jobs, Tracker, Projects, Interview), "n of 6", Skip tour / Back / Next / Done, Esc ends it (research: tours past 4-6 steps lose most people; person-started tours finish about twice as often). Maud SHOWS, not tells: her Autofill pointer (extension/pointer_overlay.js, served at /ext/pointer_overlay.js, never copied) points beside the tab and a #1E5BFF `.tour-ring` rings the tab and the page's main part; Maud's body never moves. Page first-visit lines: once per page (the once-per-session limit is gone), never over pop-ups, nudges, a build, Autofill, typing or the welcome/tour, one bubble at a time; each names and points at one or two real buttons. Projects line: with a resume, "ideas come from your resume" + pointer on Target; without, upload in My profile or set a Target (no Projects UI change). Help answers start with the open page's steps (help_prompt rule 11; PERSON CONTEXT names the page in words). Resumes empty state: "Tailor your first resume" sits centred under its line. Tests: tests/test_first_run_welcome.py.
- 2026-12-18 (later, the owner): Maud is not there until the person is in: never on the sign-in screen, in the onboarding (or its done card), or while signed out (orbGated; her window is not made until then and hides again on sign-out). After onboarding ("See my jobs", wording unchanged) the person lands on Home, where the welcome shows and the tour's step 1 starts; Jobs keeps their onboarding search for later.
- 2026-12-23 (the owner): the tour holds the app. From Maud's hello to Done the person's own clicks, wheel turns and keys reach nothing in the app; only the bubble works (Start the tour, Back, Next or Done, mute). A clear layer, no dim (the page under it is what the tour shows); a press elsewhere pulses Next; Tab lands on Next and goes round the bubble's buttons; Esc and app shortcuts do nothing; Maud is not dragged and her menu and chat wait. The tour's demos are the app's own clicks and pass. Never locked out: a system pop-up (outage, upgrade, sign-in) takes its own clicks; the hold lifts at Done, when Maud is off, and when her bubble is missing for 4 s. ui/static/tour_lock.js, shell-electron/tour_shield.js (the Browser pane's layer). Tests: tests/test_tour_lock.py.
