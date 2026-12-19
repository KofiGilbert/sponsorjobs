"""An employer's name as plain words, and its website as a domain (2026-12-18).

Shared by the app's logo lookup (ui/app.py /api/logo) and the feed build's company-website step
(sourcing/company_sites.py), so both read a company name the same way: the feed's
company -> domain map is keyed by `company_key`, and the app looks a name up with the same key.
No network here.
"""

from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import urlsplit

# Trailing words of a LEGAL filing name (sourcing/brands.py keeps the same idea for display).
CO_LEGAL = frozenset("""
inc incorporated llc corp corporation co company ltd limited lp llp pllc plc pbc pc gmbh ag sa
nv bv srl sas
""".split())

# Hosts that carry MANY employers' jobs: their domain is never one employer's own. The list lives
# in seed/shared_job_hosts.txt (packaged with seed/), so this module holds no job-board names.
_HOSTS_FILE = Path(__file__).resolve().parents[1] / "seed" / "shared_job_hosts.txt"
SHARED_JOB_HOSTS = frozenset(
    line.strip().lower() for line in _HOSTS_FILE.read_text(encoding="utf-8").splitlines()
    if line.strip() and not line.lstrip().startswith("#"))

# A "website" on these is usually a profile page or a site builder's shared domain, not the
# employer's own domain: a logo for it would be the platform's logo. Kept only for the platform
# itself (LinkedIn's website is linkedin.com).
_NOT_A_COMPANY_SITE = SHARED_JOB_HOSTS | frozenset("""
facebook.com instagram.com twitter.com x.com youtube.com tiktok.com linktr.ee medium.com
github.com github.io gitlab.io wixsite.com wix.com squarespace.com wordpress.com blogspot.com
godaddysites.com weebly.com webflow.io carrd.co notion.site sites.google.com
crunchbase.com freehire.me
""".split())

SECOND_LEVEL = frozenset("co com org net ac gov edu".split())

_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_DOMAIN_RE = re.compile(rf"^(?:{_LABEL}\.)+[a-z]{{2,24}}$")


def company_words(company: str) -> list:
    """A company name as plain lower-case words, legal suffixes and a leading 'The' dropped:
    "Cisco Systems, Inc." -> ['cisco', 'systems']; "Amazon.com Services LLC" -> ['amazon',
    'services']; "Ernst & Young LLP" -> ['ernst', 'young']."""
    s = (company or "").strip().lower()
    s = re.sub(r"\.(com|net|org|io|ai)\b", " ", s)     # "amazon.com services" -> "amazon services"
    s = s.replace(".", "")                              # "l.l.c." -> "llc", "s.a." -> "sa"
    words = re.sub(r"[^a-z0-9]+", " ", s).split()
    if len(words) > 1 and words[0] == "the":
        words = words[1:]
    while len(words) > 1 and words[-1] in CO_LEGAL:
        words.pop()
    if words and words[-1] in CO_LEGAL:                # a name that is ALL suffix -> nothing
        return []
    return words


def company_key(company: str) -> str:
    """The key a company is filed under in the feed's company -> domain map: its words, one space
    apart ("" for a name with no words)."""
    return " ".join(company_words(company))


def registrable_domain(host: str) -> str:
    """'jobs.cisco.com' -> 'cisco.com', 'careers.bbc.co.uk' -> 'bbc.co.uk'."""
    parts = [p for p in (host or "").strip().lower().rstrip(".").split(".") if p]
    if len(parts) < 2:
        return ""
    if len(parts) >= 3 and len(parts[-1]) == 2 and parts[-2] in SECOND_LEVEL:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def clean_domain(value) -> str:
    """`value` when it is a plain domain name ("acme.com", "bbc.co.uk"), lower-cased; else "".
    Nothing else gets through: no scheme, path, port, user, spaces or IP address, so the value
    is safe to put into a logo service's URL path."""
    d = str(value or "").strip().lower().rstrip(".")
    if not d or len(d) > 253 or not _DOMAIN_RE.match(d):
        return ""
    return d


def site_domain(website, company: str = "") -> str:
    """The employer's own domain from a website address ("https://www.acme.com/about" ->
    "acme.com"), or "" when there is none, it does not parse, or it is a shared host (a job
    board, a social profile, a site builder) rather than the employer's own site. A shared host
    is kept only when it is the company's own name (`company` "LinkedIn" -> linkedin.com)."""
    s = str(website or "").strip()
    if not s:
        return ""
    if "://" not in s:
        s = "https://" + s
    try:
        host = (urlsplit(s).hostname or "").lower()
    except ValueError:
        return ""
    dom = clean_domain(registrable_domain(host))
    if not dom:
        return ""
    if dom in _NOT_A_COMPANY_SITE or host in _NOT_A_COMPANY_SITE:
        words = company_words(company)
        label = dom.split(".")[0]
        if not words or label not in ("".join(words), words[0]) or host in _NOT_A_COMPANY_SITE - {dom}:
            return ""
    return dom


# -- the employer's domain read from a posting's own address (2026-12-18) -------------------- #
# On Kofi's board most rows link to a hiring system (capitalone.wd12.myworkdayjobs.com,
# job-boards.greenhouse.io/adyen) or to the employer's site under a name that is not its filing
# name (thermofisher.com for "Thermo Fisher Scientific", gdit.com for "General Dynamics
# Information Technology", capitalonecareers.com). The app guessed "<filing name>.com" for those
# ("capitaloneservices.com"), which has no logo, so most tiles stayed empty. The employer's OWN
# choices in its address are better evidence: the site it posts on, and the name it gave itself
# in its hiring system. A label is used only when it IS the company's name, its leading whole
# words, or (for a site it posts on) its initials; never a substring ("Discord" is not "cisco").

# Words in a careers site's name around the brand: capitalonecareers -> capitalone.
_CAREER_AFFIXES = ("careers", "career", "jobs", "job", "talent", "hiring", "recruiting", "work",
                   "joinus", "join")
# Host labels of a hiring system that name the system or a server, never the employer.
_ATS_NOISE = frozenset("""
www www1 www2 jobs job careers career boards board job-boards apply app external en us us1 us2
us3 eu fa ocs hcm hcmui recruiting recruiting2 portal secure sites site cx talent candidate
candidates hr myjobs workforcenow api embed
""".split())
_WD_LABEL = re.compile(r"^wd\d+$")
# A first word this common is no one company's name on its own ("American Transport Team" on a
# tenant called "american" would get american.com).
_COMMON_FIRST = frozenset("""
american america national united general first global international us usa north south east west
new city state county university community health medical bank group capital central pacific
atlantic southern northern western eastern great best premier advanced applied
""".split())
# Plain words that, alone or together, name no one company: "worldwide" (World Wide Technology's
# hiring-system name) is someone else's .com.
_GENERIC_WORDS = _COMMON_FIRST | frozenset("""
world wide home care life family data digital smart energy power systems system services service
solutions technology technologies group holdings partners associates enterprise enterprises
industries financial medical healthcare network networks management consulting
""".split())
_SCHOOL_WORDS = frozenset("university college".split())


def _strip_career_affix(label: str) -> str:
    for a in _CAREER_AFFIXES:
        if label.endswith(a) and len(label) - len(a) >= 3:
            return label[: -len(a)].rstrip("-")
        if label.startswith(a) and len(label) - len(a) >= 3:
            return label[len(a):].lstrip("-")
    return label


def _name_forms(company: str) -> list:
    """The company's words, and its words with "&" read as "and" ("Legal & General" is
    LegalAndGeneral in its own hiring system)."""
    forms = []
    for name in (company, (company or "").replace("&", " and ")):
        w = company_words(name)
        if w and w not in forms:
            forms.append(w)
    return forms


def label_is_company(label: str, company: str, *, initials: bool = False) -> bool:
    """Is `label` (one host label or a hiring-system slug, any case) this company's own name?
    True when it is the whole name, its leading whole words ("capitalone" for "Capital One
    Services", "thermofisher" for "Thermo Fisher Scientific"; at least 4 letters), the name
    followed by more letters ("toasttab" for "Toast", "gapinc" for "Gap"; only for `initials`
    callers, a site the employer posts on) or, with `initials`, the first letters of 3+ words
    ("gdit", "hcsc")."""
    lab = re.sub(r"[^a-z0-9]", "", (label or "").lower())
    if len(lab) < 2:
        return False
    for words in _name_forms(company):
        joined = "".join(words)
        if lab == joined:
            return True
        acc = ""
        for i, w in enumerate(words[:-1]):
            acc += w
            # a site the employer posts on is its own; a plain word in a hiring system is not
            if acc == lab and len(lab) >= 4 and (initials or (
                    not (i == 0 and w in _COMMON_FIRST)
                    and not all(x in _GENERIC_WORDS for x in words[: i + 1]))):
                return True
            if len(acc) >= len(lab):
                break
        if initials:
            if len(joined) >= 3 and lab.startswith(joined) and len(lab) - len(joined) <= 4:
                return True
            # initials of the name as written, legal word included ("hcsc" is Health Care
            # Service Corporation)
            raw = [w for w in re.sub(r"[^a-z0-9]+", " ", (company or "").lower()).split()
                   if w not in ("of", "and", "the", "for")]
            for ws in (words, raw):
                if len(ws) >= 3 and len(lab) >= 3 and lab == "".join(w[0] for w in ws):
                    return True
    return False


def own_site_domain(host: str, company: str) -> str:
    """The employer's own website from the host it posts jobs on, or "": the host must not be a
    shared job host, and its name (with a careers word around it dropped) must be the company's
    name (label_is_company, initials allowed). A careers-only site gives the brand's domain
    (capitalonecareers.com -> capitalone.com)."""
    h = (host or "").strip().lower().split(":")[0].rstrip(".")
    dom = clean_domain(registrable_domain(h))
    if not dom or dom in _NOT_A_COMPANY_SITE:
        return ""
    label, _, tld = dom.partition(".")
    if label_is_company(label, company, initials=True):
        return dom
    bare = _strip_career_affix(label)
    if bare != label and label_is_company(bare, company, initials=True):
        return clean_domain(f"{bare}.{tld}")
    return ""


def hiring_system_domain(url_or_host: str, company: str, path: str = "") -> str:
    """The domain an employer most likely owns, from the name it gave itself in a hiring system
    ("capitalone" in capitalone.wd12.myworkdayjobs.com, "LegalAndGeneral" in
    jobs.smartrecruiters.com/LegalAndGeneral, "mistral.ai" in jobs.ashbyhq.com/mistral.ai) when
    that name IS the company's (label_is_company, no initials). "<name>.com", or the slug itself
    when it is a domain; "" otherwise. Only for hosts on the shared job host list: on any other
    host see own_site_domain. `path` is the address's path (or just its first part) when
    `url_or_host` is a bare host."""
    s = str(url_or_host or "").strip()
    if "://" in s:
        try:
            parts = urlsplit(s)
            host, path = (parts.hostname or ""), (parts.path or path)
        except ValueError:
            return ""
    else:
        host = s
    host = host.lower().split(":")[0].rstrip(".")
    dom = registrable_domain(host)
    if not dom or dom not in SHARED_JOB_HOSTS:
        return ""
    subs = [x for x in host[: -len(dom)].rstrip(".").split(".") if x]
    seg = next((p for p in str(path or "").split("/") if p), "")
    cands = [x for x in subs if x not in _ATS_NOISE and not _WD_LABEL.match(x)]
    cands = [re.sub(r"^(careers|jobs)-", "", x) for x in cands]
    if seg:
        cands.append(seg.lower())
    # a school's own name in its hiring system is its .edu ("cornell" for Cornell University)
    tld = "edu" if _SCHOOL_WORDS & set(company_words(company)) else "com"
    for c in cands:
        if "." in c:
            d = clean_domain(c)
            if d and d not in _NOT_A_COMPANY_SITE and label_is_company(d.split(".")[0], company):
                return d
            continue
        if label_is_company(c, company):
            return clean_domain(re.sub(r"[^a-z0-9-]", "", c) + "." + tld)
    return ""


def domains_from_rows(rows) -> dict:
    """{company key: domain} learned from the feed's own rows, at feed build time: the site each
    company posts its jobs on (own_site_domain), so every row of that company gets it, including
    rows that link to a hiring system or a job board. A company seen on two different own sites
    keeps the one most of its rows use. No network."""
    from collections import Counter, defaultdict
    seen: dict = defaultdict(Counter)
    for r in rows or ():
        url = str(r.get("url") or "")
        try:
            host = urlsplit(url).hostname or ""
        except ValueError:
            continue
        if not host:
            continue
        for name in {str(r.get("display_name") or ""), str(r.get("company") or "")}:
            k = company_key(name)
            if not k:
                continue
            d = own_site_domain(host, name)
            if d:
                seen[k][d] += 1
    return {k: c.most_common(1)[0][0] for k, c in seen.items()}


# -- a department or job family in the company field (2026-12-18) ---------------------------- #
# A feed row once named its company "Information Technology" (HCSC's IT department, as the
# source listed it), and the sponsor lookup then matched an unrelated "Information Technology
# Management Consulting Inc". These are names of a team or a kind of work, never an employer.
_DEPARTMENTS = frozenset("""
information technology|it|technology|engineering|software engineering|finance|accounting|
human resources|hr|people|people operations|talent acquisition|recruiting|operations|sales|
marketing|research|research and development|r&d|legal|administration|administrative|
customer service|customer success|customer support|support|manufacturing|supply chain|logistics|
product|product management|design|data|analytics|data and analytics|nursing|clinical|security|
information security|cybersecurity|executive|management|corporate|general|other|internal|
facilities|procurement|purchasing|compliance|risk|audit|quality|business development|strategy|
communications|healthcare|retail|professional services|consulting|it services|
""".replace("\n", "").split("|")) - {""}


def is_department_name(name: str) -> bool:
    """Is this "company" really a department or a kind of work ("Information Technology",
    "Human Resources", "Manufacturing")? Then it names no employer."""
    s = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9& ]+", " ", (name or "").lower())).strip()
    s = s.replace("&", "and").replace(" and ", " and ")
    return bool(s) and (s in _DEPARTMENTS or s.replace(" and ", " & ") in _DEPARTMENTS)


def fix_department_companies(rows) -> tuple:
    """Rows whose company is missing or is a department ("Information Technology") get the
    employer named by the other rows posted on the same employer site (careers.hcsc.com ->
    "Health Care Service Corporation", the name that site is the own site of, see
    own_site_domain); a row with no such site is left out, since a job with no employer cannot be
    shown honestly. Returns (rows kept, number renamed, number left out). Rows are changed in
    place. No network."""
    from collections import Counter, defaultdict

    def site_of(r):
        try:
            host = (urlsplit(str(r.get("url") or "")).hostname or "").lower()
        except ValueError:
            return ""
        d = registrable_domain(host)
        return "" if (not d or d in _NOT_A_COMPANY_SITE) else d

    def blank(r):
        name = str(r.get("company") or "").strip()
        return not name or is_department_name(name)

    names: dict = defaultdict(Counter)
    for r in rows:
        if blank(r):
            continue
        d = site_of(r)
        name = str(r.get("company") or "").strip()
        if d and own_site_domain(d, name):
            names[d][name] += 1
    kept, renamed, dropped = [], 0, 0
    for r in rows:
        if not blank(r):
            kept.append(r)
            continue
        d = site_of(r)
        if d and names.get(d):
            name = names[d].most_common(1)[0][0]
            r["company"] = name
            if "display_name" in r:
                r["display_name"] = name
            renamed += 1
            kept.append(r)
        else:
            dropped += 1
    return kept, renamed, dropped
