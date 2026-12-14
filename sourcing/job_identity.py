"""Is this the same job posting? One answer for the Tracker, the Browser and the applied mark.

The same job reaches the app by several roads: the feed's row (``careersite:<host>:R1005179``),
a resume tailored from Home (its record keyed to that row), and the Browser reading the company's
own application page on Workday (``..._R1005179-2/apply``), which reads no company and has no feed
id, so it used to become a second, company-less "pasted" card (Capital One, 2026-12-03). Two
descriptions of a job are ONE job when, in this order:

1. they carry the same ``source_id``;
2. they share a job page key (host + path, the Workday site + requisition; ui/app.py _page_keys);
3. they name the same requisition number (Workday's ``_R1005179-2`` and the career site's
   ``:R1005179``) AND the same title, and their companies do not disagree;
4. they have the same title and the same company, and at least one of them is not a feed row
   (a pasted description or a page read in the Browser): two feed rows with one title at one
   company are often two postings (two cities), so those stay apart.

Pure: no database, no network. tests/test_one_card_per_job.py pins it with the real addresses.
"""
from __future__ import annotations

import re
from urllib.parse import unquote, urlparse

# a feed row keyed by the app itself rather than a job feed: a pasted description, a page read in
# the Browser ("pasted:web-..."), or a resume with no job ("tailored:<record id>")
LOCAL_PREFIXES = ("pasted:", "tailored:")

# Workday: .../job/<location>/<Title-Slug>_<REQ>[-<n>][/apply[/...]]
_WORKDAY_REQ = re.compile(r"/job/(?:[^/]+/)*[^/]*_([A-Za-z]{0,6}-?\d{3,}(?:-\d{1,3})?)(?:/|$)")
# the ids a job link carries in its query
_QUERY_REQ = re.compile(r"[?&](?:jobid|job_id|reqid|req_id|requisitionid|requisition_id)=([A-Za-z0-9-]{4,})", re.I)
# the last part of a career-site feed id ("careersite:<host>:R1005179"), when it reads like a
# requisition (letters then digits, or a long number), never a slug
_SID_REQ = re.compile(r"^(?:[A-Za-z]{1,6}-?\d{3,}|\d{5,})$")
_REPOST = re.compile(r"-\d{1,3}$")         # Workday's repost suffix: R1005179-2 is R1005179
_WORD = re.compile(r"[a-z0-9]+")
_CO_TAIL = re.compile(r"\b(inc|incorporated|llc|l l c|ltd|limited|corp|corporation|co|company|plc|"
                      r"na|n a|national association|financial|group|holdings|the)\b")


def is_local(source_id: str) -> bool:
    return str(source_id or "").startswith(LOCAL_PREFIXES)


def norm_title(t: str) -> str:
    """Words only, lower case: "Business Analysis Manager - SBB Deposits Strategy" and the Workday
    slug "Business-Analysis-Manager---SBB-Deposits-Strategy" read the same."""
    return " ".join(_WORD.findall(unquote(str(t or "")).lower()))


def norm_company(c: str) -> str:
    """"Capital One, N.A." / "capital one" / "CAPITAL ONE FINANCIAL CORP" -> "capital one"."""
    s = " ".join(_WORD.findall(str(c or "").lower()))
    s = re.sub(r"^\d+\s+", "", s)                  # a filing's leading number ("300 U.S. Bank ...")
    s = _CO_TAIL.sub(" ", s)
    return " ".join(s.split())


def _req_norm(r: str) -> str:
    return _REPOST.sub("", str(r or "").strip().lower())


def requisitions(*values: str) -> set[str]:
    """Every requisition number named by these links and ids, normalized (lower case, the repost
    suffix dropped)."""
    out: set[str] = set()
    for v in values:
        s = str(v or "").strip()
        if not s:
            continue
        if re.match(r"^https?://", s, re.I):
            try:
                u = urlparse(s)
            except ValueError:
                continue
            m = _WORKDAY_REQ.search(u.path or "")
            if m and "myworkdayjobs.com" in (u.hostname or "").lower():
                out.add(_req_norm(m.group(1)))
            for q in _QUERY_REQ.findall("?" + (u.query or "")):
                out.add(_req_norm(q))
            continue
        if s.startswith("workday:") and "#" in s:      # the page key ui/app.py makes
            out.add(_req_norm(s.rsplit("#", 1)[1]))
            continue
        if ":" in s and not is_local(s):
            last = s.rsplit(":", 1)[1]
            if _SID_REQ.match(last):
                out.add(_req_norm(last))
    return {r for r in out if r}


def _title_from_url(url: str) -> str:
    """The title a Workday link spells in its slug (the Browser's read sometimes has none)."""
    try:
        path = urlparse(str(url or "")).path or ""
    except ValueError:
        return ""
    m = re.search(r"/job/(?:[^/]+/)*([^/]*)_[A-Za-z]{0,6}-?\d{3,}(?:-\d{1,3})?(?:/|$)", path)
    return norm_title(m.group(1)) if m else ""


def describe(source_id: str = "", urls=(), title: str = "", company: str = "", keys=()) -> dict:
    """One job, ready to compare: {sid, keys, reqs, title, company, local}."""
    urls = [u for u in (urls or ()) if u]
    t = norm_title(title)
    if not t:
        t = next((x for x in (_title_from_url(u) for u in urls) if x), "")
    return {"sid": str(source_id or ""), "keys": set(keys or ()), "reqs": requisitions(source_id, *urls, *(keys or ())),
            "title": t, "company": norm_company(company), "local": is_local(source_id) or not source_id}


def same_job(a: dict, b: dict) -> str:
    """Why ``a`` and ``b`` (two ``describe`` results) are one job: "id", "page", "requisition" or
    "title"; "" when they are not (or cannot be told apart safely)."""
    if a["sid"] and a["sid"] == b["sid"]:
        return "id"
    if a["keys"] & b["keys"]:
        return "page"
    companies_agree = not (a["company"] and b["company"] and a["company"] != b["company"])
    if a["reqs"] & b["reqs"] and a["title"] and a["title"] == b["title"] and companies_agree:
        return "requisition"
    if (a["local"] or b["local"]) and a["title"] and a["title"] == b["title"] \
            and a["company"] and a["company"] == b["company"]:
        return "title"
    return ""
