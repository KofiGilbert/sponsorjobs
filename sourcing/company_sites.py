"""Each feed company's real website, for its logo (feed build only, 2026-12-18).

The app used to guess an employer's website from its name ("Toast" -> toast.com), and most
guesses had no logo behind them. A test on 100 real board companies (2026-12-18) found a
picture for 23 that way, and for about 69 when the company's real website came first. So the
feed build asks freehire's company search once per company
(`GET https://freehire.me/api/v1/companies?q=<name>&limit=5`) with our paid API plan key,
keeps the website of the
result whose name is the same words as ours (sourcing/employer_domain.company_key), and
publishes a small company -> domain map next to the list (sourcing/feedfile.write_companies).
The app reads it and asks the logo services for that domain first (ui/app.py /api/logo).

Rules:
* Most jobs first: companies are asked in order of how many feed rows they have, so the first
  runs cover most of the board.
* Asked once: every answer (a website, or "none") is kept in `company_sites.json.gz` in the
  crawl's data dir, which the workflow saves in the private state bucket between runs
  (scripts/feed_state.py). "None" is asked again after NONE_RECHECK_DAYS, a website after
  SITE_RECHECK_DAYS. An entry for a company no longer in the feed is forgotten after
  FORGET_DAYS.
* Paid key only: freehire's terms limit keyless use to personal, non-commercial use, so every
  lookup carries the API plan key (FREEHIRE_API_KEY, switched on by scripts/build_feed.py main ->
  sourcing.ats.enable_freehire_key, sent as sourcing.ats.freehire_auth_headers sends it). With
  no key in use the step asks nothing (it says so in the log) and publishes the saved answers.
* Capped and polite: at most COMPANY_SITES_PER_RUN lookups per run (code default 0 = no
  lookups, the workflow sets the real number) within COMPANY_SITES_MINUTES, one request every
  INTERVAL seconds at most, the crawl's identifying User-Agent. A 429 is waited out
  once (Retry-After), a second one stops the step; so do MAX_ERRORS failures in a row.
* Never in the way: `resolve` never raises; whatever it found is used and the feed publishes.
"""

from __future__ import annotations

import gzip
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .employer_domain import clean_domain, company_key, site_domain

API = "https://freehire.me/api/v1/companies"
CACHE_FILE = "company_sites.json.gz"
NONE_RECHECK_DAYS = 30
SITE_RECHECK_DAYS = 180
FORGET_DAYS = 180
INTERVAL = 0.5                   # seconds between requests: 2 a second at most
TIMEOUT = 15
MAX_ERRORS = 3                   # failures in a row (network, 5xx, unreadable) stop the step
MAX_WAIT = 30.0                  # longest Retry-After honoured
DEFAULT_MINUTES = 6.0
DAY = 86400.0


def _ua() -> str:
    from .ats import _UA
    return _UA


def http_get(url: str, timeout: float = TIMEOUT):
    """GET a JSON endpoint -> (status, headers, body). An HTTP error comes back as a status.
    Carries the freehire API plan key exactly as sourcing.ats sends it (Authorization: Bearer,
    https://freehire.me only, never in the URL, never logged)."""
    from .ats import freehire_auth_headers
    req = urllib.request.Request(url, headers={"User-Agent": _ua(), "Accept": "application/json",
                                               **freehire_auth_headers(url)})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, dict(resp.headers.items()), json.load(resp)
    except urllib.error.HTTPError as exc:
        return exc.code, dict((exc.headers or {}).items()), None


# -- the cache ------------------------------------------------------------------------------ #

def load_cache(data_dir) -> dict:
    """{company key: {"d": domain or "", "at": epoch seconds}} from the data dir ({} if none)."""
    path = Path(data_dir) / CACHE_FILE
    try:
        data = json.loads(gzip.decompress(path.read_bytes()).decode("utf-8"))
    except (OSError, ValueError, EOFError):
        return {}
    sites = data.get("sites") if isinstance(data, dict) else None
    if not isinstance(sites, dict):
        return {}
    out = {}
    for k, v in sites.items():
        if isinstance(k, str) and isinstance(v, dict) and isinstance(v.get("at"), (int, float)):
            out[k] = {"d": clean_domain(v.get("d")), "at": float(v["at"])}
    return out


def save_cache(data_dir, cache: dict) -> None:
    """Write the cache atomically (a crash never leaves half a file)."""
    path = Path(data_dir) / CACHE_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps({"format": 1, "sites": cache}, separators=(",", ":"), sort_keys=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(gzip.compress(body.encode("utf-8"), mtime=0))
    os.replace(tmp, path)


# -- which companies, in which order ------------------------------------------------------- #

def company_groups(rows) -> list[dict]:
    """The feed's companies, most rows first: [{"keys": [display key, company key], "names":
    {key: name as written}, "jobs": n}]. One group per name shown on the board (display_name,
    else company); its legal name, when it reads differently, is the second key."""
    groups: dict[str, dict] = {}
    for r in rows:
        shown = str(r.get("display_name") or r.get("company") or "").strip()
        legal = str(r.get("company") or "").strip()
        k = company_key(shown)
        if not k:
            continue
        g = groups.get(k)
        if g is None:
            g = groups[k] = {"keys": [k], "names": {k: shown}, "jobs": 0}
        g["jobs"] += 1
        lk = company_key(legal)
        if lk and lk not in g["names"]:
            g["keys"].append(lk)
            g["names"][lk] = legal
    return sorted(groups.values(), key=lambda g: (-g["jobs"], g["keys"][0]))


def _due(entry: dict | None, now: float) -> bool:
    if not entry:
        return True
    age = now - entry["at"]
    return age > (SITE_RECHECK_DAYS if entry["d"] else NONE_RECHECK_DAYS) * DAY


# -- the lookups ---------------------------------------------------------------------------- #

class _Stop(Exception):
    pass


class _Asker:
    """Paces, counts and stops the step's requests."""

    def __init__(self, budget: int, deadline: float, *, http, sleep, clock, log):
        self.budget, self.deadline = budget, deadline
        self.http, self.sleep, self.clock, self.log = http, sleep, clock, log
        self.used = self.errors = self.limited = 0
        self.stopped = ""
        self._last: float | None = None

    def left(self) -> bool:
        if self.stopped:
            return False
        if self.used >= self.budget:
            self.stopped = "per-run cap"
        elif self.clock() >= self.deadline:
            self.stopped = "time cap"
        return not self.stopped

    def ask(self, name: str) -> list | None:
        """freehire's company results for `name`, or None when the request failed."""
        url = f"{API}?{urllib.parse.urlencode([('q', name), ('limit', '5')])}"
        limited = 0
        while True:
            if not self.left():
                raise _Stop()
            if self._last is not None:
                wait = INTERVAL - (self.clock() - self._last)
                if wait > 0:
                    self.sleep(wait)
            self._last = self.clock()
            self.used += 1
            try:
                status, headers, body = self.http(url)
            except Exception as exc:                     # noqa: BLE001 - timeouts, resets
                status, headers, body = 0, {}, None
                self.log(f"[company-sites] request failed: {type(exc).__name__}")
            if status == 429:
                self.limited += 1
                limited += 1
                if limited >= 2:
                    self.stopped = "rate limited twice"
                    raise _Stop()
                wait = 5.0
                for k, v in (headers or {}).items():
                    if k.lower() == "retry-after":
                        try:
                            wait = min(MAX_WAIT, max(1.0, float(v)))
                        except (TypeError, ValueError):
                            pass
                self.log(f"[company-sites] 429: waiting {wait:.0f}s as asked")
                self.sleep(wait)
                continue
            if status != 200 or not isinstance(body, dict) or not isinstance(body.get("data"), list):
                self.errors += 1
                if self.errors >= MAX_ERRORS:
                    self.stopped = f"{MAX_ERRORS} failures in a row (last: status {status})"
                    raise _Stop()
                return None
            ignored = (body.get("meta") or {}).get("ignored_params")
            if ignored:
                # An ignored `q` would answer with the whole catalogue's first page: never match on it.
                self.stopped = f"the API ignored {ignored}"
                raise _Stop()
            self.errors = 0
            return body["data"]


def match_site(results: list, key: str) -> str:
    """The domain of the first result whose name is exactly the same words as `key`, or ""."""
    for c in results or []:
        if not isinstance(c, dict):
            continue
        name = str(c.get("name") or "")
        if company_key(name) == key:
            return site_domain(c.get("website"), name)
    return ""


def per_run_cap(env=None) -> int:
    env = os.environ if env is None else env
    try:
        return max(0, int(env.get("COMPANY_SITES_PER_RUN") or 0))
    except ValueError:
        return 0


def minutes_cap(env=None) -> float:
    env = os.environ if env is None else env
    try:
        return max(0.0, float(env.get("COMPANY_SITES_MINUTES") or DEFAULT_MINUTES))
    except ValueError:
        return DEFAULT_MINUTES


def resolve(rows, data_dir, *, per_run: int | None = None, minutes: float | None = None,
            http=None, sleep=time.sleep, clock=time.monotonic, now=None, log=print) -> tuple[dict, dict]:
    """Look up the websites still unknown (most jobs first, within the caps), save the cache, and
    return ({company key: domain} for every company in `rows` with a known website, stats).
    Never raises: on any failure it returns what the cache already knew."""
    stats = {"companies": 0, "asked": 0, "found": 0, "none": 0, "errors": 0, "rate_limited": 0,
             "stopped": "", "with_site": 0, "jobs_with_site": 0, "jobs": 0, "left": 0}
    try:
        return _resolve(rows, data_dir, stats, per_run=per_run, minutes=minutes, http=http,
                        sleep=sleep, clock=clock, now=now, log=log)
    except Exception as exc:                             # noqa: BLE001 - never block the feed
        log(f"[company-sites] step failed ({type(exc).__name__}: {exc}); the feed goes out without it")
        stats["stopped"] = f"failed: {type(exc).__name__}"
        try:
            cache = load_cache(data_dir)
            return _domains(company_groups(rows), cache, stats), stats
        except Exception:                                # noqa: BLE001
            return {}, stats


def _domains(groups: list[dict], cache: dict, stats: dict) -> dict:
    """{key: domain} for every group with a known website, under all of the group's keys."""
    out: dict[str, str] = {}
    for g in groups:
        dom = next((cache[k]["d"] for k in g["keys"] if cache.get(k, {}).get("d")), "")
        if not dom:
            continue
        stats["with_site"] += 1
        stats["jobs_with_site"] += g["jobs"]
        for k in g["keys"]:
            out.setdefault(k, dom)
    return out


def _resolve(rows, data_dir, stats, *, per_run, minutes, http, sleep, clock, now, log):
    now = time.time() if now is None else now
    per_run = per_run_cap() if per_run is None else max(0, int(per_run))
    minutes = minutes_cap() if minutes is None else float(minutes)
    groups = company_groups(rows)
    stats["companies"] = len(groups)
    stats["jobs"] = sum(g["jobs"] for g in groups)
    cache = load_cache(data_dir)
    if per_run > 0 and http is None:
        from .ats import freehire_keyed
        if not freehire_keyed():
            # Never keyless in the build: the terms allow that for personal use only.
            log("[company-sites] no freehire API key in use: no lookups this run "
                "(the saved websites still publish)")
            stats["stopped"] = "no API key"
            per_run = 0
    asker = _Asker(per_run, clock() + minutes * 60, http=http or http_get, sleep=sleep,
                   clock=clock, log=log)
    changed = False
    try:
        for g in groups:
            if any(cache.get(k, {}).get("d") and not _due(cache[k], now) for k in g["keys"]):
                continue                                  # a fresh website: nothing to ask
            for k in g["keys"]:
                entry = cache.get(k)
                if not _due(entry, now):
                    if entry["d"]:
                        break
                    continue                              # a fresh "none": try the next name
                if per_run <= 0:
                    raise _Stop()
                results = asker.ask(g["names"][k])
                if results is None:
                    continue                              # failed: not written down, asked next run
                dom = match_site(results, k)
                cache[k] = {"d": dom, "at": now}
                changed = True
                stats["found" if dom else "none"] += 1
                if dom:
                    break
    except _Stop:
        pass
    stats["asked"] = asker.used
    stats["errors"] = asker.errors
    stats["rate_limited"] = asker.limited
    stats["stopped"] = asker.stopped or stats["stopped"]
    keep = {k for g in groups for k in g["keys"]}
    stale = [k for k, v in cache.items() if k not in keep and now - v["at"] > FORGET_DAYS * DAY]
    for k in stale:
        del cache[k]
    if changed or stale:
        save_cache(data_dir, cache)
    stats["left"] = sum(1 for g in groups
                        if not any(cache.get(k, {}).get("d") for k in g["keys"])
                        and any(_due(cache.get(k), now) for k in g["keys"]))
    out = _domains(groups, cache, stats)
    log(f"[company-sites] companies={stats['companies']} asked={stats['asked']} found={stats['found']} "
        f"none={stats['none']} errors={stats['errors']} rate_limited={stats['rate_limited']} "
        f"with_site={stats['with_site']} (jobs {stats['jobs_with_site']}/{stats['jobs']}) "
        f"never_asked_or_due={stats['left']}"
        + (f" stopped: {stats['stopped']}" if stats["stopped"] and stats["stopped"] != "per-run cap" else ""))
    return out, stats
