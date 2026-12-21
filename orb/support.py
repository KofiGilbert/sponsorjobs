"""Talk to a person through Maud (2026-12-16, Part 2 of the Annalisa port; 2026-12-17 "Connect me to
an agent", after Annalisa's escalation).

Every hand-off (the person asks for someone, ``wants_person``, deterministic, no AI call; a help
answer hands off, orb/help.py escalate true; the day's 20 help questions are used; "Not helpful")
puts ONE button under Maud's reply: "Connect me to an agent". A click asks the person to write their
request; what they send next is the case. The app attaches, as Annalisa does, the account email
(the broker reads it), the app version and OS, the reason, and the last few chat messages. No AI is
spent: the case's summary is the person's own request. The broker keeps the case
(worker/src/support.ts) and says whether someone on the team is in the admin now (``team_online``),
which picks Maud's next line. The team answers on the admin dashboard, and the answer shows in Maud
as "SponsorJobs team".

This module holds the pure parts: the request detector, the chat lines sent with a case, the OS
label, the local state kept in the Orb's preferences, and the fixed lines. The engine routes are in
ui/app.py ("talk to a person").
"""

from __future__ import annotations

import platform
import re
import time

from orb import help as H

REASONS = H.REASONS
CONTEXT_LINES = 6            # the last few chat messages sent with a case
MAX_LINE = 1000
MAX_SUMMARY = 1200          # the broker's own cap on a case's summary (worker/src/support.ts)
MAX_MESSAGE = 2000
THREAD_KEEP = 200            # the case messages kept on this computer

STATE_KEY = "support"        # the Orb's preference holding the case state

# Maud's fixed lines. Each has a key the page translates it with (ui/static/locales, "support.line.<key>").
PERSON_TEXT = "A person on our team can help with this."
ASK_TEXT = "Write your request below and press Send."
SENT_ONLINE_TEXT = "Thanks. Your request is with our team (case {ref}). An agent will be with you shortly, right here."
SENT_AWAY_TEXT = ("Thanks. Your request is with our team (case {ref}). Everyone is away right now, so an agent will "
                  "answer you here, usually within a day.")
ADDED_TEXT = "Added to your case {ref}. Someone from our team will answer here."
OPEN_TEXT = "Your case {ref} is open. Write here and the team will see it."
BACK_TEXT = "Back to Maud. Your case {ref} stays open, and team replies still show here."
SHORT_TEXT = "Write a few words about what you need, then press Send."
# (2026-12-21) never names a count or a limit
LIMIT_TEXT = "Our team already has your earlier requests and will reply here soon. For anything else, email support@sponsorjobs.ai."
FAILED_TEXT = "I couldn't send that just now. Try again in a moment."
CLOSED_TEXT = "Our team closed case {ref}."
RATED_TEXT = "Thanks for telling us."
LINES = {"person": PERSON_TEXT, "ask": ASK_TEXT, "sent_online": SENT_ONLINE_TEXT, "sent_away": SENT_AWAY_TEXT,
         "added": ADDED_TEXT, "open": OPEN_TEXT, "back": BACK_TEXT, "short": SHORT_TEXT, "limit": LIMIT_TEXT}
ASK_KEEP_SECONDS = 3600      # "Write your request" waits this long, then typing goes to Maud again


# ----------------------------------------------------------------------------- asking for a person

_A = r"(?:a |an |some |the |your |one of your )?"
_WHO = r"(?:real |actual |live |human )?(?:person|human|someone|somebody|support|agent|representative|rep|people|staff)"
_PERSON = re.compile(
    r"\b(?:talk|speak|chat|get through)\s+(?:to|with)\s+" + _A + _WHO + r"\b"
    r"|\b(?:talk|speak|chat)\s+(?:to|with)\s+(?:your|the|sponsorjobs)\s+team\b"
    r"|\b(?:contact|reach|message|email|e-mail)\s+(?:the\s+|your\s+)?(?:support|support team|customer service|help desk|helpdesk)\b"
    r"|\b(?:real|actual|live)\s+(?:person|human|agent)\b"
    r"|\b(?:need|want|get|give me|connect me (?:to|with))\s+(?:a |an )?(?:human|person|agent|representative)\b"
    r"|\bcustomer (?:service|support|care)\b"
    r"|\bis (?:there|anyone) (?:a |any )?(?:human|person|real person)\b"
    r"|\b(?:human|person|agent|representative)\s+please\b"
    r"|^\s*(?:human|agent|support|representative|operator|a person|a human)\s*[.!?]*\s*$",
    re.I)
# "agent" alone is often the apply agent: these never count as asking for a person
_NOT_PERSON = re.compile(r"\b(?:apply|autofill|ai|browser)\s+agent\b|\brecruiter\b|\bhiring (?:manager|team)\b", re.I)


def wants_person(text: str) -> bool:
    """The person asked, in plain words, to talk to someone on the team."""
    t = " ".join(str(text or "").replace("’", "'").split())
    if not t or len(t) > 400:
        return False
    if _NOT_PERSON.search(t) and not re.search(r"\b(?:human|real person|support team|customer service)\b", t, re.I):
        return False
    return bool(_PERSON.search(t))


# ----------------------------------------------------------------------------- what is sent

def context_lines(history: list | None, n: int = CONTEXT_LINES) -> list[dict]:
    """The last few chat messages as {sender: user|maud, text}, oldest first."""
    out = []
    for h in (history or [])[-n:]:
        if not isinstance(h, dict):
            continue
        sender = "maud" if h.get("role") in ("assistant", "agent", "maud") else "user"
        text = " ".join(str(h.get("text") or h.get("content") or "").split())[:MAX_LINE]
        if text:
            out.append({"sender": sender, "text": text})
    return out


def request_summary(text: str) -> str:
    """The case's summary: the person's own request, in their words (no model writes it). Line
    breaks are kept (one blank line at most); spaces inside a line are folded."""
    lines = [" ".join(line.split()) for line in str(text or "").splitlines()]
    out = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return out[:MAX_SUMMARY].rstrip()


def os_label() -> str:
    """"macOS 15.2", "Windows 11", "Linux"."""
    sysname = platform.system()
    try:
        if sysname == "Darwin":
            ver = platform.mac_ver()[0]
            return f"macOS {ver}".strip()
        if sysname == "Windows":
            rel = platform.release()
            return f"Windows {rel}".strip()
    except Exception:                  # noqa: BLE001
        pass
    return sysname or "unknown"


# ----------------------------------------------------------------------------- the local state

def empty_state() -> dict:
    return {"ref": None, "status": None, "talking": False, "last": 0, "seen": 0, "thread": [],
            "rate": None, "rated": [], "asking": None}


def asking(state: dict, now: float) -> str | None:
    """The reason Maud is waiting on the person's request for ("Write your request below"), or None:
    never with a case open, and never past ASK_KEEP_SECONDS (a restart a day later types to Maud)."""
    a = state.get("asking") if isinstance(state, dict) else None
    if not isinstance(a, dict) or a.get("reason") not in REASONS:
        return None
    if bool(state.get("ref")) and state.get("status") in ("waiting", "answered"):
        return None
    try:
        fresh = 0 <= now - float(a.get("at") or 0) <= ASK_KEEP_SECONDS
    except (TypeError, ValueError):
        fresh = False
    return a["reason"] if fresh else None


def merge(state: dict | None, got: dict) -> dict:
    """The broker's answer (GET /support/case) folded into the local state. A new case starts a new
    thread; the cursor moves to the newest message; a closed, unrated case asks for a rating once."""
    st = {**empty_state(), **(state or {})}
    case = got.get("case") if isinstance(got, dict) else None
    if not case:
        return {**st, "ref": None, "status": None, "talking": False, "thread": [], "last": 0, "seen": 0, "rate": None}
    if case.get("ref") != st.get("ref"):
        st.update(ref=case.get("ref"), thread=[], last=0, seen=0, talking=case.get("status") != "closed", rate=None)
    known = {m.get("id") for m in st["thread"]}
    for m in got.get("messages") or []:
        if isinstance(m, dict) and m.get("id") not in known:
            st["thread"].append({"id": int(m.get("id") or 0), "sender": m.get("sender"), "text": str(m.get("text") or ""),
                                 "at": m.get("at")})
    st["thread"] = st["thread"][-THREAD_KEEP:]
    st["last"] = max([st.get("last") or 0] + [m["id"] for m in st["thread"]])
    was = st.get("status")
    st["status"] = case.get("status")
    if st["status"] == "closed":
        st["talking"] = False
        if not case.get("rating") and case.get("ref") not in st["rated"]:
            st["rate"] = case.get("ref")
        else:
            st["rate"] = None
    elif was == "closed":
        st["rate"] = None
    return st


def unread(state: dict) -> int:
    """Team replies the person has not seen in the chat yet."""
    seen = int(state.get("seen") or 0)
    return sum(1 for m in state.get("thread") or [] if m.get("sender") == "team" and int(m.get("id") or 0) > seen)


def public(state: dict, now: float | None = None) -> dict:
    """What the page gets: the case, whether typing goes to the team, the messages and unread count,
    and ``asking``: Maud is waiting on the person's request (what they type next becomes the case)."""
    open_ = bool(state.get("ref")) and state.get("status") in ("waiting", "answered")
    return {"case": {"ref": state.get("ref"), "status": state.get("status")} if state.get("ref") else None,
            "open": open_, "talking": bool(open_ and state.get("talking")),
            "asking": bool(asking(state, time.time() if now is None else now)),
            "thread": [m for m in state.get("thread") or [] if m.get("sender") in ("user", "team")],
            "unread": unread(state), "seen": int(state.get("seen") or 0), "rate": state.get("rate")}
