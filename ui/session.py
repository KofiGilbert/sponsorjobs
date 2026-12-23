"""Intelligent, LLM-driven intake session over the existing engine (CLAUDE.md §4).

The conversation is run by the model, not a script: the person talks naturally
(several degrees at once, a link on the wrong line, casual phrasing) and the
agent extracts what it needs and asks smart follow-ups only for real gaps. When
it has enough, it drafts a JD-matched, one-page CV with the existing assembler.

Persistent memory: on return, the person's PROFILE, extracted ESSENTIALS, and
CONVERSATION are loaded from local storage, so nothing is re-asked, the agent
already knows the background and asks only about what's new or changed.
"""

from __future__ import annotations

import functools
import json
import os
import re
import shutil
import threading
from pathlib import Path

from intake.diary import Diary
from ui import activity as _activity
from tailoring.assembler import assemble_cv, normalize_profile
from tailoring.assembler import ranked_roles as _ranked
from tailoring.conform import date_lacks_month, is_full_address
from tailoring.linefit import join_paren_fragments as _join_paren_fragments
from tailoring.linefit import split_outside_parens as _split_outside_parens


# Boilerplate a job-board paste sweeps in, "Company logo", "Apply now", a URL, etc.
# A line (or field) containing any of these isn't a real role/company title.
_JD_JUNK = ("logo", "posted", "apply now", "easy apply", "save job", "http", "www.",
            "sign in", "share this", "report this")


# A line that is a posting's metadata, not its title: "OPEN DATE: November 9, 2026", "SCHEDULE:
# Full Time", "*DUTY LOCATION: Washington, DC" (the Smithsonian D365 posting, 2026-11-10, whose
# header read "OPEN DATE: November 9"). A label before a colon, a date, or a bare marker.
_JD_META = re.compile(
    r"^[*#>\s]*(?:[A-Za-z][A-Za-z /&()'-]{1,40}:\s|\S+\s*:\s*$)"
    r"|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b"
    r"|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|^[\W_]*$", re.I)
_JD_LABEL_WORDS = re.compile(
    r"^(?:open|closing|close|posted|post|start|end|position|appointment|schedule|duty|job|"
    r"req(?:uisition)?|salary|pay|grade|series|location|department|division|type|category|"
    r"reports? to|apply by|deadline|date)\b", re.I)
# "The D365 Software Developer plays a key role...", "As a Data Analyst, you will...", "We are
# hiring a Senior Analyst": the title a posting's prose names when its first lines are metadata.
_JD_TITLE_IN_PROSE = re.compile(
    r"(?:\bThe|\bAs (?:a|an|the)|\b(?:hiring|seeking|looking for) (?:a|an))\s+"
    r"((?:[A-Z0-9][\w+#&/.-]*\s+){0,5}?[A-Z][\w+#&/.-]*)"
    r"(?=,?\s+(?:plays|will|is (?:responsible|a|an)|role|position|works|leads|supports|"
    r"you will|to join|who)\b)")
_TITLE_WORDS = re.compile(
    r"\b(?:developer|engineer|analyst|manager|scientist|architect|designer|consultant|"
    r"specialist|director|lead|officer|administrator|associate|coordinator|technician|"
    r"intern|accountant|advisor|adviser|programmer|researcher|strategist|head|vp|president)\b",
    re.I)


_log = __import__("logging").getLogger("tailor.session")


def _voice_logger(row: dict) -> None:
    """One line per chat turn's message: whether the AI wrote it, why not, and its tokens. To the
    log, and to TAILOR_VOICE_LOG (a file) when set, for measuring what one voice costs."""
    import logging
    logging.getLogger("tailor.voice").info("voice %s", json.dumps(row, default=str))
    path = os.environ.get("TAILOR_VOICE_LOG")
    if path:
        try:
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, default=str) + "\n")
        except OSError:
            pass


# A company name as an ad writes it: capitalised words on one line, with "of", "and", "&",
# "for" between ("Smithsonian Institution", "Bank of America", "Johnson & Johnson").
_CO_NAME = r"(?:[A-Z][\w&.'-]*)(?:[ \t]+(?:[A-Z0-9][\w&.'-]*|of|and|&|for|de))" + "{0,5}"
# Words that open a sentence about the role or the reader, never a company's name.
_CO_NOT = frozenset("we our you your this that it they he she who the a an job role team "
                    "position candidate ideal company organization employer department "
                    "applicant applicants successful incumbent individual person manager "
                    "hiring us join apply send about overview summary responsibilities "
                    "requirements qualifications benefits remote hybrid onsite full part "
                    "time contract".split())
# Job boards, ATSs and mail hosts: a link or address on them names no employer.
_CO_HOSTS = frozenset("gmail yahoo hotmail outlook icloud aol proton protonmail mail linkedin "
                      "indeed glassdoor greenhouse lever ashbyhq ashby workable smartrecruiters "
                      "recruitee myworkdayjobs workday icims taleo successfactors jobvite "
                      "bamboohr breezy jazzhr ziprecruiter monster dice usajobs google bit "
                      "forms docs careers jobs apply boards www".split())


def _co_clean(name: str) -> str:
    """A matched name, or "" when it is a sentence's subject and not a company."""
    name = re.sub(r"\s+", " ", str(name or "")).strip(" .,;:*#-")
    name = re.sub(r"^The\s+", "", name)
    words = name.split()
    if not words or len(name) > 60 or len(words) > 6:
        return ""
    if words[0].lower() in _CO_NOT or all(w.lower() in _CO_NOT for w in words):
        return ""
    if _TITLE_WORDS.search(name) or any(j in name.lower() for j in _JD_JUNK):
        return ""
    return name


def _named_again(name: str, text: str, skip: str = "") -> bool:
    rest = text.replace(skip, "", 1) if skip else text
    return bool(re.search(r"(?<![\w-])" + re.escape(name) + r"(?![\w-])", rest))


def _jd_lines(jd_text: str) -> list[str]:
    return [x for x in (ln.strip(" \t*#>") for ln in str(jd_text or "").splitlines()) if x]


def _jd_company(jd_text: str, role: str = "") -> str:
    """The employer a pasted ad names, from the shapes ads use, or "" when none matches. Never
    a guess (the Smithsonian D365 paste showed the title alone, 2026-11-10):
    1. a "Company:" / "Employer:" / "Organization:" label;
    2. "<Company> is seeking / hiring / looking for ...";
    3. an "About <Company>" heading ("About us", "About the role" are not names);
    4. "<Company> is an Equal Opportunity Employer" / "<Company> provides reasonable
       accommodation";
    5. a line that is just a name, right above or below the title, when the ad names it again;
    6. the address or link's domain ("careers@ridgelinehealth.com"), when the ad spells that
       name out in words ("Ridgeline Health")."""
    text = str(jd_text or "")
    lines = _jd_lines(text)
    body = "\n".join(lines)
    for ln in lines[:40]:                                                       # 1
        m = re.match(r"^(?:company|employer|organi[sz]ation|hiring (?:company|organi[sz]ation)|"
                     r"company name|agency)\s*[:|]\s*(.+)$", ln, re.I)
        if m:
            name = _co_clean(re.split(r"\s+[|·•-]\s+|\s{2,}", m.group(1))[0])
            if name:
                return name
    start = r"(?:^|(?<=[.!?:]\s))"
    for pat in (                                                                # 2, 3, 4
            start + "(" + _CO_NAME + r")[ \t]+(?:is|are)[ \t]+(?:currently[ \t]+|now[ \t]+)?"
            r"(?:seeking|hiring|looking for|searching for|recruiting)\b",
            r"^About[ \t]+(" + _CO_NAME + r")[ \t]*:?[ \t]*$",
            start + "(" + _CO_NAME + r")[ \t]+(?:is an?|is proud to be an?)[ \t]+"
            r"(?:equal opportunity|equal employment opportunity|EEO|affirmative action)",
            start + "(" + _CO_NAME + r")[ \t]+provides reasonable accommodation"):
        for m in re.finditer(pat, body, re.M):
            name = _co_clean(m.group(1))
            if name:
                return name
    if role:                                                                    # 5
        at = next((k for k, ln in enumerate(lines[:12]) if role.lower() in ln.lower()), None)
        for k in ((at - 1, at + 1) if at is not None else ()):
            if not 0 <= k < len(lines):
                continue
            ln = lines[k]
            if (len(ln) > 50 or _JD_META.search(ln) or re.search(r"[.!?:;,]|\d", ln)
                    or not re.fullmatch(_CO_NAME, ln)):
                continue
            name = _co_clean(ln)
            if name and _named_again(name, body, skip=ln):
                return name
    words = list(re.finditer(r"[A-Z][\w&'-]*", body))                         # 6
    for m in re.finditer(r"[\w.+-]+@([\w-]+(?:\.[\w-]+)+)|https?://([\w-]+(?:\.[\w-]+)+)", body):
        host = (m.group(1) or m.group(2) or "").lower()
        labels = [x for x in host.split(".")[:-1] if x not in _CO_HOSTS and len(x) >= 3]
        if not labels:
            continue
        want = re.sub(r"[^a-z0-9]", "", labels[-1])
        for i in range(len(words)):
            got = ""
            for j in range(i, min(i + 4, len(words))):
                if j > i and body[words[j - 1].end():words[j].start()] not in (" ", " & "):
                    break
                got += re.sub(r"[^a-z0-9]", "", words[j].group(0).lower())
                if got == want:
                    name = _co_clean(body[words[i].start():words[j].end()])
                    if name:
                        return name
                if len(got) >= len(want):
                    break
    return ""


def _jd_label(jd_text: str) -> tuple[str, str]:
    """(role, company) from a JD: ``_jd_role_company``, then, when the top names no company,
    the employer the ad names elsewhere (``_jd_company``). A first line that is only a name the
    ad repeats, above a line that reads as a title, is the company ("Duolingo" over "Senior
    Data Scientist")."""
    role, company = _jd_role_company(jd_text)
    if role and not company and not _TITLE_WORDS.search(role):
        lines = _jd_lines(jd_text)
        at = next((k for k, ln in enumerate(lines[:8]) if ln.startswith(role)), None)
        nxt = lines[at + 1] if at is not None and at + 1 < len(lines) else ""
        # The title is the line up to its first comma ("Vice President / Associate, Analytics
        # and Business Intelligence" is a 64-character line with a 26-character title), so the
        # length limit applies to that part; a whole line over 120 characters is prose.
        head = re.split(r"[.,;]", nxt)[0].strip()
        if (head and len(head) <= 60 and len(nxt) <= 120 and _TITLE_WORDS.search(head)
                and not _JD_META.search(nxt)
                and re.fullmatch(_CO_NAME, role) and _co_clean(role)
                and _named_again(role, "\n".join(lines), skip=lines[at])):
            return head, _co_clean(role)
    if not company:
        company = _jd_company(jd_text, role)
    return role, company


def _jd_role_company(jd_text: str) -> tuple[str, str]:
    """Best-effort (role, company) from the top of a JD. Skips scraped boilerplate
    ('Company logo for …') and the posting's metadata lines ('OPEN DATE: November 9, 2026')
    so the greeting never reads 'the Company logo for role' or 'the OPEN DATE: November 9
    role'; when the first lines are all metadata, the title the prose names ('The D365
    Software Developer plays a key role') is used. '' for either when nothing clean is found.
    A session started from a job record uses the record's title instead (ui/app.py)."""
    def _clean(seg: str, limit: int) -> str:
        seg = re.split(r"[.,;]", seg or "")[0].strip(" *#\t")[:limit]
        return "" if (not seg or any(j in seg.lower() for j in _JD_JUNK)) else seg
    lines = [ln.strip() for ln in (jd_text or "").splitlines() if ln.strip()]
    for ln in lines[:8]:
        named = re.match(r"^[*#\s]*(?:job |position |role )?(?:title|position|role)\s*:\s*(.+)$", ln, re.I)
        if named and _clean(named.group(1), 60):
            return _clean(named.group(1), 60), ""
        if _JD_META.search(ln) or _JD_LABEL_WORDS.match(ln.lstrip("*# ")) or len(ln) > 120:
            continue
        parts = re.split(r"\s+[, \-, |·]\s+|\s+at\s+", ln, maxsplit=1)
        role = _clean(parts[0], 60)
        if not role:
            continue
        company = ""
        if len(parts) > 1:
            company = _clean(re.split(r"\s+in\s+", parts[1])[0], 40)
        return role, company
    for m in _JD_TITLE_IN_PROSE.finditer(" ".join(lines[:60])):
        title = m.group(1).strip()
        if _TITLE_WORDS.search(title):
            return title[:60], ""
    return "", ""


def _essentials_from(saved_ess: dict, profile: dict) -> dict:
    """Reconstruct essentials, preferring stored essentials but falling back to
    the full saved profile, so a returning user is recognized even if only the
    profile was captured richly."""
    ident = dict(saved_ess.get("identity") or profile.get("identity") or {})
    edu = [dict(x) for x in (saved_ess.get("education") or [])]
    if not edu:
        for e in profile.get("education", []):
            edu.append({"school": e.get("school", ""), "degree": e.get("degree", ""),
                        "date": e.get("date", ""), "location": e.get("location", ""),
                        "courses": e.get("courses", "")})
    exp = [dict(x) for x in (saved_ess.get("experience") or [])]
    pexp = [{"org": e.get("org", ""), "title": r.get("title", ""), "dates": r.get("dates", ""),
             "location": e.get("location", ""), "bullets": r.get("bullets", [])}
            for e in profile.get("experience", []) for r in (e.get("roles") or [e])]
    if not exp:
        exp = [dict(x) for x in pexp]
    else:
        # Stored essentials can predate a field (e.g. locations added later), fill
        # any gaps from the richer saved profile so the gate doesn't re-ask.
        _backfill(exp, pexp, "org", ("title", "dates", "location"))
    _backfill(edu, list(profile.get("education", [])), "school",
              ("degree", "date", "location", "courses"))
    # Carry the gate state (what was declined, any projects) so a returning user
    # isn't re-asked for things they already resolved. Extracurricular and interests
    # must ride along too: draft() rebuilds the profile's copies FROM essentials, so
    # anything missing here is silently deleted from the CV of a returning user and
    # re-asked every session (the fills-the-page sections were the ones lost).
    return {"identity": ident, "education": edu, "experience": exp,
            "projects": list(saved_ess.get("projects") or profile.get("projects") or []),
            "extracurricular": [dict(x) for x in (saved_ess.get("extracurricular")
                                                  or profile.get("extracurricular") or [])
                                if isinstance(x, dict)],
            "interests": str(saved_ess.get("interests")
                             or profile.get("interests") or "").strip(),
            # The person's own stated skills/certs are DATA, not gate state: without
            # them _validate_skills has nothing to validate stated skills against on a
            # reloaded session, and the whole skills block starves to 1-2 terms.
            # An older parser split "Python (pandas, NumPy)" into two; mend it on load.
            "skills_input": _join_paren_fragments(saved_ess.get("skills_input") or []),
            # Skills a page left off for want of room: still the person's (never lost), but
            # never counted as STATED (_skill_stated): a thin term the model read out of a
            # bullet once must not later hold its place like a skill the person gave.
            "skills_left_off": [str(s) for s in (saved_ess.get("skills_left_off") or [])],
            "certifications": [str(c) for c in (saved_ess.get("certifications") or [])],
            # JD skills already asked about (the full-width line rule, tailoring/linefit.py)
            # and the ones the person said they don't have: never asked twice.
            "skills_asked": [str(s) for s in (saved_ess.get("skills_asked") or [])],
            "skills_declined": [str(s) for s in (saved_ess.get("skills_declined") or [])],
            # Skills the person added with ADD on a job's keywords (their provenance).
            "skills_from_jobs": [str(s) for s in (saved_ess.get("skills_from_jobs") or [])],
            "declined": list(saved_ess.get("declined") or [])}


# A one-line bullet whose line stops before this much of the width is thin: worth asking about.
THIN_BULLET = 0.6
# The whole message was a false "missing" claim: what is left to say.
POLITE_DONE = "Your page already shows that."
CONNECT_GITHUB_LINE = "Connect your GitHub and I'll check your repos for one that fits."


def _bullet_owner(label) -> str:
    """The project or employer a bullet sits under, read cleanly from its label ("Last-Mile
    Operations Simulator (Python, simulation), Analyst" -> "Last-Mile Operations Simulator"):
    any bracketed tools go first, then the role title after the comma."""
    t = re.sub(r"\s*[(\[][^)\]]*[)\]]?", "", str(label or ""))
    t = t.split(",")[0].strip(" -:")
    return t if t and t.lower() != "entry" else ""


# Roughly how many real skill terms fill 4 to 5 full-width Skills lines (tailoring/linefit.py).
# Below this the enrichment interview asks for more tools and skills per area.
SKILLS_FOR_FULL_LINES = 24


# Phrases that mean "just use my saved profile", handled deterministically so a
# request to build from memory never falls through to a parse error.
_SAVED_BUILD_KEYS = (
    "what you already know", "what you know about me", "use my saved",
    "my saved profile", "from my saved", "use my profile", "use my info",
    "use my details", "use my background", "use my resume", "use my cv",
    "you already have my", "you have my info", "you have my profile",
    "everything you know", "everything you have", "use what you have",
    "use what you know", "build from my", "build it from my", "just build it",
    "go ahead and build", "with what you have", "with what you know",
)


def _wants_saved_build(msg: str) -> bool:
    m = " " + (msg or "").lower() + " "
    return any(k in m for k in _SAVED_BUILD_KEYS)


# Explicit opt-out of the completeness gate: build now with whatever's available.
# Kept to unambiguous opt-out phrases so normal intake prose can't trip it.
_OVERRIDE_KEYS = _SAVED_BUILD_KEYS + (
    "build with what", "build it with what", "continue with what",
    "go ahead and build", "go ahead and make", "build it now", "build it anyway",
    "build anyway", "proceed with what", "proceed and build", "skip the questions",
    "stop asking", "no more questions",
    "continue with the cv", "build the cv now", "make the cv now", "that's all i have",
    "thats all i have", "just make it now",
    # NOTE: bare "continue building" / "skip the rest" / "don't ask" were REMOVED, they
    # collide with ordinary intake prose ("continue building pipelines", "users don't ask"),
    # which flipped a normal answer into a force-build. Keep only build-anchored opt-outs.
)


def _wants_override(msg: str) -> bool:
    m = " " + (msg or "").lower() + " "
    return any(k in m for k in _OVERRIDE_KEYS)


# Explicit "I don't have the real value, fill a placeholder and move on". Distinct,
# specific phrases so ordinary intake prose ("I built a dummy dashboard") can't trip it.
_PLACEHOLDER_KEYS = (
    "dummy data", "dummy date", "some dummy", "put dummy", "use dummy", "a placeholder",
    "use placeholder", "placeholder date", "make it up", "make one up", "made it up",
    "you decide", "just put something", "put something there", "fill it in for me",
    "guess the date", "fake date",
    # bare "made up" was REMOVED, it collides with prose ("the team was made up of ...");
    # the directive forms ("make it up" / "made it up") capture the real intent.
)


def _wants_placeholder(msg: str) -> bool:
    m = " " + (msg or "").lower() + " "
    return any(k in m for k in _PLACEHOLDER_KEYS)


# ---- Deterministic section router (control plane) -----------------------------------
# The template's structure is a FIXED schema; where an entry goes is a placement policy
# the person can state explicitly, not a judgement to leave to the LLM. These helpers
# move entries between the movable sections and keep them where the person put them.
_MOVABLE_SECTIONS = ("experience", "extracurricular", "projects")

# Which section a directive names (checked in this order; 'extracurricular' before
# 'experience' so "extracurricular ... experience" doesn't mis-route).
_SECTION_KEYWORDS = (
    ("extracurricular", ("extracurricular", "extra curricular", "extra-curricular",
                         "extracurriculars", "extra-curriculars", "co-curricular")),
    ("projects", ("project",)),
    ("experience", ("work experience", "professional experience", "work history",
                    "employment", "experience", "a real job", "a paid job", "a job",
                    "day job")),
)
# The message must read like a PLACEMENT directive, not just prose mentioning a section.
_MOVE_INTENT = re.compile(
    r"(?i)\b(is\s+an?|was\s+an?|should\s+(?:be|go)|belongs?|goes?\s+under|move[ds]?|"
    r"put|list(?:ed)?|categori[sz]e[ds]?|classif(?:y|ied)|not\s+an?|that'?s\s+an?|"
    r"under\s+the|reclassif|counts?\s+as|treat\s+.*\bas\b)\b")


def _entry_name(e: dict) -> str:
    return str((e or {}).get("org") or (e or {}).get("title") or "").strip()


def _entry_names_match(name: str, low_msg: str) -> bool:
    """Does the person's message refer to this entry? Whole-name substring, else a
    majority of its distinctive words (drop generic filler)."""
    n = name.lower().strip()
    if not n:
        return False
    if n in low_msg:
        return True
    words = [w for w in re.findall(r"[a-z0-9]{3,}", n)
             if w not in ("the", "and", "for", "inc", "ltd", "llc", "group", "team",
                          "project", "volunteer", "volunteering", "company", "co")]
    return bool(words) and sum(w in low_msg for w in words) >= max(1, (len(words) + 1) // 2)


def _to_section_shape(e: dict, target: str) -> dict:
    """Reshape a moved entry into the target section's fields (never invents data)."""
    name = _entry_name(e)
    bullets = list(e.get("bullets") or [])
    dates = str(e.get("dates") or e.get("date") or "").strip()
    loc = str(e.get("location") or "").strip()
    title = str(e.get("title") or e.get("role") or "").strip()
    if target == "extracurricular":
        return {"title": name, "date": dates, "bullets": bullets}
    if target == "projects":
        return {"org": name, "title": title, "location": loc or "Personal Project",
                "dates": dates, "bullets": bullets, "suggested": False}
    return {"org": name, "title": title, "dates": dates, "location": loc, "bullets": bullets}


# An entry whose NAME clearly marks it as volunteering defaults to Extracurricular
# (overridable), the one heuristic the research supports, keyed on explicit markers so
# it never touches a formal job.
_VOLUNTEER_SIGNAL = re.compile(
    r"(?i)\(?\bvolunteer(?:ing|ed)?\b\)?|\bvaccination drive\b|\bcharity\b|\bfundrais|"
    r"\bcommunity\s+service\b|\bnon[- ]?profit\s+volunteer\b")


_DONE_KEYS = (
    "that's everything", "thats everything", "that's all", "thats all", "that's it",
    "thats it", "nothing else", "nothing more", "i'm done", "im done",
    "looks good", "that's good", "thats good", "finalize", "finalise",
    "good to go", "ready to go", "that's fine", "thats fine", "no thanks", "no more to add",
    # bare "no more" / "all done" were REMOVED, they collide with prose ("no more budget",
    # "the migration was all done by Q3"); "no more to add" / "i'm done" capture the intent.
)


def _wants_done(msg: str) -> bool:
    """The person is finished adding real material, finalize, don't keep asking."""
    m = " " + (msg or "").lower() + " "
    return any(k in m for k in _DONE_KEYS)


_PROJECT_IDEA_KEYS = (
    "suggest project", "suggest a project", "suggest some", "suggest a few", "suggest me",
    "suggest projects", "project idea", "ideas for a project", "what project should i build",
    "help me build", "recommend a project", "recommend project", "sample project",
    "projects i could build", "projects to build", "what should i build",
    "what could i build", "come up with a project", "give me a project", "help me come up",
    # bare "i could build" / "which project" / "what project" were REMOVED/tightened, they
    # collide with a skill statement ("skills i could build on") or a placement question
    # ("which project should I list first"), which mis-routed to sample-project generation.
)
_REMOVE_SUGGESTED_KEYS = (
    "remove the suggested", "remove suggested", "delete the suggested", "delete suggested",
    "remove the placeholder", "remove placeholder", "get rid of the suggested",
    "drop the suggested", "remove the sample project", "remove the sample",
)


def _wants_project_ideas(msg: str) -> bool:
    m = " " + (msg or "").lower() + " "
    return any(k in m for k in _PROJECT_IDEA_KEYS)


def _wants_remove_suggested(msg: str) -> bool:
    m = " " + (msg or "").lower() + " "
    return any(k in m for k in _REMOVE_SUGGESTED_KEYS)


# --- Every element the template contains (CLAUDE.md §8). The tool asks for each
# and only omits it if the user explicitly declines; it never invents to fill a
# gap. Only bullet descriptions of real roles/projects are safe to draft. -------
def _year(s: str) -> int:
    m = re.search(r"(19|20)\d\d", str(s or ""))
    return int(m.group(0)) if m else -1


def _most_recent(education: list) -> dict:
    return max(education, key=lambda d: _year(d.get("date")), default={}) if education else {}


def _missing_slots(identity: dict, education: list, experience: list,
                   projects: list | None = None, declined=None, identity_fields=None) -> list[dict]:
    """Every template element still missing (or not yet declined), as a slot an editor can
    fill: ``{q, crit, soft, sec, key, match, decline}``. ``q`` is the question's wording (what
    _missing_skeleton returns), ``crit``/``soft`` its tier, ``sec``/``key`` where the answer
    lands, ``match`` the saved entry's own names (org and title, school and degree, a
    project's name) so the save finds it again, and ``decline`` the key a Skip records in the
    declined list (None where the template needs the value).

    Three tiers (owner decision 2026-10-26). HARD (``crit``, blocks a build and every
    unattended run): name, a contact, the org/title/dates/location of every experience entry,
    and each education entry's school/degree/date. SOFT (``soft``, never blocks anything, so
    _missing_skeleton leaves it out): a project's dates and location, asked only in the
    details step and only where the template renders projects, with Skip remembered per
    project. OPTIONAL (only in the full gate): address, links, courses, and the "do you have
    any …" prompts.
    """
    projects = projects or []
    dec = set(declined or [])
    crit: list[dict] = []    # template-critical (HARD), asked first
    soft: list[dict] = []    # never blocks: a project's dates and location
    opt: list[dict] = []     # optional, full gate only, asked last

    def slot(q, sec, key, match=None, decline=None):
        return {"q": q, "sec": sec, "key": key, "match": dict(match or {}), "decline": decline}

    if not str(identity.get("name") or "").strip():
        crit.append(slot("your full name", "identity", "name"))
    if not str(identity.get("email") or identity.get("phone") or "").strip():
        crit.append(slot("an email or phone number", "identity", "contact"))

    for j in experience:   # every EXISTING role needs its full skeleton (critical)
        org, title = str(j.get("org") or "").strip(), str(j.get("title") or "").strip()
        where = f"your role at {org}" if org else (f"your {title} role" if title else "a role you listed")
        m = {"org": org, "title": title}
        if not org:
            crit.append(slot("the company for " + (f"your {title} role" if title else "a role you listed"),
                             "experience", "org", m))
        if not title:
            crit.append(slot(f"your job title at {org or 'that company'}", "experience", "title", m))
        if not str(j.get("dates") or "").strip():
            crit.append(slot(f"the employment dates for {where}", "experience", "dates", m))
        if not str(j.get("location") or "").strip():
            crit.append(slot(f"the location (city, state) for {where}", "experience", "location", m))

    for d in education:    # every EXISTING degree needs school/degree/date (critical)
        sch, deg = str(d.get("school") or "").strip(), str(d.get("degree") or "").strip()
        whose = f"your {deg}" if deg else (f"your degree at {sch}" if sch else "your degree")
        m = {"school": sch, "degree": deg}
        if not sch:
            crit.append(slot("the school for " + (f"your {deg}" if deg else "your degree"),
                             "education", "school", m))
        if not deg:
            crit.append(slot(f"the degree you earned at {sch or 'your school'}", "education", "degree", m))
        if not str(d.get("date") or "").strip():
            crit.append(slot(f"the graduation month and year for {whose}", "education", "date", m))

    if "projects" not in dec:
        for p in projects:   # a project's location+dates are SOFT: asked, never required
            # A personal / portfolio project (has a repo link or is flagged personal) is
            # not employment, it legitimately has no company location or work dates, so
            # we never ask (a linked repo's dates come from GitHub instead, ui/github_dates.py).
            if p.get("link") or p.get("url") or p.get("personal"):
                continue
            nm = str(p.get("title") or p.get("org") or "").strip()
            label = f'your project "{nm}"' if nm else "your project"
            m = {"name": nm}
            for key, q in (("location", f"the location for {label}"), ("dates", f"the dates for {label}")):
                skip = f"project_{key}:{nm.lower()}"     # a Skip, remembered per project
                if not str(p.get(key) or "").strip() and skip not in dec:
                    soft.append(slot(q, "projects", key, m, skip))

    # Optional / structural prompts (full gate only, after the critical fields).
    if not experience:
        opt.append(slot("at least one company and job title", "experience", "org"))
    if not education:
        opt.append(slot("your school and degree", "education", "school"))
    # Only ask for the identity slots THIS template actually shows (manifest identity_fields),
    # so a template without a blog slot never asks for a blog, etc.
    id_fields = set(identity_fields or ("name", "address", "phone", "email",
                                        "linkedin", "github", "blog"))
    # The template header shows a FULL mailing address, so a bare "City, ST" doesn't
    # satisfy the slot, ask for the whole thing (street, city, state, ZIP).
    if "address" in id_fields and "address" not in dec and not is_full_address(identity.get("address")):
        opt.append(slot("your full mailing address, street, city, state, and ZIP (or tell "
                        "me you'd rather leave it off)", "identity", "address", decline="address"))
    if "github" in id_fields and "github" not in dec and not str(identity.get("github") or "").strip():
        opt.append(slot("your GitHub link (a GitHub with real projects makes a much stronger "
                        "resume, or tell me you don't have one)", "identity", "github", decline="github"))
    if "linkedin" in id_fields and "linkedin" not in dec and not str(identity.get("linkedin") or "").strip():
        opt.append(slot("your LinkedIn URL (or tell me you don't have one)", "identity", "linkedin",
                        decline="linkedin"))
    if "blog" in id_fields and "blog" not in dec and not str(identity.get("blog") or "").strip():
        opt.append(slot("a blog/portfolio link (or tell me you don't have one)", "identity", "blog",
                        decline="blog"))
    recent = _most_recent(education)
    if education and "courses" not in dec and not str(recent.get("courses") or "").strip():
        opt.append(slot("the courses for your most recent degree (list them, or upload your "
                        "transcript, or tell me you'd rather skip the courses line)", "education",
                        "courses", {"school": str(recent.get("school") or "").strip()}, "courses"))
    if "projects" not in dec and not projects:
        opt.append(slot("any projects you'd like to include (or tell me you don't have projects "
                        "to add)", "projects", "org", decline="projects"))

    for x in crit:
        x["crit"], x["soft"] = True, False
    for x in soft:
        x["crit"], x["soft"] = False, True
    for x in opt:
        x["crit"], x["soft"] = False, False
    seen, out = set(), []
    for x in crit + soft + opt:      # de-dupe on the wording, keep order
        if x["q"] not in seen:
            seen.add(x["q"])
            out.append(x)
    return out


def _missing_skeleton(identity: dict, education: list, experience: list,
                      projects: list | None = None, declined=None,
                      critical_only: bool = False, identity_fields=None) -> list[str]:
    """Human-readable list of template elements still missing (or not yet declined): the
    questions of _missing_slots, without the SOFT tier (a project's dates and location never
    block a build). ``critical_only=True`` (an explicit build override, and the unattended
    auto-apply pre-flight) keeps the HARD tier only."""
    return [s["q"] for s in _missing_slots(identity, education, experience, projects,
                                           declined, identity_fields)
            if not s["soft"] and (s["crit"] or not critical_only)]


_DECLINE_TARGETS = {
    "github": ("github", "git hub"), "blog": ("blog", "portfolio", "personal website", "website"),
    "linkedin": ("linkedin",), "projects": ("project", "projects"),
    "courses": ("course", "courses", "transcript"), "address": ("address",),
    "extracurricular": ("extracurricular", "extracurriculars", "extra curricular",
                        "volunteering", "activities"),
    "interests": ("interest", "interests", "hobby", "hobbies"),
}
_DECLINE_VERB = (r"(?:no\b|not\b|n['’]?t\b|do ?n['’]?t|dont|without|skip|omit|leave out|"
                 r"leave\b[\w\s]{0,12}?\boff\b|\boff\b|rather not|prefer not|"
                 r"can['’]?t provide|cannot provide|don['’]?t have|"
                 r"haven['’]?t got|have none|none\b)")


# A bare "none" with no section named. It only means something in context: while the
# required-sections question (Extracurricular / Interests) is open, it declines exactly
# those open sections, the same as the "None, leave it off" button. Kept to whole-message
# matches so an answer that merely contains "no" is never read as a decline.
_BARE_DECLINE = re.compile(
    r"^\s*(?:none|no|nope|nothing|n/?a|"
    r"(?:i\s+)?(?:have|got)\s+none|"
    r"(?:i\s+)?(?:do\s*n['’]?t|dont)\s+have\s+(?:any|one|those|them)(?:\s+of\s+(?:those|them))?|"
    r"nothing\s+to\s+add|none\s+of\s+(?:those|them)|"
    r"(?:none,?\s+)?leave\s+(?:it|them|both)\s+off|skip(?:\s+(?:it|them|both))?|"
    r"(?:none|no),?\s+(?:thanks|thank\s+you))\s*[.!]*"
    # "None, leave it off. Build it.": a decline that also asks for the build is still a decline.
    r"(?:[\s,.!]*(?:just\s+)?(?:build|make)\s+(?:it|the\s+resume)(?:\s+now)?\s*[.!]*)?\s*$", re.I)


def _bare_decline(message: str) -> bool:
    return bool(_BARE_DECLINE.match(message or ""))


def _note_declines(message: str, declined: set) -> set:
    """Detect 'I don't have a GitHub / no blog / skip courses / no projects' and
    record the declined element so the gate stops asking for it."""
    m = " " + (message or "").lower() + " "
    for key, words in _DECLINE_TARGETS.items():
        for w in words:
            if w not in m:
                continue
            near = rf"(?:{_DECLINE_VERB}[\w\s'’/,-]{{0,24}}{re.escape(w)}|{re.escape(w)}[\w\s'’/,-]{{0,16}}{_DECLINE_VERB})"
            if re.search(near, m):
                declined.add(key)
                break
    return declined


# Require a real list connector (a verb like 'were/are/took/include', or a colon/
# dash) between 'courses' and the list, so a decline like 'leave the courses off'
# is never scraped as course content. The verb may be FOLLOWED by a colon/dash:
# "my courses were: A, B" is the most natural phrasing of all and used to fail
# both branches (Amazon case study obs #17, three model calls burned on it).
_COURSE_CUE = re.compile(
    r"(?:relevant\s+)?(?:courses?|classes|coursework|subjects)\b\s*"
    r"(?:(?:i\s+took|were|was|are|include[ds]?|taken)\s*[:\-]?\s*|[:\-]\s*)([^.\n]+)", re.I)


def _capture_courses(message: str) -> str:
    """Pull an inline course list ('my courses were A, B, C') into a courses string.
    Returns '' if the message isn't listing courses."""
    msg = message or ""
    if not re.search(r"\b(course|class|coursework|subject)", msg, re.I):
        return ""
    m = _COURSE_CUE.search(msg)
    if not m:
        return ""
    # Drop anything that's actually a decline ("skip / I don't have / none / no …")
    # so it never lands on the CV as a course.
    _decline = re.compile(r"\b(?:skip|no|none|n['’]?t|not|without|omit|rather not|"
                          r"don['’]?t|do ?n['’]?t|haven['’]?t|have none)\b", re.I)
    items = [c.strip(" .") for c in re.split(r",|;|\band\b", m.group(1))
             if len(c.strip(" .")) > 2 and not _decline.search(c)]
    return ", ".join(dict.fromkeys(items[:8]))


def _bare_course_list(message: str) -> str:
    """A bare 'A, B, C' reply accepted ONLY when the courses question was just asked,
    the question supplies the context the cue word normally would (obs #17: answering
    'what courses did you take?' with the list itself looped forever). Conservative:
    several short comma-separated items, no URLs, nothing sentence-like."""
    msg = (message or "").strip()
    if not msg or "http" in msg.lower():
        return ""
    items = [c.strip(" .") for c in re.split(r"[,;]", msg) if c.strip(" .")]
    if not (2 <= len(items) <= 10):
        return ""
    for it in items:
        if not (1 <= len(it.split()) <= 6) or len(it) > 48:
            return ""
        if re.search(r"\b(i|we|my|you|no|not|skip|don'?t|have|was|were)\b", it, re.I):
            return ""
    return ", ".join(dict.fromkeys(items[:8]))


# "Confirm back what you captured" is a READ request, never an answer to the pending
# question. It once got consumed by the intake queue and shredded into phantom project
# records (Amazon case study obs #11/#12); now it's answered from state, deterministically.
_CAPTURE_SUMMARY_RE = re.compile(
    r"confirm (?:back )?(?:to me )?what you (?:have|captured|got)"
    r"|what (?:do|did) you (?:have|capture|get)\b"
    r"|read (?:it |that )?back|list back|confirm back", re.I)


def _wants_capture_summary(message: str) -> bool:
    return bool(_CAPTURE_SUMMARY_RE.search(message or ""))


def _dedup_entries(entries: list, keys: tuple) -> list:
    """Keep first occurrence of each entry, matched case-insensitively on ``keys``."""
    seen, out = set(), []
    for e in entries:
        sig = tuple(str(e.get(k) or "").strip().lower() for k in keys)
        if sig not in seen:
            seen.add(sig)
            out.append(e)
    return out


_LINK_NAMES = {"linkedin": "LinkedIn", "github": "GitHub", "blog": "website"}


def _and_list(items: list) -> str:
    items = [str(x) for x in items if str(x).strip()]
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


_REPLY_LEAD = re.compile(
    r"^(?:(?:well|so|yes|yeah|sure|ok(?:ay)?|mostly|mainly|just|also)[,:\s]+)*"
    r"(?:(?:i(?:'m| am| also| mostly| mainly| like| enjoy| love| do| play)?|outside (?:of )?work,?|"
    r"in my (?:spare|free) time,?|at (?:the )?weekends?,?)\s+)*", re.I)


def _reply_items(msg: str) -> list[str]:
    """The things a short reply names, as clean list items: "playing football and swimming"
    is ["Playing football", "Swimming"]. Split on commas, semicolons, lines and "and"; a lead-in
    ("I also", "outside work") goes; the first letter is capitalised; nothing is reworded."""
    text = re.sub(r"\s+", " ", str(msg or "")).strip()
    text = _REPLY_LEAD.sub("", text)
    out: list[str] = []
    for p in re.split(r"\s*(?:[\n;,]|\band\b|&|\+)\s*", text, flags=re.I):
        p = re.sub(r"^(?:i\s+(?:also\s+)?|also\s+|and\s+)", "", p.strip(" .!-"), flags=re.I).strip()
        if len(p) > 80:
            p = p[:80].rsplit(" ", 1)[0].strip(" ,")
        if len(p) < 2:
            continue
        p = p[0].upper() + p[1:]
        if p.lower() not in {x.lower() for x in out}:
            out.append(p)
    return out


def _upload_project(p: dict) -> dict:
    """One project read from an uploaded resume, in the essentials' project shape. Its name is
    the heading (``org``); the arrow a PDF shows after the name is dropped from it."""
    from intake.links import _clean_title
    name = _clean_title(p.get("org") or p.get("name") or p.get("title") or "")
    link = str(p.get("link") or p.get("url") or "").strip()
    from intake.links import link_ok
    return {"org": name, "title": "", "location": str(p.get("location") or "").strip(),
            "dates": str(p.get("dates") or p.get("date") or "").strip(),
            "link": link if link_ok("link", link) else "",
            "tools": str(p.get("tools") or "").strip(),
            "bullets": [str(b).strip() for b in (p.get("bullets") or []) if str(b).strip()],
            "suggested": False}


def _entry_match(old: list, e: dict, keys: tuple):
    """The saved entry that is the same as ``e`` (fuzzy on each key, so "Stanbic Bank" is
    "Stanbic Bank Ghana" and a re-spaced title still matches), or None. At least one key
    must agree and none may disagree; a key blank on either side neither agrees nor
    disagrees (so a degree read without its school still finds its saved school)."""
    from intake.links import same_title
    for o in old or []:
        if not isinstance(o, dict):
            continue
        agree = disagree = 0
        for k in keys:
            a, b = str(o.get(k) or "").strip(), str(e.get(k) or "").strip()
            if a and b:
                if same_title(a, b):
                    agree += 1
                else:
                    disagree += 1
        if agree and not disagree:
            return o
    return None


def _merge_upload(saved: dict, up: dict) -> dict:
    """Fold a freshly uploaded resume (``up``) over the session's essentials (``saved``): the
    upload is the newer truth for this application. Its contact details win where it has
    them; its roles, schools and projects are this application's set, each gap-filled from the
    same saved entry (a bullet, a location, transcript courses the upload leaves blank); a
    section the upload has nothing for keeps the saved one. Everything else the session holds
    (skills, declines, interests, extracurricular) is kept."""
    out = {k: v for k, v in (saved or {}).items()}
    ident = dict((saved or {}).get("identity") or {})
    for k, v in (up.get("identity") or {}).items():
        if str(v or "").strip():
            ident[k] = v
    out["identity"] = ident
    for section, keys in (("experience", ("org", "title")), ("education", ("school", "degree")),
                          ("projects", ("org",))):
        new = [dict(e) for e in (up.get(section) or []) if isinstance(e, dict)
               and any(str(e.get(k) or "").strip() for k in keys)]
        if not new:
            out.setdefault(section, list((saved or {}).get(section) or []))
            continue
        old = (saved or {}).get(section) or []
        for e in new:
            m = _entry_match(old, e, keys)
            if not m:
                continue
            for f, v in m.items():
                blank_new = e.get(f) in (None, "", [], {})
                if blank_new and v not in (None, "", [], {}):
                    e[f] = v
        out[section] = new
    return out


def _flatten_profile(profile: dict) -> tuple[dict, list, list, list]:
    exp = []
    for e in profile.get("experience", []):
        for r in (e.get("roles") or [e]):
            exp.append({"org": e.get("org", ""), "title": r.get("title", ""),
                        "dates": r.get("dates", ""), "location": e.get("location", "")})
    # Carry the personal/portfolio markers so the gate's exemption for a linked GitHub project
    # (no employment location/dates) survives the flatten, otherwise an autonomous build stalls
    # (and batch autoapply silently skips) re-asking for a location/dates it can never have.
    projs = [{"org": p.get("org", "") or p.get("title", ""), "location": p.get("location", ""),
              "dates": p.get("dates", ""), "link": p.get("link"), "url": p.get("url"),
              "personal": p.get("personal")} for p in profile.get("projects", [])
             if not p.get("suggested")]   # flagged placeholders handled in commit 2
    return (profile.get("identity", {}) or {}), profile.get("education", []), exp, projs


def _backfill(dst_entries: list, src_entries: list, key_field: str, fields: tuple):
    """Fill empty ``fields`` on each dst entry from the src entry with the same
    ``key_field`` (school/org, matched case-insensitively). Used so the gate never
    asks for a value that's already on the built or saved CV."""
    src_by: dict = {}
    for s in src_entries or []:
        k = str(s.get(key_field) or "").strip().lower()
        if k:
            src_by.setdefault(k, s)
    for d in dst_entries or []:
        s = src_by.get(str(d.get(key_field) or "").strip().lower())
        if not s:
            continue
        for f in fields:
            if not str(d.get(f) or "").strip() and str(s.get(f) or "").strip():
                d[f] = s.get(f)


def _brain_items(st) -> dict:
    """The applicant brain's open facts (roles, schools, projects) as the gate's flat entries:
    {"experience": [{org, title, dates, location}], "education": [...], "projects": [...]}."""
    import json as _json
    out = {"experience": [], "education": [], "projects": []}
    if st is None:
        return out
    try:
        rows = st.q("SELECT key, value FROM fact WHERE person='default' AND store='' AND status='active'"
                    " AND key IN ('role','school','project')")
    except Exception:          # noqa: BLE001 - the brain is a help here, never a blocker
        return out
    for r in rows:
        try:
            v = _json.loads(r["value"])
        except (ValueError, TypeError):
            continue
        if not isinstance(v, dict):
            continue
        if r["key"] == "role":
            out["experience"].append({"org": v.get("org", ""), "title": v.get("title", ""),
                                      "dates": v.get("dates", ""), "location": v.get("location", "")})
        elif r["key"] == "school":
            out["education"].append({k: v.get(k, "") for k in ("school", "degree", "date", "location")})
        else:
            out["projects"].append({"org": v.get("title") or v.get("name") or v.get("org") or "",
                                    "dates": v.get("dates", "")})
    return out


def brain_backfill(identity: dict, education: list, experience: list, projects: list, st) -> None:
    """(Phase 3) The gate checks the applicant brain before asking: an empty contact detail, a
    role's dates or location, a school's date, a project's dates the brain already holds (from
    the details step, the extension, a resume import) is filled in place, so it is never asked
    again. Matches a role on its org AND title, never on the org alone. Does nothing without a
    brain."""
    if st is None:
        return
    from applicant import facts as _F
    try:
        mem = _F.identity(st)
    except Exception:          # noqa: BLE001
        mem = {}
    for f in ("name", "email", "phone", "address", "github", "linkedin", "blog"):
        if not str(identity.get(f) or "").strip() and str(mem.get(f) or "").strip():
            identity[f] = mem[f]
    items = _brain_items(st)
    norm = lambda s: re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()   # noqa: E731
    roles = {(norm(x["org"]), norm(x["title"])): x for x in items["experience"]}
    for d in experience or []:
        x = roles.get((norm(d.get("org")), norm(d.get("title"))))
        for f in ("dates", "location"):
            if x and not str(d.get(f) or "").strip() and str(x.get(f) or "").strip():
                d[f] = x[f]
    schools = {norm(x["school"]): x for x in items["education"]}
    for d in education or []:
        x = schools.get(norm(d.get("school")))
        for f in ("degree", "date", "location"):
            if x and not str(d.get(f) or "").strip() and str(x.get(f) or "").strip():
                d[f] = x[f]
    projs = {norm(x["org"]): x for x in items["projects"]}
    for d in projects or []:
        x = projs.get(norm(d.get("org")))
        if x and not str(d.get("dates") or "").strip() and str(x.get("dates") or "").strip():
            d["dates"] = x["dates"]


_ACTION_RE = re.compile(
    r"\b(?:built|led|designed|developed|created|launched|shipped|managed|owned|drove|"
    r"delivered|automated|analy[sz]ed|improved|implemented|migrated|scaled|reduced|"
    r"increased|grew|cut|boosted|optimi[sz]ed|architected|engineered|deployed|"
    r"maintained|mentored|coordinated|streamlined|established|introduced|spearheaded|"
    r"orchestrated|generated|saved|wrote|ran|founded|organi[sz]ed|presented|published|"
    r"trained|prepared|produced|queried|partnered|collaborated|supported|conducted)\b",
    re.I)


def _canonicalize_essentials(ess: dict) -> dict:
    """The LLM sometimes returns fields under synonym keys ('institution' for
    'school', 'company' for 'org', 'start'/'end' for 'dates', 'location' for a
    personal 'address'). Map them to the canonical keys the gate/render use so
    key-variance never makes the tool re-ask for something the person already gave."""
    if not isinstance(ess, dict):
        return ess
    ident = ess.get("identity")
    if isinstance(ident, dict):
        for syn, canon in (("mobile", "phone"), ("tel", "phone"), ("telephone", "phone"),
                           ("e-mail", "email"), ("mail", "email")):
            if not str(ident.get(canon) or "").strip() and str(ident.get(syn) or "").strip():
                ident[canon] = ident[syn]
    for e in ess.get("education", []) or []:
        if not isinstance(e, dict):
            continue
        for syn, canon in (("institution", "school"), ("university", "school"),
                           ("college", "school"), ("school_name", "school"),
                           ("graduated", "date"), ("grad_date", "date"), ("graduation", "date"),
                           ("program", "degree"), ("qualification", "degree")):
            if not str(e.get(canon) or "").strip() and str(e.get(syn) or "").strip():
                e[canon] = e[syn]
    for j in ess.get("experience", []) or []:
        if not isinstance(j, dict):
            continue
        for syn, canon in (("company", "org"), ("employer", "org"), ("organization", "org"),
                           ("organisation", "org"), ("role", "title"), ("position", "title"),
                           ("job_title", "title")):
            if not str(j.get(canon) or "").strip() and str(j.get(syn) or "").strip():
                j[canon] = j[syn]
        if not str(j.get("dates") or "").strip():
            start, end = str(j.get("start") or "").strip(), str(j.get("end") or "").strip()
            if start:
                j["dates"] = f"{start} - {end}" if end else start
    return ess


def _normalize_identity(ident: dict) -> dict:
    """The extractor (esp. the real model) may put the person's location under
    'city' or 'location'; the gate and both renderers use 'address'. Copy it over
    so a typed address actually satisfies the gate and shows on the CV."""
    if isinstance(ident, dict) and not str(ident.get("address") or "").strip():
        for alt in ("city", "location", "town"):
            if str(ident.get(alt) or "").strip():
                ident["address"] = ident[alt]
                break
    # A link field holding a resume's anchor TEXT ("In", "GitHub") is not a link: an older
    # import stored those, and the letterhead turned them into dead links. Blank them so the
    # gate asks for (or the next upload fills) the real address.
    from intake.links import clean_identity_links
    clean_identity_links(ident)
    return ident


def _fill_project_locations(education: list, experience: list, projects: list):
    """A project whose org is a school/company the person already listed shares
    that place's location (a capstone 'at DePaul' is in Chicago). Fill it in so the
    gate doesn't ask for a location that's already on the CV under another section."""
    loc: dict = {}
    for j in experience or []:
        n = str(j.get("org") or "").strip().lower()
        if n and str(j.get("location") or "").strip():
            loc.setdefault(n, j["location"])
    for d in education or []:
        n = str(d.get("school") or "").strip().lower()
        if n and str(d.get("location") or "").strip():
            loc.setdefault(n, d["location"])
    for p in projects or []:
        if not str(p.get("location") or "").strip():
            hit = loc.get(str(p.get("org") or "").strip().lower())
            if hit:
                p["location"] = hit


def _merge_turns(*sequences) -> list[dict]:
    """Union of turn lists in order, de-duplicated by (role, content), so the
    SQLite-saved history and the diary combine without repeats."""
    seen, out = set(), []
    for seq in sequences:
        for t in seq or []:
            key = (t.get("role", ""), t.get("content", ""))
            if key not in seen:
                seen.add(key)
                out.append({"role": t.get("role", "user"), "content": t.get("content", "")})
    return out


def classify_document(text: str, filename: str = "") -> str:
    """Read an uploaded document and decide what it IS, a transcript, a certificate,
    or a CV/résumé, so ONE upload button can route it correctly (the person should
    never have to tell us). Content-first, with the filename as a strong hint."""
    fn = (filename or "").lower()
    low = (text or "").lower()
    head = low[:600]
    course_codes = len(re.findall(r"\b[A-Z]{2,4}\s?\d{3,4}\b", text or ""))
    tr_cues = sum(w in low for w in ("transcript", "gpa", "semester", "cumulative",
                                     "registrar", "credit hours", "grade point", "quarter units"))
    if re.search(r"transcript|tsrpt|tscript|acad(?:emic)?[_\- ]?record", fn):
        return "transcript"
    if "transcript" in head or (course_codes >= 4 and tr_cues >= 2):
        return "transcript"
    if ((re.search(r"cert(?:ificate|ification|ified)|credential", fn)
         or re.search(r"this (?:is to )?certif|certificate of|certificate in|has (?:successfully )?"
                      r"completed|awarded to|is hereby", head))
            and course_codes < 3 and tr_cues < 2):
        return "certificate"
    return "cv"


def _certificate_name(text: str, filename: str = "") -> str:
    """Pull a plausible certification name from a certificate's text (best effort), anchored near the credential keyword so it doesn't grab the whole sentence."""
    t = re.sub(r"\s+", " ", text or "")
    for p in (r"((?:[A-Z][\w&/.\-]*\s+){0,3}Certified(?:\s+[A-Z][\w&/.\-]*){0,4})",
              r"([A-Z][\w &/.\-]{2,40}?\s+Certification\b)",
              r"(Certificate\s+(?:in|of)\s+[A-Z][\w &/.\-]{2,40})"):
        m = re.search(p, t)
        if m:
            name = m.group(1).strip(" .,")
            if 4 < len(name) < 60:
                return name
    return ""


def _locked(fn):
    """Run a session-changing method under the session's lock (WebIntake.lock), so the chat, a
    card's click, an upload, the page's own edits and a passed quiz on another request thread
    never change the session at the same time."""
    @functools.wraps(fn)
    def run(self, *a, **kw):
        with self.lock:
            return fn(self, *a, **kw)
    run._session_locked = True
    return run


# Which version a build makes (ui/versions.py): the Orb's own build, its follow-ups (the job's
# terms, a page fill) that finish it, a template switch; anything else changes the page for the
# person ("Your edits": a project added or swapped, a keyword, a cut put back).
_VERSION_KIND = {"draft": "orb", "keywords": "orb_more", "fill": "orb_more", "template": "template"}


def _builds(kind: str):
    """One build or rebuild of the page, told in the chat (Claude and ChatGPT show their work in
    the conversation, the document beside it). Opens the live activity run (ui/activity.py) the
    chat polls while the request runs; when the page was rebuilt and kept, ONE agent turn goes
    into the history at the point the build started, carrying the steps and what changed
    (WebIntake._record_build), and the returned state carries it as ``build``. A build inside a
    build (draft from the build button) is one turn."""
    def deco(fn):
        @functools.wraps(fn)
        def run(self, *a, **kw):
            if self._bt is not None:
                return fn(self, *a, **kw)
            bt = {"kind": kind, "h0": len(self.history), "v0": self._pdf_v, "args": a}
            self._bt = bt
            try:
                with self._build_feed() as r:
                    out = fn(self, *a, **kw)
            finally:
                self._bt = None
            if self._pdf_v != bt["v0"] and self.assembled is not None:
                # A new page was kept: it is a version of this resume (ui/versions.py).
                self._note_version(_VERSION_KIND.get(kind, "edit"))
            rec = self._record_build(bt, r, out)
            if rec is not None:
                if isinstance(out, dict) and "phase" in out:
                    out["build"] = rec
                    # The lines said before the build started ("Building your resume now")
                    # stay above its message; the rest follow it.
                    out["build_at"] = int(bt.get("lead") or 0)
                else:                       # a helper's result: the next state carries it
                    self._pending_build = rec
            return out
        return run
    return deco


def page_roles(experience) -> list[dict]:
    """Every role on the page, one per line: {org, title, dates, location}. An employer entry
    holds its titles and dates under ``roles`` (one or more); a flat entry holds them itself."""
    out = []
    for e in experience or []:
        if not isinstance(e, dict):
            continue
        org = str(e.get("org") or e.get("company") or "").strip()
        roles = e["roles"] if isinstance(e.get("roles"), list) and e["roles"] else [e]
        for r in roles:
            if not isinstance(r, dict):
                continue
            out.append({"org": org, "title": str(r.get("title") or "").strip(),
                        "dates": str(r.get("dates") or r.get("date") or e.get("dates") or "").strip(),
                        "location": str(r.get("location") or e.get("location") or "").strip()})
    return out


def _one_voice(fn):
    """One chat turn, said in ONE message written by the AI (Kofi, 2026-11-10). The code inside
    the turn decides what happens and what must be said, and says it as before: a fixed line, or
    a model reply. Each fixed line is a brief item (WebIntake._fact) with its facts. When the turn
    ends, WebIntake._speak turns everything said in it into one message: kept as is when it is a
    single model reply already, else written by the narrator (agent/narrate.py) from the brief
    and the chat, else (the call failed) the lines joined. The history then holds that one
    message, with the turn's cards on it, after the build's summary row. A turn inside a turn
    (a build from an upload) is one turn."""
    @functools.wraps(fn)
    def run(self, *a, **kw):
        if self._turn is not None:
            return fn(self, *a, **kw)
        turn = {"h0": len(self.history), "v0": self._pdf_v, "sig": self._material_sig(),
                "items": {}, "model": set(), "message": ""}
        self._turn = turn
        try:
            out = fn(self, *a, **kw)
        finally:
            self._turn = None
        with self.lock:
            return self._speak(turn, out)
    return run


def _drop_said_terms(terms: list[str]) -> list[str]:
    """(2026-12-20) A skills pool says each skill once: a term every word of which another term
    in the pool already carries goes ("CRM" beside "CRM requirements", "LLM" beside "LLMs",
    "Forecasting" beside "forecasting models"). Plural and case do not count as a difference."""
    def words(t: str) -> list[str]:
        return [w[:-1] if len(w) > 3 and w.endswith("s") else w
                for w in re.findall(r"[a-z0-9+#]+", str(t).lower())]
    keyed = [(t, words(t)) for t in terms]
    out = []
    for i, (t, ws) in enumerate(keyed):
        if ws and any(j != i and len(ow) >= len(ws) and set(ws) <= set(ow) and (len(ow) > len(ws) or j < i)
                      for j, (_o, ow) in enumerate(keyed)):
            continue
        out.append(t)
    return out


class WebIntake:
    # The body sections the page renders: the template's own (its manifest), plus Interests
    # whenever the person gave them and the template has no Interests section of its own. Kofi
    # answered the hobbies question and a D365 build in the Software Engineer template (no
    # Interests section) printed none of it (2026-11-10): what the person gives always prints.
    # It goes last, as "Additional Information", and renders nothing while they have none.
    @property
    def sections(self) -> list:
        secs = list(getattr(self, "_template_sections", None) or [])
        if secs and "interests" not in secs and self._has_interests():
            secs.append("interests")
        return secs

    @sections.setter
    def sections(self, value) -> None:
        self._template_sections = list(value or [])

    # The section headings the page prints: the template's own (its manifest), with the person's
    # own renames on top (``heading_overrides``, typed over the heading on the page, kept with this
    # resume). An empty rename gives the template's heading back.
    @property
    def headings(self) -> dict:
        own = getattr(self, "heading_overrides", None) or {}
        return {**dict(getattr(self, "_template_headings", None) or {}),
                **{k: v for k, v in own.items() if str(v or "").strip()}}

    @headings.setter
    def headings(self, value) -> None:
        self._template_headings = dict(value or {})

    def _has_interests(self) -> bool:
        return self._section_filled("interests", getattr(self, "profile", None) or {},
                                    getattr(self, "essentials", None) or {},
                                    getattr(self, "saved_profile", None) or {})

    def __init__(self, jd_text, template_source, llm, memory, records, workdir,
                 profile_name="default", jobname="cv", palace_dir=None,
                 template_name=None):
        # The posting is cleaned of what a person cannot see (llm/textguard.py) before any model
        # or the keyword list reads it: hidden instructions, zero-width and bidi characters. The
        # finding is said once, in the first state the chat shows.
        from llm import textguard
        _guard = textguard.clean(jd_text or "")
        self.jd = _guard.text
        self.posting_findings = _guard.summary()
        self._ats_told = None
        self.template = template_source
        # The selected template's interview config, slot schema + question bank the
        # LLM draws on to converse naturally (one template today; future picker passes
        # the name). Product config, kept out of the person's diary.
        from intake.template_manifest import (headings, identity_fields, load_manifest,
                                               required_sections, sections)
        self.manifest = load_manifest(template_name)
        self.template_name = template_name
        self.identity_fields = identity_fields(self.manifest)
        # The selected template drives the CV's shape AND the questions: `sections` is the
        # body render order; `required_fill` is what the person MUST provide (or decline)
        # before we can build to this template's standard (e.g. extracurricular+interests
        # for shetty; nothing extra for the summary-first template).
        self.sections = sections(self.manifest)
        self.headings = headings(self.manifest)
        self.heading_overrides: dict = {}
        self.required_fill = required_sections(self.manifest)
        self.llm = llm
        self.memory = memory
        self.records = records
        self.workdir = Path(workdir)
        self.workdir.mkdir(parents=True, exist_ok=True)
        self.profile_name = profile_name
        self.jobname = jobname
        self.role, self.company = _jd_label(jd_text)

        # The chat diary (intake/diary.py): every turn kept verbatim, keyword recall. Defaults
        # under the workdir so tests stay isolated; the app passes a stable shared dir.
        self.palace = Diary(palace_dir or (self.workdir / "palace"), person=profile_name)
        self._last_user_ref = ""          # diary line of the person's latest turn (a fact's source_ref)

        self.essentials = {"identity": {}, "education": [], "experience": []}
        self.history: list[dict] = []      # this session's turns
        self.prior_history: list[dict] = []  # earlier sessions (kept, not replayed)
        self.recalled: list[dict] = []     # diary lines recalled for this JD (filled on start)
        self.cv_selection: dict = {}       # P1: recall->decide reasoning for this build (surfaced)
        self.last_missing: list[str] = []  # outstanding gate fields from the last ask
        self.last_declined: list[str] = []  # declines already acknowledged (don't re-ack)
        self.profile = self._empty()
        self.assembled = None
        self.stage = "chatting"            # chatting | review | done
        self.returning = False
        self.saved_profile = {}
        # The files the person uploaded in THIS session and what was read from them, so the
        # chat answers "did you see my projects?" from what it really parsed (never "I can't
        # read files"). And a hook the app sets to report its GitHub connection:
        # () -> {"connected": bool, "login": str}. None in tests and bare sessions.
        self.uploads: list[dict] = []
        self.github_status = None
        # The stored GitHub token, () -> str, set by the app beside github_status. Only the
        # agent's list_repos callable holds it (ui/github_repos.py); it is never shown or logged.
        self.github_token = None
        # The repo ranking (ui/repo_rank.py): at most three model calls a session, cached by job,
        # repositories and resume projects. And the single-use tokens a repo_fit card's button
        # spends (POST /api/session/action); only the person's click uses one, never a tool.
        self.rank_state: dict = {"count": 0, "cache": {}}
        self.action_tokens: dict = {}
        # (2026-12-16, "Add to your resume") the questions Maud asked at the end of a build (the
        # job's skills only the person can claim, the projects offer), as ONE state for this
        # resume: the resume page's panel, Maud's bubble, the Apply check and the chat all read it,
        # so an answer given in any one of them answers it everywhere (asks_dict, asks_act).
        self.asks: dict = {}
        # The app's hooks for project ideas aimed at THIS job (() -> ui/app._ideas_for's body) and
        # for starting an AI build from a chat card ((idea, for_resume) -> the project), set by
        # ui/app._session(). None in tests and bare sessions.
        self.ideas_for = None
        self.start_build = None
        # One person's resume is changed from more than one request thread: the chat, a card's
        # click, and a passed quiz on the Projects page (which adds the project here). Every
        # change to this session runs under this lock; an RLock, so a change that calls
        # another (a click that rebuilds) does not wait on itself.
        self.lock = threading.RLock()
        self._connect_due = False          # a reply said GitHub is not connected (_reply_with_connect)
        self._project_offered = False      # the one proactive projects offer (_project_offer)
        # The job the Skills block was last selected for (_jd_key); None until a build makes it
        # (the block the person gave for this job is this job's). A rebuild of a page whose block
        # was selected for another job, or never per job ("", a session saved before 2026-11-11,
        # ui/builder_sessions.restore), selects it again first (_refresh_for_job).
        self._skills_job = None
        # (2026-12-23) The last fresh build's read of the Skills candidates (tailoring/assembler
        # ``_sort_skills``): the skills inferred from the person's roles (the first to make room
        # when they add one) and the work topics kept off Skills.
        self._skill_inferred: list = []
        self._skill_topics: list = []
        # A session restored from before the outside-work merge reads its history once for an
        # answer the page lost (ui/builder_sessions.restore sets this False for such a session).
        self._outside_work_checked = True
        self.last_cover_letter = ""        # most recent drafted cover letter (bundled on accept)
        self.last_screening = []           # most recent drafted screening Q/A (bundled on accept)
        self.source_job = {}               # {url, source, source_id} when started from a sourced job
        # The tracker job this resume chat belongs to (sourcing/board.py): the sourced job's id, or
        # the "pasted:<id>" row made for a pasted description (ui/app._attach_session_job).
        self.job_id = ""
        self.keyword_actions: list[dict] = []   # "Add this keyword" edits on this page, undo one by one
        # The person's choices (applicant brain, Phase 5): this resume's own switches ("Show on
        # this resume", "Swap for ..."), the one line that asks once whether to keep a change for
        # similar jobs, the overlapping-roles question, and choices read in chat waiting for Save.
        self.session_choices: dict = {}          # item id -> "show" | "hide", this resume only
        self.choice_ask: dict | None = None
        self._choice_asked = False
        self.overlap_ask: dict | None = None
        self.rule_proposals: list[dict] = []
        self._new_proposals: list[dict] = []
        self._born_rules: set = set()            # choices saved from this resume (it used them)
        self._labels: dict | None = None
        self._keyword_previews: dict = {}        # term -> the last validated preview, for apply
        # What the one-page fit cut that the person put back (assembler.trim_id): never cut
        # again on this resume; the next thing goes instead (assembler._shrink_once).
        self.kept_trims: set = set()
        # Lines the person took off this page (the workspace's Hide): {key, section, org, title,
        # text, index}. Their words stay in the profile; only this page leaves them out.
        self.hidden_lines: list[dict] = []
        # The base resume "What changed" is measured against (tailoring/changes.py): the saved
        # profile a tailored build started from. None for a page drafted from the chat.
        self._change_base: dict | None = None
        self._last_reverted: list = []           # rewrites the fact gate kept in the person's words
        # Bullets the recency fill WROTE from a role's own material on the last fresh build
        # (assembler.AssembleResult.written), kept while they are on the page unedited, so
        # "What changed" lists them for the person to check.
        self._written: list = []
        # The person's own fact edits in this chat (a title, employer, date, school ... they
        # typed, uploaded, or chose), laid over their saved profile until it is saved
        # (tailoring/facts.py, _fact_anchor). Nothing else may change a fact on the page.
        self._fact_edits: list = []
        # This resume's versions (ui/versions.py, the workspace's Versions tab): snapshots of the
        # page, newest last, and the one on the page now. "Keep mine" on a better project hides
        # that suggestion's card for this resume.
        self._versions: list = []
        self._version_cur = ""
        self._better_kept: list = []
        # (2026-12-23) The knowledge base (tailoring/knowledge.py): bullets the person typed on
        # this page (theirs, kept with source "you"), and what the knowledge base offers this job.
        self._typed_bullets: list = []
        self._kb_cache = None

        saved = memory.load(profile_name)
        if saved:
            self.saved_profile = saved.get("profile") or {}
            # (Phase 6) The resume material assembled from memory: the person's own contact
            # details and the dates the brain holds, laid over the saved material
            # (applicant/profile.py). No model call; nothing invented.
            try:
                from applicant.profile import assemble
                self.saved_profile = assemble(self.saved_profile, self._brain())
            except Exception:      # noqa: BLE001 - the saved material always stands on its own
                pass
            # An older import stored a resume's anchor text ("In", "GitHub") as the links;
            # never carry those to the letterhead as dead links.
            from intake.links import clean_identity_links
            if isinstance(self.saved_profile.get("identity"), dict):
                clean_identity_links(self.saved_profile["identity"])
            # (2026-12-23, Kofi) The saved profile is the person's BASE: each role's bullets are
            # their own (what they gave: their resume, the intake, their Profile edits), never
            # the wording the last job's resume used. Saving a page used to write its tailored
            # bullets back, so a JPMorgan build's "trading activity" sat in the BlackOrigin
            # bullets and came out on a hospital resume. What each resume wrote lives in the
            # knowledge base instead (tailoring/knowledge.py), offered where a job relates.
            try:
                from tailoring.knowledge import base_profile
                self.saved_profile = base_profile(self.saved_profile, saved.get("essentials") or {})
            except Exception:      # noqa: BLE001 - the saved material always stands on its own
                pass
            # Seed the built profile FROM the saved one, so the first autosave of a returning
            # session writes the real profile back instead of clobbering the durable saved
            # profile (bullets, projects, extracurricular, skills) with the empty skeleton a
            # session starts with, the returning-user data-loss bug (§4b).
            if self.saved_profile.get("experience") or \
                    (self.saved_profile.get("identity") or {}).get("name"):
                self.profile = normalize_profile(self.saved_profile)
            ess = _essentials_from(saved.get("essentials") or {}, self.saved_profile)
            if ess["identity"].get("name") or ess["experience"] or ess["education"]:
                self.returning = True
                self.essentials = ess
                self.prior_history = list(saved.get("history", []))

        # Reload every turn ever recorded for this person from the diary, so a
        # restart mid-conversation loses nothing and no entry point forgets, the
        # transcript is the source of truth even when Accept never happened.
        self.prior_history = _merge_turns(self.prior_history, self.palace.load_history())

    # ------------------------------------------------------------------ helpers
    def _append(self, role: str, content: str):
        """Record one turn in the session AND persist it verbatim to the diary,
        as it happens, the fix for 'nothing persisted until Accept'. Inside a turn the app's own
        lines wait: the turn's one message reaches the diary when it is said (_speak)."""
        self.history.append({"role": role, "content": content})
        if role == "agent" and self._turn is not None:
            return
        try:
            ref = self.palace.remember_turn(role, content)
            if role == "user" and ref:
                self._last_user_ref = ref
        except Exception:
            pass

    def _persist(self):
        """Autosave the structured profile/essentials to the SQLite store on every
        turn, so a returning user is recognized even if they never clicked
        Accept & Save. (The diary holds the verbatim copy in parallel.)

        The facts written are the person's own (``_guard_facts``): a chat reopened days later
        still holds the job title it started with, and saving that copy put an old title back
        over the one the person had saved since (2026-11-24)."""
        self._guard_facts(where="save")
        try:
            self.memory.save(self.profile_name, self._profile_for_store(), self.essentials,
                             self.prior_history + self.history)
            self._fact_edits = []          # saved: the stored profile holds them now
        except Exception:
            pass
        self._kb_record()
        self._brain_contact()

    # ------------------------------------------------------------- knowledge base
    def _kb_base(self) -> dict:
        """The person's base material now: the saved profile with each role's own bullets from
        this chat's essentials (tailoring/knowledge.base_profile)."""
        from tailoring.knowledge import base_profile
        return base_profile(self.saved_profile or {}, self.essentials or {})

    def _kb_record(self) -> None:
        """Add what this resume carries beyond the person's base material to the knowledge base:
        its tailored bullets per role and its Skills terms the base does not hold, tagged with
        this job. A repeat of a kept item is not added twice (intake/memory.kb_add)."""
        add = getattr(self.memory, "kb_add", None)
        a = self.assembled
        if not callable(add) or a is None or not str(self.jd or "").strip():
            return
        try:
            from tailoring.knowledge import collect
            page = getattr(a, "profile_used", None) or {}
            if not page.get("experience"):
                return
            role = str(getattr(self, "role", "") or "")
            company = str(getattr(self, "company", "") or "")
            job = (" at ".join(x for x in (role, company) if x)
                   or str(self.jd).strip().splitlines()[0][:80])
            items = collect(page, self._kb_base(), self.jd, job=job,
                            own_skills=self._own_skill_terms(), typed=self._typed_bullets)
            add(self.profile_name, items)
        except Exception:      # noqa: BLE001 - the knowledge base never breaks a save
            pass

    def _kb_seed(self) -> None:
        """A person with resumes built before the knowledge base existed: those pages fill it,
        once (intake/memory.past_pages). Nothing to do once it holds anything."""
        items_of = getattr(self.memory, "kb_items", None)
        pages = getattr(self.memory, "past_pages", None)
        if not callable(items_of) or not callable(pages) or items_of(self.profile_name):
            return
        from tailoring.knowledge import collect
        base = self._kb_base()
        past = pages()
        # a page built from an earlier page's wording carries that job's words too
        jds = [pg["jd"] for pg in past]
        for pg in past:
            job = " at ".join(x for x in (pg.get("role"), pg.get("company")) if x)
            self.memory.kb_add(self.profile_name, collect(pg["profile"], base, pg["jd"], job=job,
                                                          job_texts=jds))

    def _kb_pick(self) -> dict:
        """What the knowledge base offers this job (tailoring/knowledge.pick), worked out once
        per job: {"bullets": {employer: [...]}, "skills": [...], "used", "left_out"}."""
        key = self._jd_key()
        c = getattr(self, "_kb_cache", None)
        if c and c[0] == key:
            return c[1]
        out: dict = {"bullets": {}, "skills": [], "used": [], "left_out": []}
        items_of = getattr(self.memory, "kb_items", None)
        if callable(items_of) and str(self.jd or "").strip():
            try:
                from tailoring.knowledge import pick
                self._kb_seed()
                out = pick(items_of(self.profile_name), self.jd, self._kb_base(),
                           extra_text=self._skill_source_text(page=False))
            except Exception:      # noqa: BLE001 - a build never waits on the knowledge base
                pass
        self._kb_cache = (key, out)
        return out

    def _own_skill_terms(self) -> set:
        """Every skill the PERSON has given (lower case): their saved profile's Skills, their stated
        skills (typed, answered, or added from a job's keyword with their own click), their
        certifications and their own skill facts. A term the app put on a page by itself (a job's
        inferred or supported term, a drafted line) is not in it."""
        from tailoring.linefit import split_terms
        own: set = set()
        stored = {}
        try:
            stored = (self.memory.load(self.profile_name) or {}).get("profile") or {}
        except Exception:      # noqa: BLE001
            stored = {}
        for prof in (getattr(self, "saved_profile", None) or {}, stored):
            sk = prof.get("skills") if isinstance(prof, dict) else None
            if isinstance(sk, dict):
                for v in sk.values():
                    own |= {t.strip().lower() for t in split_terms(v) if t.strip()}
            elif isinstance(sk, list):
                own |= {str(t).strip().lower() for t in sk}
        e = self.essentials or {}
        for k in ("skills_input", "skills_left_off", "certifications"):
            own |= {str(t).strip().lower() for t in e.get(k) or [] if str(t).strip()}
        own |= {str(a.get("term") or "").strip().lower() for a in getattr(self, "keyword_actions", None) or []
                if a.get("kind") == "skill"}
        try:
            own |= {str(t).strip().lower() for t in self._brain_skills()}
        except Exception:      # noqa: BLE001
            pass
        return own

    def _profile_for_store(self) -> dict:
        """The profile as it goes to the saved store: this page's profile, with its Skills lines
        holding only the person's own skills (2026-12-17, owner decision). A job's term the app
        placed on this resume by itself (``inferred_terms``, the job-terms pass, a drafted Skills
        line) stays on this resume and never joins the main profile; a term the person added
        (a keyword chip, a typed skill, a "yes" to "have you used X") does."""
        import copy as _copy
        from tailoring.linefit import split_terms
        prof = _copy.deepcopy(self.profile or {})
        # (2026-12-23) Each role keeps the person's own bullets; the page's tailored wording is
        # this resume's (and the knowledge base's), never the base the next job starts from.
        try:
            from tailoring.knowledge import base_profile
            prof = base_profile(prof, self.essentials or {})
        except Exception:      # noqa: BLE001
            pass
        sk = prof.get("skills")
        if not isinstance(sk, dict) or not sk:
            return prof
        own = self._own_skill_terms()
        # a term the person's own words show (their resume, their answers) is theirs too, unless the
        # app only inferred it for this job
        inferred = {str(i.get("term") or "").strip().lower() for i in getattr(self, "inferred_terms", None) or []
                    if isinstance(i, dict)}
        try:
            from tailoring.keywords import term_present
            # the person's own material only: a term only this page's tailored bullets show is
            # this resume's (the knowledge base keeps it), never a skill of theirs on file
            genuine = self._genuine_text(page=False)
        except Exception:      # noqa: BLE001
            genuine, term_present = "", None

        def mine(t: str) -> bool:
            low = t.strip().lower()
            if low in own:
                return True
            if low in inferred or not genuine or term_present is None:
                return False
            try:
                return bool(term_present(t, genuine))
            except Exception:      # noqa: BLE001
                return False
        out = {}
        for label, line in sk.items():
            keep = [t for t in split_terms(line) if mine(t)]
            if keep:
                out[label] = ", ".join(keep)
        prof["skills"] = out
        return prof

    # ------------------------------------------------------------------ facts
    def _fact_anchor(self) -> dict:
        """The person's own value for every job title, employer, date, location, school, degree
        and project name (tailoring/facts.py): their saved profile as it is in the store NOW
        (never the copy this chat loaded, which an edit elsewhere may have overtaken), the
        entries only this chat knows (its essentials), then their explicit edits in this chat."""
        import copy as _copy
        from tailoring import facts as _F
        saved = {}
        try:
            saved = (self.memory.load(self.profile_name) or {}).get("profile") or {}
        except Exception:      # noqa: BLE001 - the copy this chat holds stands in
            saved = {}
        if not saved:
            saved = self.saved_profile or {}
        try:
            anchor = normalize_profile(_copy.deepcopy(saved)) if saved else {}
        except Exception:      # noqa: BLE001
            anchor = {}
        for k in ("experience", "education", "projects"):
            anchor.setdefault(k, [])
        try:
            _F.add_missing(anchor, _copy.deepcopy(self.essentials or {}))
            _F.apply_edits(anchor, self._fact_edits)
        except Exception:      # noqa: BLE001 - the saved facts alone still guard the page
            pass
        return anchor

    def _guard_facts(self, where: str = "") -> list:
        """Put the person's own facts back on this chat's profile and essentials (in place)."""
        from tailoring.facts import restore_facts
        try:
            anchor = self._fact_anchor()
            fixed = restore_facts(self.profile or {}, anchor, where=where)
            fixed += restore_facts(self.essentials or {}, anchor, where=where)
            return fixed
        except Exception:      # noqa: BLE001 - a guard never breaks the chat
            return []

    def _fact_mark(self):
        """A snapshot of the profile's facts, before an explicit edit (``_note_fact_edits``)."""
        from tailoring.facts import snapshot
        return snapshot(self.profile or {})

    def _note_fact_edits(self, mark) -> None:
        """The facts the person just changed on the page themselves (edit, date picker, title
        choice) become theirs: recorded so the guard keeps them, and saved with the profile."""
        from tailoring.facts import diff, snapshot
        try:
            self._fact_edits += diff(mark, snapshot(self.profile or {}))
        except Exception:      # noqa: BLE001
            pass

    def _keep_fact_words(self, before: dict, message: str = "") -> None:
        """After a model re-emitted the essentials (extract_intake, absorb_enrichment): a fact it
        changed is the person's only when they typed the new value in ``message`` (their message,
        or the text of the resume they uploaded) or an earlier turn of this chat; anything else
        goes back to what it was. A model that writes "AI Senior Data Manager" for "Senior AI
        Data Manager" changed a fact the person never asked to change."""
        from tailoring import facts as _F
        # What the person typed in this chat: the message, and their earlier turns (a model may
        # correct its own earlier reading of a title the person gave two messages ago).
        said = " \n ".join([str(t.get("content") or "") for t in (self.history or [])
                            if t.get("role") == "user"] + [message or ""])
        try:
            for ch in _F.changes(before, self.essentials or {}):
                if ch["new"] and _F.typed(ch["new"], said):
                    self._fact_edits.append({"section": ch["section"], "before": ch["before"],
                                             "field": ch["field"], "value": ch["new"]})
                else:
                    ch["unit"].set(ch["field"], ch["old"])
                    _log.warning("resume fact kept: the model changed %s %r to %r unasked",
                                 ch["field"], ch["old"], ch["new"])
        except Exception:      # noqa: BLE001
            pass

    def _brain(self):
        """(Phase 3) The applicant brain beside this session's memory file, for the person's own
        profile only ("default": never a variant or a batch's scratch copy). None when there is
        no brain there (a test's bare memory) or it is off."""
        if self.profile_name != "default":
            return None
        p = str(getattr(self.memory, "db_path", "") or "")
        if not p or p == ":memory:":
            return None
        d = Path(p).parent
        if not (d / "applicant.db").exists():
            return None
        try:
            from applicant import migrate as _bm
            return _bm.ensure(d)
        except Exception:      # noqa: BLE001 - the brain never breaks the chat
            return None

    def _brain_material(self) -> list:
        """The person's own material for the fact gate (tailoring/fact_gate.py), beyond the page
        being built: the Phase 6 profile assembled from memory (applicant/profile.py, already in
        self.saved_profile) and the brain's active facts as plain strings, so a rewrite may name
        what the person told the brain even when the resume material does not say it.
        Self-identification (EEO) answers are never read. Local only; never sent anywhere."""
        out: list = [self.saved_profile] if self.saved_profile else []
        st = self._brain()
        if st is None:
            return out
        try:
            from applicant import keys as _K
            from applicant.store import ACTIVE
            out += [" ".join(str(r[k] or "") for k in ("subject", "value"))
                    for r in st.facts(store="", status=ACTIVE)
                    if _K.sensitivity(r["key"]) != _K.EEO]
        except Exception:      # noqa: BLE001 - the gate works from the profile alone
            pass
        return out

    def _brain_contact(self):
        """(Phase 3) The contact details the person gave the builder are facts: their own words
        in answer to the builder's question (source "you"), with the diary line as the ref. An
        unchanged value writes nothing."""
        st = self._brain()
        if st is None:
            return
        try:
            from applicant import facts as _F
            ident = dict(self.essentials.get("identity") or {})
            _F.write_contact(st, ident, source="you", source_ref=self._last_user_ref or "builder")
        except Exception:      # noqa: BLE001
            pass

    # ------------------------------------------------------------------ P1 memory
    @staticmethod
    def _is_meaningful_turn(message: str) -> bool:
        """Worth distilling: real prose, not a one-word command or a bare 'yes'/'ok'."""
        m = (message or "").strip()
        return len(m) >= 15 and len(m.split()) >= 3

    _FREEFORM = re.compile(
        r"\b(do ?n['’]?t mention|do not mention|leave (?:off|out)|please omit|"
        r"targeting|i care about|i'?m interested in|interested in|i prefer|i'?d prefer|"
        r"focus(?:ed|ing)? on|needs? (?:visa )?sponsorship|require[sd]? sponsorship|"
        r"gap was|took time off|career break|caregiving|sabbatical|maternity|"
        r"what do you (?:remember|know|think)|do you remember|who am i|my goal|my goals)\b",
        re.I)

    def _wants_freeform_chat(self, message: str) -> bool:
        """A turn that states context / goals / preferences rather than answering the gate or
        asking to build. These get a conversational reply (and are remembered), instead of being
        funneled into a CV field question. Deliberately conservative so it never hijacks a normal
        CV-building answer ('my name is…', 'I worked at X 2019-2021', 'add these projects:…')."""
        return bool(self._FREEFORM.search(message or ""))

    def _distill_facts(self) -> list[dict]:
        """Distill NEW durable facts/preferences/constraints from the chat into the authoritative
        SQLite store (deduped, with provenance) and mirror genuinely-new ones into the diary so
        recall surfaces them too. The provenance names the diary line of the person's latest
        turn (``diary:default.jsonl:212``), which becomes the fact's ``source_ref`` in the
        applicant brain. Best-effort: never breaks the chat."""
        from datetime import date

        from agent.claims import carries_eeo
        new: list[dict] = []
        try:
            existing = self.memory.list_facts(self.profile_name, status=None)
            known = {f["key"] for f in existing}
            # (Phase 3) A turn that states a self-identification answer never reaches the model:
            # chat never sets one (docs/applicant-brain.md, section 9).
            turns = [t for t in self.prior_history + self.history
                     if not (t.get("role") == "user" and carries_eeo(t.get("content")))]
            result = self.llm.distill_memory(turns, sorted(known))
        except Exception:
            return new
        turn_no = len(self.prior_history) + len(self.history)
        self._propose_rules(result.get("rules") or [])
        for f in (result.get("facts") or []):
            prov = f"turn {turn_no} · {date.today().isoformat()}"
            if self._last_user_ref:
                prov += f" · {self._last_user_ref}"
            try:
                row = self.memory.upsert_fact(self.profile_name, f.get("type"), f.get("key"),
                                              f.get("value"), provenance=prov,
                                              confidence=f.get("confidence", 0.8))
            except Exception:
                continue
            if not row:
                continue
            new.append(row)
            if row["key"] not in known:      # mirror only genuinely-new facts, no diary spam
                try:
                    self.palace.remember_summary(f"[{row['type']}] {row['key']}: {row['value']}")
                except Exception:
                    pass
        if new:
            self._brain_sync_chat()
        return new

    def _brain_sync_chat(self):
        """(Phase 3) The chat's distilled facts land in the applicant brain at their own confidence
        (0.7 by default): a fact naming a form answer (salary, start date) waits there as a
        proposal for the person to confirm, a legal one as unconfirmed, a self-identification one
        is refused. Returns the brain (or None)."""
        st = self._brain()
        if st is None:
            return None
        try:
            from applicant import facts as _F
            _F.sync_chat(st, self.memory.list_facts(self.profile_name, status=None))
        except Exception:      # noqa: BLE001
            return None
        return st

    def _preferences(self) -> list:
        """The active preferences and constraints tailoring honors: from the applicant brain when
        it is on (kept equal to the chat's distilled facts first), else the memory store."""
        st = self._brain_sync_chat()
        if st is not None:
            try:
                from applicant import facts as _F
                return _F.notes(st)
            except Exception:  # noqa: BLE001
                pass
        return self.memory.active_preferences(self.profile_name)

    def _converse(self, message: str):
        """Handle a free-form turn conversationally with the real LLM, grounded in the full
        history + recalled memories + known facts. The turn is already appended and distilled;
        here we just reply and persist. Never enters the build funnel."""
        facts = self.memory.list_facts(self.profile_name, status="active")
        try:
            reply = str(self.llm.converse(self.jd, self.prior_history + self.history,
                                          self.recalled, facts,
                                          app_context=self._app_context()) or "").strip()
        except Exception:
            reply = ""
        self._connect_due = False
        reply = self._no_false_limits(reply, message)
        if self._connect_due:
            return self._reply_with_connect(reply)
        reply = self._model_said(reply) or self._fact("ack", "Noted, I'll remember that.")
        self._append("agent", reply)
        self._persist()
        return self._state([reply])

    def _reply_with_connect(self, reply: str):
        """A reply that says GitHub is not connected, with the Connect GitHub button under it
        (the button is the way; the chat never lists menu steps)."""
        from agent.resume_chat import connect_card
        self._connect_due = False
        card = connect_card()
        self._model_said(reply)
        self._append("agent", reply)
        self.history[-1]["card"] = card
        self._persist()
        return self._state([reply], cards=[card])

    # -- the resume chat agent (TAILOR_CHAT_AGENT, agent/resume_chat.py) --------------- #
    def _agent_on(self) -> bool:
        from agent.resume_chat import enabled
        return enabled() and callable(getattr(self.llm, "agent_turn", None))

    def _chat_reply(self, message: str):
        """A conversational turn: the agent when its flag is on, else today's _converse."""
        return self._agent_reply(message) if self._agent_on() else self._converse(message)

    def _github_view(self) -> dict:
        """The GitHub connection as the chat states it. It agrees with the token the repo
        lookup uses: a saved token is connected unless GitHub itself rejected it."""
        from ui.github_repos import login_from
        got = self._github()
        gh = got or {}
        has_token = bool(self._token())
        connected = bool(gh.get("connected")) or (has_token and gh.get("reason") != "token_rejected")
        ident = dict((self.profile or {}).get("identity") or {})
        ident.update({k: v for k, v in (self.essentials.get("identity") or {}).items() if v})
        return {"connected": connected, "login": str(gh.get("login") or ""),
                "resume_login": login_from(ident.get("github") or "")}

    def _token(self) -> str:
        try:
            return str(self.github_token() or "") if callable(self.github_token) else ""
        except Exception:      # noqa: BLE001 - no token reads as not connected
            return ""

    def _snapshot(self) -> dict:
        """The resume being built, compact, for the agent's resume_snapshot tool."""
        used = getattr(self.assembled, "profile_used", None) or self.profile or {}
        ident = dict(used.get("identity") or {})
        ident.update({k: v for k, v in (self.essentials.get("identity") or {}).items() if v})

        def label(e):
            return str(e.get("org") or e.get("title") or e.get("name") or "").strip()

        def first_bullet(e):
            for b in e.get("bullets") or []:
                t = b.get("text") if isinstance(b, dict) else b
                if str(t or "").strip():
                    return str(t).strip()[:180]
            return ""

        # Each role as the page prints it: an employer's titles and dates live under its
        # ``roles``, so reading only the entry's own title and dates told the agent "your roles
        # have no titles or dates" over a page that showed every one (Kofi, 2026-11-11).
        exp = page_roles(used.get("experience") or self.essentials.get("experience") or [])[:8]
        projs = [e for e in (used.get("projects") or []) if isinstance(e, dict) and label(e)]
        names = {label(e).lower() for e in projs}
        projs += [e for e in (self.essentials.get("projects") or [])
                  if isinstance(e, dict) and label(e) and label(e).lower() not in names]
        skills = used.get("skills") or {}
        if isinstance(skills, dict):
            skills = {str(k): str(v)[:200] for k, v in list(skills.items())[:8]}
        state = self._agent_state()
        return {
            **{k: state[k] for k in ("page", "job_terms_on_page", "job_terms_not_on_page",
                                     "keywords_the_person_added", "empty_sections") if k in state},
            "role": self.role, "company": self.company,
            "draft_built": self.assembled is not None,
            "name": str(ident.get("name") or ""),
            "links": {k: str(ident[k]) for k in ("github", "linkedin", "website", "portfolio")
                      if ident.get(k)},
            "experience": exp,
            "projects": [{"name": label(e), "link": str(e.get("link") or e.get("url") or ""),
                          "first_bullet": first_bullet(e),
                          **({"placeholder": True} if e.get("suggested") else {})}
                         for e in projs][:12],
            "skills": skills,
            "education": [{"school": str(e.get("school") or ""), "degree": str(e.get("degree") or "")}
                          for e in (used.get("education") or self.essentials.get("education") or [])
                          if isinstance(e, dict)][:4],
        }

    def _page_fill_pct(self) -> int | None:
        """The measured fill of the page in percent: 100 once it is full, None with no page."""
        a = self.assembled
        if a is None:
            return None
        fill = getattr(a, "fill_ratio", None)
        # The measured number, also above the short-page bar: "100%" over a page with white
        # space at the bottom was the agent's answer to "why is there so much space?".
        return min(100, round(fill * 100)) if fill else 100

    def _empty_sections(self, used: dict) -> list[str]:
        heads = self.headings if isinstance(self.headings, dict) else {}
        out = []
        for sec in self.sections or []:
            if sec in ("projects", "extracurricular", "interests", "certifications", "summary") \
                    and not self._section_filled(sec, used):
                out.append(str(heads.get(sec) or sec).replace("\\&", "&").replace("\\", "").strip())
        return out

    def _agent_state(self) -> dict:
        """What the page and the app hold right now, for the agent's system prompt every turn, so
        it never says a job term is missing when it is on the page (Kofi had ADDed X++ and Azure
        Data Factory and was told the gap was still open, 2026-11-10), and knows the page's
        measured fill and the connections."""
        st: dict = {"resume_built": self.assembled is not None}
        if self.assembled is not None:
            a = self.assembled
            try:
                cov = self.coverage_dict() or {}
            except Exception:      # noqa: BLE001
                cov = {}
            used = getattr(a, "profile_used", None) or self.profile or {}
            pct = self._page_fill_pct()
            st["page"] = {"one_page": bool(a.ok and a.compile is not None and a.compile.pages == 1),
                          "fill_percent": pct,
                          "short": bool(getattr(a, "underfull", False)) or (pct or 100) < 97}
            added = [k["term"] for k in self.keyword_actions if not k.get("inferred")]
            low = {t.lower() for t in added}
            st["job_terms_on_page"] = list(dict.fromkeys(
                list(cov.get("present") or []) + [t for t in added if self._term_on_page(t)]))
            st["job_terms_not_on_page"] = [t for t in (list(cov.get("missing_supported") or [])
                                                       + list(cov.get("missing") or []))
                                           if t.lower() not in low]
            st["keywords_the_person_added"] = added
            st["projects_on_page"] = [
                {"name": str(p.get("org") or p.get("title") or p.get("name") or "").strip(),
                 "github_link": "github.com/" in str(p.get("link") or p.get("url") or "").lower()}
                for p in (used.get("projects") or []) if isinstance(p, dict)
                and str(p.get("org") or p.get("title") or p.get("name") or "").strip()]
            st["empty_sections"] = self._empty_sections(used)
            # Every role exactly as the page prints it, so the agent never says a title or a date
            # is missing when the page shows it (Kofi, 2026-11-11).
            st["roles_on_page"] = page_roles(used.get("experience") or [])
            st["interests_on_page"] = str(used.get("interests") or "").strip()[:200]
        gh = self._github_view()
        st["github"] = {"connected": bool(gh.get("connected")), "login": gh.get("login") or "",
                        "username_on_resume": gh.get("resume_login") or ""}
        return st

    @_builds("fill")
    def _fill_page_now(self) -> dict:
        """The agent's fill_page tool, for "why is there so much white space?": act, never guess.
        Re-runs the page fit with the fill (tailoring/assembler.py: full-width lines, bullets
        written from the person's own material for a short page), keeps it only when it is
        still one clean page, and returns what changed and, when the page is still short, the
        real reasons and what real material would fill it."""
        import copy as _copy
        if self.assembled is None:
            return {"ok": False, "error": "There is no resume on the page yet."}
        before_pct = self._page_fill_pct()
        before = (self.assembled, _copy.deepcopy(self.profile), list(self._written), self._pdf_v)
        # The page's files, so a refit that is not kept leaves the PDF the person sees as it was.
        files = {}
        for ext in (".pdf", ".tex"):
            f = self.workdir / f"{self.jobname}{ext}"
            try:
                files[f] = f.read_bytes()
            except OSError:
                pass

        def roll_back():
            self.assembled, self.profile, self._written, self._pdf_v = before
            for f, data in files.items():
                try:
                    f.write_bytes(data)
                except OSError:
                    pass

        _activity.step("fill", "Filling the page", "from your own material")
        try:
            self._assemble(fit_lines=True)
        except Exception:      # noqa: BLE001 - the page stays as it was
            roll_back()
            return {"ok": False, "error": "The fill did not run just now. The page is unchanged."}
        a = self.assembled
        if not (a.ok and a.compile is not None and a.compile.pages == 1):
            roll_back()
            return {"ok": False, "changed": False, "fill_percent": before_pct,
                    "error": "Filling it would not fit one page, so the page is unchanged."}
        after_pct = self._page_fill_pct()
        if (after_pct or 0) <= (before_pct or 0) and not self._written:
            # No fuller: the page as it was stays (a refit that came out shorter was kept once,
            # 92% to 89%, 2026-11-10), and the tool says why it is still short.
            roll_back()
            a = self.assembled
            after_pct = before_pct
        self._persist()
        out = {"ok": True, "ran": True, "changed": after_pct != before_pct or bool(self._written),
               "fill_before_percent": before_pct, "fill_after_percent": after_pct,
               "bullets_written_from_their_material": [
                   {"where": str(w.get("label") or ""), "bullet": str(w.get("bullet") or w.get("text") or "")}
                   for w in self._written[:6] if isinstance(w, dict)],
               "cut_to_fit": len(getattr(a, "trims", None) or [])}
        if getattr(a, "underfull", False):
            used = getattr(a, "profile_used", None) or self.profile or {}
            why = [str(x) for x in (getattr(a, "bullet_notes", None) or []) if str(x).strip()]
            gaps = getattr(a, "line_gaps", None) or {}
            short = [str(x.get("label") or "") for x in gaps.get("short_skills") or [] if x.get("label")]
            if short:
                why.append("These skills lines stop short of the margin: " + ", ".join(short[:3]) + ".")
            empty = self._empty_sections(used)
            if empty:
                why.append("These sections are empty: " + ", ".join(empty) + ".")
            if not why:
                why.append("Every role and project already uses all the material on file.")
            out.update({"still_short": True, "why_still_short": why,
                        "real_material_that_would_fill_it": self._cheapest_gaps_first()[:3]})
        return out

    def _agent_ctx(self):
        from agent.resume_chat import AppContext
        from ui import github_repos
        return AppContext(
            state=self._agent_state, fill_page=self._fill_page_now,
            llm=self.llm, resume_snapshot=self._snapshot,
            upload_summary=lambda: (self.uploads[-1] if self.uploads else None),
            github_status=self._github_view,
            list_repos=lambda login: github_repos.list_repos(login, token=self._token()),
            history=lambda: self.prior_history + self.history,
            secrets=lambda: [t for t in (self._token(),) if t],
            rank_repos=self._rank_for_job, offer=self._offer,
            suggest_ideas=self._ideas if callable(self.ideas_for) else None,
            offer_build=self._offer_build if callable(self.start_build) else None,
            add_top=self._add_top,
            role=self.role or "", company=self.company or "")

    # -- repo ranking and adding (plan PRs 3 and 4) ------------------------------------- #
    def _resume_projects(self, github_too: bool = False) -> list[dict]:
        """The projects on this resume (the page, then the chat's own), each once. Placeholder
        suggestions are not the person's; projects added from GitHub are judged as repos."""
        from intake.links import same_title
        used = getattr(self.assembled, "profile_used", None) or self.profile or {}
        out: list[dict] = []
        for p in (used.get("projects") or []) + (self.essentials.get("projects") or []):
            if not isinstance(p, dict) or p.get("suggested"):
                continue
            if p.get("source") == "github" and not github_too:
                continue
            name = str(p.get("org") or p.get("title") or p.get("name") or "")
            if name and not any(same_title(name, str(q.get("org") or q.get("title") or q.get("name") or ""))
                                for q in out):
                out.append(p)
        return out

    def _on_resume(self, repo: dict) -> bool:
        from ui.repo_rank import same_project as same_title
        for p in self._resume_projects(github_too=True):
            name = str(p.get("org") or p.get("title") or p.get("name") or "")
            link = str(p.get("link") or p.get("url") or "").rstrip("/").lower()
            if (repo.get("full_name") and p.get("repo") == repo.get("full_name")) \
                    or (link and link == str(repo.get("url") or "").rstrip("/").lower()) \
                    or same_title(name, str(repo.get("name") or "")):
                return True
        return False

    def _rank_for_job(self, login: str, extra_projects=()) -> dict:
        """The person's repositories (and resume projects) judged for this job, through
        ui/repo_rank.rank with this session's cap and cache. Each repo says whether it is on the
        resume already. The token makes the GitHub calls and goes nowhere else.
        ``extra_projects``: the person's saved projects not on this resume yet, judged in the
        same call on the same scale (the template floor's auto-fill, _auto_fill_projects)."""
        from intake.links import same_title
        from ui import github_repos, repo_rank
        repos, err = [], ""
        if login:
            got = github_repos.list_repos(login, token=self._token())
            if got.get("ok"):
                repos = list(got.get("repos") or [])
                login = got.get("login") or login
            else:
                err = str(got.get("error") or "")
        projects = self._resume_projects()
        pname = lambda p: str(p.get("org") or p.get("title") or p.get("name") or "")
        for p in extra_projects or ():
            if isinstance(p, dict) and pname(p) and not any(same_title(pname(p), pname(q)) for q in projects):
                projects.append(p)
        if err and not projects:
            return {"ok": False, "error": err}
        out = repo_rank.rank(self.llm, self.jd, repos, projects, login=login, token=self._token(),
                             state=self.rank_state)
        out["repos"] = [{**r, "on_resume": self._on_resume(r)} for r in out.get("repos") or []]
        if err:
            out["github_error"] = err
        return out

    def _offer(self, repos: list) -> str:
        """A single-use action token for a card that offers these ranked repositories. The
        entries are built now, from what the card shows (checked bullets, real link, dates)."""
        import secrets as _secrets
        import time as _time
        from ui.repo_rank import entry_for
        entries = {r["key"]: entry_for(r) for r in repos or [] if isinstance(r, dict) and r.get("key")}
        if not entries:
            return ""
        tok = _secrets.token_urlsafe(18)
        self.action_tokens[tok] = {"kind": "add_projects", "entries": entries, "used": False,
                                   "at": _time.time()}
        for old in list(self.action_tokens)[:-20]:          # keep the last twenty cards
            self.action_tokens.pop(old, None)
        return tok

    def _ideas(self) -> dict:
        """Project ideas for this job, from the app (ui/app._session_ideas: this session's role
        and JD skills, the daily cap, the cache)."""
        return dict(self.ideas_for() or {})

    def _for_resume(self) -> dict:
        import hashlib
        return {"jobname": self.jobname, "role": self.role or "", "company": self.company or "",
                "jd_sha": hashlib.sha1(str(self.jd or "").encode("utf-8")).hexdigest()[:12]}

    def _offer_build(self, ideas: list) -> str:
        """A single-use token for an ideas card: one click on one idea's "Build this for this
        job" starts that build (one package) for this resume. The ideas are kept as shown."""
        import secrets as _secrets
        import time as _time
        keep = {}
        for i in ideas or []:
            if isinstance(i, dict) and str(i.get("title") or "").strip():
                k = str(i.get("repo") or i["title"]).strip()[:80]
                keep[k] = {f: i.get(f) for f in ("title", "pitch", "skills", "gaps", "tech", "repo")}
        if not keep:
            return ""
        tok = _secrets.token_urlsafe(18)
        self.action_tokens[tok] = {"kind": "build", "ideas": keep, "used": False, "at": _time.time()}
        for old in list(self.action_tokens)[:-20]:
            self.action_tokens.pop(old, None)
        return tok

    BUILD_STARTED = ("I started building {title} for this job. It takes a few minutes. When it is "
                     "built, learn it and pass its quiz, and I will add it to this resume.")

    def _apply_build(self, token: str, rec: dict, args: dict) -> dict:
        key = str(args.get("key") or "")
        idea = rec["ideas"].get(key)
        if idea is None or not callable(self.start_build):
            st = self._state([])
            st.update({"action_ok": False, "action_error": "Pick one of the ideas on the card."})
            return st
        rec["used"] = True          # before the start: a second click can never count a package
        try:
            proj = dict(self.start_build(dict(idea), self._for_resume()) or {})
        except Exception as exc:   # noqa: BLE001 - e.g. no packages left: nothing was built
            rec["used"] = False
            st = self._state([])
            st.update({"action_ok": False,
                       "action_error": str(exc) or "I could not start that build. Try again in a moment."})
            return st
        title = str(proj.get("title") or idea.get("title") or "")
        msg = self._fact("build_started", self.BUILD_STARTED.format(title=title), exact=[title],
                         project=title, takes="a few minutes",
                         then="when it is built they learn it and pass its quiz, then you add it "
                              "to this resume")
        self._append("agent", msg)
        card = {"type": "project_progress", "project_id": str(proj.get("id") or ""), "title": title}
        self.history[-1]["card"] = card
        for t in reversed(self.history):
            c = t.get("card")
            if isinstance(c, dict) and c.get("token") == token:
                c["used"] = True
                c["built"] = key
        self._persist()
        st = self._state([msg], cards=[card])
        st.update({"action_ok": True, "project": proj})
        return st

    def _mark_card_used(self, token: str, **extra) -> None:
        for t in reversed(self.history):
            for c in [t.get("card")] + list(t.get("cards") or []):
                if isinstance(c, dict) and (c.get("token") == token or any(
                        isinstance(b, dict) and b.get("token") == token for b in c.get("buttons") or [])):
                    c["used"] = True
                    c.update(extra)

    def _apply_swap(self, token: str, rec: dict) -> dict:
        """[Swap it in] on the projects verdict: the repository that fits this job better goes
        on the resume, and the weaker project leaves THIS resume (it stays in the person's
        material; a session choice hides it here only)."""
        entry, drop, drop_name = dict(rec.get("entry") or {}), str(rec.get("drop") or ""), \
            str(rec.get("drop_name") or "")
        if not entry.get("org"):
            st = self._state([])
            st.update({"action_ok": False, "action_error": "I can't do that from this card."})
            return st
        rec["used"] = True
        if drop:
            self.session_choices[drop] = "hide"
        got = self.add_projects([entry], source="github", fit_lines=True)
        added = list(got.get("added") or [])
        if not added:
            if drop:
                self.session_choices.pop(drop, None)
                if self.assembled is not None:
                    self._assemble()
            msg = self._fact("already_on_resume", f"{entry['org']} was already on this resume, so "
                             "I left it as it was.", exact=[entry["org"]], already_on_resume=[entry["org"]])
        elif drop_name:
            msg = self._fact("added_projects", f"I swapped {drop_name} for {added[0]} on this resume.",
                             exact=[added[0], drop_name], added=added, removed_from_this_resume=drop_name,
                             rebuilt=self.assembled is not None)
        else:
            msg = self._fact("added_projects", f"I added {added[0]} to this resume.", exact=added,
                             added=added, rebuilt=self.assembled is not None)
        self._append("agent", msg)
        self._mark_card_used(token, added=added)
        self._persist()
        st = self._state([msg])
        st.update({"action_ok": True, "added": added})
        return st

    # ------------------------------------------------------------------ Maud's questions
    # (2026-12-16, Kofi approved "Add to your resume") After a build Maud asks two things only the
    # person can answer: the job's skills they may have used (tap one and it goes on Skills) and
    # the projects offer. They used to live only in the chat, which nobody saw closed (0 of 5 in a
    # first-click test). Now the resume page shows them in a panel, Maud's bubble names one when
    # the person is elsewhere, and Apply asks once. One state, here, for all of them and the chat.
    ASK_DECLINABLE = ("build_two", "swap_project")
    ASK_OPS = ("skills_done", "panel_close", "check_seen", "bubble_off")

    def _asks_note(self, chips: dict | None, cards: list) -> None:
        """A build ended: keep what it asked (the chips' terms, the projects offer's button)."""
        a = dict(self.asks or {})
        terms = [str(t) for t in (chips or {}).get("terms") or [] if str(t).strip()]
        if terms:
            seen = {t.lower() for t in a.get("terms") or []}
            a["terms"] = list(a.get("terms") or []) + [t for t in terms if t.lower() not in seen]
        for card in cards or []:
            if not isinstance(card, dict) or card.get("offer") != self.PROJECT_OFFER:
                continue
            btn = next((b for b in card.get("buttons") or [] if isinstance(b, dict) and b.get("token")
                        and b.get("choice") != "decline"), None)
            # a question only: Build 2 projects, or Swap it in (not the auto-fill's own Swap note)
            if not btn or (self.action_tokens.get(btn["token"]) or {}).get("kind") not in self.ASK_DECLINABLE:
                continue
            said = next((str(t.get("content") or "") for t in reversed(self.history or [])
                         if isinstance(t, dict) and (t.get("card") is card or card in (t.get("cards") or []))), "")
            a["project"] = {"token": btn["token"], "choice": str(btn.get("choice") or ""),
                            "label": str(btn["label"]), "said": said, "gaps": self._project_gaps()}
        if a != (self.asks or {}):
            self.asks = a

    def asks_dict(self) -> dict | None:
        """Maud's questions for this resume and where each stands, or None when none was asked.
        skills: [{term, state}] with state open, added (it is on the page: the person said yes, in
        any place) or declined ("None of these"); project: the offer with its state (open, done,
        declined) and its words for the panel (text) and the Apply check (ask)."""
        a = self.asks or {}
        if not a or self.assembled is None:
            return None
        added = {str(k.get("term") or "").lower() for k in self.keyword_actions or []}
        declined = {str(t).lower() for t in a.get("declined") or []}
        skills = []
        for t in a.get("terms") or []:
            low = str(t).lower()
            state = "added" if low in added else "declined" if (a.get("skills_done") or low in declined) else "open"
            skills.append({"term": str(t), "state": state})
        proj = None
        p = a.get("project")
        if isinstance(p, dict) and p.get("token"):
            rec = (self.action_tokens or {}).get(p["token"])
            state = "declined" if p.get("declined") else "open" if (rec and not rec.get("used")) else "done"
            said = str(p.get("said") or "").strip()
            gaps = self._term_words(list(p.get("gaps") or []))
            if p.get("choice") == "build_two":
                lead = said.replace(" I can build two small projects for this role.", "").strip()
                text = (lead + " " if lead and lead != said else "") + "Build two small projects for this role?"
                ask = (f"Build two small projects that show {gaps}?" if gaps
                       else "Build two small projects for this role?")
            else:
                text = ask = said
            proj = {"token": p["token"], "choice": p.get("choice") or "", "label": p.get("label") or "",
                    "text": text, "ask": ask, "state": state}
        if not skills and not proj:
            return None
        return {"skills": skills, "project": proj, "company": str(self.company or ""),
                "panel_closed": bool(a.get("panel_closed")), "check_shown": bool(a.get("check_shown")),
                "bubble_off": bool(a.get("bubble_off"))}

    def asks_act(self, op: str) -> dict:
        """One answer that is not a skill or a project button: "None of these" (skills_done), the
        panel's x (panel_close), the Apply check shown (check_seen, once per resume), the bubble's
        Not now (bubble_off). Returns {ok, asks}."""
        with self.lock:
            op = str(op or "")
            if op not in self.ASK_OPS or not self.asks:
                return {"ok": False, "asks": self.asks_dict()}
            a = dict(self.asks)
            a[{"skills_done": "skills_done", "panel_close": "panel_closed", "check_seen": "check_shown",
               "bubble_off": "bubble_off"}[op]] = True
            self.asks = a
            self._persist()
            return {"ok": True, "asks": self.asks_dict()}

    def _apply_decline(self, token: str, rec: dict) -> dict:
        """No thanks on the projects offer (the chat card, the resume page panel or the Apply
        check): nothing is built or swapped, and the offer is answered everywhere."""
        rec["used"] = True
        self._mark_card_used(token, declined=True)
        p = (self.asks or {}).get("project")
        if isinstance(p, dict) and p.get("token") == token:
            self.asks = dict(self.asks, project=dict(p, declined=True))
        self._persist()
        st = self._state([])
        st.update({"action_ok": True, "declined": True})
        return st

    BUILD_TWO = 2

    def _apply_build_two(self, token: str, rec: dict) -> dict:
        """[Build 2 projects] on the projects verdict: the AI builds two small projects aimed at
        this job (one package each), from this job's own ideas (ui/app._session_ideas)."""
        if not (callable(self.start_build) and callable(self.ideas_for)):
            st = self._state([])
            st.update({"action_ok": False, "action_error": "Building projects is not available here."})
            return st
        rec["used"] = True
        try:
            ideas = [i for i in (self._ideas().get("ideas") or [])
                     if isinstance(i, dict) and str(i.get("title") or "").strip()][: self.BUILD_TWO]
        except Exception:      # noqa: BLE001
            ideas = []
        if not ideas:
            rec["used"] = False
            st = self._state([])
            st.update({"action_ok": False,
                       "action_error": "I could not come up with projects for this job just now. Try again in a moment."})
            return st
        started, cards, err = [], [], ""
        for idea in ideas:
            try:
                proj = dict(self.start_build(dict(idea), self._for_resume()) or {})
            except Exception as exc:   # noqa: BLE001 - e.g. no packages left
                err = str(exc) or "I could not start that build."
                break
            title = str(proj.get("title") or idea.get("title") or "")
            started.append(title)
            cards.append({"type": "project_progress", "project_id": str(proj.get("id") or ""),
                          "title": title})
        if not started:
            rec["used"] = False
            st = self._state([])
            st.update({"action_ok": False, "action_error": err})
            return st
        names = " and ".join(started)
        msg = self._fact("build_started", f"I'm building {names} for this job. Each takes a few "
                         "minutes; when one is built, learn it and pass its quiz, and it goes on "
                         "this resume." + (f" The second could not start: {err}" if err else ""),
                         exact=started, projects=started, takes="a few minutes each")
        self._append("agent", msg)
        if cards:
            self.history[-1]["card"] = cards[0]
            if len(cards) > 1:
                self.history[-1]["cards"] = cards
        self._mark_card_used(token, built=started)
        self._persist()
        st = self._state([msg], cards=cards)
        st.update({"action_ok": True, "projects": started})
        return st

    @_one_voice
    def add_verified_project(self, entry: dict, title: str = "", score=None, total=None,
                             project_id: str = "") -> dict:
        """A project the person built for this resume passed its quiz (ui/app._on_project_verified,
        on the quiz request's thread, under ``self.lock``): add it (source "built"), rebuild the
        page, and say so in the chat with a card."""
        with self.lock:
            got = self.add_projects([entry], source="built")
            if not got.get("added"):
                return got
            title = title or entry.get("org") or ""
            where = f" for {self.role}" if self.role else ""
            where += f" at {self.company}" if self.company else ""
            score_s = f", {score} of {total}" if score is not None and total else ""
            msg = self._fact("passed_quiz", f"You passed {title}{score_s}. I added it to your resume{where}.",
                             exact=[title], project=title, score=score, out_of=total,
                             added_to_resume=True, rebuilt=self.assembled is not None)
            cut = self._trims_note() if self.assembled is not None else ""
            self._append("agent", msg + (f" {cut}" if cut else ""))
            self.history[-1]["card"] = {"type": "project_progress", "project_id": project_id,
                                        "title": title, "added": True}
            self._persist()
            return got

    def link_project(self, project_id: str, title: str, url: str) -> bool:
        """A project on this resume went public (/publish): its entry gets the link, and the page
        is rebuilt when it shows. Only an entry with no link yet."""
        from ui.repo_rank import same_project as same_title
        if not url:
            return False
        with self.lock:
            hit = False
            bags = [self.essentials.get("projects") or [], (self.profile or {}).get("projects") or []]
            used = getattr(self.assembled, "profile_used", None)
            if isinstance(used, dict):
                bags.append(used.get("projects") or [])
            for bag in bags:
                for e in bag:
                    if not isinstance(e, dict) or e.get("link") or e.get("url"):
                        continue
                    if (project_id and e.get("project_id") == project_id) or \
                            (e.get("source") == "built" and same_title(title, str(e.get("org") or ""))):
                        e["link"] = url
                        hit = True
            if hit:
                if self.assembled is not None:
                    self._assemble()
                self._persist()
            return hit

    ACTION_USED = "That card was already used. Ask me again to see your repositories now."
    ACTION_GONE = "That card is from an earlier chat. Ask me again to check your repositories."

    def apply_action(self, token: str, choice: str, args: dict | None = None) -> dict:
        with self.lock:
            return self._apply_action(token, choice, args)

    @_one_voice
    def _apply_action(self, token: str, choice: str, args: dict | None = None) -> dict:
        """The person's click on a card (POST /api/session/action): the only way a card changes
        the resume. ``choice`` "add" adds the ticked repositories (``args.keys``). A token works
        once; a used or unknown one changes nothing. Returns the session state with
        action_ok and, on success, what was added."""
        args = dict(args or {})
        rec = self.action_tokens.get(str(token or ""))
        if rec is None:
            st = self._state([])
            st.update({"action_ok": False, "action_error": self.ACTION_GONE})
            return st
        if rec.get("used"):
            st = self._state([])
            st.update({"action_ok": False, "action_error": self.ACTION_USED})
            return st
        if choice == "build" and rec.get("kind") == "build":
            return self._apply_build(token, rec, args)
        if choice == "swap" and rec.get("kind") == "swap_project":
            return self._apply_swap(token, rec)
        if choice == "swap" and rec.get("kind") == "swap_auto":
            return self._apply_swap_auto(token, rec)
        if choice == "build_two" and rec.get("kind") == "build_two":
            return self._apply_build_two(token, rec)
        if choice == "decline" and rec.get("kind") in self.ASK_DECLINABLE:
            return self._apply_decline(token, rec)
        if choice != "add" or rec.get("kind") != "add_projects":
            st = self._state([])
            st.update({"action_ok": False, "action_error": "I can't do that from this card."})
            return st
        keys = [str(k) for k in args.get("keys") or [] if str(k) in rec["entries"]]
        if not keys:
            st = self._state([])
            st.update({"action_ok": False, "action_error": "Tick at least one repository first."})
            return st
        rec["used"] = True
        # A pick from the auto-fill's Swap: the chosen ones take the places of what it added.
        removed = self._make_room(rec.get("replace") or [], len(keys)) if rec.get("replace") else []
        got = self.add_projects([rec["entries"][k] for k in keys], source="github",
                                fit_lines=bool(removed))
        added, skipped = got.get("added") or [], got.get("skipped") or []
        if removed and len(added) < len(removed):
            # Fewer went on than came off: the rest come back, so the page keeps its projects.
            from applicant.rules import project_id
            for name in removed[len(added):]:
                self.session_choices.pop(project_id({"org": name}), None)
                self._auto_added = list(self._auto_added or []) + [name]
            removed = removed[:len(added)]
            if self.assembled is not None:
                self._assemble()
        msgs = []
        if added and removed:
            msgs.append(self._fact("added_projects", f"I swapped {_and_list(removed)} for "
                                   f"{_and_list(added)} on this resume.", exact=added + removed,
                                   added=added, removed_from_this_resume=removed,
                                   rebuilt=self.assembled is not None))
        elif added:
            msgs.append(self._fact("added_projects", f"I added {', '.join(added)} to this resume"
                                   + (" and your saved profile." if got.get("saved") else "."),
                                   exact=added, added=added, saved_to_profile=bool(got.get("saved")),
                                   rebuilt=self.assembled is not None))
            cut = self._trims_note() if self.assembled is not None else ""
            if cut:
                msgs.append(cut)
        if skipped:
            one = len(skipped) == 1
            msgs.append(self._fact("already_on_resume", f"{', '.join(skipped)} {'was' if one else 'were'} "
                                   f"already on this resume, so I left {'it as it was' if one else 'them as they were'}.",
                                   exact=skipped, already_on_resume=skipped))
        for m in msgs:
            self._append("agent", m)
        # The card in the transcript shows it was used, so a restored chat does not offer it again.
        for t in reversed(self.history):
            for c in [t.get("card")] + list(t.get("cards") or []):
                if isinstance(c, dict) and c.get("token") == token:
                    c["used"] = True
                    c["added"] = list(added)
        self._persist()
        st = self._state(msgs)
        st.update({"action_ok": True, "added": added, "skipped": skipped})
        return st

    @_builds("projects")
    def add_projects(self, entries: list, source: str = "github", fit_lines: bool = False,
                     rebuild: bool = True) -> dict:
        """Add project entries the person chose (from a repo_fit card) to this resume's
        essentials and page, the brain (source ``source``) and the saved profile (section 4b),
        then rebuild the page. An entry already there by name, link or repo is skipped, so
        adding twice changes nothing. Returns {"added": [names], "skipped": [names], "saved"}."""
        from ui.repo_rank import same_project as same_title

        def there(e, lst):
            for p in lst or []:
                if not isinstance(p, dict):
                    continue
                link = str(p.get("link") or p.get("url") or "").rstrip("/").lower()
                if same_title(e["org"], str(p.get("org") or p.get("title") or p.get("name") or "")) \
                        or (e.get("link") and link == e["link"].rstrip("/").lower()) \
                        or (e.get("repo") and p.get("repo") == e["repo"]):
                    return True
            return False

        cur = self.essentials.setdefault("projects", [])
        page = (self.profile or {}).get("projects") if isinstance(self.profile, dict) else None
        added, skipped = [], []
        for e in entries or []:
            if not isinstance(e, dict) or not str(e.get("org") or "").strip():
                continue
            e = dict(e, source=source)
            if there(e, cur) or there(e, page):
                skipped.append(e["org"])
                # The same project is already on the resume (from the saved profile) without its
                # link: it takes the repository's link, so the arrow shows.
                if e.get("link"):
                    self._give_link(e["org"], str(e["link"]))
                continue
            cur.append(dict(e))
            # The page's profile too (before a draft it is the saved row this session writes,
            # and _draft refills its projects from essentials anyway).
            if isinstance(self.profile, dict):
                self.profile.setdefault("projects", []).append(dict(e))
            added.append(e)
        if not added:
            if self._linked_now:
                self._linked_now = False
                if self.assembled is not None and rebuild:
                    self._assemble()
                self._persist()
            return {"added": [], "skipped": skipped, "saved": False}
        dec = self.essentials.get("declined")
        if isinstance(dec, list) and "projects" in dec:
            self.essentials["declined"] = [d for d in dec if d != "projects"]
        self._brain_projects(added, source)
        # The person chose each of these for this resume: they show even past the project cap.
        self._pin_projects([e["org"] for e in added])
        if self.assembled is not None and rebuild:
            # A swap from the projects verdict rebuilds through the full build's fit, so the new
            # project's lines reach the edge and the roles keep their staircase. (``rebuild``
            # False: a build is about to run anyway, the template floor's auto-fill.)
            self._assemble(fit_lines=fit_lines)
        self._persist()
        saved = self._save_projects_to_profile(added)
        return {"added": [e["org"] for e in added], "skipped": skipped, "saved": saved}

    _linked_now = False

    def _give_link(self, title: str, url: str) -> bool:
        """``url`` as the link of every entry named ``title`` that has none (the essentials, the
        profile and the page). True when one took it."""
        from intake.links import link_ok
        from ui.repo_rank import same_project
        hit = False
        bags = [self.essentials.get("projects") or [], (self.profile or {}).get("projects") or []]
        used = getattr(self.assembled, "profile_used", None)
        if isinstance(used, dict):
            bags.append(used.get("projects") or [])
        for bag in bags:
            for p in bag:
                if isinstance(p, dict) and not link_ok("link", p.get("link") or p.get("url")) \
                        and same_project(str(p.get("org") or p.get("name") or p.get("title") or ""), title):
                    p["link"] = url
                    hit = True
        self._linked_now = self._linked_now or hit
        return hit

    def _brain_projects(self, entries: list, source: str):
        st = self._brain()
        if st is None:
            return
        try:
            from applicant import facts as _F
            from applicant.migrate import _norm
            for e in entries:
                val = {k: e.get(k) for k in ("org", "dates", "link") if e.get(k)}
                _F.put(st, "project", val, source=source, subject=f"project:{_norm(e['org'])}",
                       source_ref=f"{source}:{e.get('repo') or e.get('project_id') or e['org']}")
        except Exception:      # noqa: BLE001 - the brain never breaks the chat
            pass

    def _save_projects_to_profile(self, entries: list) -> bool:
        """The added projects on the saved profile too (section 4b), so the next application
        can reuse them. Only adds; never rewrites what is there."""
        from intake.links import same_title
        try:
            saved = self.memory.load("default") or {}
            prof = dict(saved.get("profile") or {})
            projs = prof.setdefault("projects", [])
            new = [e for e in entries if not any(
                isinstance(p, dict) and same_title(e["org"], str(p.get("org") or p.get("title") or ""))
                for p in projs)]
            if new:
                projs.extend(dict(e) for e in new)
                self.memory.save("default", prof, saved.get("essentials") or {}, saved.get("history") or [])
            return True
        except Exception:      # noqa: BLE001
            return False

    # -- project links: each project's GitHub repository, from the person's own material ---- #
    _UPLOAD_LINKS: dict = {}          # (path, mtime) -> resume_links() of that uploaded file

    def _uploads_dir(self):
        p = str(getattr(self.memory, "db_path", "") or "")
        if not p or p == ":memory:":
            return None
        d = Path(p).parent / "uploads"
        return d if d.is_dir() else None

    def _upload_links(self) -> list[dict]:
        """The links the person's uploaded resumes carry (intake.links.resume_links), newest
        file first: the real GitHub profile behind a "GitHub" anchor and the repository behind a
        project's arrow. Read once per file."""
        d = self._uploads_dir()
        if d is None:
            return []
        from intake.cv_import import pdf_links
        from intake.links import resume_links
        out = []
        files = sorted(d.glob("*.pdf"), key=lambda f: f.stat().st_mtime, reverse=True)[:12]
        for f in files:
            key = (str(f), f.stat().st_mtime)
            got = self._UPLOAD_LINKS.get(key)
            if got is None:
                try:
                    got = resume_links(pdf_links(f))
                except Exception:      # noqa: BLE001 - an unreadable file carries no links
                    got = {"identity": {}, "projects": []}
                self._UPLOAD_LINKS[key] = got
            out.append(got)
        return out

    def _github_login_known(self, uploads=()) -> str:
        """The person's GitHub login from their own material: the link on their resume header
        (profile or what they told the builder), their connected GitHub, or the GitHub link on
        an uploaded resume. "" when none says it."""
        from ui.github_repos import login_from
        ident = dict((self.profile or {}).get("identity") or {})
        ident.update({k: v for k, v in (self.essentials.get("identity") or {}).items() if v})
        login = login_from(ident.get("github") or "")
        if not login:
            login = login_from(str((self._github() or {}).get("login") or ""))
        for got in uploads or ():
            if login:
                break
            login = login_from(str((got.get("identity") or {}).get("github") or ""))
        return login

    def _link_identity(self, uploads=()) -> None:
        """The contact line's profile links ("In | GitHub") when the person's own material has
        them and their profile does not: the LinkedIn and GitHub links on their uploaded resume's
        header, or their connected GitHub account. Saved with the profile. A link they already
        have is never replaced, and each link is filled once only (``links_filled``): one they
        later removed stays removed."""
        from intake.links import link_ok
        from ui.github_repos import login_from
        found: dict = {}
        for got in uploads or ():
            for k in ("linkedin", "github"):
                v = str((got.get("identity") or {}).get(k) or "")
                if v and k not in found and link_ok(k, v):
                    found[k] = v
        if "github" not in found:
            login = login_from(str((self._github() or {}).get("login") or ""))
            if login:
                found["github"] = f"https://github.com/{login}"
        if not found:
            return
        ident_e = self.essentials.setdefault("identity", {})
        ident_p = (self.profile or {}).setdefault("identity", {}) if isinstance(self.profile, dict) else {}
        done = self.essentials.setdefault("links_filled", [])
        for k, v in found.items():
            if k in done or any(link_ok(k, d.get(k)) for d in (ident_e, ident_p)
                                if isinstance(d, dict)):
                continue
            for d in (ident_e, ident_p):
                if isinstance(d, dict):
                    d[k] = v
            done.append(k)

    def _link_projects(self) -> list[str]:
        """Give each project on the resume the link to its GitHub repository (the small blue
        arrow after its name), from the person's own material, and save it so it sticks:
        first the link their uploaded resume carries on that project's row, then their public
        repositories (the login from ``_github_login_known``) matched by name
        (intake.links.repo_matches: the same name, never a guess; two candidates means no
        link). A project that has a link keeps it. Returns the names linked."""
        from intake.links import link_ok, match_repo_links, same_title
        try:
            uploads = self._upload_links()
        except Exception:      # noqa: BLE001
            uploads = []
        self._link_identity(uploads)
        bags = [b for b in (self.essentials.get("projects"), (self.profile or {}).get("projects"))
                if isinstance(b, list)]
        projects = [p for b in bags for p in b if isinstance(p, dict) and not p.get("suggested")]
        need = [p for p in projects if not link_ok("link", p.get("link") or p.get("url"))]
        if not need:
            return []
        linked: list[str] = []

        def name(p):
            return str(p.get("org") or p.get("name") or p.get("title") or "")

        def give(target: dict, url: str):
            for p in need:
                if p is target or same_title(name(p), name(target)):
                    if not link_ok("link", p.get("link") or p.get("url")):
                        p["link"] = url
                        if name(p) not in linked:
                            linked.append(name(p))

        from ui.repo_rank import same_project
        for got in uploads:
            for row in got.get("projects") or []:
                url = str(row.get("link") or "")
                if "github.com/" not in url.lower():
                    continue
                for p in list(need):
                    if not link_ok("link", p.get("link")) and same_project(name(p), row.get("title")):
                        give(p, url)
        need = [p for p in need if not link_ok("link", p.get("link") or p.get("url"))]
        if need and os.environ.get("GITHUB_LINK_FETCH", "1") != "0":
            login = self._github_login_known(uploads)
            if login:
                from ui import github_repos
                got = github_repos.list_repos(login, token=self._token())
                if got.get("ok"):
                    for p, url in match_repo_links(need, got.get("repos") or []):
                        give(p, url)
        return linked

    # -- checking GitHub from a button, and carrying on once it is connected -------------- #
    @staticmethod
    def _is_check_github(message: str) -> bool:
        from agent.resume_chat import CHECK_GITHUB_SEND
        norm = lambda t: re.sub(r"[^a-z ]", "", str(t or "").lower()).strip()   # noqa: E731
        return norm(message) == norm(CHECK_GITHUB_SEND)     # the button's own line only

    def _check_github(self, connected_as: str = ""):
        """Rank the person's repositories for this job and show the repo_fit card: the offer's
        "Check my GitHub" button, and the turn that carries on by itself once GitHub is
        connected (``connected_as``, the login). Not connected and no username: one line and
        the Connect GitHub button, never steps."""
        from agent.resume_chat import ADD_LABEL, _t_rank_repos, connect_card, merge_cards
        gh = self._github_view()
        login = (gh.get("login") if gh.get("connected") else "") or gh.get("resume_login") or ""
        msgs: list[str] = []
        if connected_as:
            where = f"this {self.role} role" if self.role else "this job"
            lead = self._fact("github_connected", f"Connected as {connected_as}. Checking your "
                              f"repos for {where}.", exact=[connected_as], login=connected_as,
                              doing="checking their repositories for this job")
            msgs.append(lead)
            self._append("agent", lead)
        if not login:
            self._fact("github_not_connected", self.GITHUB_NOT_CONNECTED,
                       github="not connected and no username known",
                       point_to="the Connect GitHub button below; once connected you check their "
                                "repos for this job by yourself")
            msgs.append(self.GITHUB_NOT_CONNECTED)
            self._append("agent", self.GITHUB_NOT_CONNECTED)
            card = connect_card()
            self.history[-1]["card"] = card
            self._persist()
            return self._state(msgs, cards=[card])
        try:
            out = _t_rank_repos(self._agent_ctx(), {"login": login})
        except Exception:      # noqa: BLE001 - one polite line, never a trace
            out = {"ok": False}
        cards = merge_cards([out.pop("card")]) if out.get("card") else []
        text = self._rank_takeaway(out)
        fits = [f for f in out.get("fits") or [] if isinstance(f, dict) and f.get("name")]
        self._fact("repo_fit", text, exact=self._rank_best(fits),
                   ok=bool(out.get("ok")), best_fits=self._rank_best(fits) or None,
                   fits=[{"name": f["name"], "fit": f.get("fit"), "shows": f.get("skills_it_shows")}
                         for f in fits[:5]] or None,
                   none_fit=bool(out.get("ok") and not fits),
                   how_judged="names, descriptions and READMEs, not the code",
                   card_below=("a card lists every repo; they tick the ones they want and click "
                               "the card's button" if cards else None),
                   button_on_card=ADD_LABEL if fits else None)
        msgs.append(text)
        self._append("agent", text)
        if cards:
            self.history[-1]["card"] = cards[0]
        self._agent_spoke = True       # a follow-up question stays with the agent
        self._persist()
        return self._state(msgs, cards=cards)

    @staticmethod
    def _rank_best(fits: list) -> list:
        best = [f["name"] for f in fits if f.get("fit") == "strong fit"] or [f["name"] for f in fits]
        return best[:3]

    @staticmethod
    def _rank_takeaway(out: dict) -> str:
        """One or two plain lines over the repo_fit card (the card lists every repo)."""
        from agent.resume_chat import ADD_LABEL
        if not out.get("ok"):
            return "I couldn't read your repos just now. Try again in a moment."
        fits = [f for f in out.get("fits") or [] if isinstance(f, dict) and f.get("name")]
        if not fits:
            return ("None of your repos shows this job's skills yet. I can help you build a project "
                    "for this job instead.")
        best = [f["name"] for f in fits if f.get("fit") == "strong fit"] or [f["name"] for f in fits]
        best = best[:3]
        verb = "fits" if len(best) == 1 else "fit"
        return (f"{_and_list(best)} {verb} this job best. Tick the ones you want on the card and "
                f"click {ADD_LABEL}.")

    # -- "add 2 github projects" (Kofi, 2026-11-09) ------------------------------------------ #
    _github_add_due = 0     # an add asked for while GitHub was not connected: N, carried on after
    _NUM_WORDS = {1: "one", 2: "two", 3: "three", 4: "four", 5: "five", 6: "six"}

    def _github_add_login(self, login: str = "") -> str:
        gh = self._github_view()
        return login or (gh.get("login") if gh.get("connected") else "") or gh.get("resume_login") or ""

    def _add_top(self, n: int, login: str = "", names=None) -> dict:
        """Rank the person's repositories for this job and add the top ``n`` that fit (strong
        or some fit, never none or unknown; not already on the resume), through add_projects:
        the same entries and the same add as ticking them on the repo_fit card and clicking its
        button, then the page is rebuilt (once built). Returns the agent tool's result: what was
        added and why, ``say`` (the reply), ``fewer``, and the repo_fit card with a fresh token
        for the fits still to add. No GitHub and no username: the connect card, and the add is
        remembered so connecting carries on with it."""
        from agent.resume_chat import _no_github, repo_fit_card
        from ui.repo_rank import entry_for
        login = self._github_add_login(login)
        if not login:
            self._github_add_due = n
            return {**_no_github(), "changed": False}
        try:
            got = self._rank_for_job(login)
        except Exception:      # noqa: BLE001 - one polite line, never a trace
            got = {"ok": False}
        if not got.get("ok"):
            return {"ok": False, "changed": False, "error": str(got.get("error") or ""),
                    "say": "I couldn't read your repos just now. Try again in a moment."}
        repos = [r for r in got.get("repos") or [] if isinstance(r, dict)]
        if names:
            return self._use_named(repos, got, [str(x) for x in names if str(x).strip()])
        fits = [r for r in repos if r.get("fit") in ("strong", "some")]
        already = [r.get("name") for r in fits if r.get("on_resume")]
        pick = [r for r in fits if not r.get("on_resume")][:n]
        res = self.add_projects([entry_for(r) for r in pick], source="github") if pick else {}
        names = set(res.get("added") or [])
        chosen = [r for r in pick if r.get("name") in names]
        for r in repos:                 # the card shows the new ones as on the resume
            r["on_resume"] = self._on_resume(r)
        rest = [r for r in fits if not r.get("on_resume")]
        token = self._offer(rest) if rest else ""
        say = self._added_line(n, chosen, already)
        return {"ok": True, "changed": bool(chosen), "asked_for": n,
                "added": [{"name": r.get("name"), "fit": r.get("fit"), "skills_it_shows": list(r.get("terms") or [])[:4],
                           "why": r.get("why") or ""} for r in chosen],
                "fewer_fit_than_asked": len(chosen) < n, "already_on_resume": already,
                "say": say, "card": repo_fit_card(got, token)}

    def _use_named(self, repos: list, got: dict, names: list) -> dict:
        """"Use my repos X and Y": the person names which of their repositories go on this resume,
        whatever their fit (their call). Each takes the place of a project the template floor's
        auto-fill added, so the page keeps its projects; one already on the resume stays."""
        from ui.repo_rank import entry_for, same_project

        def hit(r, nm):
            low = nm.strip().lower()
            return low in (str(r.get("name") or "").lower(), str(r.get("full_name") or "").lower()) \
                or same_project(str(r.get("display") or r.get("name") or ""), nm)
        found, missing = [], []
        for nm in names:
            r = next((r for r in repos if hit(r, nm)), None)
            if r is None:
                missing.append(nm)
            elif r not in found:
                found.append(r)
        already = [str(r.get("display") or r.get("name")) for r in found if r.get("on_resume")]
        pick = [r for r in found if not r.get("on_resume")]
        keep = {str(r.get("display") or r.get("name")) for r in found}
        # What makes room: the GitHub projects on this page they did not name, the ones the
        # auto-fill added first (``_make_room`` takes from the end).
        used = getattr(self.assembled, "profile_used", None) or {}
        auto = [x for x in self._auto_added or [] if x not in keep]
        swap_out = [self._pname(p) for p in used.get("projects") or [] if isinstance(p, dict)
                    and p.get("source") == "github" and self._pname(p) not in keep
                    and self._pname(p) not in auto] + auto
        removed = self._make_room(swap_out, len(pick)) if pick else []
        res = self.add_projects([entry_for(r) for r in pick], source="github",
                                fit_lines=bool(removed)) if pick else {}
        added = list(res.get("added") or [])
        if removed and len(added) < len(removed):
            from applicant.rules import project_id
            for name in removed[len(added):]:
                self.session_choices.pop(project_id({"org": name}), None)
                self._auto_added = list(self._auto_added or []) + [name]
            removed = removed[:len(added)]
            if self.assembled is not None:
                self._assemble()
        for r in repos:
            r["on_resume"] = self._on_resume(r)
        bits = []
        if added:
            bits.append(f"I added {_and_list(added)} from your GitHub"
                        + (f" in place of {_and_list(removed)}." if removed else "."))
        if already:
            bits.append(f"{_and_list(already)} {'is' if len(already) == 1 else 'are'} already on it.")
        if missing:
            bits.append(f"I couldn't find {_and_list(missing)} among your GitHub repos.")
        cut = self._trims_note() if (added and self.assembled is not None) else ""
        say = " ".join(bits + ([cut] if cut else []))
        return {"ok": bool(added or already), "changed": bool(added), "asked_for": len(names),
                "added": [{"name": r.get("display") or r.get("name"), "fit": r.get("fit"),
                           "why": r.get("why") or ""} for r in pick
                          if str(r.get("display") or r.get("name")) in added],
                "removed_from_this_resume": removed, "not_found": missing,
                "already_on_resume": already, "say": say}

    def _added_line(self, n: int, chosen: list, already: list) -> str:
        """One or two plain lines: which repositories were added and why (the job skills they
        show), and honestly when fewer fit than were asked for."""
        names = [str(r.get("name")) for r in chosen]
        terms: list[str] = []
        for r in chosen:
            for t in r.get("terms") or []:
                if str(t).lower() not in {x.lower() for x in terms}:
                    terms.append(str(t))
        one = len(chosen) == 1
        why = (f" {'It shows' if one else 'They show'} this job's {_and_list(terms[:4])}." if terms else "")
        on = (f" {_and_list(already)} {'is' if len(already) == 1 else 'are'} already on it."
              if already else "")
        where = "and rebuilt your resume" if self.assembled is not None else "to this resume"
        if not chosen:
            if already:
                return (f"The repos that fit this job are already on your resume.{on} I can help you "
                        "build a project for this job for more.")
            return ("None of your repos shows this job's skills yet, so I didn't add any. I can help "
                    "you build a project for this job instead.")
        if len(chosen) < n:
            k = n - len(chosen)
            more = " more" if already else ""
            count = self._NUM_WORDS.get(len(chosen), str(len(chosen)))
            other = "the other one" if k == 1 else f"the other {self._NUM_WORDS.get(k, str(k))}"
            line = (f"Only {count}{more} of your repos {'fits' if one else 'fit'} this job, so I added "
                    f"{_and_list(names)} {where}.{why}{on} I can help you build a project for this "
                    f"job for {other}.")
        else:
            line = f"I added {_and_list(names)} from your GitHub {where}.{why}{on}"
        cut = self._trims_note() if self.assembled is not None else ""
        return line + (f" {cut}" if cut else "")

    BUILD_ONE_SEND = "Suggest a project I could build for this job"

    def _add_from_github(self, n: int, connected_as: str = ""):
        """The "add N github projects" turn, decided without a model: _add_top, then its line
        and the repo_fit card (so the person can add others). Fewer fit than asked: a button to
        get project ideas for this job. Not connected and no username: one line and the Connect
        GitHub button, and connecting carries on with this same add."""
        from agent.resume_chat import connect_card, merge_cards
        msgs: list[str] = []
        if connected_as:
            what = "repo" if n == 1 else f"{self._NUM_WORDS.get(n, str(n))} repos"
            where = f"this {self.role} role" if self.role else "this job"
            lead = self._fact("github_connected", f"Connected as {connected_as}. Adding the {what} "
                              f"that fit {where} best.", exact=[connected_as], login=connected_as,
                              doing=f"adding the {what} that fit this job best")
            msgs.append(lead)
            self._append("agent", lead)
        out = self._add_top(n)
        if out.get("github_connected") is False:
            line = ("GitHub isn't connected yet. Connect it with the button below and I'll add the "
                    + ("repo" if n == 1 else f"{self._NUM_WORDS.get(n, str(n))} repos")
                    + " that fit this job best.")
            card = dict(connect_card(), add=n)
            self._fact("github_not_connected", line, github="not connected", asked_to_add=n,
                       point_to="the Connect GitHub button below; once connected you add the "
                                "repos that fit this job best by yourself")
            msgs.append(line)
            self._append("agent", line)
            self.history[-1]["card"] = card
            self._persist()
            return self._state(msgs, cards=[card])
        raw = [out.pop("card")] if out.get("card") else []
        if out.get("ok") and (out.get("fewer_fit_than_asked") or not out.get("added")):
            raw.append({"type": "buttons", "buttons": [
                {"label": "Build a project for this job", "send": self.BUILD_ONE_SEND}]})
        cards = merge_cards(raw)
        text = str(out.get("say") or "")
        added = [a.get("name") for a in out.get("added") or [] if a.get("name")]
        self._fact("added_from_github", text, exact=added, asked_for=n, added=out.get("added") or None,
                   fewer_fit_than_asked=bool(out.get("fewer_fit_than_asked")),
                   already_on_resume=out.get("already_on_resume") or None,
                   rebuilt=bool(added and self.assembled is not None),
                   cut_to_fit=len(getattr(self.assembled, "trims", None) or []) if added else None,
                   offer=("help building a project for this job for the rest"
                          if out.get("fewer_fit_than_asked") or not added else None),
                   failed=None if out.get("ok") else "could not read their repos just now")
        msgs.append(text)
        self._append("agent", text)
        if cards:
            self.history[-1]["card"] = cards[0]
            if len(cards) > 1:
                self.history[-1]["cards"] = cards
        self._agent_spoke = True       # a follow-up question stays with the agent
        self._persist()
        st = self._state(msgs, cards=cards)
        st["added"] = [a["name"] for a in out.get("added") or []]
        return st

    def _connect_add_count(self) -> int:
        """N from the latest live Connect GitHub card that an "add N github projects" left."""
        for t in reversed(self.history):
            if not isinstance(t, dict):
                continue
            for c in [t.get("card")] + list(t.get("cards") or []):
                if self._connect_buttons(c):        # the latest one only
                    try:
                        return max(0, int(c.get("add") or 0))
                    except (TypeError, ValueError):
                        return 0
        return 0

    @_one_voice
    def github_connected(self, pending: bool = False) -> dict:
        """GitHub just became connected (the one-click flow, the device flow, a pasted token, in
        Settings or from the chat): when the chat's last word on GitHub was "not connected" (a
        Connect GitHub button still live), mark those buttons connected and carry on by itself,
        "Connected as <login>. Checking your repos for this <role> role." and the repo_fit card.
        No turn from the person is added. Once per connect: a second call finds no live button
        and changes nothing. ``pending``: the person clicked "Check my GitHub" on a card from
        before it was connected, and that click started the connect. Returns the state with
        ``resumed``."""
        with self.lock:
            gh = self._github_view()
            if not gh.get("connected"):
                st = self._state([])
                st["resumed"] = False
                return st
            login = str(gh.get("login") or gh.get("resume_login") or "")
            add_n = self._connect_add_count()
            due = self._mark_connect_cards(login or "GitHub")
            if pending:
                due = True
            if due is None:
                st = self._state([])
                st["resumed"] = False
                return st
            self._github_add_due = 0     # the card says it (a restored chat too)
            if not due or not self._agent_on():
                self._persist()
                st = self._state([])
                st.update({"resumed": False, "github_login": login})
                return st
            if add_n:       # "add 2 github projects" asked before it was connected: do just that
                st = self._add_from_github(add_n, connected_as=login or "GitHub")
                st.update({"resumed": True, "github_login": login})
                return st
            st = self._check_github(connected_as=login or "GitHub")
            st.update({"resumed": True, "github_login": login})
            return st

    @staticmethod
    def _connect_buttons(card) -> bool:
        return isinstance(card, dict) and card.get("type") == "buttons" and not card.get("connected") \
            and any(isinstance(b, dict) and b.get("nav") == "github" for b in card.get("buttons") or [])

    def _mark_connect_cards(self, login: str):
        """Mark every live Connect GitHub card in the transcript connected (a restored chat
        shows them done). None: there was none. True: the last one is the chat's latest word on
        GitHub (no repo_fit card after it), so the chat should carry on; False: it was already
        answered another way."""
        last = None
        for i, t in enumerate(self.history):
            if not isinstance(t, dict):
                continue
            for c in [t.get("card")] + list(t.get("cards") or []):
                if self._connect_buttons(c):
                    c["connected"] = login
                    last = i
        if last is None:
            return None
        later = [c for t in self.history[last + 1:] if isinstance(t, dict)
                 for c in [t.get("card")] + list(t.get("cards") or [])]
        return not any(isinstance(c, dict) and c.get("type") == "repo_fit" for c in later)

    def _agent_reply(self, message: str):
        from agent.resume_chat import run_turn
        self._github_add_due = 0       # the latest request decides what a connect carries on with
        try:
            out = run_turn(self, self._agent_ctx(), message)
        except Exception:      # noqa: BLE001 - the agent failing falls back to today's reply
            return self._converse(message)
        text = self._model_said(str(out.get("text") or "").strip()) or self._fact("ack", "Noted.")
        cards = list(out.get("cards") or [])
        self._agent_spoke = True       # a follow-up question stays with the agent (_submit)
        self._append("agent", text)
        if self._github_add_due:       # add_github_projects met no GitHub: the connect carries on
            for c in cards:
                if self._connect_buttons(c):
                    c["add"] = self._github_add_due
        if cards:
            self.history[-1]["card"] = cards[0]
            if len(cards) > 1:
                self.history[-1]["cards"] = cards
        self._persist()
        return self._state([text], cards=cards)

    # -- what the app can do (2026-11-06) ----------------------------------------------- #
    # Kofi uploaded his resume, then asked "didn't you see the projects that were on the resume
    # i uploaded? or can't you check my github", and the chat answered "I can't access files
    # or GitHub directly, only what you paste into our chat": false on both counts. The reply
    # model now gets the app's true facts, and a reply that still denies them is replaced by
    # one written from what the app really holds.
    # Not connected: one line, and a Connect GitHub button on the card (agent/resume_chat.py
    # connect_card). Never menu paths in the chat (Kofi, test build 13, 2026-11-09).
    GITHUB_NOT_CONNECTED = ("GitHub isn't connected yet. Connect it with the button below and I'll "
                            "check your repos for this job.")
    _ASKS_FILES = re.compile(r"\b(upload(?:ed|s|ing)?|attach(?:ed|ment)?|the file|my file|that file|"
                             r"pdf|github|repos?|repositor(?:y|ies))\b", re.I)
    _ASKS_SEEN = re.compile(r"\b(see|saw|seen|read|notice\w*|miss\w*|pick\w* up|pull\w*|includ\w*|"
                            r"happened|find|found|got|check\w*|look\w*)\b", re.I)
    _ASKS_ITEMS = re.compile(r"\b(projects?|links?|linkedin)\b", re.I)
    _QUESTION = re.compile(r"\?|\b(did(?:n['’]?t| not)?|can(?:['’]?t|not)?|could(?:n['’]?t)?|"
                           r"do(?:n['’]?t)?|does(?:n['’]?t)?|why|have(?:n['’]?t)?|were(?:n['’]?t)?|"
                           r"was(?:n['’]?t)?|where|what happened|are you able|is it possible)\b", re.I)
    _DENIES = re.compile(
        r"(?:can(?:no|['’])?t|cannot|can not|unable to|not able to|no (?:way|ability) to|"
        r"(?:do|does)(?: not|n['’]t) have (?:the ability|access))\b[^.!?\n]{0,60}?"
        r"\b(?:access|see|read|open|view|check|look at|browse|reach)\b[^.!?\n]{0,60}?"
        r"\b(?:files?|uploads?|attach\w*|pdfs?|documents?|resumes?|github|repos?|repositor\w*)"
        r"|only (?:see |read |work with |use )?what you (?:paste|type|share)", re.I)

    def _asks_about_upload(self, message: str) -> bool:
        """A question to the chat about a file it was given, its projects or links, or the
        person's GitHub ("didn't you see the projects on the resume I uploaded?", "can't you
        check my github?"). Answered in conversation from what the app holds, never fed to the
        build funnel. A message carrying a link is material to add, not a question."""
        m = message or ""
        if re.search(r"https?://|www\.|\b[\w-]+\.(?:com|io|dev|app|org)/", m, re.I):
            return False
        if not (re.search(r"\byou\b", m, re.I) or "?" in m) or not self._QUESTION.search(m):
            return False
        if self._ASKS_FILES.search(m):
            return True
        return bool(self.uploads and self._ASKS_SEEN.search(m) and self._ASKS_ITEMS.search(m))

    def _github(self) -> dict | None:
        """{"connected", "login"} from the app's hook, or None when this session has none."""
        try:
            got = self.github_status() if callable(self.github_status) else None
        except Exception:      # noqa: BLE001 - an unknown status is said as unknown
            got = None
        return got if isinstance(got, dict) else None

    def _shown_projects(self) -> list[str]:
        used = getattr(self.assembled, "profile_used", None) or self.profile or {}
        return [str(p.get("org") or p.get("name") or "").strip() for p in (used.get("projects") or [])
                if isinstance(p, dict) and str(p.get("org") or p.get("name") or "").strip()]

    def _app_context(self) -> str:
        """The app's true, short statement of what it can do and what it holds right now, for
        the reply model (``llm.converse``): this session's uploads and what was read from them,
        the projects on the resume, the GitHub connection and where to make it, and the
        Projects page."""
        lines = ["- This chat has an upload button. The app reads any file the person uploads "
                 "(PDF, Word, PowerPoint or a photo) and gives you what it read."]
        for u in self.uploads:
            bits = []
            if u.get("roles"):
                bits.append("roles: " + "; ".join(u["roles"][:6]))
            if u.get("projects"):
                bits.append("projects: " + "; ".join(
                    p + (f" ({u['project_links'][p]})" if u.get("project_links", {}).get(p) else "")
                    for p in u["projects"]))
            elif u.get("kind") == "resume":
                bits.append("projects: none found in the file")
            links = u.get("links") or {}
            if links:
                bits.append("links: " + ", ".join(
                    f"{_LINK_NAMES.get(k, k)} {v}" for k, v in links.items()))
            lines.append(f"- Uploaded {u.get('name')} ({u.get('kind')}) in this chat. Read from it: "
                         + ("; ".join(bits) if bits else "nothing usable") + ".")
        if not self.uploads:
            lines.append("- No file has been uploaded in this chat yet.")
        shown = self._shown_projects()
        if self.assembled is not None or self.profile.get("projects"):
            lines.append("- Projects on the resume being built now: "
                         + (_and_list(shown) if shown else "none") + ".")
        gh = self._github()
        mine = str((self.essentials.get("identity") or {}).get("github") or "").strip()
        if gh and gh.get("connected"):
            who = f" as {gh['login']}" if gh.get("login") else ""
            lines.append(f"- GitHub is connected{who} (Settings, Connections).")
        elif gh is not None:
            lines.append("- GitHub is NOT connected. The chat shows a Connect GitHub button for it. "
                         "Never describe menus, settings or steps to connect.")
        if mine:
            lines.append(f"- Their GitHub profile link: {mine}.")
        lines.append("- This chat cannot list or browse all of the person's GitHub repositories. "
                     "It adds a project when they paste the repository link or describe it.")
        lines.append("- The Projects page (Projects in the left sidebar) can build a project for "
                     "this job with them, then check they can explain it with a short quiz "
                     "(Defend it) before it goes on the resume.")
        return "\n".join(lines)

    def _capability_answer(self, message: str) -> str:
        """A plain answer written from what the app really holds, for when the model's reply
        denied a capability the app has. Never claims what did not happen."""
        m = message or ""
        out = []
        resumes = [u for u in self.uploads if u.get("kind") == "resume"]
        if re.search(r"\b(upload\w*|attach\w*|file|pdf|resume|projects?|links?|linkedin)\b", m, re.I):
            if resumes:
                u = resumes[-1]
                found = []
                if u.get("projects"):
                    found.append(("your projects " if len(u["projects"]) > 1 else "your project ")
                                 + _and_list(u["projects"]))
                names = [_LINK_NAMES.get(k, k) for k in (u.get("links") or {})]
                if names:
                    found.append(f"your {_and_list(names)} link" + ("s" if len(names) > 1 else ""))
                out.append(f"Yes, I read {u.get('name')}" + (f" and found {' and '.join(found)}."
                                                              if found else "."))
                shown = self._shown_projects()
                from intake.links import same_title
                on = [p for p in u.get("projects") or [] if any(same_title(p, x) for x in shown)]
                if on:
                    out.append(f"{_and_list(on)} {'is' if len(on) == 1 else 'are'} on this resume now.")
                elif u.get("projects"):
                    out.append("They are saved to your profile.")
            elif self.uploads:
                out.append(f"I read {self.uploads[-1].get('name')}.")
            else:
                out.append("I don't have a file from you in this chat yet. Use the upload button "
                           "here and I'll read it.")
        if re.search(r"\b(github|repos?|repositor\w*)\b", m, re.I):
            gh = self._github()
            if gh and gh.get("connected"):
                who = f" as {gh['login']}" if gh.get("login") else ""
                out.append(f"Your GitHub is connected{who}. I can't list all your repositories from "
                           "this chat yet, so paste a repository link or tell me about a project and "
                           "I'll add it.")
            else:
                out.append(self.GITHUB_NOT_CONNECTED + " Or paste a repository link and I'll add it.")
                self._connect_due = True
            out.append("The Projects page can also build a project for this job with you and check "
                       "you can explain it with a short quiz before it goes on your resume.")
        return " ".join(out)

    def _no_false_limits(self, reply: str, message: str) -> str:
        """Replace a reply that claims the app cannot read files or GitHub (when it can, or
        when the honest answer is "not connected yet, here is where") with one written from
        the app's own state. Then the GitHub rule (_no_github_ask)."""
        hit = self._DENIES.search(reply or "")
        if hit:
            fixed = self._capability_answer(f"{message} {hit.group(0)}")
            if fixed:
                return fixed
        return self._no_github_ask(reply)

    # The intake model asked "if you have a LinkedIn or GitHub address, send it over" (Kofi's
    # D365 chat, 2026-11-10). GitHub is never typed into the chat: connected, it is never asked
    # for; not connected, the Connect GitHub button does it.
    _GITHUB_WORD = re.compile(r"\bgit\s?hub\b", re.I)
    _ASKS_FOR = re.compile(
        r"\b(?:send|share|give|paste|provide|drop|post|add|include|tell me|let me know|"
        r"what(?:'s|’s| is) your|do you have|if you have|got an?|have an?)\b", re.I)
    _GITHUB_IN_LIST = re.compile(
        r"\s*(?:,|\bor\b|\band\b|/)\s*(?:your\s+)?git\s?hub(?:\s+(?:link|address|url|profile|"
        r"username|handle|page))?\b|\bgit\s?hub(?:\s+(?:link|address|url|profile|"
        r"username|handle|page))?\s*(?:,|\bor\b|\band\b|/)\s*", re.I)
    _github_card_due = False

    def _no_github_ask(self, reply: str) -> str:
        """Take any ask for the person's GitHub out of a model reply: GitHub alone, the
        sentence goes; GitHub beside LinkedIn or a website, just GitHub goes. When GitHub is
        not connected and no username is known, the turn gets the Connect GitHub button
        (_state). A sentence that only mentions GitHub stays."""
        if not reply or not self._GITHUB_WORD.search(reply):
            return reply
        kept, dropped = [], False
        for sent in re.split(r"(?<=[.!?])\s+", reply):
            if self._GITHUB_WORD.search(sent) and self._ASKS_FOR.search(sent):
                rest = self._GITHUB_IN_LIST.sub(" ", sent)
                rest = re.sub(r"\s+([,.!?])", r"\1", re.sub(r"\s{2,}", " ", rest)).strip()
                dropped = True
                if not self._GITHUB_WORD.search(rest) and re.search(
                        r"\b(?:linkedin|website|portfolio|blog)\b", rest, re.I):
                    kept.append(rest)
                continue
            kept.append(sent)
        if not dropped:
            return reply
        out = " ".join(kept).strip()
        gh = self._github_view()
        if not (gh.get("connected") or gh.get("resume_login")):
            # The button goes under this reply only if the reply is really said (_state): a
            # reply the turn throws away (a build that asks something else first) brings none.
            self._github_card_due = out or True
        return out

    def _apply_memory_selection(self):
        """Recall -> decide (P1, Task 3). Record which of the person's experiences/projects/skills
        earn a place on the CV for THIS job and briefly why, surfaced in state so the person sees
        the reasoning and can override. Constraints ('do not mention X') are NOT applied here:
        they are enforced non-destructively at RENDER time (see _render_profile), so the durable
        saved profile is NEVER mutated and an exclusion is reversible by retracting the fact."""
        try:
            prefs = self._preferences()
        except Exception:
            prefs = []
        prefs = list(prefs) + self._choice_notes()   # so its "why" agrees with what code shows
        try:
            self.cv_selection = self.llm.select_for_cv(self.jd, self.profile, self.recalled, prefs) or {}
        except Exception:
            self.cv_selection = {"selected": [], "excluded": [], "summary": ""}

    def _avoid_token_sets(self) -> list:
        """Distinctive-token sets for each ACTIVE 'do not mention' constraint (a year, or a word
        >= 4 chars). Read fresh every call, so retracting a constraint takes effect on the next
        build with no lingering state."""
        try:
            prefs = self._preferences()
        except Exception:
            return []
        avoid = []
        for p in prefs:
            if p.get("type") != "constraint":
                continue
            val = str(p.get("value", "")).lower()
            if not re.search(r"do ?n['’]?t mention|do not mention|avoid|leave (?:off|out)|omit", val):
                continue
            m = re.search(r"(?:mention|avoid|omit|off|out)\s+(?:the\s+)?(.+)", val)
            toks = {t for t in re.findall(r"[a-z0-9]+", m.group(1) if m else val)
                    if (t.isdigit() and len(t) == 4) or len(t) >= 4}
            if toks:
                avoid.append(toks)
        return avoid

    @staticmethod
    def _item_blocked(item: dict, avoid: list) -> bool:
        # Match against the whole item, including role-nested title/dates/bullets (experiences are
        # {org, location, roles:[{title, dates, bullets}]}) and flat project shapes alike.
        parts = [str(item.get(k) or "") for k in ("org", "company", "title", "dates")]
        parts += [str(b) for b in (item.get("bullets") or [])]
        for r in (item.get("roles") or []):
            parts += [str(r.get(k) or "") for k in ("title", "dates")]
            parts += [str(b) for b in (r.get("bullets") or [])]
        itoks = set(re.findall(r"[a-z0-9]+", " ".join(parts).lower()))
        return any(a & itoks for a in avoid)

    def _render_profile(self) -> dict:
        """A deep COPY of the profile with items an active 'do not mention' constraint forbids
        removed, for assembly / render ONLY. self.profile (the durable, persisted material) is
        never mutated, so an excluded item stays saved and reappears once the constraint is
        retracted. With no active constraints this is just a copy (behavior unchanged)."""
        import copy
        prof = copy.deepcopy(self.profile)
        self._drop_hidden_lines(prof)
        avoid = self._avoid_token_sets()
        if not avoid:
            return prof
        for section in ("experience", "projects"):
            prof[section] = [it for it in (prof.get(section) or [])
                             if not self._item_blocked(it, avoid)]
        return prof

    def _restore_hidden(self, used: dict) -> dict:
        """After assembling from the render copy, re-attach the items a constraint hid (from the
        COMPLETE self.profile) so the profile we keep and PERSIST stays whole. The rendered CV in
        self.assembled already excludes them; only the durable profile is made complete again."""
        avoid = self._avoid_token_sets()
        if not avoid:
            return used
        used = dict(used or {})
        for section in ("experience", "projects"):
            hidden = [it for it in (self.profile.get(section) or [])
                      if self._item_blocked(it, avoid)]
            if hidden:
                used[section] = list(used.get(section) or []) + hidden
        return used

    @staticmethod
    def _role_key(org: str, title: str) -> tuple:
        norm = lambda s: re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()
        return (norm(org), norm(title))

    def _whole_profile_after_render(self, used: dict) -> dict:
        """Take the render's tailored WORDING without letting its TRIMMING stick.

        A render is a one-page artifact: it drops roles the job doesn't need and shortens
        bullets until the page fits. Assigning that result back to the durable profile
        made those cuts permanent -- every build quietly ate the person's history, so a
        role rendered with one bullet came back with one bullet forever, and the next
        job's tailoring had less to work with than the last. Across a batch of
        applications the profile erodes to nothing.

        So: keep every role and every bullet the profile already had, and adopt the
        tailored text only where the render actually produced a replacement.
        """
        rendered = self._restore_hidden(used)          # constraint-hidden items first
        master = self.profile or {}
        # A skill the page's capped Skills block left off stays in their saved skills.
        self._keep_dropped_skills(master.get("skills"), rendered.get("skills"))
        if not master.get("experience"):
            return rendered
        if not rendered.get("experience"):
            # A render that lost the whole section is a render bug, never a reason to
            # erase the person's history: keep the durable material as it was.
            whole = dict(rendered)
            whole["experience"] = master["experience"]
            return self._restore_choice_projects(whole)

        def _roles_of(entry: dict) -> list:
            return entry["roles"] if isinstance(entry.get("roles"), list) else [entry]

        tailored: dict[tuple, list] = {}
        for entry in rendered.get("experience") or []:
            for role in _roles_of(entry):
                key = self._role_key(entry.get("org"), role.get("title"))
                tailored[key] = list(role.get("bullets") or [])

        origins = getattr(self.assembled, "origins", None)

        def _norm(t) -> str:
            return re.sub(r"\s+", " ", str(t or "")).strip().lower()

        def _adopt(entry: dict, role: dict) -> dict:
            role = dict(role)
            original = list(role.get("bullets") or [])
            new = tailored.get(self._role_key(entry.get("org"), role.get("title")))
            if new and isinstance(origins, dict):
                # The page's bullets, as tailored (a split's parts and a bullet written for the
                # page included), then every bullet of theirs the page did not show. Matched by
                # where each page bullet came from, never by position: a page that left out the
                # third of four bullets used to save the fourth twice and lose the third
                # (Stanbic, 2026-11-10).
                shown = {_norm(origins.get(b, b)) for b in new}
                role["bullets"] = list(new) + [o for o in original if _norm(o) not in shown]
            elif new:
                # Tailored bullets replace the originals one for one; anything the
                # render trimmed off the end is carried over untouched.
                role["bullets"] = new + original[len(new):]
            return role

        merged = []
        for entry in master.get("experience") or []:
            if isinstance(entry.get("roles"), list):
                entry = dict(entry)
                entry["roles"] = [_adopt(entry, r) for r in entry["roles"]]
                merged.append(entry)
            else:
                merged.append(_adopt(entry, entry))   # flat entries stay flat

        whole = dict(rendered)
        whole["experience"] = merged
        return self._restore_choice_projects(whole)

    def _restore_choice_projects(self, whole: dict) -> dict:
        """A project this page left out stays in the durable profile, in its own place: one the
        person's choices hid, and one the build cut (the project cap or the one-page fit, each
        listed with Put back). The page is one resume; the saved profile is the person's
        material. Saving the page's projects as the profile used to make every cut permanent:
        an experienced person's third project went on the first build, the next went on
        another, and the saved profile ended with one project, so the next resume built from it
        could only show one (2026-12-01). With nothing left out this changes nothing."""
        from applicant.rules import project_id
        from tailoring.assembler import entry_label
        a = self.assembled
        ex = ((getattr(a, "choices_report", None) or {}).get("excluded") or {})
        cut = {str(t.get("label") or "").strip().lower()
               for t in (getattr(a, "trims", None) or [])
               if isinstance(t, dict) and t.get("kind") == "project"}
        if not any(str(k).startswith("project:") for k in ex) and not cut:
            return whole
        used = {project_id(p): p for p in (whole.get("projects") or []) if isinstance(p, dict)}
        out, placed = [], set()
        for p in (self.profile or {}).get("projects") or []:
            if not isinstance(p, dict):
                continue
            pid = project_id(p)
            if pid in used:
                out.append(used[pid])
                placed.add(pid)
            elif pid in ex or entry_label(p).strip().lower() in cut:
                out.append(p)
        # A project on the page the profile did not hold (never expected) is never lost here.
        out += [p for pid, p in used.items() if pid not in placed]
        whole = dict(whole)
        whole["projects"] = out
        return whole

    def _restore_saved_projects(self, base: dict) -> list[str]:
        """The person's own projects from their intake material (essentials) that the saved
        profile lost come back, each in its own place. The saved profile is the last page saved,
        and a page can hold fewer projects than the person has (a cap, the one-page fit, "leave
        X off this resume"); building the next resume from it alone left one project on a page
        whose floor is two (``assembler.PROJECTS_MIN``), with the others still on file
        (2026-12-01). The new resume's own selection then picks which to show for this job. A
        placeholder suggestion never comes back, nor anything when the person said they have
        no projects. Returns the names restored."""
        from intake.links import same_title
        if "projects" in (self.essentials.get("declined") or []):
            return []
        name = lambda p: str(p.get("org") or p.get("title") or p.get("name") or "").strip()
        link = lambda p: str(p.get("link") or p.get("url") or "").rstrip("/").lower()
        have = [p for p in (base.get("projects") or []) if isinstance(p, dict)]

        def known(p) -> bool:
            for q in have:
                if p.get("repo") and p.get("repo") == q.get("repo"):
                    return True
                if link(p) and link(p) == link(q):
                    return True
                if name(p) and name(q) and same_title(name(p), name(q)):
                    return True
            return False

        projects = list(base.get("projects") or [])
        back: list[str] = []
        for n, p in enumerate(self.essentials.get("projects") or []):
            if not isinstance(p, dict) or p.get("suggested") or not name(p) or known(p):
                continue
            if not any(str(b).strip() for b in p.get("bullets") or []):
                continue
            entry = dict(p)
            projects.insert(min(n, len(projects)), entry)
            have.append(entry)
            back.append(name(p))
        if back:
            base["projects"] = projects
        return back

    # ------------------------------------------------------------------ choices (brain, Phase 5)
    # "Show one of each depending on where I am applying" (docs/applicant-brain.md, sections 6
    # and 8). The person's saved choices for this kind of job decide which of their own roles
    # and projects this page shows; a switch on the builder's edit page changes this resume, and
    # ONE line then asks whether to keep the change for similar jobs. Nothing is learned without
    # a tap, and a choice never adds words. With no choices every path below is a no-op.
    def _rules_store(self):
        """The brain the person's choices live in: beside this session's memory file. Read for
        every build of this person (the unattended runs build under a scratch name for the same
        person); written only from the person's own taps."""
        p = str(getattr(self.memory, "db_path", "") or "")
        if not p or p == ":memory:":
            return None
        d = Path(p).parent
        if not (d / "applicant.db").exists():
            return None
        try:
            from applicant import migrate as _bm
            return _bm.ensure(d)
        except Exception:      # noqa: BLE001 - choices never break a build
            return None

    def _choice_notes(self) -> list:
        """The saved choices that fit this job, as plain sentences for ``select_for_cv`` (it
        explains the page; code decides it). Empty with no choices."""
        st = self._rules_store()
        if st is None:
            return []
        try:
            from applicant import rules as _R
            from applicant import scope as _Sc
            rules = _R.list_rules(st, status=_R.ACTIVE)
            if not rules:
                return []
            its = self._choice_items()
            return [{"type": "preference", "key": f"choice_{r['id']}", "value": _R.sentence(r, its)}
                    for r in _Sc.applicable(rules, self._job_labels(rules))]
        except Exception:      # noqa: BLE001
            return []

    def _new_build(self):
        """A fresh build of this resume: the one-line asks may come once more, and each project
        gets its GitHub link when the person's own material names the repository."""
        self._choice_asked = False
        self.choice_ask = None
        self.overlap_ask = None
        try:
            self._link_projects()
        except Exception:      # noqa: BLE001 - a link is a nicety, never a reason to fail a build
            pass

    def _choice_items(self) -> list:
        from applicant import rules as _R
        return _R.items(self.profile or {})

    def _job_labels(self, rules=None) -> dict:
        """This job's family, industry and company type (applicant/scope.py), worked out once per
        resume. The small model call runs only when a saved choice needs a label nothing else
        settled."""
        need = {r.get("scope_kind") for r in (rules or [])}
        cached = self._labels
        if cached is not None and not (("company_type" in need and cached.get("company_type") == "unknown"
                                        and not cached.get("_typed"))
                                       or ("industry" in need and not cached.get("industry")
                                           and not cached.get("_typed"))):
            return cached
        from applicant import scope as _Sc
        st = self._rules_store()
        lab = _Sc.labels(st, {"title": self.role, "company": self.company, "jd": self.jd},
                         sponsors=_Sc.sponsor_source(), llm=self.llm, rules=rules)
        if {"company_type", "industry"} & need:
            lab["_typed"] = True             # the model was asked (or need not be): ask once
        self._labels = lab
        return lab

    def _choices_plan(self):
        """The plan ``assemble_cv`` applies: the saved choices that fit this job, plus this
        resume's own switches. None when there are none (the page is exactly the scorer's)."""
        from applicant import rules as _R
        st = self._rules_store()
        its = self._choice_items()
        rules = []
        if st is not None:
            try:
                if its:
                    _R.sync_items(st, its)
                rules = _R.list_rules(st, status=_R.ACTIVE)
            except Exception:  # noqa: BLE001
                rules = []
        if not rules and not self.session_choices:
            return None
        lab = self._job_labels(rules) if rules else {}
        p = _R.plan(rules, lab, its, self.session_choices)
        return None if _R.empty(p) else p

    def _report(self) -> dict:
        return dict(getattr(self.assembled, "choices_report", None) or {})

    def _after_build(self):
        """After a build: the overlapping-roles question, asked once per pair (8.3)."""
        a = self.assembled
        if a is not None and getattr(a, "skill_inferred", None):
            self._skill_inferred = list(a.skill_inferred)
            self._skill_topics = list(getattr(a, "skill_topics", None) or [])
        if self.overlap_ask is not None or self.choice_ask is not None:
            return
        st = self._rules_store()
        if st is None:
            return
        from applicant import rules as _R
        try:
            shown = set(self._report().get("shown") or [])
            active = _R.list_rules(st, status=_R.ACTIVE)
            for a, b, _n in _R.overlapping_pairs(self._choice_items()):
                if a["id"] not in shown or b["id"] not in shown:
                    continue
                if _R.overlap_answer(st, a["id"], b["id"]):
                    continue
                if any(r["action"] == "apart" and sorted(r["items"]) == sorted([a["id"], b["id"]]) for r in active):
                    continue
                when = _R.years(a, b)
                _R.save_overlap_answer(st, a["id"], b["id"], "asked")    # asked once, ever
                self.overlap_ask = {
                    "a": a["id"], "b": b["id"],
                    "text": (f"You were at {a['label']} and {b['label']} at the same time"
                             + (f" ({when})" if when else "") + ". Show both, or one per job?")}
                return
        except Exception:      # noqa: BLE001
            self.overlap_ask = None

    def _offer_scope(self):
        from applicant import scope as _Sc
        return _Sc.offer(self._job_labels())

    def _make_ask(self, kind: str, action: str, items: list, names: list):
        """The ONE line under the preview after the person changed what this resume shows: keep
        it for similar jobs? Offered at the job's most specific known label. Not asked when a
        saved choice already says it, after "Just this time" in the last 30 days, or twice in one
        build."""
        if self._choice_asked:
            return
        st = self._rules_store()
        if st is None:
            return
        from applicant import rules as _R
        from applicant import scope as _Sc
        sc = self._offer_scope()
        company = (self.company or "").strip()
        if sc is None and not company:
            return
        kind_, val = sc if sc else ("company", company)
        if _R.said_once(st, _R.once_sig(action, items, kind_, val)):
            return
        for r in _R.list_rules(st, status=_R.ACTIVE):
            if r["action"] == action and r["items"] == items and r["scope_kind"] == kind_ and r["scope_value"] == val:
                return
        where = _Sc.words(kind_, val)
        other = "other " + where if kind_ != "company" else f"other {val} jobs"
        if kind == "hide":
            text = f"Hide {names[0]} for {other} too?"
        elif kind == "show":
            text = f"Show {names[0]} on {other} too?"
        else:
            text = f"Use {names[0]} instead of {names[1]} for {other}?"
        buttons = []
        if sc:
            buttons.append({"id": "scope", "label": f"Yes, {where}"})
            if company:
                buttons.append({"id": "company", "label": f"Only {company}"})
        else:
            buttons.append({"id": "company", "label": f"Yes, {company} jobs"})
        buttons.append({"id": "once", "label": "Just this time"})
        self.choice_ask = {"kind": kind, "action": action, "items": items, "text": text,
                           "scope_kind": kind_, "scope_value": val, "buttons": buttons}
        self.overlap_ask = None
        self._choice_asked = True

    @_locked
    def set_shown(self, item_id: str, show: bool):
        """The builder's "Show on this resume" switch: this resume shows (or leaves off) one of
        the person's roles or projects, then rebuilds. One line may ask to keep it for similar
        jobs."""
        its = {it["id"]: it for it in self._choice_items()}
        if item_id not in its or self.assembled is None:
            st = self._state(); st["choice_error"] = "That part of your resume is not on this page."
            return st
        want = "show" if show else "hide"
        ask = self.choice_ask
        if ask and ask.get("kind") in ("show", "hide") and ask.get("items") == [item_id] and ask["action"] != want:
            self.choice_ask, self._choice_asked = None, False      # the person undid it
            self.session_choices.pop(item_id, None)
        else:
            self.session_choices[item_id] = want
            self._make_ask(want, want, [item_id], [its[item_id]["label"]])
        self.dirty = True
        self._assemble()
        self._note_version("edit")
        return self._state()

    @_locked
    def swap_role(self, from_id: str, to_id: str):
        """"Swap for ...": this resume shows ``to_id`` instead of ``from_id`` (two roles whose
        dates overlap), then rebuilds; the line asks whether to do the same on similar jobs."""
        its = {it["id"]: it for it in self._choice_items()}
        if from_id not in its or to_id not in its or from_id == to_id or self.assembled is None:
            st = self._state(); st["choice_error"] = "Those roles are not on this resume."
            return st
        self.session_choices[from_id] = "hide"
        self.session_choices[to_id] = "show"
        self._make_ask("swap", "prefer", [to_id, from_id], [its[to_id]["label"], its[from_id]["label"]])
        self.dirty = True
        self._assemble()
        self._note_version("edit")
        return self._state()

    @_locked
    def answer_choice(self, answer: str):
        """The person's tap on the one line: ``scope`` (Yes, bank and finance jobs), ``company``
        (Only Acme Bank) or ``once`` (Just this time)."""
        ask, st = self.choice_ask, self._rules_store()
        if not ask or st is None:
            return self._state()
        from applicant import rules as _R
        from applicant import scope as _Sc
        saved = ""
        if answer in ("scope", "company"):
            kind, val = ((ask["scope_kind"], ask["scope_value"]) if answer == "scope"
                         else (_Sc.COMPANY, (self.company or "").strip()))
            label = next((b["label"] for b in ask.get("buttons") or [] if b["id"] == answer), "")
            rid = _R.add_rule(st, ask["action"], ask["items"], kind, val,
                              words=f"{ask['text']} {label}".strip(), source="builder",
                              source_ref=f"builder:{self.jobname}")
            self._born_rules.add(int(rid))
            rule = _R.get_rule(st, rid)
            saved = "Saved. " + _R.sentence(rule, self._choice_items()) if rule else ""
        elif answer == "once":
            _R.remember_once(st, _R.once_sig(ask["action"], ask["items"], ask["scope_kind"], ask["scope_value"]))
        self.choice_ask = None
        out = self._state()
        if saved:
            out["choice_saved"] = saved
        return out

    @_locked
    def answer_overlap(self, answer: str):
        """"Show both, or one per job?" ``both`` keeps both (never asked again for the pair);
        ``one`` saves an apart choice for every job and rebuilds."""
        ask, st = self.overlap_ask, self._rules_store()
        if not ask or st is None:
            return self._state()
        from applicant import rules as _R
        _R.save_overlap_answer(st, ask["a"], ask["b"], "one" if answer == "one" else "both")
        self.overlap_ask = None
        saved = ""
        if answer == "one":
            rid = _R.add_rule(st, "apart", [ask["a"], ask["b"]], "all", "", words=f"{ask['text']} One per job",
                              source="builder", source_ref=f"builder:{self.jobname}")
            rule = _R.get_rule(st, rid)
            saved = "Saved. " + _R.sentence(rule, self._choice_items()) if rule else ""
            self.overlap_ask = {"done": True}             # do not ask about another pair this build
            self.dirty = True
            self._assemble()
            self.overlap_ask = None
        out = self._state()
        if saved:
            out["choice_saved"] = saved
        return out

    @_one_voice
    @_locked
    def answer_proposal(self, token: str, save: bool, option: int = 0):
        """Save (or not) a choice read in this chat. Saved, it applies to this page at once."""
        st = self._rules_store()
        self.rule_proposals = [p for p in self.rule_proposals if p.get("token") != token]
        if st is None:
            return self._state()
        from applicant import rules as _R
        res = _R.answer_proposal(st, token, bool(save), int(option or 0))
        msg = ""
        if res.get("saved"):
            rule = _R.get_rule(st, res["rule_id"])
            msg = "Saved. " + _R.sentence(rule, self._choice_items()) if rule else "Saved."
            if self.assembled is not None:
                self.dirty = True
                self._assemble()
        elif res.get("ok"):
            msg = "Not saved. Say it another way, or set it on Your answers, under Resume choices."
        if msg:
            self._append("agent", msg)
        return self._state([msg] if msg else None)

    def _propose_rules(self, rows):
        """Choices the chat read (distill_memory's ``rules``), kept as chips with Save."""
        self._new_proposals = []
        st = self._rules_store()
        if st is None or not rows:
            return
        from applicant import rules as _R
        its = _R.items(self.profile if (self.profile or {}).get("experience") else (self.saved_profile or {}))
        try:
            new = _R.propose_from_chat(st, rows, its, "app", companies=[self.company] if self.company else [],
                                       ref=self._last_user_ref or "")
        except Exception:      # noqa: BLE001
            new = []
        self.rule_proposals.extend(new)
        self._new_proposals = new

    def _why(self, it: dict, rep: dict, rules: dict, its: list) -> str:
        """"Shown because ..." in plain words, or "" when only the job match decided."""
        from applicant import rules as _R
        from applicant import scope as _Sc
        iid = it["id"]
        ex = (rep.get("excluded") or {}).get(iid)
        pin = (rep.get("pins") or {}).get(iid)

        def where(rid):
            r = rules.get(int(rid or 0))
            return _Sc.words(r["scope_kind"], r["scope_value"]) if r else ""
        line = ""
        if ex:
            rid = ex.get("rule") or 0
            other = _R.label_of(ex.get("by") or "", its) if ex.get("by") else ""
            if not rid:
                line = "Hidden on this resume."
            elif ex.get("how") == "hide":
                line = f"Hidden for {where(rid)}." if where(rid) != "every job" else "Hidden on every resume."
            elif ex.get("how") == "prefer":
                line = f"Hidden for {where(rid)}: you show {other} instead."
            else:
                line = f"Hidden: you never show {other} and {it['label']} together."
        elif pin and iid in (rep.get("shown") or []):
            rid = pin.get("rule") or 0
            if not rid:
                line = "Shown on this resume."
            elif pin.get("how") == "lead":
                line = f"Leads this resume for {where(rid)}."
            else:
                line = f"Shown because you always show it for {where(rid)}."
        elif iid in (rep.get("dropped_pins") or []):
            line = "Not shown: your choices keep more roles than fit, so the most recent stay."
        beat = ((self._last_beat or {}).get(iid))
        if line and beat and int(beat) in rules:
            line += f" That beat your {where(beat)} choice."
        return line

    _last_beat: dict | None = None

    def _rename_items(self, before, after, back=None) -> list:
        """A role or project renamed on the page: its saved choices (and the brain's fact about
        it) follow the new name, and so do this resume's switches. Returns the (old, new) pairs."""
        from applicant import rules as _R
        if back is not None:
            pairs = [(n, o) for o, n in back]
        else:
            old = {it["pos"]: it["id"] for it in _R.items(before or {})}
            pairs = [(old[it["pos"]], it["id"]) for it in _R.items(after or {})
                     if it["pos"] in old and old[it["pos"]] != it["id"]]
        if not pairs:
            return []
        st = self._rules_store()
        for o, n in pairs:
            if o in self.session_choices:
                self.session_choices[n] = self.session_choices.pop(o)
            if st is not None:
                try:
                    _R.rename_item(st, o, n)
                except Exception:  # noqa: BLE001
                    pass
        return pairs

    def _record_render_profile(self) -> dict:
        """The material saved with the record (the Word export reads it): the constraint-filtered
        copy, minus what the person's choices left off this page."""
        prof = self._render_profile()
        ex = self._report().get("excluded") or {}
        if not ex:
            return prof
        from tailoring.assembler import choice_pool
        return choice_pool(prof, {"excluded": ex})

    def _record_application(self, rec_id) -> None:
        """The brain's history row for this application (section 5.4): the job's labels, what
        the page showed and which choices changed it; each such choice counts one more use."""
        st = self._rules_store()
        if st is None:
            return
        try:
            from applicant import rules as _R
            rep = self._report()
            lab = self._labels or self._job_labels()
            _R.record_application(st, rec_id, company=self.company or "", role=self.role or "",
                                  url=(self.source_job or {}).get("url") or "", labels=lab,
                                  shown=rep.get("shown") or [],
                                  applied=sorted(set(rep.get("applied") or []) | set(self._born_rules)))
        except Exception:      # noqa: BLE001 - history never blocks a save
            pass

    def choices_dict(self) -> dict:
        """For the builder's edit page: each role and project with its switch, its swap and why
        it is shown or not; the one line to answer; the choices read in chat."""
        from applicant import rules as _R
        rep = self._report()
        its = self._choice_items()
        st = self._rules_store()
        rules = {}
        if st is not None:
            try:
                rules = {int(r["id"]): r for r in _R.list_rules(st)}
            except Exception:  # noqa: BLE001
                rules = {}
        shown = set(rep.get("shown") or [it["id"] for it in its])
        plan = self._choices_plan() or {}
        self._last_beat = plan.get("beat") or {}
        out_items = []
        for it in its:
            row = {"id": it["id"], "pos": it["pos"], "kind": it["kind"], "label": it["label"],
                   "shown": it["id"] in shown, "why": self._why(it, rep, rules, its)}
            ex = (rep.get("excluded") or {}).get(it["id"]) or (rep.get("pins") or {}).get(it["id"])
            if ex and ex.get("rule"):
                row["rule"] = int(ex["rule"])
            if it["kind"] == "role" and row["shown"]:
                row["swap"] = [{"id": b["id"], "label": b["label"]} for a, b, _n in
                               [(x, y, n) if x["id"] == it["id"] else (y, x, n)
                                for x, y, n in _R.overlapping_pairs(its) if it["id"] in (x["id"], y["id"])]
                               if b["id"] not in shown]
            out_items.append(row)
        return {"items": out_items, "ask": self.choice_ask,
                "overlap": self.overlap_ask if (self.overlap_ask and not self.choice_ask) else None,
                "can_save": st is not None}

    # ------------------------------------------------------------------ versions (ui/versions.py)
    def _version_snap(self) -> dict | None:
        from ui import versions as _V
        a = self.assembled
        if a is None or not getattr(a, "profile_used", None):
            return None
        return _V.snapshot(self.profile, a.profile_used, self.session_choices, self.template_name,
                           getattr(self, "hidden_lines", None))

    def _note_version(self, kind: str = "edit") -> None:
        """The page changed and was kept: note it as a version of this resume ("orb" the Orb's
        build, "orb_more" what finishes it, "template" a template switch, "edit" anything the
        person did; consecutive edits collapse into one "Your edits"). Every path that changes
        the page calls this once it has kept the new page; inside a build, the build notes it
        when it ends (_builds)."""
        from ui import versions as _V
        if self._bt is not None:
            return
        snap = self._version_snap()
        if snap is None:
            return
        label = ""
        if kind == "template":
            label = str((self.manifest or {}).get("display_name") or self.template_name or "")
        try:
            self._versions, self._version_cur = _V.note(
                self._versions, self._version_cur, kind, snap, sections=self.sections,
                base=self._change_base if (kind in ("orb", "orb_more") or not self._versions) else None,
                label=label)
        except Exception:      # noqa: BLE001 - a version note never fails the edit it follows
            pass

    def versions_list(self) -> dict:
        """GET /api/session/versions: this resume's versions, newest first."""
        from ui import versions as _V
        if self.assembled is None:
            return {"ok": False, "error": "The resume isn't built yet.", "versions": []}
        if not self._versions:
            self._note_version("edit")         # a resume kept from before versions: the page now
        return {"ok": True, "versions": _V.public(self._versions, self._version_cur)}

    def _page_from_used(self, used: dict):
        """Print ``used`` exactly as it is in this template: the compile result when it is one
        page with no new overfull line, else None. The page on screen is not touched."""
        from tailoring.assembler import extract_preamble, render_cv
        from tailoring.compiler import compile_tex
        a = self.assembled
        try:
            pre = extract_preamble(self.template)
            tex = render_cv(pre, used, self.sections, headings=self.headings)
            res = compile_tex(render_cv(pre, used, self.sections, probe=True, headings=self.headings),
                              self.workdir, jobname=f"{self.jobname}-check")
        except Exception:      # noqa: BLE001
            return None
        base_over = self._overfull_base
        if base_over is None:
            base_over = getattr(getattr(a, "compile", None), "overfull_count", 0) or 0
        if not (res and res.ok and res.pages == 1 and (res.overfull_count or 0) <= base_over):
            return None
        return tex, res

    @_locked
    def version_restore(self, vid: str) -> dict:
        """POST /api/session/version_restore: put a version back on the page. It goes through
        the normal compile and must stay one page; the version on the page now is kept first,
        so a restore can itself be undone from the same list."""
        import copy as _copy
        from tailoring.assembler import TARGET_FILL, _rendered_cv_text
        from tailoring.keywords import build_coverage_report
        from ui import versions as _V
        if self.assembled is None:
            return self._refused("The resume isn't built yet.", restore_ok=False)
        self._note_version("edit")                 # the page you leave stays in the list
        v = _V.find(self._versions, str(vid or ""))
        if v is None:
            return self._refused("That version is no longer here.", restore_ok=False)
        if v["id"] == self._version_cur:
            st = self._state(); st.update({"restore_ok": True, "edit_ok": True})
            st["layout"] = self._layout_or_none()
            return st
        snap = v.get("snap") or {}
        before = (_copy.deepcopy(self.profile), _copy.deepcopy(self.session_choices),
                  self.assembled, self._written, self.dirty, self._overfull_base,
                  _copy.deepcopy(self.hidden_lines or []))
        self.profile = _copy.deepcopy(snap.get("profile") or self.profile)
        self.session_choices = _copy.deepcopy(snap.get("choices") or {})
        # the lines Hide had taken off that version's page (none on the main resume)
        self.hidden_lines = _copy.deepcopy(snap.get("hidden") or [])
        used = snap.get("used")
        done = None
        if used and str(snap.get("template") or "") == str(self.template_name or ""):
            done = self._page_from_used(_copy.deepcopy(used))
        if done is not None:
            tex, res = done
            a = _copy.copy(self.assembled)
            a.profile_used = _copy.deepcopy(used)
            a.tex_source = tex
            a.compile = res
            a.ok = True
            a.fill_ratio = res.fill_ratio
            a.status = ("underfull" if (a.fill_ratio is not None and a.fill_ratio < TARGET_FILL)
                        else "clean")
            a.fast_build = False
            try:
                a.coverage = build_coverage_report(self.jd, _rendered_cv_text(a.profile_used, self.sections),
                                                   a.profile_used, terms=list(a.coverage.all_terms))
            except Exception:  # noqa: BLE001 - the report is refreshed on the next build
                pass
            self.assembled = a
            self._install_full_build(res)
        else:
            # No printed page in the snapshot (the main resume), or another template: build the
            # page from the version's material, the normal way, with no rewording.
            self.dirty = True
            self._assemble()
            a = self.assembled
            if a is None or not a.ok or not a.compile or a.compile.pages != 1:
                (self.profile, self.session_choices, self.assembled, self._written, self.dirty,
                 self._overfull_base, self.hidden_lines) = before
                back = self._page_from_used(_copy.deepcopy(self.assembled.profile_used))
                if back is not None:
                    self._install_full_build(back[1])
                return self._refused("That version no longer fits on one page, so the page was "
                                     "left as it is.", restore_ok=False)
        on_page = {str(x) for _r, _e, r in _ranked(self.assembled.profile_used or {})
                   for x in r.get("bullets") or []}
        self._written = [w for w in self._written if w.get("bullet") in on_page]
        self.dirty = False
        self._version_cur = v["id"]
        if not snap.get("used"):
            # The main resume has no printed page of its own: remember the page it printed now,
            # so leaving it does not note that same page again as "Your edits".
            now = self._version_snap()
            if now is not None:
                v["sig"] = _V.signature(now, self.sections)
        self._persist()
        st = self._state()
        st.update({"restore_ok": True, "edit_ok": True, "restored": v["id"]})
        st["layout"] = self._layout_or_none()
        return st

    def version_compare(self, vid: str) -> dict:
        """GET /api/session/version_compare: every line that differs between a version and the
        page now, {ref, label, before, after} (ref None for a line no longer on the page)."""
        from ui import versions as _V
        v = _V.find(self._versions, str(vid or ""))
        if v is None or self.assembled is None:
            return {"ok": False, "error": "That version is no longer here.", "lines": []}
        snap = v.get("snap") or {}
        old_used = snap.get("used") or snap.get("profile") or {}
        now = self._page_refs()
        old = _V.page_lines(old_used, self.sections)
        lines = []
        for d in _V.diff_lines(old, now, only_shared_groups=not snap.get("used")):
            n, o = d["new"], d["old"]
            ln = n or o
            lines.append({"ref": (n or {}).get("ref"), "org": ln["org"], "section": ln["section"],
                          "index": ln["index"], "label": self._bullet_label(ln),
                          "before": (o or {}).get("text", ""), "after": (n or {}).get("text", "")})
        return {"ok": True, "id": v["id"], "kind": v.get("kind"), "label": v.get("label") or "",
                "at": v.get("at"), "lines": lines}

    def better_project(self) -> dict | None:
        """The project of theirs that fits this job better than one on the page (the projects
        verdict's [Swap it in], _project_verdict), while it is still open: not used, not "Keep
        mine", not already on the page. {token, name, terms, replaces, action}."""
        for tok, rec in reversed(list((self.action_tokens or {}).items())):
            if not isinstance(rec, dict) or rec.get("kind") != "swap_project" or rec.get("used"):
                continue
            if tok in (self._better_kept or []):
                continue
            entry = rec.get("entry") or {}
            name = str(rec.get("name") or entry.get("org") or entry.get("name") or "").strip()
            if not name or self._on_page(str(entry.get("org") or name)):
                continue
            return {"token": tok, "name": name, "terms": [str(t) for t in rec.get("terms") or []][:3],
                    "replaces": str(rec.get("drop_name") or ""),
                    "action": "swap" if rec.get("drop") else "add"}
        return None

    @_locked
    def keep_mine(self, token: str) -> dict:
        """"Keep mine" on the better-project card: the card goes for this resume; the page stays."""
        tok = str(token or "")
        if tok and tok not in self._better_kept:
            self._better_kept = list(self._better_kept or []) + [tok]
        return {"ok": True, "better_project": self.better_project()}

    # ------------------------------------------------------------------ gate
    def _effective_essentials(self) -> dict:
        """Essentials with every skeleton field backfilled from what's already on
        the built CV (``self.profile``) and the saved profile, so the gate CHECKS
        THE CV before asking, and never re-requests a location/date/degree that's
        already shown (e.g. a returning user whose stored essentials predate the
        location fields).

        (Phase 3) The applicant brain comes first: a contact detail, a role's dates or location,
        a school's date the brain holds (the details step, the extension, a resume import) lands
        in the essentials themselves, so the gate never asks for it and the resume shows it."""
        st = self._brain()
        if st is not None:
            ess = self.essentials
            if not isinstance(ess.get("identity"), dict):
                ess["identity"] = {}
            brain_backfill(ess["identity"], ess.get("education") or [], ess.get("experience") or [],
                           ess.get("projects") or [], st)
        e = {
            "identity": dict(self.essentials.get("identity") or {}),
            "education": [dict(x) for x in (self.essentials.get("education") or [])],
            "experience": [dict(x) for x in (self.essentials.get("experience") or [])],
            "projects": [dict(x) for x in (self.essentials.get("projects") or [])],
            "declined": list(self.essentials.get("declined") or []),
        }
        for src in (self.profile, self.saved_profile):
            if not src:
                continue
            ident, sedu, sexp, sproj = _flatten_profile(src)
            for f in ("name", "email", "phone", "address", "github", "linkedin", "blog"):
                if not str(e["identity"].get(f) or "").strip() and str(ident.get(f) or "").strip():
                    e["identity"][f] = ident[f]
            _backfill(e["education"], sedu, "school", ("school", "degree", "date", "location", "courses"))
            _backfill(e["experience"], sexp, "org", ("org", "title", "dates", "location"))
            _backfill(e["projects"], sproj, "org", ("org", "location", "dates"))
        # (Phase 3) then the applicant brain again, for what only the built or saved CV named
        brain_backfill(e["identity"], e["education"], e["experience"], e["projects"], st)
        _normalize_identity(e["identity"])
        _fill_project_locations(e["education"], e["experience"], e["projects"])
        return e

    def _missing_required(self) -> list[str]:
        e = self._effective_essentials()
        return _missing_skeleton(e["identity"], e["education"], e["experience"],
                                 e["projects"], e["declined"],
                                 identity_fields=self.identity_fields)

    def _missing_critical(self) -> list[str]:
        """Template-critical fields only, required even under a build override,
        because their absence breaks the template's form."""
        e = self._effective_essentials()
        return _missing_skeleton(e["identity"], e["education"], e["experience"],
                                 e["projects"], e["declined"], critical_only=True,
                                 identity_fields=self.identity_fields)

    def _gate(self) -> list[str]:
        """What to still ask for: template-critical fields ONLY.

        Drafting a resume is a marketing exercise the candidate owns and defends, not a
        deposition. The optional tier (address, links, courses, "do you have any ...")
        never breaks the template -- it only turns one resume into a five-round interview
        before anything renders, which is unusable when the goal is twenty applications in
        front of recruiters. Those gaps are now simply left out of the render and can be
        added by chat afterwards.

        Critical fields stay: a name, one contact, and the org/title/dates/location and
        school/degree/date that the template's layout is literally built around. Without
        those the page renders broken, which helps nobody.
        """
        return self._missing_critical()

    def _months_to_ask(self) -> list[tuple[str, str]]:
        """Entries in ANY dated section (Experience, Projects, Extracurricular) whose date
        is YEAR-ONLY, missing the template's full months, that we haven't already asked
        about, as (name, ask) pairs. Asked ONCE each: if unanswered, the build fills a
        flagged placeholder, so the gate can never loop. Every section is treated the same
        so dates are consistent across the whole CV."""
        asked = {a.lower() for a in (self.essentials.get("months_asked") or [])}
        eff = self._effective_essentials()
        out, seen = [], set()
        # (entries, date field, how the entry is named in the question)
        dated = (
            (eff.get("experience") or [], "dates", "your role at {n}"),
            (eff.get("projects") or [], "dates", "your project {n}"),
            (self.essentials.get("extracurricular") or [], "date", "{n}"),
        )
        for entries, field, phrase in dated:
            for j in entries:
                if not isinstance(j, dict):
                    continue
                # A personal / portfolio project has no employment dates and the template
                # prints none for it, so demanding start and end months for a GitHub repo
                # is asking for something that will never appear on the page -- and it was
                # re-asked every turn, stalling the build behind an unanswerable question.
                if j.get("link") or j.get("url") or j.get("personal"):
                    continue
                name = str(j.get("org") or j.get("title") or "").strip()
                key = name.lower()
                if (name and key not in asked and key not in seen
                        and date_lacks_month(str(j.get(field) or ""))):
                    seen.add(key)
                    out.append((name, f'the start and end month for {phrase.format(n=name)} '
                                f'(the template uses full months, e.g. "January 2021 - '
                                f'August 2023", not just the year)'))
        return out

    def _capture_dates(self, message: str):
        """A date answer to the months question ("feb 2026 to present") names a DATE but
        not the role, so, like locations, bind it to the experience role still missing
        its months. Only a real month+year answer is captured; a year-only reply isn't."""
        from tailoring.conform import extract_date_span
        msg = str(message or "").strip()
        if not msg:
            return
        got = extract_date_span(msg)   # pulls a date span out of a conversational reply
        if not (re.search(r"(?:19|20)\d\d", got) and not date_lacks_month(got)):
            return   # no usable full-month date in the reply
        low = msg.lower()
        # Any dated entry (Experience, Projects, Extracurricular) still missing its months.
        needy = []
        for section, field in (("experience", "dates"), ("projects", "dates"),
                               ("extracurricular", "date")):
            for j in self.essentials.get(section) or []:
                if isinstance(j, dict) and date_lacks_month(str(j.get(field) or "")):
                    needy.append((j, field))
        if not needy:
            return
        # Prefer the entry the person named in the reply; else the first still-needy one.
        target = next(((j, f) for j, f in needy
                       if str(j.get("org") or j.get("title") or "").strip()
                       and str(j.get("org") or j.get("title")).strip().lower() in low), needy[0])
        target[0][target[1]] = got

    # ---- deterministic section router (control plane) ------------------------------ #
    def _capture_section_moves(self, message: str):
        """Honor an EXPLICIT placement directive, "X is an extracurricular activity",
        "put X under projects", "X is a project not a job", by MOVING that entry to the
        named section, overriding the LLM's placement. The person's word is the policy;
        the move is pinned so a later re-extraction can't quietly undo it."""
        msg = str(message or "")
        low = msg.lower()
        if not _MOVE_INTENT.search(low):
            return
        target = next((sec for sec, kws in _SECTION_KEYWORDS if any(k in low for k in kws)), None)
        if not target:
            return
        for src in _MOVABLE_SECTIONS:
            if src == target:
                continue
            for e in list(self.essentials.get(src) or []):
                if isinstance(e, dict) and _entry_names_match(_entry_name(e), low):
                    self.essentials[src].remove(e)
                    self.essentials.setdefault(target, []).append(_to_section_shape(e, target))
                    self.essentials.setdefault("section_pins", {})[_entry_name(e).lower()] = target
                    self._enforce_section_pins()   # also cleans up any duplicate
                    return   # one explicit move per message

    def _enforce_section_pins(self):
        """Keep every explicitly-placed entry in the section the person chose, the
        extractor re-reads the whole history each turn and may re-misplace it, then
        de-duplicate each movable section by entry name (keep the richest copy)."""
        pins = self.essentials.get("section_pins") or {}
        for src in _MOVABLE_SECTIONS:
            for e in list(self.essentials.get(src) or []):
                tgt = pins.get(_entry_name(e).lower()) if isinstance(e, dict) else None
                if tgt and tgt != src:
                    self.essentials[src].remove(e)
                    self.essentials.setdefault(tgt, []).append(_to_section_shape(e, tgt))
        for sec in _MOVABLE_SECTIONS:
            self._dedupe_section(sec)

    def _dedupe_section(self, section: str):
        seen: dict[str, dict] = {}
        out: list[dict] = []
        for e in self.essentials.get(section) or []:
            if not isinstance(e, dict):
                out.append(e); continue
            k = _entry_name(e).lower()
            if not k:
                out.append(e); continue
            if k in seen:
                if len(e.get("bullets") or []) > len(seen[k].get("bullets") or []):
                    out[out.index(seen[k])] = e
                    seen[k] = e
                continue
            seen[k] = e
            out.append(e)
        self.essentials[section] = out

    def _classify_volunteer_extracurricular(self):
        """Conservative default: an experience entry whose NAME clearly marks it as
        volunteering ('(Volunteer)', 'vaccination drive', 'charity') moves to
        Extracurricular, UNLESS the person pinned it to Experience. Resume guidance
        says this placement is genuinely ambiguous, so it's keyed on explicit markers
        (never a formal job) and is always overridable by a directive."""
        pins = self.essentials.get("section_pins") or {}
        for e in list(self.essentials.get("experience") or []):
            if not isinstance(e, dict):
                continue
            nm = _entry_name(e)
            if pins.get(nm.lower()) == "experience":
                continue
            if _VOLUNTEER_SIGNAL.search(nm):
                self.essentials["experience"].remove(e)
                self.essentials.setdefault("extracurricular", []).append(
                    _to_section_shape(e, "extracurricular"))

    def _asked_for(self, key: str) -> bool:
        """Did the LAST agent turn ask for this item? Pending-question context lets a
        bare answer land without the literal cue word (obs #17)."""
        return any(key in str(g).lower()
                   for g in getattr(self, "last_missing", []) or [])

    def _capture_summary(self) -> str:
        """What the session ACTUALLY holds, straight from state, never the model's
        claim of what it did (obs #25: the narrator once said extras were 'locked in'
        while the state held nothing)."""
        e = self.essentials
        lines = ["Here's exactly what I have on file:"]
        for j in e.get("experience", []) or []:
            for r in (j.get("roles") or [j]):
                lines.append(f"• <b>{j.get('org', '?')}</b>: {r.get('title', '?')} "
                             f"({r.get('dates') or 'no dates'}), "
                             f"{len(r.get('bullets') or [])} bullet(s)")
        projs = e.get("projects", []) or []
        lines.append("• Projects: " + (", ".join(
            f"{p.get('org') or p.get('title') or '?'}"
            f"{' (linked)' if (p.get('link') or p.get('url')) else ''}"
            for p in projs) if projs else "none yet"))
        extra = e.get("extracurricular", []) or []
        lines.append("• Extracurricular: " + (", ".join(
            str(x.get("title") or "?") for x in extra) if extra else "none yet"))
        lines.append("• Interests: " + (str(e.get("interests") or "").strip() or "none yet"))
        edu = e.get("education", []) or []
        recent = _most_recent(edu) if edu else {}
        lines.append("• Courses: " + (str(recent.get("courses") or "").strip() or "none yet"))
        si = e.get("skills_input") or []
        if si:
            lines.append(f"• Stated skills: {len(si)} terms")
        dec = sorted(e.get("declined") or [])
        if dec:
            lines.append("• Skipped by your choice: " + ", ".join(dec))
        lines.append("If anything in that list is wrong or missing, tell me and I'll fix it.")
        return "<br>".join(lines)

    def _ask_missing(self, missing: list[str], lead=None, critical: bool = False):
        """Ask conversationally for what's still missing, a couple of fields at a
        time, acknowledging what was just answered, instead of dumping the whole
        list. The LLM phrases it; the same fields are still required underneath."""
        prev = getattr(self, "last_missing", [])
        answered = [m for m in prev if m not in missing]   # resolved since the last ask
        self.last_missing = list(missing)
        # Only acknowledge what was declined THIS turn, never re-say "we'll skip the
        # blog" on every subsequent message.
        cur_declined = set(self.essentials.get("declined", []) or [])
        new_declined = sorted(cur_declined - set(getattr(self, "last_declined", [])))
        self.last_declined = sorted(cur_declined)
        ask = ""
        if not self._narrating():          # in a turn, the turn's one message words the ask
            try:
                ask = str(self.llm.ask_missing(missing, answered, self.role, new_declined) or "").strip()
            except Exception:
                ask = ""
        if not ask:                                        # deterministic fallback
            take = missing[:2]
            joined = take[0] if len(take) == 1 else f"{take[0]}, and {take[1]}"
            ack = "Got it. " if answered else ""
            ask = f"{ack}Could you tell me {joined}?"
        self._fact("ask_missing", ask, ask=list(missing[:2]),
                   just_answered=answered or None, just_declined=new_declined or None,
                   note="ask for these (at most two), naturally; acknowledge what was just answered "
                        "or declined without praising a decline")
        msgs = list(lead or [])
        msgs.append(ask)
        self._append("agent", ask)
        self._persist()
        return self._state(msgs)

    # ------------------------------------------------------------------ upload
    @_one_voice
    @_locked
    def ingest_document(self, text: str, filename: str = "", links: list | None = None):
        """ONE upload path: read the file, decide what it is (CV / transcript /
        certificate), and route it, the person never has to say which button. Every
        upload is just an upload; we read it and figure out the rest. ``links`` are the
        file's link annotations (intake.cv_import.pdf_links), the real addresses behind
        anchor text such as "In" or "GitHub"."""
        kind = classify_document(text or "", filename)
        if kind == "transcript":
            return self.ingest_transcript(text, filename)
        if kind == "certificate":
            return self.ingest_certificate(text, filename)
        return self.ingest_resume(text, filename, links=links)

    @_one_voice
    def ingest_certificate(self, text: str, filename: str = ""):
        """Record an uploaded certificate as a real credential (added to the skills
        block's certifications). Raw file kept; clean summary to the diary."""
        self._append("user", f"[Uploaded certificate: {filename}]")
        name = _certificate_name(text, filename)
        self.uploads.append({"name": filename or "a certificate", "kind": "certificate",
                             "roles": [], "projects": [], "links": {}, "project_links": {},
                             "read": name or ""})
        if name:
            certs = self.essentials.setdefault("certifications", [])
            if name.lower() not in {c.lower() for c in certs}:
                certs.append(name)
        self._conform_essentials()
        self._persist()
        try:
            self.palace.remember_summary(
                f"Uploaded a certificate ({filename}); recorded certification: {name or 'unnamed'}.")
        except Exception:
            pass
        lead = ([f"I read {filename}, looks like a certificate, so I added "
                 f"“{name}” to your credentials."] if name else
                [f"I read {filename}, it looks like a certificate. What's the exact "
                 "certification name you'd like on the resume?"])
        return self.draft(lead=lead)

    @_one_voice
    @_locked
    def ingest_resume(self, text: str, filename: str = "", links: list | None = None):
        """Pre-fill the profile from an uploaded CV's extracted text: merge the
        structured facts into memory (the real store), write a CLEAN summary into
        the diary (never the raw/OCR'd text), then gate on the required skeleton.

        The upload is the NEWER truth for this application (2026-11-06: a returning person's
        older saved titles and empty projects outranked the resume they had just uploaded).
        So the file is read on its own, not merged by the model into the saved profile, and
        then folded in by code: the upload's roles, schools and projects are this
        application's; the saved profile only fills what the upload leaves blank. Projects
        and the real link addresses (from the PDF's link annotations, never the anchor
        text) come along. The session autosaves, so it is the saved profile next time."""
        from intake.links import (attach_project_links, clean_identity_links, links_note,
                                  projects_from_text, resume_links)
        self._append("user", f"[Uploaded resume: {filename}]")
        found = resume_links(links)
        blank = {"identity": {}, "education": [], "experience": []}
        source = (text or "") + links_note(links)
        try:
            out = self.llm.extract_intake("", blank, [{"role": "user", "content": source}],
                                          with_projects=True)
            up = _canonicalize_essentials(out.get("essentials") or {})
        except Exception:
            up = {}
        up = up if isinstance(up, dict) else {}
        # Projects: the model's reading, else the file's own Projects section read by code.
        projects = [_upload_project(p) for p in (up.get("projects") or []) if isinstance(p, dict)]
        projects = [p for p in projects if p.get("org")] or \
            [_upload_project(p) for p in projects_from_text(text or "")]
        attach_project_links(projects, found["projects"])
        for p in projects:
            if str(p.get("tools") or "").strip() and not str(p.get("location") or "").strip():
                p["location"] = p["tools"]    # the template's right-hand slot, as on the page
        up["projects"] = projects
        ident = dict(up.get("identity") or {})
        clean_identity_links(ident)
        ident.update({k: v for k, v in found["identity"].items() if v})
        up["identity"] = ident
        import copy as _copy
        facts_before = _copy.deepcopy(self.essentials)
        merged = _merge_upload(self.essentials, up)
        if merged.get("projects") and "projects" in (merged.get("declined") or []):
            merged["declined"] = [d for d in merged["declined"] if d != "projects"]
        # Drop fully-empty entries that extraction noise can introduce (so the gate
        # never asks about a phantom role/degree), and de-dupe so re-uploading or
        # uploading-then-retyping the same facts can't double an entry.
        merged["experience"] = _dedup_entries(
            [j for j in merged.get("experience", [])
             if any(str(j.get(k) or "").strip() for k in ("org", "title", "dates"))],
            ("org", "title", "dates"))
        merged["education"] = _dedup_entries(
            [d for d in merged.get("education", [])
             if any(str(d.get(k) or "").strip() for k in ("school", "degree", "date"))],
            ("school", "degree", "date"))
        merged.setdefault("override", self.essentials.get("override", False))
        self.essentials = merged
        # A title, employer or school their own uploaded resume states is theirs (when the file
        # says it in those words; a misread stays what it was).
        self._keep_fact_words(facts_before, text or "")
        # Keep the person's REAL bullet points from the uploaded CV, never drop them
        # and re-draft over real accomplishments (CLAUDE.md §8).
        self._attach_cv_bullets(text or "")
        # Capture the CV's REAL skills as source-of-truth so the skills block can't drift
        # into JD-shaped fabrications (validated later by _validate_skills).
        self._attach_cv_skills(text or "")
        self._conform_essentials()
        self._persist()
        read = self._note_upload(filename or "your resume", "resume", up, found)

        # Clean, tool-authored summary -> the diary. Raw text is NOT kept there.
        from datetime import date
        from intake.cv_import import summarize_import
        try:
            self.palace.remember_summary(summarize_import(self.essentials, filename, date.today().isoformat()))
        except Exception:
            pass

        lead = [f"I read {filename} and pulled in your details{read}." if filename else
                f"I read your resume and pulled in your details{read}.",
                "I saved them to your profile, so the next resume starts from them too."]
        return self.draft(lead=lead)   # draft() applies the tiered gate

    @_one_voice
    @_locked
    def add_from_upload(self, items: list, filename: str = ""):
        """(2026-12-17) What the person ticked and saved from a file's review in Maud's chat, for
        THIS resume (ui/uploads.py, "Use it for this job's resume"). Only the confirmed items,
        only added: a blank contact field is filled, a new role, school, project or skill joins,
        nothing is written over or removed. Then the resume is rebuilt, because the person asked
        for it with their Save; a file arriving never does that by itself."""
        e = self.essentials
        added = []
        for it in items or []:
            f, d = it.get("field"), it.get("data") or {}
            if f == "identity":
                ident = e.setdefault("identity", {})
                if not str(ident.get(d.get("key")) or "").strip():
                    ident[d["key"]] = d["value"]
                    added.append(it.get("label"))
            elif f == "experience":
                e.setdefault("experience", []).append(
                    {"org": d.get("org", ""), "location": d.get("location", ""), "title": d.get("title", ""),
                     "dates": d.get("dates", ""), "bullets": list(d.get("bullets") or [])})
                added.append(it.get("label"))
            elif f == "education":
                e.setdefault("education", []).append({k: d.get(k, "") for k in ("school", "degree", "date", "location", "courses")})
                added.append(it.get("label"))
            elif f == "projects":
                e.setdefault("projects", []).append(_upload_project(
                    {"org": d.get("title"), "dates": d.get("dates"), "link": d.get("link"),
                     "tools": d.get("tools"), "location": d.get("tools"), "bullets": d.get("bullets")}))
                if "projects" in (e.get("declined") or []):
                    e["declined"] = [x for x in e["declined"] if x != "projects"]
                added.append(it.get("label"))
            elif f == "skills":
                si = e.setdefault("skills_input", [])
                if str(d.get("term") or "").lower() not in {str(x).lower() for x in si}:
                    si.append(d["term"])
                    added.append(it.get("label"))
        e["experience"] = _dedup_entries(e.get("experience", []), ("org", "title", "dates"))
        e["education"] = _dedup_entries(e.get("education", []), ("school", "degree", "date"))
        self._conform_essentials()
        self._persist()
        added = [str(a) for a in added if a]
        if not added:
            return self._state([])
        src = f" from {filename}" if filename else ""
        return self.draft(lead=[f"I added {_and_list(added)}{src} to this resume."])

    def _note_upload(self, name: str, kind: str, up: dict, found: dict | None = None) -> str:
        """Remember what this session's upload held (the chat answers "did you see my
        projects?" from it), and return a short ", including ..." clause for the reply."""
        projects = [str(p.get("org") or "").strip() for p in (up.get("projects") or [])
                    if str(p.get("org") or "").strip()]
        ident = up.get("identity") or {}
        links = {k: ident.get(k) for k in ("linkedin", "github", "blog") if str(ident.get(k) or "").strip()}
        roles = [" at ".join(x for x in (str(j.get("title") or "").strip(), str(j.get("org") or "").strip()) if x)
                 for j in (up.get("experience") or []) if isinstance(j, dict)]
        self.uploads.append({"name": name, "kind": kind, "roles": [r for r in roles if r],
                             "projects": projects, "links": links,
                             "project_links": {str(p.get("org")): p.get("link")
                                               for p in (up.get("projects") or [])
                                               if p.get("link") and p.get("org")}})
        bits = []
        if projects:
            bits.append(("your projects " + _and_list(projects)) if len(projects) > 1
                        else f"your project {projects[0]}")
        names = [_LINK_NAMES.get(k, k) for k in links]
        if names:
            bits.append(f"your {_and_list(names)} link" + ("s" if len(names) > 1 else ""))
        return (", including " + " and ".join(bits)) if bits else ""

    def _attach_cv_bullets(self, text: str):
        """Pull each role's REAL bullet points out of the uploaded CV text and attach
        them to the matching experience entry, so real accomplishments are used
        rather than dropped and re-drafted. Engine-independent: works whether the
        extractor captured bullets or not, and only fills roles that have none.

        For every experience org, take the lines between that org and the next role/
        section heading, and keep the ones that read like accomplishments."""
        exp = self.essentials.get("experience", []) or []
        if not exp or not text:
            return
        lines = [ln.strip(" \t•*-, ●.") for ln in text.splitlines()]
        low_lines = [ln.lower() for ln in lines]
        orgs = [str(j.get("org") or "").strip() for j in exp]
        _HEAD = re.compile(r"^(education|experience|employment|skills|projects|"
                           r"certifications?|interests|summary|profile|references)\b", re.I)

        def _line_of(org: str) -> int:
            o = org.lower()
            return next((i for i, ll in enumerate(low_lines) if o and o in ll), -1)

        starts = sorted((i, k) for k, org in enumerate(orgs) if (i := _line_of(org)) != -1)
        for pos, (start, k) in enumerate(starts):
            j = exp[k]
            if [b for b in (j.get("bullets") or []) if str(b).strip()]:
                continue                                   # already has real bullets
            end = starts[pos + 1][0] if pos + 1 < len(starts) else len(lines)
            bullets = []
            for i in range(start + 1, end):
                ln = lines[i]
                if not ln or _HEAD.match(ln) or len(ln) < 12:
                    continue
                # An accomplishment reads like a sentence (has an action verb) and
                # isn't just another header/title line.
                if _ACTION_RE.search(ln) or ln.endswith((".", ";")) or len(ln.split()) >= 6:
                    b = ln[0].upper() + ln[1:]
                    bullets.append(b if b.endswith(".") else b + ".")
            if bullets:
                j["bullets"] = bullets[:4]

    _SKILL_HEAD = re.compile(r"^\s*(technical\s+skills|core\s+skills|key\s+skills|"
                             r"skills(?:\s*(?:&|and)\s+\w+)?|competencies)\s*:?\s*$", re.I)
    _SECT_HEAD = re.compile(r"\b(education|experience|employment|work\s+history|projects|"
                            r"certifications?|interests|summary|profile|references|awards|"
                            r"publications|languages|volunteer)\b", re.I)

    def _attach_cv_skills(self, text: str):
        """Pull the person's REAL skills out of an uploaded CV's SKILLS section into
        essentials['skills_input'] -- the source of truth for what they actually have.
        Without this the CV's skills would live only in the LLM's free-form draft, where
        JD-shaped fabrications creep in; capturing the real ones here lets the
        deterministic validator (_validate_skills) keep the CV to skills the person
        genuinely lists (CLAUDE.md 8: no unsupported skills)."""
        if not text:
            return
        lines = text.splitlines()
        n = len(lines)
        collected: list[str] = []
        i = 0
        while i < n:
            if self._SKILL_HEAD.match(lines[i].strip()):
                i += 1
                while i < n:
                    ln = lines[i].strip()
                    if not ln:
                        i += 1
                        continue
                    # Stop at the next section heading: a short, heading-like line
                    # (few words, no comma list) naming another CV section.
                    if len(ln) < 40 and "," not in ln and self._SECT_HEAD.search(ln):
                        break
                    if self._SKILL_HEAD.match(ln):
                        break
                    # A skills line often reads "Group: a, b, c" -- drop the group label,
                    # keep the individual comma/pipe-separated terms.
                    body = ln.split(":", 1)[1] if ":" in ln else ln
                    # never inside brackets: "Python (pandas, NumPy)" is one skill
                    for part in _split_outside_parens(body, r"[,;|•·/]"):
                        t = part.strip(" \t-, .").strip()
                        if t.count("(") != t.count(")"):
                            t = t.strip("()").strip()
                        if 1 < len(t) <= 40 and not t.endswith(".") and len(t.split()) <= 5:
                            collected.append(t)
                    i += 1
                continue
            i += 1
        if collected:
            existing = self.essentials.setdefault("skills_input", [])
            have = {s.lower() for s in existing}
            for t in collected:
                if t.lower() not in have:
                    existing.append(t)
                    have.add(t.lower())

    def _skill_source_text(self, page: bool = True) -> str:
        """The person's GENUINE material, used to validate the skills block -- every
        real signal EXCEPT the drafted skills block itself, so a fabricated skill can
        never validate itself. Their stated skills/certs, real experience bullets,
        education + courses, projects, and interests. ``page`` False leaves out the bullets
        only the built page holds (its tailored wording)."""
        e = self.essentials
        parts: list[str] = []
        parts += [str(s) for s in (e.get("skills_input") or [])]
        parts += [str(s) for s in (e.get("skills_left_off") or [])]
        parts += [str(c) for c in (e.get("certifications") or [])]
        for j in (e.get("experience") or []):
            parts.append(str(j.get("org", "")))
            for r in (j.get("roles") or [j]):
                parts.append(str(r.get("title", "")))
                parts += [str(b) for b in (r.get("bullets") or [])]
        for d in (e.get("education") or []):
            parts += [str(d.get("school", "")), str(d.get("degree", "")),
                      str(d.get("courses", ""))]
        for p in (e.get("projects") or []):
            parts.append(str(p.get("org", "") or p.get("title", "")))
            parts += [str(b) for b in (p.get("bullets") or [])]
            # (2026-12-23) The tools the person listed for their project are their own skills
            # (``_own_work_skills`` draws on them): the validator dropped JavaScript, AI agents
            # and LLMs from a selected block that the pool then had to put back.
            parts += [str(p.get(k) or "") for k in ("tools", "tech", "stack") if p.get(k)]
        parts.append(str(e.get("interests") or ""))
        # Real (non-drafted) bullets that only exist on the built profile also count.
        for x in (self.profile.get("experience") or []) if page else []:
            for r in (x.get("roles") or [x]):
                if not r.get("drafted_bullets"):
                    parts += [str(b) for b in (r.get("bullets") or [])]
        return "\n".join(parts)

    def _validate_skills(self):
        """Drop any skill the person's own material doesn't support (anti-fabrication,
        CLAUDE.md 8). This is the safety net that keeps the CV honest no matter what the
        LLM drafts: only genuinely-held skills appear; JD skills the person lacks are
        surfaced in the coverage report, never invented onto the page."""
        skills = self.profile.get("skills") or {}
        if not skills:
            return
        from tailoring.keywords import term_present
        from tailoring.linefit import split_terms
        src = self._skill_source_text()
        cleaned: dict[str, str] = {}
        for label, value in skills.items():
            kept = [t.strip() for t in split_terms(value)
                    if t.strip() and term_present(t.strip(), src)]
            if kept:
                cleaned[label] = ", ".join(dict.fromkeys(kept))
        # A skill from the person's OWN saved block that their material does not name leaves the
        # page but stays theirs, in their stated skills (as when the packer leaves one off); a
        # term only a draft put on the block is simply dropped.
        from tailoring.linefit import split_terms
        saved = (self.saved_profile or {}).get("skills")
        own = {t.lower() for v in (saved.values() if isinstance(saved, dict) else [])
               for t in split_terms(str(v))}
        if own:
            self._keep_dropped_skills(
                {lab: ", ".join(t for t in split_terms(str(v)) if t.lower() in own)
                 for lab, v in skills.items()}, cleaned)
        self.profile["skills"] = cleaned

    @_one_voice
    @_locked
    def ingest_transcript(self, text: str, filename: str = ""):
        """Read the REAL courses from an academic transcript and populate the
        most-recent degree's courses with the JD-relevant ones. Same storage rules
        as any upload: facts -> profile, CLEAN summary -> diary, raw file kept."""
        from datetime import date

        self._append("user", f"[Uploaded transcript: {filename}]")
        self.uploads.append({"name": filename or "a transcript", "kind": "transcript",
                             "roles": [], "projects": [], "links": {}, "project_links": {}})
        try:
            courses = self.llm.select_courses(self.jd, text or "")
        except Exception:
            courses = []
        from tailoring.conform import fit_courses
        edu = self.essentials.get("education", [])
        recent = _most_recent(edu) if edu else {}
        if courses and recent:
            existing = [c.strip() for c in str(recent.get("courses") or "").split(",") if c.strip()]
            # Keep only the most-relevant courses that fit ~2 lines, so the chat
            # message and the CV show the SAME list and it never runs to a 3rd line.
            recent["courses"] = fit_courses(", ".join(dict.fromkeys(existing + courses)))
            self.essentials["declined"] = [d for d in self.essentials.get("declined", []) if d != "courses"]
        self._persist()

        stamp = date.today().isoformat()
        summary = (f"User uploaded a transcript ({filename}) on {stamp}; courses populated: "
                   f"{', '.join(courses[:8])}." if courses else
                   f"User uploaded a transcript ({filename}) on {stamp}; no clear courses extracted.")
        try:
            self.palace.remember_summary(summary)
        except Exception:
            pass

        if not edu:
            note = ("Thanks, tell me your school and degree first, then I'll map these courses "
                    "under your most recent degree.")
            self._append("agent", note)
            return self._state([note])
        if not courses:
            note = ("I couldn't read clear courses from that transcript, you can list your "
                    "courses here, or tell me you'd rather skip the courses line.")
            self._append("agent", note)
            return self._state([note])
        lead = [f"I read {filename} and pulled your most JD-relevant courses: {recent.get('courses', '')}."]
        return self.draft(lead=lead)   # draft() applies the tiered gate

    def suggest_projects_flow(self):
        """Draft JD-matching sample projects as FLAGGED suggestions (persona
        reference) and offer help to actually build one. Flagged projects block
        finalization until the person replaces, builds, or removes them.

        Flag-off only, and retired with the flag (plan PR 10): with TAILOR_CHAT_AGENT on, ideas
        for this job come as a card the person builds from, and no placeholder ("suggested")
        project is ever written onto the page."""
        if self._agent_on():
            last = next((t.get("content") for t in reversed(self.history)
                         if t.get("role") == "user"), "") or "Build me a project for this job"
            return self._agent_reply(str(last))
        try:
            projs = self.llm.suggest_projects(self.jd) or []
        except Exception:
            projs = []
        for p in projs:
            p["suggested"] = True
        keep = [p for p in self.essentials.get("projects", []) if not p.get("suggested")]
        self.essentials["projects"] = keep + projs
        self.essentials["declined"] = [d for d in self.essentials.get("declined", []) if d != "projects"]
        self._persist()

        lead = ["Here are projects you could actually build to qualify for this role:"]
        for p in projs:
            lead.append(f"• <b>{p.get('org') or p.get('title', 'Project')}</b>, {p.get('how', '')}".strip())
        lead.append("I've added them as <b>clearly-marked suggestions</b>. Build one (even a small "
                    "version on public data and GitHub) and I'll swap it in. You must replace or "
                    "<b>remove</b> a suggested project before the resume can be saved or exported.")
        missing = self._missing_required()
        if missing:
            return self._ask_missing(missing, lead=lead)
        return self.draft(lead=lead)

    @_one_voice
    @_locked
    def remove_suggested_projects(self):
        """Drop all flagged placeholder projects and unblock finalization."""
        self.essentials["projects"] = [p for p in self.essentials.get("projects", [])
                                       if not p.get("suggested")]
        if self.profile:
            self.profile["projects"] = [p for p in self.profile.get("projects", [])
                                        if not p.get("suggested")]
        dec = set(self.essentials.get("declined", []))
        dec.add("projects")   # the person chose not to include a project
        self.essentials["declined"] = sorted(dec)
        if self.assembled is not None:
            self._assemble()
        self._persist()
        return self._state(["Removed the suggested project(s). You can add a real one anytime, "
                            "just tell me the project, its location, and dates."])

    @staticmethod
    def _empty():
        return {"identity": {}, "education": [], "experience": [],
                "skills": {}, "projects": [], "extracurricular": [], "interests": ""}

    def _preview_from_essentials(self):
        e = self.essentials
        return {
            "identity": dict(e.get("identity", {})),
            "education": [dict(x) for x in e.get("education", [])],
            "experience": [
                {"org": j.get("org", ""), "location": j.get("location", ""),
                 "roles": [{"title": j.get("title", ""), "dates": j.get("dates", ""), "bullets": []}]}
                for j in e.get("experience", [])
            ],
            "skills": {}, "projects": [], "extracurricular": [], "interests": "",
        }

    def preview(self):
        return self.profile if self.stage in ("review", "done") else self._preview_from_essentials()

    def _known_summary(self) -> str:
        e = self.essentials
        bits = []
        edu = e.get("education", [])
        if edu:
            d = edu[0]
            bits.append(f"{d.get('degree','a degree')} from {d.get('school','')}".strip())
        orgs = [j.get("org", "") for j in e.get("experience", []) if j.get("org")]
        if orgs:
            bits.append("roles at " + (", ".join(orgs[:3])))
        return "; ".join(b for b in bits if b) or "your background"

    def opening(self) -> str:
        role_phrase = f"the {self.role} role" if self.role else "this role"
        where = f" at {self.company}" if self.company else ""
        if self.returning:
            name = self.essentials.get("identity", {}).get("name", "")
            first = (" " + name.split()[0]) if name else ""
            text = (f"Welcome back{first}. I still have your background, {self._known_summary()}. "
                    f"Anything new or changed since last time, or should I tailor what I have to "
                    f"{role_phrase}{where}?")
            return self._fact("opening", text, returning=True, first_name=first.strip(),
                              background_on_file=self._known_summary(), job_role=self.role,
                              company=self.company,
                              ask="whether anything is new or changed since last time, or to "
                                  "tailor what is on file to this job")
        # (2026-12-21, Kofi) the opening asks for one thing, the resume, and the bubble under it
        # has one Upload button; someone without a file can still type in Maud's chat
        text = (f"I've read {role_phrase}{where}. <b>Upload your resume</b> "
                "(Word, PDF, PowerPoint, or a photo) and I'll pull in the details. I'll only "
                "ask about anything that's missing.")
        return self._fact("opening", text, returning=False, job_role=self.role, company=self.company,
                          ask="upload their resume (Word, PDF, PowerPoint, or a photo); if they "
                              "have none, they can tell you their name, schools and work history; "
                              "you only ask about what is missing")

    # ------------------------------------------------------------------ client state
    def _ats_note(self) -> str:
        """One line when the shipped PDF has something an ATS would not read
        (tailoring/ats_check.py), said once per set of findings."""
        ats = list(getattr(self.assembled, "ats_issues", None) or [])
        if not ats or ats == getattr(self, "_ats_told", None):
            return ""
        self._ats_told = ats
        return ("An applicant tracking system may not read all of this page: "
                + "; ".join(a.replace("ATS text layer: ", "") for a in ats[:2]) + ".")

    def _state(self, messages=None, extra=None, cards=None):
        s = {
            "phase": self.stage,
            # Chat cards (agent/resume_chat.py) under this turn's messages; each is also kept
            # on its history turn ("card") so a restored chat shows it again.
            "cards": list(cards or []),
            "role": self.role, "company": self.company,
            # Which template this CV is in. The person is no longer asked to choose one up
            # front (we read the JD, so we already know), which only works if the answer is
            # then visible and changeable. An unnamed default is the silent sticky state
            # this replaced.
            "template": self.template_name,
            "template_label": str((self.manifest or {}).get("display_name")
                                  or self.template_name or ""),
            "messages": messages or [],
            "preview": self.preview(),
            # The edit view shows exactly the sections this template prints, no more: a summary
            # the page never renders must not be offered for editing (seen 2026-10-08).
            "template_sections": list(self.sections or []),
            "step": "review" if self.stage in ("review", "done") else "details",
            "returning": self.returning,
            # (2026-12-21, Kofi) a new person with no background yet: Maud's opening asked for their
            # resume, so her bubble offers one Upload button (no answer box, no Send)
            "wants_resume": bool(not self.returning and not ((self.essentials or {}).get("experience")
                                                             or (self.essentials or {}).get("education"))),
            # A returning user with a real saved profile can build in ONE click,
            # no conversation, the autonomous "just build it" path (CLAUDE.md §4c).
            "can_autobuild": bool(self.returning and (self.saved_profile or {}).get("experience")
                                  and self.assembled is None and self.stage == "chatting"),
        }
        # While the required-sections question is open, the build button can do nothing but
        # ask again, so it is not offered. The UI offers "None, leave it off" instead (a real
        # decline of exactly these sections) and keeps the text box for a real answer.
        req_open = self._required_question_open()
        if req_open:
            s["can_autobuild"] = False
            s["required_open"] = [{"key": k, "label": lbl} for k, lbl
                                  in zip(req_open, self._required_labels(req_open))]
        if self.recalled:
            s["recalled"] = self.recalled
        if getattr(self, "posting_findings", ""):
            s["posting_findings"] = self.posting_findings
            self.posting_findings = ""
        note = self._ats_note()
        if note:
            s["ats_note"] = note
        if self.rule_proposals:
            s["rule_proposals"] = list(self.rule_proposals)
        # P1: why these choices, so the person sees the reasoning and can override on the page.
        if self.cv_selection and (self.cv_selection.get("selected")
                                  or self.cv_selection.get("excluded")):
            s["selection"] = self.cv_selection
        # Maud's open questions for this resume (None when there are none): every state carries
        # the key, so a state for another resume clears the last one's.
        try:
            s["asks"] = self.asks_dict()
        except Exception:      # noqa: BLE001 - the page works without them
            s["asks"] = None
        if self.assembled is not None:
            s["coverage"] = self.coverage_dict()
            s["review"] = self.review_dict()   # honest pre-send check (fabrication guard + fit)
            s["flags"] = self.title_flags()
            # Figures on the draft with no origin in the person's material: confirm or
            # strike before sending. Empty when every number traces back to them.
            s["fact_flags"] = list(getattr(self.assembled, "fact_flags", None) or [])
            # Keywords added through the coverage report, so the panel can offer undo links.
            s["keyword_actions"] = [{"term": a["term"], "kind": a["kind"], "label": a["label"]}
                                    for a in self.keyword_actions]
            # What tailoring did, worked out in code (tailoring/changes.py), never by the model.
            try:
                s["changes"] = self.changes_dict()
            except Exception:  # noqa: BLE001 - the page works without its change list
                s["changes"] = None
            # What the one-page fit cut, each with "Put back" (re-runs the fit check).
            from tailoring.changes import public_trim
            s["trims"] = [public_trim(t) for t in (getattr(self.assembled, "trims", None) or [])]
            # One-click refine chips from the coverage gaps the person's material supports:
            # "Work in Kubernetes" runs the "Add this keyword" path. Made here from the report,
            # with no model call.
            s["refine"] = self.refine_chips(s.get("coverage"))
            s["pdf"] = f"/api/cv.pdf?job={self.jobname}&v={self._pdf_v}"
            try:
                s["choices"] = self.choices_dict()
            except Exception:  # noqa: BLE001 - the page works without its switches
                pass
            s["one_page"] = bool(self.assembled.ok and self.assembled.compile.pages == 1)
            # The workspace's Saved tab: a project of theirs that fits this job better, on top.
            s["better_project"] = self.better_project()
            s["apply"] = self.apply_target()     # the footer's Apply (ui/app.py session_apply)
            # Flagged placeholder projects block finalization until resolved.
            sugg = self._suggested_projects()
            if sugg:
                s["suggested_projects"] = sugg
                s["blocked_finalize"] = True
        if extra:
            s.update(extra)
        # A model reply asked for the person's GitHub while it is not connected (_no_github_ask):
        # the Connect GitHub button instead, once, unless this turn already shows one.
        due = self._github_card_due
        if due and s["messages"]:
            self._github_card_due = False
            said = due is True or any(str(due) in str(m) for m in s["messages"])
            if said and not any(self._connect_buttons(c) for c in s["cards"]):
                from agent.resume_chat import connect_card
                card = connect_card()
                self._fact("github_not_connected", self.GITHUB_NOT_CONNECTED,
                           github="not connected and no username known",
                           point_to="the Connect GitHub button below; once connected you check "
                                    "their repos for this job by yourself")
                self._append("agent", self.GITHUB_NOT_CONNECTED)
                self.history[-1]["card"] = card
                s["messages"] = list(s["messages"]) + [self.GITHUB_NOT_CONNECTED]
                s["cards"].append(card)
        # A build told in the chat by a helper (add_projects inside a chat turn) rides on the
        # first state after it; a build's own state gets it from _builds.
        if self._pending_build is not None and self._bt is None:
            s["build"], self._pending_build = self._pending_build, None
        return s

    def _suggested_projects(self) -> list[str]:
        return [str(p.get("org") or p.get("title") or "Project")
                for p in (self.profile.get("projects") or []) if p.get("suggested")]

    _pdf_v = 0
    # The job-terms pass (_place_job_terms): the job's terms put on the page because the person's
    # material backs them, each with its evidence, and the job it last ran for.
    inferred_terms: list = []
    _terms_placed_for = ""
    _terms_result: dict = {}
    _saved_v = None              # the page version Accept & Save last saved (accept)
    _bt = None              # the build being told in the chat (_builds)
    _pending_build = None   # a helper's build, carried by the next state
    _turn = None            # the chat turn being said in one message (_one_voice)

    # -- one voice: the code decides what is said, the AI says it (agent/narrate.py) ------ #
    def _voice_on(self) -> bool:
        """The turn's message is written by the model: narration on, a model that narrates,
        and someone reading (an unattended auto-apply build has nobody in the chat)."""
        from agent.narrate import enabled
        return (enabled() and callable(getattr(self.llm, "narrate", None))
                and not self.essentials.get("unattended"))

    def _narrating(self) -> bool:
        """Inside a turn whose message the model writes: a helper that would word a line with its
        own model call (a question for more material) leaves the wording to that one message."""
        return self._turn is not None and self._voice_on()

    def _fact(self, kind: str, text: str, exact=None, **facts) -> str:
        """A fixed line said in this turn, as a brief item: what it is (``kind``), the facts the
        written message must state (``exact`` verbatim), and the line itself as the fallback.
        Returns the line, so the caller says it exactly as before."""
        if text and self._turn is not None:
            from agent.narrate import item
            self._turn["items"][text] = item(kind, text, exact, **facts)
        return text

    def _model_said(self, text: str) -> str:
        """A line a model wrote for this turn (the intake's reply, the agent's answer)."""
        if text and self._turn is not None:
            self._turn["model"].add(text)
        return text

    _voice_log: list = []
    _ASK_MARKS = {"ask_required": "required", "nudge_required": "required"}

    def _speak(self, turn: dict, out):
        """The end of a turn (_one_voice): everything the app said in it becomes ONE message.
        Returns ``out`` with that message, its cards, and the build's row before it."""
        from agent import narrate as _N
        st = out if isinstance(out, dict) and "phase" in out else None
        h0 = min(int(turn["h0"]), len(self.history))
        said_rows = [t for t in self.history[h0:] if isinstance(t, dict)
                     and t.get("role") == "agent" and not t.get("build")]
        said = [str(m) for m in ((st or {}).get("messages") or []) if str(m or "").strip()]
        for t in said_rows:
            c = str(t.get("content") or "")
            if c.strip() and c not in said:
                said.append(c)
        if not said:
            return out
        cards: list = []
        for t in said_rows:
            for c in (t.get("cards") or ([t["card"]] if t.get("card") else [])):
                if isinstance(c, dict) and not any(c is x for x in cards):
                    cards.append(c)
        for c in (st or {}).get("cards") or []:
            if isinstance(c, dict) and not any(c is x for x in cards):
                cards.append(c)
        model = turn["model"]
        rec = (st or {}).get("build") or next(
            (t["build"] for t in self.history[h0:] if isinstance(t, dict) and t.get("build")), None)
        log = {"turn": len(self.history), "lines": len(said), "narrated": False}
        if len(said) == 1 and said[0] in model:
            final = said[0]                   # one model reply already: the AI said it
        else:
            items = [turn["items"].get(m) or _N.item("reply_draft" if m in model else "note", m)
                     for m in said]
            if rec:
                items.insert(0, _N.item("build", "", summary=rec.get("summary"),
                                        what_changed=list(rec.get("items") or [])[:4]))
            if self._voice_on():
                context = (self.prior_history + [t for t in self.history if not any(
                    t is r for r in said_rows)])
                res = _N.narrate(self.llm, items, context, message=turn.get("message") or "",
                                 role=self.role, company=self.company)
            else:
                res = {"text": _N.fallback(items), "ok": False, "why": "off", "usage": None}
            final = res["text"]
            if res["ok"]:
                final = self._voice_checks(final, items, turn, cards)
                if not final:
                    res["ok"], res["why"], final = False, "checks", _N.fallback(items)
            log.update({"narrated": bool(res["ok"]), "why": res.get("why") or "",
                        "usage": res.get("usage"), "secs": res.get("secs"),
                        "kinds": [i.get("kind") for i in items]})
            final = final or _N.fallback(items) or said[-1]
        # Whatever wrote the message (the model's one reply, the narrator, the fallback), a claim
        # that something went into a named section is held to the page.
        final = self._section_claims_fix(final, turn)
        # ... and a claim that a field is missing from the page ("your roles have no titles or
        # dates") is held to the rendered page too.
        final = self._missing_claims_fix(final)
        self._voice_log = (list(self._voice_log) + [log])[-50:]
        _voice_logger(log)
        entry = {"role": "agent", "content": final}
        # Which code-decided questions this message asked, so a reply can be read as the answer
        # to it whatever words the AI used (_last_agent_said).
        asked = sorted({self._ASK_MARKS[i["kind"]] for i in turn["items"].values()
                        if i.get("kind") in self._ASK_MARKS and i.get("point") in said})
        if asked:
            entry["asked"] = asked
        if cards:
            entry["card"] = cards[0]
            if len(cards) > 1:
                entry["cards"] = cards
        keep = [t for t in self.history if not any(t is r for r in said_rows)]
        self.history[:] = keep + [entry]
        try:
            self.palace.remember_turn("agent", final)
        except Exception:  # noqa: BLE001
            pass
        self._persist()
        if st is not None:
            st["messages"] = [final]
            st["cards"] = cards
            if st.get("build"):
                st["build_at"] = 0
        return out

    def _voice_checks(self, text: str, items: list, turn: dict, cards: list) -> str:
        """The written message under the chat's own rules: "share your GitHub" becomes the Connect
        GitHub button while it is not connected (the button goes under the message), and a claim
        that something was saved, added, changed or filled when nothing changed in this turn
        throws the message away (empty: the fallback is said instead)."""
        from agent import narrate as _N
        from agent.resume_chat import connect_card
        if _N.claims_change(text) and self._pdf_v == turn["v0"] \
                and self._material_sig() == turn["sig"] and not self._said_done(items):
            return ""
        shared, hit = _N.share_to_connect(text)
        if hit:
            gh = self._github_view()
            if not (gh.get("connected") or gh.get("resume_login")):
                text = shared
                if not any(self._connect_buttons(c) for c in cards):
                    cards.append(connect_card())
        return text

    # Section names as a message may say them -> the profile key, beside the template's own
    # headings (self.headings), for checking an "added to your X section" claim against the page.
    _SECTION_NAMES = {"extracurricular": "extracurricular", "extracurriculars": "extracurricular",
                      "activities": "extracurricular", "leadership": "extracurricular",
                      "interests": "interests", "additional information": "interests",
                      "skills": "skills", "technical skills": "skills", "projects": "projects",
                      "experience": "experience", "work experience": "experience",
                      "education": "education", "summary": "summary",
                      "professional summary": "summary", "certifications": "certifications"}

    def _section_key(self, label: str) -> str | None:
        """The profile key a section name in a message refers to, or None for a name that is
        not one of the resume's sections."""
        low = re.sub(r"\s+", " ", str(label or "").replace("&", "and")).strip().lower()
        heads = self.headings if isinstance(self.headings, dict) else {}
        for k, h in heads.items():
            h = str(h or "").replace("\\&", "and").replace("&", "and").replace("\\", "").strip().lower()
            if h and h == low:
                return k
        return self._SECTION_NAMES.get(low)

    def _section_shown(self, key: str) -> bool:
        """True when the page (the built profile, else what is on file for the next build) holds
        that section with something in it."""
        if self.sections and key not in self.sections and key != "certifications":
            return False
        a = self.assembled
        src = (getattr(a, "profile_used", None) or {}) if a is not None else (self.profile or {})
        v = src.get(key)
        if not v and a is None:
            v = (self.essentials or {}).get(key)
        if isinstance(v, dict):
            return any(str(x or "").strip() for x in v.values())
        if isinstance(v, list):
            return any((x if isinstance(x, dict) else str(x or "").strip()) for x in v)
        return bool(str(v or "").strip())

    def _section_claims_fix(self, text: str, turn: dict | None = None) -> str:
        """Every "I've added them to your Extracurricular section" in the message, checked
        against the page: a section that is still empty gets the truth in that sentence's place
        (agent/narrate.section_not_added). Kofi's answer was dropped and the AI said it had been
        added (2026-11-10)."""
        from agent import narrate as _N
        for sent, label in _N.section_claims(text):
            key = self._section_key(label)
            if key is None or self._section_shown(key):
                continue
            text = text.replace(sent, _N.section_not_added(label, (turn or {}).get("message") or ""))
        return text

    def _page_facts(self) -> dict:
        """What the rendered page (the current build's ``profile_used``) really holds, field by
        field: the facts the chat may state about it, and the test every "your roles have no
        titles" claim must pass before it is shown."""
        used = getattr(self.assembled, "profile_used", None) if self.assembled is not None else None
        if not isinstance(used, dict):
            return {}
        roles = page_roles(used.get("experience") or [])
        ident = dict(used.get("identity") or {})
        edu = [e for e in used.get("education") or [] if isinstance(e, dict)
               and (e.get("school") or e.get("degree"))]
        projs = [p for p in used.get("projects") or [] if isinstance(p, dict)
                 and (p.get("org") or p.get("title") or p.get("name"))]
        return {
            "roles": len(roles),
            "roles_without_title": [r["org"] or "a role" for r in roles if not r["title"]],
            "roles_without_dates": [(r["title"] or r["org"] or "a role") for r in roles if not r["dates"]],
            "roles_without_location": [(r["title"] or r["org"] or "a role") for r in roles
                                       if not r["location"]],
            "has_email": bool(str(ident.get("email") or "").strip()),
            "has_phone": bool(str(ident.get("phone") or "").strip()),
            "education": len(edu),
            "projects": len(projs),
        }

    def _missing_field_shown(self, field: str, facts: dict) -> bool:
        """Is ``field`` (a narrate.missing_claims field) on the page in full, so a claim that it
        is missing is false?"""
        if not facts:
            return False
        return {"titles": facts["roles"] > 0 and not facts["roles_without_title"],
                "dates": facts["roles"] > 0 and not facts["roles_without_dates"],
                "locations": facts["roles"] > 0 and not facts["roles_without_location"],
                "email": facts["has_email"], "phone": facts["has_phone"],
                "education": facts["education"] > 0, "projects": facts["projects"] > 0,
                "experience": facts["roles"] > 0}.get(field, False)

    def _missing_claims_fix(self, text: str) -> str:
        """Every sentence that says a field is missing from the page ("Your roles have no titles
        or dates"), checked against the rendered page: a false one is dropped, with the ask that
        rode on it and any question that comes back to it (Kofi, 2026-11-11)."""
        from agent import narrate as _N
        claims = _N.missing_claims(text)
        if not claims:
            return text
        facts = self._page_facts()
        false_fields: set = set()
        false_sents: set = set()
        by_sent: dict = {}
        for sent, field in claims:
            by_sent.setdefault(sent, []).append(field)
        for sent, fields in by_sent.items():
            # A sentence is false when every field it calls missing is on the page.
            if all(self._missing_field_shown(f, facts) for f in fields):
                false_sents.add(sent)
                false_fields |= set(fields)
        if not false_sents:
            return text
        return _N.drop_claims(text, false_fields, false_sents) or POLITE_DONE

    # Brief kinds that report something the app did in this turn, so the message may say so even
    # when the page itself did not change (a saved choice, a project build started).
    _DONE_KINDS = ("added_projects", "added_from_github", "passed_quiz", "build_started",
                   "keep_choice", "note", "github_connected", "interests_merged")

    def _said_done(self, items: list) -> bool:
        return any(i.get("kind") in self._DONE_KINDS for i in items)

    @_one_voice
    def start(self):
        # (2026-11-26) Once per session: a second start (a repeated request, a double click) never
        # adds or narrates another opening; it answers with the chat as it stands.
        if any(t.get("role") == "agent" for t in (self.history or [])):
            return self._state()
        # Recall the most relevant prior statements for THIS job from the diary (keyword
        # overlap), on every entry point (New CV and Tailor-from-job both land here).
        self.recalled = self.palace.recall(f"{self.role} {self.company} {self.jd[:200]}")
        # (2026-11-26) A pasted link was read first (sourcing/posting_read.py): one line says
        # which job the resume is tailored to, before the opening.
        said = []
        note = str(getattr(self, "posting_note", "") or "").strip()
        if note:
            self._append("agent", note)
            said.append(note)
        text = self.opening()
        self._append("agent", text)
        return self._state(said + [text])

    # ------------------------------------------------------------------ conversation turn
    def submit(self, message: str):
        with self.lock:
            return self._submit(message)

    @_one_voice
    def _submit(self, message: str):
        message = (message or "").strip()
        if not message:
            return self._state()
        if self._turn is not None:
            self._turn["message"] = message
        # Did the agent answer the last turn? Then a follow-up question ("None of them is strong.
        # What do you suggest?") is part of that conversation, even without a GitHub or project
        # word in it, and must not fall back to the intake's next field question.
        followup, self._agent_spoke = bool(getattr(self, "_agent_spoke", False)), False
        self._github_card_due = False
        self._append("user", message)

        # "Check my GitHub" (the offer's button sends this exact line): the check itself, not a
        # model's choice of it. A typed "check my github" stays with the intake and the agent.
        if self._agent_on() and self._is_check_github(message):
            return self._check_github()
        # "add 2 github projects": the add itself, before the intake's extractor or enrichment
        # can take it as material ("send me the repo links", Kofi, 2026-11-09). Ranked for this
        # job, the top N that fit added like the card's button, even while an intake answer is
        # pending. A pasted list or link, or a described project, is not such a request.
        if self._agent_on():
            from agent.resume_chat import github_add_count
            n_add = github_add_count(message)
            if n_add:
                return self._add_from_github(n_add)

        # "Are we done with this resume?": a checklist read from the page, with the job's
        # supported terms put on it and the projects judged first (never a guess).
        if self.assembled is not None:
            from agent.resume_chat import asks_done
            if asks_done(message):
                return self._done_reply()

        # Flagged-placeholder project controls.
        if _wants_remove_suggested(message) and self._suggested_projects():
            return self.remove_suggested_projects()
        if _wants_project_ideas(message):
            # With the agent on, ideas for THIS job come as a card the person builds from
            # (suggest_projects_for_jd); no placeholder project goes on the page.
            if self._agent_on():
                return self._agent_reply(message)
            return self.suggest_projects_flow()

        # A read request, answered FROM STATE before anything can consume it as an
        # answer to the pending question (obs #11/#25: this exact request was once
        # swallowed by the queue while the narrator claimed things state didn't hold).
        if _wants_capture_summary(message):
            note = self._capture_summary()
            self._append("agent", note)
            self._persist()
            return self._state([note])

        # Always read the message first. A user often supplies their details AND
        # opts out in the same breath ("…just build with what you have"), extract
        # before acting on the override so the build uses what they just gave, not
        # an empty profile.
        declined_now: list[str] = []
        material_before = self._material_sig()
        prior_projects = [dict(p) for p in (self.essentials.get("projects") or [])]
        prior_education = [dict(d) for d in (self.essentials.get("education") or [])]
        import copy as _copy
        facts_before = _copy.deepcopy(self.essentials)
        out = self.llm.extract_intake(self.jd, self.essentials, self.history)
        merged = _canonicalize_essentials(out.get("essentials") or self.essentials)
        for k in ("identity", "education", "experience"):
            merged.setdefault(k, self.essentials.get(k, {} if k == "identity" else []))
        # Preserve everything the extractor doesn't manage, gate state (declined,
        # projects, override) AND enrichment state (enrich_asked/_done, skills_input,
        # certifications, interests, extracurricular), so it's never dropped and we
        # don't re-ask what's already been offered or answered. Session state is
        # AUTHORITATIVE for these keys: the extractor re-emits the whole bag and
        # often echoes them back empty, and a setdefault let that echo win, silently
        # wiping skills/interests/extracurricular on any later message. Keep the
        # extractor's copy only when the session genuinely has nothing.
        def _blank(x):
            return x is None or x == "" or x == [] or x == {}
        for k, v in self.essentials.items():
            if k not in ("identity", "education", "experience"):
                if not _blank(v) or _blank(merged.get(k)):
                    merged[k] = v
        self.essentials = merged
        self._keep_fact_words(facts_before, message)
        # The extractor re-emits education/projects each turn but often WITHOUT fields it
        # doesn't manage (transcript courses, chat-captured projects), so carry those
        # forward, or they'd be silently wiped on the next message.
        self._preserve_projects(prior_projects)
        self._preserve_education_extras(prior_education)
        self._capture_projects(message)      # explicit "add these projects: …" lists
        self._apply_side_channels(message)   # declines ("no github") + inline courses
        self._conform_essentials()           # full-month dates + full degrees in every view
        # A pre-build answer to the required-section questions (Extracurricular / Interests,
        # asked before the first draft) is REAL material the skeleton extractor doesn't
        # capture, fold it in here so the required-sections gate below sees it.
        if self.assembled is None and self.essentials.get("asked_required"):
            # Absorb any real material in this message FIRST (absorb-then-finalize). A request
            # for the agent ("use my github") is not material, so enrichment never takes it.
            from agent.resume_chat import wants_agent as _wants_agent
            if not (self._agent_on() and _wants_agent(message, pending=True)):
                self._absorb_enrichment(message)
            # Then a bare "none" / "skip", or "that's everything" (which the question itself
            # invites), answers the open question: it declines exactly the required sections
            # STILL empty, recorded like any named decline (and reused next job). A section
            # that just got real content stays. Re-asking here was the same loop as the build
            # button in other words.
            if _bare_decline(message) or _wants_done(message):
                declined_now = self._decline_open_required()
            # Any reply to the question answers it (Kofi, 2026-11-10: ask ONCE, never again).
            # His "football and travelling" landed in Interests while only Extracurricular had
            # been asked, and the chat said "Before I build, I need your Extracurricular" right
            # after he answered. What he didn't give is covered for this chat (not declined), and
            # the page fill fills the room with more of his recent work.
            # Only a reply to THAT question: the last thing the chat said before this message
            # was the outside-work ask (a reply to a skeleton question is not an answer to it).
            e = self.essentials
            if self._last_agent_said(e.get("required_ask_text"), asked="required"):
                asked = list(e.get("required_open_at_ask") or self._open_required_sections())
                e["required_covered"] = sorted(set(e.get("required_covered") or []) | set(asked))
            if _wants_done(message) and not self._open_required_sections():
                self.essentials["enrich_done"] = True
        self._connect_due = False
        reply = self._model_said(self._no_false_limits(str(out.get("reply", "")).strip(), message))
        if self._connect_due:     # a GitHub question answered "not connected": the button, not steps
            return self._reply_with_connect(reply)
        self._persist()   # remember what was shared, without waiting for Accept

        # P1: distill durable facts/preferences/constraints from this turn into the authoritative
        # store (best-effort; the turn is already saved verbatim). Meaningful prose only.
        if self._is_meaningful_turn(message):
            self._new_proposals = []
            self._distill_facts()
            if self._new_proposals:
                # A choice for kinds of jobs ("for banks, show Stanbic, not Viva"): offered as a
                # chip with Save. Nothing is kept until the tap, and the turn is not material.
                note = self._fact("keep_choice", "Want me to keep this choice for next time?",
                                  ask="whether to keep this choice for next time (a Save chip "
                                      "is shown under the message)")
                self._append("agent", note)
                self._persist()
                return self._state([note])

        # EXPLICIT OVERRIDE: "build with what you have / continue with what you know /
        # just build it". The completeness gate only protects a user who is silently
        # omitting things, a clear opt-out must build immediately and never re-ask.
        if _wants_override(message) or _wants_placeholder(message):
            # "just build it" / "put dummy data / use a placeholder", build now and let
            # the placeholder-flag fill any year-only dates in red for the person to fix.
            self.essentials["override"] = True
            return self._build_now()

        # A bare "none" that just closed the required-sections question: carry on down the
        # path the person was on (their saved profile, or the chat draft), with no model
        # reply in front of it, since the extractor's line could thank them for material
        # they never gave.
        if declined_now and not self._open_required_sections():
            return self._resume_after_required()

        # P1 (Task 1): a free-form turn (context, goals, preferences, a question to the copilot)
        # gets a conversational reply grounded in full history + recalled + facts, instead of a
        # CV-field question, and is already remembered above. Pre-build only; the build/tailor
        # funnel below is unchanged for everything else.
        if self.assembled is None and self._wants_freeform_chat(message):
            return self._chat_reply(message)
        # A question about a file they uploaded, its projects or links, or their GitHub, before
        # or after the build: answered from what the app really read and holds (2026-11-06).
        if self._asks_about_upload(message):
            return self._chat_reply(message)
        # With the agent on, questions and requests about GitHub, repositories, portfolio,
        # projects, relevance, the quiz, connecting and "what can you do" go to it too. Field capture
        # above has already run; a turn whose projects it just captured stays on the funnel.
        if self._agent_on():
            from agent.resume_chat import wants_agent
            captured = ([p.get("org") or p.get("title") for p in prior_projects]
                        != [p.get("org") or p.get("title") for p in (self.essentials.get("projects") or [])
                            if isinstance(p, dict)])
            # Before the first build the intake's question is pending: only a clear question
            # leaves the funnel; an answer ("no github, no projects") stays on it.
            from agent.resume_chat import is_question
            if not captured and (wants_agent(message, pending=self.assembled is None)
                                 or (followup and is_question(message))):
                return self._agent_reply(message)
        else:
            captured = False

        # After the build, a question to the chat is answered, never taken as material for a
        # rebuild. Kofi's numbered "1. why have you already listed projects? 2. why is there
        # so much space?" read as a list of material, ran a whole rebuild ("Working on your
        # resume...", "29 job terms added") and got the intake model's guess as the answer,
        # with the question tail after it (2026-11-10).
        if self.assembled is not None and not captured:
            from agent.resume_chat import asks_something
            if asks_something(message):
                return self._chat_reply(message)

        # Enrichment: once a first draft exists, a substantive message is REAL
        # material to fold in (accomplishments/projects/skills/…), not a gate answer;
        # "that's everything" finalizes and stops the invitations.
        if self.stage in ("review", "done"):
            # Absorb any real material in this message FIRST, so content given in the
            # same breath as "that's everything" is never lost, THEN finalize.
            self._absorb_enrichment(message)
            self._settle_required_answer()
            if _wants_done(message):
                self.essentials["enrich_done"] = True
            # Nothing new for the page (a decline, "that's everything", a thank you): no
            # rebuild and no questions after it, just the reply.
            if self.assembled is not None and self._material_sig() == material_before:
                if _wants_done(message) and getattr(self.assembled, "underfull", False):
                    return self._finish_short_page()
                return self._say(self._no_build_reply(reply, message))
            # Only the outside-work lines changed (swimming merged into Interests): the page
            # is rebuilt in place with the new line, never redrafted from scratch, which threw
            # away the Skills block selected for this job and the saved base (2026-11-10).
            if self.assembled is not None and self._only_outside_work_changed(material_before):
                return self._rebuild_outside_work()

        return self._funnel_tail(reply)

    def _only_outside_work_changed(self, before_sig: str) -> bool:
        try:
            old = json.loads(before_sig)
        except (TypeError, ValueError):
            return False
        e = self.essentials
        changed = {k for k in self._MATERIAL_KEYS if (old.get(k) or None) != (e.get(k) or None)}
        return bool(changed) and changed <= {"interests", "extracurricular"}

    @_builds("outside_work")
    def _rebuild_outside_work(self):
        """The page again with the Interests line and activities as the chat now holds them;
        every other part of the page stays as it was (no new tailoring, no new skills block)."""
        e = self.essentials
        self.profile["interests"] = e.get("interests") or ""
        self.profile["extracurricular"] = [dict(x) for x in (e.get("extracurricular") or [])
                                           if isinstance(x, dict)]
        self._assemble()
        self._persist()
        return self._state([])

    # What a turn can add to the page. A turn that changes none of it does not rebuild.
    _MATERIAL_KEYS = ("identity", "education", "experience", "projects", "extracurricular",
                      "interests", "skills_input", "certifications")

    def _material_sig(self) -> str:
        e = self.essentials
        try:
            return json.dumps({k: e.get(k) for k in self._MATERIAL_KEYS}, sort_keys=True,
                              default=str)
        except (TypeError, ValueError):
            return repr([e.get(k) for k in self._MATERIAL_KEYS])

    def _finish_short_page(self):
        """"That's everything" over a short page: never called done while it is half empty
        (Kofi, 2026-11-10). The page fill runs (more of their recent work, by recency, from
        their own material) and the chat says in one line what it did, and plainly when the
        page is still short."""
        out = self._fill_page_now()
        lines = []
        wrote = out.get("bullets_written_from_their_material") if out.get("ok") else None
        if wrote:
            lines.append("I filled the rest with more of your recent work. Check the new bullets "
                         "in the summary above before you send.")
        pct = self._page_fill_pct()
        short = bool(getattr(self.assembled, "underfull", False))
        if short:
            lines.append(f"The page is at {pct}%, so it isn't finished yet: "
                         "there is no more of your material on file to fill it. Send me more "
                         "any time and I'll work it in.")
        else:
            lines.append("Check the page, then <b>Accept & Save</b>.")
        text = " ".join(lines)
        if short:
            return self._say(self._fact(
                "page_still_short", text, exact=[f"{pct}%"], fill_percent=pct,
                bullets_just_written_from_their_material=len(wrote or []) or None,
                why="there is no more of their material on file to fill it",
                what_would_fill_it=list(out.get("real_material_that_would_fill_it") or [])[:3],
                next="they can send more material any time and you will work it in; the page is "
                     "not finished, so do not call it done or tell them to Accept & Save"))
        return self._say(self._fact(
            "done", text, exact=["Accept & Save"],
            bullets_just_written_from_their_material=len(wrote or []) or None,
            next="check the page (and the new bullets in the summary above, if any), then click "
                 "Accept & Save"))

    def _no_build_reply(self, reply: str, message: str) -> str:
        if _wants_done(message):
            return self._fact("done", "That's everything then. Check the page, then <b>Accept & Save</b>.",
                              exact=["Accept & Save"], next="check the page, then click Accept & Save")
        return reply or self._fact("ack", "Got it.")

    def _say(self, text: str):
        self._append("agent", text)
        self._persist()
        return self._state([text])

    def _funnel_tail(self, reply: str = ""):
        """The end of a conversation turn: ask for what the gate still needs, or build."""
        # The gate drives the flow: build when nothing's left to ask for; otherwise
        # ask conversationally for exactly what's missing (the extractor's readiness
        # reply is suppressed so it doesn't contradict the follow-up question). Under
        # an override that's the critical tier only, never the optional extras.
        gaps = self._gate()
        if gaps:
            return self._ask_missing(gaps, critical=bool(self.essentials.get("override")))
        # Skeleton complete, insist ONCE on full months for any year-only date (a hard
        # template rule). Mark them asked so we never loop: if the person doesn't give
        # real months, the build fills flagged placeholder months instead.
        if not self.essentials.get("override"):
            months = self._months_to_ask()
            if months:
                self.essentials["months_asked"] = sorted(
                    {a.lower() for a in (self.essentials.get("months_asked") or [])}
                    | {o.lower() for o, _ in months})
                self._persist()
                return self._ask_missing([ask for _o, ask in months])
        # HARD RULE (memory: complete-cv-fills-page): Extracurricular + Interests are
        # page-filling sections the CV must NOT be built without. Collect them, or an
        # explicit decline ("I have none"), BEFORE the first draft, so we never present a
        # half page. Post-build enrichment still keeps drawing out the rest.
        if self.assembled is None and not self.essentials.get("override"):
            open_req = self._open_required_sections()
            if open_req:
                # Asked already and not answered: one plain line with the two ways forward,
                # never the same question again (_nudge_required).
                if self.essentials.get("asked_required"):
                    return self._nudge_required(open_req)
                return self._ask_required_sections(open_req, lead=[reply] if reply else None)
        saved_path = (self.assembled is None and self.essentials.get("override")
                      and (self.saved_profile or {}).get("experience"))
        if saved_path and self.essentials.get("asked_required") and not self.essentials.get(
                "unattended"):
            open_req = self._open_required_sections()
            if open_req:
                return self._nudge_required(open_req)
        if reply:
            self._append("agent", reply)
        lead = [reply] if reply else None
        # The person asked to build from their saved profile ("Build it from my saved profile")
        # and was asked the outside-work question first: their answer carries on with exactly
        # that build, tailored from the saved profile. It used to fall through to a fresh chat
        # draft instead (Kofi, 2026-11-10: "1 of 25 job terms").
        if saved_path:
            return self.build_from_saved(lead=lead)
        return self.draft(lead=lead)

    # -- the required-sections question (Extracurricular / Interests) ------------------ #
    def _last_agent_said(self, text, asked: str = "") -> bool:
        """True when the chat's last message before the person's latest one began with ``text``,
        or (one voice: the AI words that message) carried the ``asked`` mark _speak puts on a
        message that asked that question."""
        text = str(text or "").strip()
        if not text and not asked:
            return False
        seen_user = False
        for turn in reversed(self.history or []):
            if not isinstance(turn, dict):
                continue
            if turn.get("role") == "user" and not seen_user:
                seen_user = True
                continue
            if turn.get("role") == "agent" and seen_user:
                if asked and asked in (turn.get("asked") or []):
                    return True
                return bool(text) and str(turn.get("content") or "").strip().startswith(text[:120])
        return False

    def _required_labels(self, keys) -> list[str]:
        """The open required sections as the person reads them ("Extracurricular")."""
        heads = self.headings if isinstance(self.headings, dict) else {}
        out = []
        for k in keys:
            h = str(heads.get(k) or "").replace("\\&", "&").replace("\\", "").strip()
            out.append(h or k.replace("_", " ").capitalize())
        return out

    def _known_required(self, open_req) -> list[tuple[str, str]]:
        """[(label, gist)] for the template's required sections already on file (essentials or
        the saved profile) while ``open_req`` are still asked for: what the question says it
        already has, so nothing on the page reads as invented."""
        e = self.essentials
        saved = self.saved_profile or {}
        out = []
        for sec in self.required_fill or []:
            if sec in open_req or not self._section_filled(sec, e, saved):
                continue
            v = e.get(sec) if self._section_filled(sec, e) else saved.get(sec)
            if isinstance(v, list):
                items = [str(x.get("title") if isinstance(x, dict) else x).strip() for x in v]
            else:
                items = [p.strip(" .") for p in re.split(r",|;|\band\b", str(v or "")) if p.strip(" .")]
            items = [x for x in items if x][:4]
            if not items:
                continue
            short = []
            for it in items:
                words = it.split()
                short.append(" ".join(words[:7]) + ("..." if len(words) > 7 else ""))
            out.append((self._required_labels([sec])[0], ", ".join(short)))
        return out

    def _absorb_required_reply(self, message: str, changed: bool) -> list[str]:
        """A reply to the required-section question goes into the section that was ASKED. Kofi
        answered "playing football and swimming" to the Extracurricular question; the model's
        absorb read it as interests, which were already on file, and dropped it, so the page had
        no Extracurricular section while the chat said it had been added (2026-11-10). When the
        absorb changed nothing and the asked section is still empty, the reply's items go in as
        that section's entries, cleaned, verbatim. A decline, a question or "that's everything"
        is never material. Returns the sections filled."""
        e = self.essentials
        asked = [s for s in (e.get("required_open_at_ask") or []) if s in (self.required_fill or [])]
        if changed or not asked:
            return []
        if not self._last_agent_said(e.get("required_ask_text"), asked="required"):
            return []
        msg = str(message or "").strip()
        if not msg or msg.endswith("?") or _bare_decline(msg) or _wants_done(msg):
            return []
        items = _reply_items(msg)
        if not items:
            return []
        declined = set(e.get("declined") or [])
        saved = self.saved_profile or {}
        from tailoring.conform import interest_sentence, merge_interests
        for sec in asked:
            if sec in declined or self._section_filled(sec, e, saved):
                continue
            if sec == "interests":
                e["interests"] = interest_sentence(items[:6])
            elif sec == "extracurricular":
                # Bare words ("playing football and swimming") are hobbies: they go to the
                # Interests line, the one home for hobbies on every template, never into a
                # Leadership or Clinical Rotations block as a grid of words (2026-11-10).
                existing = str(e.get("interests") or "").strip()
                if existing:
                    sentence, added, already = merge_interests(existing, items[:6])
                    if added:
                        e["interests"] = sentence
                    self._merge_note(added, already)
                else:
                    e["interests"] = interest_sentence(items[:6])
                e["required_covered"] = sorted(set(e.get("required_covered") or []) | {sec})
                return ["interests"]
            else:
                # A list section (projects, certifications...) takes entries, never a raw reply:
                # "None, leave it off. Build it." once landed in projects as a string and the
                # next turn crashed (2026-11-16). The model's absorb is what structures those.
                if isinstance(e.get(sec), list) or isinstance(saved.get(sec), list) or sec == "projects":
                    continue
                e[sec] = msg
            return [sec]
        return []

    def _required_question_open(self) -> list[str]:
        """The required sections the person has been ASKED for and not yet answered or
        declined, pre-build. Empty when no such question is waiting on them."""
        if self.assembled is not None or not self.essentials.get("asked_required"):
            return []
        if self.essentials.get("unattended"):
            return []
        return self._open_required_sections()

    def _decline_open_required(self) -> list[str]:
        """Record a real decline of every required section still open, in the same
        ``declined`` list a typed "I have no extracurriculars" writes to (so it is saved
        and reused for the next job, §4b). Returns what was declined."""
        open_req = self._open_required_sections()
        if open_req:
            dec = set(self.essentials.get("declined", []) or [])
            dec.update(open_req)
            self.essentials["declined"] = sorted(dec)
        return open_req

    def _resume_after_required(self):
        """The required sections are settled: carry on down the path the person was on.
        A returning person who asked to build from their saved profile gets exactly that;
        everyone else continues the chat funnel (which builds once nothing is missing)."""
        if self.essentials.get("override") and (self.saved_profile or {}).get("experience"):
            return self.build_from_saved()
        return self._funnel_tail()

    @_one_voice
    @_locked
    def decline_required(self):
        """The "None, leave it off" button under the required-sections question: decline
        every open required section, then build. Deterministic, no model call."""
        self._append("user", "None, leave it off")
        if self._turn is not None:
            self._turn["message"] = "None, leave it off"
        self._decline_open_required()
        self._persist()
        if self.assembled is not None:     # a stale click after the build: nothing to do
            return self._state()
        return self._resume_after_required()

    def _nudge_required(self, open_req):
        """The build was asked for AGAIN while the required-sections question is already
        open. Re-asking the same question verbatim is the loop the person hit (2026-11-05),
        so this is one short, plain line pointing at the two ways forward. Deterministic:
        never a model line, so it can never thank them for material they did not give."""
        labels = self._required_labels(open_req)
        what = labels[0] if len(labels) == 1 else ", ".join(labels[:-1]) + " and " + labels[-1]
        them = "it" if len(labels) == 1 else "them"
        note = (f"Before I build, I need your {what}. Tell me below, or choose "
                f"<b>None, leave it off</b> and I'll build without {them}.")
        self._fact("nudge_required", note, exact=list(labels) + ["None, leave it off"],
                   sections_still_needed=labels, button="None, leave it off",
                   ask="tell you about them below, or click the button to build without them")
        self._append("agent", note)
        self._persist()
        return self._state([note])

    def _build_now(self):
        """Build immediately with whatever's on hand, per an explicit user override, leaving out any template elements they didn't provide, without re-asking."""
        self._conform_essentials()
        if self.saved_profile.get("experience"):
            return self.build_from_saved()
        if self.essentials.get("experience") or (self.essentials.get("identity") or {}).get("name"):
            # draft() builds now if nothing template-critical is missing; if a
            # location/date the template needs is still absent, it asks for just
            # that (concise) and then builds, skipping all the optional extras.
            return self.draft(lead=[self._fact("building", "On it, building with what you've given me.")])
        note = self._fact(
            "ask_missing", "Happy to build right away, but I don't have anything on file yet. Give me "
            "at least your name and one role and I'll build it immediately.",
            nothing_on_file=True, ask="their name and at least one role, then you build at once")
        self._append("agent", note)
        self._persist()
        return self._state([note])

    def _preserve_projects(self, prior: list):
        """Carry chat-captured projects across an extract_intake merge (the extractor
        re-emits an empty projects list on turns that aren't about projects, which would
        otherwise wipe them). Union by name; never drop what the person already gave."""
        cur = self.essentials.setdefault("projects", [])
        names = {str(p.get("org") or p.get("title") or "").strip().lower() for p in cur}
        for p in prior or []:
            nm = str(p.get("org") or p.get("title") or "").strip().lower()
            if nm and nm not in names:
                cur.append(p)
                names.add(nm)
        # A project the person added from GitHub keeps what came from the repository (its link,
        # dates, checked bullets) even when the extractor echoes it back thinner.
        by = {str(p.get("org") or p.get("title") or "").strip().lower(): p for p in prior or []
              if isinstance(p, dict) and p.get("source") == "github"}
        for i, p in enumerate(cur):
            old = by.get(str(p.get("org") or p.get("title") or "").strip().lower())
            if old is not None and p is not old:
                cur[i] = {**p, **{k: v for k, v in old.items() if v not in (None, "", [], {})}}

    def _preserve_education_extras(self, prior: list):
        """Carry transcript/typed courses (and location) forward when the extractor
        re-emits a degree without them -- the fix for courses vanishing on the next
        message after a transcript upload."""
        by_school = {str(d.get("school", "")).strip().lower(): d for d in prior or []}
        for d in self.essentials.get("education") or []:
            old = by_school.get(str(d.get("school", "")).strip().lower())
            if not old:
                continue
            for f in ("courses", "location"):
                if not str(d.get(f) or "").strip() and str(old.get(f) or "").strip():
                    d[f] = old[f]

    # An explicit project-list directive: a projects/repo cue plus an enumeration.
    _PROJ_ENUM = re.compile(r"\(\d+\)|(?<![\w.])\d+[.)]\s")
    _PROJ_NAME_STOP = re.compile(r",| - | using | that | which | built | to solve |\.",
                                 re.I)

    def _capture_projects(self, message: str):
        """Capture an EXPLICIT project list the person gives in chat ('add these
        projects: (1) X, (2) Y …'), with any GitHub/portfolio URL as the link. The LLM
        extractor misses these often; an explicit user directive is exactly what the
        control plane should honor deterministically. Linked personal projects are
        portfolio work, so the gate does NOT demand employment dates/locations for them."""
        msg = message or ""
        low = msg.lower()
        if "project" not in low and "repo" not in low:
            return
        # Only act on an explicit list (numbered items), not a passing mention.
        if not self._PROJ_ENUM.search(msg):
            return
        # And only when the message is ADDING projects. A removal ("drop the X
        # project"), or a numbered list about other things entirely ("confirm back:
        # 1) the Ampsel role, 2) both project links") must never be scraped into the
        # profile, the Amazon case study left phantom records like
        # org="Drop the DePaul University project from this CV" (obs #12).
        if re.search(r"\b(drop|remove|delete|confirm|verify|read back|list back)\b", low):
            return
        if not re.search(r"\b(add|include|use|put|list|here (are|is)|these are|"
                         r"i (built|made|have)|my)\b[^.\n]{0,50}\bprojects?\b"
                         r"|\bprojects?\s*(?:section)?\s*[:\-]", low):
            return
        url_m = re.search(r"https?://[^\s)]+", msg)
        url = url_m.group(0).rstrip(".,);") if url_m else ""
        if url:  # a GitHub link belongs in the header too
            self.essentials.setdefault("identity", {}).setdefault("github", url)
        # Work on the clause after the 'projects' cue, then split on the enumerators.
        tail = re.split(r"projects?\s*(?:section)?\s*[:,-]", msg, maxsplit=1, flags=re.I)
        body = tail[1] if len(tail) > 1 else msg
        chunks = [c.strip(" \t-, .;") for c in self._PROJ_ENUM.split(body)]
        existing = self.essentials.setdefault("projects", [])
        have = {str(p.get("org") or p.get("title") or "").strip().lower() for p in existing}
        # "Use these 4 projects: ..." is the person's own choice for THIS resume: each project
        # named shows on it even past the project cap (assembler.project_cap).
        chosen = bool(re.search(r"\b(use|include|put|show|keep|only)\b[^.\n]{0,50}\bprojects?\b", low))
        named: list = []
        for chunk in chunks:
            if not chunk or len(chunk) < 3:
                continue
            # Drop a trailing instruction sentence ("Keep the descriptions accurate…").
            chunk = re.split(r"\.\s+[A-Z]", chunk)[0].strip(" \t-, .;")
            # Strip a trailing conjunction the enumeration split leaves behind
            # ("…Equation Solver; and" -> "…Equation Solver").
            chunk = re.sub(r"[;,]?\s*and\s*$", "", chunk, flags=re.I).strip(" \t-, .;,")
            if re.search(r"\b(keep|do not|don't|accurate|overstate|please|thanks|that'?s)\b",
                         chunk, re.I) and len(chunk.split()) <= 8:
                continue
            m = self._PROJ_NAME_STOP.search(chunk)
            name = (chunk[:m.start()] if m else chunk).strip()
            name = re.sub(r"^(a set of|a|an|the)\s+", "", name, flags=re.I).strip()
            name = name.rstrip(" .,;-").strip()
            if 2 < len(name) <= 60:
                named.append(name)
            if not (2 < len(name) <= 60) or name.lower() in have:
                continue
            # The whole clause is the person's own accurate description -> one bullet.
            desc = re.sub(r"\s+", " ", chunk).strip()
            desc = desc[0].upper() + desc[1:]
            if not desc.endswith("."):
                desc += "."
            entry = {"org": name, "title": "", "dates": "", "location": "",
                     "bullets": [desc], "personal": True}
            if url:
                entry["link"] = url
            existing.append(entry)
            have.add(name.lower())
        if chosen and named:
            self._pin_projects(named)

    def _pin_projects(self, names) -> None:
        """Show these projects on this resume (a "show" switch for each), whatever the cap."""
        from applicant.rules import project_id, project_name
        from ui.repo_rank import same_project
        bags = [self.essentials.get("projects") or [],
                (self.profile or {}).get("projects") if isinstance(self.profile, dict) else []]
        for name in names:
            for bag in bags:
                for p in bag or []:
                    if isinstance(p, dict) and same_project(project_name(p), str(name)):
                        self.session_choices[project_id(p)] = "show"

    # Explicit skills statement: "Skills: X, Y, Z", "my skills are …", "proficient/
    # skilled/experienced in/with …". Kept conservative so a normal sentence isn't scraped.
    _SKILL_CUE = re.compile(
        r"(?:my\s+|technical\s+|core\s+|key\s+)?skills?\s*(?:are|include|:)\s*([^.\n]+)"
        r"|(?:proficient|skilled|experienced)\s+(?:in|with)\s+([^.\n]+)", re.I)

    def _capture_skills(self, message: str):
        """Pull an explicitly-stated skills list into ``skills_input`` so the Skills block
        draws on the person's REAL skills (the extractor otherwise drops them, leaving the
        section thin and under the 4-category floor)."""
        m = self._SKILL_CUE.search(message or "")
        if not m:
            return
        raw = next((g for g in m.groups() if g), "")
        terms = [t.strip(" .") for t in _split_outside_parens(raw, r",|;|/|\band\b")
                 if t.strip(" .")]
        # Keep short, skill-like phrases (1-4 words), never a whole clause.
        terms = [t for t in terms if 1 <= len(t.split()) <= 4 and 2 <= len(t) <= 40]
        if not terms:
            return
        si = self.essentials.setdefault("skills_input", [])
        for t in terms:
            if t.lower() not in {x.lower() for x in si}:
                si.append(t)

    def _apply_side_channels(self, message: str):
        """Fold natural-language declines, inline course lists, stated skills, and per-entry
        locations ('BlackOrigin is in Accra, Ghana') into essentials."""
        declined = set(self.essentials.get("declined", []))
        # A question about the upload or GitHub is not a decline: "didn't you see the
        # projects ... or can't you check my github" declined both and wiped the projects
        # the upload had just added (2026-11-07 proof run).
        if not self._asks_about_upload(message):
            _note_declines(message, declined)
        self.essentials["declined"] = sorted(declined)
        # Declining projects ('I don't have projects' / 'skip this project') removes
        # any project entries so nothing incomplete renders and the gate won't re-ask
        #, the person is free to have no projects, never forced to detail one.
        if "projects" in declined and self.essentials.get("projects"):
            self.essentials["projects"] = []
            if self.profile:
                self.profile["projects"] = []
        # Only capture a real course list, never when the person is declining the
        # courses line (else "skip the courses, I have no projects" would be scraped
        # onto the CV as a course).
        if "courses" not in declined:
            courses = _capture_courses(message)
            # The pending question supplies the context: a bare list is a valid answer
            # to "what courses did you take?" without the literal cue word (obs #17).
            if not courses and self._asked_for("courses"):
                courses = _bare_course_list(message)
            if courses and self.essentials.get("education"):
                recent = _most_recent(self.essentials["education"])
                if not str(recent.get("courses") or "").strip():
                    recent["courses"] = courses
        self._capture_skills(message)   # stated skills -> skills_input (else the extractor drops them)
        self._absorb_skill_answers(message)   # "yes, I've used dbt" -> their own skill fact
        self._capture_locations(message)
        self._capture_dates(message)
        # Section router (control plane): the person's explicit placement wins over the
        # LLM, is kept there each turn, and clear volunteer work defaults to extracurricular.
        self._capture_section_moves(message)
        self._enforce_section_pins()
        self._classify_volunteer_extracurricular()

    # A "City, Region", City capitalized, Region a state/country (case-sensitive).
    _LOC_PAT = re.compile(r"[A-Z][A-Za-z.'\-]+(?:\s+[A-Z][A-Za-z.'\-]+){0,2},\s*[A-Z][A-Za-z]+")

    def _capture_locations(self, message: str):
        """Attach a 'City, Region' to a named experience/project entry that's still
        missing its location (e.g. 'Stanbic Bank is in Lagos, Nigeria'). Only real
        regions count, so a course list ('Machine Learning, Statistics') is ignored."""
        from tailoring.conform import is_region
        msg = message or ""
        locs = [(m.start(), m.end(), m.group(0)) for m in self._LOC_PAT.finditer(msg)
                if is_region(m.group(0).rsplit(",", 1)[1])]
        if not locs:
            return
        low = msg.lower()
        for entries in (self.essentials.get("experience", []) or [],
                        self.essentials.get("projects", []) or []):
            for j in entries:
                if not isinstance(j, dict) or str(j.get("location") or "").strip():
                    continue
                org = str(j.get("org") or j.get("title") or "").strip()
                if len(org) < 2:
                    continue
                oi = low.find(org.lower())
                if oi == -1:
                    continue
                oend = oi + len(org)
                # Nearest "City, Region" just after the org (else just before it).
                best = next((loc for s, _e, loc in locs if 0 <= s - oend <= 40), None) \
                    or next((loc for s, e, loc in locs if 0 <= oi - e <= 40), None)
                if best:
                    j["location"] = best

    def _conform_essentials(self):
        """Reformat stored dates/degrees/locations/titles to the template's
        conventions so every view (intake preview AND the built CV) matches:
        'December 2025', full degree names, 'City, XX' locations, clean job titles."""
        from tailoring.conform import (clean_title, fit_courses, format_dates,
                                        format_degree, format_location, format_school)
        # Entries are dicts: a stray string (a raw chat reply) is dropped, never crashes a turn.
        for _sec in ("projects", "experience", "education"):
            if _sec in self.essentials and not isinstance(self.essentials.get(_sec), list):
                self.essentials[_sec] = []
            elif isinstance(self.essentials.get(_sec), list):
                self.essentials[_sec] = [x for x in self.essentials[_sec] if isinstance(x, dict)]
        _normalize_identity(self.essentials.get("identity") or {})
        for e in self.essentials.get("education", []) or []:
            if isinstance(e, dict):
                if e.get("date"):
                    e["date"] = format_dates(e["date"])
                if e.get("degree"):
                    e["degree"] = format_degree(e["degree"])
                if e.get("school"):
                    e["school"] = format_school(e["school"])   # institution only
                if e.get("courses"):
                    e["courses"] = fit_courses(e["courses"])   # ≤ 2 lines
                if e.get("location"):
                    e["location"] = format_location(e["location"])
        for j in self.essentials.get("experience", []) or []:
            if isinstance(j, dict):
                if j.get("dates"):
                    j["dates"] = format_dates(j["dates"])
                if j.get("location"):
                    j["location"] = format_location(j["location"])
                if j.get("title"):
                    j["title"] = clean_title(j["title"])
        for p in self.essentials.get("projects", []) or []:
            if isinstance(p, dict):
                if p.get("org"):
                    p["org"] = format_school(p["org"])   # institution only, no faculty
                if p.get("dates"):
                    p["dates"] = format_dates(p["dates"])
                if p.get("location"):
                    p["location"] = format_location(p["location"])
        for x in self.essentials.get("extracurricular", []) or []:
            if isinstance(x, dict) and x.get("date"):
                x["date"] = format_dates(x["date"])   # same abbreviated-month standard
        # A project tied to a school/company the person already has inherits that
        # location, so we never ask for something already shown elsewhere.
        _fill_project_locations(self.essentials.get("education", []),
                                self.essentials.get("experience", []),
                                self.essentials.get("projects", []))

    # ------------------------------------------------------------------ draft + assemble
    def _build_feed(self):
        """The live activity run for one build (ui/activity.py): the builder's own line, or the
        unattended auto-apply tailoring's, so the builder never shows a background build."""
        key = "unattended" if self.essentials.get("unattended") else "builder"
        role, company = str(self.role or "").strip(), str(self.company or "").strip()
        target = f"{role} at {company}" if role and company else (role or company)
        return _activity.run("resume", key=key, target=target)

    def _feed_read_job(self):
        _activity.step("read", "Reading the job")

    # One build told in the chat (``_builds``): the steps it took and what changed, worked out
    # in code from the same data as the change list (tailoring/changes.py), never by the model.
    BUILD_FIRST = "Built your resume"
    BUILD_AGAIN = "Updated your resume"

    def _build_failed(self, bt: dict, out) -> bool:
        """The rebuild was rolled back (no room for a keyword, a cut that cannot fit, a template
        the page does not fit): the page is as it was, and the reply already says why."""
        if not isinstance(out, dict):
            return False
        if out.get("template_ok") is False or out.get("put_back_ok") is False:
            return True
        return bt["kind"] in ("keyword", "keyword_undo") and out.get("ok") is False

    @staticmethod
    def _build_counts(ch: dict) -> dict:
        return {"reworded": len(ch.get("reworded") or []), "written": len(ch.get("written") or []),
                "cut": len(ch.get("trimmed") or [])}

    def _build_bits(self, bt: dict, out, ch: dict, cov: dict | None = None) -> list[str]:
        """The summary line's parts after the headline, at most three, in counts. A rebuild names
        what it did ("Excel added") and only the counts that moved since the last build, so the
        same "13 bullets reworded" is not said again for a keyword."""
        def n(k, one, many):
            return f"{k} {one if k == 1 else many}"
        kind, args = bt["kind"], bt.get("args") or ()
        cur = self._build_counts(ch)
        prev = next((t["build"].get("counts") for t in reversed(self.history)
                     if isinstance(t, dict) and t.get("build")), None) if kind != "draft" else None
        moved = (lambda k: cur[k] and (prev is None or cur[k] != (prev or {}).get(k)))
        bits = []
        if moved("reworded"):
            bits.append(n(cur["reworded"], "bullet reworded", "bullets reworded"))
        arg = args[0] if args else ""
        if isinstance(arg, (list, tuple)):      # the tick list's Add
            got = [t for t in (out.get("added") if isinstance(out, dict) else None) or []]
            term = ""
            if kind == "keyword" and got:
                bits.append(f"{got[0]} added" if len(got) == 1 else f"{len(got)} skills added")
        else:
            term = " ".join(str(arg).split())[:60]
        if kind == "keyword" and term:
            bits.append(f"{term} added")
        elif kind == "keyword_undo" and term:
            bits.append(f"{term} taken out")
        elif kind == "put_back":
            bits.append("1 item put back")
        elif kind == "projects" and isinstance(out, dict) and out.get("added"):
            bits.append(n(len(out["added"]), "project added", "projects added"))
        elif kind == "template":
            label = str((self.manifest or {}).get("display_name") or self.template_name or "").strip()
            if label:
                bits.append(f"{label} template")
        if moved("written"):
            bits.append(f"{cur['written']} written for you")
        if moved("cut"):
            bits.append(f"{cur['cut']} cut to fit")
        if kind == "draft":
            terms_total = int((cov or {}).get("terms") or 0)
            if ch.get("terms_added"):
                bits.append(n(len(ch["terms_added"]), "job term added", "job terms added"))
            elif not bits and terms_total:
                # A first draft from the chat has no base resume to compare with: how much of
                # the job's language the page carries instead (the Keywords bar's numbers).
                bits.append(f"{len((cov or {}).get('present') or [])} of {terms_total} job terms")
            sk = ch.get("skills") or {}
            if len(bits) < 2 and (sk.get("reordered") or sk.get("lines_moved")):
                bits.append("skills reordered")
        return bits[:3]

    def _record_build(self, bt: dict, run: dict | None, out) -> dict | None:
        """After a build that changed the page and kept it: ONE agent turn at the point the build
        started, {"role": "agent", "content": <summary>, "build": <record>}. The record holds
        the steps (verb, summary, state; no times) and the change list, so a restored chat shows
        the same collapsed summary. None when nothing was built or the build was rolled back."""
        a = self.assembled
        if a is None or self._pdf_v == bt["v0"] or self.essentials.get("unattended") \
                or self._build_failed(bt, out):
            return None
        try:
            ch = self.changes_dict()
        except Exception:  # noqa: BLE001 - the summary still says what it can
            ch = {}
        try:
            cov = self.coverage_dict() or {}
        except Exception:  # noqa: BLE001
            cov = {}
        terms = [str(t) for t in cov.get("present") or []]
        from tailoring.changes import readable
        one_page = bool(a.ok and a.compile is not None and a.compile.pages == 1)
        fill = getattr(a, "fill_ratio", None)
        pct = round(fill * 100) if (getattr(a, "underfull", False) and fill) else None
        first = not any(isinstance(t, dict) and t.get("build") for t in self.history)
        head = self.BUILD_FIRST if first and bt["kind"] == "draft" else self.BUILD_AGAIN
        page = (f"{pct}% of the page" if pct else "one page") if one_page else "over one page"
        summary = " · ".join([head] + self._build_bits(bt, out, ch, cov) + [page])
        items = readable(ch, terms)
        if not items and terms:
            items = ["Job terms on the page: " + ", ".join(terms[:8])
                     + (f" and {len(terms) - 8} more" if len(terms) > 8 else "") + "."]
        run = run or {}
        steps = [{k: ev[k] for k in ("verb", "summary", "state", "detail") if ev.get(k)}
                 for ev in run.get("events") or []]
        secs = None
        if run.get("started") and run.get("ended"):
            secs = max(1, round(run["ended"] - run["started"]))
        flag = None
        try:
            hon = next((c for c in (self.review_dict() or {}).get("checks") or []
                        if c.get("id") == "honesty" and c.get("level") == "flag"), None)
            if hon:
                flag = {"label": str(hon.get("label") or ""), "items": list(hon.get("items") or [])}
        except Exception:  # noqa: BLE001
            flag = None
        rec = {"id": str(run.get("id") or f"b{self._pdf_v}"), "kind": bt["kind"], "summary": summary,
               "steps": steps, "secs": secs, "items": items,
               "written": list(ch.get("written") or []), "cuts": list(ch.get("trimmed") or []),
               "fill": pct, "one_page": one_page, "flag": flag, "counts": self._build_counts(ch)}
        if bt["kind"] in self._KEYWORD_KINDS:
            arg = (bt.get("args") or ("",))[0]
            many = [" ".join(str(t).split())[:60] for t in arg] if isinstance(arg, (list, tuple)) else None
            term = "" if many is not None else " ".join(str(arg or "").split())[:60]
            if many is not None:      # the tick list's Add: the terms that went on
                on = {str(a.get("term") or "").lower() for a in self.keyword_actions or []}
                rec["added"] = [t for t in many if t and t.lower() in on]
            else:
                rec["added"] = [term] if term and bt["kind"] == "keyword" else []
            rec["removed"] = [term] if term and bt["kind"] == "keyword_undo" else []
            merged = self._merge_keyword_build(bt, rec, page)
            if merged is not None:
                return merged
        turn = {"role": "agent", "content": summary, "build": rec}
        self.history.insert(min(bt["h0"], len(self.history)), turn)
        try:
            self.palace.remember_turn("agent", summary)
        except Exception:  # noqa: BLE001
            pass
        self._persist()
        return rec

    # Keyword clicks (ADD on a job term, its undo) come in runs: twenty ADDs posted twenty rows
    # (Kofi, 2026-11-10). A run of them is ONE row that updates in place, its terms inside.
    _KEYWORD_KINDS = ("keyword", "keyword_undo")

    def _merge_keyword_build(self, bt: dict, rec: dict, page: str) -> dict | None:
        """Fold a keyword build into the keyword row right before it (nothing said since), and
        return that row's record, now carrying both. None when there is no such row."""
        if bt["h0"] != len(self.history) or not self.history:
            return None
        last = self.history[-1]
        prev = last.get("build") if isinstance(last, dict) else None
        if not prev or prev.get("kind") not in self._KEYWORD_KINDS:
            return None
        added = list(prev.get("added") or [])
        removed = list(prev.get("removed") or [])
        low = lambda xs: {str(x).lower() for x in xs}      # noqa: E731
        for t in rec.get("added") or []:
            if t.lower() in low(removed):
                removed = [x for x in removed if x.lower() != t.lower()]
            elif t.lower() not in low(added):
                added.append(t)
        for t in rec.get("removed") or []:
            if t.lower() in low(added):
                added = [x for x in added if x.lower() != t.lower()]
            elif t.lower() not in low(removed):
                removed.append(t)
        bits = []
        if added:
            bits.append(f"{added[0]} added" if len(added) == 1 else f"{len(added)} keywords added")
        if removed:
            bits.append(f"{removed[0]} taken out" if len(removed) == 1
                        else f"{len(removed)} keywords taken out")
        if not bits:
            bits.append("keywords put back as they were")
        summary = " · ".join([self.BUILD_AGAIN] + bits + [page])
        items = []
        if added:
            items.append("Added to your skills: " + ", ".join(added) + ".")
        if removed:
            items.append("Taken out: " + ", ".join(removed) + ".")
        items += [i for i in rec.get("items") or [] if not str(i).startswith("Job terms on the page")]
        secs = (prev.get("secs") or 0) + (rec.get("secs") or 0) or None
        merged = dict(rec, id=prev.get("id") or rec["id"], run=rec["id"], summary=summary,
                      items=items, added=added, removed=removed, secs=secs)
        last["build"] = merged
        last["content"] = summary
        self._persist()
        return merged

    @_locked
    @_builds("draft")
    def draft(self, lead=None):
        self._feed_read_job()
        return self._draft(lead)

    def _draft(self, lead=None):
        # Gate: never build while a template field is missing. Under an override we
        # still insist on the template-critical fields (locations/dates), because
        # their absence breaks the template, but skip the optional extras.
        self._conform_essentials()
        gaps = self._gate()
        if gaps:
            return self._ask_missing(gaps, lead=lead, critical=bool(self.essentials.get("override")))
        self.stage = "drafting"
        self._change_base = None           # a page drafted from the chat has no base resume
        self._last_reverted = []
        _activity.step("draft", "Drafting", "your resume from your experience")
        drafted = normalize_profile(self.llm.draft_profile(self.jd, self.essentials))
        self.profile = drafted
        # A drafted title, employer, date or school is the person's own, never the model's
        # "JD-aligned" variant (tailoring/facts.py).
        self._guard_facts(where="draft")
        self.profile["identity"] = self.essentials.get("identity", {}) or self.profile.get("identity", {})
        # The person's real education, verbatim, courses come only from them or
        # their transcript, never drafted.
        if self.essentials.get("education"):
            self.profile["education"] = [dict(e) for e in self.essentials["education"]]
        # Ask-not-invent: never fabricate projects or extracurricular. Only real
        # projects the person supplied survive (bullets for them stay inferable).
        self.profile["projects"] = [dict(p) for p in self.essentials.get("projects", []) or []]
        self.profile["extracurricular"] = [dict(x) for x in self.essentials.get("extracurricular", []) or []]
        self.profile["interests"] = str(self.essentials.get("interests") or "").strip()
        _activity.step("bullets", "Crafting bullets", "from what you told me, each sized to its line")
        self._apply_real_bullets()  # the person's REAL bullets win; flag drafted ones
        self._apply_essentials_locations()  # never drop an experience location (hard rule)
        date_flags = self._flag_placeholder_dates()  # year-only dates -> flagged placeholder months
        self._expand_terse_bullets()  # grow stubby fragments into full page-width sentences
        _activity.step("match", "Matching your experience", "to the skills this job asks for")
        self._apply_user_skills()   # the person's own skills + certifications
        self._validate_skills()     # drop any drafted skill the person's material can't support
        self._ensure_richness()
        self._fill_skills()         # foreground supported JD terms (no stretch, ragged if short)
        self._dedupe_skill_groups() # one term, one line -- no duplicate Computing/Knowledge rows
        self._apply_memory_selection()  # P1: record why these belong (reasoning only, surfaced)
        self._new_build()
        self._auto_fill_projects()  # the template's project floor, from saved projects + GitHub
        self._terms_before_build()
        # renders a constraint-filtered copy; durable profile stays whole. fit_lines: every
        # skills line and bullet measured on the PDF and filled to the right edge (linefit.py).
        self._assemble(fit_lines=True)
        self._terms_after_build()
        self.stage = "review"
        self._persist()   # the built profile is now remembered for next time
        msgs = list(lead or [])
        if self._bt is not None:
            self._bt["lead"] = len(msgs)
        # The build's own summary in the chat (_builds) says what the page is ("one page", or
        # "62% of the page" when short; never "a real, one-page resume" over a half page,
        # 2026-10-07), so no "Here's a first draft" line repeats it.
        return self._review_tail(msgs, date_flags)

    EDIT_TIP = "Edit any bullet right on the page, then <b>Accept & Save</b>."
    LIGHT_NOTE = ("Heads up: this resume is on the lighter side. Send me more accomplishments, a "
                  "project, or interests anytime and I'll work them in.")

    def _review_tail(self, msgs: list, date_flags, saved: bool = False):
        """What the chat says under a build's summary row, for both build paths (draft and
        build_from_saved). First the notes that are facts about this page (figures to confirm,
        what the fit cut, bullets written for the person to check, an aligned title, dates),
        and the edit tip once per chat. Then at most ONE follow-up: the projects offer at the
        first build when it applies, else one question for real material (_next_question).
        One voice per turn: Kofi got the same tip after every build and three questions in a
        row, two of them the same (2026-11-10)."""
        e = self.essentials
        # The job's terms the person's material backs go on the page now, before anything is
        # said about it (CLAUDE.md section 8: tailoring mirrors the job's wording).
        if self._agent_on() and self.assembled is not None:
            try:
                self._place_job_terms()
            except Exception:      # noqa: BLE001 - the page stays as built
                pass

        def say(note):
            # Every line said here goes into the chat's history too, so a reopened chat shows
            # what was said live (the tip and the notes used to vanish on reload). The live
            # turn renders from the response and a reload from the history, never both.
            if note:
                msgs.append(note)
                self._append("agent", note)

        if saved and getattr(self.assembled, "fact_flags", None):
            from tailoring.fact_gate import describe as _describe_figures
            say(self._fact("figures_to_confirm", _describe_figures(self.assembled.fact_flags),
                           flagged=[f"{', '.join(list(f.get('figures') or f.get('claims') or [])[:3])}"
                                    f" ({f.get('label')}, {f.get('action') or 'flagged'})"
                                    for f in list(self.assembled.fact_flags)[:4] if isinstance(f, dict)],
                           how="flagged figures are not in their saved material: confirm or "
                               "strike each on the page before sending; reverted ones already "
                               "kept their own wording"))
        say(self._trims_note())
        say(self._fill_note())
        if self.title_flags():
            say(self._fact("title_aligned", "I aligned a job <b>title</b> to the role, it's "
                           "highlighted; click it to confirm or revert.",
                           how="the title is highlighted on the page; clicking it confirms or "
                               "reverts it"))
        if not e.get("edit_tip_said"):
            e["edit_tip_said"] = True
            # A chat that came from a job ends in Apply (the review footer's primary), so the tip
            # names the button the person will actually press.
            act = "Apply" if (self.source_job or {}).get("url") else "Accept & Save"
            tip = self.EDIT_TIP.replace("Accept & Save", act)
            say(self._fact("edit_tip", tip, exact=[act],
                           tip=f"they can edit any bullet right on the page, then click {act}"))
        if date_flags:
            say(self._fact("placeholder_dates", self._date_flag_note(date_flags), exact=date_flags,
                           entries=date_flags,
                           what="their start and end months were missing, so placeholder months "
                                "are filled in and shown in red on the resume",
                           next="replace them with the real months before submitting; the "
                                "template uses full months"))
        if saved:
            say(self.undated_projects_note())
        extra = self._light_extra()
        # One projects message per build: what the template floor's auto-fill did, else the
        # first build's projects verdict (never both).
        cards = self._auto_fill_say(msgs)
        if cards is None:
            cards = self._project_offer(msgs)
        chips = self._chips_card() if self._agent_on() and not e.get("unattended") else None
        if chips:
            line = self._fact("keyword_chips", self._chips_line(chips), exact=None,
                              job_terms_to_tick=chips["terms"],
                              how="a tick box for each under the message; the person ticks the "
                                  "ones they have used and presses Add, which puts them all on "
                                  "the page")
            msgs.append(line)
            self._append("agent", line)
            self.history[-1]["card"] = chips
            cards = list(cards) + [chips]
        if not e.get("unattended"):
            self._asks_note(chips, cards)
        if not cards and not e.get("unattended"):
            # After a build the page speaks for itself: the person says in the chat what they
            # want changed (Kofi, 2026-11-16, "if the user feels they want to change, add or
            # remove something, they will say in the chat, simple"). The one question left is
            # his own rule: a template section never asked about is asked for once.
            asked = set(e.get("required_asked") or [])
            never = [sec for sec in self._open_required_sections() if sec not in asked]
            q = self._required_ask_text(never) if never and not e.get("enrich_done") else ""
            if q:
                msgs.append(q)
                self._append("agent", q)
            elif extra and not e.get("light_note_said"):
                # Nothing left to ask and the page is still light: said once, never nagged.
                e["light_note_said"] = True
                note = self._fact("light", self.LIGHT_NOTE,
                                  could_add=list((extra.get("light_cv") or {}).get("suggestions") or [])[:3])
                msgs.append(note)
                self._append("agent", note)
        self._persist()
        return self._state(msgs, extra=extra, cards=cards)

    def _next_question(self) -> str:
        """The ONE question after a build, each topic asked once per chat: real bullets for a
        role that has only drafted ones, or a template section never asked about, first; then
        the job's skills the person may have, or a genuinely thin bullet (_line_question);
        then the optional extras (projects, skills, certifications). Empty when the person
        said that's everything."""
        if self.essentials.get("enrich_done"):
            return ""
        # A template section the person was never asked for (a build that skipped the question,
        # "just build it"): ONE message asking for all of them, said plainly.
        asked = set(self.essentials.get("required_asked") or [])
        never = [sec for sec in self._open_required_sections() if sec not in asked]
        if never:
            return self._required_ask_text(never)
        first = self._enrich_invite(lambda k: k.startswith("bullets:"))
        if first:
            return first
        line = self._line_question()
        if line:
            return line
        return self._enrich_invite()

    # -- the template's project floor, filled automatically (Kofi, 2026-12-01) ----------- #
    # "The template is a promise": a template with a Projects section shows at least
    # ``assembler.PROJECTS_MIN`` projects. Before a build, when the page would show fewer, the
    # gap is filled from the person's saved projects and their GitHub repositories, judged
    # together for this job in ONE ranking (ui/repo_rank.py, the session's cap and cache). Only
    # a strong or some fit with checked bullets goes on; a saved project wins a tie. After the
    # build ONE message says what was added, with Swap; or, when nothing fits, which projects to
    # build (each joins the resume after its quiz); or, with no projects at all, a line that
    # depends on how the person got here (``entry``: a template they chose, or Tailor & apply).
    entry = "tailor"           # "template": the person chose the template; "tailor": Home/Jobs
    _auto_fill = None          # what the last build's auto-fill did, said by _auto_fill_say
    _auto_added: list = []     # projects the auto-fill put on this resume (Swap replaces these)
    _floor_said = False        # the nothing-fits / no-projects line, said once per chat
    AUTO_FITS = ("strong", "some")
    SWAP_LABEL = "Swap"
    SUGGEST_SEND = "Suggest projects I could build for this job"

    def _projects_floor(self) -> int:
        """How many projects the template in use promises: ``PROJECTS_MIN`` when it has a
        Projects section, else 0."""
        from tailoring.assembler import PROJECTS_MIN
        return PROJECTS_MIN if "projects" in (self.sections or []) else 0

    @staticmethod
    def _pname(p: dict) -> str:
        return str(p.get("org") or p.get("title") or p.get("name") or "").strip()

    def _hidden_project(self, entry: dict) -> bool:
        """The person took this project off this resume in this chat (a hide switch, a swap, a
        "do not mention" constraint)."""
        from applicant.rules import project_id
        if self.session_choices.get(project_id(entry)) == "hide":
            return True
        avoid = self._avoid_token_sets()
        return bool(avoid) and self._item_blocked(entry, avoid)

    def _planned_projects(self) -> list[dict]:
        """The person's own projects the coming build will show: on the profile, not a
        placeholder, not taken off this resume."""
        return [p for p in (self.profile or {}).get("projects") or []
                if isinstance(p, dict) and not p.get("suggested") and self._pname(p)
                and not self._hidden_project(p)]

    def _saved_candidates(self, have: list) -> list[dict]:
        """The person's saved projects (their saved profile and this chat's material) that are
        not on this resume: real ones with bullets, never one they took off it."""
        from intake.links import same_title
        out: list[dict] = []
        whole = [p for p in (self.profile or {}).get("projects") or [] if isinstance(p, dict)]
        for p in list((self.saved_profile or {}).get("projects") or []) \
                + list(self.essentials.get("projects") or []):
            if not isinstance(p, dict) or p.get("suggested") or not self._pname(p):
                continue
            if not any(str(b.get("text") if isinstance(b, dict) else b or "").strip()
                       for b in p.get("bullets") or []):
                continue
            if any(same_title(self._pname(p), self._pname(q)) for q in whole + out + list(have)):
                continue
            if self._hidden_project(p):
                continue
            out.append(dict(p))
        return out

    def _skeleton_declined(self) -> list:
        """The declines the pre-build check reads. With GitHub known, "any projects you'd like
        to include?" is not asked before a build from the saved profile: the build fills the
        template's projects from the person's repositories (_auto_fill_projects), and a "no"
        there would have kept their repositories off. Never saved as a decline."""
        dec = list(self.essentials.get("declined", []) or [])
        if "projects" not in dec and self._agent_on() and self._projects_floor():
            gh = self._github_view()
            if gh.get("login") or gh.get("resume_login"):
                dec.append("projects")
        return dec

    def _auto_fill_projects(self) -> None:
        """Before a build: fill the template's project floor (see above). Records what it did in
        ``self._auto_fill`` for the message after the build. Nothing happens when the template
        has no Projects section, the page already meets the floor, or the person said they have
        no projects."""
        self._auto_fill = None
        if not self._agent_on():
            return
        floor = self._projects_floor()
        if not floor:
            return
        have = self._planned_projects()
        need = floor - len(have)
        if need <= 0:
            return
        gh = self._github_view()
        login = str(gh.get("login") or gh.get("resume_login") or "")
        res = {"floor": floor, "had": len(have), "need": need, "login": login, "added": [],
               "judged": False, "read": False, "alternatives": False, "terms": []}
        self._auto_fill = res
        if "projects" in (self.essentials.get("declined") or []):
            # "I don't have projects": nothing is added behind their back (as
            # _restore_saved_projects); the line after the build still says what the template
            # holds, once.
            res["declined"] = True
            return
        extra = self._saved_candidates(have)
        if not login and not extra:
            return
        try:
            got = self._rank_for_job(login, extra_projects=extra)
        except Exception:      # noqa: BLE001 - nothing judged, nothing claimed
            got = {"ok": False}
        if not got.get("ok"):
            return
        from applicant.rules import project_id
        from ui.repo_rank import entry_for
        res["read"] = True
        res["terms"] = list(got.get("terms") or [])
        repos = [r for r in got.get("repos") or [] if isinstance(r, dict)]
        res["judged"] = bool(login and repos)
        fit_of = {self._pname({"org": p.get("name")}).lower(): p.get("fit") for p in got.get("projects") or []
                  if isinstance(p, dict)}
        rank_of = {"strong": 0, "some": 1}
        cands = []
        for i, p in enumerate(extra):
            fit = fit_of.get(self._pname(p).lower())
            if fit in rank_of:
                cands.append((rank_of[fit], 0, i, "saved", p, fit))
        for i, r in enumerate(repos):
            if r.get("fit") not in rank_of or not r.get("bullets") or r.get("on_resume"):
                continue
            if self._hidden_project(entry_for(r)):
                continue
            cands.append((rank_of[r["fit"]], 1, i, "repo", r, r["fit"]))
        cands.sort(key=lambda c: c[:3])            # strong before some; a saved project wins a tie
        pick = cands[:need]
        res["alternatives"] = any(c[3] == "repo" for c in cands[need:])
        added = []
        for _f, _s, _i, kind, item, fit in pick:
            if kind != "saved":
                continue
            entry = dict(item)
            self.profile.setdefault("projects", []).append(entry)
            self.session_choices[project_id(entry)] = "show"
            added.append({"name": self._pname(entry), "kind": "saved", "fit": fit, "terms": []})
        repos_in = [c[4] for c in pick if c[3] == "repo"]
        if repos_in:
            got_add = self.add_projects([entry_for(r) for r in repos_in], source="github", rebuild=False)
            names = set(got_add.get("added") or [])
            for r in repos_in:
                name = str(r.get("display") or r.get("name") or "")
                if name in names:
                    added.append({"name": name, "kind": "github", "fit": r.get("fit"),
                                  "terms": list(r.get("terms") or [])[:4]})
        res["added"] = added
        if added:
            self._auto_added = list(dict.fromkeys(list(self._auto_added or [])
                                                  + [a["name"] for a in added]))

    def _on_page(self, name: str) -> bool:
        from ui.repo_rank import same_project
        used = getattr(self.assembled, "profile_used", None) or {}
        return any(isinstance(p, dict) and same_project(self._pname(p), name)
                   for p in used.get("projects") or [])

    def _recommend(self, n: int) -> tuple[str, dict | None]:
        """``n`` project ideas for this job to build (ui/app._session_ideas), as one sentence and
        the ideas card whose buttons start each build. ("", None) without ideas."""
        if n <= 0 or not callable(self.ideas_for):
            return "", None
        try:
            ideas = [i for i in (self._ideas().get("ideas") or [])
                     if isinstance(i, dict) and str(i.get("title") or "").strip()][:n]
        except Exception:      # noqa: BLE001
            ideas = []
        if not ideas:
            return "", None
        titles = [str(i["title"]).strip() for i in ideas]
        one = len(titles) == 1
        line = (f"I recommend building {_and_list(titles)}. Once you build {'it' if one else 'them'} "
                f"and pass a short quiz, I'll add {'it' if one else 'them'} to your resume.")
        card = None
        if callable(self.start_build):
            from agent.resume_chat import ideas_card
            tok = self._offer_build(ideas)
            if tok:
                card = dict(ideas_card(ideas, tok, self.role or ""), offer=self.PROJECT_OFFER)
        return line, card

    def _auto_fill_say(self, msgs: list) -> list | None:
        """After a build: ONE message for what the template floor's auto-fill did, with its
        cards. None when it has nothing to say (the projects verdict may speak instead)."""
        import secrets as _secrets
        import time as _time
        res, self._auto_fill = self._auto_fill, None
        if not res or self.assembled is None or self.essentials.get("unattended"):
            return None
        if res.get("declined") and res["had"] > 0:
            return None
        floor, had, need = res["floor"], res["had"], res["need"]
        added = [a for a in res.get("added") or [] if self._on_page(a["name"])]
        gh_added = [a["name"] for a in added if a["kind"] == "github"]
        saved_added = [a["name"] for a in added if a["kind"] == "saved"]
        cards: list = []
        num = self._NUM_WORDS
        if added:
            if saved_added and gh_added:
                text = (f"I added {_and_list(saved_added)} from your saved projects and "
                        f"{_and_list(gh_added)} from your GitHub, because they fit this job.")
            elif saved_added:
                one = len(saved_added) == 1
                text = (f"I added {_and_list(saved_added)} from your saved projects, because "
                        f"{'it fits' if one else 'they fit'} this job.")
            elif len(gh_added) == 1:
                text = f"I added your GitHub project {gh_added[0]}, which fits this job."
            else:
                text = (f"I added {num.get(len(gh_added), str(len(gh_added)))} of your GitHub "
                        f"projects that fit this job: {_and_list(gh_added)}.")
            if gh_added and res.get("alternatives"):
                text += f" Want a different one? Click {self.SWAP_LABEL}."
                tok = _secrets.token_urlsafe(18)
                self.action_tokens[tok] = {"kind": "swap_auto", "replace": list(gh_added),
                                           "login": res.get("login") or "", "used": False,
                                           "at": _time.time()}
                for old in list(self.action_tokens)[:-20]:
                    self.action_tokens.pop(old, None)
                cards.append({"type": "buttons", "offer": self.PROJECT_OFFER,
                              "buttons": [{"label": self.SWAP_LABEL, "token": tok, "choice": "swap"}]})
            elif gh_added:
                text += " Want a different one? Tell me which of your GitHub projects to use."
            rem = need - len(added)
            if rem > 0:
                text += (f" This template has space for {floor} projects, so there is room for "
                         f"{num.get(rem, str(rem))} more.")
                line, card = self._recommend(rem)
                if line:
                    text += " " + line
                    if card:
                        cards.append(card)
            kind = "projects_auto_added"
            exact = gh_added + saved_added
        else:
            if self._floor_said:
                return None
            gaps = self._project_gaps() or [str(t) for t in res.get("terms") or []][:2]
            asks = self._term_words(gaps).replace(" or ", " and ")
            none_fit = bool(res.get("judged"))
            buttons = []
            if had == 0:
                lead = ("None of your GitHub projects closely match this job. " if none_fit else "")
                if self.entry == "template":
                    text = lead + (f"This template has space for {floor} projects, and you don't have "
                                   + ("any that fit yet" if none_fit else "any yet")
                                   + ", so your resume won't fully match the template. Adding "
                                   "projects will fill that space.")
                else:
                    text = lead + (f"Your resume is ready. Adding at least {floor} projects would make "
                                   "it stronger and more well-rounded. Want me to suggest some that "
                                   "fit this job?")
                buttons.append({"label": "Suggest projects", "send": self.SUGGEST_SEND})
            elif none_fit:
                text = ("None of your GitHub projects closely match this job"
                        + (f", which asks for {asks}." if asks else "."))
                line, card = self._recommend(need)
                if line:
                    text += " " + line + " Or tell me which of your GitHub projects to use instead."
                    if card:
                        cards.append(card)
                else:
                    text += (" I can help you build one for this job, or tell me which of your "
                             "GitHub projects to use instead.")
                    buttons.append({"label": "Build a project for this job", "send": self.BUILD_ONE_SEND})
            else:
                text = f"This template has space for {floor} projects, and your resume has {had}."
                line, card = self._recommend(need)
                if line:
                    text += " " + line
                    if card:
                        cards.append(card)
                elif res.get("login"):
                    text += " I can help you build one for this job."
                    buttons.append({"label": "Build a project for this job", "send": self.BUILD_ONE_SEND})
            if not res.get("login"):
                text += " " + CONNECT_GITHUB_LINE
                buttons.append(dict(self.PROJECT_OFFER_CONNECT))
            if buttons:
                cards.insert(0, {"type": "buttons", "offer": self.PROJECT_OFFER, "buttons": buttons})
            self._floor_said = True
            kind, exact = "projects_floor", []
        self._project_offered = True          # the first build's verdict never repeats this
        self._fact(kind, text, exact=exact or None, added=exact or None,
                   template_space=floor, projects_before=had,
                   how_got_here=("chose this template" if self.entry == "template"
                                 else "tailor and apply from a job"),
                   point_to="say it in one or two plain sentences; the buttons are below")
        msgs.append(text)
        self._append("agent", text)
        if cards:
            self.history[-1]["card"] = cards[0]
            if len(cards) > 1:
                self.history[-1]["cards"] = cards
        self._persist()
        return cards

    def _apply_swap_auto(self, token: str, rec: dict) -> dict:
        """[Swap] under the auto-fill's message: the person's repositories ranked for this job,
        as the card with checkboxes; the ones they tick take the places of the projects the
        auto-fill added (``replace``)."""
        from agent.resume_chat import repo_fit_card
        rec["used"] = True
        login = str(rec.get("login") or "") or self._github_add_login()
        try:
            got = self._rank_for_job(login) if login else {"ok": False}
        except Exception:      # noqa: BLE001
            got = {"ok": False}
        if not got.get("ok"):
            rec["used"] = False
            st = self._state([])
            st.update({"action_ok": False,
                       "action_error": "I couldn't read your repos just now. Try again in a moment."})
            return st
        for r in got.get("repos") or []:
            r["on_resume"] = self._on_resume(r)
        alts = [r for r in got.get("repos") or [] if r.get("fit") in self.AUTO_FITS
                and not r.get("on_resume") and r.get("bullets")]
        replace = [n for n in rec.get("replace") or [] if self._on_page(n)]
        self._mark_card_used(token)
        if not alts:
            msg = self._fact("swap_none", "None of your other GitHub projects fit this job. Tell me "
                             "which of your GitHub projects to use, by name, and I'll put it on.")
            self._append("agent", msg)
            self._persist()
            st = self._state([msg])
            st.update({"action_ok": True})
            return st
        tok = self._offer(alts)
        self.action_tokens[tok]["replace"] = replace
        card = repo_fit_card(got, tok)
        msg = self._fact("swap_pick", "Here are your GitHub projects, ranked for this job. Tick the "
                         "ones you want and click Add selected to this resume, and I'll swap them in "
                         f"for {_and_list(replace) or 'the ones I added'}.",
                         exact=replace or None, replaces=replace)
        self._append("agent", msg)
        self.history[-1]["card"] = card
        self._persist()
        st = self._state([msg], cards=[card])
        st.update({"action_ok": True})
        return st

    def _make_room(self, replace: list, k: int) -> list[str]:
        """Take up to ``k`` of the auto-fill's projects (``replace``, the weakest last) off this
        resume, so the ones the person chose take their places. Returns the names taken off."""
        from applicant.rules import project_id
        out = []
        for name in list(reversed([n for n in replace or [] if self._on_page(n)]))[:max(0, k)]:
            self.session_choices[project_id({"org": name})] = "hide"
            out.append(name)
        if out:
            self._auto_added = [n for n in self._auto_added or [] if n not in out]
        return out

    # -- one proactive offer after the first build (plan PR 10) ------------------------- #
    PROJECT_OFFER = "projects"
    PROJECT_OFFER_BUTTONS = (
        {"label": "Check my GitHub", "send": "Check my GitHub for projects that fit this job"},
        {"label": "Build a project for this job", "send": "Build me a project for this job"},
    )
    # Neither connected nor a username on the resume: nothing to check yet, so the first button
    # connects (one click), and the chat checks the repos by itself once it is connected.
    PROJECT_OFFER_CONNECT = {"label": "Connect GitHub", "nav": "github"}

    def _project_offer(self, msgs: list) -> list:
        """At the first build in this chat (agent flag on): the projects already judged against
        this job (``_project_verdict``), said in one line with its button. Never "I can check
        your GitHub if you'd like": the check is done before the person hears about it (Kofi,
        2026-11-11). Nothing is said when the projects already fit. Never repeated in this
        session. Returns the cards for this turn's state."""
        if self._project_offered or not self._agent_on() or self.assembled is None \
                or self.essentials.get("unattended"):
            return []
        self._project_offered = True       # judged at the first build only, offered or not
        if any((c or {}).get("offer") == self.PROJECT_OFFER for t in self.history
               if isinstance(t, dict) for c in [t.get("card")] + list(t.get("cards") or [])
               if isinstance(c, dict)):
            return []
        v = self._project_verdict()
        if not v:
            return []
        labels = [b["label"] for b in (v.get("card") or {}).get("buttons") or []]
        self._fact("project_offer", v["text"], exact=list(v.get("exact") or []),
                   verdict=v["text"], buttons_below=labels,
                   point_to="the projects were already judged against this job; say the verdict "
                            "in one line and point to the button below, never offer to check")
        msgs.append(v["text"])
        self._append("agent", v["text"])
        if v.get("card"):
            self.history[-1]["card"] = v["card"]
        self._persist()
        return [v["card"]] if v.get("card") else []

    # (2026-12-21, Kofi) The job's skills only the person can claim are a tick list in the chat:
    # nothing ticked to start, tick the ones you have used, ONE Add puts them all on and the page
    # rebuilds once; "None of these" answers it. When the Skills lines stop short of the edge the
    # list says so, so the person knows ticking is how the lines fill (never a typed question).
    CHIPS = 10
    CHIPS_LINE = ("Optional: this job also asks for the skills below. Tick any you've used, then "
                  "press Add.")
    CHIPS_LINE_SHORT = ("Your Skills lines need a few more skills to fill the page. This job asks "
                        "for the ones below. Tick any you've used, then press Add.")

    def _skills_short(self) -> bool:
        """The page's Skills lines lack real material to run full (tailoring/linefit.py line_gaps)."""
        gaps = getattr(self.assembled, "line_gaps", None) or {}
        return bool(gaps.get("skills_needed") or gaps.get("short_skills"))

    def _chips_card(self) -> dict | None:
        """The job's terms only the person can claim, as a tick list (a tick is the person saying
        they have it, the keyword panel's ADD)."""
        try:
            un = self._unsupported_terms()
        except Exception:      # noqa: BLE001
            return None
        if not un:
            return None
        return {"type": "keyword_chips", "terms": un[: self.CHIPS], "short": self._skills_short()}

    def _chips_line(self, chips: dict | None) -> str:
        return self.CHIPS_LINE_SHORT if (chips or {}).get("short") else self.CHIPS_LINE

    @_one_voice
    def _done_reply(self) -> dict:
        """"Are we done with this resume?": the real checklist, read from the page (Kofi,
        2026-11-11). First the job's supported terms go on the page and the projects are judged;
        then one message: the page and its fill, the keyword match (before and after), the
        projects verdict, anything genuinely missing, the terms only the person can claim as
        chips, and ONE recommended next action with its button."""
        if self.assembled is None:
            return self._state()
        self.refresh_render()
        placed = {}
        try:
            placed = self._place_job_terms() or {}
        except Exception:      # noqa: BLE001 - the checklist reads the page as it is
            placed = {}
        v = None
        if self._agent_on():
            try:
                v = self._project_verdict()
            except Exception:      # noqa: BLE001
                v = None
        a = self.assembled
        cov = self.coverage_dict()
        facts = self._page_facts()
        fill = self._page_fill_pct()
        one_page = bool(a.ok and a.compile is not None and a.compile.pages == 1)
        chips = self._chips_card()
        lines = []
        lines.append("- Page: " + (f"one page, {fill}% full." if one_page else "it runs past one page."))
        kw = (f"- Keywords: {len(cov.get('present') or [])} of {cov.get('terms')} job terms are on "
              f"the page ({cov.get('ratio')}%")
        added = [t for t in placed.get("added") or [] if t]
        if added and placed.get("before") is not None and placed.get("before") != cov.get("ratio"):
            kw += f", up from {placed['before']}%). I added {self._term_words(added).replace(' or ', ' and ')} from your own material."
        else:
            kw += ")."
        shown = list((self.term_report() or {}).get("in_bullets") or [])
        if shown:
            kw += (f" {len(shown)} of them {'is' if len(shown) == 1 else 'are'} shown as work in "
                   f"your bullets: {self._term_words(shown[:6]).replace(' or ', ' and ')}.")
        lines.append(kw)
        if v:
            lines.append("- Projects: " + v["text"])
        missing = []
        if facts.get("roles_without_title"):
            missing.append("a title for " + ", ".join(facts["roles_without_title"][:3]))
        if facts.get("roles_without_dates"):
            missing.append("dates for " + ", ".join(facts["roles_without_dates"][:3]))
        used = getattr(a, "profile_used", None) or {}
        for sec in self._empty_sections(used):
            missing.append(f"your {sec} section is empty")
        flagged = self._suggested_projects()
        if flagged:
            missing.append("a placeholder project to replace: " + ", ".join(flagged))
        if missing:
            lines.append("- Still missing: " + "; ".join(missing) + ".")
        if chips:
            lines.append("- " + self._chips_line(chips))
        # One recommended next action.
        action_card = None
        if not one_page:
            nxt = "Next: shorten something on the edit page so it fits one page."
        elif flagged or facts.get("roles_without_title") or facts.get("roles_without_dates"):
            nxt = "Next: fill in what is missing right on the page."
            action_card = {"type": "buttons", "buttons": [{"label": "Edit the page", "nav": "edit"}]}
        else:
            # The page is done: say so. A better project and the skills only the person can claim
            # are offered, never set as tasks (Kofi, 2026-11-16: "You keep giving me work to do").
            nxt = "It's ready to send. Click Accept & Save to keep it in Resumes."
            action_card = {"type": "buttons", "buttons": [{"label": "Accept & Save", "nav": "accept"}]}
        pending = bool(missing or not one_page)
        head = "Almost. Here's where it stands:" if pending else "Yes, it's ready. Here's where it stands:"
        text = head + "\n" + "\n".join(lines) + "\n\n" + nxt
        cards = [c for c in (chips, (v or {}).get("card") if one_page and not missing else None,
                             action_card) if c]
        self._model_said(text)            # said exactly as read from the page
        self._append("agent", text)
        if cards:
            self.history[-1]["card"] = cards[0]
            if len(cards) > 1:
                self.history[-1]["cards"] = cards
        self._persist()
        return self._state([text], cards=cards)

    @staticmethod
    def _term_words(terms: list) -> str:
        """Job terms as a sentence says them: "machine learning or Natural Language Processing"."""
        def low(t):
            t = str(t)
            w = t.split()
            return t[0].lower() + t[1:] if len(w) > 1 and w[0][:1].isupper() and w[0][1:].islower() \
                and all(x.islower() for x in w[1:]) else t
        xs = [low(t) for t in terms if str(t).strip()]
        return xs[0] if len(xs) == 1 else ", ".join(xs[:-1]) + " or " + xs[-1] if xs else ""

    def _project_gaps(self) -> list[str]:
        """The two job terms the page most clearly lacks, for the projects verdict: the job's
        methods first (machine learning, NLP), its named tools after."""
        from tailoring.inferred_support import is_named_tool
        try:
            un = self._unsupported_terms()
        except Exception:      # noqa: BLE001
            return []
        return ([t for t in un if not is_named_tool(t)] + [t for t in un if is_named_tool(t)])[:2]

    def _projects_settled(self) -> bool:
        """The person already acted on a projects offer in this chat (Swap it in, Add it, Build):
        the projects are decided, so no further swap is offered. A second offer, for another
        repo, read as the same question asked again (Kofi, 2026-11-16)."""
        for t in self.history or []:
            for c in [t.get("card")] + list(t.get("cards") or []):
                if isinstance(c, dict) and c.get("offer") == self.PROJECT_OFFER and c.get("used"):
                    return True
        return False

    def refresh_render(self) -> bool:
        """Render the page again from what is on it, with no model call, when the renderer has
        changed since it was built (a restored chat kept the old PDF: project dates still showed
        after the fix that drops them). Kept only when it is still one page and no worse. Returns
        True when the page changed."""
        from tailoring.assembler import extract_preamble, render_cv
        from tailoring.compiler import compile_tex
        import copy as _copy
        from tailoring.facts import restore_facts
        a = self.assembled
        if a is None or not getattr(a, "profile_used", None):
            return False
        # A chat reopened days later shows the person's facts as they are saved now, not the
        # job title its page was built with (tailoring/facts.py).
        used = _copy.deepcopy(a.profile_used)
        restore_facts(used, self._fact_anchor(), where="reopened page")
        try:
            pre = extract_preamble(self.template)
            now = render_cv(pre, used, self.sections, headings=self.headings)
            if now == (a.tex_source or ""):
                return False
            r = compile_tex(render_cv(pre, used, self.sections, probe=True,
                                      headings=self.headings), self.workdir, jobname=self.jobname)
        except Exception:      # noqa: BLE001 - the page stays as it was
            return False
        base_over = getattr(getattr(a, "compile", None), "overfull_count", 0) or 0
        if not (r and r.ok and r.pages == 1 and (r.overfull_count or 0) <= base_over):
            return False
        a.profile_used = used
        a.tex_source, a.compile, a.pdf_path = now, r, r.pdf_path
        if r.fill_ratio is not None:
            a.fill_ratio = r.fill_ratio
        self._pdf_v += 1
        self._persist()
        return True

    def _project_verdict(self) -> dict | None:
        """The projects judged against this job, decided, not offered (Kofi, 2026-11-11): the
        person's public repositories ranked for the job (ui/repo_rank.py: by the connected login,
        else the GitHub username on the resume, no sign in needed) against the projects on the
        page. {"text", "card"}, or None when the projects on the page already fit (one is a
        strong fit) or nothing can be judged.

        - a repository fits better: "Your projects don't show X or Y, which this role asks for.
          Of your N public repos, R fits better." [Swap it in]
        - none does: "None of your N public repos shows X or Y. I can build two small projects
          for this role." [Build 2 projects]
        - no GitHub known: one line and the Connect GitHub button."""
        import secrets as _secrets
        import time as _time
        from applicant import rules as _R
        from ui.repo_rank import entry_for
        if self.assembled is None:
            return None
        if self._projects_settled():
            return None
        key = self._job_key() + ":" + str(self._pdf_v)
        cached = getattr(self, "_verdict_cache", None)
        if isinstance(cached, dict) and cached.get("key") == key:
            return cached.get("verdict")
        gaps = self._project_gaps()
        gap_words = self._term_words(gaps)
        gh = self._github_view()
        login = str(gh.get("login") or gh.get("resume_login") or "")
        verdict = None
        if not login:
            cov = self.coverage_dict()
            if gaps and self._projects_weak_for_job(list(cov.get("present") or [])
                                                    + list(cov.get("missing_supported") or []) + gaps):
                verdict = {"text": f"Your projects don't show {gap_words}, which this role asks for. "
                                   + CONNECT_GITHUB_LINE,
                           "card": {"type": "buttons", "offer": self.PROJECT_OFFER,
                                    "buttons": [dict(self.PROJECT_OFFER_CONNECT)]}}
            self._verdict_cache = {"key": key, "verdict": verdict}
            return verdict
        try:
            got = self._rank_for_job(login)
        except Exception:      # noqa: BLE001 - nothing judged, nothing said
            got = {"ok": False}
        if not got.get("ok"):
            self._verdict_cache = {"key": key, "verdict": None}
            return None
        rank_of = {"strong": 0, "some": 1, "none": 2, "unknown": 3}
        repos = [r for r in got.get("repos") or [] if isinstance(r, dict)]
        n = len(repos)
        if not n:
            # GitHub could not be read (its hourly limit without sign in) or there are no repos:
            # nothing true to say about them.
            self._verdict_cache = {"key": key, "verdict": None}
            return None
        current = [(p.get("name"), p.get("fit") or "unknown") for p in got.get("projects") or []]
        current += [(r.get("name"), r.get("fit") or "unknown") for r in repos if r.get("on_resume")]
        if any(f == "strong" for _n, f in current):
            self._verdict_cache = {"key": key, "verdict": None}
            return None
        worst = max(current, key=lambda x: rank_of.get(x[1], 3)) if current else None
        gap_low = {g.lower() for g in gaps}
        cands = [
            r for r in repos if not r.get("on_resume") and r.get("fit") in ("strong", "some")
            # a repository whose README gave no checked bullet would go on the page as one bare
            # "Built with" line: never swapped in for a project with real bullets
            and r.get("bullets")
            and (worst is None or rank_of[r["fit"]] < rank_of.get(worst[1], 3)
                 or gap_low & {str(t).lower() for t in r.get("terms") or []})]
        if not gaps and not cands:
            self._verdict_cache = {"key": key, "verdict": None}
            return None
        if cands:
            best = cands[0]
            shows = [str(t) for t in best.get("terms") or []][:2]
            lead = (f"Your projects don't show {gap_words}, which this role asks for. " if gaps
                    else "Your projects are a weak fit for this role. ")
            bname = str(best.get("display") or best["name"])
            text = (lead + f"Of your {n} public repos, {bname} fits better"
                    + (f": it shows {self._term_words(shows).replace(' or ', ' and ')}." if shows else "."))
            drop, drop_name = "", ""
            if worst is not None:
                drop_name = str(worst[0] or "")
                page = getattr(self.assembled, "profile_used", None) or {}
                for it in _R.items(self.profile or {}) + _R.items(page):
                    if it["kind"] == "project" and drop_name and \
                            _R.project_name({"org": it["org"]}).lower() == drop_name.lower():
                        drop = it["id"]
                        break
                if not drop:
                    drop_name = ""
            tok = _secrets.token_urlsafe(18)
            self.action_tokens[tok] = {"kind": "swap_project", "entry": entry_for(best), "drop": drop,
                                       "drop_name": drop_name, "used": False, "at": _time.time(),
                                       "name": bname, "terms": shows}
            label = "Swap it in" if drop else "Add it"
            verdict = {"text": text, "exact": [bname],
                       "card": {"type": "buttons", "offer": self.PROJECT_OFFER,
                                "buttons": [{"label": label, "token": tok, "choice": "swap"}]}}
        else:
            shown_elsewhere = any(gap_low & {str(t).lower() for t in r.get("terms") or []} for r in repos)
            text = (f"Your projects don't show {gap_words}, which this role asks for, and none of your "
                    f"{n} public repos describes one well enough to put on the page." if shown_elsewhere
                    else f"None of your {n} public repos shows {gap_words}.")
            card = None
            if callable(self.start_build) and callable(self.ideas_for):
                text += " I can build two small projects for this role."
                tok = _secrets.token_urlsafe(18)
                self.action_tokens[tok] = {"kind": "build_two", "used": False, "at": _time.time()}
                card = {"type": "buttons", "offer": self.PROJECT_OFFER,
                        "buttons": [{"label": "Build 2 projects", "token": tok, "choice": "build_two"},
                                    {"label": "No thanks", "token": tok, "choice": "decline"}]}
            verdict = {"text": text, "card": card}
        for old in list(self.action_tokens)[:-20]:
            self.action_tokens.pop(old, None)
        self._verdict_cache = {"key": key, "verdict": verdict}
        return verdict

    def _projects_weak_for_job(self, terms: list) -> bool:
        """True when this resume has no project, or none of its projects names any of the job's
        skills (``terms``) in its name, tools or bullets."""
        projs = self._resume_projects(github_too=True)
        if not projs:
            return True
        pats = [re.compile(r"(?<![A-Za-z0-9])" + re.escape(str(t).strip()) + r"(?![A-Za-z0-9])", re.I)
                for t in terms if str(t).strip()]

        def text(p):
            bits = [p.get(k) for k in ("org", "title", "name", "tools", "description")]
            for b in p.get("bullets") or []:
                bits.append(b.get("text") if isinstance(b, dict) else b)
            return " ".join(str(x) for x in bits if x)

        return not any(pat.search(text(p)) for p in projs for pat in pats)

    def undated_projects_note(self) -> str:
        """One honest line when this template shows project dates and a rendered project has
        none (project dates are SOFT, so the build went ahead): "Without dates, X reads as
        undated; recruiters may weigh it less." Empty when every shown project is dated."""
        if self.sections and "projects" not in self.sections:
            return ""
        used = getattr(self.assembled, "profile_used", None) or self.profile or {}
        names = [str(p.get("title") or p.get("org") or "").strip()
                 for p in (used.get("projects") or []) if isinstance(p, dict)
                 and not str(p.get("dates") or "").strip()
                 # a personal project (repo link) prints no dates by design: nothing to nag about
                 and not (p.get("link") or p.get("url") or p.get("personal"))]
        names = [n for n in names if n]
        if not names:
            return ""
        who = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
        if len(names) == 1:
            text = f"Without dates, {who} reads as undated; recruiters may weigh it less."
        else:
            text = f"Without dates, {who} read as undated; recruiters may weigh them less."
        return self._fact("undated_projects", text, exact=names, projects_without_dates=names,
                          why="recruiters may weigh an undated project less")

    @_locked
    @_builds("draft")
    def build_from_saved(self, lead=None):
        """Build directly from the saved profile, tailored to this job, the
        response to "use what you already know about me"."""
        self._feed_read_job()
        return self._build_from_saved(lead)

    def _build_from_saved(self, lead=None):
        if self.saved_profile and self.saved_profile.get("experience"):
            # The required-section answers given in THIS chat (asked before the first build)
            # live in essentials; the saved profile may not have them yet. Without this, a
            # returning person's "I enjoy chess and hiking" was asked for and then dropped.
            base = dict(self.saved_profile)
            for k in ("extracurricular", "interests"):
                # What this chat holds wins over the saved copy: an answer merged into the
                # Interests on file ("... and swimming") used to build from the old line.
                if self.essentials.get(k):
                    v = self.essentials[k]
                    base[k] = [dict(x) for x in v if isinstance(x, dict)] if isinstance(v, list) else v
            self._restore_saved_projects(base)
            self._restore_project_bullets(base)
            import copy as _copy
            # "What changed" is measured against the person's material as this build started
            # from it: a project or bullet restored from their intake is theirs, not a change.
            change_base = _copy.deepcopy(normalize_profile(base))
            self.profile = normalize_profile(base)
            # HARD RULE (memory: complete-cv-fills-page): the template's page-filling
            # sections are collected BEFORE the first build and never deferred to post-build
            # enrichment. Deferring is exactly what shipped half pages: the CV appeared, and
            # only then did we ask about clubs and interests. This holds even under a "just
            # build it" override, that asks to skip the OPTIONAL extras, not to be handed
            # the half page this rule exists to prevent. An explicit "I have none" is still
            # the escape hatch, and §4b means it's asked once and reused for every later job.
            # Only the unattended auto-apply path skips it: nobody is there to answer.
            if not self.essentials.get("unattended"):
                open_req = self._open_required_sections()
                if open_req:
                    # Asked already and the build was requested again (the build button,
                    # "just build it"): one plain line with the two ways forward, never
                    # the same question again. That repeat was a silent loop (2026-11-05).
                    if self.essentials.get("asked_required"):
                        return self._nudge_required(open_req)
                    return self._ask_required_sections(open_req)
            # Gate the saved profile too, critical tier only under an override.
            override = bool(self.essentials.get("override"))
            missing = _missing_skeleton(*_flatten_profile(self.profile),
                                        declined=self._skeleton_declined(),
                                        critical_only=override)
            if missing:
                return self._ask_missing(missing, critical=override)
            self.stage = "drafting"
            self._apply_essentials_locations()  # never drop an experience location (hard rule)
            date_flags = self._flag_placeholder_dates()  # year-only -> flagged placeholder months
            _activity.step("match", "Matching your experience", "to the skills this job asks for")
            self._reselect_skills()  # this job's block from their whole pool, not the last job's
            self._validate_skills()  # drop any saved skill the person's material can't support
            self._fill_skills()   # foreground supported JD terms (no stretch, ragged if short)
            self._dedupe_skill_groups()  # one term, one line
            self._apply_memory_selection()  # P1: record why these belong (reasoning only, surfaced)
            # reword the saved bullets toward THIS job, from a constraint-filtered COPY so a
            # 'do not mention X' never renders; the durable self.profile stays whole (restored below)
            self._new_build()
            self._auto_fill_projects()  # the template's project floor, saved projects + GitHub
            self._change_base = change_base
            self._terms_before_build()
            self.assembled = assemble_cv(
                self.template, self._render_profile(), self.jd, self.llm, self.workdir,
                jobname=self.jobname, tailor=True, sections=self.sections,
                headings=self.headings, choices=self._choices_plan(),
                keep=self.kept_trims, material=self._fit_material(),
                fit_lines=True, skill_pool=self._skill_pool(),
                skill_cap=self._skill_cap(), skill_keep=self._skill_keep(),
                skill_stated=self._skill_stated(),
                role_terms=self._role_terms(), facts=self._fact_anchor())
            self._terms_after_build()
            self._last_reverted = list(getattr(self.assembled, "reverted", None) or [])
            self._written = list(getattr(self.assembled, "written", None) or [])
            self.profile = self._whole_profile_after_render(self.assembled.profile_used)
            self._pdf_v += 1
            self.dirty = False
            self._after_build()
            self.stage = "review"
            self._persist()
            # The build's summary in the chat (_builds) says what was built; no lead line
            # repeats it. What was said before the build (the reply to the answer that let it
            # start) stays above it.
            msgs = list(lead or [])
            if self._bt is not None:
                self._bt["lead"] = len(msgs)
            return self._review_tail(msgs, date_flags, saved=True)
        if self.essentials.get("experience"):
            return self.draft(lead=[self._fact("building", "Using what I already have on file.")])
        note = self._fact("ask_missing", "I don't have a saved profile yet, tell me your name and "
                          "work history and I'll build one.", no_saved_profile=True,
                          ask="their name and work history")
        self._append("agent", note)
        return self._state([note])

    def _ensure_richness(self):
        # Real, JD-relevant skills grouped like the template, no company/location
        # filler. (draft_profile may already provide skills; only fill if empty.)
        if not self.profile.get("skills"):
            from tailoring.keywords import (SKILL_CATEGORIES, classify_skill,
                                            supported_skills, term_present)
            # Group across ALL the CV's categories. This used to sort into exactly two
            # buckets and emit two skinny lines, which is the 4-5 category rule broken by
            # construction (memory skills-five-categories-fill-page): no amount of real
            # material could produce a third row.
            groups: dict[str, list[str]] = {c: [] for c in SKILL_CATEGORIES}
            # Only skills the person's OWN material supports -- never bare JD terms, and
            # never a term that lives only in a drafted placeholder bullet (validate against
            # the same genuine-material source _validate_skills uses), which would be
            # fabrication when the profile carries no skills of its own.
            genuine = self._skill_source_text()
            for t in supported_skills(self.jd, self.profile):
                if not term_present(t, genuine):
                    continue
                groups[classify_skill(t)].append(t)
            # Keep the categories' order stable, and drop the empties: a category with no
            # real terms behind it is a blank row, not a filled page.
            self.profile["skills"] = {
                cat: ", ".join(list(dict.fromkeys(terms))[:10])
                for cat in SKILL_CATEGORIES if (terms := groups[cat])
            }

    def _apply_real_bullets(self):
        """The person's REAL accomplishment bullets (from an uploaded CV or the
        enrichment interview) always win over drafted ones, and every role is flagged
        drafted_bullets True/False DETERMINISTICALLY here, never trusting the model
        to set it, so the 'light CV' detector reliably fires the enrichment interview
        for roles that still have only placeholder prose."""
        real = {}
        for j in self.essentials.get("experience", []) or []:
            org = str(j.get("org") or "").strip().lower()
            bl = [str(b).strip() for b in (j.get("bullets") or []) if str(b).strip()]
            if org and bl:
                real[org] = bl
        for e in self.profile.get("experience", []) or []:
            org = str(e.get("org") or "").strip().lower()
            for r in (e.get("roles") or [e]):
                if org in real:
                    r["bullets"] = list(real[org])   # real content replaces any draft
                    r["drafted_bullets"] = False
                else:
                    r["drafted_bullets"] = True       # placeholder -> light -> enrich

    def _apply_essentials_locations(self):
        """The org-line location under Experience is a HARD template requirement
        (every company shows its city/country), and the drafting model can't be
        trusted to preserve it. Deterministically copy each experience entry's
        location from the person's essentials or saved profile, matched by company
        name, onto the profile that gets rendered, so a location is never dropped."""
        loc: dict[str, str] = {}
        for src in (self.essentials.get("experience", []),
                    (self.saved_profile or {}).get("experience", [])):
            for j in src or []:
                if not isinstance(j, dict):
                    continue
                org = str(j.get("org") or j.get("company") or "").strip().lower()
                where = str(j.get("location") or "").strip()
                if org and where:
                    loc.setdefault(org, where)
        for e in self.profile.get("experience", []) or []:
            org = str(e.get("org") or "").strip().lower()
            if org in loc and not str(e.get("location") or "").strip():
                e["location"] = loc[org]

    def _flag_placeholder_dates(self) -> list[str]:
        """The template shows FULL-month date RANGES on EVERY dated section, Experience,
        Projects AND Extracurricular, so a year-only date ('2021') breaks consistency.
        The normal gate insists on the months; under a build override we don't block, instead fill placeholder months and MARK them so the assembler renders them in a
        warning colour and the person sees exactly which to replace. Never ships an
        invented date silently. Returns the flagged entry names."""
        from tailoring.conform import dummy_months
        flagged: list[str] = []

        def _flag(entry: dict, field: str, name: str):
            d = str(entry.get(field) or "").strip()
            if d and date_lacks_month(d):
                entry[field] = dummy_months(d)
                entry["dates_placeholder"] = True
                if name and name not in flagged:
                    flagged.append(name)

        for e in self.profile.get("experience", []) or []:
            org = str(e.get("org") or "").strip()
            for r in (e.get("roles") or [e]):
                _flag(r, "dates", org)
        for p in self.profile.get("projects", []) or []:
            _flag(p, "dates", str(p.get("title") or p.get("org") or "").strip())
        for x in self.profile.get("extracurricular", []) or []:
            _flag(x, "date", str(x.get("title") or "").strip())
        return flagged

    @staticmethod
    def _date_flag_note(orgs: list[str]) -> str:
        who = orgs[0] if len(orgs) == 1 else ", ".join(orgs[:-1]) + " and " + orgs[-1]
        return (f"I didn't have the months for {who}, so placeholder months show in <b>red</b>. "
                f"Replace them with the real months before you send.")

    def _expand_terse_bullets(self):
        """Typed notes arrive as stubby fragments ('Built SQL reporting pipelines') or
        a single comma-list that merges several distinct accomplishments, both render
        as weak, half-empty bullets. Rebuild each real-content role's (and each
        extracurricular entry's) bullets: split merged accomplishments into separate
        bullets and expand each into a full, page-width sentence, using only the
        person's own material (no invented facts). Then snap every bullet to a clean
        line count so none renders as an awkward one-and-a-half lines."""
        from tailoring.filler import is_padded

        def _looks_like_notes(bullets):
            # Typed notes are short fragments ("Built SQL reporting pipelines") or one long
            # comma-list. A bullet the person already wrote as a full sentence (an uploaded
            # CV) is finished writing; expanding it is how 120-character bullets became
            # 250-character AI prose (2026-10-07).
            if len(bullets) == 1 and bullets[0].count(",") >= 2 and len(bullets[0]) > 90:
                return True
            short = [b for b in bullets if len(b) < 70 or not b.rstrip().endswith((".", "!", "%", ")"))]
            return len(short) * 2 > len(bullets)

        def _rebuild(bullets, title, expand, entry):
            bullets = [str(b).strip() for b in (bullets or []) if str(b).strip()]
            if not bullets:
                return bullets
            if expand and _looks_like_notes(bullets):
                try:
                    grown = self.llm.expand_bullets(str(title or ""), bullets, self.jd)
                    grown = [str(b).strip() for b in (grown or []) if str(b).strip()]
                    # The expansion must say more because the notes said more, never because
                    # it reached for filler. One padded bullet discards the whole expansion.
                    joined = " ".join(bullets)
                    if grown and not any(is_padded(joined, g) for g in grown):
                        bullets = grown
                except Exception:
                    pass
            return self._fit_bullets_to_lines(bullets, entry)

        for e in self.profile.get("experience", []) or []:
            for r in (e.get("roles") or [e]):
                # Expand only roles the person gave REAL bullets for (drafted-placeholder
                # roles are handled by draft_profile + the enrichment interview); snap all.
                # The grounding entry is the EMPLOYER (all its roles, titles, tech line),
                # the same unit the assembler grounds a reword in.
                r["bullets"] = _rebuild(r.get("bullets"), r.get("title"),
                                        expand=(r.get("drafted_bullets") is False), entry=e)
        for x in self.profile.get("extracurricular", []) or []:
            x["bullets"] = _rebuild(x.get("bullets"), x.get("title"), expand=True, entry=x)

    def _fit_bullets_to_lines(self, bullets, entry=None):
        """Size each bullet so its LAST line lands NATURALLY near the right margin, the template's clean ragged-but-full look, with NO forced stretch. A bullet
        that lands in the ragged middle (a half-empty last line, or a lone word spilled
        onto a new line) is reworded, tighter or fuller, creative word choice, never
        padded with invented facts, to a measured character target, then re-measured.
        A few passes until it either fills a line to the edge or runs to a naturally
        near-full 1.5-2 lines. Width is measured, so it matches the rendered PDF.

        ``entry`` is the bullets' own employer / project / activity dict. A resize may
        reword, but never claim a skill that entry doesn't show (issue #279)."""
        from tailoring.textwidth import line_fraction, text_width_pt, BULLET_WIDTH_PT
        from tailoring.fact_gate import gate_rewrite, known_material
        from tailoring.linefit import BULLET_LAST_LINE_TARGET as TARGET
        from tailoring.filler import is_padded, tacked_on_terms
        from tailoring.keywords import introduced_skills, profile_text
        # The fact gate too (tailoring/fact_gate.py): a resize never names a tool, employer,
        # acronym or credential, nor states a figure, that the person's material does not.
        known = known_material(self.profile or {}, self.essentials or {}, entry or {},
                               list(bullets or []), *self._brain_material())
        # ONE anti-fabrication rule, shared with the assembler's reword gate
        # (assembler._iter_bullet_slots_with_grounding): the grounding is everything the
        # bullet's own entry says (title, org, tech line, sibling bullets), never the whole
        # profile. Grounding in the sibling bullets alone used to reject a skill the role's
        # tech line already lists, so a bullet the assembler accepted was refused here.
        grounding = "\n".join(str(x) for x in (bullets or []))
        if entry:
            grounding = profile_text(entry) + "\n" + grounding

        def score(frac):
            # How cleanly the last line lands (higher = better; >= TARGET is "good"). The
            # owner's rule (2026-11): every written line runs to the right edge, so a one-line
            # bullet must reach TARGET of the line and a longer bullet's LAST line too (the old
            # bars were 45% and 58%). Filling is only ever with the person's own detail: the
            # filler guard and the fact gate below still vet every rewrite, and the measured
            # loop on the real PDF (tailoring/linefit.py) settles what this estimate misses.
            if frac < 1.0 - 0.015:
                return 1.0 if frac >= TARGET else frac * 0.5
            part = frac - int(frac)
            if part <= 0.015:
                return 1.0                             # ends right at a line boundary
            if part >= TARGET:
                return part                            # last line runs close to the edge
            return part * 0.3                          # sparse last line / lone-word spill

        def chars_for(text, lines):
            avg = text_width_pt(text) / max(1, len(text))
            return max(1, int(0.985 * lines * BULLET_WIDTH_PT / avg))

        out = []
        for b in bullets:
            b = str(b).strip()
            if not b:
                continue
            best, best_score = b, score(line_fraction(b))
            asked: set[tuple[str, int]] = set()   # (text, target) requests already made
            nudge, rejected = 1.0, 0               # tighten the target after a rejection
            for _ in range(3):
                if best_score >= TARGET:
                    break
                frac = line_fraction(best)
                whole, part = int(frac), frac - int(frac)
                # Aim for the nearest full-line landing: trim a word-or-two spill back, or
                # fill out the current line otherwise.
                target = 1 if frac < 1.0 else (whole if part < 0.30 else whole + 1)
                tgt = max(1, int(chars_for(best, target) * nudge))
                if (best, tgt) in asked:
                    break                          # never re-issue an identical request
                asked.add((best, tgt))
                try:
                    cand = (self.llm.reword_bullet(best, [], tgt, self.jd)
                            if tgt >= len(best) else self.llm.shorten_bullet(best, tgt))
                    cand = str(cand or "").strip()
                except Exception:
                    cand = ""
                if not cand:
                    break
                if (introduced_skills(b, cand, grounding, self.jd) or is_padded(b, cand)
                        or tacked_on_terms(b, cand)
                        or gate_rewrite(b, cand, self.profile or {}, self.essentials or {},
                                        entry or {}, known=known)):
                    # Fabricated a skill, or reached the target with hollow phrases: discard
                    # it. best/target are unchanged, so an identical call would only get the
                    # identical rejection; allow ONE altered retry (a tighter target), then
                    # keep best. A short true bullet beats a long padded one.
                    rejected += 1
                    if rejected >= 2:
                        break
                    nudge *= 0.9
                    continue
                cs = score(line_fraction(cand))
                if cs > best_score:
                    best, best_score = cand, cs
            out.append(best)
        return out

    def _fill_skills(self):
        """Pack the Skills block into 4 to 5 one-line lines (at most ``_skill_cap``, a
        Certifications line included) that each reach the right margin (the owner's layout
        rule, tailoring/linefit.pack_skills), from the person's OWN skills only: the block
        itself plus ``_skill_pool`` (stated skills, brain facts, the saved profile, and JD terms
        their genuine material shows). JD terms go first (ATS alignment, CLAUDE.md section 8),
        then the terms they ADDed; vague phrases go before concrete tools when the lines are
        full; nothing is ever invented. A term that no longer fits stays in their saved skills.
        This is the estimate pass; the build then measures the real page and corrects it
        (assembler fit_lines)."""
        skills = self.profile.get("skills") or {}
        if not skills:
            return
        from tailoring.linefit import pack_skills
        packed = pack_skills(skills, self._skill_pool(), jd_text=self.jd,
                             max_lines=self._skill_cap(), keep=self._skill_keep(),
                             stated=self._skill_stated()).skills
        self._keep_dropped_skills(skills, packed)
        self.profile["skills"] = packed

    def _skill_cap(self) -> int:
        """The most lines this template's Skills block may hold (5 unless its manifest says)."""
        from intake.template_manifest import max_skill_lines
        return max_skill_lines(self.manifest or {})

    def _skill_stated(self) -> list[str]:
        """The skills the person STATED themselves: their stated skills (typed, answered, read from
        their resume's Skills section) and the skills they told the brain. On a crowded block
        these hold their place over terms the model read out of their bullets
        (tailoring/linefit.term_priority): Kofi's own "Python (pandas, NumPy)" was left off for
        "churn classifier" and "retrieval" (2026-12-23). The saved Skills block is not read here:
        each build saves the terms it placed there, so it would soon count every one as stated.
        Nor are the skills a page left off (``skills_left_off``): kept, but never stated."""
        out = _join_paren_fragments(self.essentials.get("skills_input") or [])
        out += _join_paren_fragments(self._brain_skills())
        return list(dict.fromkeys(str(t).strip() for t in out if str(t).strip()))

    def _skill_keep(self) -> list[str]:
        """Skills the person ADDed from a job's keywords that hold a place on THIS page: the ones
        this ad names, and the ones ADDed on this very page. An ADD is the person's own fact and
        stays in their stated skills for every later job, but it is kept over their other skills
        only where the job asks for it. Every ADD from the D365 job (X++, Power Apps, Dataverse,
        Logic Apps) used to be kept on a Google data scientist resume, so its Skills block was
        another job's stack (Kofi, 2026-11-10)."""
        from tailoring.keywords import term_present
        e = self.essentials or {}
        jd = str(self.jd or "")
        out = [str(x) for x in (e.get("skills_from_jobs") or [])
               if str(x).strip() and jd and term_present(str(x), jd)]
        out += [str(a.get("term")) for a in (getattr(self, "keyword_actions", None) or [])
                if a.get("kind") == "skill" and str(a.get("term") or "").strip()]
        # The job's own terms the person's material backs, put on this page by the job-terms
        # pass (_place_job_terms): this job asks for each of them by name.
        out += [str(i.get("term")) for i in (getattr(self, "inferred_terms", None) or [])
                if isinstance(i, dict) and str(i.get("term") or "").strip()]
        return list(dict.fromkeys(out))

    def _reselect_skills(self) -> None:
        """The Skills block SELECTED for this job, from the person's whole skill pool. The saved
        block is the LAST job's render (its terms, its order, its group names), and a fresh build
        from the saved profile carried it over whole: a Google data scientist resume led with
        X++ under "Power Platform & Analysis" and "Microsoft & Azure Platform", the D365 job's
        names (Kofi, 2026-11-10). Here the block starts again: the job's terms the person's
        material shows first, then their strongest skills of the kinds this job asks about most
        (the themes of the ad's skill terms, then how often their own material shows the term),
        then the rest. Lines take fresh theme labels, never another job's; a Certifications line
        stays as it is. pack_skills (_fill_skills) then fills, caps and orders the lines, and
        _validate_skills still vets every term against their genuine material. Nothing is
        invented and nothing is lost: a term the block leaves off stays in their stated skills."""
        from collections import Counter
        from tailoring.keywords import is_requirement, skill_terms, term_present
        from tailoring.linefit import (_FIXED_LABEL, _NEIGHBORS, _THEME_LABELS, SKILL_LINE_TERMS,
                                       _tkey, skill_theme, split_terms)
        current = self.profile.get("skills") or {}
        if not isinstance(current, dict):
            return
        self._skills_job = self._jd_key()
        fixed = {k: v for k, v in current.items() if _FIXED_LABEL.search(str(k))}
        cands = list(self._skill_pool())
        for k, v in current.items():
            if k not in fixed:
                cands += split_terms(v)
        jd = str(self.jd or "")
        rel = (lambda t: term_present(t, jd)) if jd else (lambda t: False)
        weight = Counter(skill_theme(t) for t in skill_terms(jd)) if jd else Counter()
        genuine = self._genuine_text().lower()

        def evidence(t: str) -> int:
            return len(re.findall(r"(?<![a-z0-9])" + re.escape(t.lower()) + r"(?![a-z0-9])", genuine))

        seen: set[str] = set()
        terms: list[str] = []
        for t in cands:
            t = str(t).strip()
            k = _tkey(t)
            if t and k and k not in seen and not is_requirement(t):
                seen.add(k)
                terms.append(t)
        if not terms:
            return
        order = {t: i for i, t in enumerate(terms)}
        # Among the terms the job does not name, a general skill from the curated vocabulary
        # (Python, Power BI, Git, Excel) goes before a niche stack term (X++, SSRS, Dataverse):
        # the saved bullets carry the last job's ADDed terms word for word, so evidence alone
        # could not tell the person's strongest skills from that job's stack.
        from tailoring.keywords import _SKILL_DISPLAY as _GENERAL
        rank = lambda t: (0 if rel(t) else 1, -weight.get(skill_theme(t), 0),
                          0 if t.lower() in _GENERAL else 1, -evidence(t), order[t])
        terms.sort(key=rank)
        groups: dict[str, list[str]] = {}
        for t in terms:
            groups.setdefault(skill_theme(t), []).append(t)
        # A theme with one or two terms is not a line of its own ("Methods & Statistics:
        # business analysis"): it joins a neighbouring theme, else the fullest line.
        for th in sorted(groups, key=lambda th: len(groups[th])):
            if len(groups[th]) >= 3 or len(groups) == 1:
                continue
            rest = [x for x in groups if x != th]
            near = [x for x in rest if x in _NEIGHBORS.get(th, set())]
            into = max(near or rest, key=lambda x: len(groups[x]))
            groups[into] = sorted(groups[into] + groups.pop(th), key=rank)
        block: dict[str, str] = {}
        for th in sorted(groups, key=lambda th: min(rank(t) for t in groups[th])):
            label = next((a for a in _THEME_LABELS.get(th, ()) if a not in block), None)
            block[label or th.capitalize()] = ", ".join(groups[th][:SKILL_LINE_TERMS])
        block.update(fixed)
        self._keep_dropped_skills(current, block)
        self.profile["skills"] = block

    def _keep_dropped_skills(self, before: dict, after: dict) -> None:
        """A skill the capped Skills block no longer shows stays the person's own, never lost:
        it goes to ``skills_left_off``, which every later build reads (``_skill_pool``), never
        to their stated skills (2026-12-23: a thin term a page left off must not later rank as
        a skill they gave)."""
        from tailoring.linefit import split_terms, _tkey
        if not isinstance(before, dict) or not isinstance(after, dict):
            return
        shown = {_tkey(t) for v in after.values() for t in split_terms(v)}
        self._save_left_off(t for v in before.values() for t in split_terms(v)
                            if _tkey(t) not in shown)

    def _save_left_off(self, terms) -> None:
        """Keep skills a page gave up in ``skills_left_off`` (not the stated skills); a term the
        person stated is already kept there."""
        from tailoring.keywords import is_requirement
        e = self.essentials
        have = {str(x).lower() for x in (e.get("skills_input") or [])}
        lo = e.setdefault("skills_left_off", [])
        have |= {str(x).lower() for x in lo}
        for t in terms:
            t = str(t).strip()
            if t and t.lower() not in have and not is_requirement(t):
                lo.append(t)
                have.add(t.lower())

    def _brain_skills(self) -> list[str]:
        """Skills the person told the brain they have (key ``skill``, active)."""
        st = self._brain()
        if st is None:
            return []
        try:
            from applicant.store import ACTIVE
            return [str(r["value"]) for r in st.facts(store="", key="skill", status=ACTIVE)
                    if str(r["value"] or "").strip()]
        except Exception:      # noqa: BLE001
            return []

    def _genuine_text(self, page: bool = True) -> str:
        """Everything the person's own material says, for vetting a skill: their stated
        skills, real bullets, education, projects (``_skill_source_text``), plus the saved
        profile and the brain's facts. Never a drafted placeholder bullet."""
        from tailoring.keywords import profile_text
        parts = [self._skill_source_text(page=page)]
        for m in self._brain_material():
            parts.append(profile_text(m) if isinstance(m, dict) else str(m))
        parts += self._brain_skills()
        return "\n".join(parts)

    def _own_work_skills(self) -> list[str]:
        """The skills the person's own work shows: each project's tools line, then what the
        model reads out of their real bullets and those tools (``own_skills``; the keyword list
        when the model cannot be asked). Bullets and tools only: an employer, a school or a
        podcast is never read as a skill (CSIR, STEM and DOAC were, 2026-12-20)."""
        from tailoring.keywords import skill_terms
        from tailoring.linefit import split_terms
        tools: list[str] = []
        bullets: list[str] = []
        for prof in (self.saved_profile or {}, self.profile or {}):
            for pr in prof.get("projects") or []:
                if isinstance(pr, dict):
                    for k in ("tools", "tech", "stack"):
                        tools += split_terms(str(pr.get(k) or ""))
                    bullets += [str(b) for b in pr.get("bullets") or []]
            for e in prof.get("experience") or []:
                for r in (e.get("roles") or [e]) if isinstance(e, dict) else []:
                    bullets += [str(b) for b in (r.get("bullets") or []) if not r.get("drafted_bullets")]
        text = "\n".join(dict.fromkeys(bullets + ["Tools: " + ", ".join(dict.fromkeys(tools))]))
        read = getattr(self.llm, "own_skills", None)
        groups: dict = {}
        if callable(read):
            try:
                groups = read(text) or {}
            except Exception:      # noqa: BLE001 - the keyword list below still runs
                groups = {}
        from tailoring.linefit import set_theme_hints
        set_theme_hints(groups if isinstance(groups, dict) else {})
        got = [str(t) for v in (groups.values() if isinstance(groups, dict) else []) for t in v or []]
        # the keyword list only when the model gave nothing: it reads bare "AI", "CRM", "LLM"
        # out of longer phrases and printed them beside "AI agents" and "CRM requirements"
        return list(dict.fromkeys(tools + (got or list(skill_terms("\n".join(bullets))))))

    def _skill_pool(self) -> list[str]:
        """More of the person's OWN skills the Skills packer may place: JD terms their
        genuine material shows first, then their stated skills, brain skill facts and saved
        profile skills. Each must appear in their genuine material (no drafted text)."""
        from tailoring.keywords import supported_skills, term_present
        from tailoring.linefit import split_terms
        genuine = self._genuine_text()
        # (2026-12-23) Skills earlier resumes carried that this job names (the knowledge base:
        # added, ticked or inferred before): never typed again.
        past = list(self._kb_pick().get("skills") or [])
        if past:
            genuine += "\n" + "\n".join(past)
        cands = list(supported_skills(self.jd, self.profile))
        cands += _join_paren_fragments(self.essentials.get("skills_input") or [])
        cands += _join_paren_fragments(self._brain_skills())
        cands += [str(x) for x in (self.essentials.get("skills_left_off") or [])]
        sk = (self.saved_profile or {}).get("skills")
        if isinstance(sk, dict):
            for v in sk.values():
                cands += split_terms(v)
        elif isinstance(sk, list):
            cands += [str(x) for x in sk]
        # (2026-12-20, Kofi: "we have standing rules about how skills should be about 4 or 5 ...
        # you put just one") a profile saved with ONE skills category gave the packer nothing to
        # build lines 2 to 5 from. The tools and methods the person's own work shows are their
        # skills too: each project's tools line, then the skill terms their real bullets name
        # (stakeholder management, forecasting, dashboards...). Still vetted below.
        cands += self._own_work_skills()
        cands += past
        from tailoring.keywords import is_requirement
        declined = {str(x).lower() for x in (self.essentials.get("skills_declined") or [])}
        avoid = self._avoid_token_sets()          # an active "do not mention X" wins
        out, seen = [], set()
        for t in cands:
            t = str(t).strip()
            if not t or t.lower() in seen or t.lower() in declined or is_requirement(t):
                continue
            # A broken fragment of a longer term ("OpenAI)" from "analytics (Claude, OpenAI)",
            # a brain fact split on its comma) is not a skill and never goes on the page.
            if t.count("(") != t.count(")"):
                continue
            if avoid and any(a & set(re.findall(r"[a-z0-9]+", t.lower())) for a in avoid):
                continue
            if term_present(t, genuine):
                seen.add(t.lower())
                out.append(t)
        return _drop_said_terms(out)

    def _fit_material(self) -> list:
        """The fact gate's material for a fit build: the brain material plus the person's
        stated skills and real bullets (``_skill_source_text``), so a skill they told us
        about may be placed on the page, and what their uploaded resumes say under each of
        their employers (``_upload_role_notes``), which the page fill may split or draw on."""
        out = list(self._brain_material()) + [self._skill_source_text()] + self._brain_skills()
        notes = self._upload_role_notes()
        out += [{"role_notes": notes}] if notes else []
        # (2026-12-23) What the person's earlier resumes said in each role, and the skills they
        # carried, where this job relates (tailoring/knowledge.py): the writer may draw on them.
        kb = self._kb_pick()
        if kb.get("bullets"):
            out.append({"past_bullets": kb["bullets"]})
        if kb.get("skills"):
            out.append(", ".join(kb["skills"]))
        return out

    _UPLOAD_TEXT: dict = {}          # (path, mtime) -> extracted text of that uploaded file

    def _upload_role_notes(self) -> dict:
        """{employer, lower case: what the person's uploaded resumes say under it}
        (tailoring/assembler.role_notes), newest file first, for the employers in their
        profile. Read once per file; local only."""
        d = self._uploads_dir()
        if d is None:
            return {}
        from intake.cv_import import extract_text
        from tailoring.assembler import role_notes
        prof = self.profile if (self.profile or {}).get("experience") else (self.saved_profile or {})
        orgs = [str(e.get("org") or e.get("company") or "").strip()
                for e in (prof or {}).get("experience") or [] if isinstance(e, dict)]
        orgs = [o for o in orgs if o]
        if not orgs:
            return {}
        out: dict = {}
        files = sorted((f for f in d.iterdir() if f.suffix.lower() in (".pdf", ".docx", ".txt")),
                       key=lambda f: f.stat().st_mtime, reverse=True)[:6]
        for f in files:
            key = (str(f), f.stat().st_mtime)
            text = self._UPLOAD_TEXT.get(key)
            if text is None:
                try:
                    text = extract_text(f)
                except Exception:      # noqa: BLE001 - an unreadable file adds nothing
                    text = ""
                self._UPLOAD_TEXT[key] = text
            for org, notes in role_notes(text, orgs).items():
                out.setdefault(org, notes)
        return out

    # ------------------------------------------------------- full-width line questions
    def _missing_jd_skills(self) -> list[str]:
        """JD skills the person's genuine material does not show, in the ad's order, not yet
        asked about or declined. These are what we ask about, never what we add."""
        from tailoring.keywords import skill_terms, term_present
        c = getattr(self.assembled, "coverage", None)
        terms = list(c.jd_terms) if c is not None else skill_terms(self.jd)
        role, company = _jd_label(self.jd)
        drop = {w.lower() for seg in (role, company) for w in re.findall(r"[A-Za-z]+", seg or "")}
        genuine = self._genuine_text()
        asked = {str(x).lower() for x in (self.essentials.get("skills_asked") or [])}
        asked |= {str(x).lower() for x in (self.essentials.get("skills_declined") or [])}
        out = []
        for t in terms:
            t = str(t).strip()
            words = set(re.findall(r"[a-z]+", t.lower()))
            if (t and not (words and words <= drop) and t.lower() not in asked
                    and not term_present(t, genuine) and t not in out):
                out.append(t)
        return out

    def _line_question(self) -> str:
        """One targeted question when the page lacks the real material for every line to run
        full (tailoring/linefit.py ``line_gaps``): first the JD skills the person may have
        ("This role asks for Looker and dbt. Have you used either?"). Asked once per
        item; the answer is saved as the person's own fact. A short skills line or a bullet that
        stops short is filled by the line fit's writing, never asked about (Kofi, 2026-11-10)."""
        gaps = getattr(self.assembled, "line_gaps", None) or {}
        if not gaps or self.essentials.get("unattended"):
            return ""
        e = self.essentials
        if gaps.get("skills_needed") or gaps.get("short_skills"):
            if self._agent_on() and self._chips_card():
                # (2026-12-21, Kofi) the tick list under the build's message asks this, as
                # options to tick, not a question to answer in words
                return ""
            terms = self._missing_jd_skills()[:2]
            if terms:
                e["skills_pending"] = list(terms)
                e["skills_asked"] = list(dict.fromkeys(list(e.get("skills_asked") or []) + terms))
                if len(terms) == 1:
                    q = (f"This role asks for {terms[0]}. Have you used it? If you have, say so "
                         "and I'll add it to your skills, with any other tools you use.")
                else:
                    q = (f"This role asks for {terms[0]} and {terms[1]}. Have you used either? "
                         "Tell me which, plus any other tools you use, and I'll add them to "
                         "your skills.")
                return self._fact("ask_skills", q, exact=terms, job_skills=terms,
                                  ask="whether they have used these; any they have goes into "
                                      "their skills, with other tools they use")
        # No question about a short skills line or a bullet that stops short (Kofi, 2026-11-10):
        # the line fit fills those by writing, as a professional resume writer would.
        return ""

    _YES_ALL = re.compile(r"^\s*(yes|yeah|yep|yup|sure|both|all of them|i have|i've used (?:both|all)|"
                          r"i do|correct|definitely|absolutely)\b", re.I)
    _NO_ALL = re.compile(r"^\s*(no|nope|neither|none|not really|never|i haven'?t|i have not)\b", re.I)
    _NEG = re.compile(r"\b(not|never|no|haven'?t|hasn'?t|didn'?t|don'?t|neither|nor|without)\b", re.I)

    def _absorb_skill_answers(self, message: str):
        """The answer to "This role asks for Looker and dbt. Have you used either?": a skill
        the person says they have becomes THEIR fact (stated skills, the brain with source
        "you"), one they say they lack is never asked again. A message that is not about
        them leaves the question closed (it is not asked again either)."""
        e = self.essentials
        pending = [str(t) for t in (e.get("skills_pending") or []) if str(t).strip()]
        if not pending:
            return
        e["skills_pending"] = []
        from tailoring.keywords import term_present
        msg = str(message or "")
        low = msg.lower()
        got, no = [], []
        for t in pending:
            if term_present(t, msg):
                i = low.find(t.lower())
                before = low[max(0, i - 28):i] if i >= 0 else ""
                (no if self._NEG.search(before) else got).append(t)
        if not got and not no:
            if self._YES_ALL.search(msg) and not self._NO_ALL.search(msg):
                got = list(pending)
            elif self._NO_ALL.search(msg):
                no = list(pending)
        elif self._NO_ALL.search(msg):
            no += [t for t in pending if t not in got and t not in no]
        si = e.setdefault("skills_input", [])
        for t in got:
            if t.lower() not in {x.lower() for x in si}:
                si.append(t)
        if no:
            e["skills_declined"] = list(dict.fromkeys(list(e.get("skills_declined") or []) + no))
        if got:
            st = self._brain()
            if st is not None:
                try:
                    from applicant import facts as _F
                    for t in got:
                        _F.put(st, "skill", t, source="you", subject=f"skill:{t.lower()}",
                               source_ref=self._last_user_ref or "builder",
                               question=f"Have you used {t}?")
                except Exception:      # noqa: BLE001 - stated skills still carry it
                    pass

    def _dedupe_skill_groups(self):
        """Collapse duplicate skills across groups. _apply_user_skills adds
        Computing/Knowledge lines from the person's stated skills, but the drafted
        block often already lists those same terms under its own natural group names
        ('Languages & Tools', 'AI System Design') -- which rendered the skill twice on
        two lines. Keep a term in its FIRST group, drop later repeats, and drop any
        group left empty. Case-insensitive on the term text."""
        skills = self.profile.get("skills") or {}
        if not skills:
            return
        import re
        seen: set[str] = set()
        cleaned: dict[str, str] = {}
        for label, value in skills.items():
            kept = []
            # Split on commas OUTSIDE parentheses, so "JavaScript (Node.js, Express)" stays one
            # term instead of leaving "JavaScript (Node.js" and "Express)" fragments on the page
            # (seen on Kofi's CV, 2026-10-07). A term that is only a bare parenthetical remnant
            # or a dangling "(" is dropped.
            for t in re.split(r",(?![^()]*\))", str(value)):
                t = t.strip().strip(",")
                if t.count("(") != t.count(")"):
                    t = t.split("(")[0].strip()
                if not t:
                    continue
                key = re.sub(r"\s*\(.*\)$", "", t).lower()   # "Python (3.x)" and "Python" are one skill
                if key in seen:
                    continue
                seen.add(key)
                kept.append(t)
            if kept:
                cleaned[label] = ", ".join(kept)
        self.profile["skills"] = cleaned

    def _apply_user_skills(self):
        """Merge the person's OWN stated skills and certifications into the skills block, but only skills the drafted categories DON'T already list. Re-adding a term the
        draft already covers just creates a cross-category duplicate that _dedupe_skill_groups
        then strips, sometimes emptying a whole category and collapsing the block below the
        4-category floor. Their real material still takes priority (draft categories keep it)."""
        e = self.essentials
        user_sk = [str(s).strip() for s in (e.get("skills_input") or []) if str(s).strip()]
        certs = [str(c).strip() for c in (e.get("certifications") or []) if str(c).strip()]
        if not user_sk and not certs:
            return
        from tailoring.keywords import SKILL_CATEGORIES, classify_skill

        def _merge(existing: str, items: list[str]) -> str:
            have = _split_outside_parens(existing)
            for it in items:
                if it and it.lower() not in {h.lower() for h in have}:
                    have.append(it)
            return ", ".join(have)

        skills = dict(self.profile.get("skills") or {})
        present = {t.strip().lower() for v in skills.values()
                   for t in _split_outside_parens(v) if t.strip()}
        fresh = [s for s in user_sk if s.lower() not in present]   # not already on a draft line
        if fresh:
            # Merge each stated skill into its own category. Splitting into just two rows
            # here also fought the model: draft_profile labels its groups "Languages &
            # Tools" / "Data & Analytics", so a hard-coded "Computing" row didn't merge
            # with them, it appeared ALONGSIDE them as a rival line saying the same thing.
            for cat in SKILL_CATEGORIES:
                items = [s for s in fresh if classify_skill(s) == cat]
                if items:
                    skills[cat] = _merge(skills.get(cat, ""), items)
        if certs:
            skills["Certifications"] = _merge(skills.get("Certifications", ""), certs)
        self.profile["skills"] = skills

    # ------------------------------------------------------------------ enrichment
    def _enrich_topics(self) -> list[tuple[str, str]]:
        """The REAL material that would fill the page but isn't on file yet, as
        (key, phrase) pairs, never anything to fabricate. Roles still carrying
        drafted placeholder bullets come first (the biggest win)."""
        e = self.essentials
        declined = set(e.get("declined", []))
        override = bool(e.get("override"))
        topics: list[tuple[str, str]] = []
        # 1) Highest value: real accomplishments for roles that still carry only
        # drafted placeholder bullets. Skipped under a build-override.
        if not override:
            for j in e.get("experience", []) or []:
                org = str(j.get("org") or "").strip()
                has_real = bool([b for b in (j.get("bullets") or []) if str(b).strip()])
                if org and not has_real and f"bullets:{org.lower()}" not in declined:
                    topics.append((f"bullets:{org.lower()}",
                                   f"2-3 things you actually did or improved at {org}"))
        # 2) The template's REQUIRED page-filling sections (from its manifest). NOT optional
        # -- drawn out even under an override, and (via _enrich_invite) insisted upon until
        # provided or declined. They rank ahead of the optional extras below so we never let
        # the person "finish" on a half page. A template with no required sections (e.g. the
        # summary-first one) adds nothing here.
        from intake.template_manifest import elicit_goal
        saved = self.saved_profile or {}
        for sec in self.required_fill:
            if self._section_filled(sec, e, saved) or (declined & {sec, "extras"}):
                continue
            topics.append((sec, elicit_goal(self.manifest, sec) or f"your {sec}"))
        # 3) Optional extras (projects, skills, certs) -- offered once, skipped under an
        # override.
        if not override:
            if not (e.get("projects")) and "projects" not in declined:
                topics.append(("projects", "any real projects you'd like to feature"))
            if not (e.get("skills_input")) and "skills" not in declined:
                topics.append(("skills", "the key skills you'd want highlighted"))
            elif (len(e.get("skills_input") or []) < SKILLS_FOR_FULL_LINES
                  and not (declined & {"skills", "skills_more"})):
                # Thin: 4 to 5 full-width skills lines need roughly 24 real terms. Ask for
                # more tools and skills per area, naming what this job asks for.
                ask = self._missing_jd_skills()[:3] if self.jd else []
                named = (f" (this role mentions {', '.join(ask[:-1])} and {ask[-1]})"
                         if len(ask) > 1 else f" (this role mentions {ask[0]})" if ask else "")
                topics.append(("skills_more", "more of the tools, software and methods you use, "
                               "grouped by area, so every skills line runs full" + named))
            if not (e.get("certifications")) and "certifications" not in declined:
                topics.append(("certifications", "any certifications you hold"))
        return topics

    @staticmethod
    def _section_filled(sec: str, *sources: dict) -> bool:
        """True if any source (essentials, saved profile) already carries section ``sec``, a non-empty list (extracurricular) or non-empty string (interests, summary)."""
        for src in sources:
            v = (src or {}).get(sec)
            if isinstance(v, list) and v:
                return True
            if isinstance(v, str) and v.strip():
                return True
        return False

    def _open_required_sections(self) -> list[str]:
        """The template's REQUIRED sections still EMPTY and not explicitly declined, driven
        by the selected template's manifest (``required_fill``). The tool keeps demanding
        real material for these (never fabricated) until the person provides it or clearly
        opts the section out. A template with no required sections returns []."""
        e = self.essentials
        declined = set(e.get("declined", []))
        covered = set(e.get("required_covered") or [])
        saved = self.saved_profile or {}   # a returning user's saved profile counts as filled
        return [sec for sec in self.required_fill
                if not self._section_filled(sec, e, saved)
                and not (declined & {sec, "extras"}) and sec not in covered]

    def _settle_required_answer(self) -> None:
        """The outside-work question asks for Extracurricular and Interests in one breath. An
        answer that fills either of them answers that question: "football at weekends,
        travelling, podcasts" went into Interests and the chat then asked about clubs and
        volunteering twice more (Kofi, 2026-11-10). The rest of what that question asked is
        covered for this chat (not declined: a later answer still lands, and the next job may
        ask again)."""
        e = self.essentials
        asked = list(e.get("required_open_at_ask") or [])
        if not asked:
            return
        saved = self.saved_profile or {}
        if any(self._section_filled(sec, e, saved) for sec in asked):
            e["required_covered"] = sorted(set(e.get("required_covered") or []) | set(asked))

    def _ask_required_sections(self, open_req, lead=None):
        """Ask, BEFORE the first build, for the template's required sections: ONCE, all of
        them in one message, saying plainly that the resume won't look complete without them
        (Kofi, 2026-11-10: white space is never acceptable). An answer uses what they give;
        a skip, a refusal or "that's everything" is never asked again, and the page fill
        fills the rest with more of their recent work."""
        ask = self._required_ask_text(open_req)
        msgs = list(lead or [])
        msgs.append(ask)
        self._append("agent", ask)
        return self._state(msgs)

    def _required_ask_text(self, open_req) -> str:
        """The one message that asks for every open required section, and records it asked."""
        from intake.template_manifest import elicit_leads
        phrases = []
        for sec in open_req:
            leads = elicit_leads(self.manifest, sec)
            phrases.append(leads[0] if leads else f"your {sec}")
        guidance = self._enrich_guidance(list(open_req))
        # ANSWERED tells the model to thank the person for what they just added, so it holds
        # only sections that were really filled since the last ask. It used to be a constant
        # ["earlier"] on every re-ask, and the model duly said "Thanks for adding that" when
        # nothing had been added (2026-11-05).
        before = set(self.essentials.get("required_open_at_ask") or [])
        answered = sorted(sec for sec in before - set(open_req)
                          if sec not in set(self.essentials.get("declined") or []))
        ask = ""
        narrating = self._narrating()
        if not narrating:
            try:
                ask = str(self.llm.ask_enrich(phrases, answered,
                                              self.role, guidance,
                                              person=self._who_we_are_asking()) or "").strip()
            except Exception:
                ask = ""
        if not ask and narrating:         # the fallback of a written message: one question
            hints = {"extracurricular": "anything you do outside work, like volunteering, clubs "
                                        "or teams", "interests": "a few interests or hobbies",
                     "summary": "a line on your professional focus"}
            ask = (f"Could you tell me {_and_list([hints.get(k, f'your {k}') for k in open_req])}? "
                   "If there's none, say so and I'll leave it off.")
        if not ask:                       # deterministic, warm fallback
            ask = (" ".join(phrases) + " (If there's genuinely none, tell me and I'll leave "
                   "that off.)")
        labels = self._required_labels(open_req)
        what = labels[0] if len(labels) == 1 else ", ".join(labels[:-1]) + " and " + labels[-1]
        word = "section" if len(labels) == 1 else "sections"
        them = "it" if len(labels) == 1 else "them"
        # What the sibling sections already hold is said FIRST. The question for Extracurricular
        # alone never said his interests were on file, so when the page printed them he took
        # them for invented (Kofi, 2026-11-10).
        known = self._known_required(open_req)
        if known:
            have = " ".join(f"I already have your {lab.lower()} on file ({gist})."
                            for lab, gist in known)
            is_are = "is" if len(labels) == 1 else "are"
            ask = (f"{have} The {what} {word} {is_are} still empty, and your resume won't look "
                   f"complete without {them}. {ask}")
        else:
            a = "an" if what[:1].lower() in "aeiou" else "a"
            ask = (f"Your template has {a + ' ' if len(labels) == 1 else ''}{what} {word}, and "
                   f"your resume won't look complete without {them}. {ask}")
        if narrating:
            self._fact("ask_required", ask, exact=labels + [lab for lab, _g in known],
                       sections=labels,
                       already_on_file={lab: gist for lab, gist in known} or None,
                       say_first=("that these sections are already on file, naming what they "
                                  "hold, so the person knows nothing on the page is invented"
                                  if known else None),
                       why="the template has these sections and the resume won't look complete "
                           "without them",
                       ask_about=phrases, how_to_ask=self._ask_style(guidance),
                       about_the_person=self._who_brief(),
                       if_none="they can say there is none and you leave it off",
                       one_question="ask for all of these in ONE question")
        e = self.essentials
        e["asked_required"] = True
        e["required_open_at_ask"] = list(open_req)
        e["required_ask_text"] = ask[:200]
        # Asked once: never asked again, before or after the build (_enrich_invite).
        e["required_asked"] = sorted(set(e.get("required_asked") or []) | set(open_req))
        self._persist()
        return ask

    def _enrich_invite(self, only=None) -> str:
        """Draw out the next enrichment topics (at most two), each ONCE per chat. The
        page-filling sections (Extracurricular, Interests) used to be "insisted upon",
        re-offered after every build until filled or declined, and Kofi got the same
        outside-work question three times in one chat after he had answered it with his
        hobbies (2026-11-10). Now a topic asked before the build counts too, the light-resume
        banner keeps listing what is still open, and a typed decline still closes a section.
        ``only`` (key -> bool) limits the topics this call may ask."""
        e = self.essentials
        asked = set(e.get("enrich_asked", []))
        asked |= set(e.get("required_asked") or [])
        all_topics = self._enrich_topics()
        if not all_topics:
            e["enrich_done"] = True
            return ""
        topics = [(k, p) for k, p in all_topics if k not in asked and (only is None or only(k))]
        if not topics:
            return ""
        take = topics[:2]
        # ANSWERED: only what the person really added since the last ask (a topic asked then and
        # no longer open, not declined), so the model never thanks them for nothing ("Thanks for
        # rounding out the skills" after he had said nothing about skills).
        open_now = {k for k, _ in all_topics}
        declined = set(e.get("declined") or [])
        answered = [k.split(":", 1)[0] if k.startswith("bullets:") else k
                    for k in (e.get("enrich_last_ask") or [])
                    if k not in open_now and k not in declined]
        e["enrich_asked"] = sorted(set(e.get("enrich_asked", [])) | {k for k, _ in take})
        e["enrich_last_ask"] = [k for k, _ in take]
        phrases = [p for _k, p in take]
        guidance = self._enrich_guidance([k for k, _ in take])
        ask = ""
        narrating = self._narrating()
        if not narrating:
            try:
                ask = str(self.llm.ask_enrich(phrases, answered, self.role, guidance,
                                              person=self._who_we_are_asking()) or "").strip()
            except Exception:
                ask = ""
        if not ask:
            joined = phrases[0] if len(phrases) == 1 else f"{phrases[0]}, and {phrases[1]}"
            ack = "Nice, added. " if answered else ""
            ask = (f"{ack}To fill your resume out like the template, could you share "
                   f"{joined}? (Real details only, or say \u201cthat's everything\u201d and "
                   "I'll finalize.)")
        if narrating:
            self._fact("ask", ask, ask_about=phrases, how_to_ask=self._ask_style(guidance),
                       about_the_person=self._who_brief(),
                       just_added=answered or None,
                       real_details_only="they can also say that's everything and you finalize",
                       one_question="ask for these in ONE question")
        return ask

    @staticmethod
    def _ask_style(guidance) -> dict | None:
        """The template's interview style and each topic's goal and example opener, small, for
        the turn's brief (the same guidance ask_enrich gets)."""
        if not guidance:
            return None
        out = {}
        if guidance.get("style"):
            out["style"] = str(guidance["style"])[:300]
        for k, t in (guidance.get("topics") or {}).items():
            out[k] = {"goal": str(t.get("goal") or "")[:200],
                      "example_opener": (list(t.get("leads") or []) or [""])[0][:200]}
        return out or None

    def _enrich_guidance(self, keys):
        """Interview-style + per-topic goals/example openers from the template
        manifest, so the LLM phrases these naturally (especially the indirect
        extracurricular/interests prompts) instead of reading a canned question."""
        from intake.template_manifest import elicit_goal, elicit_leads, interview_style
        topics = {}
        for k in keys:
            goal, leads = elicit_goal(self.manifest, k), elicit_leads(self.manifest, k)
            if goal or leads:
                topics[k] = {"goal": goal, "leads": leads}
        style = interview_style(self.manifest)
        if not style and not topics:
            return None
        return {"style": style, "topics": topics}

    def _who_we_are_asking(self) -> dict:
        """What the interviewer knows about THIS person, so it can ask a question only they
        could be asked.

        The alternative to a bullet GENERATOR is a better question. A generator writes
        "Increased efficiency by 30%" and invites a tired applicant to accept it: the model
        authored the claim and the human rubber-stamped it. That risk is not symmetric for
        our user, who is applying for visa-sponsored roles, where a misrepresentation is
        attached to an immigration petition rather than merely an interview.

        A question cannot fabricate. But a GENERIC question ("tell me an accomplishment")
        doesn't unlock anything either, which is why the page stayed at 50.6%. ask_enrich
        received only the TARGET role, so it had no idea it was talking to an AI Systems
        Architect who spent two years at BlackOrigin. Handing it the person's own history
        lets it ask the one specific thing that jogs a real memory, which is the whole
        difference between an interview and a form.
        """
        roles = []
        for e in (self.profile.get("experience") or [])[:3]:
            org = str(e.get("org") or "").strip()
            for r in (e.get("roles") or [e]):
                title = str(r.get("title") or "").strip()
                if not (org or title):
                    continue
                roles.append({
                    "org": org, "title": title,
                    "dates": str(r.get("dates") or "").strip(),
                    # What they've ALREADY said about this role, so the question doesn't
                    # ask again for something on the page.
                    "already_said": [str(b) for b in (r.get("bullets") or [])][:4],
                })
        edu = [{"school": str(d.get("school") or ""), "degree": str(d.get("degree") or "")}
               for d in (self.profile.get("education") or [])[:2]]
        return {"name": str((self.profile.get("identity") or {}).get("name") or "").split(" ")[0],
                "roles": roles, "education": edu,
                "target_role": self.role, "target_company": self.company}

    def _who_brief(self) -> dict | None:
        """The person in a few words for the turn's brief: first name and their latest roles, so
        a question can be one only they could be asked (the slim form of _who_we_are_asking)."""
        who = self._who_we_are_asking()
        roles = [" at ".join(x for x in (r.get("title"), r.get("org")) if x)
                 for r in who.get("roles") or []][:3]
        out = {k: v for k, v in (("first_name", who.get("name")), ("roles", roles)) if v}
        return out or None

    def _cheapest_gaps_first(self) -> list[str]:
        """Real material that would fill this page, ordered by what it COSTS to answer.

        A short page was being met by asking for another accomplishment, which is the most
        expensive thing a person can produce: they must reconstruct a metric from years ago,
        and it is the one question where a tired applicant is most tempted to round up. So we
        asked for the hardest, riskiest material while ignoring easy certain material sitting
        right there.

        Coursework, certifications, languages and honors are all: trivially recallable (you
        either took the course or you didn't), impossible to fabricate by accident, and dense
        on the page (a courses line renders two lines; a project renders five). This is
        exactly how config/resume_summary.tex went 57% -> 90% and resume_banking 64% -> 90%:
        coursework, honors, a second project. The method was proven on our own templates and
        never offered to the person.

        The research also says the goal was never volume: padding a thin page with fluff
        "achieves nothing but a recruiter's eye-roll", and relevance beats length. So this
        adds more KINDS of true things, never more words about the same thing.
        """
        gaps: list[str] = []
        declined = set(self.essentials.get("declined", []))
        # 1. Coursework: on the CV already, costs nothing to recall, two dense lines.
        if "courses" not in declined and any(
                not str(e.get("courses") or "").strip()
                for e in (self.profile.get("education") or [])):
            gaps.append("the relevant courses from your degree")
        # 2. Certifications: a fact you either hold or don't.
        if not (self.essentials.get("certifications") or []) and "certifications" not in declined:
            gaps.append("any certifications or licences you hold")
        # 3. Honors and languages: one line each, zero recall cost.
        if "honors" not in declined:
            gaps.append("any honours, awards, or scholarships")
        # 4. Only THEN the expensive ask. It's the strongest thing a reader sees, so it's
        #    worth asking for, just not first and not instead of the easy wins above.
        recent = next((str(e.get("org") or "").strip()
                       for e in (self.profile.get("experience") or [])
                       if str(e.get("org") or "").strip()), "")
        gaps.append(f"another accomplishment from {recent}" if recent
                    else "another accomplishment from your most recent role")
        return gaps

    def _light_extra(self):
        """A structured 'this CV is light' flag for the UI, with concrete, real
        things the person could add. Present whenever placeholder bullets remain or
        a whole fill-the-page section is empty; absent once the CV stands on its own."""
        declined = set(self.essentials.get("declined", []))
        drafted_orgs, sugg = [], []
        for _rid, ent, r in self._roles():
            if r.get("drafted_bullets"):
                org = str(ent.get("org") or "").strip()
                drafted_orgs.append(org)
                if org:
                    sugg.append(f"real accomplishments for {org}")
        # Only nag about a section the person hasn't already opted out of.
        no_projects = not self.profile.get("projects") and "projects" not in declined
        if no_projects:
            sugg.append("a project (real, or I can suggest one to build)")
        # Suggest each of the template's still-open REQUIRED sections (manifest-driven), so
        # a template without extracurricular/interests never nags about them.
        _hints = {"extracurricular": "anything you do outside work (volunteering, clubs, teams)",
                  "interests": "a few interests or hobbies", "summary": "a line on your professional focus"}
        for sec in self._open_required_sections():
            sugg.append(_hints.get(sec, f"your {sec}"))
        # The RENDERED page is the honest signal. Every test above is a proxy, and a CV can
        # satisfy all of them (real bullets, a project, no open sections) and still land at
        # half a page -- which is exactly what shipped. Measured fill outranks the proxies.
        underfull = bool(self.assembled is not None and self.assembled.underfull)
        if underfull and not drafted_orgs:
            sugg[:0] = self._cheapest_gaps_first()
        # An empty required section leaves the page half-built, so the CV is "light" until
        # those are filled or explicitly declined -- not only for placeholder bullets/projects.
        light = (bool(drafted_orgs) or no_projects
                 or bool(self._open_required_sections()) or underfull)
        if not light:
            return None
        # They've said there is nothing left. Insisting past that is nagging, and the
        # research is blunt that a padded page reads WORSE than a short honest one ("nothing
        # but a recruiter's eye-roll"), so there is nothing to win by pushing. enrich_done
        # already silences the invite; it must silence this too, or the invite goes quiet
        # while the banner keeps saying the same thing.
        if self.essentials.get("enrich_done"):
            return None
        return {"light_cv": {"light": True, "suggestions": sugg[:4]}}

    def _absorb_enrichment(self, message: str):
        """Fold a REAL enrichment answer into essentials, then re-conform. A reply to the
        required-section question that the model's absorb left out of the section it asked for
        goes into that section deterministically (_absorb_required_reply)."""
        before = self._material_sig()
        import copy as _copy
        facts_before = _copy.deepcopy(self.essentials)
        try:
            self.essentials = self.llm.absorb_enrichment(self.jd, self.essentials, message)
        except Exception:
            pass
        self._keep_fact_words(facts_before, message)
        filled = self._absorb_required_reply(message, changed=self._material_sig() != before)
        if not filled and self._material_sig() == before and self._interests_like(message):
            self._merge_interests(message)
        self._conform_essentials()

    # Words that make a short message read as interests or activities ("playing football and
    # swimming"), so they merge into the Interests line instead of vanishing.
    _HOBBY = re.compile(
        r"\b(?:play(?:ing)?|football|soccer|swim(?:ming)?|hik(?:e|ing)|chess|read(?:ing)?|"
        r"travel(?:ling|ing)?|podcasts?|cycling|running|gym|cook(?:ing)?|music|guitar|piano|"
        r"photograph\w*|gaming|tennis|basketball|golf|yoga|volunteer\w*|coach(?:ing)?|club|"
        r"hobb(?:y|ies)|interests?|weekends?)\b", re.I)

    def _interests_like(self, message: str) -> bool:
        """A reply to the outside-work question, or a short message naming hobbies or
        activities with no figures or employers in it."""
        msg = str(message or "").strip()
        if not msg or msg.endswith("?") or _bare_decline(msg) or _wants_done(msg):
            return False
        if self._last_agent_said(self.essentials.get("required_ask_text"), asked="required"):
            return True
        if len(msg.split()) > 14 or re.search(r"\d", msg):
            return False
        return bool(self._HOBBY.search(msg) or re.match(r"(?i)^i\s+(?:enjoy|like|love)\b", msg))

    def _merge_interests(self, message: str) -> tuple[list[str], list[str]]:
        """Fold the activities a message names into the Interests already on file, without
        duplicates, as one sentence (tailoring/conform.merge_interests): "playing football and
        swimming" over "Playing football on weekends, travelling ..." adds swimming and leaves
        football as it is. The chat says exactly that ("I added swimming to your interests;
        football was already there"). Returns (added, already there)."""
        from tailoring.conform import merge_interests
        e = self.essentials
        existing = str(e.get("interests") or "").strip()
        items = _reply_items(message)
        if not existing or not items:
            return [], []
        sentence, added, already = merge_interests(existing, items)
        if not added and not already:
            return [], []
        if added:
            e["interests"] = sentence
        self._merge_note(added, already)
        return added, already

    def _merge_note(self, added: list[str], already: list[str]) -> str:
        """The one line that says exactly what the merge did: "I added swimming to your
        interests; football was already there." Empty when nothing was named."""
        if not added and not already:
            return ""
        e = self.essentials
        low = lambda xs: _and_list([x if (len(x) > 1 and x[:2].isupper()) else x[0].lower() + x[1:]
                                    for x in xs])
        if added and already:
            line = (f"I added {low(added)} to your interests; {low(already)} "
                    f"{'was' if len(already) == 1 else 'were'} already there.")
        elif added:
            line = f"I added {low(added)} to your interests."
        else:
            s = low(already)
            line = (f"{s[0].upper()}{s[1:]} {'is' if len(already) == 1 else 'are'} already in "
                    "your interests, so nothing changed there.")
        self._fact("interests_merged", line, exact=[low([x]) for x in added + already],
                   added=added or None, already_there=already or None,
                   interests_now=e.get("interests"))
        self._append("agent", line)
        return line

    # -- switching the template in a running chat (Kofi, test build 13, 2026-11-09) ------ #
    TEMPLATE_SWITCHED = "Switched to the {name} template."
    TEMPLATE_FAILED = ("Your resume didn't fit one clean page in the {name} template, so I kept "
                       "{old}.")

    @_one_voice
    @_locked
    @_builds("template")
    def set_template(self, name: str, template_source: str):
        """Switch this chat's template (the builder's "change", then "Use this template"). The
        job, the chat, the profile and every answer stay. Built already: rebuild the page in the
        new template through the normal assemble path, which keeps it one page with no new
        overfull lines (assemble_cv's self-healing); a page that cannot fit rolls back to the old
        template and says so. Not built yet: the next build uses it. One short chat line either
        way. Returns the session state, with ``template_ok``."""
        from intake.template_manifest import (headings, identity_fields, load_manifest,
                                               required_sections, sections)
        keep = {k: getattr(self, k, None) for k in (
            "template", "template_name", "manifest", "identity_fields", "sections",
            "_template_headings", "required_fill", "assembled", "profile", "_written", "_pdf_v",
            "dirty")}
        old_label = str((self.manifest or {}).get("display_name") or self.template_name or "")
        man = load_manifest(name)
        label = str((man or {}).get("display_name") or name)
        self.template, self.template_name, self.manifest = template_source, name, man
        self.identity_fields = identity_fields(man)
        self.sections, self.headings = sections(man), headings(man)
        self.required_fill = required_sections(man)
        built = self.assembled is not None
        if built:
            try:
                self._assemble()
                ok = bool(self.assembled and self.assembled.ok)
            except Exception:  # noqa: BLE001 - a failed build keeps the old template
                ok = False
            if not ok:
                for k, v in keep.items():
                    setattr(self, k, v)
                try:                     # the failed try overwrote the PDF: build the old one again
                    self._assemble()
                except Exception:  # noqa: BLE001
                    for k, v in keep.items():
                        setattr(self, k, v)
                st = self._state([])
                st.update({"template_ok": False,
                           "template_error": self.TEMPLATE_FAILED.format(name=label, old=old_label)})
                return st
        if built:
            # The rebuild is told in the chat by its own summary (_builds), with the template
            # named in it, so no second line says the same.
            self._persist()
            st = self._state([])
            st["template_ok"] = True
            return st
        msg = self.TEMPLATE_SWITCHED.format(name=label)
        self._append("agent", msg)
        self._persist()
        st = self._state([msg])
        st["template_ok"] = True
        return st

    def _restore_project_bullets(self, base: dict) -> list[str]:
        """A project's own bullets that the saved profile lost come back from the person's intake
        material (essentials). The entry dedupe once read Last-Mile's result bullet ("about 5
        points of on-time delivery ... about 10 drivers") as a repeat of its build bullet, the
        page went out with one, and saving that page wrote the loss into the saved profile
        (Kofi's Google build, 2026-11-10). A bullet comes back only under the same project, in
        its own place, and only when it is not the same claim as one already there, reworded or
        not (``near_duplicate``: the saved page holds the TAILORED wording, so a same-words test
        brought the original back beside its own reword, 2026-11-30)."""
        from tailoring.filler import near_duplicate
        key = lambda p: re.sub(r"\s*\(.*$", "", str(p.get("title") or p.get("org") or "")).strip().lower()
        mine = {key(p): p for p in (self.essentials.get("projects") or []) if isinstance(p, dict)}
        back: list[str] = []
        projects = [dict(p) if isinstance(p, dict) else p for p in (base.get("projects") or [])]
        for p in projects:
            if not isinstance(p, dict) or not key(p) or key(p) not in mine:
                continue
            have = [str(b) for b in p.get("bullets") or []]
            out = list(have)
            for n, b in enumerate(str(x) for x in mine[key(p)].get("bullets") or []):
                if b.strip() and b not in out and not any(near_duplicate(b, h) for h in out):
                    out.insert(min(n, len(out)), b)
                    back.append(b)
            p["bullets"] = out
        if back:
            base["projects"] = projects
        return back

    def _jd_key(self) -> str:
        import hashlib
        return hashlib.sha1(" ".join(str(self.jd or "").split()).encode("utf-8")).hexdigest()[:16]

    def _refresh_for_job(self) -> None:
        """Before any rebuild (the page fill, a keyword ADD or undo, a template switch, a chat
        edit): the Skills block is this job's. A block selected for another job, or never per job
        (Kofi's Google session, started before the per-job selection: its fill_page rebuild kept
        the D365 block, X++ and Logic Apps, at 17% keywords), is selected again from the whole
        pool, once; after that the person's own edits to it stand. A restored session also gets
        back an outside-work answer its page lost (``_restore_outside_work``)."""
        if not self._outside_work_checked:
            self._outside_work_checked = True
            try:
                self._restore_outside_work()
                # The page's project bullets the old entry dedupe dropped come back too.
                self._restore_project_bullets(self.profile)
            except Exception:      # noqa: BLE001 - an odd old history never stops a rebuild
                pass
        if self._skills_job is None:
            self._skills_job = self._jd_key()
        elif (str(self.jd or "").strip() and self._skills_job != self._jd_key()
                and isinstance(self.profile.get("skills"), dict) and self.profile.get("skills")):
            self._reselect_skills()
            self._validate_skills()
            self._fill_skills()
            self._dedupe_skill_groups()

    def _restore_outside_work(self) -> list[str]:
        """A session from before the outside-work merge (2026-11-10) may hold an answer to the
        outside-work question that never reached the page: Kofi said "playing football and
        swimming", the absorb dropped it, and his Interests line has no swimming. Each such reply
        (the turn right after the asked question, naming hobbies, not a decline or a question)
        merges into the Interests on file by the same rule as a live answer
        (tailoring/conform.merge_interests). Returns what was added."""
        from tailoring.conform import interest_sentence, merge_interests
        e = self.essentials
        ask = str(e.get("required_ask_text") or "").strip()
        hist = list(self.history or [])
        added: list[str] = []
        for prev, turn in zip(hist, hist[1:]):
            if prev.get("role") != "agent" or turn.get("role") != "user":
                continue
            said = str(prev.get("content") or "")
            asked = (ask and said.strip().startswith(ask[:80])) or bool(re.search(
                r"(?i)\b(?:outside work|interests|hobbies|extracurricular)\b", said) and "?" in said)
            msg = str(turn.get("content") or "").strip()
            if (not asked or not msg or msg.endswith("?") or _bare_decline(msg) or _wants_done(msg)
                    or not self._HOBBY.search(msg) or len(msg.split()) > 30):
                continue
            # An answer that became an activity entry is on the page already.
            entries = " ".join(str(x.get("title") or x.get("org") or "") for x in
                               (e.get("extracurricular") or []) if isinstance(x, dict)).lower()
            items = [x for x in _reply_items(msg) if x.lower() not in entries]
            if not items:
                continue
            existing = str(e.get("interests") or "").strip()
            if existing:
                sentence, new, _already = merge_interests(existing, items)
            else:
                sentence, new = interest_sentence(items[:6]), list(items[:6])
            if new:
                e["interests"] = sentence
                added += new
        if added:
            self.profile["interests"] = e["interests"]
            if isinstance(self.saved_profile, dict) and self.saved_profile.get("interests"):
                self.saved_profile["interests"] = e["interests"]
        return added

    def _assemble(self, fit_lines: bool = False):
        self._refresh_for_job()
        self._pin_jd_terms()
        # Render from a constraint-filtered COPY so a 'do not mention X' never reaches the CV,
        # while self.profile (persisted) stays whole; restore any hidden items into the durable
        # profile afterward. With no active constraints both are no-ops (behavior unchanged).
        # ``fit_lines`` (a fresh build only, never a rebuild after the person's own edit, which
        # must not be reworded behind their back) runs the full-width line loop.
        self.assembled = assemble_cv(
            self.template, self._render_profile(), self.jd, self.llm, self.workdir,
            jobname=self.jobname, tailor=False, sections=self.sections, headings=self.headings,
            choices=self._choices_plan(), keep=self.kept_trims,
            material=self._fit_material() if fit_lines else self._brain_material(),
            fit_lines=fit_lines, skill_pool=self._skill_pool() if fit_lines else (),
            # A fresh build may write bullets for a short page; a rebuild after the person's
            # own edit never writes behind their back.
            fill_writes=fit_lines,
            skill_cap=self._skill_cap(), skill_keep=self._skill_keep(),
            skill_stated=self._skill_stated(),
            role_terms=self._role_terms() if fit_lines else None,
            facts=self._fact_anchor(),
        )
        if fit_lines:
            self._written = list(getattr(self.assembled, "written", None) or [])
        else:
            on_page = {str(b) for _r, _e, r in _ranked(self.assembled.profile_used)
                       for b in r.get("bullets") or []}
            self._written = [w for w in self._written if w.get("bullet") in on_page]
        self.profile = self._whole_profile_after_render(self.assembled.profile_used)
        self._keep_hidden_lines()
        comp = getattr(self.assembled, "compile", None)
        self._overfull_base = getattr(comp, "overfull_count", None) if comp is not None else None
        self._pdf_v += 1
        self.dirty = False
        self._after_build()

    def _pin_jd_terms(self) -> None:
        """The job's term list stays the one this page was measured against: a reopened chat
        seeds the model's per-ad list from its page's own report, so a rebuild does not move the
        keyword percentage by reading the ad again."""
        seed = getattr(self.llm, "seed_jd_skills", None)
        a = self.assembled
        if not callable(seed) or a is None or getattr(a, "coverage", None) is None:
            return
        c = a.coverage
        terms = list(c.present) + list(c.missing_supported) + list(c.missing_unsupported) \
            + list(getattr(c, "requirements", None) or [])
        try:
            seed(self.jd, terms)
        except Exception:      # noqa: BLE001
            pass

    # ------------------------------------------------------------------ review actions
    def _roles(self):
        out = []
        for ei, e in enumerate(self.profile.get("experience", [])):
            for ri, r in enumerate(e.get("roles") or [e]):
                out.append((f"{ei}-{ri}", e, r))
        return out

    def title_flags(self):
        return [
            {"id": rid, "suggested": r.get("title", ""), "original": r.get("title_original", "")}
            for rid, _e, r in self._roles() if r.get("title_suggested")
        ]

    @_locked
    def set_title(self, role_id: str, decision: str, custom: str = ""):
        from intake.conversation import apply_title_decision
        mark = self._fact_mark()
        for rid, _e, r in self._roles():
            if rid == role_id:
                apply_title_decision(r, decision, custom)
                break
        self._note_fact_edits(mark)          # the title they chose is theirs
        self._assemble()
        self._note_version("edit")
        return self._state()

    @_locked
    def edit_bullet(self, ref: str, text: str):
        import copy as _copy
        slots = self._bullet_slots()
        if ref in slots:
            # a bullet the person typed is theirs: the knowledge base keeps it as theirs
            self._typed_bullets = (list(getattr(self, "_typed_bullets", None) or [])
                                   + [str(text or "").strip()])[-50:]
            # The fast path (tailoring/livefit.py): checked line by line by TeX, then the page
            # compiled from its precompiled preamble, exactly what was typed and nothing else.
            fast = self._fast_edit_bullet(ref, text)
            if fast is not None:
                return fast
            bl, i = slots[ref]
            before = _copy.deepcopy(self.profile)
            bl[i] = self._clean_bullet(text)
            self.dirty = True
            self._assemble()   # recompile so the PDF preview (the source of truth) updates
            a = self.assembled
            if (a is None or not a.ok or (a.compile and a.compile.pages and a.compile.pages > 1)
                    or a.attempts > 1):   # the builder had to cut text to fit: not what was typed
                self.profile = before
                self._assemble()
                st = self._state(); st["edit_ok"] = False
                st["edit_error"] = "That change would push the resume onto a second page, so it was not kept. Shorten it, or trim something else first."
                st["layout"] = self._layout_or_none()
                return st
            self._persist()
            self._note_version("edit")
        st = self._state(); st["edit_ok"] = True
        st["layout"] = self._layout_or_none()
        return st

    # -- whole-page editing ------------------------------------------------------------- #
    # Every text on the edit page has a field address ("field path"), so the person can change
    # anything, not only bullets (Kofi, 2026-10-08). The one rule is the one page: an edit that
    # pushes the resume past one page is refused and the page stays as it was, with a plain
    # message. Edits never touch anything but the person's own profile text.
    _FIELD_LIMIT = 5000      # a sanity bound only; the one-page check is the real limit

    def _field_slots(self):
        """Address -> (container dict, key). Covers identity, education, skills, summary,
        interests, and the org/title/location lines of every entry. Bullets keep their own
        addresses (edit_bullet) and dates their picker (edit_date)."""
        p = self.profile
        slots = {}
        ident = p.setdefault("identity", {}) if isinstance(p.get("identity"), dict) else {}
        for k in ("name", "address", "city", "phone", "email", "linkedin", "github", "blog", "website"):
            slots[f"id-{k}"] = (ident, k)
        # Only sections this template renders are editable; a field that never reaches the page
        # would accept text the person cannot see.
        shown = set(self.sections or ()) if self.sections else {"summary", "interests"}
        for k in ("summary", "interests"):
            if k in shown or not self.sections:
                slots[k] = (p, k)
        for i, e in enumerate(p.get("education") or []):
            if isinstance(e, dict):
                for k in ("school", "degree", "location", "courses"):
                    slots[f"edu-{i}-{k}"] = (e, k)
        skills = p.get("skills")
        if isinstance(skills, dict):
            slots["skills"] = (p, "skills")     # the whole block at once (Undo of a skills line)
            for i, k in enumerate(list(skills.keys())):
                slots[f"skill-{i}"] = (skills, k)
        for gi, e in enumerate((p.get("projects") or []) + (p.get("experience") or [])):
            if not isinstance(e, dict):
                continue
            for k in ("org", "location"):
                slots[f"ent-{gi}-{k}"] = (e, k)
            for ri, r in enumerate(e.get("roles") or [e]):
                if isinstance(r, dict):
                    slots[f"ent-{gi}-r{ri}-title"] = (r, "title")
        for xi, it in enumerate(p.get("extracurricular") or []):
            if isinstance(it, dict):
                slots[f"extra-{xi}-title"] = (it, "title")
        return slots

    @_locked
    def edit_field(self, ref: str, text: str):
        """Set one field, rebuild, and keep the change only if the page still fits. Returns the
        state plus ``edit_ok`` and, when refused, ``edit_error``."""
        import copy as _copy
        slots = self._field_slots()
        text = str(text or "").strip()[: self._FIELD_LIMIT]
        if ref not in slots:
            st = self._state(); st["edit_ok"] = False; st["edit_error"] = "That part of the page cannot be edited."
            return st
        container, key = slots[ref]
        before = _copy.deepcopy(self.profile)
        mark, edits_before = self._fact_mark(), list(self._fact_edits)
        if ref == "skills":
            # The whole Skills block as JSON [[category, items], ...] in page order: what Undo of
            # one skills line sends, because "one term, one line" may have taken a term off
            # another line too. (Pairs, not an object: a JSON object's keys get sorted on the way.)
            try:
                block = json.loads(text)
            except ValueError:
                block = None
            if isinstance(block, dict):
                block = list(block.items())
            block = {str(kv[0]).strip(): str(kv[1]).strip() for kv in block
                     if isinstance(kv, (list, tuple)) and len(kv) == 2
                     and str(kv[0]).strip() and str(kv[1]).strip()} if isinstance(block, list) else {}
            if not block:
                st = self._state(); st["edit_ok"] = False; st["edit_error"] = "That part of the page cannot be edited."
                return st
            self.profile["skills"] = block
        elif ref.startswith("skill-"):
            # A skills line is "Label: items". Editing the label renames the group.
            label, _, items = text.partition(":")
            if items.strip():
                new_skills = {}
                for k, v in container.items():
                    new_skills[label.strip() if k == key else k] = items.strip() if k == key else v
                self.profile["skills"] = new_skills
            else:
                container[key] = text
        elif ref == "id-name" and not text:
            st = self._state(); st["edit_ok"] = False; st["edit_error"] = "The name cannot be empty."
            return st
        else:
            container[key] = text
            if ref == "ent-" or ref.endswith("-title"):
                container.pop("title_suggested", None)      # the person's own title wins
        self._note_fact_edits(mark)          # their own title, employer or school: kept as typed
        renamed = self._rename_items(before, self.profile)   # a renamed role keeps its choices
        self.dirty = True
        self._assemble()
        a = self.assembled
        if (a is None or not a.ok or (a.compile and a.compile.pages and a.compile.pages > 1)
                    or a.attempts > 1):   # the builder had to cut text to fit: not what was typed
            self.profile = before
            self._fact_edits = edits_before
            if renamed:
                self._rename_items(None, None, back=renamed)
            self._assemble()
            st = self._state(); st["edit_ok"] = False
            st["edit_error"] = "That change would push the resume onto a second page, so it was not kept. Shorten it, or trim something else first."
            return st
        self._persist()
        self._note_version("edit")
        st = self._state(); st["edit_ok"] = True
        if ref.startswith("skill-") and isinstance(before.get("skills"), dict):
            st["skills_before"] = [[k, v] for k, v in before["skills"].items()]   # for Undo
        return st

    # -- section headings, typed over on the page ----------------------------------------- #
    _HEADING_LIMIT = 60

    def _heading_texts(self) -> dict:
        """Heading key -> the words it prints now (plain text), for the headings this page's
        sections print. The template's own, or the person's rename (``heading_overrides``)."""
        from tailoring.assembler import HEADING_DEFAULTS, heading_key
        from tailoring.latex_text import unescape_latex
        secs = list(self.sections or [])
        keys = [heading_key(sec) for sec in secs]
        if "interests" not in secs and "extracurricular" in secs:
            keys.append("additional")          # render_cv's trailing Interests line
        heads = self.headings
        return {k: unescape_latex(str(heads.get(k) or HEADING_DEFAULTS[k])).strip()
                for k in dict.fromkeys(keys) if k in HEADING_DEFAULTS}

    @_locked
    def edit_heading(self, key: str, text: str):
        """Rename one section heading on this resume (POST /api/session/heading). Only the
        heading's words change (the template's own heading macro prints them); the page must stay
        one page with no new overfull line, else the old heading stays. Empty text gives the
        template's own heading back. Returns the state plus ``edit_ok`` / ``edit_error``."""
        from intake.template_manifest import headings as _manifest_headings
        from tailoring.assembler import HEADING_DEFAULTS
        from tailoring.latex_text import escape_latex, unescape_latex
        key = str(key or "").strip()
        text = " ".join(str(text or "").split())[: self._HEADING_LIMIT]

        def no(msg):
            st = self._state(); st["edit_ok"] = False; st["edit_error"] = msg
            return st

        if key not in self._heading_texts():
            return no("That heading is not on this resume.")
        before = dict(getattr(self, "heading_overrides", None) or {})
        own = dict(before)
        template_own = unescape_latex(str(_manifest_headings(self.manifest or {}).get(key)
                                          or HEADING_DEFAULTS[key])).strip()
        if not text or text == template_own:
            own.pop(key, None)
        else:
            own[key] = escape_latex(text)
        if own == before:
            st = self._state(); st["edit_ok"] = True
            return st
        self.heading_overrides = own
        self.dirty = True
        self._assemble()
        a = self.assembled
        if (a is None or not a.ok or (a.compile and a.compile.pages and a.compile.pages > 1)
                or a.attempts > 1):
            self.heading_overrides = before
            self._assemble()
            return no("That heading would push the resume onto a second page, so it was not "
                      "kept. Use fewer words.")
        self._persist()
        self._note_version("edit")
        st = self._state(); st["edit_ok"] = True
        return st

    def _bullet_slots(self):
        slots = {}
        for gi, e in enumerate(self.profile.get("projects", []) + self.profile.get("experience", [])):
            for ri, r in enumerate(e.get("roles") or [e]):
                bl = r.get("bullets")
                if isinstance(bl, list):
                    for bi in range(len(bl)):
                        slots[f"g{gi}-r{ri}-b{bi}"] = (bl, bi)
        for xi, it in enumerate(self.profile.get("extracurricular", [])):
            bl = it.get("bullets")
            if isinstance(bl, list):
                for bi in range(len(bl)):
                    slots[f"x{xi}-b{bi}"] = (bl, bi)
        return slots

    # -- live fit: the resume workspace's guardrails (tailoring/livefit.py) ----------------- #
    # The page map (every bullet's lines on the page, the page's free lines, the template's
    # sections), the exact per-keystroke line check, the fast edit compile and the Apply gate.
    # A bullet may never gain a line unless the page has a free line to give it.
    custom_mode = False          # "Custom mode (rules off)": a later PR; the flag is in the layout
    _layout_cache = None         # ((pdf version, pdf path, custom), layout)
    _overfull_base = None        # overfull boxes on the last full build: an edit adds none

    @staticmethod
    def _clean_bullet(text) -> str:
        from tailoring.livefit import clean_text
        return clean_text(text)[: WebIntake._FIELD_LIMIT]

    def _rules_on(self) -> bool:
        return not bool(getattr(self, "custom_mode", False))

    def _livefit_checker(self):
        """The exact line checker for this resume's preamble (warm, else one-shot), or None."""
        from tailoring import livefit as _lf
        from tailoring.assembler import extract_preamble
        try:
            return _lf.get_checker(extract_preamble(self.template), self.workdir)
        except Exception:      # noqa: BLE001 - the PDF measurement still works
            return None

    def _page_refs(self) -> list:
        """The page's bullets in page order (livefit.page_bullets), each with the address the
        edit routes use (``_bullet_slots``), or ref None when no stored bullet matches it."""
        from tailoring import livefit as _lf
        a = self.assembled
        used = getattr(a, "profile_used", None) or {}
        page = _lf.page_bullets(used, self.sections)
        exact: dict = {}
        loose: dict = {}
        p = self.profile or {}
        projects = p.get("projects", []) or []
        for gi, e in enumerate(projects + (p.get("experience", []) or [])):
            if not isinstance(e, dict):
                continue
            sec = "projects" if gi < len(projects) else "experience"
            org = e.get("org") or e.get("name") or e.get("title") or ""
            for ri, r in enumerate(e.get("roles") or [e]):
                bl = r.get("bullets") if isinstance(r, dict) else None
                if isinstance(bl, list):
                    for bi, b in enumerate(bl):
                        ref = f"g{gi}-r{ri}-b{bi}"
                        exact.setdefault(_lf.item_key(sec, org, b), []).append(ref)
                        loose.setdefault(_lf.item_key(sec, b), []).append(ref)
        for xi, it in enumerate(p.get("extracurricular", []) or []):
            bl = it.get("bullets") if isinstance(it, dict) else None
            if isinstance(bl, list):
                for bi, b in enumerate(bl):
                    ref = f"x{xi}-b{bi}"
                    exact.setdefault(_lf.item_key("extracurricular", it.get("title") or "", b),
                                     []).append(ref)
                    loose.setdefault(_lf.item_key("extracurricular", b), []).append(ref)
        taken: set = set()
        for pb in page:
            ref = None
            for pool, k in ((exact, pb["key"]), (loose, _lf.item_key(pb["section"], pb["text"]))):
                for cand in pool.get(k) or []:
                    if cand not in taken:
                        ref = cand
                        break
                if ref:
                    break
            if ref:
                taken.add(ref)
            pb["ref"] = ref
        return page

    def layout(self, force: bool = False) -> dict:
        """The page map for the workspace (GET /api/session/layout). Cached per compiled page."""
        a = self.assembled
        pdf = getattr(a, "pdf_path", None) if a is not None else None
        if a is None or not pdf or not Path(pdf).exists():
            return {"ok": False, "error": "The resume isn't built yet."}
        key = (self._pdf_v, str(pdf), bool(getattr(self, "custom_mode", False)))
        c = self._layout_cache
        if c is not None and c[0] == key and not force:
            return c[1]
        lay = self._compute_layout(a)
        self._layout_cache = (key, lay)
        return lay

    def _layout_or_none(self):
        try:
            return self.layout()
        except Exception:      # noqa: BLE001 - an edit's answer never fails for its page map
            return None

    def _compute_layout(self, a) -> dict:
        from tailoring import livefit as _lf
        from tailoring.assembler import extract_preamble
        chk = self._livefit_checker()
        if os.environ.get("LIVEFIT_FAST", "1") != "0":
            _lf.prewarm_format(extract_preamble(self.template), self.workdir)
        pm = _lf.page_lines(a.pdf_path)
        geo = getattr(chk, "geometry", None) if chk is not None else None
        bskip = geo.baselineskip if geo else _lf.baseline_from_page(pm)
        fill = _lf.fill_from_log(getattr(getattr(a, "compile", None), "log", "") or "", bskip,
                                 getattr(a, "fill_ratio", None),
                                 geo.text_height if geo else 0.0)
        free = int(fill["free_lines"])
        used = getattr(a, "profile_used", None) or {}
        bold = bool(used.get("bold_metrics"))
        page = self._page_refs()
        spans = _lf.locate(pm.lines, [b["text"] for b in page])
        texs = [_lf.bullet_tex(b["text"], bold) for b in page]
        fits = [None] * len(page)
        kind = "pdf"
        if chk is not None:
            try:
                fits = _lf.measure_many(chk, [("bullet", t) for t in texs])
                kind = chk.kind
            except Exception:  # noqa: BLE001 - the PDF measurement stands in
                fits = [None] * len(page)
        redge = _lf.right_edge(pm)
        rules = self._rules_on()
        bullets = []
        for b, sp, f in zip(page, spans, fits):
            boxes = _lf.line_boxes(pm, sp)
            n = len(boxes) or (f.lines if f is not None else 0)
            if f is not None and not f.error:
                room = f.room_pt
            else:
                room = max(0.0, redge - pm.lines[sp[1]].x1) if sp else 0.0
            label = f"{b['org'] or b['section'].title()}, bullet {b['index'] + 1}"
            bullets.append({
                "ref": b["ref"], "section": b["section"], "org": b["org"], "title": b["title"],
                "index": b["index"], "label": label, "text": b["text"], "lines": boxes,
                "budget_lines": n, "max_lines": _lf.allowed_lines(n, free) if rules else None,
                "room_pt": round(float(room), 2), "editable": b["ref"] is not None,
                "checker_lines": f.lines if f is not None else None,
            })
        sections = _lf.section_rules(self.manifest, used, sections=self.sections,
                                     headings=self.headings, chk=chk, baselineskip=bskip,
                                     free_lines=free)
        try:
            fields = self._page_fields(a.pdf_path)
        except Exception:  # noqa: BLE001 - the page map never fails for its names and dates
            fields = []
        return {
            "ok": True,
            "png": f"/api/cv.png?job={self.jobname}&v={self._pdf_v}",
            "version": self._pdf_v,
            "page": {"w_pt": round(pm.width, 2), "h_pt": round(pm.height, 2)},
            "fill": fill,
            "geometry": ({"item_width_pt": geo.item_width, "text_width_pt": geo.text_width,
                          "baselineskip_pt": geo.baselineskip} if geo else
                         {"item_width_pt": None, "text_width_pt": None, "baselineskip_pt": bskip}),
            "bullets": bullets,
            "fields": fields,
            "sections": sections,
            "hidden": self._hidden_list(),
            "custom": bool(getattr(self, "custom_mode", False)),
            "checker": kind,
            "fast": bool(getattr(a, "fast_build", False)),
        }

    def _page_fields(self, pdf_path) -> list:
        """Everything on the page that is not a bullet, each with its box and the address its
        edit route takes: ``f:<ref>`` saves through edit_field, ``d:<ref>`` through edit_date,
        ``h:<key>`` through edit_heading. Names, employers, titles, places and dates; the section
        headings; the contact line's links (the box sits on the word the page prints, "In" or
        "GitHub", and its text is the full address); the summary, each skills line ("Category:
        items", both parts typed in the one box) and the Interests line. Only what is found on
        the page is listed (a click needs something to land on)."""
        from tailoring import livefit as _lf
        from tailoring.assembler import LINK_LABELS, heading_key, interests_line
        p = self.profile or {}
        a = self.assembled
        used = (getattr(a, "profile_used", None) if a is not None else None) or p
        slots, dslots = self._field_slots(), self._date_slots()
        heads = self._heading_texts()
        groups, meta = [], {}

        def val(d, k):
            v = d.get(k) if isinstance(d, dict) else None
            return str(v).strip() if isinstance(v, str) else ""

        def add(group, ref, text, label, kind="field", find=None, **extra):
            table = dslots if kind == "date" else heads if kind == "heading" else slots
            if text and ref in table:
                full = {"date": "d:", "heading": "h:"}.get(kind, "f:") + ref
                group.append((full, find or text))
                meta[full] = {"ref": full, "kind": kind, "label": label, "text": text, **extra}

        ident = p.get("identity") if isinstance(p.get("identity"), dict) else {}
        g = []
        add(g, "id-name", val(ident, "name"), "Name")
        groups.append(g)
        # the contact line, left to right, its links last as the words the page prints
        g = []
        for k, label in (("address", "Address"), ("phone", "Phone"), ("email", "Email")):
            add(g, f"id-{k}", val(ident, k), label)
        for word, k in LINK_LABELS:
            add(g, f"id-{k}", val(ident, k), {"linkedin": "LinkedIn", "github": "GitHub"}.get(
                k, k.title()) + " link", find=word, link=True)
        groups.append(g)
        g = []
        add(g, "id-city", val(ident, "city"), "City")
        groups.append(g)
        # the headings, in page order; the summary, skills and interests go with their heading
        secs = list(self.sections or [])
        fold = "extracurricular" not in secs
        hkeys = [heading_key(sec) for sec in secs]
        if "interests" not in secs and "extracurricular" in secs:
            hkeys.append("additional")
        for hk in dict.fromkeys(hkeys):
            g = []
            add(g, hk, heads.get(hk, ""), "Heading", "heading")
            if hk == "summary":
                add(g, "summary", val(used, "summary"), "Summary", block=True)
            elif hk == "skills" and isinstance(p.get("skills"), dict):
                shown = used.get("skills") if isinstance(used.get("skills"), dict) else {}
                for i, label in enumerate(list(p["skills"].keys())):
                    items = str(shown.get(label) or "").strip()
                    if items and str(label).strip():
                        add(g, f"skill-{i}", f"{str(label).strip()}: {items}",
                            f"Skills, {str(label).strip()}", block=True)
            elif hk == "additional":
                # The box covers the printed line; its text is the person's own Interests. The
                # hobby words the page folds in from their activities come from those entries,
                # so saving this line never copies them into the Interests.
                own = p.get("interests")
                own = ", ".join(str(x) for x in own) if isinstance(own, list) else str(own or "").strip()
                add(g, "interests", own, "Interests", block=True,
                    find=interests_line(used, fold_entries=fold and "interests" in secs))
            groups.append(g)
        for i, e in enumerate(p.get("education") or []):
            g = []
            school = val(e, "school")
            add(g, f"edu-{i}-school", school, "School")
            add(g, f"edu-{i}-degree", val(e, "degree"), f"{school or 'Education'}, degree")
            add(g, f"edu-{i}-location", val(e, "location"), f"{school or 'Education'}, place")
            add(g, f"edu-{i}", val(e, "date"), f"{school or 'Education'}, date", "date")
            add(g, f"edu-{i}-courses", val(e, "courses"), f"{school or 'Education'}, courses")
            groups.append(g)
        projects = p.get("projects") or []
        for gi, e in enumerate(projects + (p.get("experience") or [])):
            if not isinstance(e, dict):
                continue
            is_proj = gi < len(projects)
            org = val(e, "org")
            g = []
            add(g, f"ent-{gi}-org", org, "Project name" if is_proj else "Employer")
            add(g, f"ent-{gi}-location", val(e, "location"), f"{org}, place")
            for ri, r in enumerate(e.get("roles") or [e]):
                add(g, f"ent-{gi}-r{ri}-title", val(r, "title"), f"{org}, title")
                dref = f"proj-{gi}" if is_proj else f"exp-{gi - len(projects)}-{ri}"
                add(g, dref, val(e if is_proj else r, "dates"), f"{org}, dates", "date")
            groups.append(g)
        for xi, it in enumerate(p.get("extracurricular") or []):
            g = []
            title = val(it, "title")
            add(g, f"extra-{xi}-title", title, "Activity")
            add(g, f"extra-{xi}", val(it, "date"), f"{title}, date", "date")
            groups.append(g)
        large = {r for r, m in meta.items() if m["kind"] == "heading"}
        size: dict = {}
        found = _lf.field_boxes(pdf_path, [g for g in groups if g], large=large, sizes_out=size)
        out = []
        for ref, boxes in found.items():
            if boxes:
                f = dict(meta[ref], lines=boxes)
                if f["kind"] == "heading" and size.get(ref):
                    f["size_pt"] = size[ref]          # the edit box types at the heading's size
                out.append(f)
        return out

    def fit(self, ref: str, text: str) -> dict:
        """Would ``text`` fit bullet ``ref`` (POST /api/session/fit)? Read-only and lock-free, so
        a keystroke check never waits behind a chat turn; it reads the last page map."""
        from tailoring import livefit as _lf
        c = self._layout_cache
        lay = c[1] if c is not None and c[0][0] == self._pdf_v else self.layout()
        if not lay.get("ok"):
            return {"ok": False, "error": lay.get("error") or "The resume isn't built yet."}
        b = next((x for x in lay["bullets"] if x["ref"] == ref and ref), None)
        if b is None:
            return {"ok": False, "error": "That bullet isn't on the page."}
        raw = str(text or "")
        clean = _lf.clean_text(raw)
        # The layout's max_lines is already capped (livefit.allowed_lines, BULLET_MAX_LINES).
        max_lines = b["max_lines"] if b["max_lines"] is not None else b["budget_lines"]
        chk = self._livefit_checker()
        if chk is None:
            # Nothing can judge new text before a compile here; the save is the gate.
            return {"ok": True, "lines": None, "max_lines": max_lines, "fits": True,
                    "room_pt": None, "fit_chars": len(raw), "checker": "pdf"}
        bold = bool((getattr(self.assembled, "profile_used", None) or {}).get("bold_metrics"))
        r = _lf.fit_check(chk, clean, max_lines, bold)
        fits = bool(r["fits"]) or not self._rules_on()
        return {"ok": True, "lines": r["lines"], "max_lines": max_lines, "fits": fits,
                "room_pt": r["room_pt"], "fit_chars": _lf.orig_prefix_len(raw, r["fit_chars"]),
                "overfull": bool(r.get("overfull")), "checker": chk.kind,
                "error": r.get("error") or ""}

    def _refused(self, msg: str, **extra) -> dict:
        st = self._state()
        st["edit_ok"] = False
        st["edit_error"] = msg
        st.update(extra)
        st["layout"] = self._layout_or_none()
        return st

    def _used_slot(self, used: dict, bullet: dict):
        """The (list, index) inside ``used`` (the page's own profile) for a page bullet."""
        from tailoring import livefit as _lf
        want = bullet.get("key") or _lf.item_key(bullet["section"], bullet["org"], bullet["text"])
        loose = _lf.item_key(bullet["section"], bullet["text"])
        hits = []
        sec = bullet["section"]
        for e in used.get(sec) or []:
            if not isinstance(e, dict):
                continue
            org = (e.get("title") if sec == "extracurricular"
                   else e.get("org") or e.get("name") or e.get("title")) or ""
            roles = [e] if sec == "extracurricular" else (e.get("roles") or [e])
            for r in roles:
                bl = r.get("bullets") if isinstance(r, dict) else None
                if isinstance(bl, list):
                    for i, t in enumerate(bl):
                        if _lf.item_key(sec, org, t) == want:
                            return bl, i
                        if _lf.item_key(sec, t) == loose:
                            hits.append((bl, i))
        return hits[0] if len(hits) == 1 else None

    def _fast_edit_bullet(self, ref: str, text: str):
        """Save one bullet the fast way, or return None for the full rebuild. Refuses (the
        server-side gate) anything that would make the bullet take more lines than it may, push
        the page past one page, or add an overfull line."""
        import copy as _copy
        from tailoring import livefit as _lf
        from tailoring.assembler import TARGET_FILL, _rendered_cv_text, extract_preamble, render_cv
        from tailoring.keywords import build_coverage_report
        if os.environ.get("LIVEFIT_FAST", "1") == "0":
            return None
        a = self.assembled
        if a is None or not getattr(a, "ok", False) or not getattr(a, "profile_used", None) \
                or getattr(self, "dirty", False):
            return None
        lay = self.layout()
        if not lay.get("ok"):
            return None
        b = next((x for x in lay["bullets"] if x["ref"] == ref), None)
        clean = self._clean_bullet(text)
        if b is None or not clean:
            return None                       # not on the page, or emptied: the full rebuild
        used = _copy.deepcopy(a.profile_used)
        page_b = next((pb for pb in self._page_refs() if pb["ref"] == ref), None)
        slot = self._used_slot(used, page_b) if page_b else None
        if slot is None:
            return None
        bold = bool(used.get("bold_metrics"))
        # The layout's max_lines is already capped (livefit.allowed_lines, BULLET_MAX_LINES).
        max_lines = b["max_lines"] if b["max_lines"] is not None else b["budget_lines"]
        chk = self._livefit_checker()
        if chk is not None and self._rules_on():
            try:
                r = _lf.fit_check(chk, clean, max_lines, bold)
            except Exception:  # noqa: BLE001 - the compile below is still the gate
                r = None
            if r is not None and not r["fits"]:
                over = len(clean[r["fit_chars"]:].split())
                why = (f"{b['label']} would need {r['lines']} lines and may use {max_lines}"
                       + (f" (over by {over} word{'s' if over != 1 else ''})" if over else "")
                       + ". It was not kept. Shorten it, or make room on the page first.")
                return self._refused(why, edit_fit={**r, "max_lines": max_lines})
        bl, i = slot
        if _lf.render_text(bl[i]) == _lf.render_text(clean):
            st = self._state(); st["edit_ok"] = True; st["layout"] = self._layout_or_none()
            return st
        bl[i] = clean
        pre = extract_preamble(self.template)
        res = _lf.fast_compile(render_cv(pre, used, self.sections, probe=True,
                                         headings=self.headings),
                               pre, self.workdir, jobname=f"{self.jobname}-live")
        base_over = self._overfull_base
        if base_over is None:
            base_over = getattr(getattr(a, "compile", None), "overfull_count", 0) or 0
        if not (res.ok and res.pages == 1):
            return self._refused("That change would push the resume onto a second page, so it "
                                 "was not kept. Shorten it, or trim something else first.")
        if (res.overfull_count or 0) > base_over:
            return self._refused("That change would run a line past the right margin, so it was "
                                 "not kept. Break up the long word, or shorten it.")
        final = self.workdir / f"{self.jobname}.pdf"
        os.replace(res.pdf_path, final)
        res.pdf_path = final
        # The person's own words, as typed: into the durable profile and onto the page.
        slots = self._bullet_slots()
        if ref in slots:
            pbl, pi = slots[ref]
            pbl[pi] = clean
        a.profile_used = used
        a.tex_source = render_cv(pre, used, self.sections, headings=self.headings)
        a.compile = res
        a.pdf_path = final
        a.fill_ratio = res.fill_ratio
        a.ok = True
        a.status = ("underfull" if (a.fill_ratio is not None and a.fill_ratio < TARGET_FILL)
                    else "clean")
        a.fast_build = True
        try:
            a.coverage = build_coverage_report(self.jd, _rendered_cv_text(used, self.sections),
                                               used, terms=list(a.coverage.all_terms))
        except Exception:      # noqa: BLE001 - the report is refreshed on the next build
            pass
        on_page = {str(x) for _r, _e, r in _ranked(used) for x in r.get("bullets") or []}
        self._written = [w for w in self._written if w.get("bullet") in on_page]
        self._pdf_v += 1
        self._persist()
        self._note_version("edit")
        st = self._state()
        st["edit_ok"] = True
        st["layout"] = self._layout_or_none()
        return st

    def _install_full_build(self, res, bump: bool = True) -> None:
        """Make a normal (full) compile the page: the file Apply and Download hand over is never
        the fast preview build."""
        a = self.assembled
        final = self.workdir / f"{self.jobname}.pdf"
        if Path(res.pdf_path) != final:
            os.replace(res.pdf_path, final)
        res.pdf_path = final
        a.compile, a.pdf_path, a.fast_build = res, final, False
        if res.fill_ratio is not None:
            a.fill_ratio = res.fill_ratio
        if bump:
            self._pdf_v += 1
        else:
            self._layout_cache = None      # same page, new file: the map is read again

    def _full_compile(self):
        from tailoring.assembler import extract_preamble, render_cv
        from tailoring.compiler import compile_tex
        a = self.assembled
        pre = extract_preamble(self.template)
        tex = render_cv(pre, a.profile_used or {}, self.sections, probe=True,
                        headings=self.headings)
        return tex, compile_tex(tex, self.workdir, jobname=f"{self.jobname}-check")

    def _ensure_full_build(self, bump: bool = False) -> None:
        """After fast edits, compile the page the normal way once before it is handed over."""
        a = self.assembled
        if a is None or not getattr(a, "fast_build", False) or not getattr(a, "profile_used", None):
            return
        try:
            _tex, res = self._full_compile()
        except Exception:      # noqa: BLE001 - the fast build is the same page; keep it
            return
        if res.ok and res.pages == 1:
            self._install_full_build(res, bump=bump)

    @_locked
    def apply_check(self) -> dict:
        """The Apply gate (GET /api/session/apply_check): the real, full compile of the page as it
        is, and every problem named: {ok, problems: [{ref, label, issue}], clear}."""
        from tailoring import livefit as _lf
        a = self.assembled
        if a is None or not getattr(a, "profile_used", None):
            return {"ok": False, "error": "The resume isn't built yet.", "problems": []}
        problems: list = []
        tex, res = self._full_compile()
        if not res.ok:
            problems.append({"ref": None, "label": "The page", "issue": "does not compile"})
        elif res.pages != 1:
            problems.append({"ref": None, "label": "The page",
                             "issue": f"runs onto {res.pages} pages"})
        base_over = self._overfull_base
        if base_over is None:
            base_over = getattr(getattr(a, "compile", None), "overfull_count", 0) or 0
        used = a.profile_used or {}
        bold = bool(used.get("bold_metrics"))
        page = self._page_refs()
        if res.ok and (res.overfull_count or 0) > base_over:
            lines = tex.splitlines()
            hit = False
            for pb in page:
                needle = "\\item " + _lf.bullet_tex(pb["text"], bold)
                at = [n + 1 for n, ln in enumerate(lines) if ln.strip() == needle]
                if at and any(o.line_start <= at[0] <= o.line_end for o in res.overfulls):
                    hit = True
                    problems.append({"ref": pb["ref"], "label": self._bullet_label(pb),
                                     "issue": "runs past the right margin"})
            if not hit:
                problems.append({"ref": None, "label": "The page",
                                 "issue": "has a line that runs past the right margin"})
        # Every bullet within its budget: TeX sets its words in no more lines than the page
        # gives it.
        if res.ok and res.pdf_path:
            pm = _lf.page_lines(res.pdf_path)
            spans = _lf.locate(pm.lines, [pb["text"] for pb in page])
            chk = self._livefit_checker()
            for pb, sp in zip(page, spans):
                label = self._bullet_label(pb)
                ref = pb["ref"]
                if sp is None:
                    continue
                # The page shows the words as saved, so there are no free lines to grant here.
                budget = _lf.allowed_lines(sp[1] - sp[0] + 1, 0)
                if chk is not None:
                    try:
                        r = _lf.fit_check(chk, pb["text"], budget, bold)
                    except Exception:  # noqa: BLE001
                        continue
                    if not r["fits"]:
                        over = len(_lf.clean_text(pb["text"])[r["fit_chars"]:].split())
                        problems.append({"ref": ref, "label": label,
                                         "issue": f"is over by {over} word{'s' if over != 1 else ''}"})
        if not problems and getattr(a, "fast_build", False):
            self._install_full_build(res)
        return {"ok": True, "problems": problems, "clear": not problems,
                "pages": res.pages, "pdf": f"/api/cv.pdf?job={self.jobname}&v={self._pdf_v}"}

    # -- line actions: the workspace's toolbar for one line ---------------------------------- #
    # Shorten and Rewrite only PROPOSE words: nothing is saved, the person keeps the draft
    # through /api/session/bullet (the same gate as typing) or drops it. Hide and move change
    # the page: a bullet's words are never edited, only whether it prints and its place inside
    # its own role or project. The preamble and the formatting are never touched (CLAUDE.md
    # section 8), and the page stays one page with no new overfull line.
    _LINE_TRIES = 3

    @staticmethod
    def _entry_org(section: str, e: dict) -> str:
        if section == "extracurricular":
            return str(e.get("title") or "").strip()
        return str(e.get("org") or e.get("name") or e.get("title") or "").strip()

    def _ref_entry(self, ref: str) -> tuple[str, dict, dict]:
        """(section, entry, role) of a bullet address in the durable profile."""
        p = self.profile or {}
        m = re.fullmatch(r"g(\d+)-r(\d+)-b\d+", str(ref or ""))
        if m:
            projects = p.get("projects") or []
            ents = projects + (p.get("experience") or [])
            gi, ri = int(m[1]), int(m[2])
            if gi < len(ents) and isinstance(ents[gi], dict):
                e = ents[gi]
                roles = e.get("roles") if isinstance(e.get("roles"), list) and e.get("roles") else [e]
                r = roles[ri] if ri < len(roles) and isinstance(roles[ri], dict) else e
                return ("projects" if gi < len(projects) else "experience"), e, r
        m = re.fullmatch(r"x(\d+)-b\d+", str(ref or ""))
        if m:
            xs = p.get("extracurricular") or []
            xi = int(m[1])
            if xi < len(xs) and isinstance(xs[xi], dict):
                return "extracurricular", xs[xi], xs[xi]
        return "", {}, {}

    def _line_key(self, ref: str, text: str) -> str:
        from tailoring import livefit as _lf
        sec, e, _r = self._ref_entry(ref)
        return _lf.item_key(sec, self._entry_org(sec, e), text) if sec else ""

    def _line_on_page(self, ref: str):
        """The layout's bullet for ``ref``, or None."""
        lay = self.layout()
        if not lay.get("ok"):
            return None
        return next((x for x in lay["bullets"] if x["ref"] == ref and ref), None)

    def _line_material(self, ref: str):
        """What a proposal for this line may draw on: (grounding text, fact-gate material)."""
        from tailoring.fact_gate import known_material
        from tailoring.keywords import profile_text
        _sec, e, r = self._ref_entry(ref)
        siblings = [str(x) for x in (r.get("bullets") or [])] if isinstance(r, dict) else []
        grounding = (profile_text(e) if e else "") + "\n" + "\n".join(siblings)
        known = known_material(self.profile or {}, self.essentials or {}, e or {}, siblings,
                               *self._brain_material())
        return grounding, known

    def shorten_line(self, ref: str, text: str = "") -> dict:
        """POST /api/session/shorten: the same line in fewer words, so it fits its allowed lines
        (a draft that is over), or takes less room (a line that already fits). Every number and
        name stays; nothing is saved."""
        return self._propose_line("shorten", ref, text)

    def rewrite_line(self, ref: str, text: str = "") -> dict:
        """POST /api/session/rewrite: the line reworded toward this job's key terms, from the
        person's own material for that line only, within its allowed lines. Nothing is saved."""
        return self._propose_line("rewrite", ref, text)

    def _line_terms(self, ref: str, grounding: str) -> list[str]:
        """The job's terms this line's own entry supports: the missing ones first."""
        from tailoring.keywords import term_present
        try:
            cov = self.coverage_dict()
        except Exception:      # noqa: BLE001 - a reword works with no terms too
            return []
        terms = list(cov.get("missing_supported") or []) + list(cov.get("present") or [])
        return [t for t in dict.fromkeys(terms) if term_present(t, grounding)][:6]

    def _unbacked_job_words(self, src: str, cand) -> list[str]:
        """Words of the job's unmet terms that a proposal brings in although the person's
        whole profile never mentions them: "Supplier relationship management" is unmet, the
        profile has no "supplier" anywhere, so a rewrite saying "supplier strategy" claims a
        domain the person never worked in (live on a Walmart sourcing job, 12-07). A word the
        profile does use somewhere ("management") is left to the per-role skill check."""
        from tailoring.keywords import _grounded, profile_text
        try:
            cov = self.coverage_dict()
        except Exception:      # noqa: BLE001 - no coverage, nothing to compare against
            return []
        supported = {str(t).lower() for t in cov.get("missing_supported") or []}
        unmet = [t for t in cov.get("missing") or [] if str(t).lower() not in supported]
        if not unmet:
            return []
        whole = profile_text(self.profile or {}) + "\n" + src
        out: list[str] = []
        for term in unmet:
            for w in re.findall(r"[A-Za-z][A-Za-z-]{3,}", str(term)):
                if w.lower() in {x.lower() for x in out}:
                    continue
                if (cand is None or _grounded(w, cand)) and not _grounded(w, whole):
                    out.append(w)
        return out

    def _propose_line(self, kind: str, ref: str, text: str = "") -> dict:
        from tailoring import livefit as _lf
        from tailoring.fact_gate import figures, gate_rewrite
        from tailoring.filler import is_padded, tacked_on_terms
        from tailoring.keywords import introduced_skills
        if self.assembled is None or not getattr(self.assembled, "ok", False):
            return {"ok": False, "error": "The resume isn't built yet."}
        b = self._line_on_page(ref)
        if b is None:
            return {"ok": False, "error": "That line isn't on the page."}
        src = _lf.clean_text(text) if str(text or "").strip() else b["text"]
        f = self.fit(ref, src)
        if not f.get("ok"):
            return {"ok": False, "error": f.get("error") or "That line can't be checked now."}
        norm = lambda t: re.sub(r"[^a-z0-9]+", " ", str(t or "").lower()).strip()
        grounding, known = self._line_material(ref)
        if kind == "shorten":
            if not f["fits"]:
                target = int(f.get("fit_chars") or 0)
            else:
                lines = int(f.get("lines") or 1)
                target = 0
                chk = self._livefit_checker()
                if lines > 1 and chk is not None:
                    bold = bool((getattr(self.assembled, "profile_used", None) or {}).get("bold_metrics"))
                    try:
                        target = int(_lf.fit_check(chk, src, lines - 1, bold)["fit_chars"])
                    except Exception:  # noqa: BLE001
                        target = 0
                if not target:
                    target = int(len(src) * 0.85)
            target = max(24, min(target, len(src) - 1))
            terms: list = []
        else:
            target = int(f.get("fit_chars") or len(src)) if not f["fits"] else int(len(src) * 1.08)
            terms = self._line_terms(ref, grounding)
        # The model is told up front which of the job's words the person's material never shows,
        # so it does not spend its tries on drafts the check below would refuse.
        avoid = self._unbacked_job_words(src, None)
        # First, not last: the model reads only the start of the job text (1,500 characters).
        jd_for_model = (("Do not use these words in the line, the person's own material does "
                         "not show them: " + ", ".join(avoid) + ".\n\n") if avoid else "") + self.jd
        why = "same"
        failed: list[str] = []     # what the last refused draft tripped (for the log and tests)
        for _ in range(self._LINE_TRIES):
            try:
                if kind == "shorten":
                    cand = _lf.clean_text(self.llm.fit_bullet(src, int(target * 0.6), target,
                                                              jd_for_model, grounding) or "")
                    if not cand or len(cand) >= len(src):
                        cand = _lf.clean_text(self.llm.shorten_bullet(src, target) or "")
                else:
                    cand = _lf.clean_text(self.llm.reword_bullet(src, terms, target, jd_for_model) or "")
            except Exception:  # noqa: BLE001 - said in one line, never a crash
                return {"ok": False, "error": "The AI did not answer. Try again."}
            if not cand or norm(cand) == norm(src):
                why = "same"
                target = max(24, int(target * 0.9)) if kind == "shorten" else target
                continue
            bad = list(gate_rewrite(src, cand, known=known)) + self._unbacked_job_words(src, cand)
            if kind == "shorten":
                bad += sorted(figures(src) - figures(cand))        # a number is never cut
            else:
                bad += (introduced_skills(src, cand, grounding, self.jd)
                        + tacked_on_terms(src, cand) + (["padding"] if is_padded(src, cand) else []))
            if bad:
                why = "fact"
                failed = [str(x) for x in bad][:6]
                continue
            fc = self.fit(ref, cand)
            if not fc.get("fits") or (kind == "shorten" and len(cand) >= len(src)):
                why = "long"
                target = max(24, int(min(target, len(cand)) * 0.9))
                continue
            return {"ok": True, "text": cand, "before": src, "fits": True,
                    "lines": fc.get("lines"), "max_lines": fc.get("max_lines")}
        msg = {
            "shorten": {"same": "Could not make it shorter. Try Edit.",
                        "fact": "Could not shorten it without losing a fact. Try Edit.",
                        "long": "Could not make it fit. Cut the marked words or edit it."},
            "rewrite": {"same": "This line already reads well for this job.",
                        "fact": "Could not reword it without changing a fact. Try Edit.",
                        "long": "Could not reword it to fit. Try Edit."},
        }[kind][why]
        return {"ok": False, "error": msg, "failed": failed, "fits": bool(f["fits"]),
                "lines": f.get("lines"), "max_lines": f.get("max_lines")}

    # Hide and move change the page itself.
    def _hidden_list(self) -> list[dict]:
        """The lines taken off this page, each with the address that brings it back."""
        out = []
        slots = self._bullet_slots()
        refs = {}
        for r, (bl, i) in slots.items():
            refs.setdefault(self._line_key(r, bl[i]), r)
        for h in self.hidden_lines or []:
            ref = refs.get(h.get("key"))
            if ref:
                out.append({"ref": ref, "section": h.get("section"), "org": h.get("org"),
                            "text": h.get("text"),
                            "label": f"{h.get('org') or str(h.get('section') or '').title()}"})
        return out

    def _drop_hidden_lines(self, prof: dict) -> None:
        """Leave the hidden lines out of a render copy (``_render_profile``)."""
        from tailoring import livefit as _lf
        keys = {h.get("key") for h in self.hidden_lines or []}
        if not keys:
            return
        for sec in ("projects", "experience", "extracurricular"):
            for e in prof.get(sec) or []:
                if not isinstance(e, dict):
                    continue
                org = self._entry_org(sec, e)
                roles = [e] if sec == "extracurricular" else (e.get("roles") or [e])
                for r in roles:
                    bl = r.get("bullets") if isinstance(r, dict) else None
                    if isinstance(bl, list) and len(bl) > 1:
                        kept = [x for x in bl if _lf.item_key(sec, org, x) not in keys]
                        r["bullets"] = kept or bl

    def _keep_hidden_lines(self) -> None:
        """A full rebuild keeps the profile whole: a hidden line the render left out is put back
        into the durable profile, in its place, so it can come back to the page."""
        from tailoring import livefit as _lf
        for h in self.hidden_lines or []:
            sec = h.get("section")
            for e in (self.profile or {}).get(sec) or []:
                if not isinstance(e, dict) or _lf.item_key(self._entry_org(sec, e)) != _lf.item_key(h.get("org")):
                    continue
                roles = [e] if sec == "extracurricular" else (e.get("roles") or [e])
                role = next((r for r in roles if isinstance(r, dict) and _lf.item_key(r.get("title") or "")
                             == _lf.item_key(h.get("title") or "")), roles[0] if roles else None)
                if not isinstance(role, dict):
                    continue
                bl = role.setdefault("bullets", [])
                at = next((i for i, x in enumerate(bl)
                           if _lf.item_key(sec, h.get("org"), x) == h.get("key")), None)
                text = bl.pop(at) if at is not None else h.get("text")
                bl.insert(min(int(h.get("index") or 0), len(bl)), text)
                break

    def _page_entry_lines(self, page: list, pb: dict) -> list:
        same = lambda x: (x["section"], x["org"], x["title"]) == (pb["section"], pb["org"], pb["title"])
        return [x for x in page if same(x)]

    def _install_used(self, used: dict, res) -> None:
        """Make a fast compile of ``used`` the page (the same install as ``_fast_edit_bullet``)."""
        from tailoring.assembler import TARGET_FILL, _rendered_cv_text, extract_preamble, render_cv
        from tailoring.keywords import build_coverage_report
        a = self.assembled
        final = self.workdir / f"{self.jobname}.pdf"
        os.replace(res.pdf_path, final)
        res.pdf_path = final
        pre = extract_preamble(self.template)
        a.profile_used = used
        a.tex_source = render_cv(pre, used, self.sections, headings=self.headings)
        a.compile = res
        a.pdf_path = final
        a.fill_ratio = res.fill_ratio
        a.ok = True
        a.status = ("underfull" if (a.fill_ratio is not None and a.fill_ratio < TARGET_FILL)
                    else "clean")
        a.fast_build = True
        try:
            a.coverage = build_coverage_report(self.jd, _rendered_cv_text(used, self.sections),
                                               used, terms=list(a.coverage.all_terms))
        except Exception:      # noqa: BLE001 - the report is refreshed on the next build
            pass
        on_page = {str(x) for _r, _e, r in _ranked(used) for x in r.get("bullets") or []}
        self._written = [w for w in self._written if w.get("bullet") in on_page]
        self._pdf_v += 1

    def _line_rebuild(self, used: dict, undo) -> str:
        """Put ``used`` (the page as it is, with one line hidden, shown or moved) on the page.
        "" when the page took it; otherwise ``undo()`` has put things back and the reason is
        returned.

        Never the full rebuild from the profile: that re-runs the one-page fill, which may pick
        other lines and drop a whole project, so one Hide could reshuffle the resume (live on a
        reopened Walmart session, 12-07: the saved ``dirty`` flag sent every line action there).
        The fast compile when it runs, else a normal compile of the same page."""
        from tailoring import livefit as _lf
        from tailoring.assembler import extract_preamble, render_cv
        from tailoring.compiler import compile_tex
        a = self.assembled
        two = "That would push the resume onto a second page, so it was not done."
        pre = extract_preamble(self.template)
        tex = render_cv(pre, used, self.sections, probe=True, headings=self.headings)
        res = None
        if os.environ.get("LIVEFIT_FAST", "1") != "0":
            try:
                res = _lf.fast_compile(tex, pre, self.workdir, jobname=f"{self.jobname}-live")
            except Exception:  # noqa: BLE001 - the normal compile below
                res = None
        if res is None or not getattr(res, "ok", False):
            try:
                res = compile_tex(tex, self.workdir, jobname=f"{self.jobname}-live")
            except Exception:  # noqa: BLE001
                res = None
        base_over = self._overfull_base
        if base_over is None:
            base_over = getattr(getattr(a, "compile", None), "overfull_count", 0) or 0
        if res is None or not (res.ok and res.pages == 1):
            undo()
            return two
        if (res.overfull_count or 0) > base_over:
            undo()
            return "That would run a line past the right margin, so it was not done."
        self._install_used(used, res)
        self._layout_cache = None
        return ""

    def _line_done(self, **extra) -> dict:
        self._note_version("edit")         # a version of this resume (ui/versions.py)
        self._persist()
        st = self._state()
        st["edit_ok"] = True
        st.update(extra)
        st["layout"] = self._layout_or_none()
        return st

    @_locked
    def hide_line(self, ref: str, hidden: bool = True) -> dict:
        """POST /api/session/line_hide: take one bullet off this page, or put it back. Its words
        stay in the profile, listed under "Not on this resume" with Add."""
        if self.assembled is None or not getattr(self.assembled, "profile_used", None):
            return self._refused("The resume isn't built yet.")
        return self._hide(ref) if hidden else self._unhide(ref)

    def _hide(self, ref: str) -> dict:
        import copy as _copy
        page = self._page_refs()
        pb = next((x for x in page if x["ref"] == ref and ref), None)
        if pb is None:
            return self._refused("That line isn't on the page.")
        org = pb["org"] or pb["section"].title()
        if len(self._page_entry_lines(page, pb)) <= 1:
            return self._refused(f"This is the only line under {org}. Switch {org} off in the outline instead.")
        used = _copy.deepcopy(self.assembled.profile_used)
        slot = self._used_slot(used, pb)
        if slot is None:
            return self._refused("That line can't be hidden.")
        bl, i = slot
        bl.pop(i)
        slots = self._bullet_slots()
        rec = {"key": pb["key"], "section": pb["section"], "org": pb["org"], "title": pb["title"],
               "text": pb["text"], "index": slots[ref][1] if ref in slots else pb["index"]}
        self.hidden_lines.append(rec)
        err = self._line_rebuild(used, lambda: self.hidden_lines.remove(rec))
        if err:
            return self._refused(err)
        return self._line_done(hidden_ref=ref)

    def _unhide(self, ref: str) -> dict:
        import copy as _copy
        from tailoring import livefit as _lf
        slots = self._bullet_slots()
        key = self._line_key(ref, slots[ref][0][slots[ref][1]]) if ref in slots else None
        rec = next((h for h in self.hidden_lines or [] if key and h.get("key") == key), None)
        if rec is None:
            return self._refused("That line is not hidden.")
        sec, org, title = rec["section"], rec["org"], rec.get("title") or ""
        used = _copy.deepcopy(self.assembled.profile_used)
        role = None
        for e in used.get(sec) or []:
            if not isinstance(e, dict) or _lf.item_key(self._entry_org(sec, e)) != _lf.item_key(org):
                continue
            roles = [e] if sec == "extracurricular" else (e.get("roles") or [e])
            role = next((r for r in roles if isinstance(r, dict)
                         and _lf.item_key(r.get("title") or "") == _lf.item_key(title)), None)
            if role is not None:
                break
        name = org or sec.title()
        if role is None:
            return self._refused(f"Show {name} on this resume first.")
        # its place: after the lines that come before it in the person's own order
        _s, _e, prole = self._ref_entry(ref)
        on = {_lf.item_key(sec, org, x) for x in role.get("bullets") or []}
        at = 0
        for x in (prole.get("bullets") or []):
            k = _lf.item_key(sec, org, x)
            if k == rec["key"]:
                break
            if k in on:
                at += 1
        role.setdefault("bullets", []).insert(at, rec["text"])
        self.hidden_lines.remove(rec)
        err = self._line_rebuild(used, lambda: self.hidden_lines.append(rec))
        if err:
            return self._refused("No room on the page for this line. Hide or shorten another line first."
                                 if "second page" in err else err)
        return self._line_done(shown_ref=ref)

    @_locked
    def move_line(self, ref: str, direction: str) -> dict:
        """POST /api/session/line_move: swap a bullet with its neighbour inside the same role or
        project. ``moved_to`` is the address the line has now, so the selection follows it."""
        import copy as _copy
        if self.assembled is None or not getattr(self.assembled, "profile_used", None):
            return self._refused("The resume isn't built yet.")
        if direction not in ("up", "down"):
            return self._refused("Move it up or down.")
        page = self._page_refs()
        pb = next((x for x in page if x["ref"] == ref and ref), None)
        if pb is None:
            return self._refused("That line isn't on the page.")
        group = self._page_entry_lines(page, pb)
        k = group.index(pb) + (-1 if direction == "up" else 1)
        if not 0 <= k < len(group):
            return self._refused("Already the first line here." if direction == "up"
                                 else "Already the last line here.")
        nb = group[k]
        slots = self._bullet_slots()
        if not nb["ref"] or nb["ref"] not in slots or ref not in slots:
            return self._refused("That line can't move.")
        used = _copy.deepcopy(self.assembled.profile_used)
        s1, s2 = self._used_slot(used, pb), self._used_slot(used, nb)
        if s1 is None or s2 is None:
            return self._refused("That line can't move.")
        s1[0][s1[1]], s2[0][s2[1]] = s2[0][s2[1]], s1[0][s1[1]]
        (bl1, i1), (bl2, i2) = slots[ref], slots[nb["ref"]]

        def swap():
            bl1[i1], bl2[i2] = bl2[i2], bl1[i1]
        swap()
        err = self._line_rebuild(used, swap)
        if err:
            return self._refused(err)
        return self._line_done(moved_to=nb["ref"])

    @staticmethod
    def _bullet_label(pb: dict) -> str:
        return f"{pb.get('org') or str(pb.get('section') or '').title()}, bullet {pb['index'] + 1}"

    def _date_slots(self):
        """Map a date field on the CV to (entry, field) so the edit-view date picker can
        update it. One namespace per dated section."""
        slots = {}
        for i, e in enumerate(self.profile.get("education", []) or []):
            if isinstance(e, dict):
                slots[f"edu-{i}"] = (e, "date")
        for gi, p in enumerate(self.profile.get("projects", []) or []):
            if isinstance(p, dict):
                slots[f"proj-{gi}"] = (p, "dates")
        for ei, e in enumerate(self.profile.get("experience", []) or []):
            if isinstance(e, dict):
                for ri, r in enumerate(e.get("roles") or [e]):
                    slots[f"exp-{ei}-{ri}"] = (r, "dates")
        for xi, it in enumerate(self.profile.get("extracurricular", []) or []):
            if isinstance(it, dict):
                slots[f"extra-{xi}"] = (it, "date")
        return slots

    @_locked
    def edit_date(self, ref: str, text: str):
        """Set a CV date from the edit-view picker: run it through the same template
        pipeline (abbreviated months + chronological validation), and if it's a real,
        valid date, clear the red placeholder flag. An impossible range is ignored."""
        from tailoring.conform import format_dates
        slots = self._date_slots()
        if ref in slots:
            entry, field = slots[ref]
            new = format_dates(str(text or ""))
            if new:                                   # empty == invalid/impossible -> keep old
                mark = self._fact_mark()
                entry[field] = new
                self._note_fact_edits(mark)           # the date they picked is theirs
                entry.pop("dates_placeholder", None)  # a real date replaces the placeholder
                self.dirty = True
                self._assemble()   # recompile so the PDF preview updates
                self._persist()
                self._note_version("edit")
        return self._state()

    def coverage_dict(self):
        c = self.assembled.coverage
        # Drop the JD's own company/role name (e.g. "Paradigm", "Principal") from the
        # coverage lists -- it's not a skill the person should "cover", so leaving it in
        # dragged the percentage down with noise. Boilerplate words are already filtered
        # upstream in keywords._STOPWORDS.
        role, company = _jd_label(self.jd)
        drop = {w.lower() for seg in (role, company) for w in re.findall(r"[A-Za-z]+", seg or "")}
        keep = lambda terms: [t for t in terms if t.lower() not in drop]
        present, missing = keep(c.present), keep(c.missing_unsupported)
        missing_sup = keep(c.missing_supported)
        total = len(present) + len(missing) + len(missing_sup)
        ratio = round(len(present) / total * 100) if total else 100
        # ``terms`` is the denominator. With no measurable terms the ratio means nothing, so
        # the Keywords bar is hidden (app.js) rather than claiming 0% or 100% of nothing.
        # Degrees, certifications and years of experience the job asks for are listed apart
        # ("Job asks for"), with no ADD and outside the percentage: they are requirements a
        # person holds or not, never a keyword to add.
        return {"ratio": ratio, "terms": total, "present": present,
                "missing": missing, "missing_supported": missing_sup,
                "requirements": keep(list(getattr(c, "requirements", None) or []))}

    def review_dict(self):
        """An honest pre-send check on the built CV: does every skill shown trace back to the
        person's own profile (no tailor-introduced claim they cannot defend), plus easy wins,
        honest gaps, and one-page fit. Deterministic, so it never changes run-to-run."""
        from tailoring.reviewer import review_resume
        return review_resume(self.profile, self.coverage_dict(), self.assembled.status,
                             fill=getattr(self.assembled, "fill_ratio", None))

    def changes_dict(self) -> dict:
        """What changed on this page against the base resume (tailoring/changes.py): bullets
        reworded, roles hidden or shown by choices, skills reordered, job terms added, what the
        fit cut and what the fact gate kept in the person's words. Deterministic."""
        from tailoring.changes import points, what_changed
        a = self.assembled
        rep = self._report()
        try:
            labels = {it["id"]: it["label"] for it in self._choice_items()}
        except Exception:  # noqa: BLE001
            labels = {}
        shown_ids = set(rep.get("shown") or [])
        hidden = [labels.get(i, i) for i in (rep.get("excluded") or {})]
        shown = [labels.get(i, i) for i, src in (rep.get("pins") or {}).items()
                 if i in shown_ids and (src or {}).get("how") in ("show", "lead")]
        ch = what_changed(self._change_base, getattr(a, "profile_used", None) or {},
                          coverage=self.coverage_dict(), hidden=hidden, shown=shown,
                          trims=getattr(a, "trims", None) or [], reverted=self._last_reverted,
                          keyword_terms=[k["term"] for k in self.keyword_actions],
                          written=self._written)
        ch["points"] = points(ch)
        return ch

    def _fill_note(self) -> str:
        """One line when the recency fill WROTE bullets to fill a short page (the person checks
        them: What changed lists each with its role), plus any role left with fewer bullets than
        its recency budget because there was no more of their material for it."""
        a = self.assembled
        parts = []
        n = len(self._written)
        if n:
            parts.append(f"I filled the rest with more of your recent work: {n} new "
                         f"bullet{'' if n == 1 else 's'} from your own material. Check "
                         f"{'it' if n == 1 else 'them'} in the summary above before you send.")
        notes = [str(x) for x in (getattr(a, "bullet_notes", None) or []) if str(x).strip()]
        if self.essentials.get("override"):
            # "Just build it": no per-role asks, only what the page did.
            notes = [x for x in notes if "Tell me more" not in x]
        parts += notes
        text = " ".join(parts)
        return self._fact("filled_page", text,
                          bullets_written_from_their_material=n or None,
                          where_to_check="the build summary above lists each new bullet" if n else None,
                          notes=notes or None)

    def _trims_note(self) -> str:
        """One line when the one-page fit cut something: nothing is cut silently."""
        n = len(getattr(self.assembled, "trims", None) or []) if self.assembled is not None else 0
        if not n:
            return ""
        if n == 1:
            text = "To fit one page I cut one item. It is in the summary above, with Put back."
        else:
            text = (f"To fit one page I cut {n} items. They are in the summary above, "
                    "each with Put back.")
        return self._fact("cut_to_fit", text, exact=["Put back"], items_cut=n,
                          where="the build summary above, each with a Put back button")

    REFINE_CHIPS = 4

    def refine_chips(self, coverage: dict | None = None) -> list:
        """Up to four "Work in X" chips: the job's terms the person's material supports but the
        page does not show yet, in the report's order. Each runs keyword_preview(term)."""
        cov = coverage if coverage is not None else self.coverage_dict()
        done = {str(a["term"]).lower() for a in self.keyword_actions}
        out = []
        for t in cov.get("missing_supported") or []:
            if str(t).lower() in done:
                continue
            out.append({"term": t, "label": f"Work in {t}"})
            if len(out) >= self.REFINE_CHIPS:
                break
        return out

    @_one_voice
    @_locked
    @_builds("put_back")
    def put_back(self, trim_id: str) -> dict:
        """Put one cut back on the page and re-run the one-page fit. When it fits (perhaps by
        cutting something else, which is then listed with its own Put back) it stays; when it
        cannot fit at all, nothing changes and the person is told why."""
        import copy as _copy
        from tailoring.assembler import restore_trim
        trim_id = str(trim_id or "").strip()
        a = self.assembled
        trim = next((t for t in (getattr(a, "trims", None) or []) if t.get("id") == trim_id), None)
        if a is None or trim is None:
            st = self._state()
            st.update({"put_back_ok": False,
                       "put_back_error": "That cut is no longer on this page. Rebuild to see the current list."})
            return st
        before_profile = _copy.deepcopy(self.profile)
        before_keep = set(self.kept_trims)
        before_ids = {t.get("id") for t in a.trims}
        if not restore_trim(self.profile, trim):
            st = self._state()
            st.update({"put_back_ok": False,
                       "put_back_error": "I could not find where that went. Add it again on the edit page."})
            return st
        self.kept_trims.add(trim_id)
        self._assemble()
        b = self.assembled
        back = bool(b and b.ok and b.compile and b.compile.pages == 1
                    and not any(t.get("id") == trim_id for t in b.trims))
        if not back:
            self.profile, self.kept_trims = before_profile, before_keep
            self._assemble()
            st = self._state()
            st.update({"put_back_ok": False,
                       "put_back_error": "That does not fit on one page, even with everything else that "
                                         "can go cut. Shorten or remove something on the edit page, then put it back."})
            return st
        self._persist()
        from tailoring.changes import public_trim
        moved = [public_trim(t) for t in b.trims if t.get("id") not in before_ids]
        def clip(text, words=10):
            w = str(text or "").split()
            return " ".join(w[:words]) + ("..." if len(w) > words else "")
        what = public_trim(trim)
        note = f"Put back: {clip(what['text'], 14)}"
        note += "" if note.endswith((".", "...")) else "."
        if moved:
            note += (" To keep one page, " + ("this" if len(moved) == 1 else f"these {len(moved)}")
                     + " went instead, and you can put "
                     + ("it" if len(moved) == 1 else "them") + " back too: "
                     + "; ".join(clip(m["text"]) for m in moved[:3]))
            note += "" if note.endswith((".", "...")) else "."
        st = self._state([note])
        st.update({"put_back_ok": True, "moved": moved})
        return st

    # ------------------------------------------------------------------ "Add this keyword"
    # One missing JD term from the coverage report becomes one reviewable edit of one bullet
    # (tailoring/keyword_action.py). The page is edited surgically and recompiled; the same
    # change is mirrored into the profile so a later rebuild keeps it; each action can be
    # undone on its own.
    def _page_profile(self) -> dict:
        return (getattr(self.assembled, "profile_used", None) or {}) if self.assembled else {}

    def keyword_preview(self, term: str) -> dict:
        from tailoring.keyword_action import preview_keyword_action
        term = " ".join(str(term or "").split())
        if self.assembled is None or not self.assembled.tex_source:
            return {"term": term, "supported": False, "ok": False,
                    "reason": "Build the resume first, then add keywords to it."}
        pv = preview_keyword_action(term, self.assembled.tex_source, self._page_profile(), self.jd,
                                    self.llm, fill_ratio=self.assembled.fill_ratio,
                                    evidence_profile=self.profile)
        if pv.ok:
            self._keyword_previews[term.lower()] = pv
        return pv.to_dict()

    @_locked
    @_builds("keyword")
    def keyword_apply(self, term: str, draft: str = "") -> dict:
        return self._keyword_apply_now(term, draft)

    def _keyword_apply_now(self, term: str, draft: str = "", inferred: bool = False) -> dict:
        """keyword_apply's work, for a caller already inside a build (the job-terms pass,
        ``_place_job_terms``, weaves an inferred term into one bullet this way)."""
        from tailoring.keyword_action import (apply_keyword_action, check_draft_for,
                                              render_interior)
        from tailoring.latex_template import LatexTemplate
        term = " ".join(str(term or "").split())
        draft = " ".join(str(draft or "").split())
        if self.assembled is None or not self.assembled.tex_source:
            return self._keyword_result(term, False, "Build the resume first, then add keywords to it.")
        pv = self._keyword_previews.get(term.lower())
        if pv is None:
            d = self.keyword_preview(term)
            pv = self._keyword_previews.get(term.lower())
            if pv is None:
                return self._keyword_result(term, False, d.get("reason") or "Nothing to add.")
        draft = draft or pv.after
        if draft != pv.after:
            problems = check_draft_for(pv, draft, self._page_profile(), self.jd, self.profile)
            if problems:
                return self._keyword_result(term, False, " ".join(problems))
        bold = bool(self._page_profile().get("bold_metrics"))
        tex_before = LatexTemplate(self.assembled.tex_source).get(pv.target_bullet).text
        res = apply_keyword_action(self.assembled.tex_source, pv.kind, pv.target_bullet, draft,
                                   pv.term, pv.before, self.workdir, self.llm, jobname=self.jobname,
                                   bold_metrics=bold)
        if not res.ok:
            return self._keyword_result(term, False, res.reason, res)
        self._mirror_keyword(pv, res.final_text)
        self._refresh_assembled(res)
        self.keyword_actions.append({
            "term": pv.term, "kind": pv.kind, "ref": pv.ref, "label": pv.label,
            "before": pv.before, "after": res.final_text, "anchor": pv.anchor,
            "tex_before": tex_before, "tex_after": render_interior(res.final_text, bold),
            **({"inferred": True} if inferred else {}),
        })
        self._keyword_previews.pop(term.lower(), None)
        self._persist()
        return self._keyword_result(term, True, "", res)

    @_locked
    @_builds("keyword_undo")
    def keyword_undo(self, term: str) -> dict:
        from tailoring.keyword_action import remove_added_bullet, restore_bullet
        term = " ".join(str(term or "").split())
        idx = next((i for i in range(len(self.keyword_actions) - 1, -1, -1)
                    if self.keyword_actions[i]["term"].lower() == term.lower()), None)
        if idx is None or self.assembled is None:
            return self._keyword_result(term, False, f"Nothing to undo for {term}.")
        act = self.keyword_actions[idx]
        if act["kind"] == "skill":
            from tailoring.linefit import remove_term
            self.profile["skills"] = remove_term(self.profile.get("skills") or {}, act["term"],
                                                 act.get("label", ""), act.get("shed") or ())
            self._unsave_added_skill(act["term"], act.get("saved") or {})
            del self.keyword_actions[idx]
            self._assemble()
            self._persist()
            out = self._keyword_result(term, True, "")
            out["undone"] = True
            return out
        if act["kind"] == "new":
            res = remove_added_bullet(self.assembled.tex_source, act["tex_after"], self.workdir,
                                      jobname=self.jobname)
        else:
            res = restore_bullet(self.assembled.tex_source, act["tex_after"], act["tex_before"],
                                 self.workdir, jobname=self.jobname)
        self._unmirror_keyword(act)
        del self.keyword_actions[idx]
        if res.ok:
            self._refresh_assembled(res)
        else:
            self._assemble()          # the page moved on; rebuild it from the restored profile
        self._persist()
        out = self._keyword_result(term, True, "", res if res.ok else None)
        out["undone"] = True
        return out

    # ADD on a job keyword. The person clicking ADD is the person saying they have the skill,
    # the same as typing it into their profile (Kofi, 2026-11-09: "it is still the same person
    # telling you i have the skill so add it"), so it is added in one click, like Teal, Jobscan
    # and Rezi: on the best-fitting Skills line, in the job's own wording, and saved as their
    # own skill so every later resume treats it as theirs.
    @_locked
    @_builds("keyword")
    def keyword_add(self, term: str) -> dict:
        """Add ``term`` to the page's Skills block and to the saved profile. The page rebuilds
        through the normal one-page fit (compile, page count, overfull check, shrink). When
        even that cannot keep it on one page, the page stays as it was, the skill stays saved,
        and the person is told in one line."""
        import copy as _copy
        from tailoring.linefit import place_term
        from tailoring.keywords import is_requirement
        term = " ".join(str(term or "").split())[:80]
        if not term:
            return self._keyword_result(term, False, "No keyword given.")
        if self.assembled is None or not self.assembled.tex_source:
            return self._keyword_result(term, False, "Build the resume first, then add keywords to it.")
        if is_requirement(term):
            # A degree, certification or years of experience is something the job requires a
            # person to hold, not a skill: never added to Skills, never saved as a skill.
            return self._keyword_result(
                term, False, f"{term} is something the job requires, not a skill, so it is not "
                             "added to your Skills. If you hold it, add it to Education or "
                             "Certifications on the edit page.")
        saved = self._save_added_skill(term)
        before = _copy.deepcopy(self.profile)
        width_fn, avail = self._skill_widths()
        # A skill the person ADDed earlier is never pushed off the page by the next one: Kofi
        # ADDed Azure Data Factory three times because each new ADD shed the last (2026-11-10).
        pl = place_term(self.profile.get("skills") or {}, term, width_fn=width_fn, avail=avail,
                        jd_text=self.jd, keep=self._skill_keep(), weak=self._skill_inferred)
        if pl.already and self._term_on_page(term):
            self._persist()
            return self._keyword_result(term, True, "")
        if not self._planned_rebuild(lambda: self.profile.__setitem__("skills", pl.skills),
                                     [term], before):
            self._persist()
            return self._keyword_result(
                term, False, f"No room on the page for {term}. It is saved to your profile.")
        # Terms the line gave up to stay one line remain the person's own skills.
        self._save_left_off(pl.shed)
        self.keyword_actions.append({"term": term, "kind": "skill", "label": pl.label,
                                     "before": "", "after": term, "shed": list(pl.shed),
                                     "saved": saved})
        self._persist()
        return self._keyword_result(term, True, "")

    # The chat's tick list (2026-12-21, Kofi: "select the ones you have used before ... they
    # just select and we apply"): every ticked skill in ONE rebuild, the same rules as one ADD.
    TICK_MAX = 12

    @_locked
    @_builds("keyword")
    def keyword_add_many(self, terms: list, declined: list | None = None) -> dict:
        """Add every term in ``terms`` to Skills and the saved profile, then rebuild the page once.
        ``declined``: the list's terms left unticked; they are not asked again. When the page
        cannot take them all at once, each is added on its own (``keyword_add``), so the ones that
        fit still go on. Returns the session state with ``added`` (the terms now on the page) and
        ``failed`` [{term, reason}]."""
        import copy as _copy
        from tailoring.linefit import place_term
        from tailoring.keywords import is_requirement
        seen, picked = set(), []
        for t in terms or []:
            t = " ".join(str(t or "").split())[:80]
            if t and t.lower() not in seen:
                seen.add(t.lower())
                picked.append(t)
        picked = picked[: self.TICK_MAX]
        e = self.essentials
        not_picked = [" ".join(str(t or "").split())[:80] for t in declined or []]
        not_picked = [t for t in not_picked if t and t.lower() not in seen]
        if not_picked:
            # unticked = "not this one": not asked again (the line question, the bubble)
            low = {str(x).lower() for x in e.get("skills_declined") or []}
            e["skills_declined"] = list(e.get("skills_declined") or []) + [t for t in not_picked
                                                                           if t.lower() not in low]
        a = dict(self.asks or {})
        if a:
            a["declined"] = list(dict.fromkeys(list(a.get("declined") or []) + not_picked))
            a["skills_done"] = True       # the list is answered, in every place it shows
            self.asks = a
        failed = [{"term": t, "reason": f"{t} is something the job requires, not a skill. If you "
                                         "hold it, add it to Education or Certifications."}
                  for t in picked if is_requirement(t)]
        picked = [t for t in picked if not is_requirement(t)]
        if self.assembled is None or not self.assembled.tex_source:
            out = self._keyword_result(", ".join(picked), False,
                                       "Build the resume first, then add skills to it.")
            out.update({"added": [], "failed": failed})
            return out
        if not picked:
            self._persist()
            out = self._keyword_result("", not failed, "")
            out.update({"added": [], "failed": failed})
            return out
        saved = {t: self._save_added_skill(t) for t in picked}
        before = _copy.deepcopy(self.profile)
        width_fn, avail = self._skill_widths()
        skills = self.profile.get("skills") or {}
        keep = list(self._skill_keep())
        places = []
        for t in picked:
            pl = place_term(skills, t, width_fn=width_fn, avail=avail, jd_text=self.jd, keep=keep,
                            weak=self._skill_inferred)
            skills = pl.skills
            keep.append(t)               # a later tick never sheds an earlier one
            places.append((t, pl))
        show = [t for t, pl in places if not (pl.already and self._term_on_page(t))]
        ok_all = (not show) or self._planned_rebuild(
            lambda: self.profile.__setitem__("skills", skills), show, before)
        if ok_all:
            self._save_left_off(x for _t, pl in places for x in pl.shed if x.lower() not in seen)
            for t, pl in places:
                if t in show:
                    self.keyword_actions.append({"term": t, "kind": "skill", "label": pl.label,
                                                 "before": "", "after": t, "shed": list(pl.shed),
                                                 "saved": saved[t]})
        else:
            # Not all at once: one at a time, so every one that fits still goes on.
            for t in show:
                r = self.keyword_add(t)
                if not r.get("ok"):
                    failed.append({"term": t, "reason": str(r.get("reason") or "")})
                elif self.keyword_actions and self.keyword_actions[-1].get("term") == t:
                    self.keyword_actions[-1]["saved"] = saved[t]    # its undo takes back the save
        self._persist()
        on = {str(x.get("term") or "").lower() for x in self.keyword_actions or []}
        added = [t for t in picked if t.lower() in on or (t not in show)]
        out = self._keyword_result(", ".join(added), bool(added), "")
        out.update({"added": added, "failed": failed})
        return out

    # -- the job's terms on the page (2026-11-11) --------------------------------------- #
    # Tailoring means the job's own words go on the page wherever the person's material backs
    # them (CLAUDE.md section 8). Kofi's Google page had 3 of 18 job terms, and the chat asked him
    # "if you've really used statistical analysis, tell me which and where", over an MBA in
    # Business Analytics. Now: a term the material says (missing_supported) or clearly implies
    # (tailoring/inferred_support.py, model judgment with a verbatim-evidence check, never a
    # named tool) goes on in the job's wording, in Skills and woven into one bullet where it
    # truly fits. The rest are the person's to claim: ADD chips in the chat.
    WEAVE_TERMS = 2

    def _job_key(self) -> str:
        import hashlib
        return hashlib.sha1(str(self.jd or "").encode("utf-8")).hexdigest()[:12]

    def _unsupported_terms(self, cov: dict | None = None) -> list[str]:
        """The job's terms still off the page that only the person can claim (ADD chips)."""
        from tailoring.keywords import is_requirement
        cov = cov if cov is not None else self.coverage_dict()
        done = {str(a.get("term") or "").lower() for a in self.keyword_actions}
        return [str(t) for t in (cov.get("missing") or []) + (cov.get("missing_supported") or [])
                if str(t).strip() and not is_requirement(t) and str(t).lower() not in done]

    # -- the term map (Kofi, 2026-11-11: "the bullets must use the keywords to demonstrate the
    # qualification") ------------------------------------------------------------------ #
    TERMS_PER_ROLE_ASSIGN = 2          # a term is shown in at most this many roles

    def _jd_terms(self) -> list[str]:
        """The job's terms, most central first (the model's read of the ad, cached per ad)."""
        from tailoring.keywords import is_requirement, skill_terms
        try:
            terms = list(self.llm.extract_jd_skills(self.jd)) if self.llm is not None else []
        except Exception:      # noqa: BLE001
            terms = []
        terms = terms or skill_terms(self.jd or "")
        role, company = _jd_label(self.jd)
        drop = {w.lower() for seg in (role, company) for w in re.findall(r"[A-Za-z]+", seg or "")}
        return [t for t in dict.fromkeys(str(x) for x in terms)
                if t.strip() and not is_requirement(t) and t.lower() not in drop]

    def _role_texts(self) -> list[tuple[str, str, str]]:
        """(key "employer, title" lower case, label, everything the person said in that role)."""
        out = []
        for e in (self.profile or {}).get("experience") or []:
            if not isinstance(e, dict):
                continue
            org = str(e.get("org") or e.get("company") or "").strip()
            for r in (e["roles"] if isinstance(e.get("roles"), list) and e["roles"] else [e]):
                if not isinstance(r, dict):
                    continue
                title = str(r.get("title") or "").strip()
                text = " ".join([title] + [str(b.get("text") if isinstance(b, dict) else b)
                                           for b in r.get("bullets") or []])
                out.append((f"{org.lower()}, {title.lower()}", f"{title} at {org}".strip(), text))
        return out

    def _infer_terms(self, force: bool = False) -> list[dict]:
        """The job's terms the person's material clearly implies though it never says them
        (tailoring/inferred_support.py), each with its verbatim evidence and the roles where the
        person did that work; once per job, kept in ``inferred_terms``."""
        from tailoring import inferred_support as _IS
        from tailoring.keywords import profile_text, term_backed, with_stated_skills
        key = self._job_key()
        have = [i for i in self.inferred_terms or [] if i.get("job") == key]
        if have and not force:
            return have
        material = with_stated_skills(self.profile, self.essentials)
        text = profile_text(material)
        ask, _tools = _IS.candidates([t for t in self._jd_terms() if not term_backed(t, text, self.jd)])
        got: list = []
        if ask and self.llm is not None and callable(getattr(self.llm, "infer_term_support", None)):
            _activity.step("terms", "Reading the job's terms", "against your own material")
            labels = [lab for _k, lab, _t in self._role_texts()]
            try:
                got = _IS.vet(self.llm.infer_term_support(self.jd, ask, material, roles=labels),
                              ask, material, roles=labels)
            except Exception as exc:      # noqa: BLE001 - no inference: the literal terms still count
                _log.warning("job terms: inference failed: %s", exc)
                got = []
        keep = [i for i in self.inferred_terms or [] if i.get("job") != key]
        self.inferred_terms = keep + [dict(i, job=key) for i in got]
        return [dict(i, job=key) for i in got]

    def _role_terms(self) -> dict:
        """The term map: {"employer, title" lower case: [job terms]} for the plan writer, the
        job's most central terms first. A term goes to the roles whose own words show it, or to
        the roles the inference named for it (its evidence), at most TERMS_PER_ROLE_ASSIGN."""
        from tailoring.inferred_support import is_named_tool
        from tailoring.keywords import term_backed
        if not str(self.jd or "").strip():
            return {}
        roles = self._role_texts()
        inferred = {str(i.get("term") or "").lower(): i for i in self.inferred_terms or []
                    if i.get("job") == self._job_key()}
        out: dict = {}
        for t in self._jd_terms():
            hit = [k for k, _lab, text in roles if term_backed(t, text, self.jd)]
            inf = inferred.get(t.lower())
            if not hit and inf:
                labs = {str(x).lower() for x in inf.get("roles") or []}
                hit = [k for k, lab, _text in roles if lab.lower() in labs]
            if not hit:
                continue
            # A named tool is shown where the person named it; a method in its newest role(s).
            for k in hit[: (1 if is_named_tool(t) else self.TERMS_PER_ROLE_ASSIGN)]:
                out.setdefault(k, []).append(t)
        return out

    def _terms_into_skills(self, terms: list) -> list:
        """Put ``terms`` on the page's Skills lines in the job's wording, sized by the measured
        line width; returns what the lines gave up (the person's own skills, kept saved)."""
        from tailoring.linefit import place_term
        width_fn, avail = self._skill_widths()
        skills = dict(self.profile.get("skills") or {})
        shed: list = []
        for t in terms:
            pl = place_term(skills, t, width_fn=width_fn, avail=avail, jd_text=self.jd,
                            keep=self._skill_keep())
            skills = pl.skills
            shed += [x for x in pl.shed if x not in shed]
        self.profile["skills"] = skills
        si = self.essentials.setdefault("skills_input", [])
        for t in shed:
            if t.lower() not in {str(x).lower() for x in si}:
                si.append(t)
        return shed

    def _supported_terms(self) -> list[str]:
        """The job's terms the person's material backs, said or clearly implied, most central first."""
        from tailoring.keywords import profile_text, term_backed, with_stated_skills
        text = profile_text(with_stated_skills(self.profile, self.essentials))
        inferred = {str(i.get("term") or "").lower() for i in self.inferred_terms or []
                    if i.get("job") == self._job_key()}
        return [t for t in self._jd_terms() if t.lower() in inferred or term_backed(t, text, self.jd)]

    def _prepare_terms(self) -> list[str]:
        """Before a planned build: infer, then put every supported term the page's Skills do not
        list yet on them. Returns the supported terms. The plan then sizes the bullets around
        the Skills block, so a term never costs a bullet."""
        self._infer_terms()
        sup = self._supported_terms()
        skills_text = " ".join(str(v) for v in (self.profile.get("skills") or {}).values())
        from tailoring.keywords import term_present
        self._terms_into_skills([t for t in sup if not term_present(t, skills_text)][:8])
        return sup

    def _terms_before_build(self) -> None:
        """A first build plans its page around the job's terms from the start (one plan, no
        second build after it): infer, put the supported terms in Skills, and mark this job's
        terms pass done (agent flag on)."""
        if not self._agent_on() or self.essentials.get("unattended"):
            return
        try:
            self._prepare_terms()
        except Exception as exc:      # noqa: BLE001 - the build goes ahead without the map
            _log.warning("job terms: before the build: %s", exc)
            return
        self._terms_placed_for = self._job_key()
        self._terms_result = {"first_build": True}

    def _terms_after_build(self) -> None:
        if not (self._terms_result or {}).get("first_build") or self.assembled is None:
            return
        try:
            cov = self.coverage_dict()
            rep = self.term_report()
        except Exception:      # noqa: BLE001
            return
        key = self._job_key()
        self._terms_result = {
            "before": None, "after": cov.get("ratio"), "added": list(cov.get("present") or []),
            "inferred": [{"term": i["term"], "evidence": i.get("evidence") or ""}
                         for i in self.inferred_terms or [] if i.get("job") == key],
            "in_bullets": list(rep.get("in_bullets") or [])}

    def term_report(self) -> dict:
        """The job's terms by where the page shows them: in a bullet (the work demonstrated),
        only in Skills, or not at all (the person's to claim: ADD chips)."""
        from tailoring.keywords import term_backed
        a = self.assembled
        if a is None:
            return {}
        used = getattr(a, "profile_used", None) or {}
        bullets = " ".join(str(b) for e in used.get("experience") or [] if isinstance(e, dict)
                           for r in (e.get("roles") or [e]) if isinstance(r, dict)
                           for b in r.get("bullets") or [])
        bullets += " " + " ".join(str(b) for p in used.get("projects") or [] if isinstance(p, dict)
                                  for b in p.get("bullets") or [])
        cov = self.coverage_dict()
        present = list(cov.get("present") or [])
        in_bullets = [t for t in present if term_backed(t, bullets, self.jd)]
        return {"in_bullets": in_bullets,
                "skills_only": [t for t in present if t not in in_bullets],
                "unsupported": self._unsupported_terms(cov)}

    @_builds("keywords")
    def _place_job_terms(self, force: bool = False) -> dict:
        """The job's supported terms on the page through the plan (the term map), once per job:
        the bullets of the roles that back each term are written to show it, Skills list the
        rest, all inside one planned page. Kept only when the page is no worse; else the page as
        it was takes the terms on its Skills lines only. Returns {"before", "after" (keyword %),
        "added": [terms newly on the page], "inferred": [{"term", "evidence"}], "in_bullets":
        [terms a bullet shows]}; {} with no page."""
        import copy as _copy
        a = self.assembled
        if a is None or not a.ok or not getattr(a, "tex_source", None):
            return {}
        key = self._job_key()
        if self._terms_placed_for == key and not force:
            return dict(self._terms_result or {})
        self._terms_placed_for = key
        cov = self.coverage_dict()
        before = cov.get("ratio")
        before_present = {str(t).lower() for t in cov.get("present") or []}
        before_bullets = set((self.term_report() or {}).get("in_bullets") or [])
        # An older session's first rebuild selects its Skills block for this job again
        # (_refresh_for_job); that happens first, so the terms placed now are not thrown away by
        # it (Kofi's Google chat: both terms placed, then gone with the old block, 2026-11-11).
        self._refresh_for_job()
        files = {}
        for ext in (".pdf", ".tex"):
            f = self.workdir / f"{self.jobname}{ext}"
            try:
                files[f] = f.read_bytes()
            except OSError:
                pass
        snapshot = (self.assembled, _copy.deepcopy(self.profile), list(self.inferred_terms or []),
                    _copy.deepcopy(self.essentials.get("skills_input") or []), list(self._written),
                    self._pdf_v, _copy.deepcopy(self.essentials.get("skills_left_off") or []))
        shape0 = self._page_shape()

        def roll_back():
            (self.assembled, self.profile, self.inferred_terms, si, self._written,
             self._pdf_v, left_off) = snapshot
            self.essentials["skills_input"] = si
            self.essentials["skills_left_off"] = left_off
            for f, data in files.items():
                try:
                    f.write_bytes(data)
                except OSError:
                    pass

        sup = self._prepare_terms()
        inferred = [i for i in self.inferred_terms or [] if i.get("job") == key]
        evidence = {str(i["term"]).lower(): i.get("evidence") or "" for i in inferred}
        result = {"before": before, "after": before, "added": [], "inferred": [], "in_bullets": []}
        if not sup:
            roll_back()
            self._terms_result = result
            self._persist()
            return result
        whole_skills = _copy.deepcopy(self.profile.get("skills") or {})
        inferred_now = list(self.inferred_terms or [])
        _activity.step("terms", "Writing the job's terms into your bullets", ", ".join(sup[:4]))
        # The planned build (the plan writer with the term map, the recency staircase, every
        # line to the edge): the same path as a full build, never a patch after it.
        try:
            self._assemble(fit_lines=True)
            kept = self._page_kept(shape0)
        except Exception as exc:      # noqa: BLE001 - the page stays as it was
            _log.warning("job terms: planned build failed: %s", exc)
            kept = False
        if not kept:
            # The planned page came out worse than the one it replaces (a bullet lost, a stub
            # line, emptier): back to that page exactly, and only its Skills lines take the terms.
            _log.warning("job terms: planned page not kept")
            roll_back()
            new = [t for t in sup if t.lower() not in before_present]
            on = self._skills_only_page(new, shape0) if new else []
            if not on:
                roll_back()
                self._terms_result = result
                self._persist()
                return result
            self.profile["skills"] = whole_skills
            self.inferred_terms = inferred_now
        cov2 = self.coverage_dict()
        rep = self.term_report()
        on = [t for t in cov2.get("present") or [] if str(t).lower() not in before_present]
        result.update({"after": cov2.get("ratio"), "added": on,
                       "inferred": [{"term": t, "evidence": evidence[t.lower()]}
                                    for t in cov2.get("present") or [] if t.lower() in evidence],
                       "in_bullets": list(rep.get("in_bullets") or []),
                       "new_in_bullets": [t for t in rep.get("in_bullets") or []
                                          if t not in before_bullets]})
        self._terms_result = result
        self._persist()
        return result

    def _planned_rebuild(self, change, terms: list, profile_before: dict) -> bool:
        """Apply ``change`` (a Skills edit) and rebuild through the plan (the term map, the
        staircase, every line to the edge), keeping the page only when it is no worse than the
        one it replaces and ``terms`` show; else the page as it was takes ``terms`` on its Skills
        lines only; else everything is as it was. A keyword never costs a bullet (Kofi,
        2026-11-11). True when ``terms`` are on the page."""
        import copy as _copy
        files = {}
        for ext in (".pdf", ".tex"):
            f = self.workdir / f"{self.jobname}{ext}"
            try:
                files[f] = f.read_bytes()
            except OSError:
                pass
        snap = (self.assembled, list(self._written), self._pdf_v)
        shape0 = self._page_shape()

        def back():
            self.assembled, self._written, self._pdf_v = snap
            self.profile = _copy.deepcopy(profile_before)
            for f, data in files.items():
                try:
                    f.write_bytes(data)
                except OSError:
                    pass

        change()
        changed = _copy.deepcopy(self.profile)
        planned = self.llm is not None and callable(getattr(self.llm, "write_experience", None))
        try:
            self._assemble(fit_lines=planned)
            ok = self._page_kept(shape0) and all(self._term_on_page(t) for t in terms)
        except Exception as exc:      # noqa: BLE001
            _log.warning("planned rebuild failed: %s", exc)
            ok = False
        if ok:
            # The line the term went on ends at the right edge again (an inferred skill makes
            # room, never a wrap).
            self._edge_skills_on_page(protect=terms)
            return True
        back()
        if self._skills_only_page(list(terms), shape0):
            self.profile["skills"] = changed.get("skills") or self.profile.get("skills")
            return True
        back()
        return False

    def _skills_only_page(self, terms: list, before: dict) -> list:
        """The page as it is, with ``terms`` on its Skills lines and nothing else changed: the
        same roles, bullets and lines, rendered and compiled again. Kept when it is one page, no
        worse (``_page_kept``) and the terms show; returns the terms on the page, [] otherwise
        (the caller rolls back)."""
        import copy as _copy
        from tailoring.assembler import _rendered_cv_text, extract_preamble, render_cv
        from tailoring.compiler import compile_tex
        from tailoring.keywords import build_coverage_report
        from tailoring.linefit import place_term
        a = self.assembled
        if a is None:
            return []
        used = _copy.deepcopy(getattr(a, "profile_used", None) or {})
        width_fn, avail = self._skill_widths()
        sk = dict(used.get("skills") or {})
        for t in terms:
            sk = place_term(sk, t, width_fn=width_fn, avail=avail, jd_text=self.jd,
                            keep=self._skill_keep() + list(terms), weak=self._skill_inferred).skills
        used["skills"] = sk
        pre = extract_preamble(self.template)
        try:
            r = compile_tex(render_cv(pre, used, self.sections, probe=True, headings=self.headings),
                            self.workdir, jobname=self.jobname)
        except Exception:      # noqa: BLE001
            return []
        base_over = getattr(getattr(a, "compile", None), "overfull_count", 0) or 0
        if not (r and r.ok and r.pages == 1 and (r.overfull_count or 0) <= base_over):
            return []
        orig = a
        a = _copy.copy(orig)                 # the page as it was stays whole for a roll back
        a.profile_used = used
        a.tex_source = render_cv(pre, used, self.sections, headings=self.headings)
        a.compile = r
        a.pdf_path = r.pdf_path
        a.fill_ratio = r.fill_ratio
        a.coverage = build_coverage_report(self.jd, _rendered_cv_text(used, self.sections), used,
                                           terms=list(a.coverage.all_terms))
        self.assembled = a
        self._pdf_v += 1
        on = [t for t in terms if self._term_on_page(t)] if self._page_kept(before) else []
        if not on:
            self.assembled = orig
        else:
            self._edge_skills_on_page(protect=terms)
        return on

    def _edge_skills_on_page(self, protect=()) -> bool:
        """(Kofi, 2026-12-23) Run every Skills line of the page as it is to the right edge
        (tailoring/linefit.fit_skill_edges, measured on the compiled page): after a skill the
        person added, its line takes the term that lands it, or the weakest inferred skill makes
        room, never a wrap. Nothing else on the page changes (a one-line Skills line adds no
        height). ``protect``: the terms just added, which never come off. True when the page
        changed."""
        import copy as _copy
        from tailoring import linefit as _lf
        from tailoring.assembler import _rendered_cv_text, extract_preamble, render_cv
        from tailoring.compiler import compile_tex
        from tailoring.keywords import build_coverage_report
        a = self.assembled
        comp = getattr(a, "compile", None) if a is not None else None
        if a is None or comp is None or not a.ok or not getattr(a, "pdf_path", None):
            return False
        used = _copy.deepcopy(getattr(a, "profile_used", None) or {})
        if not isinstance(used.get("skills"), dict):
            return False
        try:
            rep = _lf.measure(a.pdf_path, used)
        except Exception:      # noqa: BLE001 - an unreadable page is left as it is
            return False
        if all(i.ok() for i in rep.skills):
            return False
        pre = extract_preamble(self.template)
        base_over = getattr(comp, "overfull_count", 0) or 0

        def clean(r):
            return bool(r and r.ok and r.pages == 1 and (r.overfull_count or 0) <= base_over)
        topics = {_lf._tkey(t) for t in self._skill_topics}
        try:
            pool = [t for t in self._skill_pool() if _lf._tkey(t) not in topics]
            used2, r, rep2, gone = _lf.fit_skill_edges(
                used, comp,
                render=lambda p: render_cv(pre, p, self.sections, probe=True, headings=self.headings),
                compile_fn=lambda tex, name: compile_tex(tex, self.workdir, jobname=name),
                is_clean=clean, pool=pool, inferred=self._skill_inferred, jd_text=self.jd,
                keep=list(self._skill_keep()) + list(protect or ()), stated=self._skill_stated(),
                jobname=self.jobname)
            if r is comp:
                return False
            # the file the app serves is the real jobname
            r = compile_tex(render_cv(pre, used2, self.sections, probe=True, headings=self.headings),
                            self.workdir, jobname=self.jobname)
        except Exception as exc:      # noqa: BLE001 - the page stays as it was
            _log.warning("skills edge refit failed: %s", exc)
            return False
        if not clean(r):
            return False
        b = _copy.copy(a)
        b.profile_used = used2
        b.tex_source = render_cv(pre, used2, self.sections, headings=self.headings)
        b.compile, b.pdf_path, b.fill_ratio = r, r.pdf_path, r.fill_ratio
        cov = getattr(a, "coverage", None)
        b.coverage = build_coverage_report(self.jd, _rendered_cv_text(used2, self.sections), used2,
                                           terms=list(cov.all_terms) if cov is not None else None)
        if getattr(a, "line_fit", None) is not None and rep2.items:
            b.line_fit = rep2.as_dict()
            b.line_gaps = _lf.FitOutcome(profile=used2, result=r, before=rep2, after=rep2).gaps()
        self.assembled = b
        self.profile["skills"] = _copy.deepcopy(used2["skills"])
        self._save_left_off(gone)
        self._pdf_v += 1
        return True

    def _page_text(self) -> str:
        from tailoring.assembler import _rendered_cv_text
        a = self.assembled
        return " ".join(_rendered_cv_text(getattr(a, "profile_used", None) or {}, self.sections).lower().split()) \
            if a is not None else ""

    def _page_shape(self) -> dict:
        """The page's measured shape: bullets per role in page order, the fill, one page."""
        a = self.assembled
        if a is None:
            return {}
        used = getattr(a, "profile_used", None) or {}
        counts = []
        for e in used.get("experience") or []:
            if not isinstance(e, dict):
                continue
            for r in (e["roles"] if isinstance(e.get("roles"), list) and e["roles"] else [e]):
                if isinstance(r, dict) and r.get("bullets"):
                    counts.append(len(r["bullets"]))
        short = None
        try:
            from tailoring import linefit as _lf
            if getattr(a, "pdf_path", None) and Path(a.pdf_path).exists():
                short = len(_lf.measure(a.pdf_path, used).short_bullets)
        except Exception:      # noqa: BLE001 - an unmeasured page is judged on the rest
            short = None
        return {"counts": counts, "fill": float(getattr(a, "fill_ratio", None) or 0.0),
                "short": short,
                "one_page": bool(a.ok and a.compile is not None and a.compile.pages == 1),
                "strict": bool(counts) and all(y < x for x, y in zip(counts, counts[1:]))
                and counts[-1] >= 2}

    def _page_kept(self, before: dict) -> bool:
        """Is the new page at least as good as ``before``: one page, no fewer bullets, the
        staircase still strict when it was, and no emptier (a hair of rounding aside)?"""
        now = self._page_shape()
        if not now.get("one_page"):
            return False
        if not before:
            return True
        if sum(now["counts"]) < sum(before.get("counts") or []):
            return False
        if before.get("strict") and not now["strict"]:
            return False
        # No new bullet that stops short of the edge or spills a stub line ("drivers.").
        if before.get("short") is not None and now.get("short") is not None \
                and now["short"] > before["short"]:
            return False
        return now["fill"] >= before.get("fill", 0.0) - 0.005

    def _term_on_page(self, term: str) -> bool:
        from tailoring.assembler import _rendered_cv_text
        from tailoring.keywords import term_present
        a = self.assembled
        if a is None:
            return False
        return term_present(term, _rendered_cv_text(a.profile_used or {}, self.sections))

    def _skill_widths(self):
        """The Skills line width test calibrated to the real page (tailoring/linefit.py), or
        the template estimate when the page cannot be read."""
        from tailoring import linefit as _lf
        try:
            rep = _lf.measure(getattr(self.assembled, "pdf_path", None),
                              getattr(self.assembled, "profile_used", None) or {})
            if rep.items and rep.width:
                k = _lf.calibrate(rep)
                return (lambda lab, terms: k * _lf.estimate_width(lab, terms)), rep.width - 1.5
        except Exception:      # noqa: BLE001 - the estimate is good enough to place a term
            pass
        return _lf.estimate_width, None

    def _save_added_skill(self, term: str) -> dict:
        """Save an ADDed keyword as the person's own skill: their stated skills (which every
        build reads) with its provenance, and the brain with source "you". Returns what was
        new, so an undo takes back only that."""
        e = self.essentials
        low = term.lower()
        out = {"input": False, "fact": False}
        si = e.setdefault("skills_input", [])
        if low not in {str(x).lower() for x in si}:
            si.append(term)
            out["input"] = True
        src = e.setdefault("skills_from_jobs", [])
        if low not in {str(x).lower() for x in src}:
            src.append(term)
        for k in ("skills_declined", "skills_pending"):
            if e.get(k):
                e[k] = [x for x in e[k] if str(x).lower() != low]
        st = self._brain()
        if st is not None:
            try:
                from applicant import facts as _F
                from applicant.store import ACTIVE
                subject = f"skill:{low}"
                if not any(r["status"] == ACTIVE for r in st.current("skill", subject, "")):
                    _F.put(st, "skill", term, source="you", subject=subject,
                           source_ref="job_keywords",
                           question=f"Added {term} from a job's keywords")
                    out["fact"] = True
            except Exception:      # noqa: BLE001 - stated skills still carry it
                pass
        return out

    def _unsave_added_skill(self, term: str, saved: dict) -> None:
        e = self.essentials
        low = term.lower()
        if saved.get("input"):
            e["skills_input"] = [x for x in (e.get("skills_input") or []) if str(x).lower() != low]
            e["skills_from_jobs"] = [x for x in (e.get("skills_from_jobs") or [])
                                     if str(x).lower() != low]
        if saved.get("fact"):
            st = self._brain()
            if st is not None:
                try:
                    st.forget("skill", f"skill:{low}")
                except Exception:      # noqa: BLE001
                    pass

    def _keyword_result(self, term: str, ok: bool, reason: str, res=None) -> dict:
        st = self._state()
        st.update({"ok": ok, "term": term, "reason": reason,
                   "page_check": res.page_check() if res is not None else None,
                   "diff": (res.diff if res is not None and ok else "")})
        return st

    def _keyword_slots(self, label: str, text: str) -> list[dict]:
        """The matching bullet slot in BOTH the durable profile and the page profile."""
        from tailoring.keyword_action import profile_slots, _norm
        out = []
        for prof in (self.profile, self._page_profile()):
            for s in profile_slots(prof):
                if _norm(s["label"]) == _norm(label) and _norm(s["text"]) == _norm(text):
                    out.append(s)
                    break
        return out

    def _mirror_keyword(self, pv, text: str) -> None:
        if pv.kind == "new":
            for s in self._keyword_slots(pv.label, pv.anchor):
                s["bullets"].insert(s["index"] + 1, text)
        else:
            for s in self._keyword_slots(pv.label, pv.before):
                s["bullets"][s["index"]] = text

    def _unmirror_keyword(self, act: dict) -> None:
        for s in self._keyword_slots(act["label"], act["after"]):
            if act["kind"] == "new":
                del s["bullets"][s["index"]]
            else:
                s["bullets"][s["index"]] = act["before"]

    def _refresh_assembled(self, res) -> None:
        """Make the session's build describe the page after a surgical change."""
        from tailoring.assembler import TARGET_FILL, _rendered_cv_text
        from tailoring.keywords import build_coverage_report
        a = self.assembled
        a.tex_source = res.tex_source
        a.compile = res.compile
        a.pdf_path = res.compile.pdf_path if res.compile else a.pdf_path
        a.fill_ratio = res.fill_ratio
        a.ok = True
        a.status = "underfull" if (a.fill_ratio is not None and a.fill_ratio < TARGET_FILL) else "clean"
        a.coverage = build_coverage_report(self.jd, _rendered_cv_text(a.profile_used, self.sections),
                                           a.profile_used, terms=list(a.coverage.all_terms))
        self._pdf_v += 1

    # ------------------------------------------------------------------ accept + memory
    # ------------------------------------------------------------------ drafting
    def _drafting_profile(self) -> dict:
        """The best profile to draft prose from: the CV built this session if it has
        real content, else the saved profile, else the intake essentials."""
        built = self.profile if (self.profile and (self.profile.get("experience") or
                (self.profile.get("identity") or {}).get("name"))) else None
        return built or self.saved_profile or self.essentials

    def cover_letter(self, tone: str = "professional") -> dict:
        """Draft a cover letter for this JD from the person's profile (they review it)."""
        from drafting import cover_letter as _cover_letter
        out = _cover_letter(self.jd, self._drafting_profile(), self.llm,
                            role=self.role or "", company=self.company or "",
                            tone=tone or "professional")
        self.last_cover_letter = out.get("cover_letter", "")
        return out

    def screening_answers(self, questions: list[str]) -> dict:
        """Draft answers to a form's free-text screening questions from the profile."""
        from drafting import screening_answers as _screening_answers
        out = _screening_answers(self.jd, self._drafting_profile(), self.llm, questions)
        self.last_screening = out.get("answers", [])
        return out

    _APPLY_URL_RE = re.compile(r"https?://[^\s<>\"')\]]+", re.I)

    def apply_target(self) -> dict:
        """Where the review footer's Apply sends this resume: the posting's link when the chat
        came from a job (start_job), else the first link in the pasted description. ``need_url``
        when neither is known, so Apply asks once in the chat for the application link."""
        sj = self.source_job or {}
        url = str(sj.get("url") or "").strip()
        src = "job" if url else ""
        if not url:
            m = self._APPLY_URL_RE.search(self.jd or "")
            if m:
                url, src = m.group(0).rstrip(".,;:"), "pasted"
        return {"url": url, "from": src, "need_url": not url}

    @_locked
    def accept(self):
        # Idempotent: once this session has produced a record, a second accept() (a
        # double-click, or a client retry on a slow first response) must return the SAME
        # record, not assemble again and add a duplicate row to the application queue.
        # A page changed since that save (the chat filled it, put the job's terms on it, swapped a
        # project) is saved again into the SAME record, so Resumes holds what the page shows.
        resave = None
        if getattr(self, "stage", None) == "done" and getattr(self, "_last_record_id", None):
            job = f"cv-{self._last_record_id}"
            try:
                exists = self.records.get(self._last_record_id) is not None
            except Exception:      # noqa: BLE001
                exists = False
            if not exists or self._saved_v == self._pdf_v:
                return {"ok": True, "record_id": self._last_record_id,
                        "coverage": self.coverage_dict().get("ratio"),
                        "pdf": f"/api/cv.pdf?job={job}"}
            resave = self._last_record_id
        # A finished/exported CV must never contain an invented project presented
        # as real: block while any flagged placeholder project remains.
        flagged = self._suggested_projects()
        if flagged:
            noun = "a suggested placeholder project" if len(flagged) == 1 else \
                   f"{len(flagged)} suggested placeholder projects"
            return {"ok": False, "blocked": True, "flagged_projects": flagged,
                    "reason": (f"This resume still has {noun} ({', '.join(flagged)}). Replace it with "
                               "a real project, build one with the tips above, or remove it before "
                               "saving, a finished resume must not present an invented project as real.")}
        if getattr(self, "dirty", False) or self.assembled is None:
            self._assemble()
        # Never export a CV that didn't compile to a clean one page (§8 rollback / §9: never
        # ship an output that failed the checks). assemble_cv sets ok=False / status="overflow"
        # when even the shrink floor can't fit one page, hold it for review rather than
        # queueing a two-page or broken PDF (this also stops the autopilot queueing one).
        if not (self.assembled and self.assembled.ok):
            return {"ok": False, "blocked": True,
                    "reason": ("This resume didn't compile to a clean one page, so I've held it "
                               "for your review instead of saving a two-page or broken PDF. "
                               "Trim a little content and rebuild.")}
        cov_detail = self.coverage_dict()
        cov = cov_detail["ratio"]
        title = self._roles()[0][2].get("title", self.role) if self._roles() else self.role
        cover = (self.last_cover_letter or "").strip()
        # The application PACKAGE: everything the review screen needs to show this
        # finished application later, persisted on the record's data bag.
        data = {
            "jd_text": self.jd,
            "coverage": cov_detail,
            "cover_letter": cover,
            "screening": self.last_screening or [],
            "status": "ready",
            "source_job": self.source_job or {},   # drives the submission policy (submit/)
            # The tracker job this resume belongs to, so its card and its resume chat are one job.
            "job_id": getattr(self, "job_id", "") or (self.source_job or {}).get("source_id") or "",
            # The exact tailored profile this CV was rendered from, so an ATS-friendly .docx
            # export reproduces the SAME content as the PDF (not a lossy PDF->Word convert).
            "render_profile": self._record_render_profile(),
            # The exact page (after role selection, tailoring and one-page fitting) and the
            # same material before tailoring, so a chat edit (notify/cvreview.py) starts from
            # what the person actually sees and "Show changes" can pair each bullet.
            "page_profile": getattr(self.assembled, "profile_used", None) or {},
            "base_profile": getattr(self.assembled, "source_profile", None) or {},
            "template": self.template_name or "",
            "sections": list(self.sections or []),
            "headings": dict(self.headings or {}),
        }
        # What the fit cut and what tailoring changed travel with the record, so nothing cut to
        # fit is lost and the application says the same thing the builder did.
        data["trims"] = list(getattr(self.assembled, "trims", None) or [])
        try:
            ch = self.changes_dict()
            data["changes"] = {k: ch.get(k) for k in ("hidden", "shown", "trimmed", "points",
                                                        "terms_added", "reverted", "written")}
        except Exception:  # noqa: BLE001 - the record saves without its change list
            pass
        rep = self._report()
        if rep.get("excluded") or rep.get("applied") or self.session_choices:
            # What the person's choices did on this page (item ids and rule ids, no words).
            data["choices"] = {"shown": rep.get("shown") or [], "applied": rep.get("applied") or []}
        # Records are named for the JOB APPLIED TO, never the CV's first role title:
        # four Amazon builds once all read "Founder (Side Project)" and the person
        # couldn't tell which was which (obs #35). The template is NOT part of that name:
        # it leaked into Review, Ready to apply and cover letters ("the X \u00b7 Classic
        # position"). Variants are told apart by data.template (shown as its own meta on
        # Resumes); siblings link back via data.variant_of.
        label = (self.role or title or "Resume").strip() or "Resume"
        if getattr(self, "variant_of", None):
            data["variant_of"] = self.variant_of
        if resave is not None:
            # The record keeps its own status (it may be applied already); the page is new.
            rec_id = resave
            self.records.merge_data(rec_id, {k: v for k, v in data.items() if k != "status"})
            self.records.set_coverage(rec_id, cov)
        else:
            rec_id = self.records.add(role=label, company=self.company, coverage=cov,
                                      pdf_path="", jd_label=self.role, data=data)
            self._record_application(rec_id)
        self._last_record_id = rec_id   # remember it so a repeat accept() is idempotent
        self._saved_v = self._pdf_v
        job = f"cv-{rec_id}"
        self._ensure_full_build()          # the saved file is a normal build, never the fast preview
        if self.assembled.pdf_path and Path(self.assembled.pdf_path).exists():
            shutil.copyfile(self.assembled.pdf_path, self.workdir / f"{job}.pdf")
        # Persist everything so nothing is re-asked next time.
        self.memory.save(self.profile_name, self._profile_for_store(), self.essentials,
                         self.prior_history + self.history)
        self.stage = "done"
        result = {"ok": True, "record_id": rec_id, "coverage": cov,
                  "pdf": f"/api/cv.pdf?job={job}"}
        # Bundle a drafted cover letter into the package if one was generated this session,
        # both as text and as a one-page PDF matching the CV (best-effort compile).
        if cover:
            (self.workdir / f"cover-{rec_id}.txt").write_text(cover, encoding="utf-8")
            try:
                from drafting.cover_pdf import render_cover_letter_pdf
                render_cover_letter_pdf(self.template, self._drafting_profile(), cover,
                                        self.workdir, f"cover-{rec_id}")
            except Exception:
                pass
            result["cover_letter"] = f"/api/cover_letter.txt?job=cover-{rec_id}"
        return result
