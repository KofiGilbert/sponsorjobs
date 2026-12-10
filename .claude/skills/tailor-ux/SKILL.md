---
name: tailor-ux
description: The design principles and defaults of SponsorJobs (this resume app), each with its reason, plus how to verify a UI change. Invoke BEFORE any visual/UX work in ui/: new screens, redesigns, copy, layout, or CSS. A starting point, not a fixed spec; any default can change when the owner asks.
---

# SponsorJobs UI/UX

## 1. Purpose

These are the app's design principles and **defaults**, each with the reason behind it, to start
from when you design or change something. Any of them can change when the owner asks or a better
idea comes along. Nothing here is a reason to refuse or water down a change. Only two items are
real constraints: no em or en dashes (a test enforces it) and consent wording in the Terms (a
legal call).

- **The code is the record of each screen.** How a screen looks and behaves today is whatever
  `ui/templates/index.html`, `ui/static/app.js`, `ui/static/styles.css` and the other files under
  `ui/static/` say. This file holds no per-screen spec, no pixel values and no fixed wording.
- **When the owner asks for a change, make it.** If a test pins old wording or old pixels, update
  the test to check behaviour instead.
- **Don't add dated decision entries here.** Explain a non-obvious choice in a short code comment
  or the PR description. If a change teaches something that applies across the app, add or adjust
  one line in section 8, with its reason.
- **Feedback is the brief for the current change.** It becomes a default here only when the owner
  says it always applies, or when the same lesson keeps coming back.
- The full dated record of past decisions is `docs/design/decision-history.md`. Read it to answer
  "why is it like this?". It is history: where it disagrees with the code, the code wins.

## 2. Look

- **Few words, little decoration; when in doubt, remove.** People scan, and every extra element
  competes for the glance.
- **One main action per screen**: one filled primary button, the rest quieter (outline, ghost,
  link). Two strong buttons make the person stop and compare.
- **Size and weight carry hierarchy; space and cards carry grouping.** Related things sit together
  (often in a card), unrelated things get air. A bare form floating on the page reads as broken.
- **Use the theme tokens** in `styles.css` (`--surface`, `--ink`, `--muted`, `--border`,
  `--accent` and the rest) rather than hard-coded colours, so light and dark both work. Dark is the
  default palette; `:root[data-theme="light"]` overrides it.
- **Colour when it means something**: the primary action, a real problem, a live state (recording).
  Decoration in colour dilutes the colours that carry meaning.
- **Show the one decision this step needs** and defer the rest to the step that needs it.
  Front-loading every option slows the common case.
- **Icons are inline SVG with a word where the meaning isn't obvious.** Emoji render differently
  everywhere. The person's avatar is their photo or the person placeholder rather than a letter
  initial (company logo tiles may use initials when there is no logo).

## 3. Words

- **A title stays on one line when it fits.** A title broken early reads as two things. If a title
  joins two things ("Role at Company"), make the second a quiet line under it.
- **Say a thing once.** A label repeated across a header, a stepper and a title is noise, and so
  is a sentence explaining what the screen obviously is.
- **Buttons are verbs** that say what happens ("Start interview", "Open resume"), and the result
  confirms in the same words, so the person knows it did what it said.
- **No em or en dashes** in anything the person reads, including `&mdash;`/`&ndash;` entities and
  the copy the model is prompted to write. They read as AI-written. A real constraint:
  `tests/test_no_dashes.py` enforces it. Use a comma, a full stop, or `&rarr;`. Hyphens are fine.
- **"Resume", not "CV"**, in English UI text: it is what US job seekers say. Code names (ids,
  routes, i18n keys) stay as they are; other languages use their own word.
- **No supplier or vendor names in the UI.** Say what it does; the privacy policy is where
  suppliers are named, and suppliers can change.
- **No reassurance lines** ("stays on this computer", "we never ..."). They are promises the app
  may not keep. Keep the instruction, drop the reassurance; the privacy policy describes data
  handling.
- **Name what needs the person and point to it** ("Add your graduation date") rather than a bare
  count ("3 fields need you"). A count tells them there is work, not where it is.
- **Consent wording in the Terms is a legal call: ask the owner.** A real constraint.

## 4. Behaviour

- **Avoid a button that cannot act.** If pressing it could only fail or ask the same question
  again, offer the real way forward instead (people press a dead button in a loop).
- **One decision at a time.** Several questions go one after another, each with its own answer, so
  a bare "no" cannot land on the wrong question.
- **Status words are true.** "Applied", "Filled", "Ready" only when it happened; an unknown is left
  out rather than estimated.
- **Fallbacks announce themselves** in one plain line (no camera, a default device, a degraded
  mode), so the person isn't surprised later.
- **Notices are quiet**: one muted, dismissible line or a toast rather than a modal. A real failure
  gets the warning tone; a plain fact does not.
- **Long work runs in the background.** Keep the person where they are, show the current step, and
  offer "Open" when it is done if they moved on. A spinner alone doesn't say whether to wait.
- **AI edits are scoped, previewed and undoable.** Models over-edit: an edit touches only what was
  asked, comes back as a preview with what changed, and nothing is saved until the person accepts.
- **No sparkle or star icons.** They read as "AI" and as hype; use a plain icon for what it is.

## 5. How to design

- **Look at the real thing first.** Before designing, look at the actual competitor or reference
  screen (web research, help centres, the owner's Chrome when that gives the best result), not a
  memory or a help article's description of it. State the common pattern and its trade-offs.
- **A named reference is the spec for that change.** When the owner names a product or shares a
  screenshot, measure it and match it; propose any extra control first rather than adding it.
- **The owner's preference decides.** Propose with evidence, then build what the owner picks; the
  researched "best" pattern has lost to preference before, and that is fine.
- **Walk it as a user.** Click through every screen the change touches: a back link rather than a
  close button on pages, no button that leads to the screen it is on, no duplicate actions.
- **Test names with a first click.** When a label is new, ask whether a first-time user would click
  the right thing; several labels were renamed after such a test.

## 6. Where things live

- `ui/templates/index.html`: the markup of every view. `ui/static/app.js`: most screen logic.
  `ui/static/styles.css`: all styles and the theme tokens at the top.
- Focused modules beside `app.js` own their area, for example `interview_stage.js` (interview
  device and question rules), `trial_core.js` (words that change with the account state),
  `resume_workspace.js` and `resume_guard.js` (the resume editor), `orb*.js` (Maud),
  `apply_mode.js`, `after_apply.js`. Look there before adding logic to `app.js`.
- Copy goes through `T("key", "English fallback")` with the key in every
  `ui/static/locales/*.json`.
- Local assets are served `no-store`, so a reload shows the latest `app.js` and `styles.css`.
- End-to-end checks for whole flows live in `shell-electron/e2e-*.mjs`; reuse or extend one
  rather than writing a new harness. Design screenshots from past work are under `docs/design/`.

## 7. How to verify

- **Measure over CDP rather than trusting screenshots for geometry.** Connect to the Electron page
  target (dev app: `127.0.0.1:9233`, installed app: `9223`, or `TAILOR_CDP_PORT`), read
  `getBoundingClientRect()` through `Runtime.evaluate`. A faint overflow once looked fine in a
  screenshot and shipped broken twice.
- **Check at the owner's window**: about 1893x1183, at 100% and at 76% zoom, in light and dark.
  Full width where the page is a workspace; no sideways scroll.
- **Hard reload** (`Page.reload {ignoreCache:true}`) to pick up `app.js`/`styles.css` edits.
  **Editing `index.html` needs an engine restart** (Jinja caches the template).
- **Watch console errors**: enable `Runtime` and listen for `exceptionThrown`. A silent null
  reference can blank a screen with no visible error.
- Use unquoted attribute selectors over CDP (`[data-nav=prep]`) to avoid quote escaping.
- **Before committing**: `node --check ui/static/app.js` (and any other JS you touched), the tests
  for the area you changed, and `tests/test_no_dashes.py`.
- **Every new string in every locale** (`ui/static/locales/*.json`: en, de, es, fr, pt).
- **Tests check behaviour, not exact wording or pixels**: an element exists, an action works, a
  state is true, nothing is cut off. Tests that freeze copy or measurements make later changes hard.
- Report UI work with before and after screenshots.

## 8. Design lessons

What earlier work taught, as defaults with their reasons. Each started as one screen's decision;
the dated detail is in `docs/design/decision-history.md`. Change any of them when a better idea
comes along.

### Look and layout

- **Decoration is tuned until the title wins the first glance.** An accent, a fade or an
  illustration that pulls the eye from the title is too strong.
- **Status colour comes with a word** ("Needs work", "Too fast"). Colour alone fails
  for colour-blind people and in the other theme.
- **Each hue is tied to one meaning** and used only for it (for example: violet for the AI's
  edits, amber for "look at this", green for done or present). A hue that means two things means
  nothing.
- **Bad news is neutral, not red.** A rejection reads "Not this time" in a muted tone; red is for
  something the person must fix.
- **Escalate colour only when it is really a problem.** A note that is merely quiet stays muted;
  it turns to the warning tone when something is actually wrong (for example, nothing new for a
  long time), not while it is still working.
- **A process is drawn, not described.** Progress, coverage and counts read faster as a bar, a
  stat row or a mark than as a sentence ("5 questions", "~20 min" as separate facts, not one
  dotted run).
- **Pages share one left edge.** Views reserve the scrollbar gutter and line their content up with
  the page title, so moving between a long and a short page doesn't jump.
- **Truncate the least important part first.** In a one-line status, the job name shortens
  before "page 2 of 4" does.
- **Controls don't move under the pointer.** Put a toggle that reveals or hides rows above them,
  keep an action in the same spot across steps, and keep a status pill or clock in one place.
- **A fade, not an empty strip, says there is more to scroll**, and only while there is more.
- **Content made elsewhere keeps the look it was made for**, for example an email body on a white
  page in both themes.
- **Empty and error states are a title, one line, and at most one button.** Keep the surrounding
  controls (filters) in place so the page doesn't jump when the content comes back.
- **Hints, not example text, in inputs.** Placeholder examples inside a box get mistaken for
  content; offer suggestions on focus and a quiet "See examples" link instead.
- **Valid markup**: no link nested inside a clickable card (a `<button>`); put the link in the
  detail view.

### Words

- **Internal names don't reach the person**: resume variant labels, template names in a role
  title, a site's host where the company name is known, engine verbs.
- **Ask once whether a choice should apply more widely** ("Hide this for other bank jobs too?"),
  then remember it, rather than asking every time.
- **Two saved values that disagree become one question** with the values as buttons, not two
  separate prompts.
- **No pressure copy**: no countdowns or urgency lines in setup or paywalls.
- **Plain words for account states, as real subscription apps use them**: "Sign up" only for
  someone with no account, "Upgrade" after a trial, "Renew" for a cancelled plan. Avoid "Free
  plan" when there is only a trial.
- **Summaries the app shows are made from data, not by the model** (what changed, counts), so they
  stay true; the model may phrase a turn, the code decides what it says.
- **Show where a value came from** ("From your resume, Oct 5"), so the person can trust or correct
  it, and show why the app linked two things ("Matched by email thread") so a wrong match is
  visible.

### Flows and navigation

- **Pages of their own get a back link named for where the person came from, not a close button.**
  A close x on a page suggests a dialog and loses the way back.
- **Every door goes through one navigation function** (`navTo`), so no link can land on a page
  that is hidden in this build.
- **One place to do a thing.** One editor, one chat, one download control, one place prices live.
  A second copy drifts from the first and splits the person's history.
- **Reuse the existing component rather than a second design system** (the live interview reuses
  the recorded round's stage; setup borrows the answers card itself).
- **A multi-step setup is a page with a back link, not a modal.** Skip doesn't block, and "Not now"
  moves on rather than closing everything.
- **Prefill from what the app knows** so the common case is one click (the newest resume, the
  latest tracked job).
- **A click that already says what the person wants isn't followed by a question confirming it.**
  "Tailor" from a saved profile just tailors.
- **Every ask has a way on** (answer, next, skip). A dead end is the worst outcome.
- **Don't preselect an answer the person hasn't given**, especially one the agent would otherwise
  invent.
- **Disabled is for "not yet", with the reason.** A tool that needs something first (select a
  line) stays visible, greyed, with the reason on hover. A control with no route behind it isn't
  shown at all.
- **A primary button in flight keeps its colour**; show a spinner and "Starting..." only when it
  is slow. A greyed primary reads as "you can't".
- **A switch takes effect at once; a choice applied later is a checkbox.**
- **Moves are undoable rather than confirmed.** A stage move or a remove shows a toast with Undo.
  An irreversible delete asks in the row, not in a dialog.
- **Mark what was acted on in a search list; drop it from a suggestion feed.** Hiding search
  results makes the search look broken; a feed should refill with new things.
- **Ask only when the data says it is needed**, and at most once (for example "Still interested?"
  only after quiet weeks and a check that the posting is open).
- **When the app can't tell, it asks once**; when it is sure (a site's own confirmation page), it
  acts and says so. Act automatically only on a sure signal.
- **Work that needs the person pauses rather than disappears**, with the exact question and one
  action to continue.
- **Closed things say why** (job closed, not selected, no response, passed).
- **Skipping is one click; a reason is optional** and offered after, and the reasons shape what
  comes next.
- **Preview before sending**: a tailored file goes out (to a chat, to a form) after the person has
  seen what changed.
- **A board shows states; the panel acts.** Cards carry information, actions live in one place.
- **History doesn't crowd a landing page.** The landing keeps its main choices; past items get one
  line for the newest and a page of their own.
- **Normal users don't see tokens or keys.** Use the provider's sign-in flow (GitHub's device flow);
  a token box is an advanced fallback.
- **Learning is silent and visible in one place.** Answers reused on later forms aren't announced;
  they show, with their source and a Forget, on the memory page.
- **Sensitive values stay behind "Show"** (self-identification) and appear only where they are
  checked.
- **A recovered failure is not an outage.** If the work carried on, say so quietly; save blocking
  overlays for something that actually stopped.

### Interviews

- **Training screens mirror the real product's flow so practice builds muscle memory.** Round 1
  follows the HireVue-style one-way recorded flow (intro, device check, unscored practice, timed
  questions with one retake, all done, report); Round 2 follows the one-to-one call layout of
  Meet and Zoom. Get the product's actual screen in front of you, not a description. The
  product's name appears only in the one-line "not affiliated" disclaimer.
- **Focus mode during a session**: the app's chrome steps aside and comes back on leaving, and
  Escape asks rather than ending a recording.
- **Ask for the media a step actually needs**, and degrade out loud: no camera still joins with
  voice and says so in one line.
- **A good state says nothing.** A working connection or a ready model needs no line; a problem
  gets one.
- **Show only what the app knows.** No question text on a live call when the engine doesn't know
  which question is being asked.
- **No typed or pasted answers after a recorded interview.** It could be an AI answer and teaches
  nothing about thinking on your feet; an unheard answer is scored as not answered with a tip.
- **Numbers on screen come from the engine's settings**, not from copy someone typed, so they stay
  true when the settings change.
- **Two buttons don't claim the same action** (two "Join interview" in a row each claim to join).
- **The report leads with the numbers, then what to fix, then detail.**

### Plans and paywall

- **Prices live in one place**, the plans view. Other screens send the person there rather than
  listing plans.
- **One upgrade prompt per screen.** A locked feature opens the small plan prompt when used rather
  than advertising itself everywhere.
- **A paid feature without a plan opens the plan prompt, not an error.**
- **The preview shows real content.** Before a trial the first jobs are full cards with no blur;
  the main button is what asks for a plan.
- **Copy real competitor patterns** for plans and accounts (ChatGPT, Claude, Google One, Spotify):
  a full-window plans view, equal cards, one filled button, a student check as its own step, a
  top-up pop-up at the point of need. Fewer words than theirs wins.
- **Let the payment page carry the terms and consent.** No consent checkbox or renewal paragraph on
  our cards; the "Get ..." click is recorded as consent.
- **A one-time notice is shown once per account** and not over another dialog, the sign-in screen
  or an interview.
- **Don't claim more than the plan gives** (no "better model", "use within 12 months" rather than
  "never expires").

### Apply, autofill and the agent

- **The job site gets the whole content area while applying**, with the app's own bar as the only
  chrome and a back link named for where Apply was pressed. Switching views costs attention.
- **Escape belongs to the form** inside the site pane; it doesn't leave Apply mode.
- **Point at the field rather than describing it.** The field is scrolled to and outlined, and
  the pointer label says what to do.
- **Fill everything possible first, then ask what only the person knows**, in one list at the end,
  each answer tied to its own question.
- **Buttons are honest about the lane**: "Apply for me" only where auto-submit is allowed, and
  the person clicks submit everywhere else.
- **Numbers are real** (how many sites can be sent automatically comes from the allowlist).
- **A toast doesn't repeat a line the bar already shows**, and any line about a site names the
  company the app knows.
- **Sign-ins that worked are saved quietly** and listed in Settings with Remove; passwords are
  not shown.

### Maud (the assistant)

- **Maud is the one floating thing** in the app, and the person decides where it sits; it stays
  put unless dragged.
- **Maud suggests, the person acts**: nudges come from real data, are capped per day, skip typing and
  Autofill, and wait for a click.
- **One concrete thing per line with one action** ("Follow up with Acme" [Draft email]) rather than a
  total ("40 things wait on you").
- **Maud doesn't cover what is in use**: the pointer, the named field, Submit, the chat input. Its
  chat folds to one line rather than covering.
- **One message surface at a time.** While Maud is on, its bubble is the status line; the bar's
  copy steps aside.
- **The small chat is the chat**, not a second one: it shows the current conversation and sends
  through the main chat, so history stays in one place. It opens only when asked and takes the keyboard
  only when the person opened it.
- **One click, no double click.** Double clicks are hidden, fire by accident, and slow every single
  click.
- **One voice, one response per turn.** The code decides what a turn says; the AI writes one
  message from it rather than several pop-ups.
- **Celebrate once, on a sure result** (a confirmed submit, an interview), lightly, with a setting
  to turn it off and nothing under reduced motion.

### Resumes

- **Keep the template's own size; don't enlarge it to fill a page.** A short page ends earlier; it fills with the
  person's real content by recency (more bullets on the newest role).
- **No claim twice on a page**, reworded or not.
- **Editing happens on the page itself**: click a line and type; the editing tools are in view
  from the first second and labelled with a word and an icon. Job match is secondary.
- **Guardrails explain themselves**: typing past a line's space is undone with the reason, and a
  blocked Apply names the line to fix.
- **Bullets written for the person are listed for them to check** before they send.
- **What was cut to fit can be put back**, from a list that names each cut.
