---
id: tracker-what-moves-itself
title: What the Tracker moves for you, and why a job is in To apply
section: Tracker
sources: [ui/static/app.js, ui/app.py, sourcing/board.py, ui/static/locales/en.json]
updated: 2026-12-17
---
Why is my job in To apply? Because you saved it or made a resume for it, and you have not applied yet. Its card says Resume ready once the resume is made. It stays there until you apply, so you can see what is ready to send.

What the Tracker moves by itself:

- Save a job on Jobs, or tailor a resume: the card lands in To apply.
- Apply from inside SponsorJobs, for example open a card and click Apply. Autofill fills the form, you check it and submit. When the site shows its "application received" page, the card moves to Applied and the Tracker opens to show it.
- If the app could not read that page, the card asks Did you submit? Click Yes to move it to Applied, or No to keep it in To apply.
- If a posting closes before you apply, the card moves to Closed and says Job closed.

Applied somewhere else, outside the app? Move the card to Applied yourself.

Everything after Applied is up to you. See "Move a job along".
