# Facts the KB could not confirm (open questions for Kofi, 2026-12-16)

Resolved from the code on 2026-12-16: board scope (Sponsors only is the default, All jobs exists),
LaTeX (installers carry it since 2026-11-06), credit prices ($15/$30/$60), cancel path (Manage plan,
then the billing page), alerts (badge + desktop notification or Maud, no email), live round without
Round 1 (allowed), recorded interviews on credit (10 credits each since 2026-12-23), account deletion (email only, no
button), reply time (Kofi: "usually within a day"), help questions (free, 20 a day).

Still open:
1. Autofill site terms: the off switch sits on the hidden apply-agent card. Bring it back somewhere
   visible, or drop "you can turn this off"? [autofill-site-terms]
2. Forgotten app-lock passcode on a paid account: what should the person do? [lock-the-app]
3. RESOLVED 2026-12-21: card, plus Apple Pay and Google Pay where supported (Checkout sets no method list, so Stripe's defaults apply). [plans-and-prices]
4. Help, terms and plan emails say "Your plan, then Cancel renewal", a button the app no longer has.
   Fix that copy to the real path? [cancel-your-plan]
5. Help says the board has only sponsor jobs, but Jobs offers All jobs. Update Help? [which-jobs-are-on-the-board]
6. Account deletion is by email only. OK for launch? [delete-your-account]

Added 2026-12-17 (Projects, Tracker and Interview articles). Where your description and the code
differ, the articles say what the code does:
7. Projects reach GitHub before the quiz. With GitHub connected, a build pushes the code to a
   PRIVATE repo on the person's account right away, before Learn it and Defend it. Only making it
   public and adding it to the resume wait for the pass. Keep it, or hold the push until the pass?
   [projects-why-defend-first]
8. "Ready to apply" is not a column. A job with a finished resume sits in To apply with a
   "Resume ready" label. Rename the column, or keep it? [tracker-what-moves-itself]
9. Auto Applied only works for applications sent from inside the app (Apply or Autofill in the
   app's Browser), when the site shows its confirmation page. If the app cannot read it, the card
   asks "Did you submit?". Jobs applied to elsewhere are moved by hand. [tracker-what-moves-itself]
10. Maud's ready resume reminders exist, with limits: at most 3 reminders a day, 30 minutes apart,
    none 10 pm to 8 am, a resume's reminder again no sooner than 2 days, gone after 10 days, and a
    kind closed twice rests 7 days. Only for jobs still in To apply. [maud-reminders]
11. Picking your own project: the AI builds only ideas from the gallery. Typing your own topic in
    Search ideas gets ideas built around it. "New project" (your own title) is NOT built for the
    person: it is a hand-built project with a step guide and a written defence, not the
    20-question quiz. Should a typed project of your own be buildable too? [projects-your-own-idea]
12. Project suggestions from a job compare the job's skills with the person's projects and repos.
    Nothing checks for "new graduate or student" wording in the job. In the resume chat Maud
    judges this once per resume, after the first build. [projects-how-ideas-are-picked]
13. Passing Defend it already saves the project to the resume material, so "Add to resume" on a
    Verified card only puts it back if it was taken out. Keep the button? [projects-publish-and-resume]
14. Settings, Connections shows a "Browser extension" row with "How to load", but the installer
    copies only a few extension files. Does the extension ship? No article was written for it.
