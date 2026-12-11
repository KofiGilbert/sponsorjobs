"""What the person hears from Auto mode, in the app (docs/apply-agent.md 26), and the small JSON
file Auto keeps its day in. Moved out of the Telegram notifications (notify/daily.py and
notify/alerts.py NotifyState) on 2026-12-11, when Telegram was removed: both now live in the app
only.

In Auto ("I'm away") the apply agent works out of sight and never asks. The person hears from
it in two ways, both shown in the app:

1. **Per application it sent by itself** (only on the verified allowlist): one short notice,
   ``Sent: {Role} at {Company}``. Once per application.
2. **ONE daily summary**: ``{n} sent for you, {m} ready for your Send, {k} need an answer``.
   Built once per local day, after SUMMARY_HOUR and outside quiet hours, and only when at least
   one of the three is above zero. The app shows it with **Send all**.
"""
from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path

SUMMARY_HOUR = 18           # local hour from which the day's summary may go out
QUIET_START, QUIET_END = 22, 8
SENT_MAX = 400
INAPP_MAX = 40


class AutoState:
    """One small JSON file (atomic replace): Auto's day queue, the Autopilot's day and the in-app
    notices."""

    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.RLock()

    def load(self) -> dict:
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else {}
        except Exception:   # noqa: BLE001 - missing or corrupt: start clean
            return {}

    def save(self, d: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(d, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def update(self, fn):
        """Load, let ``fn`` mutate, save. Returns fn's result."""
        with self._lock:
            d = self.load()
            out = fn(d)
            self.save(d)
            return out

    def get(self, key, default=None):
        return self.load().get(key, default)

    def set(self, key, value) -> None:
        def fn(d):
            d[key] = value
        self.update(fn)


def in_quiet_hours(hour: int, start: int = QUIET_START, end: int = QUIET_END) -> bool:
    start, end = int(start) % 24, int(end) % 24
    if start == end:
        return False
    if start > end:                       # wraps midnight, e.g. 22 -> 8
        return hour >= start or hour < end
    return start <= hour < end


def _who(role: str, company: str) -> str:
    role, company = " ".join(str(role or "").split())[:120], " ".join(str(company or "").split())[:80]
    return f"{role} at {company}" if role and company else (role or company or "An application")


def sent_text(role: str, company: str) -> str:
    return f"Sent: {_who(role, company)}"


def _plural(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def summary_text(sent: int, ready: int, need: int, check: int = 0, could_not: int = 0) -> str:
    """The daily summary's words. (2026-11-19) ``check``: answers Auto gave by best guess on the
    applications waiting for Send; ``could_not``: forms the agent could not do (a required field
    it never guesses)."""
    sent, ready, need = max(0, int(sent)), max(0, int(ready)), max(0, int(need))
    check, could_not = max(0, int(check or 0)), max(0, int(could_not or 0))
    line = (f"Today: {sent} sent for you, {ready} ready for your Send, "
            f"{_plural(need, 'needs', 'need')} an answer.")
    if check:
        line += f" {_plural(check, 'answer needs', 'answers need')} your check before you send."
    if could_not:
        line += f" {_plural(could_not, 'form', 'forms')} I could not do."
    return line


def _quiet(now: datetime) -> bool:
    local = now.astimezone() if now.tzinfo else now
    return in_quiet_hours(local.hour)


def _inapp(d: dict, kind: str, text: str, now: datetime, **extra) -> dict:
    item = {"id": f"{kind}:{extra.get('rid', '')}:{now.astimezone(timezone.utc).isoformat()}", "kind": kind,
            "text": text, "at": now.astimezone(timezone.utc).isoformat(), "seen": False, **extra}
    rows = [r for r in (d.get("auto_inapp") or []) if isinstance(r, dict)]
    rows.append(item)
    d["auto_inapp"] = rows[-INAPP_MAX:]
    return item


def notify_sent(state, rid: int, role: str, company: str, now: datetime) -> str:
    """The notice for ONE application the agent sent by itself. Once per application.
    Returns inapp / dup."""
    rid = int(rid)
    text = sent_text(role, company)
    if rid in (state.load().get("auto_sent") or []):
        return "dup"

    def mark(x):
        ids = [i for i in (x.get("auto_sent") or []) if i != rid]
        ids.append(rid)
        x["auto_sent"] = ids[-SENT_MAX:]
        _inapp(x, "sent", text, now, rid=rid)

    state.update(mark)
    return "inapp"


def summary_due(state, now: datetime) -> bool:
    """Is today's summary still to build? Once per local day, from SUMMARY_HOUR, never in
    quiet hours."""
    local = now.astimezone() if now.tzinfo else now
    if (state.load().get("auto_summary") or {}).get("date") == local.date().isoformat():
        return False
    return local.hour >= SUMMARY_HOUR and not _quiet(now)


def daily_summary(state, counts: dict, now: datetime) -> dict | None:
    """Build today's summary once. ``counts`` = {sent, ready, need} from the records. Returns
    the summary ({date, sent, ready, need, text}) or None when it is not due. A day with nothing
    to say is marked done and says nothing."""
    if not summary_due(state, now):
        return None
    local = now.astimezone() if now.tzinfo else now
    sent, ready, need = (max(0, int(counts.get(k) or 0)) for k in ("sent", "ready", "need"))
    check, could_not = max(0, int(counts.get("check") or 0)), max(0, int(counts.get("could_not") or 0))
    summary = {"date": local.date().isoformat(), "sent": sent, "ready": ready, "need": need,
               "check": check, "could_not": could_not, "text": "", "seen": False}
    if sent or ready or need or could_not:
        summary["text"] = summary_text(sent, ready, need, check=check, could_not=could_not)
    state.update(lambda x: x.__setitem__("auto_summary", summary))
    return summary


def inbox(state) -> dict:
    """What the app shows: the unseen in-app notices and today's (or the last) summary."""
    d = state.load()
    return {"notices": [r for r in (d.get("auto_inapp") or []) if isinstance(r, dict) and not r.get("seen")],
            "summary": d.get("auto_summary") if isinstance(d.get("auto_summary"), dict) else None}


def mark_seen(state, ids=None, summary: bool = False) -> None:
    def fn(d):
        want = set(ids or [])
        for r in d.get("auto_inapp") or []:
            if isinstance(r, dict) and r.get("id") in want:
                r["seen"] = True
        if summary and isinstance(d.get("auto_summary"), dict):
            d["auto_summary"]["seen"] = True
    state.update(fn)
