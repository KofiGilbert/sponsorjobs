"""Maud's help answers (2026-12-16, Part 1 of the Annalisa port): questions about how SponsorJobs
works, answered from the help articles in orb/kb/ on the help model (the broker's purpose "help":
Claude Haiku 5.5, free for every account up to 20 a Chicago day).

The system prompt is orb/help_prompt.md with EVERY article in it, in file name order, and nothing
that changes between questions (no date, no person), so the broker's prompt cache serves it after
the first question. What the app knows about the person (trial or plan, the page open) rides in
the user turn instead.

The model answers with one JSON object (help_prompt.md, OUTPUT). ``parse_answer`` reads it and
never trusts it: unknown article ids are dropped, an unknown handoff reason becomes "no_answer",
dashes become commas, and an answer that is not JSON at all becomes a plain safe line. An
escalation carries the model's one paragraph summary for the team; the app then offers, in the
chat, to send the conversation to a person (Part 2, orb/support.py), instead of an email address.
"""

from __future__ import annotations

import functools
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
KB_DIR = ROOT / "kb"
PROMPT_FILE = ROOT / "help_prompt.md"

MAX_OUTPUT_TOKENS = 800
MAX_QUESTION_CHARS = 2000
HISTORY_TURNS = 4            # earlier chat turns sent with a question, so a follow-up makes sense
REASONS = ("human_requested", "no_answer", "billing", "account", "privacy", "bug", "frustrated")

SUPPORT_EMAIL = "support@sponsorjobs.ai"
MAX_SUMMARY = 1200
DAILY_LIMIT_TEXT = "You have asked 20 help questions today. I can answer more tomorrow."
OFF_TOPIC_TEXT = "I'm here to help with how SponsorJobs works. What can I help you with?"
FALLBACK_TEXT = "I couldn't answer that just now. Try asking again in a moment."
EMPTY_TEXT = "Ask me anything about how SponsorJobs works."


# ----------------------------------------------------------------------------- the articles

def _parse_article(path: Path) -> dict | None:
    text = path.read_text(encoding="utf-8")
    m = re.match(r"---\n(.*?)\n---\n(.*)\Z", text, re.S)
    if not m:
        return None
    meta = {}
    for line in m.group(1).splitlines():
        k, _, v = line.partition(":")
        meta[k.strip()] = v.strip()
    if not meta.get("id") or not meta.get("title"):
        return None
    return {"id": meta["id"], "title": meta["title"], "section": meta.get("section", ""),
            "body": m.group(2).strip()}


@functools.lru_cache(maxsize=1)
def articles() -> tuple[dict, ...]:
    """Every help article, in file name order (stable, so the prompt is byte for byte the same)."""
    out = []
    for p in sorted(KB_DIR.glob("*.md")):
        if p.name.startswith("_"):
            continue
        a = _parse_article(p)
        if a:
            out.append(a)
    return tuple(out)


def titles() -> dict:
    return {a["id"]: a["title"] for a in articles()}


@functools.lru_cache(maxsize=1)
def system_prompt() -> str:
    """help_prompt.md between its two ===== lines, with every article in place of {kb_articles}."""
    raw = PROMPT_FILE.read_text(encoding="utf-8")
    parts = raw.split("\n=====\n")
    body = parts[1] if len(parts) >= 3 else raw
    kb = "\n\n".join(f"[{a['id']}] {a['title']}\n{a['body']}" for a in articles())
    return body.replace("{kb_articles}", kb).strip()


def estimate_tokens(text: str | None = None) -> int:
    """About how many tokens the system prompt is (~4 characters a token)."""
    return len(text if text is not None else system_prompt()) // 4


# ----------------------------------------------------------------------------- the request

def person_context(access: dict | None = None, page: str = "") -> str:
    """One short line of what the app already shows the person: trial or plan, the page open."""
    bits = []
    acc = (access or {}).get("access") if isinstance(access, dict) else None
    if acc == "paid":
        bits.append("On a paid plan.")
    elif acc == "trial":
        state = ((access or {}).get("trial") or {}).get("state")
        bits.append("Free trial has ended." if state == "ended" else "On the free trial.")
    elif acc == "preview":
        bits.append("No plan and no free trial running (the 10 job preview).")
    page = re.sub(r"[^A-Za-z ]", "", str(page or ""))[:30].strip()
    if page:
        bits.append(f"Page open: {page}.")
    return " ".join(bits) or "none"


def messages_for(question: str, context: str = "none", history: list | None = None) -> list[dict]:
    """The conversation for one question: a few earlier turns (oldest first, first one a person's),
    then the question with the person's context."""
    out: list[dict] = []
    for h in (history or [])[-HISTORY_TURNS:]:
        if not isinstance(h, dict):
            continue
        role = "assistant" if h.get("role") in ("assistant", "agent") else "user"
        text = str(h.get("text") or h.get("content") or "").strip()[:MAX_QUESTION_CHARS]
        if text:
            out.append({"role": role, "content": text})
    while out and out[0]["role"] != "user":
        out.pop(0)
    q = " ".join(str(question or "").split())[:MAX_QUESTION_CHARS]
    out.append({"role": "user", "content": f"PERSON CONTEXT: {context}\n\nQUESTION: {q}"})
    return out


# ----------------------------------------------------------------------------- the answer

# the en and em dash, built from their code points so this file holds none
_DASHES = re.compile(r"\s*[" + chr(0x2013) + chr(0x2014) + r"]\s*|\s+--\s+")
_CV = re.compile(r"\bCVs\b|\bCV\b")


def clean_text(text: str) -> str:
    """The copy rules on what the model wrote: no em or en dashes, "resume" never "CV"."""
    t = _DASHES.sub(", ", str(text or ""))
    t = _CV.sub(lambda m: "resumes" if m.group(0) == "CVs" else "resume", t)
    t = re.sub("r" + chr(0xE9) + "sum" + chr(0xE9), "resume", t, flags=re.I)   # the accented spelling
    return t.strip()


def _json_object(raw: str):
    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        nl = text.find("\n")
        text = text[nl + 1:] if nl != -1 else text
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        d = json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None
    return d if isinstance(d, dict) else None


def parse_answer(raw: str) -> dict:
    """{message, escalate, escalate_reason, summary, sources} from what the model wrote. Never trusts it:
    sources keep only real article ids (in order, once each), a reason outside the list becomes
    "no_answer", and a reply that is not the JSON object becomes a plain line (its words when it is
    plain prose, else the safe fallback)."""
    known = titles()
    d = _json_object(raw)
    if d is None or not str(d.get("message") or "").strip():
        text = str(raw or "").strip()
        plain = text and "{" not in text and "}" not in text and len(text.split()) <= 200
        return {"message": clean_text(text) if plain else FALLBACK_TEXT, "escalate": False,
                "escalate_reason": None, "summary": None, "sources": [], "parsed": False}
    escalate = d.get("escalate") is True or str(d.get("escalate")).lower() == "true"
    reason = str(d.get("escalate_reason") or "").strip().lower() if escalate else ""
    if escalate and reason not in REASONS:
        reason = "no_answer"
    sources = []
    for s in d.get("sources") if isinstance(d.get("sources"), list) else []:
        s = str(s).strip().strip("[]")
        if s in known and s not in sources:
            sources.append(s)
    summary = clean_text(d.get("summary"))[:MAX_SUMMARY] if escalate and isinstance(d.get("summary"), str) else ""
    return {"message": clean_text(d.get("message")), "escalate": escalate,
            "escalate_reason": reason or None, "summary": summary or None, "sources": sources, "parsed": True}


def answer(llm, question: str, *, context: str = "none", history: list | None = None) -> dict:
    """Maud's answer to one help question: {ok, message, escalate, escalate_reason, summary, sources,
    source_titles, model, reason}. An escalated answer is the model's words only: the app offers the
    handoff to a person under it (orb/support.py). ``ok`` is False when no answer came from the model (no model,
    the day's 20 used, an outage); ``message`` then says so in plain words, and ``reason`` is
    "unavailable" (no help model at all), "help_daily_limit", or the broker's reason."""
    q = " ".join(str(question or "").split())
    base = {"escalate": False, "escalate_reason": None, "summary": None, "sources": [], "source_titles": [], "model": None}
    if not q:
        return {**base, "ok": False, "message": EMPTY_TEXT, "reason": "empty"}
    call = getattr(llm, "help_complete", None)
    if not callable(call):
        return {**base, "ok": False, "message": FALLBACK_TEXT, "reason": "unavailable"}
    try:
        out = call(system_prompt(), messages_for(q, context, history), max_tokens=MAX_OUTPUT_TOKENS)
    except Exception as exc:             # noqa: BLE001 - the person gets a plain line, never a trace
        why = str(getattr(exc, "reason", "") or "")
        if why == "help_daily_limit":
            return {**base, "ok": False, "message": DAILY_LIMIT_TEXT, "reason": why}
        msg = str(exc).strip() if why else ""
        return {**base, "ok": False, "message": msg or FALLBACK_TEXT, "reason": why or "error"}
    out = out if isinstance(out, dict) else {"text": str(out or "")}
    model = out.get("model")
    if out.get("stop_reason") == "refusal":
        # Claude Haiku 5.5 has no fallback model: a declined question gets the off-topic line.
        return {**base, "ok": True, "message": OFF_TOPIC_TEXT, "model": model, "reason": "refusal"}
    got = parse_answer(out.get("text") or "")
    if not got.get("parsed") and out.get("stop_reason") == "max_tokens":
        got["message"] = FALLBACK_TEXT
    names = titles()
    return {"ok": True, "message": got["message"], "escalate": got["escalate"],
            "escalate_reason": got["escalate_reason"], "summary": got.get("summary"), "sources": got["sources"],
            "source_titles": [names[s] for s in got["sources"]], "model": model, "reason": None}


# ----------------------------------------------------------------------------- the fake

def fake_answer(system: str, messages: list[dict]) -> str:
    """What FakeLLM answers (tests and RESUME_AGENT_DEV): the JSON contract, from the article whose
    title and body share the most words with the question. A request for a person, or money,
    escalates; a question no article touches is declined. Deterministic, offline."""
    last = str((messages or [{}])[-1].get("content") or "")
    q = last.split("QUESTION:", 1)[-1].lower()
    words = {w for w in re.findall(r"[a-z]{3,}", q)} - {
        "the", "and", "how", "what", "can", "does", "for", "you", "with", "are", "this", "that", "have",
        "where", "why", "when", "who", "use", "get", "about", "there", "your", "from"}
    if re.search(r"\b(human|real person|agent|talk to someone|manager)\b", q):
        return json.dumps({"message": "A person on the team can help with this.", "escalate": True,
                           "escalate_reason": "human_requested", "sources": ["contact-support"],
                           "summary": "The person asked to talk to someone on the team."})
    best, score = None, 0
    for a in articles():
        title = set(re.findall(r"[a-z]{3,}", a["title"].lower()))
        body = set(re.findall(r"[a-z]{3,}", a["body"].lower()))
        s = 3 * len(words & title) + len(words & body)
        if s > score:
            best, score = a, s
    if best is None or score < 3:
        return json.dumps({"message": OFF_TOPIC_TEXT, "escalate": False, "escalate_reason": None, "sources": []})
    first = re.split(r"(?<=[.!?])\s", best["body"].replace("\n", " ").strip(), maxsplit=1)[0]
    money = bool(re.search(r"\b(refund|charged|charge|payment)\b", q))
    return json.dumps({"message": first, "escalate": money, "escalate_reason": "billing" if money else None,
                       "summary": f"The person asked about a payment: {q.strip()[:200]}" if money else None,
                       "sources": [best["id"]]})
