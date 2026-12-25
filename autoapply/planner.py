"""Turn a form's fields into a fill plan: the person's own answers first, the model last.

For each field the planner tries, in order:

1. **work authorization** (autoapply/workauth.py): any work-auth / sponsorship / visa /
   citizenship question gets the one consistent answer from the person's profile;
2. **the answer library** (autoapply/answers.py): an answer the person saved or fixed once;
3. **the record's drafted screening answers** (drafting/): answers drafted for THIS application;
4. **the cover letter** for a "cover letter" text box;
5. **profile fields**: contact details by label (name, email, phone, links...) as placeholder
   KEYS, resolved to real values locally;
6. **the model** (through our broker), only for what is still left. It sees field structure and
   placeholder keys only, never an answer or a personal value, and its output passes a FACT GATE:
   it may not answer a question about the person (work authorization, salary, years, degree,
   demographics, consents...) or type free text, so nothing is invented. Those fields are left
   for the person.

A question the person's material cannot answer is left for them, never guessed. ``parse_plan``
hard-validates the model's output against the ACTUAL fields and allowed keys, so a hallucinated
field or key is dropped rather than acted on.
"""
from __future__ import annotations

import contextvars
import re
from dataclasses import dataclass, field

from autoapply import commonsense, consents, eeo, left_reason, qclass, workauth
from autoapply.answers import clean_label, normalize
from autoapply import countries
from autoapply.countries import country_option
from autoapply.fields import APPLICANT_KEYS, FillAction, FormField

_VALID_OPS = {"fill", "select", "check", "upload", "skip"}

# --------------------------------------------------------------------------- the fact gate
# A question about the PERSON: only their own saved material may answer it, never the model.
_FACT = re.compile(
    r"gender|\bsex\b|race|ethnic|hispanic|latin[oax]|veteran|disab|sexual orientation|transgender|first[- ]generation"
    r"|pronoun|date of birth|birth ?date|\bage\b|criminal|convict|felony|background check|drug"
    r"|salary|compensation|\bpay\b|\brate\b|start|notice|years|experience|degree|\bgpa\b|graduat"
    r"|school|universit|education|clearance|citizen|visa|sponsor|authori[sz]|eligib|relocat"
    # (2026-12-12, Thermo Fisher: "Field of study" = "African-American Studies", the model's pick from
    #  the first 40 of 449 choices, with no way to know the person's subject)
    r"|field of study|\bmajor\b|disciplin|area of study|course of study|concentration|specialization"
    r"|\brefer|hear about|how did you|previously|ever (worked|been)|related to|relative"
    r"|non-?compete|agreement|consent|acknowledg|certif|attest|signature|\bsign\b|agree|terms|privacy"
    r"|language|speak|fluent|licen[cs]e|military|travel|shift|weekend|overtime|commut|located"
    r"|reside|live in|address|country|state|city"
    # (2026-12-24, Smarsh: "Which location are you applying for?" = "US - Atlanta" for a Chicago
    #  applicant; OpenAI's three office days) which office, and days on site, are the person's
    r"|\blocations?\b|\boffices?\b|on[- ]?site|in[- ]person|hybrid|days (a|per|each) week|remote", re.I)


def is_fact_question(label: str) -> bool:
    """True for a question only the person's own material may answer."""
    lbl = str(label or "")
    return bool(_FACT.search(lbl) or workauth.classify(lbl) or normalize(lbl).startswith("@")
                or consents.is_acknowledgement(lbl))


# --------------------------------------------------------------------------- profile fields
_NOT_ME = re.compile(r"reference|\breferr|emergency|manager|supervisor|company|employer|school|"
                     r"universit|recruiter|hiring|spouse|parent|guardian"
                     # (2026-12-02, U.S. Bank) "What was your work email? (ie, john.smith@usbank.com)":
                     # an email AT an employer is never the person's own contact email
                     r"|\b(work|business|corporate|employee|office|former|previous|old) e-?mail|@[a-z0-9-]+\.[a-z]", re.I)
_CONTACT: list[tuple[str, re.Pattern]] = [
    ("current_company", re.compile(r"^\W*(current|present|most recent|latest) (company|employer|organi[sz]ation)( name)?\W*$", re.I)),
    ("current_title", re.compile(r"^\W*(current|present|most recent|latest) (job )?(title|position|role)\W*$", re.I)),
    ("email", re.compile(r"e-?mail", re.I)),
    ("first_name", re.compile(r"first name|given name|forename|^\W*first\W*$", re.I)),
    ("last_name", re.compile(r"last name|surname|family name|^\W*last\W*$", re.I)),
    ("full_name", re.compile(r"^\W*(full |legal |your )*name\W*$", re.I)),
    # never the KIND of phone ("Phone Device Type") or its extension: those are not the number
    # ... nor its country / dial code ("Country Phone Code": the code only, never the number;
    # U.S. Bank, 2026-12-02: the number was planned into the code's list)
    ("phone", re.compile(r"^(?!.*\b(device type|phone type|telephone type|number type|type of (phone|telephone|device|number)"
                         r"|extension|ext|(country|phone|dial(l)?ing|calling|area) ?code|country phone)\b).*(phone|mobile|telephone|\bcell\b)", re.I)),
    ("linkedin", re.compile(r"linked\s?in", re.I)),
    ("github", re.compile(r"git\s?hub", re.I)),
    ("website", re.compile(r"website|portfolio|personal (site|url|page)|\bblog\b", re.I)),
    ("postal_code", re.compile(r"\bzip\b|postal|post code|postcode", re.I)),
    # (2026-12-24, AutoZone: County "DuPage" for Chicago 60615) the county of the person's ZIP code
    ("county", re.compile(r"^\W*(current |home )?county\b|\bcounty\W*$|\bcounty of residence\b", re.I)),
    ("city", re.compile(r"^\W*(current )?city\b|\bcity\W*$|\btown\b", re.I)),
    ("state", re.compile(r"^\W*(state|province|region)\b(?!\s+(your|why|the|any|how|what|whether|if|briefly|clearly|reasons?)\b)|state\s*/\s*province"
                         r"|\b(us |u\.s\. )?state (in which|where|that) you (currently )?(reside|live)"
                         r"|\bwhat (us |u\.s\. )?state do you (currently )?(reside|live) in|\bstate of residence", re.I)),
    # (2026-11-19) SuccessFactors' "Country/Region of Residence:*" too
    ("country", re.compile(r"^\W*(current |home |residence |resident )?country(\s*(/|or)\s*region)?( of (current )?residence)?\W*$", re.I)),
    ("address", re.compile(r"^\W*(street |home |mailing |current )?address( line 1)?\W*$|street", re.I)),
]


# (2026-11-19, Sidley and Home Depot on Workday) A candidate account's name came out "Kofi Kofi
# Gilbert Gilbert" and the street twice: the person's names go only in the boxes that ask for
# exactly them (never a middle, preferred, former or other name) and the street only in the first
# address line. Mirrored in extension/autofill_core.js and shell-electron/agent.js boxRefusal.
_NAME_PART = re.compile(r"middle|preferred|nick ?name|maiden|former|previous|prior|alias|suffix|prefix"
                        r"|other (first |last |given )?names?|birth ?name|pronunciation|phonetic", re.I)
_STREET_EXTRA = re.compile(r"line.?[2-9]\b|address.?[2-9]\b|\bapt\b|apartment|\bsuite\b", re.I)


_PREFERRED_NAME = re.compile(r"^\W*(preferred|chosen)\s+(first\s+|given\s+)?name\b|^\W*nick ?name\b|what (name )?should we call you"
                             r"|^\W*name you (go|prefer to go) by", re.I)
_NOT_PREFERRED = re.compile(r"last|family|sur ?name|pronoun|pronunciation|phonetic", re.I)
# (2026-12-24, Scopely on Greenhouse: "Preferred First Name*" was filled and "Preferred Last Name*"
# was left for the person) the preferred LAST name: the profile's last name, by the same rule
_PREFERRED_LAST = re.compile(r"^\W*(preferred|chosen)\s+(last|family|sur ?)\s*name\b", re.I)
# (2026-12-24, PayPal on Eightfold: "Country Phone Code*" was left by the plan, then picked as
# "U. S. Virgin Islands (+1)" by a typed search) the phone's country code question: the profile's
# country, as the list's own choice that names it ("United States of America (+1)"); never an area
# code, a postal code or the number itself
_PHONE_CODE_Q = re.compile(r"^\W*(phone\s+|mobile\s+|telephone\s+)?(country\s*(phone|calling|dial(l)?ing)?\s*code"
                           r"|(phone|mobile|telephone)\s*(country\s*)?code|dial(l)?ing\s+code|calling\s+code"
                           r"|country\s*(code\s*)?(for|of)\s*(your\s*)?(phone|mobile|telephone)( number)?)\W*$", re.I)


def phone_country(applicant: dict) -> str:
    """The country of the person's phone: the profile's country, else the United States for a US
    state on the profile (Kofi: Illinois, +1). "" when neither says."""
    a = applicant or {}
    c = str(a.get("country") or "").strip()
    if c:
        return countries.canonical(c) or c
    _full, code = _state_codes(str(a.get("state") or ""))
    return "United States" if code else ""


def phone_code_answer(label: str, options, applicant: dict) -> str | None:
    """The answer to a phone country-code question: the list's choice naming the profile's country
    (country_option, so "United States" never picks the Virgin Islands or the Minor Outlying
    Islands, which share +1), else, with no list read, the country's name for the box's own search.
    None when the label is no such question, the country is unknown, or the list names it unclearly."""
    if not _PHONE_CODE_Q.search(str(label or "")):
        return None
    c = phone_country(applicant)
    if not c:
        return None
    opts = [str(o) for o in (options or []) if str(o).strip()]
    if opts:
        return country_option(c, opts)
    return c


# (2026-12-24, Bluesight on Lever: "Please enter your address (Street Address, City, State, Zip
# Code)" got only "60615") one box that asks for the whole address: it names an address and two or
# more of its parts, or says full / complete / mailing address. Mirrored in
# extension/autofill_core.js fullAddress.
_ADDR_PARTS = (r"\bstreet\b", r"\bcity\b|\btown\b", r"\bstate\b|\bprovince\b", r"\bzip\b|postal|post ?code", r"\bcountry\b")
_FULL_ADDR = re.compile(r"\b(full|complete|whole|entire)( (home|mailing|postal|residential|street))? address\b", re.I)


def full_address(label: str) -> bool:
    """True for one box that asks for the whole address, street to zip."""
    lbl = clean_label(label)
    if not lbl or not re.search(r"\baddress\b", lbl, re.I) or _STREET_EXTRA.search(lbl):
        return False
    if _FULL_ADDR.search(lbl):
        return True
    return sum(1 for rx in _ADDR_PARTS if re.search(rx, lbl, re.I)) >= 2


def contact_key(label: str) -> str:
    """The placeholder key a contact field asks for ("" when it is not one)."""
    # (2026-12-14, Walmart) "Address Line 1 ( Required )": the required marker is form furniture,
    # not the question, and the anchored patterns below must read the label without it
    lbl = clean_label(label)
    if not lbl:
        return ""
    if full_address(lbl) and not _NOT_ME.search(lbl):
        return "address"
    for key, rx in _CONTACT[:2]:                  # the person's own current job ("Current company")
        if rx.search(lbl):
            return key
    if _NOT_ME.search(lbl):
        return ""
    for key, rx in _CONTACT[2:]:
        if rx.search(lbl):
            if key in ("first_name", "last_name", "full_name") and _NAME_PART.search(lbl):
                return ""
            if key == "address" and _STREET_EXTRA.search(lbl) and not re.search(r"street|line.?1\b", lbl, re.I):
                return ""
            return key
    return ""


_EEO = re.compile(r"gender|\bsex\b|race|ethnic|hispanic|latin[oax]|veteran|disab|sexual orientation"
                  r"|transgender|lgbt|queer|pronoun|first[- ]generation (professional|college|student)", re.I)
# The "decline to self-identify" choice in its usual wordings (autoapply/eeo.py, where the
# self-identification matching lives). Mirrored in shell-electron/agent.js DECLINE_RE.
_DECLINE = eeo.DECLINE
decline_option = eeo.decline_option

# Country questions: a saved country is matched to the form's own list by name and alias.
_COUNTRY_KEYS = frozenset({"@citizenship", "@citizenship2"})
# "...country of citizenship (if you are a citizen of more than one, list each)": every country.
_EACH = re.compile(r"more than one|list (each|all|them)|all (countries|citizenships)|each (country|citizenship)"
                   r"|dual|multiple", re.I)


def _country_answer(library, question: str) -> str:
    """The saved country for a citizenship question, by the list's own name; "" when nothing is
    saved or the saved words are not a country."""
    try:
        hit = library.lookup(question) if library is not None else None
    except Exception:          # noqa: BLE001 - nothing saved then
        hit = None
    return countries.canonical(str((hit or {}).get("answer") or "").strip())


def citizenship_text(label: str, library, first: str) -> str:
    """The answer to a free-text citizenship question: the saved country, and the second one as
    well when the question asks for each ("Ghana, Canada"). Only a second answer that is a
    country counts (never a "Yes" to a "Dual citizenship?" question)."""
    first = str(first or "").strip()
    if not first or library is None or not _EACH.search(str(label or "")):
        return first
    second = _country_answer(library, "Second country of citizenship")
    return f"{first}, {second}" if second and second.lower() != first.lower() else first


# A question that asks about permanent residence too ("country/region of citizenship or legal
# permanent residence"): the country of citizenship alone may not be its answer.
_RESIDENCE = re.compile(r"permanent resid|lawful permanent|legal permanent|green card|residen(ce|cy)", re.I)


def residence_withheld(label: str, work_auth: dict | None) -> bool:
    """True when a saved country of citizenship must not answer this question: it also asks
    for a permanent residence, and the person holds one somewhere (a green card, settled
    status...). Lam's export-control question wants the MOST RECENT of the two; only the person
    knows which that is."""
    lbl = str(label or "")
    if normalize(lbl) != "@citizenship" or not _RESIDENCE.search(lbl):
        return False
    for e in ((work_auth or {}).get("countries") or {}).values():
        if isinstance(e, dict) and e.get("status") in workauth.PERMANENT:
            return True
    return False


# (2026-11-19, Lam Research on Phenom) An export-control screen: "For the sole purpose of
# determining export licensing requirements, please provide your most recent country/region of
# citizenship or legal permanent residence. If your country/region is not listed please select
# Other." Its list holds only the controlled countries and Other. It is answered from the
# person's saved countries (and their permanent residence, when the question asks for it), never
# left as "no saved answer" because their country is not on the list.
_EXPORT = re.compile(r"export (licens|control|administration|regulation|compliance|purpose)|deemed export"
                     r"|\bitar\b|international traffic in arms|\bexport\b.{0,60}\b(citizen|nationalit)", re.I)
_EAR = re.compile(r"\bEAR\b")
_NOT_LISTED = re.compile(r"^\W*(other|others|other country|other countries|none of (the )?above|none|not listed"
                         r"|(my )?country( or region|/region)? (is )?not listed( above| here)?|all other countries"
                         r"|rest of (the )?world|not applicable)\W*$", re.I)


def export_question(label: str) -> bool:
    """A country-of-citizenship question asked for export control (EAR, ITAR, deemed exports)."""
    lbl = " ".join(str(label or "").split())
    return normalize(lbl) == "@citizenship" and bool(_EXPORT.search(lbl) or _EAR.search(lbl))


def permanent_countries(work_auth: dict | None) -> list[str]:
    """The countries where the person holds a permanent residence (a green card, settled status,
    permanent residency), by name; never "European Union", which is not one country."""
    out = []
    for cc, e in ((work_auth or {}).get("countries") or {}).items():
        if isinstance(e, dict) and e.get("status") in workauth.PERMANENT and cc in workauth.COUNTRY_NAMES and cc != "EU":
            name = countries.canonical(workauth.COUNTRY_NAMES[cc]) or workauth.COUNTRY_NAMES[cc]
            if name not in out:
                out.append(name)
    return out


def export_answer(label: str, options, library, work_auth: dict | None, *, partial: bool = False) -> str | None:
    """The answer to an export-control citizenship question, from the saved countries of
    citizenship and, when it asks for a permanent residence too and the person holds one, that
    residence (the more recent of the two: a permanent residence is gained after a citizenship).

    On a list: the country itself when the list names it, else the list's own "Other" / "Not
    listed" (only on a list read in full). In a text box: the countries, and the residence as
    "<country> (permanent resident)". None when nothing is saved."""
    if not export_question(label):
        return None
    first = _country_answer(library, "Country of citizenship")
    second = _country_answer(library, "Second country of citizenship")
    cits = [c for c in (first, second) if c]
    if second and first and second.lower() == first.lower():
        cits = [first]
    prs = permanent_countries(work_auth) if _RESIDENCE.search(str(label or "")) else []
    if not cits and not prs:
        return None
    opts = [str(o) for o in (options or []) if str(o).strip()]
    if opts:
        for c in (prs or cits):
            v = country_option(c, opts)
            if v:
                return v
        if partial:
            return None
        other = [o for o in opts if _NOT_LISTED.match(o)]
        return other[0] if other else None
    if prs:
        return "; ".join([f"{p} (permanent resident)" for p in prs] + (["citizen of " + ", ".join(cits)] if cits else []))
    return citizenship_text(label, library, cits[0]) if _EACH.search(str(label or "")) else ", ".join(cits[:1])


_CITIZEN_OF = re.compile(r"\bcitizen|nationality|\bnational of\b|\bnationals?\b", re.I)
# Beyond citizenship: residence, birth, travel. A "No" to one of those is not the person's to give.
_BEYOND = re.compile(r"resid|green card|born|birth|travel|visit|located|live[ds]? in|ordinarily|employ", re.I)


def listed_citizenship(question: str, library, options=(), field_type: str = "text") -> str | None:
    """The answer to a sanctions or export screen that names countries ("Are you a citizen of
    Cuba, Iran, North Korea, Syria, or the Crimea region of Ukraine?"), from the countries of
    citizenship the person saved: Yes when one of them is named; No only when their saved
    countries are all known, none is named, and the question asks about citizenship alone.
    Otherwise None (theirs to answer). Never from the work-authorization profile, which is
    about the job's country (workauth.classify leaves these out)."""
    q = str(question or "")
    if workauth.classify(q):
        return None                                       # the job's country: the profile answers
    named = countries.named_in(q)
    if workauth._SCREENING.search(q):
        named = [n for n in named if n != "United States"]     # the country imposing the embargo
    if not named or not _CITIZEN_OF.search(q) or library is None:
        return None
    first = _country_answer(library, "Country of citizenship")
    if not first:
        return None
    mine = {first}
    try:
        raw2 = str((library.lookup("Second country of citizenship") or {}).get("answer") or "").strip()
    except Exception:          # noqa: BLE001 - treated as unknown
        raw2 = "?"
    if raw2:
        second = countries.canonical(raw2)
        if not second:
            return None                                   # a second answer we cannot read: ask
        mine.add(second)
    if mine & set(named):
        yes = True
    elif _BEYOND.search(q):
        return None
    else:
        yes = False
    opts = [str(o) for o in (options or []) if str(o).strip()]
    t = str(field_type or "text").lower()
    if t == "checkbox":
        return "Yes" if yes else None
    if opts or t in ("select", "radio"):
        return workauth.pick_yes_no(yes, opts)
    return "Yes" if yes else "No"


# (2026-12-12, Thermo Fisher on Phenom) "Please indicate which, if any, where you are a citizen.":
# Cuba / Syria / North Korea / Iran / Sudan / None of these. The countries are the group's boxes,
# not the question's words: each country box is listed_citizenship's; the group's "none" box is
# ticked when every other box is a country and the saved citizenships are none of them.
_NONE_BOX = re.compile(r"^\W*(none( of (these|the above|them))?|not applicable|n/?a|neither)\W*$", re.I)


def none_of_listed(question: str, option: str, group, library) -> str | None:
    """"Yes" for the "None of these" box of a group whose other boxes all name countries, when the
    person's saved citizenships are all known and none of them is listed; else None (theirs)."""
    if not _NONE_BOX.match(str(option or "")):
        return None
    others = [str(o) for o in (group or []) if str(o).strip() and not _NONE_BOX.match(str(o))]
    if not others or not all(countries.named_in(o) for o in others):
        return None
    v = listed_citizenship(str(question or "").rstrip(" .?:") + ": " + ", ".join(others), library, (), "text")
    return "Yes" if v == "No" else None


_RESUME = re.compile(r"r[ée]sum[ée]|\bcv\b|curriculum", re.I)
_LETTER = re.compile(r"cover\s*letter|letter of (interest|motivation)|motivation(al)? letter", re.I)
# (2026-12-14, Turo on Workday) the documents a file box may ask for that are neither the resume nor
# the cover letter: such a box never gets this application's resume (kept the same as
# extension/autofill_core.js OTHER_DOC_RE)
_OTHER_DOC = re.compile(
    r"transcript|portfolio|writing sample|work sample|sample of (your )?work|code sample|design sample|case stud"
    r"|\breferences?\b|recommendation|\bphoto(graph)?s?\b|headshot|passport|driver'?s? licen[cs]e|\bid\b"
    r"|identification|identity document|certificat|diploma|licen[cs]e|\bvisa\b|work permit|\bi-?9\b|\bw-?2\b"
    r"|dd-?214|publication|thesis|dissertation|research statement|teaching statement|statement of purpose"
    r"|personal statement|proof of|\bessay\b|\bvideo\b", re.I)


def _doc_kind(text: str, own: bool) -> str:
    """The document some words name: "letter", "resume", "other" or "" (none). A box's OWN label
    that names the cover letter is the letter's (the rule since 2026-11-16); a line of its section
    that names the resume is the resume's, even beside a cover letter ("If you would like, please
    upload a cover letter along with your resume" over Turo's one box)."""
    t = str(text or "")
    first, second = ((_LETTER, "letter"), (_RESUME, "resume")) if own else ((_RESUME, "resume"), (_LETTER, "letter"))
    for rx, kind in (first, second):
        if rx.search(t):
            return kind
    return "other" if _OTHER_DOC.search(t) else ""


def file_kind(f: FormField) -> str:
    """Which document a file box takes: by its own label, else by its section's words top to bottom
    (the nearest heading first). "" when nothing says (Workday's "Upload a file (5MB max)" alone)."""
    k = _doc_kind(f.label or "", True)
    if k:
        return k
    for part in str(getattr(f, "context", "") or "").split("\n"):
        k = _doc_kind(part, False)
        if k:
            return k
    return ""


def resume_box(fields: list[FormField]) -> str:
    """(2026-12-14, the owner: "how can it not attach a resume !!!") The ref of the ONE file box that
    gets this application's resume, or "": the first box that asks for the resume (its label or its
    section), else the first required box that says nothing of what it takes, else the first such
    box. Never a cover letter's or another document's box, and never a box that says nothing while
    another box on the page already shows the resume (the resume is attached once)."""
    files = [f for f in fields if (f.type or "").lower() == "file"]
    kinds = {f.ref: file_kind(f) for f in files}
    named = [f for f in files if kinds[f.ref] == "resume"]
    if named:
        return named[0].ref
    blank = [f for f in files if kinds[f.ref] == "" and (getattr(f, "held", False) or not getattr(f, "held_elsewhere", 0))]
    if not blank:
        return ""
    return ([f for f in blank if f.required] or blank)[0].ref

# "Have you ever, or are you currently working at Gusto or Symmetry in any capacity?": a worked-here
# question that names the company instead of saying "this company". Never one about someone else
# ("Do you have a relative working at ...", "Do you know anyone who works at ...").
# (2026-12-12, Thermo Fisher on Phenom) "Are you currently a full time or part time employee at
# Thermo Fisher Scientific?", "Are you an agency worker or contractor at ...?": the noun reads as the
# verb does ("employee at", "contractor at", "team member with")
_WORKED_AT = re.compile(r"\b(work(ed|ing)?|been employed|employed|interned|contract(ed|ing)|employee|staff member|team member|contractor|(agency|contingent|temporary) worker)\b[^?]{0,40}?"
                        r"\b(at|for|by|with)\s+(?P<who>[^?]{2,80})", re.I)
# (2026-11-17, Phoenix Contact on Greenhouse) The "employee" wordings: "Are you a current or former
# Phoenix Contact employee?", "Phoenix Contact employee (current or former)", "Are you a former
# employee of Acme?".
_WHEN = r"(?:current|former|past|previous|prior|ex)"
_EMPLOYEE_OF = re.compile(
    r"\b" + _WHEN + r"(?:\s*(?:or|/|and)\s*" + _WHEN + r")?[\s-]+(?P<who>[^?()]{2,80}?)\s+"
    r"(?:employee|employment|contractor|intern|staff member|team member)s?\b"
    r"|^\W*(?P<who2>[^?()]{2,80}?)\s+(?:employee|contractor|intern)s?\s*\(\s*" + _WHEN
    + r"|\b" + _WHEN + r"(?:\s*(?:or|/|and)\s*" + _WHEN + r")?\s+(?:employee|contractor|intern)s?\s+(?:of|at|with|for)\s+"
    r"(?P<who3>[^?()]{2,80})", re.I)
# (2026-11-19, Ochsner on Workday) "companies, partners, or affiliates" is the employer's own group,
# never someone else: only a lone "partner" (a domestic partner) is.
_SOMEONE_ELSE = re.compile(r"relative|related|family|friend|spouse|anyone|someone|know|refer|\bpartner\b(?!s)", re.I)
_CO_SUFFIX = re.compile(r"\b(inc|incorporated|llc|l l c|llp|l l p|pllc|lp|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa"
                        r"|group|holdings?|technologies|labs|usa|u s a|north america|americas|international|global)\b", re.I)
# "Why do you want to work at Acme?", "Would you like to work for Acme?": a wish, not a history.
_WISH = re.compile(r"\bwhy\b|\b(want|like|love|wish|hope|plan|excited|eager|interested in|choose|chose)\b[^?]{0,12}"
                   r"\b(to )?(work|join|working)\b", re.I)
# A question with no "you" that still asks the person ("Previously employed by Acme?").
_LEADS = re.compile(r"^\W*(previously|formerly|former|current|past|prior|ever|employed|worked|have|are|were)\b", re.I)


def _company_core(company: str) -> str:
    return _n(_CO_SUFFIX.sub(" ", _n(company)))


def names_company(label: str, company: str) -> bool:
    """True when ``label`` names ``company`` (its name without the Inc / LLC / USA) and is not
    about someone else (a relative, a referral)."""
    core = _company_core(company)
    return len(core) >= 3 and not _SOMEONE_ELSE.search(str(label or "")) \
        and bool(re.search(r"\b" + re.escape(core) + r"\b", _n(label)))


# "Have you worked for Acme or any of our companies in the past?" (a Workday form, 2026-11-18):
# "our companies" is the employer asking about itself and its group, whatever name the record holds.
_OURS = re.compile(r"\b(our|its|their) (family of |group of |affiliated |related |subsidiary |parent )?"
                   r"(compan(y|ies)|affiliates?|subsidiar(y|ies)|brands|entities|businesses|banks|firms?)\b", re.I)
# A first word that names no one ("First National Bank", "American Express"): never a match alone.
_COMMON_FIRST = frozenset("first american national general united new the bank north south east west global "
                          "international advanced applied pacific atlantic central capital".split())


def _names(core: str, who: str) -> bool:
    """Does ``who`` (the words after "worked for") name the company ``core``: its whole name, or
    its distinctive first words the way a form shortens it ("Acme" for "Acme Financial")."""
    w, parts = _n(who), core.split()
    if not core or not w:
        return False
    for n in range(len(parts), 0, -1):
        head = " ".join(parts[:n])
        if n == 1 and (len(head) < 4 or head in _COMMON_FIRST) and len(parts) > 1:
            break
        if n < len(parts) and len(head) < 4:
            break
        if re.search(r"\b" + re.escape(head) + r"\b", w):
            return True
    return False


def worked_here_question(label: str, company: str) -> bool:
    """True when ``label`` asks whether the person works or worked at ``company`` by its name:
    "Have you ever worked at Gusto", "Are you a current or former Phoenix Contact employee?",
    "Previously employed by Acme?", "Have you worked for Acme before?"; by its short name ("Acme"
    for a record that says "Acme Financial Corporation"); or as the employer's own group ("Have
    you worked for Acme or any of our companies in the past?"). Never a question about someone
    else ("Are you related to a current Acme employee?")."""
    lbl, core = str(label or ""), _company_core(company)
    if len(core) < 3 or _SOMEONE_ELSE.search(lbl) or _WISH.search(lbl):
        return False
    has = lambda who: bool(who) and (_names(core, who) or bool(_OURS.search(who)))  # noqa: E731
    for m in _EMPLOYEE_OF.finditer(lbl):
        if has(m.group("who") or m.group("who2") or m.group("who3")):
            return True
    if not (re.search(r"\b(have|are|were|did|do) you\b", lbl, re.I) or _LEADS.search(lbl)):
        return False
    return any(has(m.group("who")) for m in _WORKED_AT.finditer(lbl))


# "Are you currently employed by any of the following Acme companies, partners, or affiliates?":
# the CURRENT job only, never the history (2026-11-19, Ochsner on Workday).
_CURRENTLY = re.compile(r"\b(currently|presently|now|at present)\b[^?]{0,30}\b(employed|working|work|an employee|employee|staff member|team member)\b"
                        r"|\b(current|present) (employee|staff member|team member)\b", re.I)


def currently_here_question(label: str, company: str) -> bool:
    """True for "are you CURRENTLY employed by <company or its group>?": answered from the
    person's current job, never from the rest of their history."""
    lbl = str(label or "")
    return bool(_CURRENTLY.search(lbl)) and not re.search(r"\b(former|previously|ever|before|past|prior)\b", lbl, re.I) \
        and worked_here_question(lbl, company)


def asks_worked_here(label: str, company: str, confirm=None) -> bool:
    """"Have you worked here before?" for THIS company: a wording the rule knows, or one the label
    mapper matched to @previously_worked that names the company (then the person's answer for
    the company, or their work history, answers it without a one-tap confirm)."""
    if worked_here_question(label, company):
        return True
    return (confirm or {}).get(label) == "@previously_worked" and names_company(label, company)


# ---- (2026-12-02, the owner on U.S. Bank: "have I not answered all these questions already!") ----
# A question that names the employer being applied to ("Do you have an immediate family member
# employed by U.S. Bank?") asks every employer's version of itself. For matching, the employer's
# name becomes a placeholder, so an answer given at one employer ("Are any of your relatives
# presently employed by Sidley Austin LLP?" No) answers the same question at another. Never the
# facts that belong to ONE company: worked here, applied here, interviewed here.
EMPLOYER = "this company"
_SUFFIX_TAIL = r"(?:[\s,]+(?:inc|incorporated|llc|l\.l\.c|llp|l\.l\.p|pllc|lp|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|n\.a|na)\b\.?)*"


def employer_neutral(label: str, company: str) -> str:
    """``label`` with the name of ``company`` (whole, or the distinctive first words a form
    shortens it to) replaced by "this company". Unchanged when it does not name the company."""
    lbl, parts = str(label or ""), _company_core(company).split()
    if not lbl or not parts:
        return lbl
    for n in range(len(parts), 0, -1):
        head = parts[:n]
        if n == 1 and (len(head[0]) < 4 or head[0] in _COMMON_FIRST) and len(parts) > 1:
            break
        if n < len(parts) and len(" ".join(head)) < 4:
            break
        rx = re.compile(r"(?<![A-Za-z0-9])(?:the\s+)?" + r"[\W_]*".join(re.escape(w) for w in head)
                        + r"(?![A-Za-z0-9])\.?" + _SUFFIX_TAIL + r"(?:'s)?", re.I)
        if rx.search(lbl):
            out = rx.sub(lambda m: EMPLOYER + ("'s" if m.group(0).lower().endswith("'s") else ""), lbl)
            return " ".join(out.split())
    return lbl


def one_company_fact(label: str, company: str) -> bool:
    """True for a fact about the person and ONE company, never carried to another employer:
    worked here before, applied here before, interviewed here before."""
    lbl = str(label or "")
    for co in (company, EMPLOYER):
        if co and (worked_here_question(lbl, co) or commonsense.applied_question(lbl, co)):
            return True
    return False


def names_any_employer(label: str, ctx) -> bool:
    return employer_neutral(label, ctx.company) != str(label or "")


def about_people_there(label: str) -> bool:
    """A question about someone else at the employer (a relative, anyone the person knows): a No
    holds at every employer, a Yes belongs to the one it was given for."""
    return bool(commonsense.relatives_question(label) or _SOMEONE_ELSE.search(str(label or "")))


def _is_no(answer) -> bool:
    return bool(re.match(r"^\W*no\b", str(answer or ""), re.I))


def generalized(label: str, ctx) -> dict | None:
    """The person's own answer to this question as another employer asked it: the saved rows are
    read with every known employer's name as the placeholder (``ctx.employers`` and this
    company), and matched by the library's own normalized wording. A question about relatives at
    the employer also takes the newest answer to any wording of it. None when nothing fits, for a
    one-company fact, and for a Yes about people there."""
    lib = ctx.library
    if lib is None or not hasattr(lib, "list") or one_company_fact(label, ctx.company):
        return None
    mine = employer_neutral(label, ctx.company)
    if mine == label and EMPLOYER not in _n(label) and not commonsense.relatives_question(label):
        return None
    want = normalize(mine)
    rel = commonsense.relatives_question(mine)
    names = [c for c in dict.fromkeys([ctx.company, *(getattr(ctx, "employers", ()) or ())]) if str(c or "").strip()]
    best = None
    try:
        rows = lib.list()
    except Exception:          # noqa: BLE001 - nothing to generalize from
        return None
    for r in rows:
        q, a = str(r.get("question") or ""), str(r.get("answer") or "").strip()
        if r.get("source") != "you" or not a or str(r.get("key") or "").startswith("@"):
            continue
        qn = q
        for c in names:
            qn = employer_neutral(qn, c)
            if qn != q:
                break
        same = normalize(qn) == want and (qn != q or EMPLOYER in _n(q))
        if not same and not (rel and commonsense.relatives_question(q)):
            continue
        if one_company_fact(q, "") or any(one_company_fact(q, c) for c in names):
            continue
        if best is None or float(r.get("updated_at") or 0) > float(best.get("updated_at") or 0):
            best = r
    if best is None:
        return None
    if about_people_there(mine) and not _is_no(best["answer"]):
        return None                                # a Yes was about that employer only
    return best


# "Do you currently reside in one of the following locations?" with places as the choices
# ("Yes - Denver, CO", "Yes - New York, NY", "No - None of the above").
_RESIDE_Q = re.compile(r"\b(reside|live|living|located|based)\b.{0,40}\b(following|these|listed|any of|one of)\b", re.I)
_NONE_OF = re.compile(r"\bnone of (the|these)\b|^no\b|\bnot in (any|one)\b|\bother location\b")


def lives_in_named_place(label: str, applicant: dict) -> bool:
    """True when a question about where the person lives (or will live) names their own city or
    state in its words ("... any of these places: Chicago, Illinois; North Dakota; ...")."""
    q = str(label or "")
    if not re.search(r"\b(live|living|reside|residing|resident|located|based)\b", q, re.I):
        return False
    nq = _n(q)
    city = _n((applicant or {}).get("city") or "")
    if city and re.search(r"\b" + re.escape(city) + r"\b", nq):
        return True
    name, code = _state_codes(str((applicant or {}).get("state") or ""))
    return bool(name and re.search(r"\b" + re.escape(name) + r"\b", nq))


def residence_option(label: str, options, applicant: dict) -> str | None:
    """The choice that says where the person lives, from the profile's city and state: the option
    naming their city, else the one "No / None of the above" when no option names their city or
    their state. None when the profile has no city or the choices are unclear (theirs to answer)."""
    opts = [str(o) for o in (options or []) if str(o).strip()]
    if not opts or not _RESIDE_Q.search(str(label or "")):
        return None
    city = _n((applicant or {}).get("city") or "")
    state = _n((applicant or {}).get("state") or "")
    if not city:
        return None
    named = [o for o in opts if re.search(r"\b" + re.escape(city) + r"\b", _n(o)) and workauth.polarity(o) is not False]
    if named:
        return named[0] if len(named) == 1 else None
    if state and any(re.search(r"\b" + re.escape(state) + r"\b", _n(o)) for o in opts):
        return None                                   # their state is listed: only they know
    no = [o for o in opts if _NONE_OF.search(_n(o))]
    return no[0] if len(no) == 1 else None


# Where the person LIVES, in any wording: "Where in the US do you currently reside?" (Upgrade,
# Greenhouse, 2026-11-17), "Where are you located?", "Current location", "Which state do you live
# in?", "City and state of residence". It is on the profile, so it is never the person's to type
# again. Not an office pick (_OFFICE_Q), not "one of the following locations" (residence_option),
# never relocation, a willingness, a permanent residence status or a work location.
_LIVE_Q = re.compile(
    r"\bwhere\b.{0,30}\b(reside|live|living|located|based)\b"
    r"|\b(which|what) (city|state|metro|area|region|country)\b.{0,30}\b(reside|live|living|located|based)\b"
    r"|\bcurrent(ly)? (location|residence|city|state|address)\b"
    r"|\b(city|state|location),? (and|&|/) (state|country)\b.{0,20}\b(residence|you (live|reside))\b"
    r"|\b(city|state|place) of residence\b|\bresidential location\b", re.I)
_NOT_LIVE = re.compile(r"relocat|willing|open to|permanent resid|green card|citizen|visa|work (from|location)"
                       r"|office|applying|commut|travel|prefer", re.I)


def _state_codes(state: str) -> tuple[str, str]:
    """(full name, two-letter code) for a US state given either form, lowercased; ("", "") if unknown."""
    from tailoring.conform import _US_STATES
    st = _n(state)
    if not st:
        return "", ""
    for full, code in _US_STATES.items():
        if st == full or st == code.lower():
            return full, code.lower()
    return st, ""


def where_you_live(label: str, options, applicant: dict, field_type: str = "") -> str | None:
    """The answer to a question about where the person lives, from the profile's city and state.
    Free text: "City, ST". A list: the one choice naming their city, else the one naming their
    state (full name or code), else None (the choices are unclear: theirs). None when the label is
    not about where they live or the profile has no city."""
    lbl = str(label or "")
    if not _LIVE_Q.search(lbl) or _NOT_LIVE.search(lbl) or _RESIDE_Q.search(lbl):
        return None
    city_raw = str((applicant or {}).get("city") or "").strip()
    if not city_raw:
        return None
    full, code = _state_codes(str((applicant or {}).get("state") or ""))
    opts = [str(o) for o in (options or []) if str(o).strip()]
    if not opts:
        if field_type in ("select", "radio", "checkbox", "combobox"):
            return None                                   # a list we could not read: theirs
        st = code.upper() if code else str((applicant or {}).get("state") or "").strip()
        return f"{city_raw}, {st}" if st else city_raw
    city = _n(city_raw)
    hit = [o for o in opts if re.search(r"\b" + re.escape(city) + r"\b", _n(o))]
    if len(hit) == 1:
        return hit[0]
    if hit:
        return None
    hit = [o for o in opts if (full and re.search(r"\b" + re.escape(full) + r"\b", _n(o)))
           or (code and re.search(r"(^|[\s,(-])" + re.escape(code) + r"($|[\s,)-])", _n(o)))]
    return hit[0] if len(hit) == 1 else None


# "Which location are you applying for?", "...a hybrid schedule from one of the locations below?
# If so, please select one." (Lever at CrossCountry, 2026-11-16): an office pick, answered from the
# profile's city when one choice names it.
_OFFICE_Q = re.compile(
    r"\bwhich (office|location|city|site)\b|\blocation (are you|you are|you're) applying\b"
    r"|\bpreferred (office|work )?location\b|\b(office|location) (preference|you would like)\b"
    r"|\bfrom one of (the|these|our) (locations|offices|cities|sites)\b"
    r"|\bselect (one|a|your)( preferred)? (location|office)\b"
    # (2026-12-08, Microsoft Careers) "Where would you like to apply for <the job>?" (a location list)
    r"|\bwhere would you like to (apply|work)\b", re.I)
_CITY_ABBR = {"new york": ("nyc", "ny"), "washington": ("dc", "d c"), "los angeles": ("la",),
              "san francisco": ("sf",)}


def office_option(label: str, options, applicant: dict) -> str | None:
    """The office choice that names the person's own city (profile), else the one "None of these"
    choice when the question offers it and no choice names their city. None when the profile has
    no city or the choices are unclear (theirs to answer)."""
    opts = [str(o) for o in (options or []) if str(o).strip()]
    if not opts or not _OFFICE_Q.search(str(label or "")):
        return None
    # (2026-12-08, Microsoft Careers: "Only 1 location available", and Maud handed it over) the one
    # place the job is offered in is the place applied for
    if len(opts) == 1 and not _NONE_OF.search(_n(opts[0])):
        return opts[0]
    city = _n((applicant or {}).get("city") or "")
    if not city:
        return None
    names = (city,) + _CITY_ABBR.get(city, ())
    named = [o for o in opts if any(re.search(r"\b" + re.escape(c) + r"\b", _n(o)) for c in names)
             and not _NONE_OF.search(_n(o))]
    if len(named) == 1:
        return named[0]
    if named:
        return None
    no = [o for o in opts if _NONE_OF.search(_n(o))]
    return no[0] if len(no) == 1 else None


# A free-text box asking for the visa or sponsorship details ("please specify your current visa
# type and any future sponsorship needs"): the profile's one-sentence status, workauth.note.
_VISA_DETAIL = re.compile(
    r"\b(specify|describe|explain|details?|provide|tell us|elaborate|list)\b.{0,80}\b(visa|sponsorship|immigration|work (authori[sz]ation|permit|status))\b"
    r"|\b(visa|sponsorship|immigration)\b.{0,60}\b(details?|specify|explain|describe)\b", re.I)


def visa_detail_text(label: str, t: str, wa: dict | None, job_country: str = "US") -> str | None:
    """The person's own status sentence for a visa-details text box, else None."""
    if (t or "text").lower() not in ("text", "textarea") or not _VISA_DETAIL.search(str(label or "")):
        return None
    return workauth.note(wa, job_country) or None


# --------------------------------------------------------------------------- option matching
def _n(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9+#$ ]+", " ", str(s or "").lower())).strip()


# Words that add nothing to a choice: "Online job board" says what "Job board" says, and
# "Bachelor's degree" what "Bachelor" says. Any other word an option has beyond the answer's is a
# qualifier the answer did not give ("College" in "College Job Board"). Mirrored in
# extension/autofill_core.js NEUTRAL_WORDS and extension/agent_view.js.
_NEUTRAL = frozenset("a an the and or s job jobs online internet web website websites site sites posting postings "
                     "general etc eg ie degree".split())

# "How did you hear about us?": choices that name no particular source, best first. A saved
# answer no choice says the same as lands on one of these, never on a choice that adds a source
# the person did not give ("College Job Board" for "Job board", Phoenix Contact on Greenhouse,
# 2026-11-05). The job board ones only for an answer that is itself a board or the web.
_GENERIC_BOARD = re.compile(r"^((online|internet|web) )?job (board|site|website|posting)s?( (site|website))?$"
                            r"|^(online|internet|web) (job )?(board|site|posting|search)s?$|^(the )?(internet|online|web|websites?)$")
# The catch-all board of a list that names boards one by one ("Job Board: Indeed", ..., "Other Job
# Board"; a Workday form, 2026-11-18): "other" names no source, so it is generic too, after a plain one.
_OTHER_BOARD = re.compile(r"^other ((online|internet|web) )?job (board|site|website|posting)s?$"
                          r"|^((online|internet|web) )?job (board|site|website|posting)s? other$")
_GENERIC_OTHER = re.compile(r"^other( source| sources| please specify)?$")
# Job boards by name, the general ones first (generic_source's last resort for a "Job board" answer).
_NAMED_BOARDS = ("indeed", "glassdoor", "ziprecruiter", "monster", "careerbuilder", "simplyhired", "dice",
                 "handshake", "wellfound", "angellist", "built in", "linkedin", "linkedin jobs")
_BOARDISH = frozenset("job jobs board boards online internet web website websites site sites posting postings "
                      "search engine".split())


def adds_qualifier(answer: str, option: str) -> bool:
    """Does ``option`` carry a word ``answer`` does not, other than a neutral one? ("College Job
    Board" for "Job board": yes. "Online job board": no.)"""
    have = set(_n(answer).split())
    return any(w not in have and w not in _NEUTRAL for w in _n(option).split())


def generic_sources(answer: str, options) -> list:
    """For a how-did-you-hear question: the choices that name no particular source, best first,
    when no choice says the same as the saved answer. For an answer that is itself a job board
    or the web: 1. a generic job board or "Internet" choice ("Job board", "Job Sites"), 2. the
    list's catch-all board ("Other Job Board"), 3. "Other", 4. a general job board the list
    names by its exact name (never "Built In Colorado"). For any other answer: "Other" only.
    Never a choice that adds a source the person did not give ("College Job Board"). Mirrored in
    extension/autofill_core.js genericSources and extension/agent_view.js."""
    opts = [str(o) for o in (options or []) if str(o).strip()]
    words = set(_n(answer).split())
    boardish = bool(words) and words <= _BOARDISH
    out = []
    if boardish:
        out += [o for o in opts if _GENERIC_BOARD.match(_n(o))]
        out += [o for o in opts if _OTHER_BOARD.match(_n(o))]
    out += [o for o in opts if _GENERIC_OTHER.match(_n(o))]
    if boardish:
        # (2026-11-16, Gusto on Greenhouse: LinkedIn, Glassdoor, Indeed, Facebook, ... and no "Job
        # board" or "Other") A job-board answer on a list of named sources only: the closest is a
        # job board the list names, the general boards first.
        for board in _NAMED_BOARDS:
            out += [o for o in opts if _n(o) == board]
    seen, uniq = set(), []
    for o in out:
        if o not in seen:
            seen.add(o)
            uniq.append(o)
    return uniq


def generic_source(answer: str, options) -> str | None:
    """The first of generic_sources, None when the list has none (the person is asked)."""
    got = generic_sources(answer, options)
    return got[0] if got else None


def match_option(answer: str, options, *, strict: bool = False) -> str | None:
    """The option a saved text answer names: equal after normalizing, else the one option the
    answer and the option share as a prefix; a Yes/No answer picks the option that says it.
    None when no single option fits (the field is then left for the person).

    ``strict`` (a SAVED answer meeting the page's choices, literal_for): a shared prefix counts
    only when the option adds no qualifier ("Bachelor" is "Bachelor's degree"; "Job board" is
    not "Job board for students"), and an option that holds the answer's words plus only
    neutral ones counts too ("Online job board"). Never an option that adds a qualifier the
    answer did not have, the way "College Job Board" was picked for "Job board"."""
    opts = [str(o) for o in (options or []) if str(o).strip()]
    a = _n(answer)
    if not opts or not a:
        return None
    eq = [o for o in opts if _n(o) == a]
    if eq:
        return eq[0]
    yn = {"yes": True, "no": False, "y": True, "n": False, "true": True, "false": False}.get(a)
    if yn is not None:
        return workauth.pick_yes_no(yn, opts)
    pre = [o for o in opts if _n(o) and (_n(o).startswith(a) or a.startswith(_n(o)))]
    if strict:
        pre = [o for o in pre if not adds_qualifier(a, o)]
    if len(pre) == 1:
        return pre[0]
    if strict and not pre:
        same = [o for o in opts if set(a.split()) <= set(_n(o).split()) and not adds_qualifier(a, o)]
        if len(same) == 1:
            return same[0]
    return None


def eeo_option(answer: str, options, key: str = "", answers: dict | None = None, question: str = "") -> str | None:
    """The option a saved self-identification answer names: the same words, else (for a known
    question ``key``) the option that makes the same choice in the form's own words ("Male" is
    "Man", "No" is "No, I do not have a disability..."; autoapply/eeo.py), else the page's own
    decline choice for a saved decline ("I don't wish to answer" is Workday's "I do not wish to
    answer" and Lever's "Decline to self-identify"). Never the Yes/No or shared-prefix guesses of
    match_option: a plain "Yes" is not "I identify as a protected veteran", and "Yes, I have a
    disability" is not "Yes, I need an accommodation". ``answers`` ({key: answer}) carries the
    other self-identification answers a combined race and ethnicity list needs, and
    ``question`` the words of the question (a plain No only answers "Are you a protected
    veteran?")."""
    got = dict(answers or {})
    if key and str(answer or "").strip():
        got[key] = str(answer).strip()
    if key:
        return eeo.choose(key, options, got, question=question)
    opts = [str(o) for o in (options or []) if str(o).strip()]
    a = _n(answer)
    if not opts or not a:
        return None
    eq = [o for o in opts if _n(o) == a]
    if eq:
        return eq[0]
    if _DECLINE.search(str(answer)):
        return decline_option(opts)
    return None


def literal_for(key: str, text: str, options) -> str | None:
    """A saved answer on a choice field: a country by name or alias on a country question,
    else the option that says the same (match_option, strict: never one that adds a qualifier),
    else, on a how-did-you-hear question, the choice that names no particular source
    (generic_source). None leaves the field for the person."""
    if key in _COUNTRY_KEYS:
        v = country_option(text, options)
        if v:
            return v
    v = match_option(text, options, strict=True)
    if v is None:
        v = path_option(text, options)
    if v is None and key == "@heard_about" and str(text or "").strip():
        v = generic_source(text, options)          # (never for nothing saved: 2026-12-11)
    if v is None:
        v = range_option(text, options)
    return v


# (2026-12-02, U.S. Bank's "compensation expectations" list: "Under $25,000", "$25,000-$29,999", ...)
# A saved number on a list of ranges: the range that holds it (common sense). Also years ("3-5
# years", "10+ years"). None when the answer has no number or no range holds it.
_NUM = re.compile(r"\d[\d,]*(?:\.\d+)?\s*[kK]?")


def _nums(t: str) -> list:
    out = []
    for m in _NUM.finditer(str(t or "")):
        raw = m.group(0).strip()
        k = raw[-1:] in ("k", "K")
        try:
            v = float(raw.rstrip("kK").replace(",", "").strip())
        except ValueError:
            continue
        out.append(v * 1000 if k else v)
    return out


def range_option(answer: str, options) -> str | None:
    have = _nums(answer)
    if not have:
        return None
    val = max(have) if re.search(r"\b(up to|max|at most)\b", str(answer), re.I) else min(have)
    hits = []
    for o in [str(x) for x in (options or []) if str(x).strip()]:
        ns = _nums(o)
        lo_txt = re.search(r"\b(under|less than|below|up to|fewer than)\b|^\s*<", o, re.I)
        hi_txt = re.search(r"\b(or more|and (above|up|over)|or (above|higher)|over|above|plus)\b|\+\s*$|\d\s*\+", o, re.I)
        if len(ns) >= 2:
            lo, hi = min(ns[:2]), max(ns[:2])
            if lo <= val <= hi:
                hits.append(o)
        elif len(ns) == 1:
            n = ns[0]
            if lo_txt and val < n:
                hits.append(o)
            elif hi_txt and val >= n:
                hits.append(o)
    return hits[0] if len(hits) == 1 else None


PATH_SEP = " > "


def path_option(answer: str, options) -> str | None:
    """A nested list's choice by its own name (2026-12-01, Workday's "How Did You Hear About Us?"
    on an NVIDIA application: categories first, the choice under one of them). The form read gives
    such a list's choices as "Category > Choice" paths (extension/autofill_core.js nestedPaths);
    the saved answer "LinkedIn" is the path whose last part says the same (strict, as
    match_option), the page then opens the category and picks it. None when no path's choice
    does."""
    paths = [str(o) for o in (options or []) if PATH_SEP in str(o)]
    if not paths:
        return None
    leaves = [p.rsplit(PATH_SEP, 1)[1].strip() for p in paths]
    got = match_option(answer, leaves, strict=True)
    if got is None:
        return None
    return paths[leaves.index(got)]


# The boards a job's source names (sourcing feeds), as a how-did-you-hear list words them; a feed
# that is a company's own careers site (an ATS) is "company site". An aggregator SponsorJobs reads
# is not where the person found the job: they found it on SponsorJobs, which no list names.
_SOURCE_BOARDS = {"linkedin": "LinkedIn", "indeed": "Indeed", "glassdoor": "Glassdoor", "ziprecruiter": "ZipRecruiter",
                  "dice": "Dice", "monster": "Monster", "handshake": "Handshake", "builtin": "Built In",
                  "wellfound": "Wellfound", "careerbuilder": "CareerBuilder", "simplyhired": "SimplyHired"}
_COMPANY_FEEDS = {"greenhouse", "lever", "ashby", "workable", "smartrecruiters", "recruitee", "workday", "career",
                  "careers", "company", "icims", "successfactors", "taleo", "jobvite", "bamboohr", "amazon"}
_COMPANY_SITE = re.compile(r"\b(company|corporate|employer|career|careers)('?s)? ?(web ?site|site|page|portal)\b|^\W*(our|company) (web ?site|careers)\W*$", re.I)


# (2026-12-03, Mass General Brigham on Workday) a job found on the employer's OWN career site (the
# app's Workday, career-site and Amazon feeds) was heard of on the employer's website, never a job
# board: its website category ("Our Web Site"), then the leaf that names the employer ("Mass General
# Brigham Career Website"). Greenhouse, Lever and the boards stay job boards.
_EMPLOYER_FEEDS = {"workday", "careersite", "career", "careers", "company", "amazon", "amazonjobs", "successfactors",
                   "taleo", "icims"}
_OWN_SITE_CAT = re.compile(r"\b(our|company|corporate|employer'?s?)\s+(web ?site|careers?( site| page| website)?)\b"
                           r"|\bcareers? (web ?site|site|page|portal)\b|\b(web ?site|careers? site)\b"
                           r"|\b[a-z0-9-]+\.jobs\b", re.I)   # (2026-12-03) an employer's own .jobs site: "Amazon.jobs"


def _words(s: str) -> set:
    return {w for w in re.findall(r"[a-z0-9]+", str(s or "").lower()) if len(w) >= 3 and w not in ("the", "and", "inc", "llc", "corp")}


def _own_site(options, company: str = "") -> str | None:
    """The choice that means the employer's own website, the one naming the employer first."""
    hits = [o for o in options if _OWN_SITE_CAT.search(o)]
    if not hits:
        return None
    cw = _words(company)
    named = [o for o in hits if cw and len(cw & _words(o)) >= max(1, min(2, len(cw)))]
    return (named or hits)[0]


def _own_site_path(opts, company: str = "") -> str | None:
    """A "Category > Choice" path whose choice is the employer's own site (Amazon.jobs)."""
    paths = [o for o in opts if PATH_SEP in o]
    leaf = _own_site([o.split(PATH_SEP, 1)[1].strip() for o in paths], company)
    return next((o for o in paths if o.split(PATH_SEP, 1)[1].strip() == leaf), None) if leaf else None


def heard_is_own_site(options, source: str = "", company: str = "") -> bool:
    """(2026-12-03, Amazon: the site kept "Job Posting > LinkedIn.com" from an earlier application of
    a job sourced from Amazon's own feed) The job came from the employer's own site and the list says
    so: the answer is a fact about this application, so it corrects a different one the site kept."""
    src = str(source or "").strip().lower().split(":", 1)[0]
    opts = [str(o) for o in (options or []) if str(o).strip()]
    top = [o for o in opts if PATH_SEP not in o]
    return src in _EMPLOYER_FEEDS and bool(top) and (_own_site(top, company) is not None or _own_site_path(opts, company) is not None)


def heard_listed(pick: str, saved: str, specify: bool = False) -> bool:
    """Is the list's pick the saved "how did you hear" answer itself (the same words, or the saved
    words inside a longer choice: "University Job Board" in "Job Boards > University Job Board")?
    A fuzzy stand-in ("Other" for "Capital One Event") is not. With ``specify`` (the planner, which
    also fills the box after it), an "Other (please specify)" whose box then says the saved words
    is (Meriton, 2026-11-26)."""
    a, p = _n(saved), _n(pick)
    return bool(a) and (a == p or a in p or (specify and bool(_OTHER_SPECIFY.search(str(pick or "")))))


_OTHER_SPECIFY = re.compile(r"\bother\b.*\b(specify|explain|describe)\b", re.I)


def heard_answer(options, source: str = "", company: str = "") -> str | None:
    """How the person heard about the job, by common sense (2026-12-02, the owner: "isn't the
    answer to how did you hear about us common sense!"): the choice meaning a job board or online
    listing, and on a two-level list (Workday: "Job Boards" opens LinkedIn, Indeed, ..., Other) the
    board the job came from when listed, else that category's "Other" (SponsorJobs is never
    listed). Options are the form read's: first-level choices and "Category > Choice" paths. None
    when no choice means a job board."""
    opts = [str(o) for o in (options or []) if str(o).strip()]
    top = [o for o in opts if PATH_SEP not in o]
    src = str(source or "").strip().lower().split(":", 1)[0]
    if src in _EMPLOYER_FEEDS and top:
        own = _own_site(top, company)
        if own:
            leaves = [o.split(PATH_SEP, 1)[1].strip() for o in opts if o.startswith(own + PATH_SEP)]
            if not leaves:
                return own
            leaf = _own_site(leaves, company) or next((x for x in leaves if len(_words(company) & _words(x)) >= 1), None)
            return own + PATH_SEP + leaf if leaf else own
        # (2026-12-03, Amazon) the employer's own site one level down ("Job Posting > Amazon.jobs")
        deep = _own_site_path(opts, company)
        if deep:
            return deep
    cat = literal_for(commonsense.HEARD_KEY, commonsense.HEARD_DEFAULT, top) if top else None
    if not cat:
        return None
    leaves = [o.split(PATH_SEP, 1)[1].strip() for o in opts if o.startswith(cat + PATH_SEP)]
    if not leaves:
        return cat                                  # one level, or its choices not read: the page picks under it
    board = _SOURCE_BOARDS.get(src, "")
    pick = None
    if board:
        pick = next((x for x in leaves if _n(x) == _n(board)), None)
    elif src in _COMPANY_FEEDS:
        pick = next((x for x in leaves if _COMPANY_SITE.search(x)), None)
    if pick is None:
        # (2026-12-03) only a catch-all ("Other Job Board", "Internet"), never another named board the
        # job was not on: with none, the category alone (the page goes back for another category)
        pick = next((x for x in generic_sources(commonsense.HEARD_DEFAULT, leaves)
                     if re.search(r"\bother\b|\bjob ?boards?\b|\binternet\b|\bonline\b|\bweb\b", x, re.I)), None)
    return cat + PATH_SEP + pick if pick else cat


HEARD_TEXT = "SponsorJobs"
# a list's own "Other" row, however worded ("Other Job Board", "Job Board - Other"); the page's
# OTHER_ROW_RE (extension/autofill_core.js) is the same
_OTHER_CHOICE = re.compile(r"^\W*others?\b|[-\u2013\u2014:/(]\s*others?\W*$", re.I)
_ONLINE_CHOICE = re.compile(r"\bjob ?boards?\b|\binternet\b|\bonline\b|\bweb\b", re.I)
# a named site, a person or the employer's own: never the general choice
_NAMED_SOURCE = re.compile(r"indeed|linked ?in|glassdoor|zip ?recruiter|monster|handshake|\bdice\b|careerbuilder|simply ?hired|"
                           r"\bbuilt ?in\b|wellfound|angel ?list|google|facebook|twitter|instagram|tiktok|refer|recruiter|"
                           r"employee|friend|company|career (site|page)", re.I)
# a general job site choice says nothing but these words: never "College Job Board", a named board
_GENERIC_SOURCE_WORDS = {"online", "internet", "web", "website", "websites", "job", "jobs", "board", "boards", "posting",
                         "postings", "post", "listing", "listings", "site", "sites", "search", "searches", "engine",
                         "engines", "ad", "ads", "advert", "advertisement", "general", "a", "an", "the", "or", "and", "on"}


def _general_source(choice: str) -> bool:
    words = re.findall(r"[a-z]+", str(choice or "").lower())
    return bool(words) and not _NAMED_SOURCE.search(choice) and all(w in _GENERIC_SOURCE_WORDS for w in words)


_SPONSORJOBS = re.compile(r"\bsponsor ?jobs\b", re.I)
_BOARD_KIND = re.compile(r"\bjob (sites?|postings?|listings?|search(es)?|ads?|advert)|\bwebsites?\b|\bsearch engines?\b", re.I)


def heard_other(options) -> str | None:
    """(2026-12-12, the owner) "How did you hear about us?" with nothing saved: the person found the
    job in SponsorJobs, which no list names, so the answer is "Other" (its "please specify" box gets
    "SponsorJobs"). A job-board category's own "Other" first ("Job Boards > Other"), then a
    first-level "Other", then the job-board or online choice when the list has no "Other". None
    when the list has none of them (left for the person). Options are the form read's: first-level
    choices and "Category > Choice" paths. A text box takes "SponsorJobs" (the caller)."""
    opts = [str(o).strip() for o in (options or []) if str(o).strip()]
    top = [o for o in opts if PATH_SEP not in o]
    if not top:
        return None
    # (2026-12-24, the owner) the choice that says SponsorJobs, when a list has one, comes first
    sj = next((o for o in opts if _SPONSORJOBS.search(o)), None)
    if sj:
        return sj

    def leaves(cat: str) -> list:
        return [o.split(PATH_SEP, 1)[1].strip() for o in opts if o.startswith(cat + PATH_SEP)]

    cat = literal_for(commonsense.HEARD_KEY, commonsense.HEARD_DEFAULT, top)
    # never a board the person did not use ("Job board" came out as "Indeed" on a list of boards)
    if cat and (_OTHER_CHOICE.search(cat) or not (_ONLINE_CHOICE.search(cat) or _BOARD_KIND.search(cat))):
        cat = None
    if cat:
        other = next((x for x in leaves(cat) if _OTHER_CHOICE.search(x)), None)
        if other:
            return cat + PATH_SEP + other
    other = next((o for o in top if _OTHER_CHOICE.search(o)), None)
    if other:
        sub = leaves(other)
        pick = next((x for x in sub if _OTHER_CHOICE.search(x)), None) or next((x for x in sub if _ONLINE_CHOICE.search(x)), None)
        return other + PATH_SEP + pick if pick else other
    if not cat:
        # (2026-12-24, the owner) never the person's question: with no "Other", a general job board
        # or online choice the list words its own way ("Online Job Posting", "Job search website")
        general = [o for o in top if _general_source(o)]
        cat = next((o for o in general if _ONLINE_CHOICE.search(o)), None) or next((o for o in general if _BOARD_KIND.search(o)), None)
        if not cat:
            return None
    pick = next((x for x in leaves(cat) if _ONLINE_CHOICE.search(x)), None)
    return cat + PATH_SEP + pick if pick else cat


def heard_common(f: FormField) -> str | None:
    """The value for a how-did-you-hear field with no usable saved answer (heard_other), and the
    "please specify" text after an "Other" pick: "SponsorJobs"."""
    t = (f.type or "text").lower()
    if t == "checkbox":
        return None
    if not f.options:
        # a list whose choices were not read: the page picks the choice that says it (pickHeard)
        if t in ("text", "textarea"):
            return HEARD_TEXT
        # (2026-12-24, Allegis on SmartRecruiters: its list reads no choices until opened) the
        # "please specify" box after it still gets "SponsorJobs"
        _other_text()[f.ref] = HEARD_TEXT
        return "Other"
    v = heard_other(f.options)
    if v and _OTHER_CHOICE.search(v.split(PATH_SEP)[-1].strip()):
        _other_text()[f.ref] = HEARD_TEXT
    return v


def _op_for(f: FormField) -> str:
    t = (f.type or "text").lower()
    if t in ("select", "radio"):
        return "select"
    if t == "checkbox":
        return "check"
    return "fill"


# (2026-11-26, Meriton) "How did you hear about us?" got "Other (please specify)" and its "Please
# specify" box was left empty. Whenever "Other" is picked for a saved answer no choice says, the
# specify box next to it gets that answer ("Job board"). Filled per plan_known call: each call has
# its own map (a context variable), so two forms planned at once never share one.
_OTHER_PICK = re.compile(r"^(other|others|something else|not listed|none of the above)\b")
_SPECIFY = re.compile(r"^\W*(please |if (other|yes|so)\W*(please )?)?(specify|explain|describe|tell us)\b|\bplease specify\W*$"
                      r"|^\W*other\W*(please specify|specify)?\W*$"
                      # (2026-12-12, Akuna on Greenhouse) "If you selected 'Other', please list how you heard"
                      r"|^\W*if you (selected|chose|picked|answered|checked)\W+other\b", re.I)
_OTHER_TEXT: contextvars.ContextVar = contextvars.ContextVar("planner_other_text")


def _other_text() -> dict:
    try:
        return _OTHER_TEXT.get()
    except LookupError:
        d: dict = {}
        _OTHER_TEXT.set(d)
        return d


def _fill_specify_boxes(fields: list, out) -> None:
    """The "please specify" text box right after a choice answered with "Other" (the next one to
    three fields, before any other question with options) gets the saved answer behind it."""
    acted = {a.ref for a in out.actions}
    for i, f in enumerate(fields):
        text = _other_text().get(f.ref)
        if not text:
            continue
        for g in fields[i + 1:i + 4]:
            if g.options or (g.type or "text").lower() in ("select", "radio", "checkbox", "file"):
                break
            if g.ref in acted or not _SPECIFY.search(str(g.label or "")):
                continue
            out.actions.append(FillAction(g.ref, "fill", value=text, origin="library", sensitive=True))
            out.left = [x for x in out.left if x.ref != g.ref]
            out.rest = [x for x in out.rest if x.ref != g.ref]
            break


def _literal(f: FormField, text: str, key: str = "") -> str | None:
    """Fit a known answer to this field: an exact option for a choice field (a country by name
    or alias on a country question), Yes for a checkbox the answer affirms, the text itself for a
    text box."""
    text = str(text or "").strip()
    if not text:
        return None
    t = (f.type or "text").lower()
    # (2026-12-02, U.S. Bank's Workday: the form read could not open the how-did-you-hear prompt, so
    # it came with no choices and the plan left it; the owner: "isn't the answer common sense!")
    # A how-did-you-hear list whose choices were not read gets the answer's own words: the page picks
    # the choice that says the same when it opens the list (autofill_core.js pickHeard).
    if key == commonsense.HEARD_KEY and not f.options and t not in ("checkbox",):
        return text
    if f.options or t in ("select", "radio"):
        v = literal_for(key, text, f.options)
        # an "Other" picked for an answer no choice says: its "please specify" box gets the answer
        if v and _OTHER_PICK.match(_n(v)) and _n(v) != _n(text):
            _other_text()[f.ref] = text
        return v
    if t == "checkbox":
        return "Yes" if workauth.polarity(text) is True else None
    return text


def _used(key: str, rows: dict) -> list:
    """The library rows an EEO choice came from (both halves for a race or ethnicity list)."""
    keys = eeo.RACE_KEYS if key in eeo.RACE_KEYS else (key,)
    return [rows[k] for k in keys if k in rows]


def _saved_for(library, question: str, options) -> tuple:
    """eeo.saved for a question, or, when its words name no self-identification topic, for the
    topic its CHOICES name. The federal disability form (CC-305) asks "Please check one of the
    boxes below:" over "Yes, I have a disability...", "No, I do not have a disability..." and "I do
    not want to answer": the saved disability answer picks the box (Uline on Workday, 2026-11-16)."""
    key, answers, rows = eeo.saved(library, question)
    if key in eeo.KEYS:
        return key, answers, rows
    # (2026-12-12, Thermo Fisher: "Field of study" got the saved Hispanic answer, because ONE of its
    # 449 subjects, "Hispanic-American, Puerto Rican, and Chicano Studies", names that topic) the
    # choices say what a list asks only when at least half of them name the same topic
    opts = [str(o) for o in (options or []) if str(o).strip()]
    named = [eeo.topic_key(o) for o in opts]
    topics = {k for k in named if k in eeo.KEYS}
    if len(topics) == 1 and 2 * sum(k in topics for k in named) >= len(opts):
        tk = topics.pop()
        _k, answers, rows = eeo.saved(library, eeo.QUESTIONS[tk])
        return tk, answers, rows
    return key, answers, rows


def _eeo_fill(f: FormField, label: str, t: str, ctx, groups: dict | None = None) -> tuple | None:
    """(FillAction, [library keys]) for a self-identification field from the person's standing
    decline or their own saved answers, else None (the field is theirs). Never a guess. The
    standing "decline to self-identify" choice comes first and ALONE: while it is on, a saved
    answer is never used. (2026-12-11, the owner) With nothing saved that fits, the field is the
    person's, named: never the page's decline choice picked for them."""
    if t == "checkbox":
        # One box of a native group, labelled "Question: Option" (the engine's checkboxLabel):
        # the group's ONE chosen option is worked out from all its boxes, and only that box is
        # ticked. Never from the answer's Yes/No polarity, which would tick every box at once.
        q, sep, opt = label.partition(": ")
        if not sep or not opt.strip():
            return None
        group = list((groups or {}).get(q) or [opt])
        if ctx.eeo_decline:
            v = eeo.decline_pick(group, eeo.topic_key(q), q)
            return (FillAction(f.ref, "check", value="Yes", origin="eeo", sensitive=True), []) if v and v == opt else None
        key, answers, rows = _saved_for(ctx.library, q, group)
        v = eeo_option(answers.get(key, ""), group, key, answers, question=q) if answers else None
        if v and v == opt:
            return FillAction(f.ref, "check", value="Yes", origin="library", sensitive=True), _used(key, rows)
        return None
    # (2026-12-02, U.S. Bank's "Please select your Gender" stayed "Select One" though Male is saved:
    # the list's choices had not been read, and a choice with no choices got no answer) A list whose
    # choices were not read gets the saved answer's own words (below): the page picks the choice
    # that says the same, and the read-back checks it.
    if f.options:
        if ctx.eeo_decline:
            v = eeo.decline_pick(f.options, eeo.topic_key(label), label)
            return (FillAction(f.ref, _op_for(f), value=v, origin="eeo", sensitive=True), []) if v else None
        key, answers, rows = _saved_for(ctx.library, label, f.options)
        said = str((answers or {}).get(key, "") or "").strip()
        v = eeo_option(said, f.options, key, answers, question=label) if answers else None
        # (2026-12-03, Gartner and Tyson, live) the saved words ride with the choice, so the page
        # maps them to its own list by meaning and refuses a choice that asserts what they do not
        if v:
            return FillAction(f.ref, _op_for(f), value=v, origin="library", sensitive=True, meant=said), _used(key, rows)
        # (2026-12-11, the owner: answered ONLY from saved answers) nothing saved fits: the person's.
        # (Until then the page's own decline was picked here, 2026-11-16.)
        return None
    # No choices read (a text box, or a dropdown whose list opens later)
    if ctx.eeo_decline:
        return None
    hit = ctx.library.lookup(label) if ctx.library is not None else None
    ans = str((hit or {}).get("answer") or "").strip()
    if not ans:
        return None
    if normalize(label) in ("@race", "@ethnicity") and not both_halves(ans):
        # "Race/Ethnicity" or Workday's combined "Ethnicity" list: a bare "Asian" or "No" says
        # one half only. Left open; the ask reads the page's choices and takes both halves.
        return None
    return FillAction(f.ref, _op_for(f) if t in ("select", "radio") else "fill", value=ans, origin="library", sensitive=True), [hit["key"]]


def both_halves(words: str) -> bool:
    """True when saved words state a race and the Hispanic or Latino answer together ("Asian
    (Not Hispanic or Latino)"), or a decline that covers both."""
    w = str(words or "")
    if _DECLINE.search(w):
        return True
    return bool(eeo.race_class(w)) and eeo.hispanic_class(w, bare=False) is not None


def _checkbox_groups(fields: list) -> dict:
    """{question: [option, ...]} for the checkbox groups a form lists as "Question: Option"."""
    out: dict = {}
    for f in fields:
        if (f.type or "").lower() == "checkbox":
            q, sep, opt = (f.label or "").partition(": ")
            if sep and opt.strip():
                out.setdefault(q, []).append(opt)
    return out


# --------------------------------------------------------------------------- the known pass
@dataclass
class KnownContext:
    """Everything the deterministic pass may answer from. All local; none of it reaches the model."""

    work_auth: dict = field(default_factory=dict)
    library: object = None                       # an AnswerLibrary (or anything with .lookup)
    drafted: list = field(default_factory=list)  # [{"question","answer"}] for THIS application
    cover_letter: str = ""
    cover_letter_path: str = ""                  # the drafted cover letter as a PDF, for a file box
    applicant: dict = field(default_factory=dict)
    resume_path: str = ""
    job_country: str = "US"
    company: str = ""
    eeo_decline: bool = False                    # pick "Decline to self-identify" on EEO questions
    # (Phase 3, docs/applicant-brain.md) With the applicant brain on, "Have you worked here
    # before?" is answered per company (``worked_here``: ("Yes"|"No", origin) or None to ask),
    # never from an answer given for another employer; and a key in ``hold`` (a salary
    # conflict not asked yet) is left open on a REQUIRED field, so the person is asked once.
    per_company: bool = False
    worked_here: tuple | None = None
    hold: frozenset = frozenset()
    # (Phase 4) New wordings and expiry (applicant/mapper.py, applicant/expiry.py), brain on only:
    # ``mapped`` {label: key} answers a wording no rule knows from that key; ``confirm`` {label:
    # key} is a legal or self-identification mapping the person has not confirmed yet (left
    # open, asked once); ``withhold`` keys are never filled (a start date that passed, a salary
    # in the wrong currency for this job); ``job_salary`` is the person's salary for a job
    # outside the US; ``wa_ended`` the date the job country's time-limited status ended.
    mapped: dict = field(default_factory=dict)
    confirm: dict = field(default_factory=dict)
    withhold: frozenset = frozenset()
    job_salary: str = ""
    wa_ended: object = None
    # (2026-11-17) The person's standing consent to the notices a site requires (Your answers'
    # accept_required_terms "always"): an acknowledgement question gets its affirmative choice
    # (autoapply/consents.py). Marketing opt-ins are declined unless @marketing_optin says yes.
    accept_notices: bool = False
    # (2026-11-17, autoapply/commonsense.py) ``adult``: the saved profile proves the person is
    # at least 18 (a degree, or a job or school date 4 years back); ``applied_here``: ("Yes" | "No",
    # "tracker") for "have you applied to this company before?" from the person's own records,
    # None when they could not be read (then it stays a question).
    adult: bool = False
    applied_here: tuple | None = None
    # (2026-11-18) ``education``: the highest degree level the saved profile shows as completed
    # ("masters", "bachelors", ...; commonsense.highest_education), "" when it shows none.
    education: str = ""
    # (2026-12-02) the employers the person has applications for (their records): a saved answer
    # to a question that names one of them answers the same question about this one (generalized)
    employers: tuple = ()
    # (2026-12-02) where the job was found (its feed: "linkedin", "greenhouse", ...), for the
    # how-did-you-hear list's second level (heard_answer)
    job_source: str = ""


@dataclass
class KnownResult:
    actions: list = field(default_factory=list)  # FillActions decided without the model
    rest: list = field(default_factory=list)     # FormFields still open (the model may plan these)
    left: list = field(default_factory=list)     # FormFields only the person can answer
    used_library: list = field(default_factory=list)   # library keys used (to mark last used)
    drafted_used: list = field(default_factory=list)   # (question, answer) drafted answers used
    suggest: dict = field(default_factory=dict)  # ref -> a suggestion for a field left for the person
    hold: set = field(default_factory=set)       # refs left for the person that nothing may answer for them
    notes: dict = field(default_factory=dict)    # ref -> why a held field is the person's ("No saved answer for Pronouns. Pick it here.")


def _newer(hit: dict | None, ended) -> bool:
    """True when a saved answer was given after the date a status ended (it is still theirs)."""
    import datetime as _dt
    try:
        return _dt.date.fromtimestamp(float((hit or {}).get("updated_at") or 0)) > ended
    except (TypeError, ValueError, OSError):
        return False


def _ended_for(label: str, ctx: KnownContext):
    """The end date that makes this work-authorization question unsafe to fill, or None."""
    if ctx.wa_ended is None:
        return None
    from applicant.expiry import expired_kind
    return ctx.wa_ended if expired_kind(label, ctx.wa_ended) else None


def keyed(ctx: KnownContext, key: str, hit: dict | None) -> dict | None:
    """The saved row a key may fill from: the person's salary for this country on a job
    outside the US; nothing for a withheld key; else the library's own row."""
    if key == "@salary" and ctx.job_salary:
        return {"answer": ctx.job_salary, "key": "", "updated_at": None}
    if key in ctx.withhold:
        return None
    return hit


def mapped_value(key: str, f: FormField, ctx: KnownContext) -> tuple | None:
    """(value, origin, [library keys]) for a field whose wording the label mapper matched to
    ``key`` (applicant/mapper.py), by the same rules the key's own wording gets. None when the
    key holds nothing usable here (the field is then the person's)."""
    label, t = f.label or "", (f.type or "text").lower()
    if key.startswith("q:"):
        # (2026-12-02, learn from your answers) the person's own answer to a question asked before
        # in other words: used like a saved one, and a list takes only the choice that says the
        # same (literal_for); none does: the field is theirs, never forced
        key = key[2:]
        row = ctx.library.best(key) if ctx.library is not None else None
        if row and one_company_fact(str(row.get("question") or ""), ""):
            return None
        if row and (about_people_there(label) or about_people_there(str(row.get("question") or ""))) \
                and (names_any_employer(label, ctx) or EMPLOYER in _n(label)) and not _is_no(row.get("answer")):
            return None                    # a Yes about people at one employer is that employer's
    if key.startswith("workauth:"):
        kind = key.split(":", 1)[1]
        from applicant.expiry import EXPIRED_KINDS
        if ctx.wa_ended is not None and kind in EXPIRED_KINDS:
            return None
        v = workauth.answer(label, ctx.work_auth, options=f.options, field_type=t, job_country=ctx.job_country,
                            kind=kind)
        return (v, "workauth", []) if v else None
    if key in eeo.KEYS:
        if ctx.eeo_decline:
            v = eeo.decline_pick(f.options, key, label) if f.options else None
            return (v, "eeo", []) if v else None
        _k, answers, rows = eeo.saved(ctx.library)
        own = answers.get(key, "")
        if not own:
            return None
        if f.options or t in ("select", "radio"):
            v = eeo_option(own, f.options, key, answers, question=label)
            return (v, "library", _used(key, rows)) if v else None
        if t == "checkbox" or (key in ("@race", "@ethnicity") and not both_halves(own)):
            return None
        return own, "library", _used(key, rows)
    if key == "@previously_worked" and ctx.per_company:
        wh = ctx.worked_here
        if not wh or wh[1] == "confirm":
            return None
        v = _literal(f, wh[0])
        return (v, wh[1] or "library", []) if v else None
    if key in ctx.hold and f.required:
        return None
    hit = keyed(ctx, key, ctx.library.best(key) if ctx.library is not None else None)
    if not hit:
        return None
    v = _literal(f, hit["answer"], key)
    return (v, "library", [hit["key"]] if hit.get("key") else []) if v else None


def names_other_employer(answer: str, ctx) -> bool:
    """(2026-12-08/11, "Capital One Event" saved at Capital One came out at Zillow) A saved answer
    that names an employer the person applied to OTHER than this one is that employer's answer,
    never this one's."""
    a = str(answer or "")
    here = _n(getattr(ctx, "company", "") or "")
    for c in getattr(ctx, "employers", ()) or ():
        if str(c or "").strip() and _n(c) != here and employer_neutral(a, c) != a:
            return True
    return False


def saved_only_usable(label: str, answer: str, ctx) -> bool:
    """May a saved answer fill a saved-answers-only question here? Not one that names another
    employer (how they heard about Capital One is not how they heard about Zillow)."""
    return bool(str(answer or "").strip()) and not names_other_employer(answer, ctx)


# (2026-12-11, Matillion on Lever: Black AND "Prefer not to say" ticked) A checkbox group takes ONE
# box unless its question says several may be chosen; a decline is never ticked beside another.
_MANY = re.compile(r"\b(select|check|mark|choose|tick|pick) (all|any|as many)\b|\ball that apply\b|\bone or more\b"
                   r"|\bmultiple\b|\bmore than one\b", re.I)


def allows_many(question: str) -> bool:
    """Does a checkbox group's question let the person choose several boxes?"""
    return bool(_MANY.search(str(question or "")))


def _one_per_group(fields: list, out) -> None:
    """At most one ticked box per checkbox group (several only where the question allows it, and
    never a decline beside another). A group the plan ticked twice where only one may be: none of
    them, the group is the person's (which one is theirs?)."""
    by_ref = {f.ref: f for f in fields}
    groups: dict = {}
    for a in out.actions:
        f = by_ref.get(a.ref)
        if f is None or (f.type or "").lower() != "checkbox" or a.op != "check" or workauth.polarity(a.value) is not True:
            continue
        q, sep, opt = (f.label or "").partition(": ")
        if sep and opt.strip():
            groups.setdefault(q, []).append((a, opt))
    for q, picks in groups.items():
        if len(picks) < 2:
            continue
        dec = [a for a, o in picks if eeo.DECLINE.search(o)]
        drop = []
        if allows_many(q):
            drop = dec if len(dec) < len(picks) else dec[1:]
        else:
            drop = [a for a, _o in picks]
        if not drop:
            continue
        gone = {id(a) for a in drop}
        out.actions = [a for a in out.actions if id(a) not in gone]
        if len(drop) == len(picks):
            f = by_ref[picks[0][0].ref]
            if f not in out.left:
                out.left.append(f)
            out.hold.add(f.ref)
            if qclass.saved_only(q):
                out.notes[f.ref] = qclass.left_note(q)


def plan_known(fields: list[FormField], ctx: KnownContext) -> KnownResult:
    """Answer every field the person's own material answers, in the planner's order; return the
    rest for the model and the fact questions nothing answered for the person."""
    token = _OTHER_TEXT.set({})
    try:
        return _plan_known(fields, ctx)
    finally:
        _OTHER_TEXT.reset(token)


def _plan_known(fields: list[FormField], ctx: KnownContext) -> KnownResult:
    out = KnownResult()

    def theirs(f: FormField, question: str = "") -> None:
        """(2026-12-11) a saved-answers-only field with nothing usable saved: the person's, named,
        and held (nothing else answers it for them). (2026-12-12, the owner) How they heard about the
        job is the exception: found in SponsorJobs, which no list names, so "Other" (heard_common)."""
        if qclass.is_heard(question or f.label or "") and not question:
            v = heard_common(f)
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin=commonsense.HEARD_ORIGIN, sensitive=True))
                return
        if f not in out.left:
            out.left.append(f)
        out.hold.add(f.ref)
        out.notes[f.ref] = qclass.left_note(question or f.label or "")

    drafted = {}
    for qa in ctx.drafted or []:
        if isinstance(qa, dict) and str(qa.get("answer") or "").strip():
            k = normalize(qa.get("question") or "")
            if k and k not in drafted:
                drafted[k] = (str(qa.get("question") or ""), str(qa.get("answer")).strip())
    groups = _checkbox_groups(fields)
    # (2026-12-03, Gartner on Workday) a form that asks for the city, state or postal code in boxes of
    # their own gets only the street in its address line
    parts_asked = {contact_key(x.label or "") for x in fields} & {"city", "state", "postal_code"}
    resume_ref = resume_box(fields) if ctx.resume_path else ""
    for f in fields:
        label = f.label or ""
        t = (f.type or "text").lower()

        # (2026-12-17) a one-time code the site sent is the person's: never filled, not even with the
        # phone number its words name ("SMS code sent to your phone" got the phone number), and held
        # so nothing else answers it (Maud's needs list says "Only you get this code.")
        if t != "file" and left_reason.is_code(label):
            out.left.append(f)
            out.hold.add(f.ref)
            continue

        if t == "file":                                    # the tailored resume, nothing else
            # (2026-12-14, Turo on Workday) decided here, never by the model: a box that says nothing
            # of what it takes ("Upload a file (5MB max)") under "Resume/CV" is the resume's
            kind = file_kind(f)
            if kind == "letter":
                # (2026-11-16) a cover letter box gets the cover letter drafted for this job, never
                # the resume; with none, an optional box stays empty (never asked), a required one
                # is the person's.
                if ctx.cover_letter_path:
                    out.actions.append(FillAction(f.ref, "upload", origin="letter"))
                elif f.required:
                    out.left.append(f)
            elif f.ref == resume_ref:
                out.actions.append(FillAction(f.ref, "upload", origin="resume"))
            elif f.required and not getattr(f, "held", False):
                out.left.append(f)                         # another document, or no resume: the person's
            continue

        # 0. EEO / demographics: the person's standing "decline" choice, else their own saved
        #    answers (Your answers, or an earlier "ask") on the form's own wording, never a guess
        # (a box of a checkbox group is a self-identification question when any of the group's
        #  choices is: CC-305's "I do not want to answer" sits beside "Yes, I have a disability")
        cq, csep, _co = label.partition(": ")
        eeo_group = t == "checkbox" and csep and any(_EEO.search(o) for o in (groups.get(cq) or []))
        # (2026-12-03, Gartner step 4) a list whose own words are only "Please select one of the
        # following options" but whose choices are self-identification ones ("No, I do not have a
        # disability ...") is that self-identification question
        eeo_choices = bool(f.options) and t in ("select", "radio") and any(_EEO.search(str(o)) for o in f.options)
        # (2026-12-11) an age range ("What is your age range?") is self-identification too
        if (_EEO.search(label) or eeo_group or eeo_choices or qclass.is_age_range(label)) and not workauth.classify(label):
            got = _eeo_fill(f, label, t, ctx, groups)
            if got:
                out.actions.append(got[0])
                out.used_library.extend(k for k in got[1] if k not in out.used_library)
            elif t == "checkbox" and csep:
                out.left.append(f)                         # the group's line (one note, below)
                out.hold.add(f.ref)
            else:
                theirs(f)
            continue

        # 0b. a sanctions or export screen naming countries: from the saved citizenships only
        v = listed_citizenship(label, ctx.library, f.options, t) \
            or (none_of_listed(cq, _co, groups.get(cq), ctx.library) if t == "checkbox" and csep else None)
        if v:
            out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="library", sensitive=True))
            continue

        # 0c. an office / location pick ("Which location are you applying for?", "a hybrid schedule
        #     from one of the locations below?"): the profile's city, before the work-authorization
        #     rules, which read "work ... from one of the locations" as a relocation question
        v = office_option(label, f.options, ctx.applicant)
        if v:
            out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="profile", sensitive=True))
            continue

        # 1. the visa / sponsorship DETAILS box (text that asks to specify or explain): the
        #    profile's own status sentence, never a bare Yes or No typed into a text box
        v = visa_detail_text(label, t, ctx.work_auth, ctx.job_country)
        if v:
            out.actions.append(FillAction(f.ref, "fill", value=v, origin="workauth", sensitive=True))
            continue

        # 1. work authorization
        # (2026-12-24, Smarsh on Lever: "Will you require visa sponsorship...?" drawn as two boxes,
        # Yes and No, read as "Question: Yes" / "Question: No") a Yes/No question drawn as a
        # checkbox group is answered like the choice it is: the profile's (or the person's saved)
        # answer picked among the group's options, and ONLY that box ticked. Never both from the
        # answer's polarity; the other box stays as it is and is not the person's.
        # (a box the walk reads AGAIN after its partner was ticked comes alone, "Question: No": the
        # same rule with the plain Yes / No pair, so the second round never ticks the other box)
        if t == "checkbox" and csep and _co.strip() and workauth.classify(cq) \
                and (len(groups.get(cq) or []) > 1 or workauth.polarity(_co) is not None):
            group = groups[cq] if len(groups.get(cq) or []) > 1 else ["Yes", "No"]
            ended = _ended_for(cq, ctx)
            v = None if ended else workauth.answer(cq, ctx.work_auth, options=group, field_type="radio",
                                                   job_country=ctx.job_country)
            origin, used = "workauth", ""
            if not v:
                hit = ctx.library.lookup(cq) if ctx.library is not None else None
                if ended and not _newer(hit, ended):
                    hit = None
                v = literal_for(normalize(cq), hit["answer"], group) if hit else None
                origin, used = "library", (hit or {}).get("key") or ""
            if v:
                if _n(v) == _n(_co):
                    out.actions.append(FillAction(f.ref, "check", value="Yes", origin=origin, sensitive=True))
                    if used and used not in out.used_library:
                        out.used_library.append(used)
            elif _n(_co) == _n(group[0]) and len(groups.get(cq) or []) > 1:
                out.left.append(f)                         # theirs to answer: the group's line, once
                out.hold.add(f.ref)
            continue
        if workauth.classify(label):
            # (Phase 4) a status whose end date passed (OPT, an EAD) no longer answers it
            ended = _ended_for(label, ctx)
            v = None if ended else workauth.answer(label, ctx.work_auth, options=f.options, field_type=t,
                                                   job_country=ctx.job_country)
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="workauth", sensitive=True))
                continue
            # The profile does not say, but the person answered this exact question before (on
            # the agent's bar, or in Your answers): their own words, not a guess.
            hit = ctx.library.lookup(label) if ctx.library is not None else None
            if ended and not _newer(hit, ended):
                hit = None                                 # answered before the status ended
            v = _literal(f, hit["answer"]) if hit else None
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="library", sensitive=True))
                out.used_library.append(hit["key"])
            else:
                out.left.append(f)                         # theirs to answer
            continue

        # 1a. "Do you currently reside in one of the following locations?": the profile's city;
        #     any other question about where they live: the profile's city and state
        # (2026-12-03, Mass General Brigham: "Do you live in, or plan to live in, any of these places ...:
        # Chicago, Illinois; North Dakota; ..." got No, and the person lives in Chicago) a question that
        # names the person's own city or state is never answered No on a guess: theirs, named
        if lives_in_named_place(label, ctx.applicant) and t in ("select", "radio", "checkbox"):
            hit = ctx.library.lookup(label) if ctx.library is not None else None
            if not hit:
                out.left.append(f)
                out.hold.add(f.ref)                        # the finishing agent never answers it from the profile
                if any(workauth.polarity(o) is True for o in f.options or []):
                    out.suggest[f.ref] = next(o for o in f.options if workauth.polarity(o) is True)
                continue
        v = residence_option(label, f.options, ctx.applicant) or where_you_live(label, f.options, ctx.applicant, t)
        if v:
            out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="profile", sensitive=True))
            continue

        # 1a'. (2026-11-17, autoapply/commonsense.py) "Have you applied to / interviewed with this
        #      company before?": the person's own answer to this wording, else their records (No
        #      when the Tracker holds no earlier application here, Yes when it does); a question
        #      that also asks "or worked for" needs the worked-here verdict too
        qkey0 = normalize(label)
        ak = commonsense.applied_question(label, ctx.company) if ctx.applied_here else ""
        if ak:
            hit = ctx.library.lookup(label) if ctx.library is not None and not qkey0.startswith("@") else None
            v, origin = (_literal(f, hit["answer"]) if hit else None), "library"
            if not v:
                hit = None
                got = commonsense.applied_answer(label, ak, ctx.applied_here,
                                                 ctx.worked_here if ctx.per_company else None)
                v, origin = (_literal(f, got[0]), got[1]) if got else (None, "")
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin=origin, sensitive=True))
                if hit and hit.get("key"):
                    out.used_library.append(hit["key"])
            else:
                out.left.append(f)
            continue

        # 1a+. (2026-11-18) Common sense, before anything reads these labels as something else:
        #      "Phone Device Type" is the KIND of phone (it used to read as the phone number): the
        #      saved answer when it is one of the choices, else the mobile choice. "List any
        #      aliases or other names ... or indicate N/A": the standing answer from Apply setup,
        #      never a guess. "List all ... connections employed by <company> ... or indicate
        #      N/A": what the question asks for when there is none, under a standing No on relatives.
        if commonsense.phone_type_question(label) and commonsense.fast_path("phone_type"):
            hit = ctx.library.lookup(label) if ctx.library is not None else None
            got = commonsense.phone_type_answer(label, f.options, (hit or {}).get("answer") or "", t)
            if got:
                out.actions.append(FillAction(f.ref, _op_for(f), value=got[0], origin=got[1], sensitive=True))
                if got[1] == "library" and hit and hit.get("key"):
                    out.used_library.append(hit["key"])
            else:
                out.left.append(f)
            continue
        if commonsense.other_names_question(label):
            row = ctx.library.best(commonsense.OTHER_NAMES_KEY) if ctx.library is not None and hasattr(ctx.library, "best") else None
            own = ctx.library.lookup(label) if ctx.library is not None else None
            got = commonsense.other_names_answer(label, (own or row or {}).get("answer") or "", f.options, t)
            if got:
                out.actions.append(FillAction(f.ref, _op_for(f), value=got[0], origin=got[1], sensitive=True))
                out.used_library.append((own or row).get("key") or commonsense.OTHER_NAMES_KEY)
            else:
                out.left.append(f)
            continue
        if commonsense.relatives_list_question(label):
            own = ctx.library.lookup(label) if ctx.library is not None else None
            got = ((own["answer"], "library") if own and str(own.get("answer") or "").strip() and t in ("text", "textarea")
                   else commonsense.relatives_list_answer(label, ctx.library, t))
            if got:
                out.actions.append(FillAction(f.ref, "fill", value=got[0], origin=got[1], sensitive=True))
                out.used_library.append((own or {}).get("key") or commonsense.RELATIVES_KEY)
            else:
                out.left.append(f)
            continue

        # 1a''. "Are any of your relatives employed by this company?": No when the person saved a
        #       standing No in Apply setup (@relatives_at_employer); unsaved or "ask me each time"
        #       falls through to their own answer to this exact wording, else it is theirs
        if commonsense.relatives_question(label):
            got = commonsense.relatives_answer(ctx.library)
            v = _literal(f, got[0]) if got else None
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin=got[1], sensitive=True))
                out.used_library.append(commonsense.RELATIVES_KEY)
                continue
            # (2026-12-02) no standing answer: their own No to this question at another employer
            if commonsense.relatives_saved(ctx.library) != "ask" and not (ctx.library is not None and ctx.library.lookup(label)):
                g = generalized(label, ctx)
                v = _literal(f, g["answer"]) if g else None
                if v:
                    out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="library", sensitive=True))
                    if g.get("key"):
                        out.used_library.append(g["key"])
                    continue

        # 1b. "Have you worked here before?": for THIS company (applicant/facts.py worked_here),
        #     also when the question names the company ("... working at Gusto or Symmetry ...")
        if ctx.per_company and qkey0 != "@previously_worked" and asks_worked_here(label, ctx.company, ctx.confirm):
            qkey0 = "@previously_worked"
        if ctx.per_company and qkey0 == "@previously_worked":
            # (Phase 4) a Yes read from the resume waits for the person's one tap per company
            wh = ctx.worked_here if ctx.worked_here and ctx.worked_here[1] != "confirm" else None
            # "currently employed by": No when the employer is nowhere in the history; a Yes would
            # only say they worked there once, so that stays the person's one-tap confirm
            if wh and wh[0] == "Yes" and currently_here_question(label, ctx.company):
                wh = None
            if wh and wh[1] == "history" and not commonsense.fast_path("worked_here"):
                wh = None                                  # the rule is off: the brain answers it
            v = _literal(f, wh[0]) if wh else None
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin=wh[1] or "library",
                                              sensitive=True))
            else:
                out.left.append(f)
            continue

        # 1b'. a marketing opt-in (declined unless the person saved a yes) and an acknowledgement
        #      of a notice or condition (the affirmative choice, under the person's standing
        #      consent to required notices): never asked per application (autoapply/consents.py)
        got = consents.standing_answer(label, f.options, t, f.required, library=ctx.library,
                                       accept_notices=ctx.accept_notices)
        if got is not None:
            kind, v, origin = got
            if kind == consents.PICK:
                out.actions.append(FillAction(f.ref, "check" if t == "checkbox" else _op_for(f), value=v,
                                              origin=origin, sensitive=True))
            elif kind == consents.THEIRS:
                hit = ctx.library.lookup(label) if ctx.library is not None else None
                v = _literal(f, hit["answer"]) if hit else None
                if v:                                      # their own answer to this exact wording
                    out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="library", sensitive=True))
                    out.used_library.append(hit["key"])
                else:
                    out.left.append(f)
            continue

        # 1c. one box of a checkbox group ("How did you hear about this opportunity?: Indeed"):
        #     the group's ONE choice from the saved answer, only that box ticked (2026-11-16: every
        #     box was ticked from the answer's Yes/No polarity)
        q, sep, opt = label.partition(": ")
        if t == "checkbox" and sep and opt.strip() and len(groups.get(q) or []) > 1:
            hit = ctx.library.lookup(q) if ctx.library is not None else None
            so = qclass.saved_only(q, groups.get(q) or [])
            if so and hit and not saved_only_usable(q, hit.get("answer"), ctx):
                hit = None                                 # another employer's answer
            saved = bool(hit and str(hit.get("answer") or "").strip())
            v = literal_for(normalize(q), hit["answer"], groups[q]) if saved else None
            if v and so and normalize(q) == commonsense.HEARD_KEY and not heard_listed(v, hit["answer"]):
                v = None                                   # (2026-12-08) only the choice that says it
            origin = "library"
            # (2026-12-03) nothing saved: a preference common sense answers ("What type of work are
            # you looking for?": Full-Time; "the best time to contact you": Anytime), one box only
            if so and v is None and qclass.is_heard(q):
                v = heard_other(groups[q])                 # (2026-12-12) the box "Other"
                origin = commonsense.HEARD_ORIGIN
                if v and PATH_SEP in v:
                    v = None
            if so and v is None:
                if not any(x.label.partition(": ")[0] == q for x in out.left):
                    theirs(f, q)                           # one line for the group: theirs, named
                continue
            if v is None and not saved and commonsense.fast_path("preferences"):
                got = commonsense.preference_answer(q, groups[q], "checkbox")
                if got:
                    v, origin = got
            if v == opt:
                out.actions.append(FillAction(f.ref, "check", value="Yes", origin=origin, sensitive=True))
                if origin == commonsense.HEARD_ORIGIN and so:
                    _other_text()[f.ref] = HEARD_TEXT      # its "please specify" box
                if origin == "library" and hit.get("key") and hit["key"] not in out.used_library:
                    out.used_library.append(hit["key"])
            elif v is None and f.required and not any(x.label.partition(": ")[0] == q for x in out.left):
                out.left.append(f)                         # one line for the group: theirs
            continue

        # 2. the answer library (a free-text citizenship question that asks for each country
        #    gets the second one too)
        # (2026-12-11, the owner) a saved-answers-only question (self-identification, how they heard
        # about the job): the person's own saved answer for it, else theirs. Never one given at
        # another employer, a default, a drafted or a model answer, nor the list's only choice.
        so = qclass.saved_only(label, f.options)
        hit = ctx.library.lookup(label) if ctx.library is not None else None
        if so and hit and not saved_only_usable(label, hit.get("answer"), ctx):
            hit = None
        if not hit and not qkey0.startswith("@") and not so:
            hit = generalized(label, ctx)                  # (2026-12-02) answered at another employer
        if qkey0.startswith("@"):
            hit = keyed(ctx, qkey0, hit)                   # (Phase 4) withheld, or this country's
            # (2026-12-14, Primerica: the model planned "March" for "What is your desired start date?")
            # (2026-12-24, the owner, OpenAI got 01/07/2027 with nothing saved) a start date is never
            # guessed: with nothing saved it is the person's, asked once and remembered
            if not hit and qkey0 == "@start_date":
                out.left.append(f)
                continue
            if not hit and qkey0 in ctx.withhold:
                out.left.append(f)                         # a stale value: theirs to give again
                continue
        if not hit and not so and ctx.education and commonsense.fast_path("education") and commonsense.education_question(label, f.options):
            # (2026-11-18) the highest completed degree on the resume: the list's choice for it
            got = commonsense.education_answer(label, f.options, ctx.education, t)
            if got:
                out.actions.append(FillAction(f.ref, _op_for(f), value=got[0], origin=got[1], sensitive=True))
                continue
        # (2026-12-11, the owner) "How did you hear about us?" with nothing saved is no longer a job
        # board by common sense (2026-11-18 to 12-10): it is the person's (below)
        if not hit and not so and ctx.adult and commonsense.is_adult_question(label):
            # (2026-11-17) no saved answer, and the profile shows it (a degree, or a date 4 years back)
            v = _literal(f, "Yes", qkey0)
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="history", sensitive=True))
                continue
        if not hit and label in ctx.confirm:
            out.left.append(f)                             # a new wording of a legal question: asked once
            continue
        # (2026-12-13, Walmart: "Preferred last name (optional)" got the saved preferred FIRST name
        # through a model mapping to @preferred_name) a mapping to the preferred name holds only
        # where the rules' own preferred-name test agrees, as the model's plan already must
        if not hit and ctx.mapped.get(label) == "@preferred_name" and (
                not _PREFERRED_NAME.search(label) or _NOT_PREFERRED.search(label)):
            if not f.required:
                continue                                   # an optional one stays empty, never asked
        elif not hit and label in ctx.mapped:
            got = mapped_value(ctx.mapped[label], f, ctx)
            if got and so and not saved_only_usable(label, got[0], ctx):
                got = None
            if got:
                out.actions.append(FillAction(f.ref, _op_for(f), value=got[0], origin=got[1], sensitive=True))
                out.used_library.extend(k for k in got[2] if k not in out.used_library)
            elif so:
                theirs(f)
            else:
                out.left.append(f)
            continue
        if not hit and so:
            theirs(f)
            continue
        if not hit and commonsense.fast_path("preferences"):
            # (2026-12-03, Tyson Foods) a preference common sense answers for someone applying to a
            # full-time job through the app: never handed to the person (a saved answer, or one mapped to
            # this wording, won above)
            got = commonsense.preference_answer(label, f.options, t)
            if got and t == "checkbox":
                if workauth.polarity(got[0]) is True:      # "I'd like to be considered for other roles"
                    out.actions.append(FillAction(f.ref, "check", value="Yes", origin=got[1], sensitive=True))
                    continue
            elif got:
                v = _literal(f, got[0]) if f.options else got[0]
                if v:
                    out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin=got[1], sensitive=True))
                    continue
        if hit and qkey0 in ctx.hold and f.required:
            out.left.append(f)                             # two saved values disagree: asked once
            continue
        if hit and export_question(label):
            v = export_answer(label, f.options, ctx.library, ctx.work_auth)
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="library", sensitive=True))
                if hit.get("key"):
                    out.used_library.append(hit["key"])
            else:
                out.left.append(f)
            continue
        if hit and residence_withheld(label, ctx.work_auth):
            out.left.append(f)                             # residence too: theirs to say
            continue
        if hit:
            ans, qkey = hit["answer"], normalize(label)
            if qkey == "@citizenship" and not f.options and t in ("text", "textarea"):
                ans = citizenship_text(label, ctx.library, ans)
            v = _literal(f, ans, qkey)
            # (2026-12-08, Zillow) "Capital One Event", saved at Capital One, came out as Zillow's
            # "Other": a saved source counts only when this list has it; else the common sense below
            if v and qkey0 == commonsense.HEARD_KEY and f.options and not heard_listed(v, ans, specify=True):
                v = None
                _other_text().pop(f.ref, None)             # nor its "please specify" box
            if v:
                # (2026-12-14, Primerica) a start date also as a whole date, for a date box's Month /
                # Day / Year (a text box still takes the saved words)
                when = commonsense.start_date_when(ans) if qkey == "@start_date" and not f.options else ""
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="library", sensitive=True, when=when))
                if hit.get("key"):
                    out.used_library.append(hit["key"])
                continue
            # (2026-12-11, the owner) a saved answer no choice of this list says: the person's, named
            # (the common-sense source taken here from 2026-12-08 to 12-10 is gone)
            if so:
                theirs(f)
                continue
            out.left.append(f)
            continue

        # 3. this application's drafted screening answers
        key = normalize(label)
        if key and key in drafted:
            q, a = drafted[key]
            v = _literal(f, a)
            if v:
                out.actions.append(FillAction(f.ref, _op_for(f), value=v, origin="drafted", sensitive=True))
                out.drafted_used.append((q, a))
            else:
                out.left.append(f)
            continue

        # 4. the cover letter
        if _LETTER.search(label) and t in ("textarea", "text"):
            if ctx.cover_letter.strip():
                out.actions.append(FillAction(f.ref, "fill", value=ctx.cover_letter.strip(),
                                              origin="letter", sensitive=True))
            else:
                out.left.append(f)
            continue

        # 5. profile fields (placeholder keys, resolved locally)
        # (2026-12-13, Walmart: the text-message consent box "By entering your mobile number and
        # checking the box..." got the phone number, then Maud said she "picked the wrong choice")
        # a tick box or a radio choice never holds a contact detail
        ck = contact_key(label) if t not in ("checkbox", "radio") else ""
        # (2026-11-26, the owner) "Preferred first name", "Nickname": a required one is the first
        # name on the profile; an optional one is left empty and never asked
        if not ck and _PREFERRED_NAME.search(label) and not _NOT_PREFERRED.search(label):
            if f.required:
                if str(ctx.applicant.get("first_name") or "").strip():
                    out.actions.append(FillAction(f.ref, _op_for(f), source="first_name", origin="profile"))
                else:
                    out.left.append(f)
            continue
        # the phone's country code: the profile's country, as the list's own choice. A REQUIRED one
        # only: an optional code box is left as the site set it (Mirantis on SmartRecruiters shows
        # its own US +1 already, and a pick there only got in the way)
        if not ck and f.required and t not in ("checkbox", "radio"):
            pc = phone_code_answer(label, f.options, ctx.applicant)
            if pc:
                out.actions.append(FillAction(f.ref, _op_for(f), value=pc, origin="profile"))
                continue
        # ... and a required "Preferred last name" is the last name on the profile (an optional one
        # is left empty and never asked, as the first name's is)
        if not ck and _PREFERRED_LAST.search(label) and t not in ("checkbox", "radio"):
            if f.required:
                if str(ctx.applicant.get("last_name") or "").strip():
                    out.actions.append(FillAction(f.ref, _op_for(f), source="last_name", origin="profile"))
                else:
                    out.left.append(f)
            continue
        if ck == "address" and parts_asked and not full_address(label) and str(ctx.applicant.get("street") or "").strip():
            ck = "street"
        if ck:
            if str(ctx.applicant.get(ck) or "").strip():
                out.actions.append(FillAction(f.ref, _op_for(f), source=ck, origin="profile"))
            else:
                out.left.append(f)
            continue

        # 5b. (2026-12-08, the owner: Maud stuck on a list with "Only 1 location available") a
        #     required list that offers ONE choice: that choice is the only way on. Never a fact
        #     about the person (theirs to say), never self-identification or a legal question
        #     (answered above, or theirs)
        only = [str(o) for o in (f.options or []) if str(o).strip()]
        if (f.required and t in ("select", "radio", "combobox") and len(only) == 1
                and not is_fact_question(label) and not workauth.classify(label)):
            out.actions.append(FillAction(f.ref, "select", value=only[0], origin="only_choice"))
            continue

        # 6. a question about the person that none of their material answers: theirs
        if is_fact_question(label) or t == "textarea":
            out.left.append(f)
            continue
        out.rest.append(f)
    _fill_specify_boxes(fields, out)
    _one_per_group(fields, out)
    # a self-identification group answered by one box: its other boxes are not the person's to fill,
    # and carry no "no saved answer" note (held, so nothing ticks a second one)
    for q, opts in groups.items():
        boxes = [f for f in fields if (f.type or "").lower() == "checkbox" and (f.label or "").partition(": ")[0] == q]
        refs = {f.ref for f in boxes}
        if any(a.ref in refs for a in out.actions):
            for r in refs:
                out.notes.pop(r, None)
        elif qclass.saved_only(q, opts):
            held = [f for f in boxes if f in out.left]
            if held and not any(f.ref in out.notes for f in held):
                out.notes[held[0].ref] = qclass.left_note(q)
    # a suggestion for an acknowledgement left for the person (typed in and selected on the page,
    # never committed by the app); a background or legal question never gets one
    for f in out.left:
        v = consents.suggestion(f.label, f.options, (f.type or "text").lower())
        if v:
            out.suggest[f.ref] = v
    return out


# --------------------------------------------------------------------------- the model pass
def parse_plan(raw: dict, fields: list[FormField]) -> list[FillAction]:
    """Validate the model's raw plan against the real fields. Keeps only actions that target a known
    field ref and, when they reference personal data, a real APPLICANT_KEY. The fact gate drops any
    literal the model wrote into a question about the person, and any free text (the model has no
    material to write it from). Everything else is dropped, so a hallucinated field/key/answer can
    never drive the browser."""
    by_ref = {f.ref: f for f in fields}
    keys = set(APPLICANT_KEYS)
    out: list[FillAction] = []
    seen: set[str] = set()
    for item in (raw or {}).get("actions") or []:
        if not isinstance(item, dict):
            continue
        ref = str(item.get("ref") or "").strip()
        op = str(item.get("op") or "fill").strip().lower()
        if ref not in by_ref or op not in _VALID_OPS or ref in seen:
            continue
        f = by_ref[ref]
        source = str(item.get("source") or "").strip()
        value = str(item.get("value") or "").strip()
        if source and source not in keys:        # a made-up personal key -> ignore the source
            source = ""
        if source and (f.type or "").lower() in ("checkbox", "radio"):
            source = ""                          # a tick or a choice never holds a contact detail
        # (2026-12-12, Walmart: "Preferred last name (optional)" got the preferred FIRST name) a name
        # key goes only in a box that asks for exactly it, as the rules' own contact_key does
        if source in ("first_name", "last_name", "full_name") and _NAME_PART.search(f.label or ""):
            source = ""
        if source == "preferred_name" and (not _PREFERRED_NAME.search(f.label or "") or _NOT_PREFERRED.search(f.label or "")):
            source = ""
        if source:
            value = ""
        elif value:
            t = (f.type or "text").lower()
            if t not in ("select", "radio", "checkbox") or is_fact_question(f.label):
                value = ""                       # fact gate: never the model's guess about the person
            elif f.options and value not in f.options:
                value = ""                       # only an option that really exists
        if op == "upload" and (f.type or "").lower() != "file":
            continue
        if op in ("fill", "select", "check") and not source and not value:
            continue                             # nothing to put in the field -> skip it
        seen.add(ref)
        out.append(FillAction(ref=ref, op=op, source=source, value=value, origin="ai"))
    return out


def build_fill_plan(fields: list[FormField], llm, *, role: str = "", company: str = "",
                    jd: str = "", available_keys: tuple[str, ...] = APPLICANT_KEYS) -> list[FillAction]:
    """Ask the broker LLM for a fill plan for these fields, then validate it. Returns [] on any model
    error (the caller then drops to assisted apply, never guesses). The prompt carries NO personal
    data -- only field structure + the placeholder keys the plan may reference."""
    if not fields:
        return []
    public = [f.public() for f in fields]
    try:
        raw = llm.plan_form_fill(public, list(available_keys), role=role, company=company, jd=jd)
    except Exception:                            # noqa: BLE001 - model/broker blip -> no plan
        return []
    return parse_plan(raw or {}, fields)


def plan_form(fields: list[FormField], ctx: KnownContext, llm=None, *, role: str = "",
              jd: str = "") -> KnownResult:
    """The whole planner: the known pass, then the model for what is left (if any and if a model
    is given). Returns the KnownResult with the model's validated actions appended."""
    res = plan_known(fields, ctx)
    if res.rest and llm is not None:
        ai = build_fill_plan(res.rest, llm, role=role, company=ctx.company, jd=jd)
        planned = {a.ref for a in ai}
        res.actions.extend(ai)
        res.rest = [f for f in res.rest if f.ref not in planned]
    return res
