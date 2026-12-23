"""What every resume the app builds adds to the person's material (Kofi, 2026-12-23).

The person's own material is their BASE: what they gave us (an uploaded resume, the intake chat,
their Profile edits, the skills they typed or ticked). Each resume tailors that base to one job.
That page used to be saved back over the base, so the next job started from the last job's
wording: a JPMorgan "self-directed investing" build put "trading activity" into the BlackOrigin
bullets, and a hospital build three days later printed "trading" on its Skills line.

Now the base stays the person's own, and what each build wrote goes to a KNOWLEDGE BASE beside
it (``intake/memory.py``, table ``resume_knowledge``): the tailored bullets per role, tagged with
the role, the employer and the job they were written for, and the skills a page carried beyond
the base (the ones the person added, ticked or swapped in, and the ones the AI inferred). It only
grows; a bullet that says the same as one already kept is not added twice.

A new build starts from the base and is offered what the knowledge base holds that is RELATED to
its job (``pick``):

* a past bullet is related when it shares the job's words, and every word it added to the
  person's own material is a word this job uses too ("trading" on a hospital job is another
  job's word, so that bullet stays out);
* a past skill is related when the job names it.

The writer (``llm.write_experience``) gets the related bullets as more material for each role and
decides which to use; the Skills packer gets the related skills as more of the person's skills.
Nothing here calls a model, and nothing leaves the machine.
"""
from __future__ import annotations

import copy
import re

from .filler import _BUZZ, fact_stems, near_duplicate

# How many past bullets each role is offered, and past skills in all, per build.
PER_ROLE = 4
SKILLS_MOST = 12
# A past bullet relates to a job when it shares at least this many of the job's words.
MIN_SHARED = 2

# Words any resume bullet may carry without saying what field the work was in: a past bullet
# that adds only these to the person's own material is still about their work.
_COMMON = frozenset("""
senior leadership leader leaders manager management weekly monthly daily quarterly annual
report reporting reported data insight insights trend trends recommendation recommendations
decision decisions process processes improvement improvements analysis analyses analytic
analytical result results team teams partner partnered colleague colleagues internal external
company product products project projects work workflow workflows task tasks plan plans
planning priority priorities requirement requirements stakeholder stakeholders review reviews
tool tools system systems use used using new key clear set across within between through
help helped make made build built create created deliver delivered improve improved increase
increased reduce reduced support supported provide provided identify identified track tracked
time cost costs need needs level levels area areas part various multiple several regular
inform informed informing enable enabled manage managed managing oversee oversaw overseeing
significant significantly surface surfaced expand expanded measurable relationship
relationships access accessible structured complex detailed accurate timely efficient
efficiency effective effectively quality consistent standard standards ongoing future
""".split())


def _norm(s) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()


def role_key(org, title) -> str:
    return f"{_norm(org)}|{_norm(title)}"


def _roles(profile: dict):
    """(entry, role) for every role of ``profile``'s experience, grouped or flat."""
    for e in (profile or {}).get("experience") or []:
        if not isinstance(e, dict):
            continue
        roles = e.get("roles") if isinstance(e.get("roles"), list) else [e]
        for r in roles:
            if isinstance(r, dict):
                yield e, r


def _org(e: dict) -> str:
    return str(e.get("org") or e.get("company") or e.get("name") or "")


def stems(text) -> set:
    """The content words of ``text`` that say what the work was: stemmed, without the opening
    verb, joining words, buzzwords, figures and short tokens."""
    out = set()
    for w in fact_stems(str(text or ""), skip_lead=True):
        w = w.strip(".,;:()'\"")
        if len(w) <= 2 or w[0].isdigit() or w in _BUZZ or w in _COMMON:
            continue
        if len(w) > 4 and w.endswith("e"):
            w = w[:-1]             # "automate" and "automated" are one word
        out.add(w)
    return out


def _own_bullets(essentials: dict) -> dict:
    """{role key: bullets} and {employer: bullets} the person gave (their essentials)."""
    by_role: dict = {}
    by_org: dict = {}
    for e, r in _roles(essentials or {}):
        bl = [str(b).strip() for b in r.get("bullets") or [] if str(b).strip()]
        if not bl:
            continue
        by_role.setdefault(role_key(_org(e), r.get("title")), bl)
        by_org.setdefault(_norm(_org(e)), []).append(bl)
    return {"role": by_role, "org": by_org}


def _project_key(p: dict) -> str:
    return _norm(re.sub(r"\s*\(.*$", "", str(p.get("org") or p.get("title") or p.get("name") or "")))


def base_profile(saved: dict, essentials: dict) -> dict:
    """The person's BASE material: their saved profile, each role's (and project's) bullets the
    person's own (their essentials: the uploaded resume, the intake chat, their Profile edits)
    wherever they gave bullets for it. One they gave no bullets for keeps what the saved profile
    holds. A copy; ``saved`` is never changed."""
    out = copy.deepcopy(saved or {})
    # Projects the same way: a project's own bullets are the ones the person gave for it.
    mine = {_project_key(p): [str(b).strip() for b in p.get("bullets") or [] if str(b).strip()]
            for p in (essentials or {}).get("projects") or []
            if isinstance(p, dict) and not p.get("suggested")}
    for p in out.get("projects") or []:
        if isinstance(p, dict) and mine.get(_project_key(p)):
            p["bullets"] = list(mine[_project_key(p)])
    own = _own_bullets(essentials)
    if not own["role"]:
        return out
    for e, r in _roles(out):
        bl = own["role"].get(role_key(_org(e), r.get("title")))
        if bl is None:
            # the same employer under one role only: the title was edited since
            alts = own["org"].get(_norm(_org(e))) or []
            if len(alts) == 1 and sum(1 for e2, _r in _roles(out)
                                      if _norm(_org(e2)) == _norm(_org(e))) == 1:
                bl = alts[0]
        if bl is not None:
            r["bullets"] = list(bl)
            r.pop("drafted_bullets", None)
    return out


def profile_words(profile: dict) -> str:
    """Every word of a profile's material, as one text (for ``stems``)."""
    parts: list = []

    def walk(v):
        if isinstance(v, str):
            parts.append(v)
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple)):
            for x in v:
                walk(x)
    walk(profile or {})
    return "\n".join(parts)


def _skill_terms(profile: dict) -> list:
    from .linefit import split_terms
    sk = (profile or {}).get("skills")
    if isinstance(sk, dict):
        return [t.strip() for v in sk.values() for t in split_terms(str(v)) if t.strip()]
    if isinstance(sk, list):
        return [str(t).strip() for t in sk if str(t).strip()]
    return []


def collect(page: dict, base: dict, jd_text: str, *, job: str = "", own_skills=(),
            typed=(), job_texts=()) -> list:
    """The knowledge one resume adds: each bullet on ``page`` that is not the person's own
    (a base bullet of its role, reworded or not), tagged with its role and the ``job`` it was
    written for, and each Skills term the page carries beyond the base's Skills. ``own_skills``
    are the skills the person gave (typed, ticked, swapped in): they are kept with source "you",
    the rest as "inferred". ``typed`` are bullets the person typed on the page (source "you").

    Each bullet keeps its JOB WORDS: the words it has that the person's base material does not
    and the job (or any of ``job_texts``, other jobs this page's wording may carry over from)
    uses. They are what make a past bullet another job's (``pick``)."""
    base_bl = {}
    for e, r in _roles(base):
        base_bl[role_key(_org(e), r.get("title"))] = [str(b) for b in r.get("bullets") or []]
    jd = stems(jd_text)
    for t in job_texts or ():
        jd |= stems(t)
    base_words = stems(profile_words(base))
    typed_n = {_norm(t) for t in typed or ()}
    items: list = []
    for e, r in _roles(page):
        org, title = _org(e), str(r.get("title") or "")
        if not org.strip():
            continue
        key = role_key(org, title)
        mine = base_bl.get(key, [])
        for b in r.get("bullets") or []:
            b = str(b).strip()
            if not b or any(b == m or near_duplicate(b, m) for m in mine):
                continue
            items.append({"kind": "bullet", "role_key": key, "org": org, "title": title,
                          "text": b, "job": job,
                          "source": "you" if _norm(b) in typed_n else "build",
                          "job_words": sorted((stems(b) & jd) - base_words)})
    have = {t.lower() for t in _skill_terms(base)}
    own = {str(t).strip().lower() for t in own_skills or () if str(t).strip()}
    for t in _skill_terms(page):
        if t.lower() in have:
            continue
        items.append({"kind": "skill", "role_key": "", "org": "", "title": "", "text": t,
                      "job": job, "source": "you" if t.lower() in own else "inferred",
                      "job_words": []})
    return items


def pick(items, jd_text: str, base: dict, extra_text: str = "") -> dict:
    """What the knowledge base offers a build for ``jd_text``: {"bullets": {employer, lower
    case: [past bullet, ...]}, "skills": [term, ...], "used": [item], "left_out": [(item, why)]}.

    A past bullet is offered to its own role only (same employer and title, or the same employer
    when it has one role), when it shares ``MIN_SHARED`` of the job's words and carries no other
    job's word this job does not use (a JOB WORD, ``collect``: a word some job the person built
    for used that their own material, ``base`` plus ``extra_text``, does not); the best ``PER_ROLE`` per
    role, never two saying the same thing, never one that repeats a base bullet. A bullet the
    person typed is theirs: only the shared-words test applies. A past skill is offered when
    the job names it."""
    from .keywords import term_present
    jd = stems(jd_text)
    own_words = stems(profile_words(base) + "\n" + str(extra_text or ""))
    job_vocab = {w for it in items or () for w in it.get("job_words") or ()} - own_words
    roles = {role_key(_org(e), r.get("title")): (e, r) for e, r in _roles(base)}
    by_org: dict = {}
    for k, (e, _r) in roles.items():
        by_org.setdefault(_norm(_org(e)), []).append(k)
    scored: dict = {}
    left_out: list = []
    for it in items or ():
        if it.get("kind") != "bullet":
            continue
        key = it.get("role_key") or ""
        if key not in roles:
            alts = by_org.get(_norm(it.get("org")), [])
            if len(alts) != 1:
                left_out.append((it, "not a role on this resume"))
                continue
            key = alts[0]
        text = str(it.get("text") or "")
        words = stems(text)
        hits = words & jd
        foreign = (set() if it.get("source") == "you"
                   else (words - own_words - jd) & (job_vocab | set(it.get("job_words") or ())))
        if foreign:
            left_out.append((it, "another job's words: " + ", ".join(sorted(foreign)[:8])))
            continue
        if len(hits) < MIN_SHARED:
            left_out.append((it, "nothing this job asks about"))
            continue
        mine = [str(b) for b in roles[key][1].get("bullets") or []]
        if any(near_duplicate(text, m) for m in mine):
            left_out.append((it, "says what a bullet of theirs says"))
            continue
        score = len(hits) + 2 * len((words - own_words) & jd)
        scored.setdefault(key, []).append((score, it))
    bullets: dict = {}
    used: list = []
    for key, got in scored.items():
        got.sort(key=lambda x: -x[0])
        kept: list = []
        for _s, it in got:
            text = str(it.get("text") or "")
            if len(kept) >= PER_ROLE or any(near_duplicate(text, k) for k in kept):
                left_out.append((it, "another past bullet says this" if len(kept) < PER_ROLE
                                 else "more than this role needs"))
                continue
            kept.append(text)
            used.append(it)
        org = _norm(_org(roles[key][0]))
        bullets.setdefault(org, [])
        bullets[org] += kept
    have = {t.lower() for t in _skill_terms(base)}
    skills: list = []
    for it in items or ():
        if it.get("kind") != "skill":
            continue
        t = str(it.get("text") or "").strip()
        if not t or t.lower() in have or t.lower() in {s.lower() for s in skills}:
            continue
        if jd_text and term_present(t, jd_text) and len(skills) < SKILLS_MOST:
            skills.append(t)
            used.append(it)
        else:
            left_out.append((it, "this job does not name it"))
    return {"bullets": bullets, "skills": skills, "used": used, "left_out": left_out}


def past_for(material, org: str) -> list:
    """The past bullets ``pick`` offered employer ``org``, among ``material``
    ({"past_bullets": {employer, lower case: [...]}})."""
    key = _norm(org)
    out: list = []
    for m in material or ():
        if isinstance(m, dict) and isinstance(m.get("past_bullets"), dict):
            out += [str(b) for b in m["past_bullets"].get(key) or []]
    return out
