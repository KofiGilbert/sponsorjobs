"""Learn from your answers (2026-12-02, the owner: "for questions we never anticipated on job boards
we never visited before, the orb will keep learning my responses so that asking me repetitive
questions keeps getting less and less").

While Autofill is on an application page, the page engine (extension/autofill_core.js, the learn
watch) notes every field the PERSON answers or changes: a field handed to them, an empty one, or
one the app filled that they corrected. When they move on (the site's Next, Save and Continue or
Submit, or the page changes) the shell sends those answers here, and each is saved in the answer
library as the person's own answer, with where it came from: ``source = "you"`` and the source ref
``learned:<site>|<step>``. The library's own rules then reuse it everywhere a saved answer is used:
the same question on any site by its normalized wording, and a differently worded one through the
label mapper (applicant/mapper.py offers the person's own one-question answers as keys).

The store already keeps history: a newer answer to the same question adds a fact and marks the
older one replaced (applicant/library.py). Forget on the memory page removes it and its history.

What is never learned, whatever the page sends (the page engine refuses them first):
* passwords, verification and one-time codes, card numbers and security codes, government ids
  (SSN, national insurance, passport, driver's license or tax numbers), and file uploads;
* what another store owns: contact fields (the profile), work authorization (its own profile),
  the resume and cover letter, consents and acknowledgements (one site's terms), whether the
  person worked or applied at THIS company, and questions about one job (``answers.is_per_job``).
* (2026-12-11) a how-did-you-hear answer that names the employer it was given at or speaks as it
  ("Capital One Event", "Our Web Site"): that application's, never a general answer.

An answer is saved as the person's own straight away only when it is new and ordinary. One that would
replace an answer they gave, the salary, or a legal or background one is held for their yes on the
memory page (``hold``, ``pending``, ``settle``). A first self-identification answer may be learned
(the owner made these visible to the AI on 2026-11-26) and the store marks it sensitive from its
wording; one that would replace a saved self-identification answer is not learned. Learning and reuse are silent (the
owner, 2026-12-02: nothing is announced); learned answers show on the memory page with where they
came from, and Forget removes them. Nothing here logs a value; the event log keeps counts.
"""
from __future__ import annotations

import re
from urllib.parse import urlsplit

VIA = "learned"
PREFIX = VIA + ":"
MAX_ITEMS = 60
MAX_STEP = 80

# Never kept, by the words of the question or the kind of field. Mirrored in
# extension/autofill_core.js LEARN_NEVER (the page engine refuses them before they leave the page).
NEVER = re.compile(
    r"pass ?word|passcode|pass ?phrase|\bpin\b|verification|verify|one[- ]?time|\botp\b|security code"
    r"|confirmation code|access code|sms code|\bcode sent\b|captcha"
    r"|card ?number|credit card|debit card|\bcvv\b|\bcvc\b|\bcsc\b|expiry|expiration date|\biban\b|routing number"
    r"|account number|sort code"
    r"|social security|\bssn\b|\bsin\b|social insurance|national insurance|\bnino?\b|national id|national identity"
    r"|government[- ]issued|government id|passport|driver'?s? licen[cs]e (number|no|#)|licen[cs]e number"
    r"|tax (id|identification|number|file number)|\btin\b|\bitin\b|\bein\b|\bnric\b|\bcurp\b|\baadhaa?r\b"
    r"|\bpan (card|number)\b|identity (card|document) number|id number"
    r"|\bdigit \d+\b|\bcharacter \d+ of \d+\b",
    re.I)
NEVER_KINDS = frozenset({"password", "file", "hidden"})

# (2026-12-03, Tyson Foods: "School or University = DePaul University" and "Field of Study = Business
# Analytics" were learned from the Education section as answers to every form) The fields of one
# entry of a repeating section (a job, a school): never one answer, whatever the page sends. The
# page engine refuses them first (autofill_core.js inRepeatingEntry); an item it marks ``entry``
# and these wordings are refused here too.
PER_ENTRY = re.compile(
    r"^\W*(job title|title|position( title)?|company( name)?|employer( name)?|location|role description|description"
    r"|i currently work here|currently work here|from|to|start date|end date|to \(actual or expected\)"
    r"|school( or university)?|university|college|institution( name)?|degree( type)?|field of study|major"
    r"|overall result( \(gpa\))?|gpa|first year attended|last year attended|month|year)\W*$", re.I)


def per_entry(question: str, item: dict | None = None) -> bool:
    """True for a field of one entry of a repeating section (never learned as one answer)."""
    if isinstance(item, dict) and (item.get("entry") or item.get("repeating")):
        return True
    return bool(PER_ENTRY.match(" ".join(str(question or "").split())))


def site_of(url: str) -> str:
    """The site a page belongs to, as the person reads it: its host without ``www.``."""
    try:
        host = (urlsplit(str(url or "")).hostname or "").lower()
    except ValueError:
        return ""
    return host[4:] if host.startswith("www.") else host


def ref_for(site: str, step: str = "") -> str:
    """The source ref of a learned answer: ``learned:<site>|<step>``."""
    s = re.sub(r"[|\s]+", " ", str(site or "")).strip()[:120]
    t = re.sub(r"[|\s]+", " ", str(step or "")).strip()[:MAX_STEP]
    return f"{PREFIX}{s}|{t}"


def parse_ref(ref: str) -> dict | None:
    """{site, step} of a learned answer's source ref, else None."""
    r = str(ref or "")
    if not r.startswith(PREFIX):
        return None
    site, _, step = r[len(PREFIX):].partition("|")
    return {"site": site, "step": step}


def never(question: str, kind: str = "") -> bool:
    """True for a field whose answer is never kept (a password, a code, a card, an id, a file)."""
    return str(kind or "").lower() in NEVER_KINDS or bool(NEVER.search(str(question or "")))


def owned_elsewhere(question: str, company: str = "") -> bool:
    """True for a question another store answers (or one job owns): never learned here."""
    from autoapply import answers as A
    from autoapply import commonsense, consents, workauth
    from autoapply.planner import _LETTER, _RESUME, contact_key, worked_here_question
    from autoapply.planner import employer_neutral, one_company_fact
    q = str(question or "")
    # a question that only names the employer is learned as every employer's question (learn);
    # worked, applied or interviewed HERE is one company's fact, never learned
    if workauth.classify(q) or contact_key(q) or A.is_per_job(employer_neutral(q, company), "") \
            or one_company_fact(q, company):
        return True
    if _LETTER.search(q) or _RESUME.search(q):
        return True
    from applicant.mapper import _FURNITURE
    if consents.is_optin(q) or consents.is_acknowledgement(q) or _FURNITURE.search(q):
        return True                            # one site's terms, consents and account furniture
    if worked_here_question(q, company) or commonsense.applied_question(q, company):
        return True
    return False


# An answer in the employer's own words about itself ("Our Web Site", "Our careers page").
_ITSELF = re.compile(r"^\W*(our|this company'?s?|the company'?s)\b", re.I)


def employer_specific(question: str, value: str, company: str = "", options=()) -> bool:
    """(2026-12-11, Capital One: "Capital One Event" was learned as the person's general answer to
    "How did you hear about us?", then picked at other employers) A how-did-you-hear answer that
    names the employer it was given at, or speaks as that employer ("Our Web Site"), is that one
    application's answer, never a general one: it is not learned."""
    from autoapply import qclass
    from autoapply.planner import PATH_SEP, employer_neutral
    if not qclass.is_heard(question):
        return False
    v = str(value or "")
    if str(company or "").strip() and employer_neutral(v, company) != v:
        return True
    return any(_ITSELF.search(part) for part in v.split(PATH_SEP.strip()) if part.strip())


def clean_item(it: dict) -> dict | None:
    """One captured answer, cleaned: {question, value, kind, options, was, sensitive}, or None."""
    from autoapply import answers as A
    from autoapply.asks import is_eeo
    if not isinstance(it, dict):
        return None
    raw = " ".join(str(it.get("question") or "").split())
    q = (A.clean_label(raw) or raw)[:A.MAX_Q]
    v = str(it.get("value") or "").strip()[:A.MAX_A]
    kind = str(it.get("kind") or "text").strip().lower()[:20]
    if len(q) < 3 or not v:
        return None
    opts = [" ".join(str(o).split())[:200] for o in (it.get("options") or []) if str(o or "").strip()][:40]
    return {"question": q, "value": v, "kind": kind, "options": opts,
            "was": str(it.get("was") or "").strip()[:A.MAX_A], "sensitive": is_eeo(q)}


def learn(lib, items: list, *, url: str = "", step: str = "", company: str = "",
          topic_of=None, background_ask: bool = False) -> list[dict]:
    """Save what the person answered on a page as learned answers. Returns one entry per answer
    learned: {question, key, sensitive, correction}. An answer equal to the one already saved is
    not learned again (nothing changed). ``topic_of(question, options)`` reads a choice question's
    topic ("work_authorization", "background" or "other"; autoapply/legalai.py): a work
    authorization question is the work-authorization profile's, a background question is saved the
    way a submitted background answer is ("Background: <question>"), never while the person asked
    to be asked those every time (``background_ask``)."""
    from autoapply import answers as A
    from autoapply import legalai
    site = site_of(url)
    ref = ref_for(site, step)
    out: list[dict] = []
    seen: set = set()
    for raw in (items or [])[:MAX_ITEMS]:
        it = clean_item(raw)
        if it is None or never(it["question"], it["kind"]) or owned_elsewhere(it["question"], company):
            continue
        if per_entry(it["question"], raw):
            continue
        if employer_specific(it["question"], it["value"], company, it["options"]):
            continue                           # this employer's own answer, never a general one
        from autoapply.planner import employer_neutral
        named = employer_neutral(it["question"], company) != it["question"]
        q, v = employer_neutral(it["question"], company), it["value"]
        if it["options"] and topic_of is not None and not it["sensitive"]:
            try:
                topic = topic_of(q, it["options"])
            except Exception:                  # noqa: BLE001 - no reading: an ordinary question
                topic = "other"
            if topic == "work_authorization":
                continue
            if topic == "background":
                if background_ask or v not in it["options"]:
                    continue
                q = (legalai.BG_PREFIX + q)[:A.MAX_Q]
        key = A.normalize(q)
        if not key or key in seen:
            continue
        seen.add(key)
        cur = lib.get_key(key) if hasattr(lib, "get_key") else None
        if cur and cur.get("source") == "you" and str(cur.get("answer") or "").strip() == v:
            continue                           # what they gave before: nothing new to learn
        why = _needs_person(key, q, cur, it["sensitive"])
        if why:
            # a profile answer, a legal one, or one that would replace an answer the person gave:
            # kept for them to say yes to on the memory page, never saved as theirs here
            if why != "refused" and hold(getattr(lib, "store", None), q, v, company="" if named else company,
                                         ref=ref, site=site, why=why):
                out.append({"question": q, "key": key, "sensitive": it["sensitive"], "held": True,
                            "correction": bool(it["was"]) and it["was"] != v})
            continue
        try:
            row = lib.save(q, v, "you", company="" if named else company, ref=ref)
        except TypeError:                      # the legacy library (brain off) keeps no ref
            row = lib.save(q, v, "you", company="" if named else company)
        if row is None:
            continue
        out.append({"question": q, "key": row.get("key") or key, "sensitive": it["sensitive"],
                    "correction": bool(it["was"]) and it["was"] != v})
    return out


# ---------------------------------------------------------------------------- answers held for a yes
PENDING_META = "learned_pending"
MAX_PENDING = 40


def _needs_person(key: str, question: str, cur: dict | None, sensitive: bool) -> str:
    """Why a learned answer is not saved as the person's own straight away: ``hold`` reasons wait
    for their yes on the memory page, ``refused`` is let go. "" saves it.
      * ``legal``: a background or legal question (a criminal record, a dismissal, an age check);
      * ``profile``: the salary;
      * ``replaces``: it would replace an answer the person gave;
      * ``refused``: a self-identification answer that would replace one they gave (they change
        those under Self-identification). A first self-identification answer is learned (the owner,
        2026-11-26)."""
    from applicant import keys as K
    had = bool(cur and str(cur.get("answer") or "").strip())
    sens = K.sensitivity(K.fact_key(key), question)
    if sensitive or sens == K.EEO:
        return "refused" if had else ""
    if sens == K.LEGAL:
        return "legal"
    if key == "@salary":
        return "profile"
    if had and cur.get("source") == "you":
        return "replaces"
    return ""


def _pending_load(st) -> list[dict]:
    import json
    try:
        v = json.loads(st.meta(PENDING_META) or "[]")
    except (ValueError, TypeError):
        v = []
    return [x for x in v if isinstance(x, dict) and x.get("id")] if isinstance(v, list) else []


def _pending_save(st, rows: list[dict]) -> None:
    import json
    st.set_meta(PENDING_META, json.dumps(rows[-MAX_PENDING:]))


def hold(st, question: str, value: str, *, company: str = "", ref: str = "", site: str = "",
         why: str = "") -> bool:
    """Keep one learned answer for the person to say yes to (newest wins per question). False
    without a brain store (nothing is kept, nothing saved)."""
    import secrets
    import time
    if st is None or not hasattr(st, "meta") or not hasattr(st, "set_meta"):
        return False
    from autoapply import answers as A
    key = A.normalize(question)
    rows = [r for r in _pending_load(st) if r.get("key") != key]
    rows.append({"id": secrets.token_hex(6), "key": key, "question": str(question)[:A.MAX_Q],
                 "value": str(value)[:A.MAX_A], "company": str(company or "")[:200], "ref": str(ref or "")[:260],
                 "site": str(site or "")[:120], "why": why, "at": time.time()})
    _pending_save(st, rows)
    return True


def pending(st) -> list[dict]:
    """The learned answers waiting for the person's yes, newest first."""
    if st is None or not hasattr(st, "meta"):
        return []
    # A code box an older version held ("Digit 2 of 6") is never asked about.
    return [h for h in reversed(_pending_load(st)) if not never(str(h.get("question") or ""))]


def settle(st, lib, pid: str, save: bool) -> dict | None:
    """The person's answer to one held answer: ``save`` makes it their own (the answer library,
    learned on its site); otherwise it is let go. The held row, or None when it is gone."""
    if st is None:
        return None
    rows = _pending_load(st)
    hit = next((r for r in rows if r.get("id") == str(pid or "")), None)
    if hit is None:
        return None
    _pending_save(st, [r for r in rows if r is not hit])
    if save and lib is not None:
        try:
            lib.save(hit["question"], hit["value"], "you", company=hit.get("company") or "", ref=hit.get("ref") or "")
        except TypeError:                      # the legacy library keeps no ref
            lib.save(hit["question"], hit["value"], "you", company=hit.get("company") or "")
    return hit


def learned_keys(st) -> set:
    """The answer-library keys whose current answer was learned on a form."""
    from applicant import keys as K
    from applicant.store import ACTIVE, STORE_ANSWERS
    if st is None:
        return set()
    rows = st.q("SELECT key FROM fact WHERE person='default' AND store=? AND subject='' AND status=?"
                " AND source_ref LIKE ?", (STORE_ANSWERS, ACTIVE, PREFIX + "%"))
    return {K.library_key(r["key"]) for r in rows}


def history(st, lkey: str) -> list[dict]:
    """The earlier answers to one library key, newest first: [{answer, when, from}] (a
    self-identification key gives dates only, never the values)."""
    from applicant import keys as K
    from applicant import page as P
    from applicant.store import REPLACED, STORE_ANSWERS
    if st is None or not lkey:
        return []
    fk = K.fact_key(lkey)
    rows = st.q("SELECT * FROM fact WHERE person='default' AND key=? AND subject='' AND store=? AND status=?"
                " ORDER BY id DESC", (fk, STORE_ANSWERS, REPLACED))
    out = []
    for r in rows:
        hide = r["sensitivity"] == K.EEO
        m = P.meta(r)
        out.append({"answer": "" if hide else r["value"], "when": m["when"], "from": m["source"]})
    return out


def mapper_keys(st, limit: int = 40, employers=()) -> list[dict]:
    """The person's own one-question answers the label mapper may match a new wording to:
    [{key: "q:<wording key>", question, at}], newest first. Never a self-identification or legal
    one (those are confirmed by the person, applicant/mapper.py), never a drafted one, never one
    the agent cannot use."""
    from applicant import keys as K
    from applicant.store import ACTIVE, STORE_ANSWERS
    from autoapply import answers as A
    from autoapply import legalai
    if st is None:
        return []
    rows = st.q("SELECT key, question, value, updated_at FROM fact WHERE person='default' AND store=?"
                " AND subject='' AND status=? AND source='you' AND key LIKE ? AND sensitivity='normal'"
                " ORDER BY updated_at DESC, id DESC LIMIT ?", (STORE_ANSWERS, ACTIVE, K.QUESTION_PREFIX + "%",
                                                              int(limit) * 2))
    out = []
    for r in rows:
        q = str(r["question"] or "")
        lk = K.library_key(r["key"])
        if not q or q.startswith(legalai.BG_PREFIX) or A.unusable(lk, r["value"]):
            continue
        from autoapply.planner import employer_neutral, one_company_fact
        qn = A.clean_label(q) or q
        for c in [c for c in employers or () if str(c or "").strip()]:
            if one_company_fact(qn, c):
                qn = ""
                break
            n2 = employer_neutral(qn, c)
            if n2 != qn:
                qn = n2
                break
        if not qn or one_company_fact(qn, ""):
            continue                           # worked / applied / interviewed there: one company's
        out.append({"key": r["key"], "question": qn, "at": float(r["updated_at"] or 0)})
        if len(out) >= limit:
            break
    return out
