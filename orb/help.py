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
escalation puts "Connect me to an agent" under Maud's words (orb/support.py), instead of an email
address; the case's summary is the person's own request, so the model's "summary" is no longer used.

Languages (2026-12-17, Part 3, after Annalisa, which answers in the player's language): Maud answers in
the language the person writes in, else in the app's language, and says which ("language", an ISO
639-1 code). The app's language rides in PERSON CONTEXT; when it is not English the user turn also
carries APP WORDS, the app's own button and page names in that language (``glossary``), so the
cached system prompt stays byte for byte the same. "resume, never CV" applies to English answers only.
"""

from __future__ import annotations

import functools
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
KB_DIR = ROOT / "kb"
PROMPT_FILE = ROOT / "help_prompt.md"
APP_MAP_FILE = ROOT / "app_map.generated.md"   # scripts/build_app_map.py
LOCALES_DIR = ROOT.parent / "ui" / "static" / "locales"   # the app's own words (ui/static/i18n.js)

# The app's languages (ui/static/i18n.js LANGS), by code, in English for the prompt.
LANGUAGES = {"en": "English", "es": "Spanish", "fr": "French", "de": "German", "pt": "Portuguese"}

MAX_OUTPUT_TOKENS = 2000       # 2026-12-17: 800 cut off non-English answers (the model's thinking counts too)
MAX_QUESTION_CHARS = 2000
HISTORY_TURNS = 4            # earlier chat turns sent with a question, so a follow-up makes sense
# "tester_feedback": an invited tester whose test is over pressed "Tell us what you thought" (2026-12-17)
REASONS = ("human_requested", "no_answer", "billing", "account", "privacy", "bug", "frustrated", "tester_feedback")

SUPPORT_EMAIL = "support@sponsorjobs.ai"
MAX_SUMMARY = 1200
# (2026-12-21) never names a count or a limit: the team is brought in, with "Connect me to an agent" under it
DAILY_LIMIT_TEXT = "Let me bring in someone from our team so you get the right answer."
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


def app_map() -> str:
    """orb/app_map.generated.md (scripts/build_app_map.py): every page and its main controls with
    their exact labels, read from the app's own code. Its lines after the generated-file header."""
    try:
        raw = APP_MAP_FILE.read_text(encoding="utf-8")
    except OSError:
        return ""
    return re.sub(r"\A\s*<!--.*?-->\s*", "", raw, flags=re.S).strip()


@functools.lru_cache(maxsize=1)
def system_prompt() -> str:
    """help_prompt.md between its two ===== lines, with every article in place of {kb_articles} and
    the app map (orb/app_map.generated.md) in place of {app_map}."""
    raw = PROMPT_FILE.read_text(encoding="utf-8")
    parts = raw.split("\n=====\n")
    body = parts[1] if len(parts) >= 3 else raw
    kb = "\n\n".join(f"[{a['id']}] {a['title']}\n{a['body']}" for a in articles())
    return body.replace("{kb_articles}", kb).replace("{app_map}", app_map()).strip()


def estimate_tokens(text: str | None = None) -> int:
    """About how many tokens the system prompt is (~4 characters a token)."""
    return len(text if text is not None else system_prompt()) // 4


# ----------------------------------------------------------------------------- the request

def app_language(code: str | None) -> str:
    """The app's language code ("de"), or "" when it is not one the app ships."""
    c = str(code or "").strip().lower()[:2]
    return c if c in LANGUAGES else ""


# The app's view names (the page= the app sends) as the left bar and the page titles say them.
PAGE_NAMES = {"dashboard": "Home", "cvs": "Resumes", "jobs": "Jobs", "tracker": "Tracker",
              "projects": "Projects", "prep": "Interview prep", "resume": "a resume's own page",
              "builder": "the resume chat", "templates": "More templates", "profile": "My profile",
              "setup": "Apply setup", "autoapply": "Applications"}


def person_context(access: dict | None = None, page: str = "", lang: str = "") -> str:
    """One short line of what the app already shows the person: trial or plan, the page open, and
    the app's language."""
    bits = []
    acc = (access or {}).get("access") if isinstance(access, dict) else None
    if acc == "paid":
        bits.append("On a paid plan.")
    elif acc == "trial":
        state = ((access or {}).get("trial") or {}).get("state")
        bits.append("Free trial has ended." if state == "ended" else "On the free trial.")
    elif acc == "preview":
        bits.append("No plan and no free trial running (the 10 job preview).")
    # (2026-12-18) the page by the name the person sees, so an answer can start where they are
    page = page_name(page)
    if page:
        bits.append(f"Page open: {page}.")
    code = app_language(lang)
    if code:
        bits.append(f"App language: {LANGUAGES[code]}.")
    return " ".join(bits) or "none"


# ----------------------------------------------------------------------------- what Maud can see

# (2026-12-23, the owner) With each question the app sends what is on the screen
# (ui/static/maud_screen.js): the open dialog, the page's main headings and the visible buttons and
# links, labels only. They ride in the user turn as SCREEN, so the cached prompt never changes.
# Never trusted: every label is cut, and anything that looks like an address or a number is dropped.
SCREEN_MAX_CONTROLS = 40
SCREEN_MAX_HEADINGS = 3
SCREEN_MAX_LABEL = 60
SCREEN_MAX_HEADING = 80
_DATA_LIKE = re.compile(r"@|https?:|www\.|\d{4,}|\d{3}[-. )]\d{3}", re.I)


def _label(v, cap: int) -> str:
    t = " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", str(v or "")).split()).replace('"', "'")
    if not t or len(t) > cap or _DATA_LIKE.search(t) or not re.search(r"[^\W\d_]", t):
        return ""
    return t


def page_name(page: str = "") -> str:
    """The page the app says is open (its view name), as the left bar names it."""
    page = str(page or "").strip()
    page = PAGE_NAMES.get(page, page)
    return re.sub(r"[^A-Za-z ']", "", page)[:40].strip()


def screen_line(screen: dict | None, page: str = "") -> str:
    """SCREEN for the user turn: the page, an open dialog or menu, the main headings and the visible
    buttons and links with their exact labels. "" when the app sent nothing usable."""
    if not isinstance(screen, dict):
        return ""
    bits = []
    name = page_name(page)
    if name:
        bits.append(f"Page: {name}.")
    dialog = _label(screen.get("dialog"), SCREEN_MAX_HEADING)
    if dialog:
        bits.append(f'Open over the page: "{dialog}".')
    heads = [h for h in (_label(x, SCREEN_MAX_HEADING) for x in (screen.get("headings") or [])[:10]
                         if isinstance(x, str)) if h][:SCREEN_MAX_HEADINGS]
    if heads:
        bits.append("Headings: " + "; ".join(f'"{h}"' for h in heads) + ".")
    seen, ctrls = set(), []
    for x in (screen.get("controls") or [])[:100] if isinstance(screen.get("controls"), list) else []:
        t = _label(x, SCREEN_MAX_LABEL + 6) if isinstance(x, str) else ""
        if t and t not in seen:
            seen.add(t)
            ctrls.append(t)
        if len(ctrls) >= SCREEN_MAX_CONTROLS:
            break
    # (2026-12-31) the company's application open in the app's browser: what it still asks for
    site = screen.get("site") if isinstance(screen.get("site"), dict) else {}
    asks = [t for t in (_label(x, SCREEN_MAX_HEADING) for x in (site.get("needs") or [])[:12] if isinstance(x, str)) if t] \
        if isinstance(site.get("needs"), list) else []
    if asks:
        at = _label(site.get("page"), SCREEN_MAX_HEADING)
        bits.append("The company's application is open in the app's browser" + (f' at its page "{at}"' if at else "")
                    + ". Boxes on it that still need an answer, in the site's words: " + "; ".join(f'"{t}"' for t in asks)
                    + ". When the person asks what is wrong, missing or left there, name these boxes.")
    if ctrls:
        bits.append("Buttons and links on screen: " + "; ".join(f'"{c}"' for c in ctrls) + ".")
    elif bits:
        bits.append("No buttons were read.")
    return " ".join(bits)


# (2026-12-23, the owner) Maud acts, not only explains: when the person asks her to open a page, a
# resume or an interview, the answer's "action" names one of these, and the app does it at once
# through its own navigation (app.js orbGo). Nothing here spends a plan's allowance or credit: an
# interview opens on its setup step, filled in, and the person presses Start interview.
ACTIONS = ("open_home", "open_resumes", "open_jobs", "open_tracker", "open_projects", "open_interview",
           "open_profile", "open_resume", "interview_recorded", "interview_live", "interview_full")


# A request to open or start something ("open my resume", "take me to the Tracker", "start a recorded
# interview for this job"): it goes to the help answers, which can act, and never to the paid chat's
# request parser or the Orb's canned practice answer. Which action, if any, is the model's call.
_OPENS = re.compile(
    r"^(?:please |pls |ok |okay |hey |maud,? |can you |could you |would you |will you |"
    r"por favor,? |oye,? |hola,? |puedes |podr[ií]as |"                                  # es
    r"s'il (?:te|vous) pla[iî]t,? |peux-tu |pourrais-tu |pouvez-vous |tu peux |"           # fr
    r"bitte,? |hallo,? |kannst du |k[oö]nntest du |k[oö]nnen sie |"                      # de
    r"ol[aá],? |oi,? |pode |podes |voc[eê] pode |)*"                                       # pt
    r"(?:open|reopen|go to|go back to|get me to|take me|bring me|bring up|navigate|"
    r"start|launch|set up|show me (?:my|the) (?:resume|interview|tracker|resumes)|"
    r"abre|abrir|ll[eé]vame|ve a|ir a|inicia|empieza|comienza|"                           # es
    r"ouvre|ouvrir|ouvrez|emm[eè]ne-moi|am[eè]ne-moi|va (?:à|a|sur)|aller (?:à|a|sur)|"
    r"lance|d[eé]marre|commence|"                                                          # fr
    r"[oö]ffne|[oö]ffnen|bring mich|geh zu|gehe zu|zeig mir (?:mein|meine|den|die|das)|"
    r"starte|starten|"                                                                     # de
    r"abra|leve-me|me leve|v[aá] para|ir para|inicie|comece|come[cç]ar)\b", re.I)    # pt
# what a message may start with before its words: "¿", "¡", quotes
_LEAD = re.compile(r"^[\s¿¡\"'(]+")


def _plain_q(text: str) -> str:
    t = " ".join(str(text or "").lower().replace("\u2019", "'").split()).strip()
    return _LEAD.sub("", t)


def asks_to_open(text: str) -> bool:
    """Does the person ask Maud to open, take them to, or start something in the app (in any of the
    app's languages)?"""
    t = _plain_q(text)
    return bool(t) and len(t) <= 300 and bool(_OPENS.search(t))


def _action(v) -> str | None:
    a = str(v or "").strip().lower()
    return a if a in ACTIONS else None


# (2026-12-25, the owner) Maud shows where: asked WHERE something is or HOW to do something, the
# answer's "point" names the control the person needs, and the app opens its page and points at it
# with the tour's blue pointer and ring (ui/static/maud_point.js).
# Since 2026-12-25 (second pass, "no limit to what she can point at") every control in the app is
# pointable: orb/controls.generated.json (scripts/build_app_map.py) lists each one by a stable id, read
# from the app's own markup, plus the few the app draws while it runs. "point" may also be the exact
# label of a control on SCREEN (a job's own button), which the page finds by that label among what it
# shows. Never a selector from the model: an id is looked up in that list, a label among the visible
# controls, both in the app's own code.
CONTROLS_FILE = ROOT / "controls.generated.json"


@functools.lru_cache(maxsize=1)
def controls() -> dict:
    """Every control Maud can point at, by id: {sel, label, key, page, kind, via?, row?, what?}."""
    try:
        items = json.loads(CONTROLS_FILE.read_text(encoding="utf-8")).get("controls") or []
    except (OSError, ValueError):
        items = []
    return {e["id"]: e for e in items if isinstance(e, dict) and e.get("id")}


# the left bar's pages (navTo), and the pages the pointer opens itself; any other place (the left bar,
# a pop-up, a page that needs a resume open) stays where the person is and the page works out the rest
_NAV_PAGES = {"dashboard", "cvs", "jobs", "tracker", "projects", "prep", "profile"}


def _nav_of(page: str) -> str:
    """The page the pointer opens first, as the app's navigation names it ("" stays where it is)."""
    page = str(page or "")
    if page.startswith("settings"):
        return "settings"
    if page == "menu" or page in _NAV_PAGES:
        return page
    return ""


# Each id: the page it is on ("" stays on the page open; "settings" and "menu" open Settings or the
# account menu). Built from the list above.
POINTS = {cid: _nav_of(e.get("page")) for cid, e in controls().items()}


_WHERE = re.compile(
    r"^(?:please |pls |ok |okay |hey |hi |maud,? |so |por favor,? |oye,? |hola,? |"
    r"s'il (?:te|vous) pla[iî]t,? |salut,? |bonjour,? |dis,? |bitte,? |hallo,? |ol[aá],? |oi,? )*"
    r"(?:where|how|d[oó]nde|ad[oó]nde|c[oó]mo|où|comment|wo|wohin|wie|onde|cad[eê])\b", re.I)


def asks_where(text: str) -> bool:
    """A where or how question ("where do I ...", "how do I ...", "¿dónde ...?", "où ...", "wie ...",
    "onde ..."): Maud shows the control (POINTS), never acts."""
    t = _plain_q(text)
    return bool(t) and len(t) <= 300 and bool(_WHERE.match(t)) and not asks_to_open(t)


# (2026-12-25, the owner) A where or how question gets a point, never an action: an action the model
# set for one anyway is pointed at instead, at the control it would have opened (ui/app.py _maud_go).
ACTION_POINTS = {"open_home": "nav-dashboard", "open_resumes": "nav-cvs", "open_jobs": "nav-jobs",
                 "open_tracker": "nav-tracker", "open_projects": "nav-projects", "open_interview": "nav-prep",
                 "open_profile": "menuProfile", "open_resume": "resumes_open", "interview_full": "prepFullMock",
                 "interview_recorded": "tileRound1", "interview_live": "tileRound2"}


_POINT_NOT_A_LABEL = re.compile(r"[#\[\]{}<>;=\\`$]|^\.|\s\.|[a-z]\.[a-z]{2,}")


def _point(v) -> str | None:
    """The answer's "point": a control id from POINTS (as written, or in another case), else the text
    itself when it can be a control's label (a few words; never anything shaped like a selector), else
    None. Which control a label means is worked out against SCREEN and the list (resolve_point)."""
    if not isinstance(v, str):
        return None
    p = " ".join(v.split()).strip()
    if not p or len(p) > 60:
        return None
    if p in POINTS:
        return p
    low = {k.lower(): k for k in POINTS}
    if p.lower() in low:
        return low[p.lower()]
    if _POINT_NOT_A_LABEL.search(p) or not re.search(r"[^\W\d_]", p):
        return None
    if re.fullmatch(r"[a-z]+(?:_[a-z]+)+", p):
        return None                                   # an id that is not in the list
    return p


# ----------------------------------------------------------------------------- which control a label is

_ARROWS = re.compile(r"[\u2192\u2197\u2190]")
# words that name nothing on their own: they need their row ("Open" next to "Your answers")
_GENERIC = {"open", "on", "off", "save", "cancel", "back", "close", "yes", "no", "not sure", "copy", "edit",
            "more", "delete", "remove", "next", "done", "ok", "skip", "clear", "rename", "show", "connect",
            "download", "apply", "change", "submit", "add", "forget", "export", "draft", "pdf", "resume"}
_QUOTED = re.compile(r'["\u201c\u201d\u00ab\u00bb\u201e]\s*([^"\u201c\u201d\u00ab\u00bb\u201e\n]{1,60}?)\s*["\u201c\u201d\u00ab\u00bb\u201e]')
_STEP = re.compile(r"^\s*\d{1,2}[.)]\s+(.+)$", re.M)


def _norm(t: str) -> str:
    t = _ARROWS.sub(" ", str(t or "")).replace("\u2019", "'").replace("\u00a0", " ")
    t = re.sub(r"\s*\((?:off)\)\s*$", "", t)
    t = re.sub(r"\s+\d+$", "", " ".join(t.split()))          # a count after the words ("Resume ready 28")
    return t.strip(" .,:;!?").lower()


@functools.lru_cache(maxsize=8)
def _labels(code: str) -> tuple[tuple[str, str, str, str], ...]:
    """(normalized label, id, page, normalized row) for every control, in English and in the app's
    language ``code`` (its locale's string for the control's key)."""
    code = app_language(code) or "en"
    other = _locale(code) if code != "en" else {}
    # every key with these English words: a label the markup writes without its key ("Turn on" is
    # lock.turnOn) still reads in the app's language
    by_en: dict = {}
    for k, v in _locale("en").items():
        if isinstance(v, str):
            by_en.setdefault(_norm(v), []).append(k)
    out = []
    for cid, e in controls().items():
        row = _norm(e.get("row") or "")
        # a hand-made one's other words, quoted in its line ("Manage plan" on a plan)
        en_names = {_norm(e.get("label"))} | {_norm(x) for x in _QUOTED.findall(e.get("what") or "")}
        en_names.discard("")
        keys = ({e.get("key")} if e.get("key") else set()) | {k for n in en_names for k in by_en.get(n, [])[:3]}
        names = set(en_names)
        for k in keys if other else ():
            if isinstance(other.get(k), str):
                names.add(_norm(other[k]))
        for n in names:
            if n:
                out.append((n, cid, str(e.get("page") or ""), row))
    return tuple(out)


def _screen_labels(screen) -> dict:
    """{normalized label: the label as SCREEN wrote it} for the controls on screen."""
    ctrls = screen.get("controls") if isinstance(screen, dict) else None
    out = {}
    for c in ctrls if isinstance(ctrls, list) else []:
        if isinstance(c, str) and c.strip() and len(c) <= 80:
            out.setdefault(_norm(c), " ".join(c.split()))
    return out


# the words an answer uses for a page, to tell two controls of the same name apart ("Open" in Settings)
_PAGE_WORDS = {"dashboard": "home", "cvs": "resumes", "jobs": "jobs", "tracker": "tracker", "projects": "projects",
               "prep": "interview", "profile": "my profile", "menu": "account", "settings": "settings",
               "resume": "resume", "package": "resume", "builder": "resume", "setup": "apply setup"}


def _page_word(page: str) -> str:
    base = str(page or "").split(":")[0]
    return _PAGE_WORDS.get(base, "")


def resolve_point(label: str, screen=None, lang: str = "", page: str = "", near: tuple = (),
                  context: str = "", chosen: bool = False) -> dict | None:
    """Which control the words ``label`` name: {"point": id} from the list, or {"point_label": the label
    as SCREEN shows it} for a control on screen the list does not hold (a job's own button), else None.
    ``page``: the page open (a control there wins); ``near``: the other names in the same step (the row
    a bare "Open" or "Off" belongs to); ``context``: the whole answer (a control on a page it names wins
    over one of the same name elsewhere); ``chosen``: the model named this label itself as the point,
    so a short word on SCREEN ("Save" on the job open) is that control even without its row."""
    n = _norm(label)
    if not n:
        return None
    rows = {_norm(x) for x in near if _norm(x) and _norm(x) != n}
    cands = [c for c in _labels(lang or "en") if c[0] == n]
    if n in _GENERIC:
        cands = [c for c in cands if c[3] and c[3] in rows]
    # a row's name stands for its one control ("Your answers": its Open)
    if not cands and n not in _GENERIC:
        by_row = [c for c in _labels(lang or "en") if c[3] == n]
        if len({c[1] for c in by_row}) == 1:
            cands = by_row
    on_screen = _screen_labels(screen)
    here = [c for c in cands if c[2] == page or (page and c[2] == "settings:" + page)]
    if n in on_screen and not here and (chosen or n not in _GENERIC):
        return {"point_label": on_screen[n]}
    if cands:
        ctx = str(context or "").lower()
        named = [c for c in cands if _page_word(c[2]) and re.search(r"\b" + re.escape(_page_word(c[2])) + r"\b", ctx)]
        pick = (here or named or [c for c in cands if POINTS.get(c[1])] or cands)[0]
        return {"point": fewest_clicks(pick[1], page)}
    if n in on_screen and (chosen or n not in _GENERIC):
        return {"point_label": on_screen[n]}
    return None


# presses to reach a page from another one: a left bar page 1, the account menu 1, My profile and
# Settings 2 (account, then the item), a Settings section 3 (and its tab)
def _page_clicks(page: str, here: str) -> int:
    page, here = str(page or ""), str(here or "")
    base = page.split(":")[0]
    if not page or page == "rail" or page == here or (here and page == "settings:" + here):
        return 0
    if base == "settings":
        return 3 if ":" in page else 2
    if base == "profile":
        return 2
    return 1


def clicks(cid: str, page: str = "") -> int:
    """About how many presses control ``cid`` is from the page open (``page``): 0 when it is there,
    one per thing to press first (its via, and what opens that), plus the page to open."""
    c = controls()
    seen, n, v = set(), 0, cid
    while v and v not in seen:
        seen.add(v)
        e = c.get(v) or {}
        page_of = str(e.get("page") or "")
        if page_of == page or not e.get("via"):
            return n + _page_clicks(page_of, page)
        n += 1
        v = e["via"]
    return n


def fewest_clicks(cid: str, page: str = "") -> str:
    """(2026-12-25, the owner) Of the controls that do the same job as ``cid`` (the same PDF from the
    Resumes list or from a resume's own page), the one the person reaches in the fewest presses from
    the page open; ``cid`` itself on a tie."""
    peers = (controls().get(cid) or {}).get("same") or []
    best, n = cid, clicks(cid, page)
    for x in peers:
        if x in POINTS and clicks(x, page) < n:
            best, n = x, clicks(x, page)
    return best


def opener_point(pid: str, asked: str = "", said: str = "", screen=None, lang: str = "") -> str | None:
    """(2026-12-25, the owner) A control several presses lead to (Start interview, on the setup page
    each card's Start opens), when it is not on SCREEN: the one of those presses that the question,
    else the answer, names first (the Full mock interview card), else None."""
    e = controls().get(pid) or {}
    openers = e.get("opened_by") or []
    if not openers:
        return None
    shown = _screen_labels(screen)
    if _norm(e.get("label")) in shown:
        return None
    names = [(n, cid) for n, cid, _, _ in _labels(lang or "en") if cid in openers and len(n) >= 3]
    for text in (asked, said):
        low = _flat(text)
        hits = []
        for n, cid in names:
            m = re.search(r"(?<!\w)" + re.escape(n) + r"(?!\w)", low)
            if m:
                hits.append((m.start(), -len(n), cid))
        if hits:
            return min(hits)[2]
    return None


def _opens(pid: str, cid: str) -> bool:
    """Does pressing control ``pid`` lead to control ``cid`` (its via, the account button for a menu
    item or Settings, a Settings section's tab, a left bar page)? The model pointed at a first step."""
    c = controls()
    if pid in ((c.get(cid) or {}).get("opened_by") or []):
        return True
    seen, v = set(), cid
    while v and v not in seen:                    # what to press first, and what to press before that
        seen.add(v)
        v = (c.get(v) or {}).get("via") or ""
        if v == pid:
            return True
    page = str((c.get(cid) or {}).get("page") or "")
    base, _, pane = page.partition(":")
    if base == "menu":
        return pid == "acctBtn"
    if base == "settings":
        return pid in ("acctBtn", "menuSettings") or (bool(pane) and pid == "set-" + pane)
    return pid == "nav-" + base


def better_point(pid: str, message: str, screen=None, lang: str = "", page: str = "") -> dict | None:
    """When the model pointed at an early step (the account button) and its last step names the
    control that step leads to (Manage plan), that control; else None."""
    got = last_step_point(message, screen, lang, page)
    cid = (got or {}).get("point")
    return got if cid and cid != pid and _opens(pid, cid) else None


def _flat(t: str) -> str:
    """Text as _norm reads a label, without cutting its ends: for finding labels inside a sentence."""
    t = _ARROWS.sub(" ", str(t or "")).replace("\u2019", "'").replace("\u00a0", " ")
    return " ".join(t.split()).lower()


# the words for pressing something, in the app's languages
_PRESS = re.compile(r"\b(click|choose|select|press|tap|pick|open|turn on|turn off|switch|use|"
                    r"haz clic|clic|pulsa|toca|elige|selecciona|abre|activa|"
                    r"cliqu|choisiss|s[eé]lectionn|appuy|ouvr|"
                    r"klick|w[aä]hl|dr[uü]ck|[oö]ffne|tipp|"
                    r"clique|escolh|selecion|abra|toque|aperte)")


def _names_in(step: str, screen=None, lang: str = "") -> list[str]:
    """The control names one step uses, left to right: the labels it quotes, else every control
    label (the list's, in the app's language, and SCREEN's) its words contain, the longest where two
    overlap."""
    quoted = [m.strip() for m in _QUOTED.findall(step)]
    if quoted:
        return quoted
    low = _flat(step)
    # only a step that says to press something ("click", "choose", "haz clic", "cliquez", "klicke")
    verb = _PRESS.search(low)
    if not verb:
        return []
    low = low[verb.start():]
    known = {c[0] for c in _labels(lang or "en")} | set(_screen_labels(screen))
    hits = []
    for n in known:
        if len(n) < 3 or n not in low:
            continue
        for m in re.finditer(r"(?<!\w)" + re.escape(n) + r"(?!\w)", low):
            hits.append((m.start(), m.end(), n))
    hits.sort(key=lambda h: (h[0], -(h[1] - h[0])))
    keep, end = [], -1
    for h in hits:
        if h[0] >= end:
            keep.append(h)
            end = h[1]
        elif h[1] > end and keep and (h[1] - h[0]) > (keep[-1][1] - keep[-1][0]):
            keep[-1], end = h, h[1]
    return [h[2] for h in keep]


def has_steps(text: str) -> bool:
    """Does the answer give numbered steps, or quote a control's label?"""
    t = str(text or "")
    return bool(_STEP.search(t) or _QUOTED.search(t))


def quoted_names(text: str) -> tuple[str, ...]:
    """The labels an answer quotes ("Click \"Open\" next to \"Your answers\""), in order."""
    return tuple(m.strip() for m in _QUOTED.findall(str(text or "")))


def last_step_point(message: str, screen=None, lang: str = "", page: str = "") -> dict | None:
    """(2026-12-25, the owner: "the right steps but it forgot to point") The control the answer's LAST
    step names, when the model gave steps and no "point" ({"point": id} or {"point_label": ...}), else
    None. A step's names are the labels it quotes, else the control labels its words contain; the
    last one that is a control on SCREEN or in the list wins. When the last step names none (it says
    to type, or to save), the step before it, and so on. An answer without numbered steps counts its
    sentences the same way, last first."""
    text = str(message or "")
    steps = _STEP.findall(text) or [x for x in re.split(r"(?<=[.!?])\s+|\n+", text) if x.strip()]
    for step in reversed(steps):
        names = _names_in(step, screen, lang)
        # a bare "Open" with its row named beside it ("Open" next to "Your answers") is that row's control
        order = [x for x in reversed(names) if _norm(x) in _GENERIC] + [x for x in reversed(names) if _norm(x) not in _GENERIC]
        for name in order:
            got = resolve_point(name, screen, lang, page, near=tuple(names), context=text)
            if got:
                return got
    return None


# ----------------------------------------------------------------------------- the app's own words

GLOSSARY_MIN = 3             # shorter strings ("OK", "No") are left out
GLOSSARY_MAX_WORDS = 6       # button and page names, not sentences


def _locale(code: str) -> dict:
    try:
        d = json.loads((LOCALES_DIR / f"{code}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return d if isinstance(d, dict) else {}


@functools.lru_cache(maxsize=8)
def glossary(code: str) -> tuple[tuple[str, str], ...]:
    """The app's words the help articles use, in another app language: every English UI string
    (ui/static/locales/en.json) that appears word for word in an article, with that language's string
    for the same key. Built once per language. Strings under 3 characters, with a placeholder or
    markup, or not translated, are left out, and so are sentences and plain words (a name starts
    with a capital letter, has at most 6 words and no full stop or colon at the end); each English
    string once."""
    code = app_language(code)
    if not code or code == "en":
        return ()
    en, other = _locale("en"), _locale(code)
    kb = "\n".join(a["title"] + "\n" + a["body"] for a in articles())
    out: dict[str, str] = {}
    for key in sorted(en):
        e, t = en.get(key), other.get(key)
        if not isinstance(e, str) or not isinstance(t, str):
            continue
        e, t = " ".join(e.split()), " ".join(t.split())
        if len(e) < GLOSSARY_MIN or not t or t == e or e in out or re.search(r"[{}<>]", e + t):
            continue
        if not e[0].isupper() or len(e.split()) > GLOSSARY_MAX_WORDS or e[-1] in ".:?!,;":
            continue
        if re.search(r"(?<![\w])" + re.escape(e) + r"(?![\w])", kb):
            out[e] = t
    return tuple(out.items())


def glossary_line(code: str) -> str:
    """APP WORDS for the user turn ("" in English or with none): "Home = Startseite; ..."."""
    code = app_language(code)
    pairs = glossary(code)
    if not pairs:
        return ""
    return f"APP WORDS (English = {LANGUAGES[code]}): " + "; ".join(f"{e} = {t}" for e, t in pairs)


# (2026-12-23) the last line of every question: with SCREEN and RECORDS in the turn, the model
# sometimes answered in plain prose (16 of 51 in the first real eval), which drops "action"
REPLY_AS = "Reply with the one JSON object from OUTPUT, nothing else."


def messages_for(question: str, context: str = "none", history: list | None = None, lang: str = "",
                 screen: str = "", records: str = "") -> list[dict]:
    """The conversation for one question: a few earlier turns (oldest first, first one a person's),
    then the question with the person's context, what is on the screen (SCREEN), the facts the app
    looked up for it (RECORDS) and, in another app language, its APP WORDS."""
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
    words = glossary_line(lang)
    words = f"{words}\n\n" if words else ""
    seen = f"SCREEN: {screen}\n\n" if screen else ""
    facts = f"RECORDS: {records}\n\n" if records else ""
    out.append({"role": "user", "content": f"PERSON CONTEXT: {context}\n\n{seen}{facts}{words}QUESTION: {q}\n\n{REPLY_AS}"})
    return out


# ----------------------------------------------------------------------------- the answer

# the en and em dash, built from their code points so this file holds none
_DASHES = re.compile(r"\s*[" + chr(0x2013) + chr(0x2014) + r"]\s*|\s+--\s+")
_CV = re.compile(r"\bCVs\b|\bCV\b")


def clean_text(text: str, language: str | None = "en") -> str:
    """The copy rules on what the model wrote: no em or en dashes (always), and in English "resume"
    never "CV" or the accented spelling (a French "CV" or "r\u00e9sum\u00e9" is the right word there)."""
    t = _DASHES.sub(", ", str(text or ""))
    if (language or "en") == "en":
        t = _CV.sub(lambda m: "resumes" if m.group(0) == "CVs" else "resume", t)
        t = re.sub("r" + chr(0xE9) + "sum" + chr(0xE9), "resume", t, flags=re.I)   # the accented spelling
    return t.strip()


def _language(v) -> str | None:
    """The answer's "language": a two letter ISO 639-1 code, else None."""
    c = str(v or "").strip().lower()
    return c if re.fullmatch(r"[a-z]{2}", c) else None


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


def _lenient(raw: str):
    """The answer's fields when the JSON does not parse (2026-12-17): a reply with quotation marks
    left unescaped inside "message" (a button name in quotes, common in other languages), or one cut
    off after "message". Reads the fields by the order the prompt gives them; None when "message"
    cannot be found whole."""
    text = str(raw or "")
    m = re.search(r'"message"\s*:\s*"(.*?)"\s*,\s*"escalate"\s*:', text, re.S)
    if not m:
        return None
    msg = m.group(1)
    try:
        msg = json.loads('"' + msg.replace('\\"', '\u0001').replace('"', '\\"').replace('\u0001', '\\"') + '"')
    except json.JSONDecodeError:
        msg = msg.replace('\\n', "\n").replace('\\"', '"')
    rest = text[m.end():]
    d = {"message": msg}
    e = re.match(r"\s*(true|false)", rest)
    d["escalate"] = bool(e and e.group(1) == "true")
    r = re.search(r'"escalate_reason"\s*:\s*"([a-z_]+)"', rest)
    d["escalate_reason"] = r.group(1) if r else None
    srcs = re.search(r'"sources"\s*:\s*\[([^\]]*)\]', rest)
    d["sources"] = re.findall(r'"([a-z0-9-]+)"', srcs.group(1)) if srcs else []
    lang = re.search(r'"language"\s*:\s*"([A-Za-z]{2})"', rest)
    d["language"] = lang.group(1) if lang else None
    act = re.search(r'"action"\s*:\s*"([a-z_]+)"', rest)
    d["action"] = act.group(1) if act else None
    pt = re.search(r'"point"\s*:\s*"([^"\n]{1,80})"', rest)
    d["point"] = pt.group(1) if pt else None
    summ = re.search(r'"summary"\s*:\s*"(.*?)"\s*,\s*"sources"', rest, re.S)
    d["summary"] = summ.group(1).replace('\\"', '"') if summ else None
    return d


def parse_answer(raw: str) -> dict:
    """{message, escalate, escalate_reason, summary, sources, language, action, point} from what the
    model wrote (language: the code the model says it answered in, None when it says none; action: one
    of ACTIONS, point: one of POINTS, else None, and neither with a hand-off). Never trusts it:
    sources keep only real article ids (in order, once each), a reason outside the list becomes
    "no_answer", and a reply that is not the JSON object becomes a plain line (its words when it is
    plain prose, else the safe fallback)."""
    known = titles()
    d = _json_object(raw)
    if d is None:
        d = _lenient(raw)
    if d is None or not str(d.get("message") or "").strip():
        text = str(raw or "").strip()
        plain = text and "{" not in text and "}" not in text and len(text.split()) <= 200
        return {"message": clean_text(text) if plain else FALLBACK_TEXT, "escalate": False,
                "escalate_reason": None, "summary": None, "sources": [], "language": None, "action": None,
                "point": None, "parsed": False}
    escalate = d.get("escalate") is True or str(d.get("escalate")).lower() == "true"
    reason = str(d.get("escalate_reason") or "").strip().lower() if escalate else ""
    if escalate and reason not in REASONS:
        reason = "no_answer"
    sources = []
    for s in d.get("sources") if isinstance(d.get("sources"), list) else []:
        s = str(s).strip().strip("[]")
        if s in known and s not in sources:
            sources.append(s)
    language = _language(d.get("language"))
    # the summary is for the team: English rules whatever the person wrote in
    summary = clean_text(d.get("summary"))[:MAX_SUMMARY] if escalate and isinstance(d.get("summary"), str) else ""
    return {"message": clean_text(d.get("message"), language), "escalate": escalate,
            "escalate_reason": reason or None, "summary": summary or None, "sources": sources,
            "language": language, "action": None if escalate else _action(d.get("action")),
            "point": None if escalate else _point(d.get("point")), "parsed": True}


# Maud's fixed lines, by the key the app translates them with (ui/static/locales, "help.fixed.<key>")
FIXED = {DAILY_LIMIT_TEXT: "daily_limit", OFF_TOPIC_TEXT: "off_topic", FALLBACK_TEXT: "fallback", EMPTY_TEXT: "empty"}


def _with_fixed(out: dict) -> dict:
    """``fixed``: which of Maud's fixed lines the message is (the app shows it in its language), else None."""
    return {**out, "fixed": FIXED.get(out.get("message") or "")}


def answer(llm, question: str, *, context: str = "none", history: list | None = None, lang: str = "",
           screen: str = "", records: str = "") -> dict:
    """Maud's answer to one help question: {ok, message, escalate, escalate_reason, summary, sources,
    source_titles, model, reason, language, rateable, fixed}. An escalated answer is the model's words
    only: the app offers the handoff to a person under it (orb/support.py). ``ok`` is False when no
    answer came from the model (no model, the day's 20 used, an outage); ``message`` then says so in
    plain words, and ``reason`` is "unavailable" (no help model at all), "help_daily_limit", or the
    broker's reason. ``rateable``: a real answer from an article (not a handoff, not the off-topic
    redirect or a fixed line), which the app asks "Was this helpful?" about. ``fixed``: see FIXED.
    ``screen`` and ``records``: the SCREEN and RECORDS lines (screen_line, the app's records facts).
    ``action``: what the person asked Maud to open (ACTIONS), else None. ``point``: the control a
    where or how question needs (POINTS), else None."""
    q = " ".join(str(question or "").split())
    base = {"escalate": False, "escalate_reason": None, "summary": None, "sources": [], "source_titles": [], "model": None,
            "language": None, "rateable": False, "action": None, "point": None}
    if not q:
        return _with_fixed({**base, "ok": False, "message": EMPTY_TEXT, "reason": "empty"})
    call = getattr(llm, "help_complete", None)
    if not callable(call):
        return _with_fixed({**base, "ok": False, "message": FALLBACK_TEXT, "reason": "unavailable"})
    try:
        out = call(system_prompt(), messages_for(q, context, history, lang, screen, records), max_tokens=MAX_OUTPUT_TOKENS)
    except Exception as exc:             # noqa: BLE001 - the person gets a plain line, never a trace
        why = str(getattr(exc, "reason", "") or "")
        if why == "help_daily_limit":
            return _with_fixed({**base, "ok": False, "message": DAILY_LIMIT_TEXT, "reason": why})
        msg = str(exc).strip() if why else ""
        return _with_fixed({**base, "ok": False, "message": msg or FALLBACK_TEXT, "reason": why or "error"})
    out = out if isinstance(out, dict) else {"text": str(out or "")}
    model = out.get("model")
    if out.get("stop_reason") == "refusal":
        # Claude Haiku 5.5 has no fallback model: a declined question gets the off-topic line.
        return _with_fixed({**base, "ok": True, "message": OFF_TOPIC_TEXT, "model": model, "reason": "refusal"})
    got = parse_answer(out.get("text") or "")
    if not got.get("parsed"):
        # (2026-12-17) the local log says why, so an unreadable answer can be fixed (never the network)
        print(f"[help] unreadable answer, stop_reason={out.get('stop_reason')!r}: {str(out.get('text') or '')[:800]!r}", flush=True)
    if not got.get("parsed") and out.get("stop_reason") == "max_tokens":
        got["message"] = FALLBACK_TEXT
    names = titles()
    rateable = bool(got.get("parsed") and got["sources"] and not got["escalate"] and got["message"] not in FIXED)
    return _with_fixed({"ok": True, "message": got["message"], "escalate": got["escalate"],
                        "escalate_reason": got["escalate_reason"], "summary": got.get("summary"), "sources": got["sources"],
                        "source_titles": [names[s] for s in got["sources"]], "model": model, "reason": None,
                        "language": got.get("language"), "rateable": rateable, "action": got.get("action"),
                        "point": got.get("point"),
                        "stop_reason": out.get("stop_reason"), "parsed": bool(got.get("parsed"))})


# ----------------------------------------------------------------------------- the fake

def fake_answer(system: str, messages: list[dict]) -> str:
    """What FakeLLM answers (tests and RESUME_AGENT_DEV): the JSON contract, from the article whose
    title and body share the most words with the question. A request for a person, or money,
    escalates; a question no article touches is declined. Deterministic, offline."""
    last = str((messages or [{}])[-1].get("content") or "")
    q = last.split("QUESTION:", 1)[-1].split(REPLY_AS, 1)[0].lower()
    words = {w for w in re.findall(r"[a-z]{3,}", q)} - {
        "the", "and", "how", "what", "can", "does", "for", "you", "with", "are", "this", "that", "have",
        "where", "why", "when", "who", "use", "get", "about", "there", "your", "from"}
    if re.search(r"\b(human|real person|agent|talk to someone|manager)\b", q):
        return json.dumps({"message": "A person on the team can help with this.", "escalate": True,
                           "escalate_reason": "human_requested", "sources": ["contact-support"],
                           "summary": "The person asked to talk to someone on the team."})
    act = fake_action(q)
    if act:
        return json.dumps({"message": "Opening it now.", "escalate": False, "escalate_reason": None,
                           "sources": [], "action": act})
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
                       "sources": [best["id"]], "point": None if money else fake_point(q)})



_FAKE_PAGES = (("tracker", "open_tracker"), ("projects", "open_projects"), ("jobs", "open_jobs"),
               ("resumes", "open_resumes"), ("home", "open_home"), ("profile", "open_profile"))


def fake_action(q: str) -> str | None:
    """FakeLLM's action for a request to open something (tests only): a resume, an interview (recorded,
    live or the full mock) or a page. None for a question."""
    t = " ".join(str(q or "").lower().split())
    if not asks_to_open(t):
        return None
    if "interview" in t:
        if "live" in t:
            return "interview_live"
        if "record" in t:
            return "interview_recorded"
        if "mock" in t or "full" in t:
            return "interview_full"
        return "open_interview"
    if re.search(r"\bresume\b", t):
        return "open_resume"
    for word, act in _FAKE_PAGES:
        if word in t:
            return act
    return None


_FAKE_POINTS = ((r"\b(h-?1b|sponsorship|visa)\b.*\bfilter|\bfilter\b.*\b(h-?1b|sponsorship|visa)\b", "jobs_sponsorship"),
                (r"\bdownload\b.*\b(pdf|resume)\b", "resumes_download"),
                (r"\b(practice|mock) interview\b|\binterview practice\b", "interview_choice"),
                (r"\bby hand\b", "tracker_add"),
                (r"\b(autofill|apply) setup\b", "settings_autofill"),
                (r"\bupgrade\b", "settings_plan"),
                (r"\bgithub\b", "projects_github"))


def fake_point(q: str) -> str | None:
    """FakeLLM's point for a where or how question (tests only), else None."""
    t = " ".join(str(q or "").lower().split())
    if asks_to_open(t) or not re.match(r"(where|how)\b", t):
        return None
    for pat, pid in _FAKE_POINTS:
        if re.search(pat, t):
            return pid
    return None
