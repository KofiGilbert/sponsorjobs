"""Keep the feed to roles an INTERNATIONAL STUDENT can actually take (CLAUDE.md §8).

A sponsor badge is an EMPLOYER-level signal: it says the company has sponsored an H-1B
before, not that a given opening is open to a non-citizen. Two big categories of role slip
through that gap and are dead ends for an F-1/OPT candidate, even at a genuine sponsor:

  1. Roles that state a hard bar — "U.S. citizenship required", "active security clearance",
     "no visa sponsorship". Detected from the job description.
  2. Defense / intelligence / government-IT contractors. They appear in H-1B data (they do
     sponsor a few commercial roles), so the badge is technically valid, but their PUBLIC
     postings are overwhelmingly clearance/citizen-only — a live Adzuna pull was 27% Lockheed
     Martin alone. For this audience that's noise, so we drop these employers from the feed.

This is the quality layer that makes our board feel like Migrate Mate's — jobs students
actually care about — rather than a raw sponsor-tagged dump. It is deliberately conservative
about #1 (only unambiguous negative phrasing) so it never hides a role that DOES sponsor, and
the employer list in #2 is a short, curated set of well-known primes, not a broad guess.
"""

from __future__ import annotations

import csv
import re
from functools import lru_cache
from pathlib import Path

from .adstance import RESTRICTED_SRC
from .sponsors import normalize_employer

# Unambiguous "you must be a US person" phrasing. Kept tight so a positive line like
# "we are happy to sponsor visas" is never caught — every branch needs an explicit bar.
# The citizenship / green-card / clearance branches live in sourcing/adstance.py
# (RESTRICTED_SRC), where the ad reader turns the same sentences into the "restricted" chip
# the app and the extension show; one source, so the board and the chips never disagree.
_NO_SPONSORSHIP_SRC = (
    r"no\s+(visa\s+)?sponsorship|not\s+(able|eligible)\s+to\s+sponsor"
    r"|unable\s+to\s+sponsor|do(es)?\s+not\s+(offer|provide|sponsor)\s+(visa\s+)?sponsor"
    r"|will\s+not\s+sponsor|without\s+(visa\s+)?sponsorship"
    r"|sponsorship\s+is\s+not\s+(available|offered|provided)"
    r"|not\s+(provide|offer)\s+(visa\s+)?sponsorship")
_EXCLUDE_RE = re.compile("(" + RESTRICTED_SRC + "|" + _NO_SPONSORSHIP_SRC + ")", re.I)
_NO_SPONSORSHIP_RE = re.compile(_NO_SPONSORSHIP_SRC, re.I)


def feed_ad_stance(text: str) -> dict:
    """What the ad says about sponsorship, for the central feed: sourcing.adstance.ad_stance,
    plus one fallback. The crawl used to DROP a role whose description matched the blunt
    no-sponsorship phrasings above; the careful ad reader misses a few of those ("authorized to
    work in the US without sponsorship", with no visa word beside it). Now that the feed build
    stores every role (2026-11-25), such a role must still never be a sponsor row, so it is
    marked "not_offered" here with the sentence that matched: exactly the roles the old crawl
    hid from a visa holder are the ones the board now labels."""
    from .adstance import NOT_OFFERED, RESTRICTED, ad_stance
    st = ad_stance(text)
    if st["stance"] in (NOT_OFFERED, RESTRICTED) or not text or "sponsor" not in text.lower():
        return st
    m = _NO_SPONSORSHIP_RE.search(text)
    if not m:
        return st
    start = max(text.rfind(c, 0, m.start()) for c in ".!?\n") + 1
    ends = [i for i in (text.find(c, m.end()) for c in ".!?\n") if i >= 0]
    end = min(ends) + 1 if ends else len(text)
    return {"stance": NOT_OFFERED, "sentence": " ".join(text[start:end].split())[:300]}

# Curated defense / intelligence / government-services contractors whose public listings are
# overwhelmingly clearance- or citizenship-gated. Normalized names; subsidiaries match by
# prefix ("general dynamics information technology" -> "general dynamics"). Short and
# well-known on purpose — a wrong exclusion loses a real sponsor, so we only list primes.
_CLEARANCE_EMPLOYERS = {normalize_employer(x) for x in (
    # Primes
    "Lockheed Martin", "Northrop Grumman", "Raytheon", "RTX", "General Dynamics",
    "L3Harris Technologies", "L3 Technologies", "SAIC", "Booz Allen Hamilton", "Leidos",
    "Huntington Ingalls Industries", "BAE Systems", "CACI International", "ManTech",
    "Peraton", "Parsons", "MITRE", "Battelle", "Draper", "The Aerospace Corporation",
    "GDIT", "Nightwing",
    # National labs / FFRDCs (US-citizen-gated)
    "Sandia National Laboratories", "Los Alamos National Laboratory",
    "Lawrence Livermore National Laboratory", "MIT Lincoln Laboratory",
    "Johns Hopkins Applied Physics Laboratory", "Idaho National Laboratory",
    # Mid-tier defense / intel / gov-services (clearance-dominant public postings)
    "ENSCO", "KBR", "Amentum", "V2X", "Cubic", "SimVentions", "Sierra Nevada Corporation",
    "Anduril", "Noblis", "Vectrus", "Torch Technologies", "Riverside Research",
    "Two Six Technologies", "BlueHalo", "Systems Planning and Analysis", "Sierra Space",
    "Ball Aerospace", "Perspecta", "Engility", "Vencore", "ECS Federal",
    "Radiance Technologies", "Applied Signal Technology",
)}


@lru_cache(maxsize=200_000)
def employer_is_clearance_heavy(company: str) -> bool:
    """True for a curated defense/intel/gov-services prime (or a subsidiary of one), whose
    public roles are overwhelmingly clearance/citizen-only. Cached: the feed build asks once
    per row, and a few thousand employer names cover every row."""
    norm = normalize_employer(company)
    if not norm:
        return False
    return any(norm == e or norm.startswith(e + " ") for e in _CLEARANCE_EMPLOYERS)


def role_excludes_international(company: str = "", jd_text: str = "") -> bool:
    """True when a role is a dead end for an F-1/OPT candidate: a clearance-heavy employer,
    or a description that states a citizenship / clearance / no-sponsorship bar."""
    if employer_is_clearance_heavy(company):
        return True
    return bool(jd_text and _EXCLUDE_RE.search(jd_text))


def is_intl_student_accessible(job: dict) -> bool:
    """Convenience for filtering a sourced-job dict: keep only roles a student can take.
    Judges the description it is GIVEN: for a row from a list-only feed whose description has
    not been fetched yet this can only judge the employer, so pair it with `is_jd_checked`
    before presenting such a row as accessible."""
    return not role_excludes_international(job.get("company", ""), job.get("jd_text", ""))


# Feeds whose rows arrive WITHOUT a description (it is fetched per posting, later): Workday's
# cxs list and SmartRecruiters' postings list both omit the body. Until that fetch has happened
# the citizenship / clearance / no-sponsorship check above has had nothing to read, so such a
# row is "unchecked", not "accessible". The refresh reads the detail before keeping a row
# (service.select_checked_rows); a row stored earlier without one is hidden until it is opened
# and checked (feedclient.fill_list_only_detail).
LIST_ONLY_SOURCES = frozenset({"workday", "smartrecruiters"})


def is_list_only(job: dict) -> bool:
    """Is this row from a feed that delivers no description inline (LIST_ONLY_SOURCES)?"""
    return (job.get("source") or "") in LIST_ONLY_SOURCES


def is_jd_checked(job: dict) -> bool:
    """Has the accessibility check actually seen this row's description? True for every feed
    that delivers descriptions inline. For a list-only feed (Workday, SmartRecruiters) it is true
    only once the row holds one: `has_jd` on a slim list_jobs row, else a non-blank `jd_text`. A
    row that is not checked must never be shown or published as accessible (CLAUDE.md §6 quality
    rule)."""
    if not is_list_only(job):
        return True
    if "has_jd" in job:
        return bool(job.get("has_jd"))
    return bool((job.get("jd_text") or "").strip())


# --------------------------------------------------------------------------- #
# Entry-level / new-grad detection — most international students ARE new grads,
# so surfacing early-career roles is a quality signal (Migrate Mate has a whole
# "Graduate Jobs" page). Title-first, since a role's level is almost always in the
# title and the list view carries no JD.
# --------------------------------------------------------------------------- #

# Seniority in the title overrides everything: a "Senior" or "Staff" role is not entry
# even if some other word looks junior. \b-guarded; roman-numeral II/III/IV catch levelled
# titles ("Engineer II"); "sr"/"jr" only as whole tokens.
_SENIOR_RE = re.compile(
    r"\b(senior|sr\.?|staff|principal|\blead\b|director|head\s+of|"
    r"vp|vice\s+president|chief|c[te]o|distinguished|expert|architect|"
    r"ii|iii|iv|10\+|[6-9]\+\s*years?)\b", re.I)

_ENTRY_TITLE_RE = re.compile(
    r"\b(intern|internship|new\s*grad(uate)?|recent\s+grad(uate)?|entry[\s-]*level|"
    r"junior|jr\.?|early\s*career|associate|apprentice|trainee|rotational|"
    r"campus|university\s+grad(uate)?|graduate\s+(program|engineer|analyst|developer|scheme)|"
    r"level\s*1|grad\s+role)\b", re.I)

# In a JD, a low required-experience line marks early-career even if the title is neutral.
_ENTRY_JD_RE = re.compile(
    r"(0\s*[-to]+\s*2\s*years|1\s*[-to]+\s*2\s*years|no\s+(prior\s+)?experience\s+(required|necessary)"
    r"|new\s*grad|recent\s+graduate|entry[\s-]*level|early[\s-]*career)", re.I)


def is_entry_level(title: str, jd_text: str = "") -> bool:
    """True for an early-career / new-grad role. Precise by design (a senior signal in the
    title always wins), so the 'Entry-level' filter surfaces genuinely junior roles rather
    than everything unlabelled."""
    t = title or ""
    if _SENIOR_RE.search(t):
        return False
    if _ENTRY_TITLE_RE.search(t):
        return True
    return bool(jd_text and _ENTRY_JD_RE.search(jd_text))


# Sources that are aggregators, not a company's own board. A board on the watchlist is there
# because the company has a sponsorship record (unless it is on the general-board list below,
# 2026-11-25), so its rows always fit the product's promise;
# an aggregator row fits only when the employer carries a sponsor badge or the posting itself
# states sponsorship (decided 2026-10-01: sponsor-relevant only, like niche boards such as
# H1BGrader, rather than an Indeed-style "everything, ranked" list). Since 2026-11-20 the feed
# also carries a capped slice of general rows for job seekers who need no sponsorship; every row
# is marked `sponsor_relevant` (this check) so the app's "Sponsors only" filter shows exactly the
# board it showed before.
# (2026-11-24) Job boards that copy an employer's posting and link back to their own page, not to
# the employer's application. FreeHire mixes these in (its row `source` names the board): about a
# third of its newest US rows were LinkedIn copies, which open on a sign-in wall the apply agent
# must never drive (CLAUDE.md section 7). The board shows the employer's own posting or nothing,
# so such a row is dropped when the feed is built and when the app reads a feed built before this
# rule. The hosts are the apply side's own list of sites that ban automation
# (submit/allowlist.PROHIBITED_HOSTS), plus a few boards that only re-post.
# (2026-12-16) More boards FreeHire relays, found when a Citigroup role opened Adzuna, which sent
# the person on to Experteer's sign-in wall instead of Citi's own posting: Himalayas and WhatJobs
# copy postings to their own pages, and a Hacker News "Who is hiring" comment is not a posting.
REPOST_ONLY_HOSTS = ("powertofly.com", "simplyhired.com", "careerbuilder.com", "himalayas.app",
                     "whatjobs.com", "news.ycombinator.com")
# Boards with a domain per country (adzuna.com, adzuna.co.uk, adzuna.de ...), matched by site name.
REPOST_ONLY_SITES = frozenset({"adzuna"})


def is_job_board_link(url: str) -> bool:
    """Does this link open a job board's copy of a posting rather than the employer's own page?"""
    from submit.allowlist import PROHIBITED_HOSTS
    m = re.match(r"^\s*https?://([^/?#:]+)", str(url or ""), re.I)
    host = (m.group(1) if m else "").lower().rstrip(".")
    if not host:
        return False
    return (any(host == h or host.endswith("." + h) for h in PROHIBITED_HOSTS + REPOST_ONLY_HOSTS)
            or _site_name(url) in REPOST_ONLY_SITES)


AGGREGATOR_SOURCES = frozenset({"remotive", "adzuna", "arbeitnow", "remoteok", "jsearch", "freehire",
                                "hackernews"})


def _site_name(url: str) -> str:
    """The site's own name from a link's host: "adzuna" for www.adzuna.co.uk and adzuna.com."""
    m = re.match(r"^\s*https?://([^/?#:]+)", str(url or ""), re.I)
    labels = (m.group(1) if m else "").lower().rstrip(".").split(".")
    if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in ("co", "com", "org", "net", "ac", "gov"):
        return labels[-3]
    return labels[-2] if len(labels) >= 2 else ""


def is_listing_copy(job: dict) -> bool:
    """Does this row link to a job board's copy of the posting rather than the employer's own?
    A board whose terms or habits make it a repost (is_job_board_link), or one of the job boards we
    read ourselves (AGGREGATOR_SOURCES): FreeHire relays Adzuna rows whose link is the Adzuna
    listing, not the employer's page."""
    url = (job or {}).get("url") or ""
    return is_job_board_link(url) or _site_name(url) in AGGREGATOR_SOURCES


def _role_key(job: dict) -> str:
    """Company + title, place left out: a job board places a role in its own terms ("New York,
    Lincoln"), so the employer's copy of the same job is matched without the location."""
    from .ats import _norm_co
    from .dedup import _fold, _without_trailing_place
    co, title = _norm_co(job.get("company", "")), _fold(_without_trailing_place(job.get("title") or ""))
    return f"{co}::{title}" if co and title else ""


def drop_snippets(jobs: list[dict], texts: dict) -> tuple[list[dict], int]:
    """(rows, how many dropped): a row whose description is only a cut-off snippet of the posting
    (ats.looks_truncated: Adzuna's ~500 characters ending in an ellipsis, with or without a "full
    description on <site>" line after it) is never listed. Its JD cannot be shown in full or
    tailored from, and the app never asks the person to paste the text of a job it listed. A row
    with no stored text is left to is_jd_checked."""
    from .ats import looks_truncated
    kept = []
    for j in jobs:
        text = (texts.get(j.get("source_id")) or "").strip()
        if text and looks_truncated(j, text):
            continue
        kept.append(j)
    return kept, len(jobs) - len(kept)


def drop_listing_copies(jobs: list[dict]) -> tuple[list[dict], int]:
    """(rows, how many dropped): a job board's copy of a role whose employer copy (same company and
    title, linking to the employer) is also in `jobs` goes; the employer's copy stays. Order is
    kept."""
    employer = {_role_key(j) for j in jobs if not is_listing_copy(j)}
    employer.discard("")
    kept = [j for j in jobs if not (is_listing_copy(j) and _role_key(j) in employer)]
    return kept, len(jobs) - len(kept)


# Boards of employers with NO sponsorship record (2026-11-25, "every employer, not only
# sponsors"). The watchlist used to promise that every board on it belongs to a sponsor; since the
# product opened to all job seekers it also carries boards of employers the H-1B / PERM data does
# not know. Those are listed here (ats, board_id), beside the seed, so their rows are marked
# honestly: on the sponsor board only with a sponsor badge or an ad that offers sponsorship, the
# same rule as an aggregator row. A board NOT listed here keeps the old promise.
GENERAL_BOARDS_SEED = Path(__file__).resolve().parents[1] / "seed" / "watchlist_general.csv"
GENERAL_BOARD_FIELDS = ["ats", "board_id", "company", "url", "jobs", "us_jobs", "verified", "source"]


def board_key(ats: str, board_id: str) -> tuple[str, str]:
    """A board's identity, compared case-blind between the general list and a row's source_id."""
    return (str(ats or "").strip().lower(), str(board_id or "").strip().lower())


@lru_cache(maxsize=4)
def general_boards(path: str | None = None) -> frozenset:
    """{(ats, board_id)} of the watched boards whose employer has no sponsorship record
    (seed/watchlist_general.csv). Empty when the file is missing. Cached per path."""
    p = Path(path) if path else GENERAL_BOARDS_SEED
    out = set()
    try:
        with open(p, encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                if r.get("ats") and r.get("board_id"):
                    out.add(board_key(r["ats"], r["board_id"]))
    except OSError:
        return frozenset()
    return frozenset(out)


def is_general_board_row(job: dict) -> bool:
    """Is this row from a watched board of an employer with no sponsorship record? Read from the
    row's own source_id ("<ats>:<board_id>:<job id>", sourcing.ats._job)."""
    parts = str(job.get("source_id") or "").split(":", 2)
    if len(parts) < 3 or not parts[1]:
        return False
    return board_key(parts[0], parts[1]) in general_boards()


def is_sponsor_relevant(job: dict) -> bool:
    """Is this row on the SPONSOR board (the app's "Sponsors only" view)? A row at a watched
    sponsor's board: yes. An aggregator row, or a row from a board of an employer with no
    sponsorship record (general_boards): only with a sponsor badge (`visa`, set by
    SponsorDB.tag_jobs for US roles) or a posting that states sponsorship. Never when the ad
    itself says no, or the employer is a clearance-heavy contractor: those rows are general
    rows, shown to people who need no sponsorship."""
    if job.get("ad_stance") in ("not_offered", "restricted"):
        return False                      # the ad itself rules the role out for a visa holder
    if employer_is_clearance_heavy(job.get("company", "")):
        return False                      # citizenship / clearance roles: general, never sponsor
    if (job.get("source") or "") not in AGGREGATOR_SOURCES and not is_general_board_row(job):
        return True
    if job.get("visa"):
        return True
    return job.get("sponsorship_stated") is True or job.get("ad_stance") == "offered"


# Words that mark a title as written in another language (Spanish, French, German, Portuguese),
# whole words only. "Cafe" or "Senior" alone never trip it.
_NON_ENGLISH_TITLE = re.compile(
    r"\b(de|del|y|para|con|und|f(?:ü|ue)r|mit|et|pour|avec|der|die|das|em|com|vaga)\b|\(m/w/d\)|\(h/f\)",
    re.I)


def looks_english(text: str, min_ratio: float = 0.9) -> bool:
    """A cheap language check for the general (non-sponsor) feed rows, read from the title: at
    least ``min_ratio`` of its letters are plain ASCII, and it has none of the common Spanish,
    French, German or Portuguese function words. Empty text is not English."""
    t = text or ""
    letters = [c for c in t if c.isalpha()]
    if not letters:
        return False
    if sum(1 for c in letters if c.isascii()) / len(letters) < min_ratio:
        return False
    return not _NON_ENGLISH_TITLE.search(t)
