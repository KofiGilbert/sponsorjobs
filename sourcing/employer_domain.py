"""An employer's name as plain words, and its website as a domain (2026-12-18).

Shared by the app's logo lookup (ui/app.py /api/logo) and the feed build's company-website step
(sourcing/company_sites.py), so both read a company name the same way: the feed's
company -> domain map is keyed by `company_key`, and the app looks a name up with the same key.
No network here.
"""

from __future__ import annotations

import re
from urllib.parse import urlsplit

# Trailing words of a LEGAL filing name (sourcing/brands.py keeps the same idea for display).
CO_LEGAL = frozenset("""
inc incorporated llc corp corporation co company ltd limited lp llp pllc plc pbc pc gmbh ag sa
nv bv srl sas
""".split())

# Hosts that carry MANY employers' jobs: their domain is never one employer's own.
SHARED_JOB_HOSTS = frozenset("""
myworkdayjobs.com myworkdaysite.com workday.com greenhouse.io lever.co ashbyhq.com workable.com
smartrecruiters.com recruitee.com icims.com taleo.net oraclecloud.com successfactors.com
successfactors.eu jobvite.com bamboohr.com breezy.hr applytojob.com jazzhr.com eightfold.ai
phenompeople.com dayforcehcm.com ultipro.com paylocity.com rippling.com rippling-ats.com gem.com
teamtailor.com personio.de personio.com pinpointhq.com linkedin.com indeed.com glassdoor.com
ziprecruiter.com monster.com dice.com remotive.com remoteok.com remoteok.io adzuna.com
weworkremotely.com wellfound.com angel.co builtin.com ycombinator.com workatastartup.com
""".split())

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
