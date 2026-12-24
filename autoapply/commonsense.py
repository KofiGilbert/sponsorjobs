"""Common-sense screeners: simple questions the person's own records answer, so a run never
stops for them (a Workday "Application Questions" page asked five; four needed no person,
2026-11-17).

* **At least 18 / legal working age** ("Are you at least 18 years old?", "Are you over 18?",
  "Are you 18 years of age or older?", "Are you of legal age to work?"): the person's saved
  answer first (``@over_18``, as before); with none, Yes when the saved profile shows it
  (``adult_proof``): a higher-education entry (a bachelor's, master's, doctorate, associate
  degree, a university or college diploma) finished or started at least a year ago, or a job or
  school date at least 4 years before today. A high-school-only profile with a recent date, or a
  first job 2 years ago, stays a question. Never a No, never a guess.
* **Previously applied to / interviewed with this company** ("Have you previously applied for
  employment with Acme or any of its predecessor firms?"): from the person's own records: No
  when the Tracker and the saved applications hold no earlier application to this company, Yes
  when they do (``applied_before``; the application being filled is not counted). Records that
  could not be read answer nothing. A Yes is never given to a question about a time window or
  about this very position (the records do not say which): that one stays the person's.
* **Relatives employed by the company**: the agent cannot know this. Apply setup asks ONCE ("Do
  any of your relatives work at companies you apply to?", saved under ``@relatives_at_employer``).
  A saved No answers No on every form; nothing saved, or "Yes, ask me each time", leaves the
  question for the person. Never a default. A question about a government or public official, a
  competitor, a client or a referral is another question and stays theirs.

* **How did you hear about us?**: the person's saved answer (``@heard_about``) first, on the
  list's choice that says it. (2026-12-12, the owner) With none usable: they found the job in
  SponsorJobs, which no list names, so "Other" (a job-board category's "Other" first), with
  "SponsorJobs" in its "please specify" box and in a text box; with no "Other", the job-board or
  online choice (never a named board); with neither, left for them, named
  (autoapply/planner.py heard_other).

* **Highest level of education completed** ("What is the highest level of education you have
  completed?", "Highest degree earned", "Education level", "Do you have a bachelor's degree or
  higher?"): the person's saved answer to the wording first; else the highest COMPLETED degree
  on the resume the agent built (``highest_education``: a degree still in progress or expected
  does not count), as the list's choice for that level (``education_option``: "Master's Degree
  (MA, MS)", "Graduate degree", "4-year degree"), else the nearest lower choice. Never a choice
  above what the profile holds. Origin ``history``.

* **Phone device type** ("Phone Device Type", "Phone Type", "Type of phone"; Workday's My
  Information): the mobile choice ("Mobile", "Cell", "Cellular", "Cell Phone", "Personal Cell",
  "Mobile Phone"), origin ``common_sense``. A saved answer wins only when it is one of the
  choices; one that is not falls back to the mobile choice, never a question. (The label used
  to read as the phone NUMBER, so the number was offered to the list as the answer.)
* **Other names used** ("List any aliases or other name(s) you have used or currently use or
  indicate N/A."): Apply setup asks ONCE (``@other_names``). Saved names fill it; a saved "None"
  fills what the question asks for when there is nothing ("N/A", "None"). Nothing saved: theirs.
* **Connections employed by the company, as a list** ("List all close personal and professional
  connections employed by Acme and their relationship to you, or indicate N/A."): the free-text
  form of the relatives question. A standing No (``@relatives_at_employer``) writes what the
  question asks for when there is nothing; anything else leaves it for the person.

Acknowledgements worded as a Yes / No choice live in autoapply/consents.py. Category rules on the
question's words, never one site's markup. Pure: the caller (ui/app.py) reads the stores.
"""
from __future__ import annotations

import datetime as _dt
import re

from autoapply import workauth
from autoapply.answers import normalize
from autoapply.history import parse_span

# (2026-11-18, docs/apply-agent.md section 29) These rules are a FAST PATH: they answer without a
# model step, and they are ADVICE, never the only way a question gets answered (the brain answers
# the same questions from the person's material under the answer protocol). So any of them can
# be switched off, to prove that or to retire it: SJ_FASTPATH_OFF="education,worked_here" (names:
# heard, education, phone_type, worked_here; "all" for every one).
FAST_PATHS = ("heard", "education", "phone_type", "worked_here")


def fast_path(name: str) -> bool:
    """Is the fast-path rule ``name`` on? (Off only when SJ_FASTPATH_OFF names it.)"""
    import os
    off = {x.strip().lower() for x in str(os.environ.get("SJ_FASTPATH_OFF") or "").split(",") if x.strip()}
    return not ("all" in off or name in off)


# (2026-12-03, Tyson Foods' Application Questions, live) Preferences that common sense answers for
# someone applying to a full-time job through the app, so they are never handed to the person: the
# kind of work (full-time), how to be contacted (email: the form's contact box holds their email),
# being considered for other similar positions (yes), the best time to be contacted (anytime). A
# saved answer always wins (the planner looks it up first); these are only the defaults.
PREF_ORIGIN = "common_sense"
_PREF_NOT = re.compile(r"authori[sz]|visa|sponsor|citizen|eligib|\blegal|clearance|relocat|travel|salary|compensation|pay\b"
                       r"|have you (ever )?(been|applied|worked)|previously|before\b", re.I)
_WORK_TYPE = re.compile(r"\b(type|kind)s? of (work|employment|position|job|role|schedule)s?\b[^?]{0,40}\b(look|seek|interest|prefer|want|desir)"
                        r"|\b(desired|preferred) (employment|work|job|position|schedule) (type|status)?\b|\b(employment|work|job|position) type\b"
                        r"|\bfull[- ]?time\b[^?]{0,40}\bpart[- ]?time\b|\bpart[- ]?time\b[^?]{0,40}\bfull[- ]?time\b", re.I)
_CONTACT_HOW = re.compile(r"\bprefer\w*\b[^?]{0,40}\b(contact(ed)?|reach(ed)?|communicat\w*)\b[^?]{0,40}\b(phone|e-?mail|text|call)\b"
                          r"|\b(preferred|best) (method|way|mode|means|channel) (of|for) (contact|communication)\b"
                          r"|\bhow (do|would) you (prefer|like) (to be|us to) (contact|reach)", re.I)
_OTHER_ROLES = re.compile(r"\b(interested|like|wish|want|open|willing)\b[^?]{0,40}\bconsider(ed|ation)?\b[^?]{0,60}"
                          r"\b(other|similar|additional|future|alternative|related)\b[^?]{0,40}\b(positions?|roles?|jobs?|opportunit(y|ies)|openings?)\b"
                          r"|\b(interested|open)\b[^?]{0,20}\b(in )?(other|similar|additional|future|alternative)\b[^?]{0,30}"
                          r"\b(positions?|roles?|jobs?|opportunit(y|ies)|openings?)\b", re.I)
_CONTACT_TIME = re.compile(r"\b(best|preferred|good|convenient)\b[^?]{0,20}\b(time|times|hours?)\b[^?]{0,30}\b(contact|call|reach|speak)\b"
                           r"|\bwhen\b[^?]{0,30}\b(best|prefer\w*)\b[^?]{0,30}\b(contact|call|reach)\b", re.I)
_PREF_PICK = {
    "work_type": (re.compile(r"\bfull[- ]?time\b|^\W*full\b", re.I), "Full-time"),
    "contact_how": (re.compile(r"\be-?mail\b", re.I), "Email"),
    "other_roles": (re.compile(r"^\W*yes\b", re.I), "Yes"),
    "contact_time": (re.compile(r"\bany ?time\b|\bno preference\b|\bflexible\b|^\W*any\b", re.I), "Anytime"),
}


def preference_kind(label: str) -> str:
    """Which common-sense preference a question asks ("" for none)."""
    s = " ".join(str(label or "").split())
    if not s or _PREF_NOT.search(s):
        return ""
    if _OTHER_ROLES.search(s):
        return "other_roles"
    if _CONTACT_TIME.search(s):
        return "contact_time"
    if _CONTACT_HOW.search(s):
        return "contact_how"
    if _WORK_TYPE.search(s):
        return "work_type"
    return ""


def preference_answer(label: str, options=None, field_type: str = "select") -> tuple[str, str] | None:
    """(answer, origin) for a preference question: the choice that says it among ``options``, or
    the plain words when the choices were not read (the page picks the one that says the same).
    None for any other question, or when no choice says it."""
    kind = preference_kind(label)
    if not kind:
        return None
    pat, words = _PREF_PICK[kind]
    opts = [str(o) for o in (options or []) if str(o).strip()]
    if opts:
        hit = next((o for o in opts if pat.search(o)), None)
        return (hit, PREF_ORIGIN) if hit else None
    return (words, PREF_ORIGIN)


ADULT_KEY = "@over_18"
RELATIVES_KEY = "@relatives_at_employer"
HEARD_KEY = "@heard_about"
HEARD_DEFAULT = "Job board"        # the job-board choice heard_other falls back to when a list has no "Other"
HEARD_ORIGIN = "common_sense"

# A question that asks for a detail, never a yes or no ("If yes, when did you apply?").
_NOT_YES_NO = re.compile(
    r"^\W*(if (yes|so|you|applicable)\b|please (list|describe|provide|explain|specify|tell|name|state|identify|enter)\b"
    r"|when\b|which\b|what\b|where\b|how\b|why\b|who\b|whom\b|list\b|describe\b|name\b|names\b|date\b|dates\b"
    r"|relationship\b|position\b)", re.I)


def _squash(label) -> str:
    return " ".join(str(label or "").split())


# ---------------------------------------------------------------------------- at least 18
# The inverse or a conditional ("Are you under 18?", "If you are under 18, do you have a work
# permit?", "Are you between 18 and 21?", "Are you 21 or older?"): never answered from dates.
_NOT_ADULT = re.compile(r"\b(under|younger|below|less than|not yet|minors?|between|if (you are|you're|under)|permit"
                        r"|parent|guardian|21|birth)\b", re.I)


def is_adult_question(label: str) -> bool:
    """True for "are you at least 18 / of legal age to work" in its plain yes or no wordings."""
    lbl = _squash(label)
    return bool(lbl) and not _NOT_ADULT.search(lbl) and normalize(lbl) == ADULT_KEY


def _texts(profile: dict):
    """(kind, degree text, date text) for every job ("job") and school ("school") in the profile."""
    prof = profile if isinstance(profile, dict) else {}
    for org in prof.get("experience") or []:
        if not isinstance(org, dict):
            continue
        yield "job", "", org.get("dates")
        for role in org.get("roles") or []:
            if isinstance(role, dict):
                yield "job", "", role.get("dates")
    for ed in prof.get("education") or []:
        if isinstance(ed, dict):
            for t in (ed.get("date"), ed.get("dates")):
                yield "school", str(ed.get("degree") or ""), t


# Higher education by the DEGREE's own words (never the school's name): a bachelor's, master's,
# MBA, doctorate, associate degree, or a university or college diploma.
_HIGHER_LEVELS = frozenset({"doctorate", "masters", "bachelors", "associates"})
_HIGHER = re.compile(r"\b(university|college|graduate|postgraduate|undergraduate|higher national) (degree|diploma)\b"
                     r"|\b(degree|diploma)\b[^,;]{0,40}\b(university|college)\b", re.I)
_NOT_HIGHER = re.compile(r"\bhigh school\b|\bsecondary\b|\bged\b", re.I)
JOB_YEARS = 4          # a job or school date this far back: at least 18 now in practice (never lower)


def _higher_education(degree: str) -> bool:
    from autoapply.history import degree_level
    d = _squash(degree)
    if not d or _NOT_HIGHER.search(d):
        return False
    return degree_level(d) in _HIGHER_LEVELS or bool(_HIGHER.search(d))


def adult_proof(profile: dict, today: _dt.date | None = None) -> bool:
    """True when the saved profile shows the person is at least 18:

    (a) a higher-education entry (by its degree's words) whose date is in the past: finished, or
        started at least a year ago; or
    (b) a job or school date at least 4 years before today.
    A date with no month counts as that year's December. False with no dates, a high-school-only
    profile with a recent date, or a first job under 4 years ago (it stays a question)."""
    today = today or _dt.date.today()
    now = (today.year, today.month)
    key = lambda p: (int(p["y"]), int(p.get("m") or 0) or 12)      # noqa: E731
    back = lambda years: (today.year - years, today.month)         # noqa: E731
    for kind, degree, text in _texts(profile):
        if not str(text or "").strip():
            continue
        span = parse_span(text)
        start, end = span.get("start"), span.get("end")
        pts = [key(p) for p in (start, end) if p and p.get("y") and int(p["y"]) >= 1900]
        if any(p <= back(JOB_YEARS) for p in pts):
            return True                                             # (b)
        if kind == "school" and _higher_education(degree) and start and start.get("y"):
            ranged = bool(end) or bool(span.get("current"))
            if end and key(end) < now:
                return True                                         # finished
            if not ranged and key(start) < now:
                return True                                         # one date, in the past: finished
            if ranged and key(start) <= back(1):
                return True                                         # started at least a year ago
    return False


def adult_answer(proof) -> tuple[str, str] | None:
    """("Yes", "history") when the profile proves it, else None."""
    return ("Yes", "history") if proof else None


# ---------------------------------------------------------------------------- applied here before
_APPLY = re.compile(r"\b(appl(?:ied|y|ying)|applications?|applicant|candidate|interview(?:ed|ing|s)?)\b", re.I)
_PAST = re.compile(r"\b(previous(?:ly)?|before|in the past|ever|prior|past|earlier|already|last|within|former)\b", re.I)
_ASKS_YOU = re.compile(r"\b(have|did|are|were|had) you\b|^\W*(previous(ly)?|prior|past|former|ever|applied)\b", re.I)
_HERE = re.compile(r"\b(us|here|this (?:company|firm|organi[sz]ation|employer)|our (?:company|firm|organi[sz]ation|team)"
                   r"|the (?:company|firm))\b", re.I)
# Another employer, or something else one applies for.
_ELSEWHERE = re.compile(
    r"\b(other|another|different|any) (companies|company|firms?|employers?|organi[sz]ations?)\b|\bvisa\b|sponsor|\bloans?\b"
    r"|licen[cs]e|clearance|unemployment|benefits?|citizenship|green card|permit|asylum|scholarship|grant\b", re.I)
# (2026-11-19, Ochsner on Workday) "companies, partners, or affiliates" is the employer's own group,
# never someone else: only a lone "partner" (a domestic partner) is.
_SOMEONE_ELSE = re.compile(r"relative|related|family|friend|spouse|anyone|someone|refer|\bpartner\b(?!s)", re.I)
_ALSO_WORKED = re.compile(r"\b(work(ed|ing)?|been employed|employed|employees?|contractors?|interns?|interned)\b", re.I)
# A Yes the records cannot give: within a time window, or to this very position.
_WINDOW = re.compile(r"\b(days?|weeks?|months?|years?)\b|\bsince\b|\brecent(ly)?\b", re.I)
_THIS_JOB = re.compile(r"\b(this|the same|same) (position|role|job|requisition|opening|posting|vacancy)\b", re.I)
_NAME = re.compile(r"(?<!^)(?<![.?!]\s)\b[A-Z][A-Za-z0-9&'.-]+")


def applied_question(label: str, company: str = "") -> str:
    """"applied" for "have you applied to / interviewed with this company before?", "both" when
    the same question also asks whether the person worked there ("applied to or worked for"),
    else "". The company is named, or said as "us" / "this company", or no employer is named."""
    lbl = _squash(label)
    if not lbl or len(lbl) > 400 or not (_APPLY.search(lbl) and _PAST.search(lbl) and _ASKS_YOU.search(lbl)):
        return ""
    if _NOT_YES_NO.search(lbl) or _SOMEONE_ELSE.search(lbl) or _ELSEWHERE.search(lbl) or workauth.classify(lbl):
        return ""
    from autoapply.planner import names_company
    if not (names_company(lbl, company) or _HERE.search(lbl) or not _NAME.search(lbl)):
        return ""                                      # it names another employer
    return "both" if _ALSO_WORKED.search(lbl) else "applied"


def applied_before(company: str, earlier, same=None) -> tuple[str, str] | None:
    """("Yes" | "No", "tracker") for "have you applied to <company> before?", from the companies
    of the person's EARLIER applications (``earlier``: names; the application being filled is
    left out by the caller). None when the records could not be read (``earlier`` is None) or
    no company is known: then it stays a question."""
    if earlier is None or not _squash(company):
        return None
    if same is None:
        from applicant.facts import same_company as same
    return ("Yes" if any(same(c, company) for c in earlier if _squash(c)) else "No"), "tracker"


def applied_answer(label: str, kind: str, applied_here, worked_here=None) -> tuple[str, str] | None:
    """(Yes | No, origin) for an applied-here question of ``kind`` (applied_question), else None
    (the person's). ``applied_here``: applied_before's verdict; ``worked_here``: the worked-here
    verdict (applicant/facts.py), needed for a "both" question: Yes when either says Yes, No only
    when both say No. A worked-here Yes read from the resume (origin ``confirm``) is never used."""
    lbl = _squash(label)
    if not kind or not applied_here:
        return None
    yn, origin = applied_here
    if yn == "Yes":
        return None if (_WINDOW.search(lbl) or _THIS_JOB.search(lbl)) else ("Yes", origin)
    if kind == "both":
        wh = worked_here if worked_here and worked_here[1] != "confirm" else None
        if not wh:
            return None
        return (wh[0], wh[1] or "library") if wh[0] == "Yes" else ("No", origin)
    return "No", origin


# ---------------------------------------------------------------------------- relatives employed here
_REL = re.compile(r"\b(relatives?|family members?|members? of your (immediate |extended )?(family|household)"
                  r"|related (to|by blood|by marriage)|spouse|domestic partner|next of kin)\b", re.I)
_REL_WORK = re.compile(r"\b(employ(ed|ees?|ment)?|work(s|ing|ed)?|affiliated|staff|attorneys?|partners? (at|of|in))\b", re.I)
# Another question: a public official, a competitor or client, a referral, an emergency contact.
_REL_NOT = re.compile(r"\bgovernment|\bofficials?\b|\b(public|elected|political) (office|figure)|politically exposed|\bmilitary\b"
                      r"|competitors?|clients?|customers?|vendors?|suppliers?|auditors?|refer(red|ral|ence)|emergency", re.I)


def relatives_question(label: str) -> bool:
    """True for "are any of your relatives employed by this company?" in its yes or no wordings
    ("Do you have family members who work at Acme?", "Are you related to anyone employed by
    Acme?"). Never a question about a public official, a competitor, a client or a referral."""
    lbl = _squash(label)
    if not lbl or len(lbl) > 400 or _NOT_YES_NO.search(lbl) or _REL_NOT.search(lbl):
        return False
    return bool(_REL.search(lbl) and _REL_WORK.search(lbl))


def relatives_saved(library) -> str:
    """The person's standing answer from Apply setup: "No" (no relative works at a company they
    apply to: answered No everywhere), "ask" (Yes, ask me each time), or "" (never answered)."""
    if library is None or not hasattr(library, "best"):
        return ""
    try:
        row = library.best(RELATIVES_KEY)
    except Exception:          # noqa: BLE001 - nothing saved then
        row = None
    ans = _squash((row or {}).get("answer"))
    if not ans:
        return ""
    return "No" if re.match(r"^\W*no\b", ans, re.I) else "ask"


def relatives_answer(library) -> tuple[str, str] | None:
    """("No", "library") when the person saved a standing No, else None (theirs to answer)."""
    return ("No", "library") if relatives_saved(library) == "No" else None


# ---------------------------------------------------------------------------- highest education
# Levels low to high. "some college" is only ever a choice on a list, never read from a degree.
EDU_RANK = {"none": 0, "high school": 1, "some college": 2, "associates": 3, "bachelors": 4, "masters": 5,
            "doctorate": 6}
EDU_WORDS = {"high school": "High school diploma", "associates": "Associate degree", "bachelors": "Bachelor's degree",
             "masters": "Master's degree", "doctorate": "Doctorate"}
_EDU_Q = re.compile(
    r"\bhighest (level|degree|grade|form) of (education|schooling|school|degree)\b"
    r"|\bhighest (education|educational|academic|degree|qualification)\b"
    r"|\b(education|educational|degree) (level|attainment)\b|\blevel of (education|schooling)\b", re.I)
# Another question that mentions education: what a job requires, a parent's, a field, a school.
_EDU_NOT = re.compile(r"\b(parents?|mother|father|guardian|spouse|require[sd]?|minimum|preferred|field of study|major"
                      r"|which (school|university|college)|name of|gpa|grade point|pursuing|enrolled|plan to|willing)\b", re.I)
_DEGREE_YN = re.compile(
    r"\b(do you (currently )?(have|hold|possess)|have you (earned|completed|obtained|received|attained|been awarded)"
    r"|did you (earn|complete|obtain|receive|graduate with)|are you (a )?(holder|graduate))\b[^?]{0,40}?"
    r"\b(?P<what>high school diploma|ged|associate'?s?|bachelor'?s?|undergraduate|4[- ]year|four[- ]year|college"
    r"|master'?s?|graduate|doctorate|doctoral|ph\.?d)\b[^?]{0,30}?\b(degree|diploma|ged|ph\.?d|doctorate)", re.I)
# "... a bachelor's degree in Accounting?": the field decides, which a level alone does not say.
_DEGREE_IN = re.compile(r"\b(degree|diploma|doctorate|ph\.?d)\b(\s*\([^)]*\))?(\s+or (higher|above|equivalent|greater))?"
                        r"\s+(in|from|with)\b", re.I)
_PENDING = re.compile(r"\b(expected|anticipated|in progress|ongoing|candidate|pursuing|incomplete|current(ly)?|present"
                      r"|enrolled|coursework|did not (complete|finish|graduate)|no degree)\b", re.I)
# A list's choices, by level. Checked top to bottom: the first that fits names the choice's level.
_EDU_OPTION = [
    ("", re.compile(r"\bsome (graduate|post ?graduate|master|doctoral)|\bprofessional\b|\bj\.?d\b|\bjuris\b|\bm\.?d\b"
                    r"|\bother\b|\bprefer\b|\bdecline\b|\bpost ?doc", re.I)),          # never picked by level
    ("none", re.compile(r"\b(no|less than|did not (complete|finish)|without|not completed?|some) (a )?(high school|secondary)"
                        r"|\bno (formal )?(education|schooling|diploma)\b", re.I)),
    ("some college", re.compile(r"\bsome (college|university|undergraduate)|\bno degree\b|\bvocational\b|\btrade\b"
                                r"|\btechnical (school|college|certificate|diploma)\b|\bcertificate\b|\bcertification\b", re.I)),
    ("doctorate", re.compile(r"\bdoctor(ate|al)?\b|\bph\.?\s?d\b|\bd\.?phil\b|\bed\.?d\b", re.I)),
    ("masters", re.compile(r"\bmaster'?s?\b|\bmba\b|\b(post ?)?graduate degree\b|\bpostgraduate\b|\bm\.?s\.?c?\b", re.I)),
    ("bachelors", re.compile(r"\bbachelor'?s?\b|\b(4|four)[- ]year\b|\bundergraduate degree\b|\b(college|university) "
                             r"(degree|graduate)\b|\bb\.?s\.?c?\b|\bb\.?a\b", re.I)),
    ("associates", re.compile(r"\bassociate'?s?\b|\b(2|two)[- ]year\b|\ba\.?a\.?s?\b", re.I)),
    ("high school", re.compile(r"\bhigh school\b|\bged\b|\bsecondary\b|\bhs diploma\b", re.I)),
]


# (2026-12-24, AutoZone on Oracle: a bare "Degree" list of levels got "Other" for an MBA) a box
# that only says "Degree" (type, level, obtained) and whose choices are degree levels
_BARE_DEGREE = re.compile(r"^\W*(highest )?degree( (type|level|obtained|earned|received|attained|completed|held))?\W*$", re.I)


def degree_levels_offered(options) -> int:
    """How many distinct degree levels a list's choices name (Bachelor's, Master's, ...)."""
    from autoapply.history import degree_level
    return len({degree_level(str(o)) for o in (options or [])} - {""})


def education_question(label: str, options=None) -> str:
    """"level" for "what is your highest level of education (completed / attained)?", "highest
    degree earned", "education level", or a bare "Degree" list whose choices are degree levels;
    the level asked ("bachelors") for "Do you have a bachelor's degree (or higher)?"; else "".
    Never a question about what the job requires, a field of study, a school, or a degree in a
    named subject."""
    lbl = _squash(label)
    if not lbl or len(lbl) > 300 or _EDU_NOT.search(lbl) or _SOMEONE_ELSE.search(lbl):
        return ""
    if _BARE_DEGREE.match(lbl) and degree_levels_offered(options) >= 3:
        return "level"
    m = _DEGREE_YN.search(lbl)
    if m and not _DEGREE_IN.search(lbl):
        w = m.group("what").lower()
        for level, words in (("high school", ("high school", "ged")), ("associates", ("associate",)),
                             ("bachelors", ("bachelor", "undergraduate", "4", "four", "college")),
                             ("masters", ("master", "graduate")), ("doctorate", ("doctor", "ph"))):
            if any(w.startswith(x) for x in words):
                return level
    if m or _NOT_YES_NO.search(lbl) and not re.match(r"^\W*(what|which|please (select|provide|state|specify|enter))\b", lbl, re.I):
        return ""
    return "level" if _EDU_Q.search(lbl) else ""


def highest_education(profile: dict, today: _dt.date | None = None) -> str:
    """The highest degree level the saved profile shows as COMPLETED ("masters", "bachelors",
    "associates", "high school", ...), "" when it shows none. A degree still in progress (a date
    range to Present or into the future, a single date in the future, "Expected 2027",
    "Candidate") does not count; a degree with no date counts (it is on the resume as held)."""
    from autoapply.history import degree_level
    today = today or _dt.date.today()
    now = (today.year, today.month)
    best = ""
    for ed in (profile if isinstance(profile, dict) else {}).get("education") or []:
        if not isinstance(ed, dict):
            continue
        degree = _squash(ed.get("degree"))
        level = degree_level(degree)
        if level not in EDU_RANK:
            continue
        when = _squash(ed.get("date") or ed.get("dates"))
        if _PENDING.search(degree) or _PENDING.search(when):
            continue
        span = parse_span(when) if when else {}
        if span.get("current"):
            continue
        last = span.get("end") or span.get("start")
        if last and last.get("y") and (int(last["y"]), int(last.get("m") or 0) or 1) > now:
            continue                                    # it ends in the future
        if EDU_RANK[level] > EDU_RANK.get(best, -1):
            best = level
    return best


def education_level_of(option: str) -> str:
    """The level a list's choice names ("Master's Degree (MA, MS)" -> "masters", "Some College,
    No Degree" -> "some college"), "" for one that names none or is never picked by level
    ("Professional degree", "Other")."""
    o = _squash(option)
    for level, rx in _EDU_OPTION:
        if rx.search(o):
            return level
    return ""


def education_option(level: str, options) -> str | None:
    """The choice for ``level``: the one that names it, else the nearest LOWER choice (a
    bachelor's on a list that stops at "Associate degree"). Never a higher one, never "No high
    school diploma" for someone who holds more."""
    rank = EDU_RANK.get(level)
    if not rank:
        return None
    best = None
    for o in [str(o) for o in (options or []) if str(o).strip()]:
        r = EDU_RANK.get(education_level_of(o))
        if not r or r > rank:
            continue
        if best is None or r > best[0]:
            best = (r, o)
    return best[1] if best else None


def education_answer(label: str, options, level: str, field_type: str = "select") -> tuple[str, str] | None:
    """(answer, "history") for an education-level question from the highest completed degree
    ``level`` (highest_education), else None (the person's). A list: its choice for the level.
    A Yes / No question ("Do you have a bachelor's degree or higher?"): Yes when the level
    reaches it, No when the profile's completed education stops short. A text box: the level in
    words ("Master's degree")."""
    kind = education_question(label, options)
    if not kind or level not in EDU_RANK:
        return None
    opts = [str(o) for o in (options or []) if str(o).strip()]
    if kind != "level":
        yes = EDU_RANK[level] >= EDU_RANK[kind]
        if opts:
            v = workauth.pick_yes_no(yes, opts)
            return (v, "history") if v else None
        return ("Yes" if yes else "No"), "history"
    if opts:
        v = education_option(level, opts)
        return (v, "history") if v else None
    if (field_type or "").lower() == "checkbox" or level not in EDU_WORDS:
        return None
    return EDU_WORDS[level], "history"


# ---------------------------------------------------------------------------- phone device type
_PHONE_TYPE = re.compile(r"\b(phone|telephone|device|contact number|number)\s+(device\s+)?type\b"
                         r"|\btype of (phone|telephone|device|number|contact number)\b", re.I)
# The mobile choice, best first: the plain word, then its usual longer forms, then any choice that
# says mobile or cell and is not a work or other line.
_MOBILE = (re.compile(r"^\W*mobile\W*$", re.I), re.compile(r"^\W*(mobile|cell|cellular)( ?phone)?\W*$", re.I),
           re.compile(r"^\W*(personal|my|own) (mobile|cell|cellular)( ?phone)?\W*$", re.I),
           re.compile(r"\b(mobile|cell|cellular)\b", re.I))
_NOT_MY_MOBILE = re.compile(r"\b(work|business|office|company|other|fax|pager)\b", re.I)


def phone_type_question(label: str) -> bool:
    """True for "Phone Device Type", "Phone Type", "Type of phone": which KIND of phone the
    number is, never the number itself."""
    lbl = _squash(label)
    return bool(lbl) and len(lbl) <= 120 and bool(_PHONE_TYPE.search(lbl))


def mobile_option(options) -> str | None:
    """The list's mobile choice ("Mobile", "Cell Phone", "Personal Cell"), None when it has none."""
    opts = [str(o) for o in (options or []) if str(o).strip()]
    for i, rx in enumerate(_MOBILE):
        for o in opts:
            if rx.search(o) and not (i == len(_MOBILE) - 1 and _NOT_MY_MOBILE.search(o)):
                return o
    return None


def phone_type_answer(label: str, options, saved: str = "", field_type: str = "select") -> tuple[str, str] | None:
    """(answer, origin) for a phone type question: the person's saved answer when it is one of
    the choices ("library"), else the mobile choice ("common_sense"); a text box, or a list whose
    choices were not read, gets the saved answer or "Mobile". None only when a list has no
    mobile choice at all."""
    if not phone_type_question(label) or (field_type or "").lower() == "checkbox":
        return None
    opts = [str(o) for o in (options or []) if str(o).strip()]
    saved = _squash(saved)
    if opts:
        if saved:
            hit = next((o for o in opts if _squash(o).lower() == saved.lower()), None)
            if hit:
                return hit, "library"
        v = mobile_option(opts)
        return (v, "common_sense") if v else None
    return (saved, "library") if saved else ("Mobile", "common_sense")


# ---------------------------------------------------------------------------- nothing to list
# What a question asks for when there is nothing to list: "... or indicate N/A", "if none, write
# None", "enter N/A if not applicable". The word as the question writes it; "N/A" when it says none.
_NONE_ASKED = re.compile(
    r"(?:indicate|write|enter|type|put|state|answer|respond(?: with)?|mark|say|use)\s+[\"'“‘(]?"
    r"(?P<a>n\s?/\s?a|none|not applicable)\b"
    r"|[\"'“‘(]?(?P<b>n\s?/\s?a|none)[\"'”’)]?\s+if (?:none|not applicable|there are none|this does not apply)", re.I)
_NONE_SAID = re.compile(r"^\W*(none|no|nope|n\s?/?\s?a|not applicable|nil|nothing|no other names?|i have (none|not))\W*$", re.I)


def none_word(label: str) -> str:
    """The word the question asks for when there is nothing to list, as it writes it ("N/A",
    "None"); "N/A" when the question names none."""
    m = _NONE_ASKED.search(_squash(label))
    w = (m.group("a") or m.group("b")) if m else ""
    return re.sub(r"\s+", "", w) if w else "N/A"


def said_none(answer: str) -> bool:
    """True when a saved answer says there is nothing ("None", "N/A", "No")."""
    return bool(_NONE_SAID.match(_squash(answer)))


# ---------------------------------------------------------------------------- other names used
OTHER_NAMES_KEY = "@other_names"
_ALIASES = re.compile(r"\balias(es)?\b|\b(other|another|former|previous|prior|maiden|different) (legal )?names?\b"
                      r"|\bother name\(s\)|\bnames? (you have |you've )?(previously |ever )?(used|gone by|been known (by|as))\b"
                      r"|\balso known as\b|\ba\.?k\.?a\b", re.I)
# Someone else's name, or a name that is not a person's: never this question.
_ALIASES_NOT = re.compile(r"\b(reference|referr|emergency|manager|supervisor|spouse|parent|guardian|company|employer|school"
                          r"|universit|business|product|preferred name)\b", re.I)


def other_names_question(label: str) -> bool:
    """True for "List any aliases or other name(s) you have used or currently use", "Have you
    ever used another name?", "Former or maiden name"."""
    lbl = _squash(label)
    return bool(lbl) and len(lbl) <= 300 and bool(_ALIASES.search(lbl)) and not _ALIASES_NOT.search(lbl)


def other_names_answer(label: str, saved: str, options=None, field_type: str = "text") -> tuple[str, str] | None:
    """(answer, "library") from the person's standing answer in Apply setup (``@other_names``),
    else None (theirs: never a guess). Names they gave fill a text box as given. "None" fills what
    the question asks for when there is nothing ("N/A", "None"), and a Yes / No form of the
    question ("Have you used another name?") gets No, or Yes when they gave names."""
    saved = _squash(saved)
    if not saved or not other_names_question(label):
        return None
    none = said_none(saved)
    opts = [str(o) for o in (options or []) if str(o).strip()]
    t = (field_type or "text").lower()
    if opts or t in ("select", "radio"):
        v = workauth.pick_yes_no(not none, opts) if opts else None
        return (v, "library") if v else None
    if t not in ("text", "textarea"):
        return None
    return (none_word(label) if none else saved), "library"


# ---------------------------------------------------------------------------- connections, as a list
_CONNECTIONS = re.compile(r"\b(connections?|relationships?|acquaintances?|contacts)\b", re.I)
_LISTS = re.compile(r"^\W*(please )?(list|name|identify|provide|state|describe|disclose|tell us)\b", re.I)


def relatives_list_question(label: str) -> bool:
    """True for the free-text form of "do you know or are you related to anyone employed here?":
    "List all close personal and professional connections employed by Acme and their
    relationship to you, or indicate N/A.", "Please list any relatives who work at Acme". Never
    a follow-up to a Yes ("If yes, please list ...": that box stays empty), a public official, a
    competitor, a client or a referral."""
    lbl = _squash(label)
    if not lbl or len(lbl) > 400 or not _LISTS.search(lbl) or _REL_NOT.search(lbl):
        return False
    return bool((_REL.search(lbl) or _CONNECTIONS.search(lbl)) and _REL_WORK.search(lbl))


def relatives_list_answer(label: str, library, field_type: str = "text") -> tuple[str, str] | None:
    """("N/A" | "None" as the question asks, "library") when the person saved a standing No on
    relatives at a company they apply to, else None (theirs to list)."""
    if (field_type or "text").lower() not in ("text", "textarea") or not relatives_list_question(label):
        return None
    return (none_word(label), "library") if relatives_saved(library) == "No" else None


# ---- (2026-12-14, Primerica's Workday) "What is your desired start date?" as a date box ------------
# Its Month / Day / Year boxes took only "03" from the saved availability ("March"): no day, no
# year, and the finish then typed into it three times and left it empty. A date box needs a whole
# date: the person's saved availability made into one (a full date as it is; a month alone its first
# day, the next time it comes at least two weeks from today; "in 3 weeks", "one month" from today),
# else two weeks from today (any other wording: "Immediately", "Flexible", "Two weeks' notice"; and
# nothing saved at all, autoapply/planner.py).
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_WORD_NUM = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "eight": 8, "ten": 10, "twelve": 12}
START_FLOOR_DAYS = 14


def _safe_date(y: int, m: int, d: int):
    try:
        return _dt.date(y, m, d)
    except ValueError:
        return None


def start_date_when(saved: str, today: _dt.date | None = None) -> str:
    """The saved availability as a whole date (ISO "YYYY-MM-DD") for a start-date box; see above."""
    today = today or _dt.date.today()
    floor = today + _dt.timedelta(days=START_FLOOR_DAYS)
    t = " ".join(str(saved or "").lower().split())
    full = None
    m = re.search(r"\b(\d{1,2})[/.-](\d{1,2})[/.-]((?:19|20)\d{2})\b", t)                # 03/02/2027
    if m:
        full = _safe_date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
    m = None if full else re.search(r"\b((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})\b", t)         # 2027-03-02
    if m:
        full = _safe_date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    mon = re.search(r"\b(" + "|".join(_MONTHS) + r")[a-z]*\.?(?![a-z])", t)
    if not full and mon:
        mi = _MONTHS.index(mon.group(1)) + 1
        after = re.match(r"\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\d)", t[mon.end():])                  # March 3
        before = re.search(r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?$", t[:mon.start()])           # 3 March
        d = int((after or before).group(1)) if (after or before) else 1
        yr = re.search(r"\b((?:19|20)\d{2})\b", t)
        if yr:
            full = _safe_date(int(yr.group(1)), mi, d)
        else:
            full = _safe_date(today.year, mi, d)
            if full and full < today:
                # a month gone this year is next year's; this very month (no day said) is soon
                full = floor if (mi == today.month and not (after or before)) else _safe_date(today.year + 1, mi, d)
    if full:
        return (full if full >= today else floor).isoformat()
    rel = re.search(r"\b(\d{1,2}|" + "|".join(_WORD_NUM) + r")\s*(?:-\s*)?(day|week|month)s?\b", t)
    if rel:
        n = int(rel.group(1)) if rel.group(1).isdigit() else _WORD_NUM[rel.group(1)]
        days = n * {"day": 1, "week": 7, "month": 30}[rel.group(2)]
        return max(today + _dt.timedelta(days=days), today + _dt.timedelta(days=1)).isoformat()
    return floor.isoformat()


def us_date(iso: str) -> str:
    """"2026-12-28" as "12/28/2026", the way a US form's date box reads it."""
    y, m, d = str(iso).split("-")
    return f"{m}/{d}/{y}"
