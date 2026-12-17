"""Talk to a person through Maud (2026-12-16, Part 2 of the Annalisa port).

When the person asks for someone (``wants_person``, deterministic, no AI call), or a help answer
hands off (orb/help.py, escalate true), Maud shows a card in the chat with what would be sent: the
account email, the app version and OS, Maud's one paragraph summary, and the last few messages.
Nothing leaves until the person presses "Send to the team". The broker keeps the case
(worker/src/support.ts); the team answers on the admin dashboard, and the answer shows in Maud as
"SponsorJobs team".

This module holds the pure parts: the request detector, the summary, the chat lines sent with a
case, the OS label, the local state kept in the Orb's preferences, and the fixed lines. The engine
routes are in ui/app.py ("talk to a person").
"""

from __future__ import annotations

import platform
import re

from orb import help as H

REASONS = H.REASONS
CONTEXT_LINES = 6            # the last few chat messages sent with a case
MAX_LINE = 1000
MAX_SUMMARY = 400
MAX_MESSAGE = 2000
THREAD_KEEP = 200            # the case messages kept on this computer

STATE_KEY = "support"        # the Orb's preference holding the case state

OFFER_TEXT = "A person on our team can help with this. Here is what I would send."
SENT_TEXT = "Sent. Your case is {ref}. Someone from our team will answer here, usually within a day."
ADDED_TEXT = "Added to your case {ref}. Someone from our team will answer here."
OPEN_TEXT = "Your case {ref} is open. What you type now goes to our team."
BACK_TEXT = "Back to Maud. Your case {ref} stays open, and team replies still show here."
NOT_NOW_TEXT = "Okay, nothing was sent. Ask me anytime."
LIMIT_TEXT = "You have sent 3 cases today. Email support@sponsorjobs.ai, or try again tomorrow."
FAILED_TEXT = "I couldn't send that just now. Try again in a moment."
CLOSED_TEXT = "Our team closed case {ref}."
RATED_TEXT = "Thanks for telling us."
NO_EMAIL = "Not signed in"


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


SUMMARY_SYSTEM = (
    "You write a short note for the SponsorJobs support team about a person who asked for help in "
    "the app's chat. Say only what they need help with now, and anything already tried for it, in "
    "one or two short sentences in the third person (\"The person ...\"). At most 40 words. Leave "
    "out earlier questions in the chat that are not part of this request. Only facts from the chat: "
    "never guess. No em or en dashes. Reply with the note only, no preamble.")


def fallback_summary(lines: list[dict], reason: str = "") -> str:
    """A summary without a model: the person's own last words."""
    said = [x["text"] for x in lines if x.get("sender") == "user"]
    if not said:
        return "The person asked to talk to someone on the team."
    tail = " ".join(said[-2:])
    lead = "The person asked for a person on the team" if reason == "human_requested" else "The person needs help"
    return H.clean_text(f"{lead}. They wrote: \"{tail[:300]}\"")


def summarize(llm, lines: list[dict], reason: str = "") -> str:
    """Maud's one paragraph for the team, written by the help model from the chat. With nothing
    said before the request (or no model, or a failure) it is a plain line from the chat itself."""
    said = [x for x in lines if x.get("sender") == "user"]
    call = getattr(llm, "help_complete", None)
    if len(said) < 2 or not callable(call):
        return fallback_summary(lines, reason)
    convo = "\n".join(f"{'Person' if x['sender'] == 'user' else 'Maud'}: {x['text']}" for x in lines[-6:])
    try:
        out = call(SUMMARY_SYSTEM, [{"role": "user", "content": f"CHAT:\n{convo}"}], max_tokens=160)
    except Exception:                  # noqa: BLE001 - the plain line stands
        return fallback_summary(lines, reason)
    text = H.clean_text((out or {}).get("text") if isinstance(out, dict) else str(out or ""))
    if not text or (isinstance(out, dict) and out.get("stop_reason") == "refusal") or "{" in text:
        return fallback_summary(lines, reason)
    return text[:MAX_SUMMARY]


def limit_summary(question: str) -> str:
    """(2026-12-17) The summary when the day's 20 help questions are used and the person asks for a
    person: their last question, in their words. Written without a model, so it costs no AI."""
    q = " ".join(str(question or "").split())[:300]
    lead = "The person used all 20 help questions for today and still needs help"
    return H.clean_text(f'{lead}. Their last question: "{q}"' if q else f"{lead}.", None)[:MAX_SUMMARY]


def not_helpful_summary(question: str) -> str:
    """The summary when the person pressed "Not helpful" and then "Ask a person" (Part 3): this
    question only, in their words."""
    q = " ".join(str(question or "").split())[:300]
    lead = "The person said Maud's help answer did not help"
    return H.clean_text(f'{lead}. They asked: "{q}"' if q else f"{lead}.", None)[:MAX_SUMMARY]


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


def offer(*, reason: str, summary: str, lines: list[dict], email: str | None) -> dict:
    """The confirm card's data: what would be sent, in the person's words. The app adds its version."""
    return {"reason": reason if reason in REASONS else "human_requested", "summary": summary[:MAX_SUMMARY],
            "email": email or "", "os": os_label(), "messages": lines}


# ----------------------------------------------------------------------------- the local state

def empty_state() -> dict:
    return {"ref": None, "status": None, "talking": False, "last": 0, "seen": 0, "thread": [],
            "rate": None, "rated": []}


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


def public(state: dict) -> dict:
    """What the page gets: the case, whether typing goes to the team, the messages and unread count."""
    open_ = bool(state.get("ref")) and state.get("status") in ("waiting", "answered")
    return {"case": {"ref": state.get("ref"), "status": state.get("status")} if state.get("ref") else None,
            "open": open_, "talking": bool(open_ and state.get("talking")),
            "thread": [m for m in state.get("thread") or [] if m.get("sender") in ("user", "team")],
            "unread": unread(state), "seen": int(state.get("seen") or 0), "rate": state.get("rate")}
