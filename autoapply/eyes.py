"""Maud's eyes (2026-12-24, the owner): one look at ONE stubborn box, during the first fill only.

When a box will not take its answer the normal way (a choice that does not stick, a typeahead that
never picks, Yes/No drawn as tick boxes, a long or virtualized list whose "Other" is out of view),
the shell (shell-electron/eyes.js) takes a picture of that box and asks here, step by step, where
to click, what to type or where to scroll, then reads the box back with the engine's own read-back.

This module owns the prompt and the checks on the model's reply. What it never does:
  * decide an answer: the target is the answer the engine ALREADY decided (saved answers, the
    profile, the source-question rule); the model only finds where it is on the screen;
  * type anything but that answer (or its own fallback rows, or the start of the answer);
  * look at a self-identification question (gender, race, veteran, disability): those answers are
    never shown to the model;
  * keep the picture: it is sent once and never stored.
The shell holds the hard limits (one look a box, three an application, ten seconds a look) and the
safety checks on the page (never a Submit, focus checked before every key, never a sign-in, code
or captcha page).
"""
from __future__ import annotations

import re

STEPS = ("click", "type", "scroll", "done", "stop")
MAX_STEPS = 5                 # model calls inside one look (the shell's ten seconds come first)
MAX_IMAGE_CHARS = 1_500_000   # a crop of one box is far smaller; anything bigger is refused
MAX_SCROLL = 900

# Never looked at: the person's self-identification (their answers are never sent to the model).
SELF_ID_RE = re.compile(r"\b(gender|sex\b|race|racial|ethnic\w*|hispanic|latin[oax]|veteran|disabilit\w*|"
                        r"sexual orientation|transgender|pronouns?)\b", re.I)

SYSTEM = (
    "You are the eyes of a job application form filler. You see a cropped screenshot of ONE question "
    "on the form. The image is W pixels wide and H pixels high; x grows to the right and y grows down "
    "from the top left corner (0, 0).\n"
    "Your job: give the ONE next mouse or keyboard step that makes this question show the TARGET answer.\n"
    "Rules:\n"
    "- Only ever pick the target answer, or, when it says so, one of the fallback rows. Never another answer.\n"
    "- Never click Submit, Apply, Send, Next, Continue, Save, Back, a link, or anything that leaves or sends the form.\n"
    "- A captcha, a 'verify you are human' check, a sign-in or a code box: reply stop.\n"
    "- The question already shows the target (or an allowed fallback): reply done.\n"
    "- A list is open and the target row is in view: click the middle of that row's words.\n"
    "- A list is open with a search box in it: reply type with the words to search (the target, or a fallback row's words).\n"
    "- A list is open and the target row is not in view: reply scroll with a point inside the list and dy "
    "(positive scrolls down, negative up). At the end of the list with no target row, try a fallback row, else stop.\n"
    "- A row that opens a second list (a category): click it, then find the target in the new list.\n"
    "- The list is closed: click the box (or its arrow) to open it.\n"
    "- A text box that suggests places or names as you type: type the target, then click the suggestion that says it.\n"
    "- Yes / No drawn as tick boxes or buttons: click the one for the target.\n"
    "Reply with ONLY one JSON object, no other text: "
    '{"do": "click" | "type" | "scroll" | "done" | "stop", "x": 0, "y": 0, "row": "the words on what you click", '
    '"text": "what to type", "dy": 0, "note": "at most 12 words"}'
)


def _clean(s, n: int = 200) -> str:
    return " ".join(str(s or "").split())[:n]


def allowed_texts(answer: str, fallback: list | None) -> list[str]:
    """What a type step may type: the answer, the last part of a path ("Job Board > Other"), a
    fallback row, or the start of one of those (a search typed short)."""
    out = []
    a = _clean(answer)
    if a:
        out.append(a)
        parts = [p.strip() for p in re.split(r"\s+>\s+", a) if p.strip()]
        out.extend(parts)
    for f in fallback or []:
        f = _clean(f, 80)
        if f:
            out.append(f)
    seen, res = set(), []
    for t in out:
        if t.lower() not in seen:
            seen.add(t.lower())
            res.append(t)
    return res


def may_type(text: str, answer: str, fallback: list | None) -> bool:
    t = _clean(text).lower()
    if not t:
        return False
    for ok in allowed_texts(answer, fallback):
        o = ok.lower()
        if t == o or (len(t) >= 3 and o.startswith(t)):
            return True
    return False


def refused(question: str, answer: str) -> str:
    """Why this box is never looked at, or ""."""
    if not _clean(answer):
        return "no answer decided"
    if SELF_ID_RE.search(str(question or "")):
        return "self-identification"
    return ""


def prompt(req: dict) -> str:
    """The step's words: the question, the target, the fallback rows, what this look did so far."""
    q = _clean(req.get("question"), 300)
    a = _clean(req.get("answer"), 200)
    fb = [_clean(f, 80) for f in (req.get("fallback") or [])[:8] if _clean(f, 80)]
    w, h = int(req.get("w") or 0), int(req.get("h") or 0)
    lines = [f"Question: {q}", f"Target answer: {a}"]
    if fb:
        lines.append("If no row says the target, pick the first of these the list has: " + "; ".join(fb))
    kind = _clean(req.get("kind"), 20)
    if kind:
        lines.append(f"Kind of box: {kind}")
    did = [_clean(d, 160) for d in (req.get("did") or [])[:MAX_STEPS] if _clean(d, 160)]
    if did:
        lines.append("Done so far in this look (the picture is new after each):")
        lines.extend(f"{i}. {d}" for i, d in enumerate(did, 1))
    step = int(req.get("step") or 1)
    lines.append(f"Step {step} of at most {MAX_STEPS}. Image {w} x {h}.")
    return "\n".join(lines)


def parse_step(raw: str, req: dict) -> dict:
    """The model's reply as a checked step: {ok, do, x, y, row, text, dy, note} or {ok: False, why}."""
    from llm.anthropic_client import AnthropicLLM
    data = AnthropicLLM._parse_json_object(str(raw or ""))
    if not isinstance(data, dict):
        return {"ok": False, "why": "no usable reply"}
    do = str(data.get("do") or "").strip().lower()
    if do not in STEPS:
        return {"ok": False, "why": "an unknown step"}
    w, h = max(1, int(req.get("w") or 1)), max(1, int(req.get("h") or 1))

    def num(k, lo, hi):
        try:
            v = int(round(float(data.get(k) or 0)))
        except (TypeError, ValueError):
            v = 0
        return max(lo, min(hi, v))

    out = {"ok": True, "do": do, "row": _clean(data.get("row"), 80), "note": _clean(data.get("note"), 100),
           "x": 0, "y": 0, "text": "", "dy": 0}
    if do in ("click", "scroll", "type"):
        out["x"], out["y"] = num("x", 0, w - 1), num("y", 0, h - 1)
    if do == "click" and not (data.get("x") is not None and data.get("y") is not None):
        return {"ok": False, "why": "a click with no point"}
    if do == "scroll":
        dy = num("dy", -MAX_SCROLL, MAX_SCROLL)
        out["dy"] = dy if dy else 300
    if do == "type":
        text = _clean(data.get("text"), 120)
        if not may_type(text, req.get("answer") or "", req.get("fallback") or []):
            return {"ok": False, "why": "it wanted to type something that is not the answer"}
        out["text"] = text
    return out


def look_step(req: dict, llm) -> dict:
    """One step of a look: the picture and the words to the model, its reply checked. Never raises
    for a bad reply (it is {ok: False}); an unavailable model raises to the caller."""
    import time
    from autoapply.brain import estimate_cost
    why = refused(req.get("question") or "", req.get("answer") or "")
    if why:
        return {"ok": False, "why": why, "cost": 0.0}
    image = str(req.get("image") or "")
    if not image or len(image) > MAX_IMAGE_CHARS:
        return {"ok": False, "why": "no picture", "cost": 0.0}
    if int(req.get("step") or 1) > MAX_STEPS:
        return {"ok": False, "why": "out of steps", "cost": 0.0}
    user = prompt(req)
    t0 = time.monotonic()
    raw = llm.form_look(SYSTEM, user, image)
    ms = int((time.monotonic() - t0) * 1000)
    cost = estimate_cost(getattr(llm, "last_usage", None), len(SYSTEM) + len(user) + 1500, len(raw or ""),
                         getattr(llm, "model", ""))
    out = parse_step(raw, req)
    out["cost"] = cost
    out["ms"] = ms
    return out
