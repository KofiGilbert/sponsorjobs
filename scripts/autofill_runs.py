"""One line per Autofill run, from the app's own stop log (autoapply/stoplog.py, data/stoplog.jsonl).

    python scripts/autofill_runs.py                 # the installed app's log
    python scripts/autofill_runs.py path/to/stoplog.jsonl --days 7

Each run (every event with the same ``run_id``): when it started, the hiring system and host, how
it ended (its last ``run_finished``), the furthest page reached, fields filled, the labels of the
fields left empty, the agent's steps, the cost, the finish decision, and the stops on the way.
Then the totals: runs, how they ended, the completion rate (runs that ended ready to submit with
no field left empty) and the labels left empty most often.

Read only: the log is never changed. It holds no personal values (the engine scrubs every text
before it is written), only public field labels, hosts and counts.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from collections import Counter
from pathlib import Path


def default_log() -> Path:
    """The engine's data folder: RESUME_AGENT_DATA_DIR when set, else where the installed app keeps
    it (packaging/launcher.py: the per-user application data folder, then "SponsorJobs")."""
    env = os.environ.get("RESUME_AGENT_DATA_DIR")
    if env:
        return _open_account(Path(env)) / "stoplog.jsonl"
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return _open_account(base / "SponsorJobs") / "stoplog.jsonl"


def _open_account(root: Path) -> Path:
    """The open account's own folder (ui/account_space.py), or the root of an older install."""
    try:
        key = str(json.loads((root / "account.json").read_text(encoding="utf-8")).get("active") or "")
    except (OSError, ValueError):
        return root
    return root / "accounts" / key if re.fullmatch(r"[0-9a-f]{24}", key) else root


def read_events(path: Path) -> list[dict]:
    out = []
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return out
    for ln in lines:
        try:
            e = json.loads(ln)
        except ValueError:
            continue
        if isinstance(e, dict):
            out.append(e)
    return out


def summarize(events: list[dict], since: float = 0) -> dict:
    """{runs: [...one dict a run, oldest first], totals: {...}, loose_stops: n}."""
    runs: dict[str, dict] = {}
    loose = 0
    for e in events:
        if float(e.get("at") or 0) < since:
            continue
        rid = str(e.get("run_id") or "")
        if not rid:
            if e.get("type") not in ("run_finished", "finish_decision"):
                loose += 1
            continue
        r = runs.setdefault(rid, {"run_id": rid, "at": e.get("at") or 0, "ats": "", "host": "", "outcome": "", "pages": 0,
                                  "filled": 0, "left": [], "steps": 0, "cost": 0.0, "finish": [], "stops": Counter(), "parts": 0,
                                  "did": [], "replies": []})
        if e.get("at"):
            r["at"] = min(r["at"] or e["at"], e["at"])
        r["ats"] = r["ats"] or str(e.get("ats") or "")
        r["host"] = r["host"] or str(e.get("host") or "")
        kind = e.get("type")
        if kind == "run_finished":
            r["parts"] += 1
            r["outcome"] = str(e.get("outcome") or "other")       # the last part decides
            r["left"] = list(e.get("left") or [])
            r["pages"] = max(r["pages"], int(e.get("pages") or 0))
            r["filled"] += int(e.get("filled") or 0)
            r["steps"] += int(e.get("steps") or 0)
            r["cost"] += float(e.get("cost") or 0)
            d = e.get("detail") or {}
            r["did"] += [x for x in (d.get("did") or []) if isinstance(x, str)]
            r["replies"] += [x for x in (d.get("replies") or []) if isinstance(x, dict)]
        elif kind == "finish_decision":
            d = e.get("detail") or {}
            word = str(e.get("outcome") or "")
            why = d.get("refused") or d.get("why") or ""
            r["finish"].append(word + (":" + why if why else ""))
        else:
            r["stops"][kind] += 1
    rows = sorted(runs.values(), key=lambda r: r["at"])
    ended = [r for r in rows if r["outcome"]]
    done = [r for r in ended if r["outcome"] == "ready_to_submit" and not r["left"]]
    left = Counter(label for r in ended for label in dict.fromkeys(r["left"]))
    totals = {"runs": len(rows), "ended": len(ended), "outcomes": dict(Counter(r["outcome"] or "(no end)" for r in rows).most_common()),
              "complete": len(done), "completion_rate": round(len(done) / len(ended), 3) if ended else 0.0,
              "top_left": left.most_common(10), "cost": round(sum(r["cost"] for r in rows), 4),
              "finish": dict(Counter(f.split(":")[0] for r in rows for f in r["finish"]).most_common())}
    return {"runs": rows, "totals": totals, "loose_stops": loose}


def _line(r: dict) -> str:
    when = time.strftime("%Y-%m-%d %H:%M", time.localtime(float(r["at"] or 0)))
    left = "; ".join(r["left"][:5]) + (f" (+{len(r['left']) - 5})" if len(r["left"]) > 5 else "")
    stops = ", ".join(f"{k} x{n}" if n > 1 else k for k, n in r["stops"].most_common()) or "-"
    return (f"{when}  {r['ats'] or '-':<14} {r['host'][:34]:<34} {r['outcome'] or '(no end)':<16} "
            f"pages {r['pages']:<2} filled {r['filled']:<3} steps {r['steps']:<3} ${r['cost']:.3f}  "
            f"finish {','.join(r['finish']) or '-'}  stops {stops}  left {len(r['left'])}{': ' + left if left else ''}")


def _reply(y: dict) -> str:
    said = {"code": "a code box", "error": "an error", "changed": "the next page", "nothing": "nothing"}.get(str(y.get("saw")), "?")
    return f"{y.get('button') or 'button'} -> {said}" + (f" \u201c{y.get('text')}\u201d" if y.get("text") else "")


def render(s: dict, did: bool = False) -> str:
    out = []
    for r in s["runs"]:
        out.append(_line(r))
        if r.get("replies"):
            out.append("    site replies: " + "; ".join(_reply(y) for y in r["replies"]))
        if did and r.get("did"):
            out += ["    - " + x for x in r["did"]]
    t = s["totals"]
    out.append("")
    out.append(f"Runs: {t['runs']} ({t['ended']} with an end), cost ${t['cost']:.2f}")
    out.append("How they ended: " + (", ".join(f"{k} {v}" for k, v in t["outcomes"].items()) or "none"))
    out.append(f"Completion: {t['complete']} of {t['ended']} ended ready to submit with nothing left "
               f"({round(t['completion_rate'] * 100)}%)")
    out.append("Agent finish: " + (", ".join(f"{k} {v}" for k, v in t["finish"].items()) or "none"))
    out.append("Left empty most: " + (", ".join(f"{label} ({n})" for label, n in t["top_left"]) or "none"))
    if s["loose_stops"]:
        out.append(f"Stops outside a run (older events, before run ids): {s['loose_stops']}")
    return "\n".join(out)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="One line per Autofill run, from the app's stop log.")
    ap.add_argument("path", nargs="?", help="stoplog.jsonl (default: the app's data folder)")
    ap.add_argument("--days", type=float, default=0, help="only the last N days")
    ap.add_argument("--json", action="store_true", help="print the summary as JSON")
    ap.add_argument("--did", action="store_true", help="list each run's \"What I did\" lines under it")
    a = ap.parse_args(argv)
    path = Path(a.path) if a.path else default_log()
    if not path.exists():
        print(f"No stop log at {path}", file=sys.stderr)
        return 1
    s = summarize(read_events(path), since=time.time() - a.days * 86_400 if a.days else 0)
    if a.json:
        print(json.dumps({**s, "runs": [{**r, "stops": dict(r["stops"])} for r in s["runs"]]}, indent=1))
    else:
        print(render(s, did=a.did))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
