"""The Orb's pure rules: switches, nudge pacing and the chat limits.

Every function takes ``now`` (and the data) as arguments, so a test passes its own clock.

Owner rules (2026-11-26):
* Nudges come only from real data, one concrete thing each (a follow-up due, a resume ready, an
  interview booked, new matches on a saved search, a saved fact that went stale).
* At most 3 unasked bubbles a day and one per 30 minutes; never while the person types or while
  Autofill runs; none in quiet hours.
* Dismissing the same kind twice turns that kind off for 7 days.
* The AI suggests, the person clicks: a nudge only ever carries a button, never an action.
"""
from __future__ import annotations

import os
import re
from datetime import datetime, timedelta

MAX_PER_DAY = 3                 # unasked bubbles a day
MIN_GAP = timedelta(minutes=30)
SNOOZE_AFTER = 2                # dismissals of one kind in a row
SNOOZE_FOR = timedelta(days=7)

# kind -> priority (higher first), repeat window (None: never again for the same key), lifetime.
# (2026-11-27, QA) Every nudge is ONE concrete thing with ONE action ("Follow up with Acme
# (applied Nov 23)" [Draft email]), never a total ("40 things wait on you"): the totals were
# vague and repeated the lines above them, so the "daily" summary kind is gone.
KINDS: dict[str, dict] = {
    "followup": {"priority": 80, "repeat": timedelta(days=3), "ttl": timedelta(days=14)},
    "practice": {"priority": 78, "repeat": timedelta(days=3), "ttl": timedelta(days=14)},
    "ready":    {"priority": 75, "repeat": timedelta(days=2), "ttl": timedelta(days=10)},
    # (2026-11-26) the daily sweep: a fill over a day old with no sign it was sent, asked once
    "sent":     {"priority": 72, "repeat": None, "ttl": timedelta(days=2)},
    "facts":    {"priority": 65, "repeat": timedelta(days=7), "ttl": timedelta(days=30)},
    "matches":  {"priority": 50, "repeat": None, "ttl": timedelta(days=3)},
}
WAITING_TOP = 3                 # the chat's opening lists this many, then "and N more"

# The chat: a per-hour message cap, then a daily spend cap on the model turns; past either the
# assistant still answers, from rules only (no model call).
CHAT_PER_HOUR = int(os.environ.get("SJ_ORB_CHAT_PER_HOUR") or 30)
CHAT_DAILY_CENTS = float(os.environ.get("SJ_ORB_CHAT_DAILY_CENTS") or 25)
CHAT_TURN_CENTS = 0.2           # one intent parse on the small model, rounded up

EVENT_KEEP = timedelta(days=180)
MEMORY_KEEP = 20                # chat summaries kept
CHAT_KEEP = 40                  # raw turns kept for the open chat


def flag(name: str, env=None, default: bool = True) -> bool:
    """An Orb switch from the environment: "0" turns it off, "1" on, anything else the default.
    SJ_ORB is the kill switch for the whole Orb; SJ_ORB_NUDGES for the unasked bubbles only."""
    raw = str((os.environ if env is None else env).get(name) or "").strip()
    if raw == "0":
        return False
    if raw == "1":
        return True
    return default


def enabled(*, env_on: bool, setting_on: bool, remote_on: bool) -> tuple[bool, str]:
    """Is the Orb on, and if not, why ("env" | "setting" | "remote")."""
    if not env_on:
        return False, "env"
    if not remote_on:
        return False, "remote"
    if not setting_on:
        return False, "setting"
    return True, ""


def in_quiet_hours(hour: int, start: int, end: int) -> bool:
    """The same quiet hours as the notifications (notify/alerts.py): start == end means none."""
    if start == end:
        return False
    if start < end:
        return start <= hour < end
    return hour >= start or hour < end


def iso(t: datetime) -> str:
    return t.replace(microsecond=0).isoformat()


def parse(s) -> datetime | None:
    try:
        return datetime.fromisoformat(str(s)) if s else None
    except ValueError:
        return None


def expires_at(kind: str, now: datetime) -> str:
    return iso(now + KINDS.get(kind, {"ttl": timedelta(days=1)})["ttl"])


def may_repeat(kind: str, shown_at, now: datetime) -> bool:
    """A nudge already shown comes back only after its kind's repeat window."""
    rep = KINDS.get(kind, {}).get("repeat")
    t = parse(shown_at)
    return bool(rep and t and now - t >= rep)


def may_show(*, now: datetime, shown_today: int, last_shown, typing: bool, autofill: bool,
             quiet: bool) -> tuple[bool, str]:
    """May ONE unasked bubble show now? (ok, why not)."""
    if typing:
        return False, "typing"
    if autofill:
        return False, "autofill"
    if quiet:
        return False, "quiet"
    if shown_today >= MAX_PER_DAY:
        return False, "cap"
    t = parse(last_shown)
    if t and now - t < MIN_GAP:
        return False, "gap"
    return True, ""


def rank(rows: list[dict]) -> list[dict]:
    """What waits, most important first, ONE KIND AT A TIME: the best of each kind by the kinds'
    priority, then the second of each, and so on. Fifteen follow-ups never push the interview or
    the ready resume out of the top three. Within a kind the rows keep their order (the data's
    own: the oldest follow-up first, the best fit first)."""
    groups: dict[str, list[dict]] = {}
    for r in rows:
        groups.setdefault(str(r.get("type") or ""), []).append(r)
    kinds = sorted(groups, key=lambda k: -int((KINDS.get(k) or {}).get("priority")
                                               or max([int(x.get("priority") or 0) for x in groups[k]] or [0])))
    out: list[dict] = []
    depth = 0
    while len(out) < len(rows):
        for k in kinds:
            if depth < len(groups[k]):
                out.append(groups[k][depth])
        depth += 1
    return out


def pick(rows: list[dict], *, snoozed: set[str], shown_kinds: dict | None = None,
         order: dict | None = None) -> dict | None:
    """The pending nudge to show: a kind not shown yet today first (so one busy kind never takes
    all three bubbles), then the highest priority, then the data's own order (``order``: dedup key
    -> its place in today's list, the best fit or the oldest follow-up first), then the oldest."""
    live = [r for r in rows if r.get("status") == "pending" and r.get("type") not in snoozed]
    if not live:
        return None
    seen = shown_kinds or {}
    place = order or {}
    live.sort(key=lambda r: (int(seen.get(r.get("type"), 0)), -int(r.get("priority") or 0),
                             int(place.get(r.get("dedup_key"), 10 ** 6)),
                             str(r.get("created_at") or ""), int(r.get("id") or 0)))
    return live[0]


def chat_mode(*, last_hour: int, spent_cents: float) -> str:
    """"ai" while under both caps, else "rules" (answers from the app's own data only)."""
    if last_hour >= CHAT_PER_HOUR or spent_cents >= CHAT_DAILY_CENTS:
        return "rules"
    return "ai"


def mute_command(text: str) -> str:
    """"mute" / "unmute" typed in the chat: handled on this computer, no AI call."""
    t = " ".join(str(text or "").lower().split()).strip(" .!")
    if t in ("mute", "mute sound", "mute sounds", "be quiet", "sound off"):
        return "mute"
    if t in ("unmute", "unmute sound", "unmute sounds", "sound on"):
        return "unmute"
    return ""


# (2026-11-27, QA) The Orb's own questions, typed or pressed, answered from the person's data on
# this computer with no AI call: what waits, which jobs to apply to, interview practice, and how
# the assistant works. Anything else goes to the assistant as before.
#
# (2026-12-17, Kofi: "they will probably ask, How do I know which jobs offer sponsorship, or how do
# i know which jobs i can work on stem-opt") Two "how do I find" questions are taught here too, with
# a button that sets the Jobs page's Sponsorship filter for them: jobs that sponsor a visa, and
# STEM OPT jobs. Only FIND questions: one that asks what a word means ("what does STEM OPT eligible
# mean", "what is a sponsor record"), or about one job or the person's own employer, still goes to
# the help answers, which carry the details.
_JOBS = r"\b(jobs?|roles?|positions?|openings?|employers?|companies|company|firms?)\b"
_FIND = re.compile(r"\b(how|where|which|find|show|search|filter|list|see|look|spot|identify|get)\b|"
                   r"\bwhat (jobs?|roles?|positions?|companies|employers)\b|"
                   r"^(visa |h-?1b |stem[- ]?opt |e-?verify )?(sponsor\w*|visa|h-?1b|stem[- ]?opt|e-?verify)"
                   r"( visa)? (jobs?|roles?|employers|companies)$|"
                   r"^(jobs?|roles?|companies|employers) (that|which|who) ")
_NOT_FIND = re.compile(r"\bmean(s|ing|t)?\b|\bwhat(?:'s| is| are| does| do)\b|\bexplain\b|\bdefin|"
                       r"\b(this|that|the) (job|role|company|employer|position)\b|"
                       r"\bmy (employer|company|job|boss|manager|current)\b|"
                       r"\b(ask|tell|negotiate|convince|request)\b|\b\d+\b")


class _Finds:
    """A question about FINDING jobs on one topic: the topic, jobs or employers, a find word, and
    not a question about what a word means, about one job, or a search with numbers in it."""

    def __init__(self, topic: str):
        self.topic = re.compile(topic)

    def search(self, t: str) -> bool:
        return bool(self.topic.search(t) and re.search(_JOBS, t) and _FIND.search(t) and not _NOT_FIND.search(t))


_Q = (
    # first: "which jobs can I apply to on STEM OPT" is a STEM OPT question, not "today"
    ("stemopt", _Finds(r"\bstem[- ]?opt\b|\be-?verify\b")),
    ("sponsors", _Finds(r"\bsponsor\w*|\bvisas?\b|\bh-?1b\b|\bgreen ?cards?\b")),
    ("today", re.compile(r"\b(which|what) (jobs?|roles?|applications?)\b.*\bapply\b|\bapply (to|for) today\b|"
                         r"\bwhere should i apply\b|\bwhat should i apply\b")),
    ("practice", re.compile(r"\bpractic[es]\b.*\binterview|\binterview (practice|prep)\b|\bmock interview\b|"
                            r"\bprepare for (my|the|an) (next )?interview\b|\b(any|my|next|upcoming|what) interviews?\b")),
    ("waiting", re.compile(r"\bwhat('?s| is| are)? (waiting|left|pending)\b|\bwhat waits\b|\bwaiting (on|for) me\b|"
                           r"\bwhat (do|should) i (need to )?do (next|today|now)\b|\bmy to ?do\b|"
                           r"\b(any|my|which) follow.?ups?\b|\bwho should i follow up\b")),
    ("how", re.compile(r"\bhow do(es)? (you|this|the assistant) work\b|\bwhat can you do\b|\bwho are you\b|"
                       r"\bwhat are you\b|\bhow do i use you\b")),
)


def orb_question(text: str) -> str:
    """"stemopt" | "sponsors" | "waiting" | "today" | "practice" | "how" for one of the Orb's own
    questions, else ""."""
    t = " ".join(str(text or "").lower().replace("\u2019", "'").split()).strip(" ?.!")
    if not t or len(t) > 120:
        return ""
    for kind, rx in _Q:
        if rx.search(t):
            return kind
    return ""


HOW_TEXT = ("I am your job search helper. I work from what is in SponsorJobs on this computer: your "
            "resumes, your Tracker and your profile. When you press Autofill, I fill the form and point "
            "at anything I am not sure of. I never press Submit, you do. I nudge you at most 3 times a "
            "day, and only about real things. Right click me to mute me or turn me off.")


# (2026-12-17) The two "how do I find" answers: the steps in the app's own words (the filter and
# badge names on the Jobs page), short, and a button that takes them: Jobs, with only that box
# ticked under Sponsorship. "visa" is the box's code (ui/templates/index.html, #jfVisaDD).
FIND_ANSWERS = {
    "sponsors": {
        "text": ("Here is how:\n"
                 "1. Open Jobs.\n"
                 "2. Open the Sponsorship filter and pick Sponsors a visa, or a visa type such as H-1B "
                 "or Green Card.\n\n"
                 "Each job shows a badge. Sponsorship available means the ad says so. H-1B or Green Card "
                 "means the employer has sponsored before. Hover a badge to see why."),
        "action": {"nav": "jobs", "visa": "SPONSORED", "label": "Show jobs that sponsor"},
    },
    "stemopt": {
        "text": ("STEM OPT needs an employer enrolled in E-Verify. Here is how to find them:\n"
                 "1. Open Jobs.\n"
                 "2. Open the Sponsorship filter and pick STEM OPT.\n\n"
                 "Those jobs carry a STEM OPT eligible badge. Enrollment can lapse, so confirm with "
                 "the employer before you rely on it."),
        "action": {"nav": "jobs", "visa": "STEM-OPT", "label": "Show STEM OPT jobs"},
    },
}


# (2026-11-27, owner's idea) A short confetti burst over the window when something good happens:
# light for a routine submit, bigger for a milestone. Never with reduced motion (the Orb's own
# celebrate face and the bubble line say it then), never when Celebrations is off in Settings.
CELEBRATE_EVENTS = ("submitted", "interviewing", "offer")


def celebration(event: str, *, applied_total: int = 0, enabled: bool = True, reduced_motion: bool = False) -> str:
    """"" (none) | "light" | "big". A submit is light, except the first application ever and
    every 10th, which are big; an interview or an offer is always big."""
    if not enabled or reduced_motion or event not in CELEBRATE_EVENTS:
        return ""
    if event in ("interviewing", "offer"):
        return "big"
    n = int(applied_total or 0)
    return "big" if n == 1 or (n > 0 and n % 10 == 0) else "light"


# (2026-12-17, the owner) Maud explains Autofill as her own skill that gets quicker with use (Google
# PAIR "set the right expectations"; Microsoft HAX guidelines 1, 2 and 11). Three lines, each at its
# moment and never repeated, kept in the orb_pref "autofill_learning":
#   intro     the first Autofill result ever: she asks once and remembers, so every form gets quicker
#   learned   the first time an answer the person typed is really saved (learned > 0)
#   improved  a page needed fewer answers than their first one (at least 2 fewer), at most once a week
AUTOFILL_LEARNING_KEY = "autofill_learning"
IMPROVE_EVERY = timedelta(days=7)
IMPROVE_MIN = 2


def autofill_moment(state: dict | None, event: str, *, left=None, learned=0, now: datetime) -> tuple[dict, dict]:
    """(what Maud says, the new state). ``event``: "end" (an Autofill result, ``left`` fields left
    for the person) or "learned" (``learned`` answers saved). What she says is {} or one of
    {"intro": True}, {"learned": True}, {"improved": {"n": n, "m": m}}. The state is
    {intro_at, first_left, learned_at, improved_at}; only the keys this moment sets change."""
    st = dict(state) if isinstance(state, dict) else {}
    if event == "learned":
        try:
            k = int(learned or 0)
        except (TypeError, ValueError):
            k = 0
        if k > 0 and not st.get("learned_at"):
            st["learned_at"] = iso(now)
            return {"learned": True}, st
        return {}, st
    if event != "end":
        return {}, st
    try:
        n = None if left is None else max(0, int(left))
    except (TypeError, ValueError):
        n = None
    if not st.get("intro_at"):
        st["intro_at"] = iso(now)
        if n is not None:
            st["first_left"] = n
        return {"intro": True}, st
    if n is not None and st.get("first_left") is None:
        st["first_left"] = n               # the first run had no count: the first one that has
        return {}, st
    m = st.get("first_left")
    if n is None or not isinstance(m, int) or not (n < m and m - n >= IMPROVE_MIN):
        return {}, st
    last = parse(st.get("improved_at"))
    if last and now - last < IMPROVE_EVERY:
        return {}, st
    st["improved_at"] = iso(now)
    return {"improved": {"n": n, "m": m}}, st
