---
id: maud-reminders
title: Maud's reminders, such as resumes ready to send
section: Maud
sources: [orb/rules.py, ui/app.py, ui/static/locales/en.json]
updated: 2026-12-17
---
Maud reminds you about things that wait on you, one at a time, in a small bubble with one button:

- Resume ready for a company, with Apply. Only for jobs still in To apply on the Tracker, best fit first.
- Did you send your application? With Answer, a day after a form was filled and the app could not see it sent.
- Follow up with a company, with Draft email, when a follow-up is due.
- Practice for your interview, with Practice, when a job is in Interviewing.
- New jobs for a saved search, and a saved start date or work permit end date that has passed.

So Maud does not nag:

- at most 3 reminders a day, at least 30 minutes apart
- none between 10 pm and 8 am, while you type, or while Autofill runs
- a reminder for the same resume comes back no sooner than 2 days later, and stops after 10 days
- close the same kind of reminder twice and that kind rests for 7 days

To see everything at once, open the mini chat and ask what is waiting on you. To silence the chime, turn off Maud's sounds in Settings, Appearance.
