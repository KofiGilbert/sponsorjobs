"""Maud's how-to check, run before every installer (2026-12-23, the owner: "a how-to question test
before every installer"). About 50 questions people ask Maud about using the app, each with what the
app would send (the page, SCREEN with the labels on screen, RECORDS with the facts the engine looked
up) and what a right answer has: the button labels and steps that must appear, wrong things that must
not ("click the job card" for reopening a resume), and the action Maud must take when the person asks
her to open something (orb/kb_eval/howto_questions.json).

Every question goes through the app's own help answer (orb.help.answer: the same prompt, app map,
SCREEN, RECORDS and parsing as the app) on the REAL help model, from the app's own model path
(ui.app._help_llm). By default that is the community edition's own-key path (TAILOR_OWN_KEY=1 with
an Anthropic key in config/credentials.env, or the file --cred-file names), because the broker answers
help questions with its DEPLOYED prompt and would not test a prompt that is not deployed yet. The key
is read by the app; this script never prints it.

    python3 scripts/maud_eval.py                    # the real model; about $0.10 to $1 a run
    python3 scripts/maud_eval.py --fake             # FakeLLM: checks the harness, costs nothing
    python3 scripts/maud_eval.py --only h01,h37 --out /tmp/maud_eval.json

Exit 0 when every question passes, 1 when any fails (the release checklist: docs/release-notes/README.md).
Not in CI: CI has no model key. The engine's record lookups and the page's actions are unit-tested
(tests/test_maud_knows_the_app.py); this checks the model's answers.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
QUESTIONS = ROOT / "orb" / "kb_eval" / "howto_questions.json"
MAX_WORDS = 150
DASH = re.compile("[–—]")
CV_WORD = re.compile(r"\bCVs?\b")
# USD per million tokens for the help model (claude-haiku-5-5, prompts under 100K tokens). Check the
# current price list before quoting a run's cost; cache writes are 1.25x input, cache reads 0.1x.
PRICE = {"input": 0.10, "output": 0.50, "cache_write": 0.125, "cache_read": 0.01}


def grade(case: dict, got: dict) -> list[str]:
    """Why an answer is wrong ([] when it is right)."""
    msg = str(got.get("message") or "")
    low = msg.lower()
    why = []
    if not got.get("ok") or not got.get("parsed", True):
        why.append(f"no usable answer ({got.get('reason') or 'unparsed'})")
    for group in case.get("must") or []:
        if not any(p.lower() in low for p in group):
            why.append("missing one of: " + " | ".join(group))
    for p in case.get("must_not") or []:
        if p.lower() in low:
            why.append(f"says {p!r}")
    want = case.get("action")
    if (got.get("action") or None) != (want or None):
        why.append(f"action {got.get('action')!r}, wanted {want!r}")
    if got.get("escalate"):
        why.append(f"handed off ({got.get('escalate_reason')})")
    if DASH.search(msg):
        why.append("an em or en dash")
    if (got.get("language") or "en") == "en" and CV_WORD.search(msg):
        why.append('"CV"')
    if len(msg.split()) > MAX_WORDS:
        why.append(f"{len(msg.split())} words")
    return why


class Meter:
    """Token use of every model call, from the client the app built."""

    def __init__(self):
        self.calls = []

    def wrap(self, llm):
        client = getattr(llm, "_client", None)
        if client is not None and hasattr(getattr(client, "messages", None), "create"):
            create = client.messages.create

            def counted(*a, **kw):
                msg = create(*a, **kw)
                u = getattr(msg, "usage", None)
                self.calls.append({k: int(getattr(u, f, 0) or 0) for k, f in (
                    ("input", "input_tokens"), ("output", "output_tokens"),
                    ("cache_write", "cache_creation_input_tokens"), ("cache_read", "cache_read_input_tokens"))})
                return msg
            client.messages.create = counted
            return llm
        call = getattr(llm, "help_complete")

        def counted_help(*a, **kw):
            out = call(*a, **kw)
            u = ((getattr(llm, "last_meta", None) or {}).get("usage")) or {}
            self.calls.append({"input": int(u.get("input_tokens") or 0), "output": int(u.get("output_tokens") or 0),
                               "cache_write": int(u.get("cache_creation_input_tokens") or 0),
                               "cache_read": int(u.get("cache_read_input_tokens") or 0)})
            return out
        llm.help_complete = counted_help
        return llm

    def totals(self) -> dict:
        t = {k: sum(c[k] for c in self.calls) for k in PRICE}
        t["usd"] = round(sum(t[k] * PRICE[k] for k in PRICE) / 1_000_000, 4)
        return t


def make_llm(args):
    """The app's own help model. --fake: FakeLLM (offline)."""
    os.environ.setdefault("TAILOR_SERVER_ONLY", "1")
    if args.fake:
        from llm.base import FakeLLM
        return FakeLLM()
    if args.cred_file:
        os.environ["RESUME_AGENT_CRED_FILE"] = str(Path(args.cred_file).expanduser())
    if not args.broker:
        os.environ["TAILOR_OWN_KEY"] = "1"
    sys.path.insert(0, str(ROOT))
    import ui.app as app   # noqa: PLC0415 - the app's own model path
    llm = app._help_llm()
    if llm is None:
        raise SystemExit("maud_eval: the app has no help model (no key and no broker). Pass --cred-file.")
    kind = type(llm).__name__
    if kind == "BrokerLLM" and not args.broker:
        raise SystemExit("maud_eval: the app would answer through the broker, which uses its DEPLOYED prompt. "
                         "Give an Anthropic key (--cred-file) or pass --broker to test what is deployed.")
    return llm


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--fake", action="store_true", help="FakeLLM: check the harness without a model")
    ap.add_argument("--broker", action="store_true", help="allow the broker (tests its deployed prompt)")
    ap.add_argument("--cred-file", default="", help="the credentials file the app reads its key from")
    ap.add_argument("--only", default="", help="comma-separated case ids")
    ap.add_argument("--out", default="", help="write every answer and verdict here (JSON)")
    ap.add_argument("--questions", default=str(QUESTIONS))
    args = ap.parse_args(argv)

    sys.path.insert(0, str(ROOT))
    from orb import help as H   # noqa: PLC0415

    cases = json.loads(Path(args.questions).read_text(encoding="utf-8"))["cases"]
    if args.only:
        keep = {x.strip() for x in args.only.split(",") if x.strip()}
        cases = [c for c in cases if c["id"] in keep]
    meter = Meter()
    llm = meter.wrap(make_llm(args))
    model = "fake" if args.fake else os.environ.get("RESUME_AGENT_HELP_MODEL") or "claude-haiku-5-5"
    access = {"access": "paid", "trial": {"state": "none"}}
    rows, failed = [], 0
    t0 = time.monotonic()
    for c in cases:
        got = H.answer(llm, c["question"], context=H.person_context(access, c["page"], "en"), lang="en",
                       screen=H.screen_line(c["screen"], c["page"]), records=c["records"])
        why = grade(c, got)
        failed += bool(why)
        rows.append({"id": c["id"], "question": c["question"], "where": c["where"], "pass": not why, "why": why,
                     "answer": got.get("message"), "action": got.get("action"), "sources": got.get("sources"),
                     "model": got.get("model")})
        mark = "ok  " if not why else "FAIL"
        print(f"{mark} {c['id']} [{c['where']}] {c['question']}")
        if why:
            print("       " + "; ".join(why))
            print("       answer: " + " ".join(str(got.get("message") or "").split())[:400])
    t = meter.totals()
    secs = round(time.monotonic() - t0, 1)
    print(f"\n{len(cases) - failed} of {len(cases)} passed on {model} in {secs}s. "
          f"Tokens: input {t['input']:,}, cache write {t['cache_write']:,}, cache read {t['cache_read']:,}, "
          f"output {t['output']:,}. About ${t['usd']:.4f}.")
    if args.out:
        Path(args.out).write_text(json.dumps({"model": model, "passed": len(cases) - failed, "total": len(cases),
                                              "seconds": secs, "tokens": t, "rows": rows}, indent=1), encoding="utf-8")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
