"""The career-site lane (sourcing/careersite.py): robots.txt obeyed, sitemap read newest first,
JobPosting JSON-LD turned into rows, and a hard stop on a 403 / 429 / challenge page."""

from __future__ import annotations

import json
from pathlib import Path
import urllib.error

import pytest

from sourcing import careersite as cs
from sourcing.watchlist import Watchlist

HOST = "jobs.example.com"
CFG = {"company": "Example Corp", "job_url": r"^https://jobs\.example\.com/job/\d+"}

ROBOTS = """User-agent: *
Disallow: /internal/
Crawl-delay: 2
Sitemap: https://jobs.example.com/sitemap-index.xml
"""

INDEX = """<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://jobs.example.com/sitemap-images.xml</loc></sitemap>
  <sitemap><loc>https://jobs.example.com/sitemap-jobs-1.xml</loc><lastmod>2026-10-10</lastmod></sitemap>
</sitemapindex>"""

JOBS_SM = """<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://jobs.example.com/job/100</loc><lastmod>2026-10-01T10:00:00+00:00</lastmod></url>
  <url><loc>https://jobs.example.com/job/200</loc><lastmod>2026-10-09</lastmod></url>
  <url><loc>https://jobs.example.com/job/300</loc><lastmod>2026-10-05</lastmod></url>
  <url><loc>https://jobs.example.com/internal/job/400</loc><lastmod>2026-10-11</lastmod></url>
  <url><loc>https://jobs.example.com/about</loc></url>
</urlset>"""


def posting_page(jid, title="Software Development Engineer", city="Seattle", region="WA",
                 country="US", desc="<p>Build <b>things</b>.</p><ul><li>Python</li></ul>",
                 extra=None):
    obj = {"@context": "https://schema.org", "@type": "JobPosting", "title": title,
           "description": desc, "datePosted": "2026-10-08T00:00:00Z",
           "validThrough": "2027-01-01", "identifier": {"@type": "PropertyValue", "value": f"REQ-{jid}"},
           "hiringOrganization": {"@type": "Organization", "name": "Example Corp Services LLC"},
           "jobLocation": {"@type": "Place", "address": {"@type": "PostalAddress",
                           "addressLocality": city, "addressRegion": region, "addressCountry": country}},
           "employmentType": "FULL_TIME", "url": f"https://jobs.example.com/job/{jid}"}
    if extra:
        obj.update(extra)
    return (f"<html><head><title>{title}</title><script type=\"application/ld+json\">"
            f"{json.dumps(obj)}</script></head><body>...</body></html>")


class Site:
    """Canned pages for one host; records the order of requests."""

    def __init__(self, pages: dict):
        self.pages = pages
        self.calls: list[str] = []

    def __call__(self, url, timeout=20, **_):
        self.calls.append(url)
        page = self.pages.get(url)
        if page is None:
            raise urllib.error.HTTPError(url, 404, "nf", {}, None)
        if isinstance(page, int):
            raise urllib.error.HTTPError(url, page, "err", {}, None)
        return page


def base_pages():
    return {
        f"https://{HOST}/robots.txt": ROBOTS,
        f"https://{HOST}/sitemap-index.xml": INDEX,
        f"https://{HOST}/sitemap-jobs-1.xml": JOBS_SM,
        f"https://{HOST}/job/100": posting_page(100, title="Data Analyst", city="Arlington", region="Virginia"),
        f"https://{HOST}/job/200": posting_page(200),
        f"https://{HOST}/job/300": "<html><body>No structured data here</body></html>",
        f"https://{HOST}/internal/job/400": posting_page(400),
    }


def run(pages, store=None, **kw):
    site = Site(pages)
    store = store or Watchlist(":memory:")
    sleeps: list[float] = []
    summary = cs.crawl_site(store, HOST, CFG, text_fetch=site, sleep=sleeps.append,
                            clock=lambda: 0.0, **kw)
    return site, store, summary, sleeps


def test_parse_sitemap_index_and_urlset():
    assert cs.parse_sitemap(INDEX)[0] == "index"
    kind, rows = cs.parse_sitemap(JOBS_SM)
    assert kind == "urlset"
    assert rows[0] == ("https://jobs.example.com/job/100", "2026-10-01")
    assert cs.parse_sitemap("<not xml") == ("urlset", [])


def test_extract_jobposting_handles_graph_and_lists():
    page = posting_page(1)
    assert cs.extract_jobposting(page)["title"] == "Software Development Engineer"
    graph = ('<script type="application/ld+json">{"@graph": [{"@type": "WebPage"}, '
             '{"@type": ["JobPosting", "Thing"], "title": "QA"}]}</script>')
    assert cs.extract_jobposting(graph)["title"] == "QA"
    assert cs.extract_jobposting("<script type='application/ld+json'>{bad</script>") is None
    assert cs.extract_jobposting("<html>none</html>") is None


def test_posting_to_job_normalizes_location_company_and_text():
    job = cs.posting_to_job(HOST, "Example Corp", "https://jobs.example.com/job/1",
                            cs.extract_jobposting(posting_page(1)))
    assert job["source"] == "careersite"
    assert job["source_id"] == "careersite:jobs.example.com:REQ-1"
    assert job["company"] == "Example Corp Services LLC"
    assert job["location"] == "Seattle, WA, US"
    assert job["posted_at"] == "2026-10-08"
    assert "Build things" in job["jd_text"] and "<b>" not in job["jd_text"]
    assert job["employment_type"] == "FULL_TIME"


def test_posting_to_job_drops_closed_and_untitled():
    closed = cs.extract_jobposting(posting_page(1, extra={"validThrough": "2020-01-01"}))
    assert cs.posting_to_job(HOST, "X", "u", closed) is None
    assert cs.posting_to_job(HOST, "X", "u", {"@type": "JobPosting"}) is None


def test_posting_to_job_unescapes_an_entity_in_the_title():
    """Target's JSON-LD title reads "Senior Engineer - Tax, Fees &amp; Finance Enablement"."""
    job = cs.posting_to_job(HOST, "Target", "u", {"@type": "JobPosting", "title": "Tax, Fees &amp; Finance"})
    assert job["title"] == "Tax, Fees & Finance"


def test_posting_to_job_takes_the_entry_employer_over_the_page_organization():
    p = {"@type": "JobPosting", "title": "Analyst", "hiringOrganization": {"name": "CVS Health"}}
    assert cs.posting_to_job(HOST, "CVS Health", "u", p)["company"] == "CVS Health"
    assert cs.posting_to_job(HOST, "CVS Health", "u", p, employer="Cvs Pharmacy Inc")["company"] == "Cvs Pharmacy Inc"
    assert not cs.site_entry_ok("jobs.cvshealth.com", {"company": "CVS", "employer": 5,
                                                       "job_url": r"^https://jobs\.cvshealth\.com/"})
    assert not cs.site_entry_ok("jobs.cvshealth.com", {"company": "CVS", "workday": ["CVS Health"],
                                                       "job_url": r"^https://jobs\.cvshealth\.com/"})
    assert cs.site_entry_ok("jobs.cvshealth.com", {"company": "CVS", "employer": "Cvs Pharmacy Inc",
                                                   "workday": ["cvshealth"],
                                                   "job_url": r"^https://jobs\.cvshealth\.com/"})


def test_remote_posting_location():
    p = cs.extract_jobposting(posting_page(1, extra={
        "jobLocation": None, "jobLocationType": "TELECOMMUTE",
        "applicantLocationRequirements": {"@type": "Country", "name": "USA"}}))
    job = cs.posting_to_job(HOST, "X", "u", p)
    assert job["remote"] == "remote" and job["location"] == "Remote, US"


def test_crawl_obeys_robots_reads_newest_first_and_stores_rows():
    site, store, summary, sleeps = run(base_pages())
    assert summary["blocked"] == "" and summary["error"] == ""
    # robots first, then the index, then only the jobs child (images sitemap skipped by order
    # and budget is plenty, but the disallowed /internal/ page is never requested).
    assert site.calls[0] == f"https://{HOST}/robots.txt"
    assert f"https://{HOST}/internal/job/400" not in site.calls
    assert f"https://{HOST}/about" not in site.calls
    # newest lastmod first: 200 (10-09) before 300 (10-05) before 100 (10-01)
    job_calls = [u for u in site.calls if "/job/" in u]
    assert job_calls == [f"https://{HOST}/job/200", f"https://{HOST}/job/300", f"https://{HOST}/job/100"]
    assert summary == {**summary, "listed": 3, "fetched": 3, "kept": 2, "no_posting": 1}
    rows = {r["source_id"]: r for r in store.list_jobs()}
    assert set(rows) == {"careersite:jobs.example.com:REQ-200", "careersite:jobs.example.com:REQ-100"}
    assert rows["careersite:jobs.example.com:REQ-100"]["location"] == "Arlington, Virginia, US"
    # Crawl-delay: 2 raised the gap from the 1 s default; every request after the first waited.
    assert sleeps and all(s == pytest.approx(2.0) for s in sleeps)


def test_second_run_touches_known_rows_without_refetching():
    pages = base_pages()
    site, store, _, _ = run(pages)
    store._conn.execute("UPDATE sourced_job SET last_seen='2020-01-01 00:00:00'")
    store._conn.commit()
    site2, _, summary, _ = run(pages, store=store)
    assert summary["known"] == 2 and summary["fetched"] == 1      # only the no-posting page again
    assert f"https://{HOST}/job/200" not in site2.calls
    seen = store._conn.execute("SELECT last_seen FROM sourced_job").fetchall()
    assert all(r[0] > "2025" for r in seen)


@pytest.mark.parametrize("own_url", ["/jobs/200", "https://jobs.example.com/Jobs/W2/00/Software-Dev",
                                     "https://other.example.com/job/200", ""])
def test_a_job_keeps_the_page_it_was_read_from_and_is_recognised_next_time(own_url):
    """Gap, Eliassen and Thumbtack name another address in the posting itself than the one their
    sitemap lists, so their stored jobs were never recognised and were read again every run."""
    pages = base_pages()
    pages[f"https://{HOST}/job/200"] = posting_page(200, extra={"url": own_url})
    _, store, _, _ = run(pages)
    rows = {r["source_id"]: r for r in store.list_jobs()}
    assert rows["careersite:jobs.example.com:REQ-200"]["url"] == f"https://{HOST}/job/200"
    site2, _, summary, _ = run(pages, store=store)
    assert summary["known"] == 2
    assert f"https://{HOST}/job/200" not in site2.calls


def test_a_row_stored_with_the_postings_own_link_is_read_once_more_and_then_known():
    pages = base_pages()
    _, store, _, _ = run(pages)
    store._conn.execute("UPDATE sourced_job SET url='/jobs/200' WHERE source_id LIKE '%REQ-200'")
    store._conn.commit()
    site2, _, summary, _ = run(pages, store=store)
    assert f"https://{HOST}/job/200" in site2.calls and summary["known"] == 1
    site3, _, summary, _ = run(pages, store=store)
    assert f"https://{HOST}/job/200" not in site3.calls and summary["known"] == 2


def test_detail_budget_and_deadline_stop_the_crawl():
    _, _, summary, _ = run(base_pages(), max_detail=1)
    assert summary["fetched"] == 1 and summary["kept"] == 1
    site = Site(base_pages())
    ticks = iter([0.0] * 6 + [10_000.0] * 50)
    summary = cs.crawl_site(Watchlist(":memory:"), HOST, CFG, text_fetch=site, sleep=lambda s: None,
                            clock=lambda: next(ticks), deadline=100.0)
    assert summary["fetched"] < 3


@pytest.mark.parametrize("code", [403, 429])
def test_forbidden_or_rate_limited_stops_the_host(code):
    pages = base_pages()
    pages[f"https://{HOST}/job/200"] = code
    site, _, summary, _ = run(pages)
    assert summary["blocked"] and str(code) in summary["blocked"]
    assert site.calls.count(f"https://{HOST}/job/200") == 1          # no retry, no second identity
    assert f"https://{HOST}/job/300" not in site.calls


def test_challenge_page_stops_the_host():
    pages = base_pages()
    pages[f"https://{HOST}/job/200"] = "<html><head><title>Just a moment...</title></head><body>cf-chl-bypass</body></html>"
    site, _, summary, _ = run(pages)
    assert "challenge" in summary["blocked"]
    assert f"https://{HOST}/job/300" not in site.calls


def test_robots_disallow_all_means_nothing_is_read():
    pages = base_pages()
    pages[f"https://{HOST}/robots.txt"] = "User-agent: *\nDisallow: /\nSitemap: https://jobs.example.com/sitemap-index.xml\n"
    site, _, summary, _ = run(pages)
    assert summary["listed"] == 0 and summary["fetched"] == 0
    assert site.calls == [f"https://{HOST}/robots.txt"]


def test_missing_robots_allows_the_table_sitemap():
    pages = base_pages()
    del pages[f"https://{HOST}/robots.txt"]
    site = Site(pages)
    cfg = {**CFG, "sitemaps": [f"https://{HOST}/sitemap-jobs-1.xml"]}
    summary = cs.crawl_site(Watchlist(":memory:"), HOST, cfg, text_fetch=site, sleep=lambda s: None,
                            clock=lambda: 0.0)
    assert summary["kept"] == 2 and summary["error"] == ""


# -- robots.txt status codes (RFC 9309 section 2.3.1) ---------------------------------- #

@pytest.mark.parametrize("code", [401, 403, 404, 410])
def test_a_4xx_robots_txt_means_no_rules_and_the_site_is_read(code):
    """RFC 9309: a 4xx robots.txt (other than 429) is "unavailable", so everything is allowed.
    Before 2026-10-30 a 401 / 403 here stopped the host as if it had blocked us."""
    pages = base_pages()
    pages[f"https://{HOST}/robots.txt"] = code
    site = Site(pages)
    cfg = {**CFG, "sitemaps": [f"https://{HOST}/sitemap-jobs-1.xml"]}
    summary = cs.crawl_site(Watchlist(":memory:"), HOST, cfg, text_fetch=site, sleep=lambda s: None,
                            clock=lambda: 0.0)
    assert summary["blocked"] == "" and summary["error"] == ""
    assert summary["kept"] == 2 and f"https://{HOST}/sitemap-jobs-1.xml" in site.calls


@pytest.mark.parametrize("code", [429, 500, 503])
def test_a_429_or_5xx_robots_txt_means_nothing_is_read(code):
    """RFC 9309: a 429 / 5xx robots.txt is "unreachable": assume a complete disallow."""
    pages = base_pages()
    pages[f"https://{HOST}/robots.txt"] = code
    site, _, summary, _ = run(pages)
    assert summary["listed"] == 0 and summary["fetched"] == 0 and summary["kept"] == 0
    assert site.calls == [f"https://{HOST}/robots.txt"]
    assert summary["blocked"] or summary["error"]


def test_a_403_robots_txt_that_is_a_challenge_page_is_still_a_block():
    """A WAF that answers robots.txt with a bot-challenge page has said no; that is a block, not
    an "unavailable" file, and nothing else is asked."""
    import io

    class Challenged(Site):
        def __call__(self, url, timeout=20, **_):
            if url.endswith("/robots.txt"):
                self.calls.append(url)
                body = io.BytesIO(b"<html><title>Just a moment...</title>cf-chl-x</html>")
                raise urllib.error.HTTPError(url, 403, "Forbidden", {}, body)
            return super().__call__(url, timeout)

    site = Challenged(base_pages())
    summary = cs.crawl_site(Watchlist(":memory:"), HOST, {**CFG, "sitemaps": [f"https://{HOST}/sitemap-jobs-1.xml"]},
                            text_fetch=site, sleep=lambda s: None, clock=lambda: 0.0)
    assert "challenge" in summary["blocked"]
    assert site.calls == [f"https://{HOST}/robots.txt"]


def test_robots_unavailable_follows_rfc_9309():
    assert all(cs.robots_unavailable(c) for c in (400, 401, 403, 404, 410, 451))
    assert not any(cs.robots_unavailable(c) for c in (429, 500, 502, 503, 200, 301))


def test_host_never_leaves_its_domain():
    host = cs.Host(HOST, CFG, text_fetch=Site({}), sleep=lambda s: None, clock=lambda: 0.0)
    with pytest.raises(ValueError):
        host.get("https://evil.example.net/x")


def test_excluded_roles_are_not_stored():
    pages = base_pages()
    pages[f"https://{HOST}/job/200"] = posting_page(200, desc="Must be a U.S. citizen. Active TS/SCI clearance required.")
    _, store, summary, _ = run(pages)
    assert summary["excluded"] == 1
    assert not [r for r in store.list_jobs() if r["source_id"].endswith("REQ-200")]


def test_the_feed_build_stores_excluded_roles_too():
    """all_roles (the feed build, 2026-11-25): a citizenship-only role is stored, to be published
    as a general row; it is no longer re-read on every run either."""
    pages = base_pages()
    pages[f"https://{HOST}/job/200"] = posting_page(200, desc="Must be a U.S. citizen. Active TS/SCI clearance required.")
    _, store, summary, _ = run(pages, all_roles=True)
    assert summary["excluded"] == 0
    assert [r for r in store.list_jobs() if r["source_id"].endswith("REQ-200")]


def test_crawl_sites_runs_hosts_in_threads_with_own_connections(tmp_path):
    db = tmp_path / "jobs.db"
    Watchlist(db).close()
    pages = base_pages()
    sites = {HOST: CFG, "jobs2.example.com": {"company": "Two", "job_url": r"^https://jobs2\.example\.com/job/\d+"}}
    pages2 = {k.replace(HOST, "jobs2.example.com"): (v.replace(HOST, "jobs2.example.com") if isinstance(v, str) else v)
              for k, v in pages.items()}
    site = Site({**pages, **pages2})
    out = cs.crawl_sites(db, sites, minutes=1, workers=2, text_fetch=site, sleep=lambda s: None, log=None)
    assert sorted(x["host"] for x in out) == sorted(sites)
    assert sum(x["kept"] for x in out) == 4
    w = Watchlist(db)
    assert len(w.list_jobs()) == 4
    w.close()


def test_site_table_entries_are_well_formed():
    """Every curated site names a company and a job-url pattern on its own host."""
    import re
    for host, cfg in cs.SITES.items():
        assert cfg.get("company") and cfg.get("job_url"), host
        assert host == host.lower() and "/" not in host
        pat = re.compile(cfg["job_url"])
        assert pat.pattern.startswith("^https://"), host
        for sm in cfg.get("sitemaps", []):
            assert sm.startswith(f"https://{host}/") or sm.startswith("https://"), (host, sm)


def test_robots_longest_match_wins_like_search_engines():
    """Eightfold's file: "Disallow: /" then "Allow: /careers". Python's robotparser takes the
    first rule and allows nothing; the web standard (RFC 9309) takes the longest match."""
    r = cs.Robots("User-agent: *\nDisallow: /\nAllow: /careers\nAllow: /api/pcsx\nDisallow: /careers/*/apply$\n"
                  "Sitemap: https://x.example/careers/sitemap_index.xml?domain=x.com\n")
    assert r.can_fetch("https://x.example/careers/job/123-slug?domain=x.com")
    assert r.can_fetch("https://x.example/careers/sitemap.xml?domain=x.com")
    assert not r.can_fetch("https://x.example/careerhub/x")
    assert not r.can_fetch("https://x.example/careers/123/apply")
    assert r.can_fetch("https://x.example/careers/123/apply/thanks")
    assert r.sitemaps == ["https://x.example/careers/sitemap_index.xml?domain=x.com"]


def test_robots_picks_our_group_tie_goes_to_allow_and_empty_file_allows_all():
    r = cs.Robots("User-agent: Googlebot\nDisallow: /g\n\nUser-agent: SponsorJobsBot\nDisallow: /s\nCrawl-delay: 3\n\n"
                  "User-agent: *\nDisallow: /\n")
    assert r.can_fetch("https://h/g") and not r.can_fetch("https://h/s/x") and r.can_fetch("https://h/other")
    assert r.delay == 3.0
    tie = cs.Robots("User-agent: *\nDisallow: /jobs\nAllow: /jobs\n")
    assert tie.can_fetch("https://h/jobs/1")
    assert cs.Robots("").can_fetch("https://h/anything")
    assert cs.Robots("User-agent: *\nDisallow:\n").can_fetch("https://h/anything")


def test_an_unreadable_page_is_skipped_not_fatal():
    pages = base_pages()
    pages[f"https://{HOST}/job/200"] = 404
    site, _, summary, _ = run(pages)
    assert summary["errors"] == 1 and summary["kept"] == 1 and summary["blocked"] == ""
    assert f"https://{HOST}/job/100" in site.calls


def test_country_objects_and_codes_become_readable_locations():
    """Eightfold writes addressCountry as {"@type": "Country", "name": "IN"}; spelled out so the
    US detector never reads IN as Indiana."""
    from sourcing.sponsors import looks_us
    p = cs.extract_jobposting(posting_page(1, city="Bengaluru", region="KA",
                                           extra={"jobLocation": {"@type": "Place", "address": {
                                               "addressLocality": "Bengaluru", "addressRegion": "KA",
                                               "addressCountry": {"@type": "Country", "name": "IN"}}}}))
    job = cs.posting_to_job(HOST, "X", "u", p)
    assert job["location"] == "Bengaluru, KA, India" and not looks_us(job["location"])
    p = cs.extract_jobposting(posting_page(1, extra={"jobLocation": {"@type": "Place", "address": {
        "addressLocality": "Mountain View", "addressRegion": "CA", "addressCountry": {"@type": "Country", "name": "US"}}}}))
    job = cs.posting_to_job(HOST, "X", "u", p)
    assert job["location"] == "Mountain View, CA, US" and looks_us(job["location"])


# ----------------------------------------------------------------------------------------- #
# the site table as a data file, the shared page budget, and rotation between runs
# ----------------------------------------------------------------------------------------- #

def test_shipped_data_file_keeps_the_original_four_and_is_well_formed():
    table = cs.load_sites()
    for host in ("apply.careers.microsoft.com", "careers.qualcomm.com",
                 "www.capitalonecareers.com", "careers.cisco.com"):
        assert host in table
    raw = json.loads(cs.SITES_FILE.read_text())["sites"]
    assert set(raw) == set(table), "every shipped entry passes site_entry_ok"
    for host, cfg in table.items():
        assert cfg.get("platform") and cfg.get("verified"), host


def test_load_sites_drops_malformed_and_off_host_entries(tmp_path):
    f = tmp_path / "sites.json"
    f.write_text(json.dumps({"sites": {
        HOST: CFG,
        "jobs.other.com": {"company": "Other", "job_url": r"^https://evil\.com/job/"},       # off host
        "jobs.third.com": {"company": "Third", "job_url": r"^https://jobs\.third\.com/job/",
                           "sitemaps": ["https://elsewhere.com/sitemap.xml"]},               # sitemap off host
        "jobs.fourth.com": {"job_url": r"^https://jobs\.fourth\.com/job/"},                 # no company
        "Jobs.Upper.com": {"company": "U", "job_url": r"^https://Jobs\.Upper\.com/job/"},     # not lowercase
    }}))
    logs: list[str] = []
    assert cs.load_sites(f, log=logs.append) == {HOST: CFG}
    assert len(logs) == 4


def test_load_sites_falls_back_to_builtin_when_file_missing_or_broken(tmp_path):
    assert set(cs.load_sites(tmp_path / "nope.json")) == set(cs._BUILTIN_SITES)
    bad = tmp_path / "bad.json"
    bad.write_text("{not json")
    assert set(cs.load_sites(bad)) == set(cs._BUILTIN_SITES)
    bad.write_text(json.dumps({"hosts": {}}))
    assert set(cs.load_sites(bad)) == set(cs._BUILTIN_SITES)


def test_page_budget_is_shared_and_thread_safe():
    import threading
    b = cs.PageBudget(100)
    taken: list[bool] = []
    threads = [threading.Thread(target=lambda: taken.extend(b.take() for _ in range(30))) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sum(taken) == 100 and b.left == 0
    assert all(cs.PageBudget(None).take() for _ in range(5))


def test_budget_stops_page_reads_but_still_touches_known_rows():
    pages = base_pages()
    _, store, first, _ = run(pages, budget=cs.PageBudget(1))
    assert first["fetched"] == 1 and first["stopped"] == "budget"
    store._conn.execute("UPDATE sourced_job SET last_seen='2020-01-01 00:00:00'")
    store._conn.commit()
    site, _, again, _ = run(pages, store=store, budget=cs.PageBudget(0))
    assert again["fetched"] == 0 and again["known"] == 1 and again["stopped"] == "budget"
    assert not [u for u in site.calls if "/job/" in u]
    assert store._conn.execute("SELECT MIN(last_seen) FROM sourced_job").fetchone()[0] > "2025"


def _multi_sites(n):
    sites, pages = {}, {}
    for i in range(n):
        h = f"jobs{i}.example.com"
        sites[h] = {"company": f"C{i}", "job_url": rf"^https://jobs{i}\.example\.com/job/\d+"}
        for k, v in base_pages().items():
            pages[k.replace(HOST, h)] = v.replace(HOST, h) if isinstance(v, str) else v
    return sites, pages


def test_rotation_starts_at_the_cursor_and_wraps(tmp_path):
    sites, _ = _multi_sites(4)
    cur = tmp_path / "cursor.json"
    order, start = cs.rotate_sites(sites, cur)
    assert start == 0 and [h for h, _ in order] == sorted(sites)
    cur.write_text(json.dumps({"next": 6}))                 # wraps modulo the table size
    order, start = cs.rotate_sites(sites, cur)
    assert start == 2 and [h for h, _ in order][:2] == ["jobs2.example.com", "jobs3.example.com"]
    cur.write_text("garbage")
    assert cs.rotate_sites(sites, cur)[1] == 0
    assert cs.rotate_sites({}, cur) == ([], 0)


def test_next_cursor_points_at_the_first_unfinished_site():
    order = ["a", "b", "c", "d"]
    done = lambda h, stopped="": {"host": h, "stopped": stopped}           # noqa: E731
    assert cs.next_cursor(order, 0, [done("a"), done("b", "budget"), done("c")]) == 1
    assert cs.next_cursor(order, 2, [done("a"), done("b")]) == (2 + 2) % 4   # c never started
    assert cs.next_cursor(order, 3, [done(h, "max_detail") for h in order]) == 0   # all finished: move on one
    assert cs.next_cursor([], 0, []) == 0


def test_crawl_sites_budget_and_cursor_carry_over_between_runs(tmp_path):
    db = tmp_path / "jobs.db"
    Watchlist(db).close()
    sites, pages = _multi_sites(3)
    cur = tmp_path / "cursor.json"
    site = Site(pages)
    out = cs.crawl_sites(db, sites, minutes=1, workers=1, page_budget=4, cursor_path=cur,
                         text_fetch=site, sleep=lambda s: None)
    assert sum(x["fetched"] for x in out) == 4                   # 3 pages from jobs0, 1 from jobs1
    by = {x["host"]: x for x in out}
    assert by["jobs0.example.com"]["stopped"] == "" and by["jobs1.example.com"]["stopped"] == "budget"
    assert by["jobs2.example.com"]["fetched"] == 0 and by["jobs2.example.com"]["listed"] == 3
    assert json.loads(cur.read_text()) == {"next": 1}
    site2 = Site(pages)
    out2 = cs.crawl_sites(db, sites, minutes=1, workers=1, page_budget=4, cursor_path=cur,
                          text_fetch=site2, sleep=lambda s: None)
    assert out2[0]["host"] == "jobs1.example.com"               # resumes where the budget ran out
    assert site2.calls[0] == "https://jobs1.example.com/robots.txt"
    assert sum(x["fetched"] for x in out2) == 4


def test_every_workday_tenant_a_site_mirrors_is_a_watched_workday_board():
    """A site's "workday" list joins its rows to a Workday tenant's rows (sourcing/dedup.py);
    a misspelled tenant would join nothing, silently. Each one must be a watched board."""
    import csv
    root = Path(__file__).resolve().parents[1] / "seed"
    tenants = set()
    for name in ("watchlist_seed.csv", "watchlist_general.csv"):
        with open(root / name, newline="", encoding="utf-8") as f:
            tenants |= {r["board_id"].split(".", 1)[0].lower() for r in csv.DictReader(f)
                        if r.get("ats") == "workday"}
    mirrored = {(h, t) for h, c in cs.load_sites().items() for t in c.get("workday", [])}
    assert len(mirrored) >= 77
    assert not [(h, t) for h, t in mirrored if t not in tenants]
    assert cs.workday_tenants_for("jobs.cvshealth.com") == ["cvshealth"]
    assert cs.workday_tenants_for("careers.qualcomm.com") == [] and cs.workday_tenants_for("nope") == []
