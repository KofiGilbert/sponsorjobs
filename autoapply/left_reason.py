"""Why a field Autofill left is the person's, in one short class (2026-12-17, the owner: Maud says
why she leaves a field, so people know what to expect; Google PAIR "set the right expectations",
Microsoft HAX guidelines 1, 2 and 11).

The plan (``/api/autoapply/plan``) tags each field it leaves with one of these classes; the page
engine adds what only the page knows (a one-time code box, a captcha, an upload the site refused,
an answer missing from the site's list) and Maud's needs list shows the matching line (app.js
``fill.reason.*``). A field that fits none gets no class, and no reason is ever invented for it.

    code      a one-time or verification code: only the person gets it
    captcha   a check the site wants a person for
    file      a file box Maud does not fill (``file_refused`` is the page's: the upload failed)
    per_job   a question about this one job (why this company, a cover letter box)
    eeo_ask   a self-identification question the person asked to answer themselves
    new       a question with no saved answer that Maud learns once it is answered
"""
from __future__ import annotations

import re

REASONS = ("code", "captcha", "file", "file_refused", "per_job", "new", "not_listed", "eeo_ask")

# a one-time or verification code, by its words (the page engine also reads the box itself)
_CODE = re.compile(r"\b(otp|one[- ]?time (pass)?code|one[- ]?time password|pass ?code|verification code"
                   r"|security code|confirmation code|access code|sms code|digit \d+ of \d+|enter (the|your) code"
                   r"|code (we|that we) sent|code sent)\b", re.I)
_CAPTCHA = re.compile(r"captcha|are you (a )?(human|robot)|not a robot|human verification|verify you are human", re.I)


def is_code(label: str) -> bool:
    """A one-time or verification code the site sent: only the person has it (never filled, even
    with the phone number its words name: "SMS code sent to your phone")."""
    from autoapply import answers
    q = " ".join(str(label or "").split())
    return bool(q) and (bool(_CODE.search(q)) or answers.one_time_code(answers.normalize(q)))


def classify(label: str, kind: str = "", options=(), *, company: str = "", library=None,
             eeo_decline: bool = False) -> str:
    """The class of a field the plan left for the person, or "" when none is sure."""
    from applicant import learned
    from autoapply import answers
    from autoapply.planner import _EEO, employer_neutral
    q = " ".join(str(label or "").split())
    t = str(kind or "").lower()
    if t == "file":
        return "file"
    if is_code(q):
        return "code"
    if _CAPTCHA.search(q):
        return "captcha"
    eeo_q = bool(_EEO.search(q)) or (bool(options) and any(_EEO.search(str(o)) for o in options))
    if eeo_q and not eeo_decline:
        return "eeo_ask"
    if eeo_q:
        return ""                                  # they asked to decline: the page had no such choice
    if answers.is_per_job(employer_neutral(q, company), ""):
        return "per_job"
    # "new" only when answering it really teaches Maud: a question the learner keeps, with nothing
    # saved for it yet
    if not q or learned.never(q, t) or learned.per_entry(q) or learned.owned_elsewhere(q, company):
        return ""
    if library is None:
        return ""
    try:
        if library.lookup(q):
            return ""
    except Exception:                              # noqa: BLE001 - no library: unsure, so no class
        return ""
    return "new"
