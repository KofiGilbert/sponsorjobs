"""Workday career sites: the public, keyless JSON behind every *.myworkdayjobs.com board
(GREEN lane -- CLAUDE.md §6). The biggest H-1B sponsors (NVIDIA, Intel, Cisco, Qualcomm, Visa,
Target, Adobe, US Bank...) hire through Workday, so this is the single largest lever on the
job count. Verified live 2026-09-30:

  * list   : POST https://{tenant}.wd{n}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs
             body {"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": ""}
             -> {"total": N, "jobPostings": [{"title", "externalPath", "locationsText",
                 "postedOn": "Posted Today|Yesterday|N Days Ago|30+ Days Ago", "bulletFields"}]}
             GET answers 400; limit maxes at 20; the list never pages past 2000, and an offset at
             or beyond `total` WRAPS to the first page, so paging must stop on a repeat.
  * detail : GET  https://{host}/wday/cxs/{tenant}/{site}{externalPath}
             -> {"jobPostingInfo": {"jobDescription" (HTML), "startDate", "location", "timeType",
                 "jobReqId", "externalUrl", "remoteType"?}, "hiringOrganization": {"name"}}
  * robots : GET  https://{host}/robots.txt names the tenant's career site(s) in its Sitemap /
             Allow lines (a non-existent tenant answers 422). This is how discovery learns the
             site name; the landing page redirect is a fallback (it answers 406 to non-browsers,
             and we do not pretend to be one).

Politeness: one small request at a time per tenant with a short gap, a bounded 429 / 5xx
back-off that honours Retry-After, hard timeouts, a per-board row cap (WORKDAY_MAX_JOBS), and
JDs fetched lazily -- only for rows the store does not already hold, capped per board per run
(WORKDAY_MAX_DETAIL). A site whose robots.txt disallows crawling is left alone. Submission on
Workday is ASSISTED only (submit/allowlist.py); this module reads postings, nothing more.
"""

from __future__ import annotations

import os
import re
import time
import urllib.error
import zlib
from datetime import date, timedelta
from typing import NamedTuple
from urllib.parse import urlsplit

from .ats import (_WORKDAY_BOARD_ID_RE, _job, fetch_json, fetch_with_backoff, html_to_text,
                  retry_after_seconds)
from .discover import (PROBE_TIMEOUT, confirms, distinctive_tokens, foreign_qualified, has_brand, name_match_count, prose_confirms, slug_guesses)

WD_DOMAIN = "myworkdayjobs.com"
# The Workday instances a tenant can live on: the ones whose wildcard DNS resolves (checked
# 2026-09-30; wd2/wd4/wd6-8 do not exist). wd1/wd3/wd5 carry most US enterprises; wd12 is real
# too (qualcomm.wd12). Each probe is one tiny robots.txt GET.
# Ordered by how many watched tenants live on each (2026-10-12 seed: wd1 59, wd5 44, wd3 7,
# wd12 6, wd103 2), so a hit is usually found on the first or second robots.txt.
WD_INSTANCES = (1, 5, 3, 12, 103, 10)
# Newer instances whose wildcard DNS also resolves and answer (checked 2026-10-12; wd104
# resolves but times out, so it is left out). Rarer, so discovery
# asks them only for an employer's most likely tenant slug (MAX_EXTRA_SLUGS), not every guess.
WD_EXTRA_INSTANCES = (102, 105, 107, 108, 109, 115, 120, 501, 502, 503, 504)
MAX_EXTRA_SLUGS = 1
MAX_WD_SLUGS = 5                # tenant guesses per employer (each costs one robots.txt per instance)
# Site names asked when a live tenant's robots.txt names no site and gives no redirect: the
# ones the watched tenants use most. Never asked when robots.txt disallows them.
# Extended 2026-10-23 from the 369 watched sites: External 35, Careers 17, careers 8,
# External_Careers 7, External_Career_Site 5, ExternalCareers 4, jobs 4 (then Search, Jobs, EXT 3).
COMMON_SITES = ("External", "Careers", "External_Careers", "careers", "External_Career_Site",
                "ExternalCareers", "jobs")
PAGE = 20                       # Workday's maximum page size
LIST_CEILING = 2000             # the list endpoint never pages past this
DEFAULT_MAX_JOBS = 1000         # rows per board per refresh (env WORKDAY_MAX_JOBS)
DEFAULT_MAX_DETAIL = 200        # JD fetches per board per refresh (env WORKDAY_MAX_DETAIL)
REQUEST_GAP = 0.15              # seconds between consecutive requests to one tenant
MAX_RETRIES = 2                 # extra tries after a 429 / 5xx before giving up on the request
MAX_BACKOFF = 60.0
# Discovery reads up to IDENTITY_POSTINGS details per candidate site across many guessed tenants,
# so its 429 / 5xx back-off is a REAL pause (Retry-After when given) capped shorter than a
# board refresh's: long enough to honour the edge, short enough that one slow tenant cannot
# park a crawl. (It used to be a no-op lambda, which made the retries fire instantly.)
DISCOVERY_MAX_BACKOFF = 15.0

LIST_BODY = {"appliedFacets": {}, "limit": PAGE, "offset": 0, "searchText": ""}

# Splitting a board past the 2,000-row ceiling (2026-10-23). A board's own facets partition its
# list (CVS Health: 19,541 jobs; `jobFamilyGroup` "Retail Store & Pharmacy" 12,720, "Clinical
# Services" 1,964, ...), the counts are conditional on the facets already applied, and several ids
# of one facet are OR-ed. So a giant board is read as several queries of at most 2,000 rows each,
# deduplicated by posting. Limits found live on CVS: 200 OR-ed location ids answer, 400 answer
# 500; a 5,145-value `locations` facet is useless as a key (every page still carries the whole
# 450 KB facet list, two minutes a page), so only facets with few values split a board.
SPLIT_MAX_VALUES = 60           # a facet with more values than this is not used to split
GROUP_MAX_IDS = 100             # facet ids OR-ed in one query
SPLIT_MAX_DEPTH = 2             # facets stacked on top of each other (family, then full/part time)
DEFAULT_SPLIT_SECONDS = 600     # wall clock a board may spend on split queries per refresh
#                                 (env WORKDAY_SPLIT_SECONDS); the queries rotate between
#                                 refreshes, so a board too big for one run is covered over several

# The country facet's US value, as tenants spell it. Most name the facet `locationCountry`
# (also `Location_Country`, `LocationCountry`, `Country`, a custom `CF_..._Country_...`); NVIDIA
# uses `locationHierarchy1`, whose top level is the country. A facet such as `locations`
# can hold a single office called "United States" and is NOT a country filter.
US_COUNTRY_VALUES = {"united states of america", "united states", "usa"}
_LOCATION_ROWS = re.compile(r"^\d+\s+Locations?$", re.I)


def _is_country_param(param: str) -> bool:
    p = (param or "").lower()
    return "country" in p or p == "locationhierarchy1"


def us_country_facet(facets) -> tuple[str, str, int] | None:
    """(facetParameter, value id, count) of a list response's US country value, or None. Walks
    nested facet groups (`locationMainGroup` -> `locationCountry`). Probed 2026-10-23 on 50
    watched boards: 27 offer one; on a global board it is often under half the list (Salesforce
    529 of 1,586, Amgen 612 of 1,647), so filtering on it fills the per-board cap with US roles."""
    for f in facets or []:
        if not isinstance(f, dict):
            continue
        param = str(f.get("facetParameter") or "")
        for v in f.get("values") or []:
            if not isinstance(v, dict):
                continue
            if "facetParameter" in v:                      # a nested group
                hit = us_country_facet([v])
                if hit:
                    return hit
            elif (_is_country_param(param) and v.get("id")
                  and str(v.get("descriptor") or "").strip().lower() in US_COUNTRY_VALUES):
                return param, str(v["id"]), int(v.get("count") or 0)
    return None


def _env_int(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, "") or default))
    except ValueError:
        return default


# -- ids and urls --------------------------------------------------------------- #

def parse_board_id(board_id: str) -> tuple[str, str, str]:
    """"{tenant}.wd{n}/{site}" -> (tenant, host, site). Raises ValueError on anything else, so
    a malformed id can never reach a URL (the host is always *.myworkdayjobs.com)."""
    m = _WORKDAY_BOARD_ID_RE.match(str(board_id or ""))
    if not m:
        raise ValueError(f"invalid workday board id {board_id!r}: expected 'tenant.wdN/Site'")
    tenant, n, site = m.groups()
    return tenant, f"{tenant}.wd{n}.{WD_DOMAIN}", site


def board_id_for(tenant: str, host: str, site: str) -> str:
    m = re.match(rf"^{re.escape(tenant)}\.(wd\d{{1,3}})\.{re.escape(WD_DOMAIN)}$", host)
    if not m:
        raise ValueError(f"{host!r} is not {tenant!r}'s Workday host")
    return f"{tenant}.{m.group(1)}/{site}"


def cxs_base(tenant: str, host: str, site: str) -> str:
    return f"https://{host}/wday/cxs/{tenant}/{site}"


def job_page_url(host: str, site: str, external_path: str) -> str:
    """The human job page: https://{host}/{site}{externalPath}."""
    return f"https://{host}/{site}{external_path}"


def detail_url_for(job_url: str) -> str:
    """The cxs detail URL for a stored job page URL, or '' if it is not a Workday job page.
    The detail endpoint needs the posting slug ("Title_JR123") from the page path, which the
    source_id alone does not carry, so on-demand JD fetches derive it from the row's url."""
    try:
        parts = urlsplit(str(job_url or ""))
    except ValueError:
        return ""
    host = (parts.hostname or "").lower()
    m = re.match(rf"^([a-z0-9][a-z0-9-]*)\.wd\d{{1,3}}\.{re.escape(WD_DOMAIN)}$", host)
    segs = [s for s in (parts.path or "").split("/") if s]
    if not m or len(segs) < 3 or segs[1] != "job":
        return ""
    tenant, site = m.group(1), segs[0]
    return cxs_base(tenant, host, site) + "/" + "/".join(segs[1:])


_REQ_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,98}$")


def req_id(posting: dict) -> str:
    """The requisition id: the suffix after the last '_' of externalPath ("..._JR2000499"),
    else the id-looking bulletField, else the posting slug. Always a safe slug."""
    path = str(posting.get("externalPath") or "")
    slug = path.rsplit("/", 1)[-1]
    if "_" in slug:
        cand = slug.rsplit("_", 1)[-1]
        if cand and _REQ_ID_RE.match(cand) and any(ch.isdigit() for ch in cand):
            return cand
    for b in reversed(posting.get("bulletFields") or []):
        b = str(b).strip()
        if _REQ_ID_RE.match(b) and any(ch.isdigit() for ch in b) and " " not in b:
            return b
    return slug if _REQ_ID_RE.match(slug) else ""


# -- dates and fields ----------------------------------------------------------- #

_POSTED_RE = re.compile(r"posted\s+(\d+)\+?\s+days?\s+ago", re.I)


def posted_on_to_date(text: str, today: date | None = None) -> str:
    """"Posted Today" / "Posted Yesterday" / "Posted N Days Ago" / "Posted 30+ Days Ago" -> an
    ISO date. "30+" is a floor, so it becomes exactly 30 days ago (the oldest Workday states).
    Unknown wording -> '' rather than a guess."""
    today = today or date.today()
    t = (text or "").strip().lower()
    if not t:
        return ""
    if "today" in t:
        return today.isoformat()
    if "yesterday" in t:
        return (today - timedelta(days=1)).isoformat()
    m = _POSTED_RE.search(t)
    if m:
        return (today - timedelta(days=int(m.group(1)))).isoformat()
    return ""


def _remote(location: str, remote_type: str = "") -> str:
    rt = (remote_type or "").lower()
    if "remote" in rt and "onsite" not in rt:
        return "remote"
    if "hybrid" in rt:
        return "hybrid"
    if "onsite" in rt or "on-site" in rt:
        return "onsite"
    return "remote" if "remote" in (location or "").lower() else ""


# -- requests ------------------------------------------------------------------- #

_retry_after = retry_after_seconds


def _request(fetch, url: str, sleep=time.sleep, **kw):
    """One request with a bounded back-off on 429 / 5xx (Retry-After when given, else
    exponential; the shared ats.fetch_with_backoff with this module's limits). Anything else
    propagates: a 404 is an answer, not a reason to retry."""
    return fetch_with_backoff(fetch, url, sleep, retries=MAX_RETRIES, max_backoff=MAX_BACKOFF, **kw)


def _bounded(fetch, timeout: int):
    """Give the real network fetch a short timeout; leave an injected fetch alone."""
    if fetch is fetch_json:
        return lambda url, **kw: fetch_json(url, timeout=timeout, **kw)
    return fetch


# -- the run's request gate: a per-instance circuit breaker and a request budget ----------- #
#
# Since 2026-12-01 Workday has answered "429 Too Many Requests" to the feed build's GitHub runners
# for about half the watched boards, on wd1, wd3 and wd5 alike and on different boards from one
# day to the next: a request-volume limit on the runners' addresses, not a verdict on any board.
# The bounded back-off above honours each 429, but a crawl that then went straight on to the
# next board on the same instance kept tripping the limit for the rest of the run. The gate is
# the run's memory of that: once an instance still says 429 after a request's retries, the run
# asks it nothing more, and the boards it skips are DEFERRED (not failed) for the next run, which
# reads the longest-unread boards first (service.fair_board_order). It also caps how many
# Workday requests one run may send at all (env WORKDAY_REQUEST_BUDGET). It never routes around
# a limit: no other address, no disguise, no retry beyond the existing back-off.
DEFAULT_REQUEST_BUDGET = 6000   # Workday requests per crawl run (env WORKDAY_REQUEST_BUDGET);
#                                 each feed-build shard (four, every 3 hours) has its own gate, so a
#                                 build sends at most 4x this. Boards a run cannot reach are
#                                 deferred and read first by the next run (3 hours later)
DEFERRED_RATE_LIMITED = "deferred: host rate-limited"
DEFERRED_BUDGET = "deferred: request budget spent"
_INSTANCE_RE = re.compile(rf"^(?:[a-z0-9-]+\.)?(wd\d{{1,3}})\.{re.escape(WD_DOMAIN)}$")


def instance_of(host_or_url: str) -> str:
    """The Workday instance a tenant host (or a URL on one) lives on: "nvidia.wd5.myworkdayjobs.com"
    -> "wd5.myworkdayjobs.com"; '' for anything that is not a Workday host. The instance is the
    breaker's unit: the 429s of December 2026 hit many tenants of one instance together, and the
    crawler already paces Workday per instance (growth.PoliteFetch's lanes)."""
    text = str(host_or_url or "").strip().lower()
    if "/" in text:
        try:
            text = (urlsplit(text).hostname or "").lower()
        except ValueError:
            return ""
    m = _INSTANCE_RE.match(text)
    return f"{m.group(1)}.{WD_DOMAIN}" if m else ""


class HostDeferred(RuntimeError):
    """A Workday request the run's gate did not send: the instance is rate-limited for the rest of
    the run, or the run's request budget is spent. Not a failure of the board."""

    def __init__(self, instance: str, reason: str):
        super().__init__(f"{reason} ({instance})" if instance else reason)
        self.instance = instance
        self.reason = reason


class WorkdayRunGate:
    """One crawl run's Workday gate. `wrap(fetch)` gives a fetch that counts every Workday request
    (each retry is a request too) against `budget`, and trips an instance's breaker once it has
    answered 429 `trip_after` times in a row with no success in between -- a request that used up
    its retries (MAX_RETRIES) on 429s. After that, and once the budget is spent, the wrapped fetch
    raises HostDeferred instead of asking. Non-Workday URLs pass straight through, uncounted."""

    def __init__(self, budget: int | None = None, trip_after: int = MAX_RETRIES + 1):
        self.budget = _env_int("WORKDAY_REQUEST_BUDGET", DEFAULT_REQUEST_BUDGET) if budget is None else max(0, budget)
        self.trip_after = max(1, trip_after)
        self.used = 0
        self.tripped: dict[str, str] = {}       # instance -> why it was closed for this run
        self._streak: dict[str, int] = {}       # instance -> 429s in a row

    def check(self, instance: str) -> str:
        """Why a request to `instance` would not be sent now ('' when it would)."""
        if instance in self.tripped:
            return DEFERRED_RATE_LIMITED
        if self.used >= self.budget:
            return DEFERRED_BUDGET
        return ""

    def deferral(self, board_id: str) -> str:
        """Why a Workday board should not be read this run ('' to read it)."""
        try:
            _, host, _ = parse_board_id(board_id)
        except ValueError:
            return ""                           # the adapter rejects it as before
        return self.check(instance_of(host))

    def wrap(self, fetch):
        def gated(url, **kw):
            inst = instance_of(url)
            if not inst:
                return fetch(url, **kw)
            why = self.check(inst)
            if why:
                raise HostDeferred(inst, why)
            self.used += 1
            try:
                out = fetch(url, **kw)
            except urllib.error.HTTPError as exc:
                if exc.code == 429:
                    n = self._streak[inst] = self._streak.get(inst, 0) + 1
                    if n >= self.trip_after:
                        self.tripped.setdefault(inst, f"HTTP 429 {n} times in a row")
                raise
            self._streak[inst] = 0
            return out
        return gated

    def deferral_for_error(self, exc: BaseException) -> str:
        """The deferral a board's failed read amounts to, '' for a real failure: the gate refused
        the request, or the board's request was the one whose persistent 429 closed its instance
        (the limit is the instance's, not the board's)."""
        if isinstance(exc, HostDeferred):
            return exc.reason
        if (isinstance(exc, urllib.error.HTTPError) and exc.code == 429
                and instance_of(str(getattr(exc, "filename", "") or "")) in self.tripped):
            return DEFERRED_RATE_LIMITED
        return ""

    def summary(self) -> dict:
        return {"requests": self.used, "budget": self.budget,
                "rate_limited_hosts": sorted(self.tripped)}


# -- the board adapter ------------------------------------------------------------ #

def _leaf_facets(facets) -> list[dict]:
    """The facets of a list response that can be applied, nested groups flattened
    (`locationMainGroup` -> `locations`)."""
    out: list[dict] = []
    for f in facets or []:
        if not isinstance(f, dict):
            continue
        vals = [v for v in f.get("values") or [] if isinstance(v, dict)]
        if any("facetParameter" in v for v in vals):
            out.extend(_leaf_facets([v for v in vals if "facetParameter" in v]))
        elif f.get("facetParameter"):
            out.append(f)
    return out


def _facet_values(f: dict) -> list[tuple[str, int]]:
    return [(str(v["id"]), int(v.get("count") or 0)) for v in f.get("values") or []
            if isinstance(v, dict) and v.get("id") and int(v.get("count") or 0) > 0]


def pick_split_facet(facets, applied: dict, total: int, ceiling: int = LIST_CEILING):
    """The facet that best splits a list of `total` rows into queries under `ceiling`, or None:
    one not applied yet and not a country facet (the US filter stays as it is), with 2 to
    SPLIT_MAX_VALUES values. Best = the fewest rows left in values still over the ceiling, then
    the fewest queries. A facet whose values cover under half the list is not a partition."""
    best = None
    for f in _leaf_facets(facets):
        param = str(f.get("facetParameter"))
        vals = _facet_values(f)
        if param in applied or _is_country_param(param) or not 2 <= len(vals) <= SPLIT_MAX_VALUES:
            continue
        covered = sum(c for _, c in vals)
        if covered * 2 < total:
            continue
        over = sum(c for _, c in vals if c > ceiling)
        groups = len(pack_values([v for v in vals if v[1] <= ceiling], ceiling)) + sum(1 for _, c in vals if c > ceiling)
        key = (over, groups)
        if best is None or key < best[0]:
            best = (key, param, vals)
    return (best[1], best[2]) if best else None


def pack_values(vals: list[tuple[str, int]], ceiling: int = LIST_CEILING) -> list[list[str]]:
    """Facet values (id, count) packed into OR-groups of at most `ceiling` rows and
    GROUP_MAX_IDS ids, largest first (first-fit decreasing). A posting can carry two values,
    so a group's real size is at most its sum: the ceiling still holds."""
    groups: list[tuple[int, list[str]]] = []
    for vid, n in sorted(vals, key=lambda v: -v[1]):
        for i, (size, ids) in enumerate(groups):
            if size + n <= ceiling and len(ids) < GROUP_MAX_IDS:
                groups[i] = (size + n, ids + [vid])
                break
        else:
            groups.append((n, [vid]))
    return [ids for _, ids in groups]


def split_plan(applied: dict, total: int, facets, probe, *, depth: int = 0,
               ceiling: int = LIST_CEILING) -> list[dict]:
    """The appliedFacets of the queries that together list a board of `total` rows (already
    filtered by `applied`, whose response offered `facets`), each at most `ceiling` rows where
    the board's facets allow it. A value still over the ceiling is split again by another facet
    (`probe(applied) -> list response` reads its first page for the conditional counts), up to
    SPLIT_MAX_DEPTH facets deep; past that, or with no usable facet, the query is kept as it is
    and reads its first 2,000 rows."""
    if total <= ceiling:
        return [applied]
    pick = pick_split_facet(facets, applied, total, ceiling)
    if not pick:
        return [applied]
    param, vals = pick
    plan = [{**applied, param: ids} for ids in pack_values([v for v in vals if v[1] <= ceiling], ceiling)]
    for vid, n in vals:
        if n <= ceiling:
            continue
        sub = {**applied, param: [vid]}
        if depth + 1 >= SPLIT_MAX_DEPTH:
            plan.append(sub)
            continue
        try:
            data = probe(sub) or {}
        except Exception:                             # noqa: BLE001 - keep the coarser query
            plan.append(sub)
            continue
        plan.extend(split_plan(sub, int(data.get("total") or n), data.get("facets"), probe,
                               depth=depth + 1, ceiling=ceiling))
    return plan


def _page_through(fetch, url: str, facets: dict, cap: int, seen: set, out: list, sleep, *,
                  mark_us: bool, first: dict | None = None, deadline=None, clock=time.monotonic) -> int:
    """Read one query's pages (20 a page, Workday's 2,000 ceiling) into `out` until `out` holds
    `cap` postings; `first` is its already-read first page. Stops on an empty or short page, on
    a page with nothing new (an offset past the end wraps to page one) and at `deadline`.
    Returns the query's reported total."""
    total = offset = 0
    head: list[str] = []                                  # this query's first page, to spot a wrap
    while len(out) < cap and offset < LIST_CEILING:
        if deadline is not None and clock() >= deadline:
            break
        if offset == 0 and first is not None:
            data = first
        else:
            data = _request(fetch, url, sleep, data={**LIST_BODY, "appliedFacets": facets, "offset": offset,
                                                    "limit": min(PAGE, cap - len(out))}) or {}
        page = [p for p in data.get("jobPostings") or [] if isinstance(p, dict)]
        total = max(total, int(data.get("total") or 0))
        keys = [str(p.get("externalPath") or p.get("title") or "") for p in page]
        if offset == 0:
            head = keys
        elif keys and keys == head[:len(keys)]:
            break                                         # wrapped to page one: the query is done
        for p, key in zip(page, keys):
            if not key or key in seen:
                continue
            if mark_us:
                p["_us_facet"] = True
            seen.add(key)
            out.append(p)
            if len(out) >= cap:
                break
        if not page or len(page) < PAGE:
            break
        offset += len(page)
        if total and offset >= total:
            break
        sleep(REQUEST_GAP)
    return total


def list_postings(tenant: str, site: str, host: str, fetch=fetch_json, *, max_jobs: int | None = None,
                  sleep=time.sleep, us_only: bool = False, split_seconds: float | None = None,
                  rotation: int | None = None, clock=time.monotonic) -> tuple[int, list[dict]]:
    """Page through a site's postings (20 a page) up to `max_jobs` (env WORKDAY_MAX_JOBS,
    default 1000). Returns (total_reported, postings). One query stops at Workday's 2,000-row
    ceiling, on an empty or short page, and on a page with nothing new -- an offset past the
    end wraps to page one.

    `us_only`: when the first page offers a US country facet (`us_country_facet`) that covers
    fewer rows than the whole list, the list is read again filtered on it, so the cap and the
    description budget go to US roles (the feed publishes only those). Each posting read that
    way (or from a board whose US value already covers the whole list) is marked `_us_facet`:
    the board's own country field puts it in the US. A board with no such facet is read
    unfiltered, as before.

    Past the ceiling: when `max_jobs` is over 2,000 and the (US) list reports more rows than one
    query can read, the board is split by its own facets (`split_plan`) and every split query is
    read too, deduplicated by posting, for at most `split_seconds` (env WORKDAY_SPLIT_SECONDS,
    default 600). The split queries start at `rotation` (default: the 3-hour feed tick), so a
    board too big for one refresh is covered over the next ones."""
    cap = DEFAULT_MAX_JOBS if max_jobs is None else max_jobs
    cap = max(cap, 0) or 0
    url = cxs_base(tenant, host, site) + "/jobs"
    seen: set[str] = set()
    out: list[dict] = []
    if cap <= 0:
        return 0, out
    facets: dict = {}
    first = _request(fetch, url, sleep, data={**LIST_BODY, "limit": min(PAGE, cap)}) or {}
    all_us = False                                        # the US facet already covers every row
    if us_only:
        hit = us_country_facet(first.get("facets"))
        whole = int(first.get("total") or 0)
        if hit and 0 < hit[2] < whole:
            facets = {hit[0]: [hit[1]]}
            sleep(REQUEST_GAP)
            first = _request(fetch, url, sleep, data={**LIST_BODY, "appliedFacets": facets,
                                                      "limit": min(PAGE, cap)}) or {}
        all_us = bool(hit) and hit[2] >= whole > 0
    mark = bool(facets) or all_us
    base_cap = min(cap, LIST_CEILING)
    total = _page_through(fetch, url, facets, base_cap, seen, out, sleep, mark_us=mark, first=first)
    if total >= LIST_CEILING:
        # Some tenants cap `total` itself at 2,000 (Bridgestone: total 2000, its US country value
        # 3,088); the facet counts are not capped, so the largest one is the better size.
        total = max([total] + [sum(c for _, c in _facet_values(f)) for f in _leaf_facets(first.get("facets"))
                               if len(_facet_values(f)) <= SPLIT_MAX_VALUES])
    if cap <= LIST_CEILING or total <= len(out) or len(out) < base_cap:
        return max(total, len(out)), out
    # A giant board: split it by its own facets, and read every split query (rotated).
    if split_seconds is None:
        split_seconds = _env_int("WORKDAY_SPLIT_SECONDS", DEFAULT_SPLIT_SECONDS)
    deadline = clock() + split_seconds

    def probe(applied: dict) -> dict:
        sleep(REQUEST_GAP)
        return _request(fetch, url, sleep, data={**LIST_BODY, "appliedFacets": applied}) or {}

    plan = [q for q in split_plan(facets, total, first.get("facets"), probe, ceiling=LIST_CEILING)
            if q != facets]
    if not plan:
        return max(total, len(out)), out
    if rotation is None:
        rotation = int(time.time() // (3 * 3600))
    k = rotation % len(plan)
    for q in plan[k:] + plan[:k]:
        if len(out) >= cap or clock() >= deadline:
            break
        sleep(REQUEST_GAP)
        try:
            _page_through(fetch, url, q, cap, seen, out, sleep, mark_us=mark, deadline=deadline, clock=clock)
        except Exception:                             # noqa: BLE001 - a timeout or 5xx mid-split
            break                                     # keeps what was listed; the next run goes on
    return max(total, len(out)), out


def workday_jobs(tenant: str, site: str, host: str, company: str = "", fetch=fetch_json, *,
                 max_jobs: int | None = None, sleep=time.sleep, today: date | None = None,
                 **_ignored) -> list[dict]:
    """A Workday site's postings as the common job-row shape (sourcing/ats.py). LIST-ONLY:
    rows carry no jd_text, the service fills descriptions for the rows it keeps
    (``fill_details``) and the detail view fetches the rest on demand (``jd_for_job``).
    source_id = workday:{tenant}.wd{n}/{site}:{jobReqId}; url = the human job page."""
    board_id = board_id_for(tenant, host, site)
    if max_jobs is None:
        max_jobs = _env_int("WORKDAY_MAX_JOBS", DEFAULT_MAX_JOBS)
    us_only = os.environ.get("WORKDAY_US_ONLY", "1") != "0"
    _, postings = list_postings(tenant, site, host, fetch, max_jobs=max_jobs, sleep=sleep, us_only=us_only)
    out: list[dict] = []
    seen: set[str] = set()
    for p in postings:
        rid = req_id(p)
        path = str(p.get("externalPath") or "")
        if not rid or not path.startswith("/"):
            continue
        loc = str(p.get("locationsText") or "").strip()
        if p.get("_us_facet"):
            loc = place_in_us(loc)
        row = _job("workday", board_id, rid, company or tenant, p.get("title", ""), loc,
                   _remote(loc), job_page_url(host, site, path), "",
                   posted_on_to_date(p.get("postedOn", ""), today))
        if row["source_id"] in seen:
            continue
        seen.add(row["source_id"])
        out.append(row)
    return out


def workday_board_jobs(board_id: str, company: str = "", fetch=fetch_json, **kw) -> list[dict]:
    """ATS-registry entry point (ats.ADAPTERS['workday']): board_id is 'tenant.wdN/Site'."""
    tenant, host, site = parse_board_id(board_id)
    return workday_jobs(tenant, site, host, company, fetch=fetch, **kw)


def workday_detail(detail_url: str, fetch=fetch_json, sleep=time.sleep) -> dict:
    """One posting's detail: {jd_text, location, remote, posted_at, url, org, time_type}, or {}
    on any failure (a vanished posting is a 404). jd_text is plain text."""
    if not detail_url:
        return {}
    try:
        data = _request(fetch, detail_url, sleep) or {}
    except HostDeferred:
        raise                                         # the run's gate said stop: the caller must know
    except Exception:                                 # noqa: BLE001 - best-effort enrichment
        return {}
    info = data.get("jobPostingInfo") or {}
    if not isinstance(info, dict):
        return {}
    loc = str(info.get("location") or "").strip()
    extra = [str(x.get("descriptor") or x) if isinstance(x, dict) else str(x)
             for x in (info.get("additionalLocations") or [])]
    if extra:
        loc = "; ".join(x for x in [loc, *extra] if x)
    # Universities and hospitals name a building or campus ("Franklin Building", "HUP", "Penn
    # State University Park"), which the feed's US rule cannot place, so half of a university
    # board's roles were dropped as "not US" (2026-10-18). The posting's own country says where.
    country = info.get("country") or (info.get("jobRequisitionLocation") or {}).get("country") or {}
    if isinstance(country, dict) and (country.get("alpha2Code") == "US" or
                                      country.get("descriptor") == "United States of America"):
        if not looks_us(loc):
            loc = f"{loc}, United States" if loc else "United States"
    return {
        "jd_text": html_to_text(str(info.get("jobDescription") or "")),
        "location": loc,
        "remote": _remote(loc, str(info.get("remoteType") or "")),
        "posted_at": str(info.get("startDate") or "")[:10],
        "url": str(info.get("externalUrl") or ""),
        "org": org_name((data.get("hiringOrganization") or {}).get("name") or ""),
        "time_type": str(info.get("timeType") or ""),
    }



# (2026-12-14, C.H. Robinson: the Tracker said "002 C.H. Robinson Company, Inc.") a Workday tenant
# can name the hiring company by its legal-entity record, with the entity's code in front. The code
# goes; a name that really starts with a number ("84 Lumber", "1-800-Flowers") stays: only a code
# with a leading zero, or one set off by a dash or colon, is a code.
_ENTITY_CODE = re.compile(r"^\s*(?:0\d{1,5}\s+|\d{1,6}\s*[-\u2013:]\s+)(?=\S)")


def org_name(name) -> str:
    """The hiring company's name without a Workday legal-entity code in front of it."""
    s = " ".join(str(name or "").split())
    t = _ENTITY_CODE.sub("", s, count=1)
    return t if t else s


def looks_us(location: str) -> bool:
    from .sponsors import looks_us as _looks_us
    return _looks_us(location)


def place_in_us(loc: str) -> str:
    """A list row's location when the board's own US country filter returned it: a campus,
    plant or city the US rule cannot read ("Springfield", "MN-Champlin", "New Bedford", "101
    Corsair Hall") gets ", United States", so it is not dropped as abroad. Left alone: a
    location that already reads as US, one that names a foreign place (a multi-country posting
    can match the filter through its other office), and "3 Locations" (the description read
    fills in the real list)."""
    from .sponsors import names_foreign
    loc = (loc or "").strip()
    if not loc:
        return "United States"
    if looks_us(loc) or names_foreign(loc) or _LOCATION_ROWS.match(loc):
        return loc
    return f"{loc}, United States"


def fill_details(rows: list[dict], fetch=fetch_json, *, known_ids=(), max_detail: int | None = None,
                 sleep=time.sleep) -> int:
    """Fetch the JD (and exact location / date) for rows that still lack one and are not already
    held with a description (`known_ids`), at most `max_detail` per call (env WORKDAY_MAX_DETAIL,
    default 200). Rows left unfilled are still stored; the detail view fetches them on demand.
    Returns how many were fetched. A HostDeferred from a gated fetch (WorkdayRunGate) propagates:
    the run asks this instance nothing more, so the caller stops reading details."""
    if max_detail is None:
        max_detail = _env_int("WORKDAY_MAX_DETAIL", DEFAULT_MAX_DETAIL)
    known = set(known_ids or ())
    n = 0
    for row in rows:
        if n >= max_detail:
            break
        if (row.get("jd_text") or "").strip() or row.get("source_id") in known:
            continue
        det = workday_detail(detail_url_for(row.get("url", "")), fetch, sleep)
        if not det:
            continue
        n += 1
        if det["jd_text"]:
            row["jd_text"] = det["jd_text"]
        if det["location"] and (not row.get("location") or
                                re.fullmatch(r"\d+ locations?", row["location"], re.I) or
                                (looks_us(det["location"]) and not looks_us(row["location"]))):
            row["location"] = det["location"]
        if det["remote"]:
            row["remote"] = det["remote"]
        if det["posted_at"]:
            row["posted_at"] = det["posted_at"]
        sleep(REQUEST_GAP)
    return n


def jd_for_job(job: dict, fetch=fetch_json) -> str:
    """On-demand JD for a stored Workday row (feedclient.fetch_board_jd and the detail views):
    plain text, or '' when the posting is gone or the row is not a Workday job page."""
    return workday_detail(detail_url_for((job or {}).get("url", "")), fetch).get("jd_text", "")


# -- discovery --------------------------------------------------------------------- #

_ROBOTS_SITEMAP = re.compile(r"^\s*sitemap\s*:\s*https?://[^/\s]+/([^/\s]+)/sitemap\.xml", re.I)
_ROBOTS_RULE = re.compile(r"^\s*(allow|disallow)\s*:\s*/([^/\s*$]+)/?\s*$", re.I)
_NOT_SITES = {"refreshfacet", "talentcommunity", "wday", "login", "api", "robots.txt"}


def robots_allows_all(text: str) -> bool:
    """A robots.txt that is really a robots file (has a User-agent line) and disallows nothing
    but Workday's own plumbing paths: asking a common site name there is permitted."""
    lines = [ln.strip() for ln in str(text or "").splitlines()]
    if not any(ln.lower().startswith("user-agent") for ln in lines):
        return False
    for ln in lines:
        m = re.match(r"^disallow\s*:\s*(\S*)", ln, re.I)
        if not m or not m.group(1):
            continue
        seg = m.group(1).strip("/").split("/")[0].lower()
        if seg not in _NOT_SITES:
            return False
    return True


def robots_sites(text: str) -> tuple[list[str], list[str]]:
    """Parse a tenant's robots.txt into (crawlable sites, disallowed sites). Sites come from
    Sitemap lines (…/{site}/siteMap.xml) and Allow lines (/{site}/), in that order, minus any
    site a Disallow names. We honour the file: a disallowed site is never crawled."""
    allowed: list[str] = []
    blocked: list[str] = []
    for line in str(text or "").splitlines():
        m = _ROBOTS_SITEMAP.match(line)
        if m:
            s = m.group(1)
            if s.lower() not in _NOT_SITES and s not in allowed:
                allowed.append(s)
            continue
        m = _ROBOTS_RULE.match(line)
        if not m:
            continue
        rule, s = m.group(1).lower(), m.group(2)
        if s.lower() in _NOT_SITES:
            continue
        if rule == "disallow":
            if s not in blocked:
                blocked.append(s)
        elif s not in allowed:
            allowed.append(s)
    return [s for s in allowed if s not in blocked], blocked


_LANG_SEG = re.compile(r"^[a-z]{2}(-[A-Za-z]{2,4})?$")


def site_from_redirect(location: str) -> str:
    """The site name in a landing-page redirect: https://{host}/{lang}/{site}[/...] or
    https://{host}/{site}. '' when there is none."""
    try:
        segs = [s for s in (urlsplit(str(location or "")).path or "").split("/") if s]
    except ValueError:
        return ""
    if segs and _LANG_SEG.match(segs[0]) and len(segs) > 1:
        segs = segs[1:]
    if not segs or segs[0].lower() in _NOT_SITES:
        return ""
    return segs[0]


# Sites that are not for outside applicants: staffing agencies, employees, alumni, contingent
# workers. A tenant's robots.txt lists them next to the real careers site (amgen: Careers +
# agency), so they are dropped before any site is chosen. A university's student-jobs site is
# for its enrolled students only (live 2026-10-18: uva.wd1/UVAStudentJobs), so it is out too.
_NOT_FOR_APPLICANTS = re.compile(r"\b(agenc(y|ies)|internal|alumni|contractors?|contingent|vendors?|"
                                 r"employees?|relief|students?)\b", re.I)
MAX_SITES = 8                   # sites of one tenant discovery will size up (one request each)


def prefer_sites(sites: list[str]) -> list[str]:
    """The sites worth sizing up, external / careers sites first (a tenant can also run campus
    or regional sites), otherwise the robots order; agency / internal / alumni sites are out."""
    def rank(s: str) -> int:
        t = s.lower()
        return 0 if ("external" in t or "career" in t) else 1
    keep = [s for s in sites if not _NOT_FOR_APPLICANTS.search(site_words(s))]
    return sorted(keep, key=lambda s: (rank(s), sites.index(s)))[:MAX_SITES]


def site_words(site: str) -> str:
    """"NVIDIAExternalCareerSite" -> "NVIDIA External Career Site"; "Cisco_Careers" -> "Cisco
    Careers": the words of a site name, so it can be matched against the sponsor's brand."""
    s = re.sub(r"[_\-.]+", " ", site or "")
    s = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", s)
    return s


def workday_slugs(display_name: str) -> list[tuple[str, str]]:
    """Tenant slugs worth probing for an employer, as (slug, kind), most likely first: the
    same guesses as the other ATSs (discover.slug_guesses: leading word, curated
    abbreviation, brand words joined, trimmed name, first two words, ...). A tenant slug is a
    hostname label, so only lowercase letters, digits and hyphens qualify. Empty when the name
    has no distinctive brand word or alias to verify against."""
    return [(g.slug, g.kind) for g in workday_guesses(display_name)]


def workday_guesses(display_name: str):
    out = []
    for g in slug_guesses(display_name):
        if re.fullmatch(r"[a-z0-9][a-z0-9-]{1,62}", g.slug) and g.slug not in [x.slug for x in out]:
            out.append(g)
    return out[:MAX_WD_SLUGS]


IDENTITY_POSTINGS = 3           # postings whose hiring organization is read before giving up


def identity_match_count(evidence: str, distinctive: list[str]) -> int:
    """How many of the sponsor's brand words the evidence (site words + hiring organizations)
    confirms: discover.py's token match, plus a squashed-spelling match for long brand words so
    "Black Rock Professional" confirms "blackrock" (no short-word substrings: "visa" never
    matches inside "advisable")."""
    by_token = name_match_count(evidence, distinctive)
    squashed = re.sub(r"[^a-z0-9]", "", (evidence or "").lower())
    by_squash = sum(1 for t in distinctive if len(t) >= 6 and t in squashed)
    return max(by_token, by_squash)


def site_confirms(site: str, orgs: list[str], jds: list[str], display_name: str, need: int) -> bool:
    """Is this Workday site the sponsor's? When the postings name their hiring organization, ONE
    of those organizations must confirm it (discover.confirms, with the squashed-spelling rule):
    a subsidiary's posting ("Immunex") next to the parent's ("Amgen Inc") is fine, while a site
    whose postings all name another employer is not, whatever the site is called (live
    2026-10-12: fusion.wd5/Fusion is "Fusion Medical Staffing LLC", not Fusion Life Sciences;
    google.wd501/GOCJobs is "GOC Services India", not Google LLC). Only when no posting names
    anyone do the site's own name and then the postings' descriptions decide
    (discover.prose_confirms: Cadence's postings carry no organization, but every JD says "At
    Cadence, ...")."""
    named = [o for o in orgs if o]
    if any(confirms(o, display_name, need, squash=True) for o in named):
        return True
    if confirms(site_words(site), display_name, need, squash=True):
        # The site is named for the sponsor; the postings may still name a regional entity
        # ("NT Mgmt Services Ireland" on Northern Trust's "northerntrust" site), which is fine,
        # but never an organization that brands itself as a different line of business.
        return not any(foreign_qualified(o, display_name) for o in named)
    if named:
        return False
    return prose_confirms("\n".join(j for j in jds if j), display_name, need)


class WorkdayHit(NamedTuple):
    tenant: str
    host: str
    site: str
    jobs: int
    org: str

    @property
    def board_id(self) -> str:
        return board_id_for(self.tenant, self.host, self.site)


def _spread(instances: tuple, slug: str) -> tuple:
    """The instances in a slug-dependent rotation. Every employer's probe asks every instance
    for every slug, so when all threads walk them in the same order they convoy on one
    instance's lane at a time (the workday-only run of 2026-10-12 managed 5 employers a minute);
    a rotation keyed on the slug spreads them across the lanes. Deterministic, so a rerun asks
    in the same order."""
    if not instances:
        return instances
    k = zlib.crc32(slug.encode()) % len(instances)
    return instances[k:] + instances[:k]


def discovery_backoff(seconds: float) -> None:
    """The default back-off sleep for discovery's detail reads: Retry-After (or the exponential
    gap) honoured for real, capped at DISCOVERY_MAX_BACKOFF."""
    time.sleep(min(max(0.0, seconds), DISCOVERY_MAX_BACKOFF))


def discover_workday(display_name: str, fetch=fetch_json, reject=None, sleep=None,
                     instances=WD_INSTANCES, redirect=None, slugs=None,
                     backoff=discovery_backoff, extra_instances=WD_EXTRA_INSTANCES) -> WorkdayHit | None:
    """Find an employer's Workday career site, identity-confirmed, with at least one live job.

    For each slug guess and instance: GET robots.txt (a missing tenant answers 422). A tenant
    that answers names its site(s); every applicant-facing site is sized up with one list request
    and, LARGEST FIRST (a tenant often runs a main careers site next to small subsidiary or
    regional ones), checked against the sponsor's brand words using the SAME rule as discover.py's
    name lane -- the words of the site name plus the hiring organization on the first posting
    ("020 Cisco Systems, Inc.") must contain the brand word (two of them for a truncated
    multi-brand name). The first site that passes with >=1 posting wins. A tenant whose
    robots.txt disallows its career site is respected and reported, not crawled. `reject(ats,
    slug, reason)` is told about every live tenant turned down. `redirect(url) -> Location` is
    the landing-page fallback when robots.txt names no site. A tenant's first posting may belong
    to a subsidiary ("1005 Immunex Rhode Island Corporation" on amgen), so up to IDENTITY_POSTINGS
    postings' organizations are read before a site is turned down. `slugs` overrides the guessed
    tenant slugs (a maintainer verifying a known tenant such as "usbank" by hand); the identity
    check still applies at full strength -- a hand-given slug is a guess like any other, and
    "emerson" is Emerson College's tenant, not Emerson Electric's -- so a wrong slug is turned down.
    `backoff(seconds)` is the 429 / 5xx pause for the detail reads (a real, capped sleep by
    default; tests inject a recorder)."""
    dist = distinctive_tokens(display_name)
    if slugs is None:
        cands = [(g.slug, g.need) for g in workday_guesses(display_name)]
    else:
        cands = [(s, min(2, len(dist)) if dist else 1) for s in slugs]
    if not cands or not has_brand(display_name):
        return None
    f = _bounded(fetch, PROBE_TIMEOUT)
    quiet = sleep or (lambda: None)
    for rank, (slug, need) in enumerate(cands):
        insts = _spread(tuple(instances), slug) + (
            _spread(tuple(extra_instances), slug) if rank < MAX_EXTRA_SLUGS else ())
        for n in insts:
            host = f"{slug}.wd{n}.{WD_DOMAIN}"
            try:
                robots = f(f"https://{host}/robots.txt", raw=True)
            except Exception:                         # noqa: BLE001 - 422/404/timeout: no tenant here
                quiet()
                continue
            quiet()
            if not isinstance(robots, str):
                continue
            sites, blocked = robots_sites(robots)
            if not sites and redirect:
                try:
                    sites = [s for s in [site_from_redirect(redirect(f"https://{host}/"))]
                             if s and s not in blocked]
                except Exception:                     # noqa: BLE001
                    sites = []
            if not sites and not blocked and robots_allows_all(robots):
                sites = list(COMMON_SITES)            # robots names none but forbids none either
            if not sites:
                if blocked and reject:
                    reject("workday", slug, f"{host} robots.txt disallows its career site(s) "
                                            f"{blocked}; not crawled")
                break                                 # the tenant lives here; other instances won't
            sized: list[tuple[int, int, str, dict]] = []    # (-count, order, site, first posting)
            for i, site in enumerate(prefer_sites(sites)):
                try:
                    data = f(cxs_base(slug, host, site) + "/jobs",
                             data={**LIST_BODY, "limit": IDENTITY_POSTINGS}) or {}
                except Exception:                     # noqa: BLE001
                    quiet()
                    continue
                quiet()
                postings = data.get("jobPostings") or []
                count = max(int(data.get("total") or 0), len(postings))
                if postings and count > 0:
                    sized.append((-count, i, site, postings))
            for neg, _, site, postings in sorted(sized):
                orgs: list[str] = []
                jds: list[str] = []
                ok = False
                for posting in postings[:IDENTITY_POSTINGS]:
                    det = workday_detail(cxs_base(slug, host, site) + str(posting.get("externalPath") or ""),
                                         f, sleep=backoff)
                    quiet()
                    if det.get("org") and det["org"] not in orgs:
                        orgs.append(det["org"])
                    jds.append(det.get("jd_text") or "")
                    if site_confirms(site, orgs, jds, display_name, need):
                        ok = True
                        break
                if not ok:
                    if reject:
                        evidence = f"{site_words(site)} {' / '.join(orgs)}".strip()
                        reject("workday", slug, f"{host}/{site} identifies as {evidence!r}; needs "
                                                f"{need} of {dist} to be {display_name!r}")
                    continue
                return WorkdayHit(slug, host, site, -neg, orgs[0] if orgs else "")
            break                                     # tenant found on this host; sites exhausted
    return None
    need_two = len(dist) >= 2
    f = _bounded(fetch, PROBE_TIMEOUT)
    quiet = sleep or (lambda: None)
    for slug, kind in cands:
        need = 2 if (kind == "brand" and need_two) else 1
        for n in instances:
            host = f"{slug}.wd{n}.{WD_DOMAIN}"
            try:
                robots = f(f"https://{host}/robots.txt", raw=True)
            except Exception:                         # noqa: BLE001 - 422/404/timeout: no tenant here
                quiet()
                continue
            quiet()
            if not isinstance(robots, str):
                continue
            sites, blocked = robots_sites(robots)
            if not sites and redirect:
                try:
                    sites = [s for s in [site_from_redirect(redirect(f"https://{host}/"))]
                             if s and s not in blocked]
                except Exception:                     # noqa: BLE001
                    sites = []
            if not sites:
                if blocked and reject:
                    reject("workday", slug, f"{host} robots.txt disallows its career site(s) "
                                            f"{blocked}; not crawled")
                break                                 # the tenant lives here; other instances won't
            sized: list[tuple[int, int, str, dict]] = []    # (-count, order, site, first posting)
            for i, site in enumerate(prefer_sites(sites)):
                try:
                    data = f(cxs_base(slug, host, site) + "/jobs",
                             data={**LIST_BODY, "limit": IDENTITY_POSTINGS}) or {}
                except Exception:                     # noqa: BLE001
                    quiet()
                    continue
                quiet()
                postings = data.get("jobPostings") or []
                count = max(int(data.get("total") or 0), len(postings))
                if postings and count > 0:
                    sized.append((-count, i, site, postings))
            for neg, _, site, postings in sorted(sized):
                orgs: list[str] = []
                for posting in postings[:IDENTITY_POSTINGS]:
                    det = workday_detail(cxs_base(slug, host, site) + str(posting.get("externalPath") or ""),
                                         f, sleep=backoff)
                    quiet()
                    if det.get("org") and det["org"] not in orgs:
                        orgs.append(det["org"])
                    if identity_match_count(f"{site_words(site)} {' '.join(orgs)}", dist) >= need:
                        break
                evidence = f"{site_words(site)} {' / '.join(orgs)}".strip()
                if identity_match_count(evidence, dist) < need:
                    if reject:
                        reject("workday", slug, f"{host}/{site} identifies as {evidence!r}; needs "
                                                f"{need} of {dist} to be {display_name!r}")
                    continue
                return WorkdayHit(slug, host, site, -neg, orgs[0] if orgs else "")
            break                                     # tenant found on this host; sites exhausted
    return None
