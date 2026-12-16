"""The job page's "At a glance" facts, read from the ad's own words (2026-12-15).

Experience, level, education, workplace, benefits and the skills the ad really asks for. No model
and no guess: a fact the ad does not plainly state is left out, because a wrong fact beside the ad
is worse than a missing one. When two readings disagree (an ad that is "onsite first, remote for a
rockstar"), the answer is "" rather than a pick.

Built and checked on ~30,000 real ads from the feed (scratch readers, 2026-12-15); the cases that
taught each rule live in tests/test_glance.py.
"""
from __future__ import annotations

import re

# ---- shared with ui/app.py (seniority note, fit) -------------------------------------------------

ENTRY_RE = re.compile(
    r"\b(intern(?:ship)?|new[\s-]?grad(?:uate)?|entry[\s-]?level|junior|jr\.?|apprentice|trainee|"
    r"early[\s-]?career|recent\s+graduate|no\s+experience\s+(?:required|necessary))\b", re.I)
# Years of EXPERIENCE only. A bare "N years" counted "at least 18 years of age", "16 years old",
# "a sabbatical after 10 years of service" and "for more than 140 years" as an experience bar, so
# about one store or warehouse ad in twelve read "Senior-level role (asks for ~18+ years)". A
# range counts by its low end ("2-6+ years" asks for 2).
_YRS_N = (r"(?<![\d.,$])(\d{1,2})\s*\+?\s*"
          r"(?:(?:to|or|" + "[-\\u2013\\u2014]" + r")\s*\d{1,2}\s*\+?\s*)?"
          r"(?:years?|yrs?)(?:['" + "\\u2019" + r"]s?)?")
_YRS_NOT = (r"(?!age\b|old\b|service\b|history\b|tradition\b|operations?\b|business\b|existence\b|"
            r"innovation\b|excellence\b|growth\b|serving\b)")
YEARS_RE = re.compile(
    # "5+ years of experience", "3 years' experience", "7+ years of hands-on software experience"
    _YRS_N + r"\s+(?!(?:of\s+)?(?:age|old|service)\b)"
    r"(?:of\s+)?(?:[\w/&,+.-]+\s+){0,6}?(?:experience|exp\b)"
    # "10+ years in product management", "6 years of finance leadership", "5 years working with"
    r"|" + _YRS_N + r"\s+(?:of\s+|in\s+(?:an?\s+|the\s+)?|working\s+(?:in|with|as|on)\s+|"
    r"as\s+an?\s+|"
    r"within\s+(?:an?\s+|the\s+)?)" + _YRS_NOT + r"(?=[a-z])"
    # "7+ years building production systems"
    r"|" + _YRS_N + r"\s+(?!serving\b)[a-z]{3,}ing\b"
    # "Experience: 7 - 10 years", "experience in financial services, 10+ years preferred"
    r"|(?:experience|exp\.?)\b[^.;" + "\\u2022" + r"\n]{0,60}?" + _YRS_N
    + r"(?!\s+(?:of\s+age|old)\b)",
    re.I)

_PREF = re.compile(r"\b(prefer(?:red|ably|ence)?|nice to haves?|bonus points?|is a (?:big |strong |huge )?plus|a plus|desired|desirable|ideally)\b", re.I)
_MUST = re.compile(r"\b(required|requires?|minimum|must|at least|mandatory)\b", re.I)
_BULLET = re.compile("^\\s*(?:[\u2022\u25cf\u25aa\u25e6\u00b7*\\-\u2013\u2014]|\\d+[.)])\\s+")


def _lines(jd: str):
    """(line, is_preferred_part): the ad's lines, with the ones under a "Preferred" heading marked."""
    soft = False
    for raw in (jd or "").split("\n"):
        ln = raw.strip()
        if not ln:
            continue
        head = not _BULLET.match(raw) and len(ln) < 90 and not ln.endswith((".", ";", ","))
        if head:
            soft = bool(_PREF.search(ln)) and not re.search(r"\brequired\b|\bminimum\b|\bbasic\b", ln, re.I)
        yield ln, soft


# ---- experience ----------------------------------------------------------------------------------

# "Our firm brings over 20 years of experience": the company's age, not a bar for the reader.
_FIRM = re.compile(r"\b(our|we|we['\u2019]ve|us|company|firm|team brings|founded|established|combined|collective|(?:has|have) spent the (?:last|past))\b"
                   r"[^.;\n]{0,60}$|\b(?:with|for) (?:over|more than|nearly|almost) (?:a )?$", re.I)


def experience(jd: str) -> dict | None:
    """The first experience bar the ad sets: {years, to, under, preferred, text}. A bar the ad
    only wishes for ("1 year of retail experience is preferred") is used only when no hard one
    is stated."""
    soft_hit = None
    for ln, soft in _lines(jd):
        for m in YEARS_RE.finditer(ln):
            n = next((g for g in m.groups() if g), None)
            if n is None or int(n) > 20:
                continue
            d = re.search(r"\d", m.group(0))
            at = m.start() + d.start() if d else m.start()
            before = ln[:at]
            if _FIRM.search(before) or re.search(r"\bdegree\b[^.;\n]{0,60}\bor\s*$", before, re.I):
                continue                    # the firm's age; "a degree or 14+ years of experience"
            n = int(n)
            rng = re.match("\\d{1,2}\\s*\\+?\\s*(?:to|[-\u2013\u2014])\\s*(\\d{1,2})", ln[at:])
            to = int(rng.group(1)) if rng else 0
            under = bool(re.search(r"\b(?:less than|under|fewer than|up to|no more than|maximum(?: of)?)\s*$", before, re.I))
            if re.match(r"[^.;\n]{0,12}\brunning\b", ln[m.end() - 7:], re.I) or re.search(r"\b(?:certified|awarded|ranked|voted|named)\b[^.;\n]{0,40}$", before, re.I):
                continue                    # "certified for 16 years running"
            # "1 year of retail experience preferred" is a wish; in "10+ years in marketing, food
            # industry preferred" and "5+ years, ideally in fintech" only the extra part is
            tail = re.split(r"[,;:(]|\.\s", ln[m.end():])[0][:90]
            pref = soft or (bool(re.search(r"\b(?:preferred|desired|desirable|a plus|nice to have|bonus)\b", tail, re.I))
                            or bool(re.search(r"\b(?:preferred|preferably|ideally|desired)\W*(?:at least\s+|a minimum of\s+)?$", before, re.I))) and not _MUST.search(tail)
            unit = "year" if max(n, to) == 1 else "years"
            text = f"Under {n} {unit}" if under else f"{n} to {to} years" if to > n else f"{n}+ {unit}" if n else ""
            if not text:
                continue
            hit = {"years": n, "to": to, "under": under, "preferred": pref, "text": text}
            if not pref:
                return hit
            soft_hit = soft_hit or hit
    return soft_hit


# ---- level ---------------------------------------------------------------------------------------

_TECH = r"(?:engineer|scientist|developer|designer|architect|researcher|programmer|software|data|product|machine learning|security|technical|sre|firmware|hardware)"
_SENIOR_TITLE = re.compile(
    r"\b(?:senior|sr\.?|principal|director|vp|vice[\s-]?president|head\s+of|distinguished|chief)\b"
    rf"|\bstaff\b(?=[^|]*\b{_TECH})|\b{_TECH}[^|]*\bstaff\b", re.I)
# "Key Lead", "Shift Lead": a shop floor job with a year of experience, not a senior one
_FLOOR_LEAD = re.compile(r"\b(?:key|shift|crew|team|store|floor|department|line|front[- ]?end|deli|bakery|night|stock|retail|sales|guest|kitchen|warehouse)\s+(?:team\s+)?lead(?:er)?\b", re.I)


def level(title: str, jd: str, exp: dict | None = None) -> str:
    title, yrs = title or "", (exp or {}).get("years") or 0
    if re.search(r"\bintern(?:ship)?s?\b|\bco-?op\b", title, re.I):
        return "Internship"
    if ENTRY_RE.search(title):
        return "Entry level"
    if _SENIOR_TITLE.search(title) or yrs >= 6 and not (exp or {}).get("preferred"):
        return "Senior"
    if re.search(r"\blead\b", title, re.I) and not _FLOOR_LEAD.search(title) and yrs >= 3:
        return "Senior"
    if yrs >= 3:
        return "Mid level"
    if yrs:
        return "Early career"
    if exp and exp.get("to"):
        return "Entry level"          # "0 to 2 years"
    if re.search(r"\b(entry[\s-]?level|new[\s-]?grad(?:uate)?|recent\s+graduate|no\s+(?:prior\s+)?experience\s+(?:is\s+)?(?:required|necessary|needed))\b", (jd or "")[:1500], re.I):
        return "Entry level"
    return ""


# ---- education -----------------------------------------------------------------------------------

_ORDER = ["High school diploma", "Associate's", "Bachelor's", "Master's", "PhD"]
_DEG = re.compile(
    r"(?P<phd>\bph\.?\s?d\b\.?|\bdoctorate\b|\bdoctoral degree\b)"
    r"|(?P<ms>\bmaster['\u2019]?s?\b(?=[^.;\n]{0,50}\b(?:degree|preferred|required|in|or)\b)|\bM\.?S\.?(?:c\.?)?\b(?=\s*(?:degree|in\b|or\b|/|preferred|required))|\bMBA\b)"
    r"|(?P<bs>\bbachelor['\u2019]?s?\b|\bbaccalaureate\b|\bBSN\b|\bB\.?\s?[AS]\.?(?:c\.?)?(?:\s?/\s?B\.?\s?[AS]\.?)?(?=\s*(?:degree|in\b|or\b|required|preferred|/\s?M\.?S|,))|\bundergraduate degree\b|\b(?:four|4)[- ]year (?:college |university )?degree\b|\bcollege degree\b)"
    r"|(?P<aa>\bassociate['\u2019]?s? degree\b|\bassociate['\u2019]?s?(?=\s*(?:/|or)\s*bachelor))"
    r"|(?P<hs>\bhigh[- ]?school (?:diploma|degree|graduate|equivalen)|\bH\.?S\.? diploma\b|\bGED\b|\bG\.E\.D)", re.I)
_NAMES = {"phd": "PhD", "ms": "Master's", "bs": "Bachelor's", "aa": "Associate's", "hs": "High school diploma"}
_STUDY = re.compile(r"\b(?:pursuing|enrolled|working (?:toward|towards|on)|candidate for|currently in (?:a|an|your)|studying|rising (?:junior|senior)|students?)\b", re.I)
_EQUIV = re.compile(r"equivalent[^.;\n]{0,40}\bexperience|\bin lieu\b|\bsubstitut|\bor (?:related |relevant |equivalent |comparable )?(?:practical |work |professional |industry )*experience|combination of (?:education|training)", re.I)
_JOIN = re.compile(r"^\W*(?:degree)?\W*(?:or|and|/|,|and/or|&)?\W*(?:an?)?\W*$", re.I)


def education(jd: str) -> dict | None:
    """The lowest degree the ad accepts: {degree, text, preferred, orExperience, student}."""
    best = None
    for ln, soft in _lines(jd):
        if re.search(r"tuition|reimburs|dependents?\b|discount|scholarship|our (?:team|people|employees)|about us|equal opportunity", ln, re.I):
            continue
        ms = list(_DEG.finditer(ln))
        if not ms:
            continue
        got = []                                      # [name, preferred, tied to years, match]
        for i, m in enumerate(ms):
            end = ms[i + 1].start() if i + 1 < len(ms) else len(ln)
            after = re.split(r"[;]|\.\s", ln[m.end():end])[0]
            name = _NAMES[m.lastgroup]
            if m.group(0).upper() == "MBA" and re.match(r"\s*(?:\w+\s+)?(?:students?|interns?|candidates?|programs?|recruit|graduates?)\b", after, re.I) and not _STUDY.search(ln[:m.start()]):
                continue
            pref = soft or bool(_PREF.search(after[:110])) or bool(re.search(r"\b(?:preferred|ideally|desired)\W*(?:an?\s+)?$", ln[:m.start()], re.I))
            if re.search(r"\b(?:required|must)\b", after[:60], re.I) and not re.search(r"\bnot required\b", after, re.I):
                pref = soft
            tied = bool(re.match(r"[^.;]{0,50}?\b(?:with|and|plus|\+)\s+(?:at least\s+|a minimum of\s+|minimum\s+)?\d+\+?\s*(?:\(\d+\)\s*)?years", after, re.I))
            got.append([name, pref, tied, m])
        # "Bachelor's or Master's degree preferred": the word at the end speaks for the pair
        for i in range(len(got) - 2, -1, -1):
            gap = ln[got[i][3].end():got[i + 1][3].start()]
            if _JOIN.match(gap) or got[i][0] == got[i + 1][0] and len(gap) < 60 and not re.search(r"[;.]", gap):
                got[i][1] = got[i][1] or got[i + 1][1]
        if not got:
            continue
        hard = [g for g in got if not g[1]] or got
        pref = all(g[1] for g in got)
        top = max(_ORDER.index(g[0]) for g in hard)
        # "Bachelor's, OR associate's with 4 years": the lower degree is the experience way in, so it
        # is not the bar. When every degree comes with years, the lowest one is the bar as usual.
        lead = any(not g[2] and _ORDER.index(g[0]) == top for g in hard)
        swap = lead and any(g[2] and _ORDER.index(g[0]) < top for g in hard)
        pool = [g for g in hard if not (swap and g[2])] or hard
        low = min(pool, key=lambda g: _ORDER.index(g[0]))[0]
        cand = {"degree": low, "preferred": pref, "orExperience": bool(swap or _EQUIV.search(ln)),
                "student": bool(_STUDY.search(ln)) and low in ("Bachelor's", "Master's", "PhD", "Associate's")}
        if best is None or best["preferred"] and not pref:
            best = cand
        if not best["preferred"]:
            break
    if not best:
        return None
    d = best["degree"]
    best["text"] = (f"{d} student" if best["student"] else d if d in ("PhD", "High school diploma") else f"{d} degree")
    return best


# ---- workplace -----------------------------------------------------------------------------------

_SEP = "[-\u2013\u2014,|/]"
_T_HYBRID = re.compile(r"\(\s*hybrid\b|" + _SEP + r"\s*hybrid\b(?!\s+(?:cloud|mobile|vehicle|electric|app))|\bhybrid\s*[)\-\u2013\u2014|]|\bhybrid\s*$|^\s*hybrid\b(?!\s+(?:cloud|mobile|vehicle|electric|app|intelligence|sales))", re.I)
_REMOTE_NOT = r"(?!\s+(?:sens|patient|monitor|support|pilot|site|field|access|oper|terminal|infra|camera|diagnos))"
_T_REMOTE = re.compile(r"\(\s*(?:100%\s*|fully\s*)?remote\b|" + _SEP + r"\s*(?:100%\s*|fully\s*)?remote\b" + _REMOTE_NOT
                       + r"|\bremote\s*[)\-\u2013\u2014|,]|\bremote\s*$|^\s*remote\b" + _REMOTE_NOT + r"|\bwork (?:from|at) home\b", re.I)
# a title or place that also names an office or a preference is two answers, not one
_T_MIXED = re.compile(r"\bon-?site\b|\bin[- ]office\b|\bin[- ]person\b|\bprefer\w*|\boffice\b", re.I)
_NO = re.compile(r"\b(?:not?|non|isn['\u2019]t|cannot|can['\u2019]t|never|without|unable|while many|many (?:positions|roles)|some (?:positions|roles|teams)|may (?:be|offer|have|vary)|might|possible|possibility|depend(?:s|ing)|if (?:the|this|your)|where|whether|either|varies|eligible to request|guaranteed|options? (?:may|are subject)|subject to|occasional(?:ly)?|from time to time)\b", re.I)
_B_HYBRID = re.compile(r"\bhybrid (?:work(?:ing)? )?(?:schedule|model|arrangement|position|environment|setup|set-up|policy|workplace)\b|\b(?:this|the) (?:role|position|job) (?:is|will be|follows|offers|has|operates)[^.\n]{0,40}\bhybrid\b|#LI-hybrid\b|\bhybrid\s*[-:(]\s*(?:\d|three|two|four)", re.I)
_B_REMOTE = re.compile(r"\b(?:this|the) (?:role|position|job) (?:is|will be|can be)(?: a| an)?[^.\n,;]{0,25}\b(?:remote|work from home)\b|\bfully remote\b|\b100% remote\b|#LI-remote\b|^\W*(?:work ?place|location|work (?:type|model|arrangement|location)|remote type)\s*:?\s*(?:fully |100% )?remote\b", re.I | re.M)
_B_SITE = re.compile(r"\b(?:this|the) (?:role|position|job) (?:is|will be|requires)(?: a| an)?[^.\n,;]{0,40}\b(?:on-?site|in[- ]office|in[- ]person)\b|\b(?:fully|100%) (?:on-?site|in[- ]office|in[- ]person)\b|#LI-onsite\b|\b(?:five|5) days (?:a|per) week (?:in|at|on)\b", re.I)
# "First preference is onsite ... REMOTE is also an option": the ad itself is of two minds, so the
# reader says nothing
_B_EITHER = re.compile(r"\b(?:is|as)\s+(?:also\s+)?an\s+option\b|\bopen to remote\b"
                      r"|\bprefer\w*\b[^.\n]{0,60}\b(?:on-?site|in[- ]office|in[- ]person)\b"
                      r"|\b(?:on-?site|in[- ]office|in[- ]person)\b[^.\n]{0,40}\bprefer\w*", re.I)


# "This role is on-site, with eligibility for hybrid after 90 days": never read as In person
_HYB_ELIG = re.compile(r"\beligib\w*\s+for\s+(?:a\s+)?hybrid\b|\bhybrid\s+(?:flexibility|eligib\w*|options?)\b", re.I)
# "This is not a remote opportunity; it is 100% onsite": the refused answer is not a second one
_NOT_THAT = re.compile(r"\b(?:not|no|never|isn['\u2019]t)\s+(?:an?\s+)?(?:fully\s+)?(?:remote|hybrid)\b[^;.]*", re.I)


def workplace(job: dict, jd: str) -> str:
    """Remote, Hybrid, In person, or "" when the ad does not plainly say (or says two things)."""
    known = {"remote": "Remote", "hybrid": "Hybrid", "onsite": "In person"}.get((job.get("remote") or "").lower(), "")
    if known:
        return known
    for t in (job.get("title") or "", job.get("location") or ""):
        hyb, rem = _T_HYBRID.search(t), _T_REMOTE.search(t)
        if hyb:                         # "(Hybrid or Remote)", "On-Site - LA; Hybrid - Santa Clara"
            return "" if rem or re.search(r"\bremote\b|\bon-?site\b", t, re.I) else "Hybrid"
        if rem:
            return "" if _T_MIXED.search(t) else "Remote"
    seen, no_site = set(), False
    for ln in re.split(r"\n|(?<=[.!?])\s+", jd or ""):
        if len(ln) > 400 or not re.search(r"hybrid|remote|on-?site|in[- ]office|in[- ]person|work from home|days|option|prefer", ln, re.I):
            continue
        if _HYB_ELIG.search(ln) and not _NO.search(ln):
            no_site = True
        if _B_EITHER.search(ln) and not _NO.search(ln):
            return ""
        if re.search(r"#LI-(hybrid|remote|onsite)", ln, re.I) or not _NO.search(ln):
            if _B_HYBRID.search(ln):
                if _B_SITE.search(ln) and _HYB_ELIG.search(ln) and not _NO.search(ln):
                    return ""                   # "on-site, with eligibility for hybrid after 90 days"
                seen.add("Hybrid")
            elif _B_SITE.search(ln):
                # "fully on-site, hybrid, or fully remote" is a policy list, and "on-site with hybrid
                # flexibility" is two answers: neither is this job's one answer
                if re.search(r"\bhybrid\b|\bremote\b|work from home", _NOT_THAT.sub("", ln), re.I):
                    return ""
                seen.add("In person")
            elif _B_REMOTE.search(ln):
                seen.add("Remote")
    # two answers in one ad (several roles, or a policy page): say nothing
    got = seen.pop() if len(seen) == 1 else ""
    return "" if got == "In person" and no_site else got


# ---- benefits ------------------------------------------------------------------------------------

_BENEFITS = [
    ("Health insurance", r"\b(?:medical|health)\b(?=[^.\n]{0,60}\b(?:insurance|coverage|dental|vision|plans?)\b)|\bhealth ?care (?:benefits|coverage|plans?)\b|\bhealth benefits\b"),
    ("Dental and vision", r"\bdental\b[^.\n]{0,40}\bvision\b|\bvision\b[^.\n]{0,40}\bdental\b"),
    ("401(k)", r"\b401\s?\(?k\)?|\b403\s?\(?b\)?|\bretirement (?:savings|plans?|benefits|contributions?|match)"),
    ("Paid time off", r"\bpaid (?:time[ -]off|vacation|holidays|sick)\b|\bPTO\b|\bvacation (?:days|time|pay)\b|\b(?:days|weeks) (?:of )?(?:paid )?vacation\b|\bunlimited (?:vacation|time off)\b"),
    ("Parental leave", r"\b(?:parental|maternity|paternity) (?:leave|and family leave)\b"),
    ("Stock or equity", r"\bstock (?:options?|purchase|units?|grants?|awards?)\b|\bRSUs?\b|\brestricted stock\b|\bequity (?:grants?|awards?|program|package|compensation)\b|\b(?:eligible for|plus|and|receive|offers?|bonus,|salary,) equity\b|\bESPP\b"),
    ("Bonus", r"\b(?:annual|performance|discretionary|signing|sign-on|year-end|quarterly|short-term|long-term) (?:performance )?(?:bonus(?:es)?|incentives?)\b|\bbonus (?:program|plan|potential|opportunit\w+|eligib\w+|target|pay)\b|\beligible for [^.\n]{0,40}\bbonus"),
    ("Tuition help", r"\btuition (?:assist|reimburs|cover|benefit|support|aid|remission|waiver|program|discount)\w*|\b(?:covers?|pays?) (?:the )?(?:cost of )?tuition\b|\beducation(?:al)? (?:assistance|reimbursement)\b"),
    ("Housing stipend", r"\bhousing (?:stipend|allowance)\b"),
    ("Relocation help", r"\brelocation (?:assistance|support|package|help|bonus|benefits|stipend|reimbursement)\b"),
    ("Life insurance", r"\blife(?:,? (?:and |& )?(?:AD&D|disability))? insurance\b|\blife,? (?:and |& )?disability\b"),
    ("Disability cover", r"\b(?:short|long)[- ](?:and long[- ])?term disability\b|\bdisability (?:insurance|coverage|benefits)\b"),
    ("Commuter benefits", r"\bcommuter (?:benefits?|stipend|program|subsid\w+)\b|\btransit (?:benefits?|subsid\w+)\b"),
    ("Wellness", r"\bwell(?:ness|being) (?:programs?|benefits?|stipends?|reimbursements?|challenges?|allowance)\b|\bgym (?:membership|reimbursement|stipend|discount)s?\b|\bemployee assistance program\b"),
    ("Employee discount", r"\b(?:employee|merchandise|associate|team member|store) discounts?\b"),
    ("Free meals", r"\b(?:free|catered|complimentary|provided) (?:lunch(?:es)?|meals?|food|snacks)\b"),
]
_BENEFITS = [(n, re.compile(rx, re.I)) for n, rx in _BENEFITS]
_B_NOT = re.compile(r"\bnot (?:eligible|offered|available|provided|include)\w*|\bno (?:relocation|benefits)\b|\bis not\b|\bwill not\b|\bwithout\b|\bdoes not (?:offer|provide|include)\b|\bunable to (?:offer|provide)\b|\bcustomers?\b|\bclients?\b|\bpatients?\b|\bmembers['\u2019]?\b", re.I)
_B_CUE = re.compile(r"\b(?:benefits?|perks?|offers?|offering|eligible|compensation|package|enjoy|provides?|providing|includes?|including|receive|competitive|coverage|insurance|rewards?|we['\u2019]ve got|what you['\u2019]ll get|what we|total)\b", re.I)
_B_END = re.compile(r"qualif|require|responsib|about|equal|eeo|accommodat|question|screening|apply|location|schedule|dut(?:y|ies)|summary|description|overview|diversity|role|position|job|skills|experience|education|disclaimer|notice|contact", re.I)
_B_PART = re.compile(r"benefit|perk|offer|reward|compensation|what you['\u2019]?ll get|why (?:join|work|you)|we provide|total rewards|pay", re.I)


def benefits(jd: str) -> list[str]:
    """What the job comes with, in the ad's own facts. A line that says "not", or that is about the
    customers or patients the person would work with ("explain dental plans to clients"), is skipped."""
    out, part = [], False
    for ln, _ in _lines(jd):
        if len(ln) < 90 and not ln.endswith((".", ";", ",")) and not _BULLET.match(ln):
            # a short sub-heading inside the benefits part ("Personal", "Wellness") keeps it open
            sub = part and len(ln.split()) <= 3 and not _B_END.search(ln)
            part = bool(_B_PART.search(ln)) or sub
        for piece in re.split(r"(?<=[.!?])\s+", ln):
            if _B_NOT.search(piece) or not (part or _B_CUE.search(piece)):
                continue
            for name, rx in _BENEFITS:
                if name not in out and rx.search(piece):
                    out.append(name)
    order = [n for n, _ in _BENEFITS]
    out.sort(key=order.index)
    if "Dental and vision" in out and "Health insurance" in out:
        out[out.index("Health insurance")] = "Health, dental and vision"
        out.remove("Dental and vision")
    if "Life insurance" in out and "Disability cover" in out:
        out[out.index("Life insurance")] = "Life and disability cover"
        out.remove("Disability cover")
    return out


# ---- skills --------------------------------------------------------------------------------------

_LANG = r"(?:Python|Java|JavaScript|TypeScript|Rust|C\+\+|C#|Ruby|Kotlin|Scala|Node(?:\.js)?|SQL|Swift|PHP)"
_STAT = r"(?:Python|SQL|SAS|MATLAB|Stata|STATA|SPSS|Julia|Excel|Tableau|Power BI)"
# a word that is also plain English counts only where the ad uses it as the skill
_CONTEXT = {
    "Reporting": r"(?i:\b(?:financial|regulatory|data|analytics?|dashboards?|kpi|ad[- ]hoc|sec|tax|statutory|bi|sql|operational|metrics|external|esg|management|business|performance)(?:,? (?:and|&) \w+)? reporting\b|\breporting (?:tools?|dashboards?|packages?|platforms?|and analytics|and analysis)\b|\b(?:analysis|analytics|dashboards|forecasting|budgeting),? (?:and|&) reporting\b)",
    "Go": rf"\bGolang\b|{_LANG}\s*(?:,|/|or|and)\s*(?:and |or )?Go\b(?![- ]to)|\bGo\b\s*(?:,|/|or|and)\s*(?:and |or )?{_LANG}|\b(?:in|using|with) Go\b(?=\s*[,.;)]|\s+(?:and|or|for)\b)|\bGo (?:programming|microservices|developer|engineer|services)\b",
    "R": rf"{_STAT}\s*(?:,|/|or|and|&)+\s*(?:and |or )?R\b(?![&a-z])|\bR\b\s*(?:,|/|or|and)\s*(?:and |or )?{_STAT}|\bR (?:programming|Shiny|scripts?|packages?)\b|\bRStudio\b|\b(?:in|using) R\b(?=\s*[,.;)])",
    "C": r"\bC\s*(?:/|,|or|and)\s*C\+\+|\bembedded C\b|\bC programming\b",
    "Optimization": r"(?i:\b(?:mathematical|linear|convex|stochastic|combinatorial|numerical|query|search engine|conversion(?: rate)?|portfolio|route|inventory|process|performance|cost|campaign|network|supply chain) optimization\b|\boptimization (?:algorithms?|models?|techniques?|methods?|problems?|solvers?)\b)",
    "Transformation": r"(?i:\b(?:digital|data|business|cloud|finance|organizational|it|enterprise) transformation\b)",
    "Classification": r"(?i:\b(?:image|text|document|object|sequence|binary|multi-?class) classification\b|\bclassification (?:models?|algorithms?|tasks?)\b|\b(?:regression|clustering)(?:,| and| or|/)\s*(?:and )?classification\b|\bclassification(?:,| and| or|/)\s*(?:and )?(?:regression|clustering)\b)",
    "Agile": r"\bAgile\b(?! (?:learner|mindset|thinker|and adaptable))|(?i:\bagile (?:methodolog|environment|framework|development|software|scrum|ceremon|practices|teams?|delivery|project))",
    "Lean": r"(?i:\blean (?:six sigma|manufacturing|principles|methodolog|tools|practices|construction|production|operations|management|process)|\blean[/-]six\b)",
    "React": r"\bReact(?:\.?[Jj][Ss]| Native)?\b(?! (?:to|quickly|appropriately|calmly|well|in|with|and respond|effectively|positively|promptly)\b)",
    "Valuation": r"(?i:\b(?:business|company|financial|asset|real estate|equity|dcf|securities|actuarial|property|inventory) valuations?\b|\bvaluation (?:models?|analysis|techniques?|methods?|methodolog\w+|modeling|advisory|services)\b|\b(?:modeling|forecasting|accounting),? (?:and|&) valuation\b)",
    "Spark": r"\b(?:Apache Spark|PySpark|Spark (?:SQL|Streaming))\b|(?:Hadoop|Kafka|Databricks|Flink|Airflow|Hive|Python|Scala|Snowflake|SQL|Presto|Trino)\s*(?:,|/|or|and)\s*(?:and |or )?Spark\b|\bSpark\b\s*(?:,|/|or|and)\s*(?:and |or )?(?:Hadoop|Kafka|Databricks|Flink|Airflow|Hive|Python|Scala|Snowflake|SQL|Ray|Presto|Trino|dbt)",
    "Regression": r"(?i:\b(?:linear|logistic|multivariate|statistical|multiple) regression\b|\bregression (?:analysis|models?|modeling|testing|tests?|suites?)\b)",
    "Derivatives": r"(?i:\b(?:interest rate|equity|credit|fx|otc|commodity|financial|fixed income,?(?: and)?) derivatives\b|\bderivatives (?:trading|products?|pricing|markets?|desk)\b)",
    "Excel": r"\b(?:Microsoft|MS|Advanced|advanced) Excel\b|\bExcel\b(?! (?:in|at|as|under|when|beyond|professionally)\b)",
    "Statistics": r"(?i:(?<!labor )\bstatistics\b)",
    "Experimentation": r"(?i:\b(?:a/b|product|online|controlled|statistical) (?:testing and )?experiment(?:ation|s)\b|\bexperimentation (?:platform|framework|design|program)s?\b|\b(?:analytics|inference|testing|statistics),? (?:and |& )?experimentation\b)",
    "Rust": r"\bRust\b(?! (?:removal|belt|prevention|proof|Belt))",
    "Flask": r"\bFlask\b", "Hive": r"\b(?:Apache Hive|Hive)\b(?=\s*(?:,|/|and|or|SQL|QL))", "Bash": r"\bBash\b|\bbash script", "Scala": r"\bScala\b",
    "Clustering": r"(?i:\bclustering (?:algorithms?|models?|techniques?|analysis|methods?)\b|\b(?:classification|regression|segmentation),? (?:and |or )?clustering\b)",
    "Auditing": r"(?i:\b(?:internal|external|financial|it|compliance|quality|tax|medical|claims?) audit(?:ing|s)?\b|\bauditing (?:standards|experience|principles)\b)",
    "Benchmarking": r"(?i:\bbenchmarking\b)",
}
_CONTEXT = {k: re.compile(v) for k, v in _CONTEXT.items()}
_SOFT = {"Cross-functional Collaboration", "Strategy Development", "Executive Presentation", "Client Management", "Operating Model", "Business Case", "Cost Reduction", "Roadmapping"}
# short names that are a skill, a tool or a licence a person can hold
_SHORT = ("AI/ML AutoCAD API APIs AWS BIM CAD CAM CFA CISSP CMMS CNC CPA CPR CRM CSS DNS dbt EDI EHR EMR EPIC ERP FEA FP&A GAAP GDPR GIS GMP GPU HCM HIPAA HRIS HTML HVAC IAM IFRS ISO ITIL JIRA Jira KYC LIMS LLM LLMs "
          "MCP MES MRP NIST NLP OKR OSHA PCI PLC PLM PMP POS QA RAG REST RF RFP RN SaaS SAP SCADA SDLC SEM SEO SOC SOP SOX SPSS SRE SSIS SSRS TCP/IP UAT UI/UX UI UX VBA VHDL VPN WMS XML").split()
_SHORT_CTX = {
    "REST": r"\bREST(?:ful)?\b(?= ?(?:API|service|endpoint|/|,))", "POS": r"\bPOS\b(?! (?:discount))",
    "EPIC": r"\bEpic\b(?= (?:EHR|EMR|certif|system|module|experience))|\bEPIC\b(?= )",
    "RN": r"\bRN\b(?=[^\n]{0,40}(?:licens|required|certif))|\blicensed RN\b|\bRN licen",
    "SOC": r"\bSOC (?:2|1|analyst|design|verification)\b|\bSoC\b", "SEM": r"\bSEM\b(?=[^\n]{0,30}(?:SEO|paid|campaign|PPC))|\bSEO\b[^\n]{0,10}\bSEM\b",
    "PCI": r"\bPCI\b(?=[- ]?(?:DSS|compliance|Express|e))", "CAM": r"\bCAD/CAM\b", "AI/ML": r"\bAI ?/ ?ML\b|\bML/AI\b",
    "UI": r"\bUI\b(?! of| Health)", "MCP": r"\bMCP\b(?=[^\n]{0,40}(?:server|agent|tool|protocol|LLM))",
    # CAD the design tool, never CAD the Canadian dollar ("$155,000 to $215,000 CAD", "USD in the
    # US, CAD in Canada", "CAD $90,000")
    "CAD": r"(?<![\d$])(?<![\d$] )(?<!USD/)(?<!USD )(?<![\d$],)\bCAD\b(?!\s*\$|\s*\d|\s+in Canada\b|\s+(?:annually|per (?:year|hour|annum)|base|salary)\b|/USD|\s*\)\s*for Canad)",
    # RF the radio engineering skill, never the warehouse "RF scanner" or "RF device" a picker holds
    "RF": r"\bRF\b(?!\s*(?:/\s*)?(?:scan\w*|hand-?helds?|devices?|guns?|terminals?|readers?|and/or [Vv]oice|or [Vv]oice|equipment))",
}
_SHORT_CTX = {k: re.compile(v) for k, v in _SHORT_CTX.items()}
_SAME = {"APIs": "API", "LLMs": "LLM", "JIRA": "Jira", "EPIC": "Epic"}
# "Active Pharmaceutical Ingredient (API)": a drug, not an interface
_PHARMA_API = re.compile(r"active pharmaceutical ingredients?|\bAPI (?:manufactur\w*|synthes\w*|production|process chemistry|plant|supplier|batch\w*|release)\b|\bdrug substances?\b", re.I)
_SOFTWARE_API = re.compile(r"\bAPIs\b|\bREST(?:ful)?\b|\bAPI (?:design|development|integrations?|testing|gateway|calls?|endpoints?|documentation|management|contracts?|first|keys?)\b|\b(?:web|public|internal|third[- ]party|GraphQL|partner) APIs?\b", re.I)
# warehouse floor ads say "RF" for the handheld scanner; radio work names the craft
_WAREHOUSE = re.compile(r"\bwarehouse\b|\bWMS\b|\bforklift|\bpallets?\b|\bpick(?:ing|ers?)\b", re.I)
_RADIO = re.compile(r"\bRF (?:design|engineer\w*|systems?|signals?|circuits?|front[- ]end|propagation|sensing|test\w*|communications?|hardware|antennas?|coverage|planning|analysis|layout|IC)\b", re.I)


def job_skills(jd: str) -> list[str]:
    """The skills the ad really asks for, in the order the vocabulary gives them, the short names
    after: the app's own vocabulary, minus words the ad uses in their everyday sense ("reporting
    to the manager", "a $5.8B valuation"), plus the short names that are skills (SAP, HIPAA, CAD)."""
    from tailoring.keywords import vocab_skills
    jd = jd or ""
    out = []
    for t in vocab_skills(jd):
        if t in _SOFT:
            continue
        rx = _CONTEXT.get(t)
        if rx is not None and not rx.search(jd):
            continue
        out.append(t)
    have = {t.lower() for t in out}
    pharma = bool(_PHARMA_API.search(jd)) and not _SOFTWARE_API.search(jd)
    floor = bool(_WAREHOUSE.search(jd)) and not _RADIO.search(jd)
    for s in _SHORT:
        name = _SAME.get(s, s)
        if name.lower() in have:
            continue
        if name == "API" and pharma or name == "RF" and floor:
            continue
        rx = _SHORT_CTX.get(s) or re.compile(r"(?<![\w&/.-])" + re.escape(s) + r"(?![\w&/-]|\.\w)")
        if rx.search(jd):
            have.add(name.lower())
            out.append(name)
    if "UI/UX" in out:
        out = [t for t in out if t not in ("UI", "UX")]
    if "Machine Learning" in out and "AI/ML" in out:
        out.remove("AI/ML")
    if "REST API" in out:
        out = [t for t in out if t not in ("API", "REST")]
    return out


def skills(jd: str, match: dict | None) -> dict:
    """have / must (asked for as required, not on the resume) / nice (the other missing ones) /
    total, from the person's resume match, on the skills the ad really asks for. With no resume
    yet: every skill the ad asks for, under `all`."""
    asked = job_skills(jd)
    if not match:
        return {"noResume": True, "all": asked[:24], "have": [], "must": [], "nice": [], "total": len(asked)}
    want = {t.lower() for t in asked}
    have = [t for t in (match.get("present") or []) if t.lower() in want]
    missing = [t for t in (match.get("missing") or []) if t.lower() in want]
    req = {t.lower() for t in (match.get("required_missing") or [])}
    if missing and len(match.get("required_missing") or []) >= 10:     # the match keeps ten: read the rest
        from tailoring.keywords import skill_terms, split_required_optional
        req |= {t.lower() for t in skill_terms(split_required_optional(jd)[0])}
    must = [t for t in missing if t.lower() in req]
    nice = [t for t in missing if t.lower() not in req]
    return {"noResume": False, "have": have, "must": must, "nice": nice, "total": len(have) + len(missing)}


def glance(job: dict, jd: str, match: dict | None) -> dict:
    """Every fact the job page shows beside the ad, read once on the server."""
    jd = jd or ""
    exp = experience(jd)
    return {"workplace": workplace(job or {}, jd), "level": level((job or {}).get("title", ""), jd, exp),
            "experience": exp, "education": education(jd), "benefits": benefits(jd),
            "skills": skills(jd, match)}
