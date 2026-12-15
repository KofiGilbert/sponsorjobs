"""Sourcing service: refresh the watchlist and filter roles by the person's
criteria. GREEN lane only — see :mod:`sourcing`.
"""

from __future__ import annotations

import csv
import os
import re
import time
from pathlib import Path

from .ats import ADAPTERS, AGGREGATORS, ats_disabled, fetch_json, freehire_bulk, normalize_jobs
from .dedup import DedupIndex
from .quality import LIST_ONLY_SOURCES, is_intl_student_accessible
from .watchlist import Watchlist

# The list-only boards (Workday, SmartRecruiters) deliver rows WITHOUT a description; the
# accessibility check reads the description, so a refresh fetches each kept row's detail first
# (select_checked_rows) under a per-board budget. Two budgets per ATS: a desktop refresh
# (WORKDAY_MAX_DETAIL / SMARTRECRUITERS_MAX_DETAIL, default 200) and the central feed build
# (scripts/build_feed.py on GitHub Actions, backend/feed.py's robot), which has time to spare and
# may read many more per board per run (*_MAX_DETAIL_FEED, default 2000).
DEFAULT_MAX_DETAIL = 200
FEED_MAX_DETAIL = 2000
FEED_WORKDAY_MAX_DETAIL = FEED_MAX_DETAIL
DETAIL_BUDGET_ENV = {"workday": "WORKDAY_MAX_DETAIL",
                     "smartrecruiters": "SMARTRECRUITERS_MAX_DETAIL"}
assert set(DETAIL_BUDGET_ENV) == set(LIST_ONLY_SOURCES)

# The FIRST-OPEN crawl (first_open_refresh): what a fresh install with no feed to download runs,
# once, from the person's laptop. Deliberately small and polite -- the full 1,105-board watchlist
# at full speed got one IP barred by Workable for 19 hours (2026-10-01), and during a feed outage
# every new install would have done the same at once. Top N boards by the company's H-1B volume
# (a few of every ATS kept), one request at a time with per-host spacing, a wall-clock cap, and a
# small description budget on the list-only boards. All env-tunable; JOBS_FIRST_CRAWL=0 in ui/app.py
# switches the whole thing off.
FIRST_CRAWL_BOARDS = 300            # env JOBS_FIRST_CRAWL_BOARDS (0 = crawl no boards)
FIRST_CRAWL_MINUTES = 10.0          # env JOBS_FIRST_CRAWL_MINUTES
FIRST_CRAWL_DETAIL = 20             # env JOBS_FIRST_CRAWL_DETAIL (per list-only board)
FIRST_CRAWL_TIMEOUT = 30         # seconds per request; generous because this runs on laptops
FIRST_CRAWL_PER_ATS = 10            # boards of each ATS guaranteed a place in the top N

# A committed list of the sponsor boards we've already discovered, so a fresh install (or the
# hosted feed on an empty disk) starts with the full watchlist and fills jobs with a light
# refresh — no heavy discovery crawl needed just to have a board.
SEED_WATCHLIST = Path(__file__).resolve().parents[1] / "seed" / "watchlist_seed.csv"

# The ATSs a person can add a board for. A disabled one (ats.DISABLED_ATS, e.g. SmartRecruiters,
# whose API robots.txt disallows us) is left out: we would never fetch it.
SUPPORTED_ATS = tuple(a for a in ADAPTERS if not ats_disabled(a))
SUPPORTED_AGGREGATORS = tuple(AGGREGATORS.keys())
# Aggregators are keyword feeds, so they run only when the person has title criteria
# (otherwise it's the whole firehose). Enabled by default; the person can opt out via
# criteria["aggregators"]. remotive / remoteok are KEYLESS (run out of the box); adzuna/jsearch
# no-op until their keys are set. freehire is handled SEPARATELY as a bulk pull (see step 3 in
# refresh_watchlist), not per-term, because it's a free 1M+ minute-fresh source best grabbed in
# bulk. This product is US visa sponsorship for international students, so arbeitnow (a GERMAN
# board, it was surfacing Munich/EU roles) is deliberately NOT a default; the board is also
# filtered to US roles server-side. remoteok is US-remote heavy.
#
# ADZUNA is deliberately NOT a default: its API licenses only a ~500-char PREVIEW of each posting
# (never the full text), so every Adzuna row's JD ended mid-word. At one point it was ~40% of the
# hosted board -- that's what made the JDs look "scanty". freehire carries the same roles with the
# FULL text for free, so we lean on it for volume (see FREEHIRE_BULK_MAX) and drop Adzuna.
DEFAULT_AGGREGATORS = ("remotive", "remoteok", "jsearch")
# Aggregators pulled whole once per refresh rather than searched once per title term: freehire
# (the bulk pulls, step 3) and the Hacker News "Who is hiring?" thread (step 3c).
WHOLE_FEED_AGGREGATORS = ("freehire", "hackernews")


def watched_brands(companies) -> set[str]:
    """Normalized names of the employers whose boards are on the watchlist."""
    from .sponsors import normalize_employer
    return {n for n in (normalize_employer(c.get("company", "")) for c in companies) if n}


def brand_watched(company: str, watched: set[str]) -> bool:
    """Is `company` (an aggregator row's employer) one whose own board we already crawl? Equal
    normalized names, or the watched legal name extends the brand ("anthropic" / "anthropic pbc")."""
    from .sponsors import normalize_employer
    n = normalize_employer(company or "")
    if not n:
        return False
    return n in watched or any(w.startswith(n + " ") for w in watched)

# Seed a few real, official public boards so the watchlist shows live jobs
# immediately. The person edits this list freely.
SEED_COMPANIES = [
    ("Dropbox", "greenhouse", "dropbox"),
    ("Spotify", "lever", "spotify"),
    ("Ramp", "ashby", "ramp"),
    # The seed shipped greenhouse + lever + ashby only, and submission on all three is
    # gated behind the EMPLOYER's key (§7), so they are ASSISTED forever. Recruitee is the
    # only ATS on the AUTO allowlist, which meant the paid autopilot had zero possible
    # targets out of the box: not few, zero, by construction, from this list.
    # Verified live 2026-07-15: channable.recruitee.com/api/offers/ returns 15 offers.
    # Sober about what this buys: Recruitee is a mostly-European ATS, and exactly 1 of
    # those 15 is in the US, so this does not make autopilot meaningful. It makes the AUTO
    # path real and exercised end to end instead of theoretical. The honest fix for the
    # paid tier is what it CLAIMS, not more boards.
    ("Channable", "recruitee", "channable"),
]
# A broad-but-relevant default so the first list isn't hundreds of unrelated roles.
SEED_CRITERIA = {
    "titles": ["engineer", "developer", "architect", "machine learning", "ml",
               "ai", "data scientist", "software"],
    "locations": [],
    "remote": "any",
}

# Cap on stored matches per board per refresh. 60 suits a laptop crawling for one person; the
# central feed crawl (scripts/build_feed.py, run by the feed workflow) raises it through the
# env so a 2,000-posting Workday tenant is not cut to 60 rows for everyone.
MAX_PER_COMPANY = int(os.environ.get("JOBS_MAX_PER_COMPANY", "60"))


def _env_int(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, "") or default))
    except ValueError:
        return default


def listing_complete(ats: str, jobs: list) -> bool:
    """Whether one read of a board listed the whole board. Most adapters return every posting
    in one response. Two stop short: Amazon returns the newest AMAZON_MAX_JOBS rows, and a
    Workday query ends at the board's WORKDAY_MAX_JOBS cap or at Workday's 2,000-row ceiling
    (past it the board is split by facets and read over several runs). A result that reached
    its cap may be missing live rows, so it does not count as a full read, and the fast prune
    (Watchlist.prune_unlisted) does not act on it; a result under the cap ran to the end."""
    if ats == "amazonjobs":
        from .amazonjobs import DEFAULT_MAX_JOBS
        return len(jobs) < _env_int("AMAZON_MAX_JOBS", DEFAULT_MAX_JOBS)
    if ats == "workday":
        from .workday import DEFAULT_MAX_JOBS, LIST_CEILING
        return len(jobs) < min(_env_int("WORKDAY_MAX_JOBS", DEFAULT_MAX_JOBS), LIST_CEILING)
    return True


COLLAPSE_MIN_ROWS = 20          # a board this big that shrinks below COLLAPSE_FRACTION has collapsed
COLLAPSE_FRACTION = 0.2


def listing_collapsed(listed: int, previous: int) -> bool:
    """Whether a successful read that listed `listed` postings, on a board whose last full read
    (or stored rows) numbered `previous`, is a collapsed listing rather than the board: a 200
    with no rows, or under a fifth of last time on a board of 20 or more. A collapse is recorded
    as a partial read, so the fast prune does not act on it and the 21-day rule protects the
    rows. The price: a board an employer genuinely emptied keeps its rows the full 21 days."""
    if previous <= 0:
        return False
    if listed == 0:
        return True
    return previous >= COLLAPSE_MIN_ROWS and listed < previous * COLLAPSE_FRACTION


def max_detail_for(ats: str) -> int:
    """The per-board detail budget of a list-only ATS for a DESKTOP refresh (env
    WORKDAY_MAX_DETAIL / SMARTRECRUITERS_MAX_DETAIL, default 200)."""
    return _env_int(DETAIL_BUDGET_ENV[ats], DEFAULT_MAX_DETAIL)


def feed_max_detail_for(ats: str) -> int:
    """The per-board detail budget of a list-only ATS for the CENTRAL crawl (env
    WORKDAY_MAX_DETAIL_FEED / SMARTRECRUITERS_MAX_DETAIL_FEED, default 2000)."""
    return _env_int(DETAIL_BUDGET_ENV[ats] + "_FEED", FEED_MAX_DETAIL)


def feed_detail_budgets() -> dict[str, int]:
    """{ats: budget} for every list-only ATS, the central crawl's `detail_budgets`."""
    return {ats: feed_max_detail_for(ats) for ats in DETAIL_BUDGET_ENV}


def feed_workday_max_detail() -> int:
    """The per-board Workday detail budget for the CENTRAL crawl (env WORKDAY_MAX_DETAIL_FEED)."""
    return feed_max_detail_for("workday")


def _fill_detail(ats: str, job: dict, fetch, sleep) -> bool:
    """Read one list-only row's description from its board's public per-posting endpoint (each
    ATS's own adapter does the request, with its pacing and 429 / 5xx back-off). True once the
    row carries a non-blank jd_text."""
    if ats == "workday":
        from .workday import fill_details
        fill_details([job], fetch=fetch, max_detail=1, sleep=sleep)
    elif ats == "smartrecruiters":
        from .ats import SMARTRECRUITERS_REQUEST_GAP, smartrecruiters_fill
        smartrecruiters_fill(job, fetch, sleep)
        sleep(SMARTRECRUITERS_REQUEST_GAP)
    else:                                              # pragma: no cover - guarded by the caller
        raise ValueError(f"not a list-only ATS: {ats!r}")
    return bool((job.get("jd_text") or "").strip())


def crawl_keeps(job: dict, all_roles: bool = False) -> bool:
    """May a crawl STORE this row? The desktop app's own crawl keeps only roles a visa holder can
    take (quality.is_intl_student_accessible). The central feed build passes `all_roles=True`
    (2026-11-25): the board is open to every job seeker, so a role at a clearance-heavy employer,
    or one whose ad says it will not sponsor or needs citizenship, is stored too. It is never
    shown as a sponsor role: quality.is_sponsor_relevant marks it a general row, and the ad's own
    sentence travels with it as the "No sponsorship" / "Citizenship or clearance" chip."""
    return True if all_roles else is_intl_student_accessible(job)


def select_checked_rows(ats: str, jobs: list[dict], criteria: dict, fetch=fetch_json, known_ids=(),
                        max_detail: int | None = None, cap: int = MAX_PER_COMPANY,
                        sleep=time.sleep, all_roles: bool = False) -> tuple[list[dict], int, int]:
    """The rows of a list-only board (Workday, SmartRecruiters) a refresh may keep:
    criteria-matching AND accessibility-CHECKED.

    These boards' rows arrive list-only and the accessibility check (is_intl_student_accessible)
    reads the description, so with no JD it can only judge the employer -- a posting saying "US
    citizenship required" or "active TS/SCI clearance" would pass. A row therefore counts as
    checked only once its JD has been fetched here, or is already stored with one (it passed
    the check when it was stored; `known_ids`). Details are fetched NEWEST FIRST (then board
    order) so the budget goes to fresh roles, until `cap` accessible rows are confirmed or the
    per-board detail budget (`max_detail`, env {ATS}_MAX_DETAIL / {ATS}_MAX_DETAIL_FEED) is spent.
    Rows the budget did not reach, and rows whose detail could not be read, are NOT returned and
    so never stored: an unchecked row never reaches the board or the public feed (it is simply
    picked up by a later refresh). `all_roles` keeps a checked row whatever its description says
    (crawl_keeps); the description is still read first, so the row carries what its ad says.
    Returns (kept, details_fetched, left_unchecked)."""
    if ats not in DETAIL_BUDGET_ENV:
        raise ValueError(f"not a list-only ATS: {ats!r}")
    if max_detail is None:
        max_detail = max_detail_for(ats)
    from .workday import HostDeferred
    known = set(known_ids or ())
    kept: list[dict] = []
    fetched = unchecked = 0
    # Stable sort: newest posting date first, undated last, board order within a date; then a
    # row whose location names a foreign place moves behind every other one, so a short budget
    # is spent on roles the US-only feed can publish (a global Workday board without a country
    # facet lists London and Pune beside Austin). Foreign rows are still read when budget is left.
    from .sponsors import looks_us, names_foreign
    ordered = sorted(jobs, key=lambda j: j.get("posted_at") or "", reverse=True)
    ordered.sort(key=lambda j: names_foreign(j.get("location") or "") and not looks_us(j.get("location") or ""))
    for j in ordered:
        if not matches_criteria(j, criteria):
            continue
        if len(kept) >= cap:
            break
        if j.get("source_id") in known or (j.get("jd_text") or "").strip():
            pass                                   # stored with a checked JD, or carries one
        elif fetched >= max_detail:
            unchecked += 1                         # budget spent: left for a later refresh
            continue
        else:
            fetched += 1
            try:
                filled = _fill_detail(ats, j, fetch, sleep)
            except HostDeferred:
                # The run's Workday gate closed this instance (persistent 429) or spent its
                # request budget: no more detail reads for this board. Rows already stored with a
                # checked JD are still kept below; the rest wait for a later run, as when the
                # per-board budget is spent.
                max_detail = fetched = fetched - 1
                unchecked += 1
                continue
            if not filled:
                unchecked += 1                     # detail unreadable / blank: cannot be checked
                continue
        if crawl_keeps(j, all_roles):
            kept.append(j)
    return kept, fetched, unchecked


def select_workday_rows(jobs: list[dict], criteria: dict, fetch=fetch_json, known_ids=(),
                        max_detail: int | None = None, cap: int = MAX_PER_COMPANY,
                        sleep=time.sleep) -> tuple[list[dict], int, int]:
    """select_checked_rows for a Workday board (the original, kept for its callers)."""
    return select_checked_rows("workday", jobs, criteria, fetch, known_ids, max_detail, cap, sleep)


def seed_if_empty(store: Watchlist) -> None:
    """First run: fill the watchlist from the committed discovered-boards seed (hundreds of
    pre-vetted sponsors) so the feed has real jobs after a light refresh. Falls back to the
    tiny built-in example set if the seed file is missing."""
    if not store.is_empty():
        return
    added = 0
    if SEED_WATCHLIST.exists():
        try:
            with open(SEED_WATCHLIST, encoding="utf-8", newline="") as f:
                for row in csv.DictReader(f):
                    try:
                        store.add_company(row["company"], row["ats"], row["board_id"],
                                          row.get("display_name") or "")
                        added += 1
                    except (KeyError, ValueError):
                        continue                       # skip a malformed / invalid-slug row
        except OSError:
            added = 0
    if not added:
        for company, ats, board in SEED_COMPANIES:
            store.add_company(company, ats, board)
    store.set_criteria(SEED_CRITERIA)


def sync_seed(store: Watchlist) -> int:
    """Upsert every committed seed row into an EXISTING watchlist (seed_if_empty only fills an
    empty one), so a board added to seed/watchlist_seed.csv reaches the central feed on its next
    build instead of never. Returns the rows applied."""
    n = 0
    if not SEED_WATCHLIST.exists():
        return 0
    try:
        with open(SEED_WATCHLIST, encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                try:
                    store.add_company(row["company"], row["ats"], row["board_id"],
                                          row.get("display_name") or "")
                    n += 1
                except (KeyError, ValueError):
                    continue
    except OSError:
        return n
    return n


def matches_criteria(job: dict, criteria: dict) -> bool:
    titles = [t.lower() for t in criteria.get("titles", []) if t.strip()]
    locs = [l.lower() for l in criteria.get("locations", []) if l.strip()]
    remote_pref = (criteria.get("remote") or "any").lower()

    title = (job.get("title") or "").lower()
    loc = (job.get("location") or "").lower()
    jr = (job.get("remote") or "").lower()
    is_remote = jr == "remote" or "remote" in loc

    # Whole-keyword match so "ai" hits "AI" but not "Affairs", "ml" not "html". Uses
    # alphanumeric look-arounds (not \b) so keywords with symbol edges — "c++", "c#",
    # ".net" — still match; \b would silently never match those.
    if titles and not any(
        re.search(r"(?<![a-z0-9])" + re.escape(k) + r"(?![a-z0-9])", title) for k in titles):
        return False
    if remote_pref == "remote" and not is_remote:
        return False
    if remote_pref in ("hybrid", "onsite") and jr != remote_pref:
        return False
    if locs and not (is_remote or any(k in loc for k in locs)):
        return False
    return True


def fair_board_order(boards: list[dict], store) -> list[dict]:
    """`boards` with the Workday boards re-ordered among their OWN places, longest since a
    successful read first: never read (no board_crawl row, or one with no successful read) first,
    then the oldest. A successful read is the later of `last_ok` (a full read) and `last_partial`
    (a read that stopped at a cap -- a board over Workday's 2,000-row ceiling never gets a full
    one, and it re-saw its rows all the same). Every other board keeps its place, so the feed
    build's resume cursor (a place in the list) still means the same thing, and Workday's requests
    stay spread among the other ATSs'. Ties keep the incoming order. A board deferred by the
    run's gate (workday.WorkdayRunGate) stamps no read, so it goes first next run instead of the
    same boards always taking the run's Workday budget."""
    slots = [i for i, b in enumerate(boards) if b.get("ats") == "workday"]
    reads = getattr(store, "last_reads", None)
    if len(slots) < 2 or reads is None:
        return list(boards)
    last = reads("workday")
    wd = sorted((boards[i] for i in slots), key=lambda b: last.get(b.get("board_id"), "") or "")
    out = list(boards)
    for i, b in zip(slots, wd):
        out[i] = b
    return out


def refresh_watchlist(store: Watchlist, fetch=fetch_json, *, workday_max_detail: int | None = None,
                      detail_budgets: dict[str, int] | None = None, sleep=time.sleep,
                      boards: list[dict] | None = None, time_budget: float | None = None,
                      clock=time.monotonic, include_aggregators: bool = True,
                      all_roles: bool = False, workday_gate=None, freehire: bool = False) -> dict:
    """Fetch every watched company's official feed, filter by criteria, and
    upsert matches. Returns a summary the UI can show. `detail_budgets` is the per-board
    description budget of each list-only ATS ({"workday": n, "smartrecruiters": n}; default: env
    WORKDAY_MAX_DETAIL / SMARTRECRUITERS_MAX_DETAIL; the central feed build passes
    feed_detail_budgets()); `workday_max_detail` is the older single-ATS form of the same knob.
    `sleep` paces the detail reads (injectable for tests). `boards` restricts the board pass to
    these watchlist rows (default: every active board); `time_budget` (seconds, by `clock`) stops
    the board pass once it is spent -- the aggregator pulls that follow are a handful of requests
    and still run. The summary's `boards_crawled` / `boards_total` / `stopped_early` say how far
    it got. `include_aggregators=False` runs the board pass only (sections 2-3b are skipped): the
    feed build's second crawl shard leaves the aggregators to the first, so no API is hit twice.
    `all_roles=True` (the central feed build) stores every role, including the ones a visa holder
    cannot take (crawl_keeps); the default keeps the desktop crawl to accessible roles.
    `freehire=True` (the central feed build only, which holds freehire's paid API plan) runs the
    freehire pulls (steps 3 and 3b). The default skips them: freehire's keyless API is for
    personal, non-commercial use, so nothing on a user's machine calls it; the feed carries its rows.

    Workday (2026-12-08): every Workday request goes through one run-wide gate
    (`workday_gate`, default a fresh workday.WorkdayRunGate): an instance that still answers 429
    after a request's retries is asked nothing more this run, and the run sends at most
    WORKDAY_REQUEST_BUDGET Workday requests. A board the gate skips is DEFERRED, not failed:
    store.record_deferred notes why without touching its error streak, and the summary's
    `boards_deferred` / `workday` say how many and how much of the budget was used. The Workday
    boards are read longest-unread first (fair_board_order), so deferred boards go first next run."""
    from .workday import WorkdayRunGate
    gate = workday_gate if workday_gate is not None else WorkdayRunGate()
    criteria = store.get_criteria()
    fetched = matched = new_total = duplicates = 0
    budgets = dict(detail_budgets or {})
    if workday_max_detail is not None:
        budgets["workday"] = workday_max_detail
    unchecked = {ats: 0 for ats in DETAIL_BUDGET_ENV}
    errors: list[dict] = []
    started = clock()
    boards = fair_board_order(list(store.companies(active_only=True) if boards is None else boards), store)
    crawled = 0
    stopped_early = False
    deferred: list[dict] = []
    # The same opening reached through two feeds (a watched board and an aggregator)
    # is shown once. Seeded from what is already saved, so a re-listing of a known
    # posting under a new id is caught too.
    index = DedupIndex(store.list_jobs(include_dismissed=True))
    # 1) Watched company boards (Greenhouse/Lever/Ashby/Workable/SmartRecruiters/Recruitee/
    # Workday). Workday and SmartRecruiters rows arrive LIST-ONLY (a 2,000-job tenant or a
    # 25,000-posting franchise board would otherwise cost one detail request per posting): the
    # description is fetched here, newest first, for the rows that match the criteria and are not
    # already stored with one, until MAX_PER_COMPANY rows have been CHECKED accessible or the
    # per-board budget is spent. A row whose JD was not read is not stored -- the accessibility
    # check reads the JD, so an unchecked row must never be shown or published as accessible
    # (select_checked_rows).
    known: dict[str, set[str]] = {}
    disabled = 0
    for w in boards:
        if ats_disabled(w["ats"]):
            disabled += 1                             # robots.txt says no (ats.DISABLED_ATS): skip,
            continue                                  # no request, not counted as crawled
        if time_budget is not None and clock() - started >= time_budget:
            stopped_early = True                      # the cap is the whole point: stop, say so
            break
        crawled += 1                                  # the loop's place in `boards` (the resume cursor)
        bfetch = fetch
        if w["ats"] == "workday":
            why = gate.deferral(w["board_id"])
            if why:                                   # instance rate-limited / budget spent: not a read,
                deferred.append({"company": w["company"], "board_id": w["board_id"], "reason": why})
                store.record_deferred(w["ats"], w["board_id"], why)    # and not an error
                continue
            bfetch = gate.wrap(fetch)
        try:
            jobs = normalize_jobs(w["ats"], w["board_id"], w["company"], fetch=bfetch)
            fetched += len(jobs)
            # Did this read list the whole board? A read that stopped at a cap (the adapter's
            # own, or MAX_PER_COMPANY below) may have left live rows unlisted, so it is recorded
            # as partial and the fast prune (store.prune_unlisted) leaves its rows alone.
            full = listing_complete(w["ats"], jobs)
            listed = len(jobs)
            # A 200 with no rows, or a fraction of what the board listed last time, is a broken
            # or changed listing more often than an emptied board; it counts as partial too, so
            # the rows keep the long rule (listing_collapsed). Measured before the upsert.
            previous = store.last_full_count(w["ats"], w["board_id"])
            collapsed = listing_collapsed(listed, previous)
            if w["ats"] in DETAIL_BUDGET_ENV:
                if w["ats"] not in known:
                    known[w["ats"]] = store.source_ids_with_jd(w["ats"])
                jobs, _, left = select_checked_rows(w["ats"], jobs, criteria, bfetch,
                                                    known[w["ats"]], budgets.get(w["ats"]),
                                                    sleep=sleep, all_roles=all_roles)
                unchecked[w["ats"]] += left
                full = full and len(jobs) < MAX_PER_COMPANY   # it stops once `cap` rows are kept
        except Exception as exc:  # a bad board id / network blip shouldn't kill the run
            why = gate.deferral_for_error(exc) if w["ats"] == "workday" else ""
            if why:                                   # the instance's limit, not the board's fault
                deferred.append({"company": w["company"], "board_id": w["board_id"], "reason": why})
                store.record_deferred(w["ats"], w["board_id"], why)
                continue
            errors.append({"company": w["company"], "error": str(exc)})
            store.record_crawl(w["ats"], w["board_id"], False, error=str(exc))
            continue
        keep = [j for j in jobs if matches_criteria(j, criteria) and crawl_keeps(j, all_roles)]
        full = full and len(keep) <= MAX_PER_COMPANY
        keep, dup = index.filter(keep[:MAX_PER_COMPANY])
        duplicates += dup
        matched += len(keep)
        n, _ = store.upsert_jobs(keep)
        new_total += n
        if collapsed:                                     # after the upsert, like the two below
            store.record_crawl(w["ats"], w["board_id"], True, complete=False,
                               error=f"listing collapsed: {listed} of {previous}")
        elif full:
            store.record_crawl(w["ats"], w["board_id"], True, rows=listed)
        else:
            store.record_crawl(w["ats"], w["board_id"], True, complete=False, error="stopped at a cap")

    # 2) Aggregator keyword feeds (Remotive, ...). Keyless, remote-only, GREEN lane.
    # Run one search per title term (bounded) so we never pull the whole firehose, and
    # skip entirely when the person wants onsite-only or has set no title criteria.
    remote_pref = (criteria.get("remote") or "any").lower()
    # The central feed crawls boards with NO title filter (every field a sponsor hires in) but
    # the keyword aggregators need search terms, so it names them separately.
    titles = [t for t in (criteria.get("aggregator_terms") or criteria.get("titles", [])) if t.strip()][:4]
    if include_aggregators and remote_pref != "onsite" and titles:
        chosen = criteria.get("aggregators")
        # None = not configured -> the defaults; an explicit empty list means "run none".
        for agg in (DEFAULT_AGGREGATORS if chosen is None else chosen):
            fn = AGGREGATORS.get(agg)
            if fn is None or agg in WHOLE_FEED_AGGREGATORS:   # whole-feed pulls (steps 3, 3c),
                continue                                        # not one search per term
            seen: set[str] = set()
            for term in titles:
                try:
                    jobs = fn(term, fetch=fetch)
                except Exception as exc:
                    errors.append({"company": agg, "error": str(exc)})
                    continue
                jobs = [j for j in jobs if j["source_id"] not in seen]
                seen.update(j["source_id"] for j in jobs)
                fetched += len(jobs)
                keep = [j for j in jobs if matches_criteria(j, criteria)
                        and crawl_keeps(j, all_roles)][:MAX_PER_COMPANY]
                keep, dup = index.filter(keep)
                duplicates += dup
                matched += len(keep)
                n, _ = store.upsert_jobs(keep)
                new_total += n

    # 3) freehire BULK: the free high-volume feed. Pull the FRESHEST US roles across ALL fields
    # (not per title term), so the board carries large, minute-fresh volume at no cost. Only the
    # accessibility filter is applied (no title narrowing) because a job BOARD wants breadth --
    # the UI's date/visa/work-type/search facets narrow from there. Keyless; degrades gracefully.
    aggs = criteria.get("aggregators")
    # The general dump pulls recent US roles in EVERY field (restaurant, factory, retail). Since
    # 2026-10-01 the product only lists sponsor-relevant rows (quality.is_sponsor_relevant), so
    # that dump is off by default: FREEHIRE_GENERAL_BULK=1 turns it back on for a deployment
    # that wants the breadth and filters at serve time. The sponsor slice (3b) is the default.
    general_bulk = os.environ.get("FREEHIRE_GENERAL_BULK", "0") == "1"
    if freehire and include_aggregators and (aggs is None or "freehire" in aggs) and general_bulk:
        try:
            fjobs = freehire_bulk(fetch=fetch)
            fetched += len(fjobs)
            keep = [j for j in fjobs if crawl_keeps(j, all_roles)]
            keep, dup = index.filter(keep)
            duplicates += dup
            matched += len(keep)
            n, _ = store.upsert_jobs(keep)
            new_total += n
        except Exception as exc:                         # never let one source kill the refresh
            errors.append({"company": "freehire", "error": str(exc)})

    if freehire and include_aggregators and (aggs is None or "freehire" in aggs):
        # 3b) freehire SPONSOR slice: a second, smaller pull using freehire's own verified
        # visa_sponsorship filter, so the board reliably carries a healthy depth of roles whose
        # POSTING states sponsorship -- the ones our international-student users most want. The
        # general bulk above already tags these, but leans to raw freshness; this guarantees depth.
        # Bounded + env-tunable (FREEHIRE_SPONSOR_ROWS, 0 to disable) so refresh load stays modest.
        try:
            scap = int(os.environ.get("FREEHIRE_SPONSOR_ROWS", "2000"))
        except ValueError:
            scap = 2000
        if scap > 0:
            try:
                sjobs = freehire_bulk(fetch=fetch, cap=scap, visa_sponsorship=True)
                fetched += len(sjobs)
                keep = [j for j in sjobs if crawl_keeps(j, all_roles)]
                keep, dup = index.filter(keep)
                duplicates += dup
                matched += len(keep)
                n, _ = store.upsert_jobs(keep)
                new_total += n
            except Exception as exc:                     # best-effort: never let it kill the refresh
                errors.append({"company": "freehire-sponsor", "error": str(exc)})

    from .hackernews import enabled as hn_enabled
    if include_aggregators and (aggs is None or "hackernews" in aggs) and hn_enabled():
        # 3c) Hacker News "Who is hiring?" (sourcing/hackernews.py), OFF unless HN_WHOISHIRING=1
        # (Y Combinator's terms restrict commercial use of HN content): the month's thread, two
        # requests at most every HN_CACHE_HOURS (cached beside the database). Rows from an
        # employer whose own board we already watch are dropped: the board carries the same roles
        # with full descriptions. Like the freehire pulls, only the accessibility check applies.
        try:
            from .hackernews import hn_jobs
            cache = None if store.db_path == ":memory:" else Path(store.db_path).parent
            hjobs = hn_jobs(fetch=fetch, cache_dir=cache, sleep=sleep)
            fetched += len(hjobs)
            watched = watched_brands(store.companies())
            keep = [j for j in hjobs if not brand_watched(j.get("company", ""), watched)
                    and crawl_keeps(j, all_roles)]
            keep, dup = index.filter(keep)
            duplicates += dup
            matched += len(keep)
            n, _ = store.upsert_jobs(keep)
            new_total += n
        except Exception as exc:                         # noqa: BLE001 - never kill the refresh
            errors.append({"company": "hackernews", "error": str(exc)})

    # Retire Adzuna: its API licensed only a ~500-char preview of each posting, so its rows had
    # truncated JDs. We no longer ingest it (see DEFAULT_AGGREGATORS); clear any rows it left so
    # the board is full-text (freehire) only, rather than waiting out the 21-day stale window.
    try:
        pruned_adzuna = store.prune_source("adzuna")
    except Exception as exc:                             # noqa: BLE001 - best-effort cleanup
        pruned_adzuna, _ = 0, errors.append({"company": "adzuna-prune", "error": str(exc)})

    # Fill pay from the JD for any row a feed left blank, so the min-pay filter + top-paid sort
    # work across the whole board (not just rows a paid feed happened to price). Network-free.
    try:
        from sourcing.ats import salary_from_text
        backfilled = store.backfill_salaries(salary_from_text)
    except Exception as exc:                             # noqa: BLE001 - backfill is best-effort
        backfilled, _ = 0, errors.append({"company": "salary-backfill", "error": str(exc)})

    return {"fetched": fetched, "matched": matched, "new": new_total,
            "duplicates": duplicates, "workday_unchecked": unchecked["workday"],
            "unchecked": unchecked,
            "salary_backfilled": backfilled, "pruned_adzuna": pruned_adzuna, "errors": errors,
            "companies": len(store.companies()),
            "boards_crawled": crawled, "boards_total": len(boards), "stopped_early": stopped_early,
            "boards_disabled": disabled, "boards_deferred": len(deferred), "deferred": deferred,
            "workday": gate.summary()}


# -- the first-open crawl ------------------------------------------------------------------ #

def _seed_approvals() -> dict[str, int]:
    """{normalized employer: H-1B approvals} from the committed sponsor seed (the same public
    USCIS data the badges use), for ranking boards. Empty when the seed is missing."""
    try:
        from .growth import load_sponsor_seed
        out: dict[str, int] = {}
        for r in load_sponsor_seed():
            out[r["norm_name"]] = out.get(r["norm_name"], 0) + int(r["h1b_approvals"])
        return out
    except Exception:                                  # noqa: BLE001 - rank by name instead
        return {}


def rank_boards(boards: list[dict], approvals, limit: int | None,
                per_ats: int = FIRST_CRAWL_PER_ATS) -> list[dict]:
    """The `limit` boards most worth a fresh install's first requests: the companies with the
    most H-1B approvals first (`approvals(company) -> int`), with the top `per_ats` boards of
    EVERY ATS guaranteed a place so the pass is not all Greenhouse. Deterministic: ties by name.
    The result is interleaved by rank, never grouped by ATS, so one host is not hit in a run.
    `limit` None means every board; 0 (or less) means NO boards -- the one value a cautious
    maintainer sets to shrink a crawl must never widen it to the whole watchlist."""
    def key(b):
        # Cost tier first: a Greenhouse/Lever/Ashby board is ONE request, while a Workday or
        # SmartRecruiters tenant costs minutes of description fetches. A time-capped pass must
        # cover all the cheap boards before it spends its budget on a handful of tenants
        # (2026-10-01: a 23-minute runner pass reached 21 of 300 boards the other way round).
        tier = 1 if (b.get("ats") or "") in LIST_ONLY_SOURCES else 0
        return (tier, -int(approvals(b.get("company") or "") or 0), (b.get("company") or "").lower(),
                b.get("ats", ""), b.get("board_id", ""))
    ranked = sorted(boards, key=key)
    if limit is None or len(ranked) <= limit:
        return ranked
    if limit <= 0:
        return []
    chosen: list[dict] = []
    seen: set[int] = set()
    by_ats: dict[str, int] = {}
    for b in ranked:                                   # reserve a few seats per ATS first
        if by_ats.get(b.get("ats"), 0) < per_ats and len(chosen) < limit:
            chosen.append(b)
            seen.add(id(b))
            by_ats[b.get("ats")] = by_ats.get(b.get("ats"), 0) + 1
    for b in ranked:                                   # then the best of the rest
        if len(chosen) >= limit:
            break
        if id(b) not in seen:
            chosen.append(b)
            seen.add(id(b))
    chosen.sort(key=key)
    return chosen


def first_open_refresh(store: Watchlist, fetch=None, *, max_boards: int | None = None,
                       max_minutes: float | None = None, detail_budget: int | None = None,
                       approvals=None, sleep=time.sleep, clock=time.monotonic) -> dict:
    """The ONE crawl a fresh install runs when it has no feed to download (ui/app.py
    _kick_local_crawl): the top `max_boards` boards (env JOBS_FIRST_CRAWL_BOARDS, default 300;
    0 crawls NO boards and returns an empty summary at once; only None / an unset limit means
    every board) ranked by the company's H-1B approvals with a few of every ATS, each request paced per host
    by sourcing.growth.PoliteFetch (Workable at its slow lane, every Workday tenant on one lane,
    a 429 backs the host off and a cooling host is skipped, never hammered), under a wall-clock
    cap (env JOBS_FIRST_CRAWL_MINUTES, default 10) and with the Workday / SmartRecruiters
    description budget cut to `detail_budget` per board (env JOBS_FIRST_CRAWL_DETAIL, default
    20). Everything else is refresh_watchlist. `fetch`, `approvals(company)`, `sleep` and `clock`
    are injectable so the pass is testable offline. The regular auto-updater is untouched."""
    from .growth import PoliteFetch
    if max_boards is None:
        max_boards = _env_int("JOBS_FIRST_CRAWL_BOARDS", FIRST_CRAWL_BOARDS)
    if max_minutes is None:
        try:
            max_minutes = float(os.environ.get("JOBS_FIRST_CRAWL_MINUTES", "") or FIRST_CRAWL_MINUTES)
        except ValueError:
            max_minutes = FIRST_CRAWL_MINUTES
    if detail_budget is None:
        detail_budget = _env_int("JOBS_FIRST_CRAWL_DETAIL", FIRST_CRAWL_DETAIL)
    if approvals is None:
        from .sponsors import normalize_employer
        table = _seed_approvals()
        approvals = lambda company: table.get(normalize_employer(company or ""), 0)   # noqa: E731
    if max_boards is not None and max_boards <= 0:
        # "Crawl 0 boards" is a request to crawl nothing: no board, no aggregator, no request.
        return {"fetched": 0, "matched": 0, "new": 0, "duplicates": 0, "workday_unchecked": 0,
                "unchecked": {ats: 0 for ats in DETAIL_BUDGET_ENV}, "salary_backfilled": 0,
                "pruned_adzuna": 0, "errors": [], "companies": len(store.companies()),
                "boards_crawled": 0, "boards_total": 0, "stopped_early": False,
                "first_open": True, "requests": 0, "rate_limited": 0, "server_errors": 0,
                "cooling": []}
    boards = rank_boards(store.companies(active_only=True), approvals, max_boards)
    # A student's connection can be slow (a single Greenhouse board took 50s on one tested
    # link); the discovery probe's 8s timeout would turn every board into an error here.
    timeout = _env_int("JOBS_FIRST_CRAWL_TIMEOUT", FIRST_CRAWL_TIMEOUT)
    polite = PoliteFetch(fetch or fetch_json, timeout=timeout, sleep=sleep, clock=clock)
    summary = refresh_watchlist(store, polite, detail_budgets={ats: detail_budget for ats in DETAIL_BUDGET_ENV},
                                sleep=sleep, boards=boards, time_budget=max_minutes * 60, clock=clock)
    summary.update({"first_open": True, "requests": polite.requests,
                    "rate_limited": polite.rate_limited, "server_errors": polite.server_errors,
                    "cooling": polite.cooling()})
    return summary


def refresh_freehire_only(store: Watchlist, fetch=fetch_json, cap=None) -> dict:
    """A LIGHT refresh: pull ONLY the freehire bulk feed -- the board's free, keyless, high-volume,
    minute-fresh source -- and upsert it. This runs on a TIGHT cadence between the full refreshes so
    first_seen stays current and the board honestly reads "New Xm ago", WITHOUT re-hitting the dozens
    of third-party company ATS boards on every tick (those move slowly and stay on the 6h loop, and
    hammering them would be a bad-citizen move on GREEN-lane sources). freehire is keyless and free
    with no published rate limit, so there is no quota to burn -- but to stay a polite client we pull
    only the FRESHEST slice each tick (JOBS_FAST_ROWS, default 1500 -> ~15 requests at 100/page, not
    the full ~60). Newest-first, so a small cap still catches every brand-new posting. Never raises."""
    if cap is None:
        try:
            cap = max(100, int(os.environ.get("JOBS_FAST_ROWS", "1500")))
        except ValueError:
            cap = 1500
    fetched = matched = new_total = 0
    errors: list[dict] = []
    try:
        fjobs = freehire_bulk(fetch=fetch, cap=cap)
        fetched = len(fjobs)
        keep = [j for j in fjobs if is_intl_student_accessible(j)]
        matched = len(keep)
        new_total, _ = store.upsert_jobs(keep)
    except Exception as exc:                             # noqa: BLE001 - one blip mustn't kill the loop
        errors.append({"company": "freehire", "error": str(exc)})
    # Price the fresh rows so the min-pay filter + top-paid sort cover them immediately. Network-free.
    backfilled = 0
    try:
        from sourcing.ats import salary_from_text
        backfilled = store.backfill_salaries(salary_from_text)
    except Exception as exc:                             # noqa: BLE001 - backfill is best-effort
        errors.append({"company": "salary-backfill", "error": str(exc)})
    return {"fetched": fetched, "matched": matched, "new": new_total,
            "salary_backfilled": backfilled, "errors": errors}
