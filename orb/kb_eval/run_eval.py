"""Ask a running engine every question in orb/kb_eval/questions.json and write results.json for
grade.py.

Each question is POSTed to http://127.0.0.1:<port>/api/help/ask (the engine's help answers, which
call the broker's purpose "help"). One row per question: {id, model, answer, escalate,
escalate_reason, sources, language, latency_ms, reason}. A question with "app_lang" is asked with that
app language (Maud's PERSON CONTEXT and APP WORDS). ``model`` is the model the broker says wrote the
answer, so a run with TAILOR_HELP_MODEL set to another model grades as that model; --label
overrides it.

Usage:
    python3 orb/kb_eval/run_eval.py [--port 57010] [--out results.json] [--only q01,q02]
                                    [--label NAME] [--delay 0.5] [--launch URL | --session TOKEN]
    python3 orb/kb_eval/grade.py results.json --out scorecard.md

The engine only answers its own window. A server-only engine (TAILOR_SERVER_ONLY=1) prints a
one-time address ("Open http://127.0.0.1:<port>/session/start?code=... to use it"): pass it as
--launch and the runner opens it first and keeps the session cookie. An engine started with
TAILOR_SESSION_TOKEN set takes --session with that token (or the same variable here) instead.

Every question is one of the account's 20 help questions a day (the broker's limit), so a full run
of 30 needs the limit raised for the eval account, or two days. Stdlib only.
"""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_QUESTIONS = HERE / "questions.json"


_OPENER = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
_HEADERS: dict = {}


def sign_in(launch: str = "", session: str = "") -> None:
    """Get past the engine's own-window check: open the one-time launch address (its cookie is
    kept), or send the session token as the X-Tailor-Session header."""
    if session:
        _HEADERS["X-Tailor-Session"] = session
    if launch:
        with _OPENER.open(launch, timeout=30) as resp:   # nosec - the local engine
            resp.read()


def ask(port: int, question: str, timeout: float = 90.0, lang: str = "") -> tuple[dict, int]:
    """POST one question; (the engine's answer, latency in ms). An HTTP error is an answer too."""
    data = json.dumps({"question": question, **({"lang": lang} if lang else {})}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/help/ask", data=data, method="POST",
                                 headers={"Content-Type": "application/json", **_HEADERS})
    t0 = time.monotonic()
    try:
        with _OPENER.open(req, timeout=timeout) as resp:   # nosec - the local engine
            body = json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode() or "{}")
        except ValueError:
            body = {}
        body.setdefault("reason", f"http {exc.code}")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        body = {"reason": f"no answer: {exc}"}
    return (body if isinstance(body, dict) else {}), int((time.monotonic() - t0) * 1000)


def run(port: int, questions: list, label: str = "", delay: float = 0.0, log=print) -> list[dict]:
    rows = []
    for i, q in enumerate(questions):
        body, ms = ask(port, q["question"], lang=str(q.get("app_lang") or ""))
        row = {"id": q["id"], "model": label or body.get("model") or "unknown",
               "answer": body.get("message") or "", "escalate": bool(body.get("escalate")),
               "escalate_reason": body.get("escalate_reason"), "sources": body.get("sources") or [],
               "language": body.get("language"), "latency_ms": ms, "reason": body.get("reason")}
        rows.append(row)
        log(f"{q['id']}  {ms:>6} ms  {row['model']}  escalate={row['escalate']}  sources={row['sources']}"
            + (f"  reason={row['reason']}" if row["reason"] else ""))
        if delay and i < len(questions) - 1:
            time.sleep(delay)
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--port", type=int, default=57010)
    ap.add_argument("--questions", default=str(DEFAULT_QUESTIONS))
    ap.add_argument("--out", default="results.json")
    ap.add_argument("--only", default="", help="comma-separated question ids")
    ap.add_argument("--label", default="", help="the model name to record (default: what the engine says)")
    ap.add_argument("--delay", type=float, default=0.0, help="seconds between questions")
    ap.add_argument("--launch", default="", help="the one-time address a server-only engine prints")
    ap.add_argument("--session", default=os.environ.get("TAILOR_SESSION_TOKEN", ""),
                    help="the engine's session token (default: TAILOR_SESSION_TOKEN)")
    a = ap.parse_args(argv)
    sign_in(a.launch, a.session)
    questions = json.loads(Path(a.questions).read_text(encoding="utf-8"))
    if a.only:
        keep = {x.strip() for x in a.only.split(",") if x.strip()}
        questions = [q for q in questions if q["id"] in keep]
    rows = run(a.port, questions, a.label, a.delay)
    Path(a.out).write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    answered = sum(1 for r in rows if not r["reason"])
    ms = sorted(r["latency_ms"] for r in rows) or [0]
    print(f"wrote {a.out}: {answered}/{len(rows)} answered, median {ms[len(ms) // 2]} ms")
    return 0 if answered == len(rows) else 1


if __name__ == "__main__":
    sys.exit(main())
