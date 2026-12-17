"""Maud's daily message (2026-12-17, Kofi: "a small motivational message to help them keep going").

Once a day, the first time the app opens, Maud's bubble on Home says one line: a practical tip or a
word of encouragement, chosen by what the person's week looks like (a rejection, an interview, a
quiet week, progress, coming back after a break). Research (scratchpad notes, 2026-12-17): one true
thing plus one small step; no streaks, guilt, promises or famous quotes; at most once a day, from the
second day on; nothing repeats within about two months; an off switch in the bubble and in Settings.

Every line ships in orb/daily_messages.json, written and checked ahead of time; nothing here is made
up by a model. A line that states a visa rule carries a review date and is not shown after it.
"""
from __future__ import annotations

import hashlib
import json
from datetime import date
from pathlib import Path

MESSAGES_PATH = Path(__file__).with_name("daily_messages.json")
LANGS = ("en", "de", "es", "fr", "pt")
NO_REPEAT_DAYS = 60
WHENS = ("rejection", "interview", "returning", "progress", "quiet", "any")   # the order they win in
REJECTION_DAYS = 2        # a card closed as rejected within this many days
INTERVIEW_DAYS = 3        # a card moved to Interviewing within this many days
QUIET_DAYS = 7            # no resume tailored and no Tracker move for this long
RETURNING_DAYS = 5        # the app last opened this many days ago or more
GO = {
    "jobs": {"nav": "jobs"},
    "jobs_sponsors": {"nav": "jobs", "visa": "SPONSORED"},
    "jobs_stemopt": {"nav": "jobs", "visa": "STEM-OPT"},
    "tracker": {"nav": "tracker"},
    "prep": {"nav": "prep"},
    "projects": {"nav": "projects"},
    "resumes": {"nav": "cvs"},
}

_CACHE: list[dict] | None = None


def load(path: Path | None = None) -> list[dict]:
    """The shipped lines (cached), or another file's (tests)."""
    global _CACHE
    if path is not None:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    if _CACHE is None:
        _CACHE = json.loads(Path(MESSAGES_PATH).read_text(encoding="utf-8"))
    return _CACHE


def _day(v) -> date | None:
    try:
        return date.fromisoformat(str(v or "")[:10])
    except ValueError:
        return None


def situation(today: date, *, rejected: list = (), interviews: list = (), tailored: list = (),
              moves: list = (), last_open=None) -> set[str]:
    """What the week looks like, from dates: cards closed as rejected, cards moved to Interviewing,
    resumes tailored, any Tracker move, and the app's previous open."""
    days = lambda xs: [d for d in (_day(x) for x in xs) if d]   # noqa: E731
    s: set[str] = set()
    if any(0 <= (today - d).days <= REJECTION_DAYS for d in days(rejected)):
        s.add("rejection")
    if any(0 <= (today - d).days <= INTERVIEW_DAYS for d in days(interviews)):
        s.add("interview")
    t = days(tailored)
    if any(0 <= (today - d).days < 7 for d in t):
        s.add("progress")
    elif t and not any(0 <= (today - d).days < QUIET_DAYS for d in t + days(moves)):
        s.add("quiet")                                  # started once, nothing for a week
    lo = _day(last_open)
    if lo and (today - lo).days >= RETURNING_DAYS:
        s.add("returning")
    return s


def pick(messages: list[dict], situations: set[str], seen: dict, today: date, salt: str = "",
         tailored_week: int = 0) -> dict | None:
    """The one message for today: the most pressing situation that has an unseen line, else any.
    Never a line seen in the last NO_REPEAT_DAYS days, never a visa line past its review date, never
    a {tailored} line without a count; lines never seen come first. When every line was seen
    recently, the one seen longest ago."""
    def fresh(m):
        if m.get("visa") and (_day(m.get("review_by")) or date.min) < today:
            return False
        if "{tailored}" in (m.get("text") or {}).get("en", "") and tailored_week < 1:
            return False
        return True
    ok = [m for m in messages if fresh(m)]
    unseen = [m for m in ok if not (_day(seen.get(m["id"])) and (today - _day(seen[m["id"]])).days < NO_REPEAT_DAYS)]
    for w in WHENS:
        if w != "any" and w not in situations:
            continue
        cands = [m for m in unseen if m.get("when") == w]
        if cands:
            return _oldest(cands, seen, today, salt)
    pool = [m for m in ok if m.get("when") == "any"]
    return _oldest(pool, seen, today, salt) if pool else None


def _oldest(cands: list[dict], seen: dict, today: date, salt: str) -> dict:
    """Never seen first, then the one seen longest ago; a fair draw among ties."""
    last = lambda m: _day(seen.get(m["id"])) or date.min   # noqa: E731
    oldest = min(last(m) for m in cands)
    return _choose([m for m in cands if last(m) == oldest], today, salt)


def _choose(cands: list[dict], today: date, salt: str) -> dict:
    h = int(hashlib.sha256(f"{today.isoformat()}|{salt}".encode()).hexdigest(), 16)
    return sorted(cands, key=lambda m: m["id"])[h % len(cands)]


def render(m: dict, lang: str, tailored_week: int = 0) -> dict:
    lang = lang if lang in LANGS else "en"
    text = (m["text"].get(lang) or m["text"]["en"]).replace("{tailored}", str(tailored_week))
    out = {"id": m["id"], "text": text, "action": None}
    a = m.get("action")
    if a and a.get("go") in GO:
        out["action"] = {**GO[a["go"]], "label": a["label"].get(lang) or a["label"]["en"]}
    return out
