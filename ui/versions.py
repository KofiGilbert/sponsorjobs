"""Versions of one resume, for one job: the short history the workspace's Versions tab shows.

Every path that changes the page (the Orb's build, a template switch, the person's own edits, a
swap, a role shown or hidden) calls ``WebIntake._note_version(kind)`` once it has kept the new
page. That keeps a small list of snapshots of what is on the page, newest last:

  - "orb":      "Tailored by the Orb", the build the Orb made for this job;
  - "base":     "Your main resume", the saved resume the tailoring started from (no page of its
                own: it is rebuilt from the saved material when restored);
  - "edit":     "Your edits": consecutive edits collapse into one entry that updates, so the list
                stays short;
  - "template": the page after a template switch.

A snapshot is the session's own source of truth for the page: the durable profile (what the edit
routes address), the page's own profile (``assembled.profile_used``, what is printed), the
person's show/hide choices for this resume, the lines Hide took off it, and the template it was
printed in. It is plain JSON,
saved with the session (ui/builder_sessions.py), so it survives a restart.

This module holds the parts with no session in them: the snapshot, its signature, the per-line
differences between two pages, and the list's rules (collapse, cap). ``ui/session.py`` holds the
routes' methods. Nothing here calls a model or compiles anything.
"""
from __future__ import annotations

import copy
import json
import secrets
import time

CAP = 10                        # entries kept for one resume (the main resume always stays)
KINDS = ("orb", "base", "edit", "template")
LABELS = {"orb": "Tailored by the Orb", "base": "Your main resume", "edit": "Your edits",
          "template": "New template"}
# The page's text outside the bullets that a change can touch (a skill added, a title chosen).
_OTHER_KEYS = ("identity", "summary", "skills", "education", "interests", "certifications")


def snapshot(profile: dict | None, used: dict | None, choices: dict | None,
             template: str | None, hidden: list | None = None) -> dict:
    """What a version holds: deep copies, so a later edit never changes a stored version.
    ``hidden``: the lines Hide took off this page (WebIntake.hidden_lines)."""
    return {"profile": copy.deepcopy(profile or {}),
            "used": copy.deepcopy(used) if used else None,
            "choices": copy.deepcopy(choices or {}),
            "template": str(template or ""),
            "hidden": copy.deepcopy(hidden or [])}


def page_lines(used: dict | None, sections=None) -> list[dict]:
    """Every bullet a page prints, in page order: {section, org, title, index, text}."""
    if not used:
        return []
    from tailoring.livefit import page_bullets
    return page_bullets(used, sections)


def signature(snap: dict | None, sections=None) -> str:
    """Equal for two snapshots that print the same page (bullets and the text around them)."""
    if not snap:
        return ""
    used = snap.get("used") or snap.get("profile") or {}
    lines = [(b["section"], b["org"], b["text"]) for b in page_lines(used, sections)]
    other = {k: used.get(k) for k in _OTHER_KEYS if used.get(k)}
    return json.dumps([lines, other], sort_keys=True, default=str)


def _norm(s) -> str:
    return " ".join(str(s or "").split()).lower()


def diff_lines(old: list[dict], new: list[dict], only_shared_groups: bool = False) -> list[dict]:
    """The lines that differ between two pages, as {new, old} pairs of page lines (either may be
    None: a line added, or a line no longer on the page). Lines are compared within their entry
    (section and organisation): the same words anywhere in the entry are the same line, and the
    rest pair up in page order. ``only_shared_groups`` skips entries the new page does not show
    (the main resume holds every role; only the ones on this page are compared)."""
    def group(lines):
        out: dict = {}
        for ln in lines:
            out.setdefault((ln["section"], _norm(ln["org"])), []).append(ln)
        return out
    go, gn = group(old), group(new)
    keys = list(gn) + [k for k in go if k not in gn]
    out = []
    for k in keys:
        if only_shared_groups and k not in gn:
            continue
        o_left = list(go.get(k) or [])
        n_left = []
        for ln in gn.get(k) or []:
            hit = next((i for i, x in enumerate(o_left) if _norm(x["text"]) == _norm(ln["text"])), None)
            if hit is None:
                n_left.append(ln)
            else:
                o_left.pop(hit)
        for i, ln in enumerate(n_left):
            out.append({"new": ln, "old": o_left[i] if i < len(o_left) else None})
        for ln in o_left[len(n_left):]:
            out.append({"new": None, "old": ln})
    return out


def count_changed(old_snap: dict | None, new_snap: dict | None, sections=None) -> int:
    """How many lines of ``new_snap``'s page differ from ``old_snap``'s."""
    if not old_snap or not new_snap:
        return 0
    old = page_lines(old_snap.get("used") or old_snap.get("profile"), sections)
    new = page_lines(new_snap.get("used") or new_snap.get("profile"), sections)
    return len(diff_lines(old, new, only_shared_groups=not old_snap.get("used")))


def new_id() -> str:
    return "v" + secrets.token_hex(4)


def find(log: list, vid: str) -> dict | None:
    return next((v for v in log or [] if isinstance(v, dict) and v.get("id") == vid), None)


def note(log: list, cur: str, kind: str, snap: dict, *, sections=None, base: dict | None = None,
         label: str = "", now: float | None = None, cap: int = CAP) -> tuple[list, str]:
    """The list after the page changed to ``snap`` by ``kind``. Returns (log, current id).

    - the same page as the current version: nothing changes;
    - "edit" right after an edit (the current version is the newest "edit"): that entry updates;
    - "orb_more" (the Orb finishing its own build: the job's terms, a page fill) right after the
      Orb's build updates that entry;
    - anything else adds an entry and makes it the current one. With ``base`` (the saved material
      the Orb's build started from), "Your main resume" is added once, oldest.
    The list keeps the newest ``cap`` entries; the main resume and the current one always stay."""
    log = [v for v in (log or []) if isinstance(v, dict)]
    now = time.time() if now is None else now
    curv = find(log, cur)
    sig = signature(snap, sections)
    if curv is not None and curv.get("sig", signature(curv.get("snap"), sections)) == sig:
        return log, cur
    newest = log[-1] if log else None
    if curv is not None and curv is newest and (
            (kind == "edit" and curv.get("kind") == "edit")
            or (kind == "orb_more" and curv.get("kind") == "orb")):
        parent = find(log, curv.get("parent") or "")
        curv.update({"snap": snap, "sig": sig, "at": now,
                     "lines_changed": count_changed(parent and parent.get("snap"), snap, sections)})
        return log, cur
    kind = "orb" if kind == "orb_more" else kind
    if kind not in KINDS:
        kind = "edit"
    if base and not any(v.get("kind") == "base" for v in log):
        bsnap = snapshot(base, None, snap.get("choices"), snap.get("template"))
        log.insert(0, {"id": new_id(), "kind": "base", "label": LABELS["base"], "at": now - 1,
                       "snap": bsnap, "sig": signature(bsnap, sections), "parent": "",
                       "lines_changed": 0})
    v = {"id": new_id(), "kind": kind, "label": label or LABELS[kind], "at": now, "snap": snap,
         "sig": sig, "parent": cur if curv is not None else "",
         "lines_changed": count_changed(curv and curv.get("snap"), snap, sections)}
    log.append(v)
    cur = v["id"]
    while len(log) > cap:
        drop = next((x for x in log if x.get("kind") != "base" and x.get("id") != cur), None)
        if drop is None:
            break
        log.remove(drop)
    return log, cur


def public(log: list, cur: str) -> list[dict]:
    """The list as the Versions tab shows it, newest first (no snapshots)."""
    out = []
    for v in reversed([x for x in log or [] if isinstance(x, dict)]):
        out.append({"id": v.get("id"), "kind": v.get("kind"), "label": v.get("label") or
                    LABELS.get(v.get("kind"), ""), "at": v.get("at"),
                    "lines_changed": int(v.get("lines_changed") or 0),
                    "current": v.get("id") == cur})
    return out
