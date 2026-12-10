"""Where Autofill and the agent stop (2026-11-26): a small event each time, so the brain is fixed in
general instead of one site at a time.

An event says WHERE and WHY, never WHO: the time, the hiring system and host, the kind of page, the
event type (``TYPES``), the public question and option texts involved (shortened), the agent's own
one-line reason, the step count, the cost so far and the app version. Never the person's answers,
name, email, phone, resume text or anything typed: ``build`` keeps only the fields above and
``scrub`` takes out every saved profile value, email address, long digit run and link from the
texts, whatever the caller sent.

Events are kept on this computer (data/stoplog.jsonl) and sent to the broker in small batches by a
background thread (``flush``): fire-and-forget, never in a run's way, and nothing is lost offline
(the next batch takes it).

(2026-12-10) Run logging, so whole Autofill runs can be read, not only their stops. Every event of
one Autofill run carries the same ``run_id`` (random, made by the shell for that run, never linked
to the person), and three kinds join the stops:

* ``run_finished``: one when a run ends: ``outcome`` (one of ``OUTCOMES``), the furthest ``pages``
  reached, fields ``filled``, the LABELS of the fields ``left`` empty (scrubbed like a question,
  at most ``MAX_LEFT`` of ``MAX_LABEL`` chars, never a value), steps, cost, and ``detail``
  {part, agent}: ``part`` 1 for the Autofill press, 2+ for a page the app filled after the
  person's own Next; ``agent`` the finish decision ("sent", "skipped", "refused" or "").
* ``finish_decision``: whether the agent was sent in after the fast fill (``outcome`` "sent",
  "skipped" or "refused") and ``detail`` {why, refused, left, handed, invalid, next, modal}.
* ``popup_stop``: the walk stopped at a site's pop-up; its title is the ``question``.
"""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

TYPES = ("asked_person", "stuck_loop", "cost_cap", "captcha", "sign_in_wall", "required_left_empty",
         "site_error", "closed_posting", "other", "popup_stop", "run_finished", "finish_decision")
# The kinds that are not a stop: one a run (run_finished) and one a finish decision.
RUN_TYPES = ("run_finished", "finish_decision")
# How a run ended (shell-electron/runlog.js outcomeOf reads the run's end report):
OUTCOMES = ("ready_to_submit",   # the pointer rests on the site's Submit (or a read-only Review), nothing left
            "next_page",         # this page is done; the person presses the site's Next (the app fills the next)
            "needs_person",      # required fields (or a password, a first-time choice) are the person's
            "assessment",        # the site's own assessment step is next
            "job_page",          # still on the job page: the person presses its Apply / Start
            "no_form",           # nothing to fill on the page
            "popup",             # a site pop-up is up: the walk stopped for it
            "sign_in", "captcha", "email_step",
            "closed_posting", "already_applied", "cost_cap",
            "submitted",         # only a site on the verified AUTO allowlist, never on a finish run
            "handed_back",       # a site the app does not fill (LinkedIn, fill by hand)
            "stopped",           # the person's own Stop
            "superseded",        # a newer Autofill took the page
            "page_gone",         # the person moved on or submitted while it ran
            "stalled",           # the page stopped answering, or a field got stuck
            "error", "other")
DECISIONS = ("sent", "skipped", "refused")
FINISH_WHYS = ("job-page", "empty", "invalid", "pages", "handed", "review", "")
REFUSALS = ("paid_only", "used_up", "no_answer", "")
AGENT = DECISIONS + ("",)
PAGE_KINDS = ("job_page", "form", "review", "sign_in", "other")
MAX_QUESTION, MAX_OPTION, MAX_OPTIONS, MAX_REASON = 200, 60, 8, 160
MAX_LEFT, MAX_LABEL = 20, 120
# (2026-12-10) a run's "What I did" lines and what the site showed after each forward press
MAX_DID, MAX_DID_LINE, MAX_REPLIES = 30, 160, 12
SITE_REPLIES = ("code", "error", "changed", "nothing")
KEEP_LINES = 2000
BATCH = 50

# The hiring systems by host (the family names the admin page groups by).
_ATS = (("greenhouse", ("greenhouse.io",)), ("lever", ("lever.co",)), ("ashby", ("ashbyhq.com",)),
        ("workday", ("myworkdayjobs.com", "myworkdaysite.com", "myworkday.com")), ("icims", ("icims.com",)),
        ("smartrecruiters", ("smartrecruiters.com",)), ("workable", ("workable.com",)), ("recruitee", ("recruitee.com",)),
        ("taleo", ("taleo.net",)), ("successfactors", ("successfactors.com", "successfactors.eu", "sapsf.com", "sapsf.eu")),
        ("eightfold", ("eightfold.ai",)), ("phenom", ("phenompeople.com",)), ("jobvite", ("jobvite.com",)),
        ("bamboohr", ("bamboohr.com",)), ("oracle", ("oraclecloud.com",)), ("adp", ("adp.com",)),
        ("ukg", ("ultipro.com", "ukg.net")), ("paylocity", ("paylocity.com",)), ("avature", ("avature.net",)),
        ("jibe", ("jibeapply.com",)), ("dayforce", ("dayforcehcm.com",)))

_EMAIL = re.compile(r"[\w.%+-]+@[\w-]+(\.[\w-]+)+")
_URL = re.compile(r"https?://\S+|www\.\S+", re.I)
_DIGITS = re.compile(r"\+?\(?\d[\d\s().-]{5,}\d")        # a phone, an ID, a card: 7 or more digits with separators
# the shell's random run id (letters), nothing else: never a number that could be a phone or an ID
_RUN_ID = re.compile(r"^(?=.*[A-Za-z])(?!.*\d{7})[A-Za-z0-9_-]{6,40}$")


def host_of(url: str) -> str:
    """The page's host without "www." ("" for no URL)."""
    try:
        h = (urlparse(str(url or "")).hostname or "").lower()
    except ValueError:
        return ""
    return h[4:] if h.startswith("www.") else h


def ats_of(host: str) -> str:
    """The hiring system's family for a host, else "careersite" (a company's own site)."""
    h = str(host or "").lower()
    for name, suffixes in _ATS:
        if any(h == s or h.endswith("." + s) for s in suffixes):
            return name
    return "careersite" if h else ""


def scrub(text, values=None, limit: int = MAX_REASON) -> str:
    """Public words only: every saved profile value (``values``: {key: value}), email address, link
    and long digit run replaced, whitespace folded, cut to ``limit``."""
    s = " ".join(str(text or "").split())
    vals = []
    for v in (values or {}).values():
        if isinstance(v, (list, tuple)):
            vals += [str(x) for x in v]
        elif v is not None:
            vals.append(str(v))
    for v in sorted({" ".join(v.split()) for v in vals if len(" ".join(v.split())) >= 3}, key=len, reverse=True):
        s = re.sub(re.escape(v), "[x]", s, flags=re.I)
    s = _EMAIL.sub("[x]", s)
    s = _URL.sub("[link]", s)
    s = _DIGITS.sub("[x]", s)
    return s[:limit].rstrip()


def build(raw: dict, values=None, version: str = "") -> dict | None:
    """The event as it may be kept and sent, or None when it is not one. Only the listed fields
    survive; every text is scrubbed (``scrub``)."""
    r = raw if isinstance(raw, dict) else {}
    kind = str(r.get("type") or "")
    if kind not in TYPES:
        return None
    host = host_of(r.get("url")) or str(r.get("host") or "").lower()[:120]
    page = str(r.get("page_kind") or "other")
    opts = [scrub(o, values, MAX_OPTION) for o in (r.get("options") or [])[:MAX_OPTIONS] if str(o or "").strip()]
    try:
        steps = max(0, min(999, int(r.get("steps") or 0)))
    except (TypeError, ValueError):
        steps = 0
    try:
        cost = round(max(0.0, min(99.0, float(r.get("cost") or 0))), 4)
    except (TypeError, ValueError):
        cost = 0.0
    ev = {"at": int(r.get("at") or time.time()), "host": scrub(host, values, 120), "ats": ats_of(host),
          "page_kind": page if page in PAGE_KINDS else "other", "type": kind,
          "question": scrub(r.get("question"), values, MAX_QUESTION), "options": opts,
          "reason": scrub(r.get("reason"), values, MAX_REASON), "steps": steps, "cost": cost,
          "version": scrub(r.get("version") or version, None, 24)}
    rid = r.get("run_id")
    if isinstance(rid, str) and _RUN_ID.match(rid):
        ev["run_id"] = rid
    if kind == "run_finished":
        out = str(r.get("outcome") or "")
        left = [scrub(x, values, MAX_LABEL) for x in (r.get("left") if isinstance(r.get("left"), list) else [])
                if isinstance(x, str) and x.strip()]
        d = r.get("detail") if isinstance(r.get("detail"), dict) else {}
        agent = str(d.get("agent") or "")
        ev.update({"outcome": out if out in OUTCOMES else "other", "pages": _int(r.get("pages"), 99),
                   "filled": _int(r.get("filled"), 999), "left": [x for x in left if x][:MAX_LEFT],
                   "detail": {"part": max(1, _int(d.get("part"), 99)), "agent": agent if agent in AGENT else "",
                              "did": _did(d.get("did"), values), "replies": _replies(d.get("replies"), values)}})
    elif kind == "finish_decision":
        dec = str(r.get("outcome") or "")
        d = r.get("detail") if isinstance(r.get("detail"), dict) else {}
        why, refused = str(d.get("why") or ""), str(d.get("refused") or "")
        ev.update({"outcome": dec if dec in DECISIONS else "skipped",
                   "detail": {"why": why if why in FINISH_WHYS else "", "refused": refused if refused in REFUSALS else "",
                              "left": _int(d.get("left"), 999), "handed": _int(d.get("handed"), 999),
                              "invalid": _int(d.get("invalid"), 999), "next": bool(d.get("next")),
                              "modal": bool(d.get("modal"))}})
    return ev


def _did(lines, values=None) -> list:
    """A run's "What I did" lines: scrubbed like a question (never a value), at most MAX_DID."""
    out = []
    for x in lines if isinstance(lines, list) else []:
        t = scrub(x, values, MAX_DID_LINE) if isinstance(x, str) else ""
        if t and t not in out:
            out.append(t)
        if len(out) >= MAX_DID:
            break
    return out


def _replies(items, values=None) -> list:
    """What the site showed after each forward press: {button, saw, text, page}, scrubbed."""
    out = []
    for y in items if isinstance(items, list) else []:
        if not isinstance(y, dict) or str(y.get("saw") or "") not in SITE_REPLIES:
            continue
        out.append({"button": scrub(y.get("button"), values, 40), "saw": str(y.get("saw")),
                    "text": scrub(y.get("text"), values, MAX_DID_LINE), "page": _int(y.get("page"), 99)})
        if len(out) >= MAX_REPLIES:
            break
    return out


def _int(v, top: int) -> int:
    try:
        return max(0, min(top, int(v or 0)))
    except (TypeError, ValueError):
        return 0


# --------------------------------------------------------------------------- the local log
_LOCK = threading.Lock()
_STATE: dict = {"path": None, "send": None, "busy": False}


def configure(path=None, send=None) -> None:
    """Where the log lives, and ``send(events) -> bool`` (the broker POST; True when it took them)."""
    _STATE["path"] = Path(path) if path else None
    _STATE["send"] = send


def _files():
    p = _STATE["path"]
    return (p, p.with_suffix(".sent")) if p else (None, None)


def record(events: list) -> int:
    """Append built events to the local log (the oldest go past KEEP_LINES); returns how many."""
    p, _ = _files()
    evs = [e for e in events or [] if isinstance(e, dict)]
    if not p or not evs:
        return 0
    with _LOCK:
        p.parent.mkdir(parents=True, exist_ok=True)
        try:
            lines = p.read_text(encoding="utf-8").splitlines()
        except OSError:
            lines = []
        lines += [json.dumps(e, ensure_ascii=False) for e in evs]
        drop = max(0, len(lines) - KEEP_LINES)
        p.write_text("\n".join(lines[drop:]) + "\n", encoding="utf-8")
        if drop:
            _set_sent(max(0, _sent() - drop))
    return len(evs)


def _sent() -> int:
    _, s = _files()
    try:
        return int(s.read_text(encoding="utf-8").strip() or 0)
    except (OSError, ValueError, AttributeError):
        return 0


def _set_sent(n: int) -> None:
    _, s = _files()
    if s:
        s.write_text(str(max(0, n)), encoding="utf-8")


def pending() -> list:
    """The events not sent yet, oldest first."""
    p, _ = _files()
    if not p:
        return []
    with _LOCK:
        try:
            lines = p.read_text(encoding="utf-8").splitlines()
        except OSError:
            return []
        start = min(_sent(), len(lines))
    out = []
    for ln in lines[start:]:
        try:
            out.append(json.loads(ln))
        except ValueError:
            out.append(None)
    return out


def flush_once() -> int:
    """Send one batch; returns how many the broker took (0 offline or refused: kept for later)."""
    send = _STATE["send"]
    todo = pending()[:BATCH]
    if not send or not todo:
        return 0
    good = [e for e in todo if isinstance(e, dict)]
    try:
        ok = bool(send(good)) if good else True
    except Exception:                                    # noqa: BLE001 - offline: the next one takes it
        ok = False
    if not ok:
        return 0
    with _LOCK:
        _set_sent(_sent() + len(todo))
    return len(good)


def flush() -> None:
    """Send what is waiting in the background, a batch at a time, never twice at once."""
    with _LOCK:
        if _STATE["busy"]:
            return
        _STATE["busy"] = True

    def work():
        try:
            for _ in range(20):
                if not flush_once():
                    break
        finally:
            _STATE["busy"] = False
    threading.Thread(target=work, name="stoplog-flush", daemon=True).start()
