"""Cross-feed job dedup: the same posting reached through two different doors.

A watched Greenhouse board and a remote-jobs aggregator will both hand back the same
opening, with different ids, different URL spellings, and sometimes a differently
punctuated title. ``Watchlist.upsert_jobs`` already dedups by ``source_id`` within a
feed; this catches the SAME job across feeds so the person is not shown one opening
three times and does not tailor a CV for it twice.

Two keys, both deliberately UNDER-normalized. The failure modes are asymmetric: merging
two genuinely different postings is a silent loss the person never sees, while leaving
two spellings of one posting apart is a visible duplicate they can dismiss. So the URL
key strips only known tracking parameters, never functional ones, and the role key never
splits a location on a comma ("Chicago, IL" is one place).

Keys adapted from career-ops (MIT, ``url-key.mjs`` and the dedup helpers in
``scan.mjs``), rewritten for our job dict shape. See NOTICES.md.
"""

from __future__ import annotations

import re
import unicodedata
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

# Query parameters that carry no identity: analytics and referral tags only. A generic
# "ref" / "source" / "id" is NOT here on purpose; on some boards those select the job.
_TRACKING = re.compile(
    r"^(utm_.*|gh_src|lever-(origin|source)|fbclid|gclid|msclkid|mc_[ce]id|_hs(enc|mi)"
    r"|igshid|ref_src|src)$", re.I)


def url_key(url: str) -> str:
    """A canonical key for a posting URL, or "" when there is no usable URL.

    Lowercases the host, drops the fragment and a trailing slash, removes tracking
    parameters and sorts the rest. "" is returned for anything non-http rather than a
    lowercased stand-in: no key must never accidentally equal another no key.
    """
    url = str(url or "").strip()
    if not re.match(r"^https?://", url, re.I):
        return ""
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    host = (parts.hostname or "").lower()
    if not host:
        return ""
    if host.startswith("www."):
        host = host[4:]
    path = re.sub(r"/+$", "", parts.path or "") or "/"
    query = sorted((k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
                   if not _TRACKING.match(k))
    return urlunsplit(("https", host, path, urlencode(query), ""))


_TRAILING_BRACKET = re.compile(
    r"\s*[\(\[（]\s*([a-z .,'-]+?)\s*[\)\]）]\s*$", re.I)
_WORK_MODE = re.compile(r"remote|hybrid|on[- ]?site", re.I)


def _without_trailing_place(title: str) -> str:
    match = _TRAILING_BRACKET.search(title)
    if not match:
        return title
    place = match.group(1).strip()
    from .sponsors import looks_us, names_foreign
    if _WORK_MODE.fullmatch(place) or looks_us(place) or names_foreign(place):
        return title[:match.start()]
    return title


_SEPARATORS = re.compile(r"\s*(?:;|\||·|/|\bor\b)\s*", re.I)


def _fold(text: str) -> str:
    text = unicodedata.normalize("NFKC", str(text or "")).lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9+#. ]+", " ", text)).strip()


def role_key(company: str, title: str, location: str = "") -> str:
    """``company::title@@places`` for the same opening listed under different ids.

    Title loses a trailing bracketed location ("Engineer (Remote)"), because boards add
    those inconsistently. Locations split on ";", "|", "·", "/" and "or", never on a
    comma, and are sorted so a board reordering its city list is still one posting.
    """
    company_k, title_k = _fold(company), _fold(_without_trailing_place(str(title or "")))
    if not (company_k and title_k):
        return ""
    places = sorted({_fold(p) for p in _SEPARATORS.split(str(location or "")) if _fold(p)})
    key = f"{company_k}::{title_k}"
    return f"{key}@@{'|'.join(places)}" if places else key


_REQ_MIN_DIGITS = 5          # shorter numbers ("00263") are too easy to meet by chance
_HASH_KEY = re.compile(r"[0-9a-f]{16}")     # careersite._job_key's stand-in when a page has no id


def _req_number(text: str) -> str:
    """Every digit of a requisition id, joined, leading zeros gone: "R0624346" -> "624346",
    "202109-125486" -> "202109125486" (Roche), "2025-0003115" -> "20250003115" (U.S. Bank).
    "" when fewer than _REQ_MIN_DIGITS are left."""
    num = "".join(re.findall(r"\d", text or "")).lstrip("0")
    return num if len(num) >= _REQ_MIN_DIGITS else ""


def _workday_tenant_req(source_id: str) -> tuple[str, str]:
    """(tenant, requisition number) of a Workday row ("workday:cvshealth.wd1/Site:R0624346-1"
    -> ("cvshealth", "624346")), or ("", "") when the id has no usable number. Workday adds
    "-1", "-2" to a requisition it posts more than once; that suffix is not part of the number."""
    parts = str(source_id or "").split(":")
    if len(parts) < 3 or parts[0] != "workday":
        return "", ""
    tenant = parts[1].split(".", 1)[0].lower()
    num = _req_number(re.sub(r"-\d{1,2}$", "", parts[-1]))
    return (tenant, num) if tenant and num else ("", "")


def _careersite_req_numbers(source_id: str, url: str) -> set[str]:
    """The numbers a career-site row may share with the Workday copy of its requisition: its
    JobPosting identifier (the source-id key, unless that is a URL hash) and each digit run of
    its URL path (Phenom: /job/ROCHGLOBAL202607119628EXTERNALENGLOBAL/...)."""
    key = source_id.split(":", 2)[-1]
    nums = set()
    if not _HASH_KEY.fullmatch(key):
        nums.add(_req_number(key))
    try:
        path = urlsplit(url or "").path
    except ValueError:
        path = ""
    nums.update(_req_number(run) for run in re.findall(r"\d+", path))
    return {n for n in nums if n}


def req_keys(job: dict) -> list[str]:
    """``req::tenant::number`` keys: the same requisition listed on an employer's Workday
    board and on its own career site (sourcing/careersite.py). A career-site row gets keys only
    when its site's table entry names the Workday tenant(s) it mirrors ("workday": [...]), and
    only for numbers in its own id and URL path, so two employers never share a key. Checked on
    the live data (2026-12-15): Cisco, Accenture, Comcast, State Street, ICF, Cigna and Novartis
    list the same requisition number on both for 96 to 100% of their Workday rows."""
    sid = str(job.get("source_id") or "")
    if sid.startswith("workday:"):
        tenant, num = _workday_tenant_req(sid)
        return [f"req::{tenant}::{num}"] if num else []
    if not sid.startswith("careersite:"):
        return []
    from .careersite import workday_tenants_for
    tenants = workday_tenants_for(sid.split(":", 2)[1])
    if not tenants:
        return []
    nums = _careersite_req_numbers(sid, str(job.get("url") or ""))
    return [f"req::{t}::{n}" for t in tenants for n in sorted(nums)]


class DedupIndex:
    """Keys of every posting already known, mapped to the source_id that owns them.

    A job is a duplicate when one of its keys is owned by a DIFFERENT source_id. The same
    source_id re-appearing is a refresh of a known posting, never a duplicate.
    """

    def __init__(self, existing=()) -> None:
        self._owner: dict[str, str] = {}
        for job in existing or ():
            self.add(job)

    @staticmethod
    def keys_for(job: dict) -> list[str]:
        return [k for k in (url_key(job.get("url", "")),
                            role_key(job.get("company", ""), job.get("title", ""),
                                     job.get("location", "")),
                            *req_keys(job))
                if k]

    def add(self, job: dict) -> None:
        sid = str(job.get("source_id") or "")
        for k in self.keys_for(job):
            self._owner.setdefault(k, sid)

    def is_duplicate(self, job: dict) -> bool:
        sid = str(job.get("source_id") or "")
        kind = sid.split(":", 1)[0]
        for k in self.keys_for(job):
            owner = self._owner.get(k)
            if owner in (None, sid):
                continue
            # A requisition key joins a Workday row to a career-site row, never two rows of the
            # same feed: a number every URL of a site shares (a Radancy org id) or a Workday
            # requisition posted twice ("-1", "-2") is not the same opening.
            if k.startswith("req::") and owner.split(":", 1)[0] == kind:
                continue
            return True
        return False

    def filter(self, jobs: list[dict]) -> tuple[list[dict], int]:
        """Keep the first sighting of each posting; returns (kept, dropped_count)."""
        kept: list[dict] = []
        dropped = 0
        for job in jobs:
            if self.is_duplicate(job):
                dropped += 1
                continue
            self.add(job)
            kept.append(job)
        return kept, dropped
