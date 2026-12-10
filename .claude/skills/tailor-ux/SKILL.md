---
name: tailor-ux
description: How to design, word, and verify UI changes in SponsorJobs (this resume app). Invoke BEFORE any visual/UX work in ui/: new screens, redesigns, copy, layout, or CSS. Short principles and a verification routine, not a spec of any screen.
---

# SponsorJobs UI/UX

## 1. Purpose

- **The code is the record of each screen.** How a screen looks and behaves today is whatever
  `ui/templates/index.html`, `ui/static/app.js`, `ui/static/styles.css` and the other files under
  `ui/static/` say. This file holds no per-screen spec, no pixel values and no fixed wording.
- **Change anything the owner asks.** A past decision is never a reason to refuse or water down a
  change. If a test pins old wording or old pixels, update the test to check behaviour instead.
- **Do not add dated decision entries here.** Explain a non-obvious choice in a short code comment
  or the PR description. Keep this file to principles that apply across the whole app.
- **Feedback is the brief for the current change**, not a standing rule. Treat it as a standing
  rule only when the owner says it always applies, and then add one short line to the right
  section below.
- Past decisions, with their reasons, are in `docs/design/decision-history.md`. Read it only to
  answer "why is it like this?". It is history, not rules: where it disagrees with the code, the
  code wins.

## 2. Look

- **Few words, little decoration. When in doubt, remove.** Every element earns its place.
- **One main action per screen.** One filled primary button; everything else quieter (outline,
  ghost, link).
- **Size and weight carry hierarchy; space and cards carry grouping.** Related things sit
  together (often in a card); unrelated things get air. Avoid a bare form floating on the page.
- **Theme tokens, light and dark.** Use the CSS variables in `styles.css` (`--surface`, `--ink`,
  `--muted`, `--border`, `--accent` and the rest), never hard-coded hex, so both themes work.
  The dark palette is the default; `:root[data-theme="light"]` overrides it.
- **Colour only when it means something**: the primary action, a real error or warning, a live
  state (for example recording). No new colours for decoration.
- **Show the one decision this step needs.** Defer the rest to the step that needs it.
- **Icons are inline SVG.** No emoji as icons. The person's avatar is the person placeholder, not a
  letter initial (company logo tiles may use initials when there is no logo).

## 3. Words

- **A title stays on one line when it fits.** Do not balance or narrow titles so they wrap early.
  If a title is long because it joins two things ("Role at Company"), make the second thing a
  quiet line under it.
- **Say a thing once.** No label repeated across a header, a stepper and a title. No sentence
  explaining what the screen obviously is.
- **Buttons are verbs** that say what happens ("Start interview", "Open resume"), and the result
  confirms in the same words.
- **No em or en dashes** in anything the person reads, including `&mdash;`/`&ndash;` entities and
  the copy the model is prompted to write. `tests/test_no_dashes.py` enforces it. Use a comma, a
  full stop, or `&rarr;` for arrows. Hyphens are fine.
- **"Resume", never "CV"**, in English UI text. Code names (ids, routes, i18n keys) stay as they
  are; other languages use their own word.
- **No supplier or vendor names in the UI.** Say what it does, not who provides it. The privacy
  policy is where suppliers are named.
- **No reassurance lines** ("stays on this computer", "we never ..."). Keep the instruction, drop
  the reassurance. The privacy policy is the only place that describes data handling.
- **Name what needs the person**, and point to it ("Add your graduation date"), rather than a bare
  count ("3 fields need you").
- Consent wording in the Terms is a legal call: ask the owner.

## 4. Behaviour

- **No button that cannot act.** If pressing it could only fail or repeat the same question, do
  not show it; offer the real way forward instead.
- **One decision at a time.** Several questions are asked one after another, never as one
  paragraph with one box.
- **Status words must be true.** Never say "Applied", "Filled" or "Ready" unless it happened.
- **Fallbacks announce themselves.** When something degrades (no camera, a smaller model, a
  default device), say so in one plain line.
- **Notices are quiet**: one muted, dismissible line or a toast, not a modal. A real failure gets
  the warning tone; a plain fact does not.
- **Long work runs in the background.** Keep the person where they are, show progress, and offer
  "Open" when it is done if they moved on.
- **AI edits are scoped, previewed and undoable.** An edit touches only what was asked, comes back
  as a preview with what changed, and nothing is saved until the person accepts.
- **No sparkle or star icons**, anywhere (they read as "AI"). Use a plain icon for what it is.

## 5. How to design

- **Look at the real thing first.** Before designing, look at the actual competitor or reference
  product screen (web research, help centres, the owner's Chrome when that gives the best
  result), not a memory of it. State the common pattern and its trade-offs in the PR.
- **A named reference is the spec for that change.** When the owner names a product or shares a
  screenshot, match it for that change.
- **The owner's preference decides.** Propose with evidence, then build what the owner picks.
- **Walk it as a user.** Click through every screen the change touches: a back link rather than a
  close button on pages, no button that leads to the screen it is on, no duplicate actions.

## 6. Where things live

- `ui/templates/index.html`: the markup of every view. `ui/static/app.js`: most screen logic.
  `ui/static/styles.css`: all styles and the theme tokens at the top.
- Focused modules beside `app.js` own their area, for example `interview_stage.js` (interview
  device and question rules), `trial_core.js` (words that change with the account state),
  `resume_workspace.js` and `resume_guard.js` (the resume editor), `orb*.js` (Maud).
  Look there before adding logic to `app.js`.
- Copy goes through `T("key", "English fallback")` with the key in every
  `ui/static/locales/*.json`.
- Local assets are served `no-store`, so a reload shows the latest `app.js` and `styles.css`.
- End-to-end checks for whole flows live in `shell-electron/e2e-*.mjs`; reuse or extend one
  rather than writing a new harness.

## 7. How to verify

- **Measure over CDP; do not trust screenshots for geometry.** Connect to the Electron page target
  (dev app: `127.0.0.1:9233`, installed app: `9223`, or `TAILOR_CDP_PORT`), read
  `getBoundingClientRect()` through `Runtime.evaluate`. A faint overflow once looked fine in a
  screenshot and shipped broken twice.
- **Check at the owner's window**: about 1893x1183, at 100% and at 76% zoom, in light and dark.
  Full width where the page is a workspace; no sideways scroll.
- **Hard reload** (`Page.reload {ignoreCache:true}`) to pick up `app.js`/`styles.css` edits.
  **Editing `index.html` needs an engine restart** (Jinja caches the template).
- **Watch console errors**: enable `Runtime` and listen for `exceptionThrown`. A silent null
  reference can blank a screen with no visible error.
- Use unquoted attribute selectors over CDP (`[data-nav=prep]`) to avoid quote escaping.
- **Before committing**: `node --check ui/static/app.js` (and any other JS you touched), the
  tests for the area you changed, and `tests/test_no_dashes.py`.
- **Every new string in every locale** (`ui/static/locales/*.json`: en, de, es, fr, pt).
- **Tests check behaviour, not exact wording or pixels**: an element exists, an action works, a
  state is true, nothing is cut off. Do not write tests that freeze copy or measurements.
- Report UI work with before and after screenshots.
