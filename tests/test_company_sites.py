"""Each feed company's real website, looked up once by the feed build (2026-12-18).

The app guessed a company's website from its name ("Toast" -> toast.com) and most guesses had no
logo behind them (23 of 100 real board companies showed a picture). The feed build now asks
freehire's public company search once per company, most jobs first, keeps the answer in the
crawl state, and publishes a small company -> domain map beside the list. These pin: the order,
the exact-name match, the per-run cap, the cache and its re-check ages, the stops on errors and
429s, that it never raises, and the published file. No network: freehire is a fake.
"""

from __future__ import annotations

import gzip
import json

import pytest

from sourcing import company_sites as cs
from sourcing.employer_domain import clean_domain, company_key, site_domain
from sourcing.feedfile import JOBS_FILE, MANIFEST_FILE, PREVIEW_FILE, loads_maybe_gz, write_feed

DAY = 86400.0


def _row(i, company, display=None, sponsor=True):
    r = {"source_id": f"greenhouse:{company.lower()}:{i}", "source": "greenhouse",
         "company": company, "title": "Data Analyst", "location": "Chicago, IL",
         "url": f"https://boards.greenhouse.io/x/jobs/{i}", "posted_at": "2026-12-10",
         "first_seen": "2026-12-10 10:00:00", "us": True, "sponsor_relevant": sponsor}
    if display:
        r["display_name"] = display
    return r


def _rows():
    # Toast 3 jobs, Comagine 2, Millwood 1: the order lookups go in.
    return ([_row(i, "Toast, Inc.", "Toast") for i in range(3)]
            + [_row(10 + i, "Comagine Health") for i in range(2)]
            + [_row(20, "Millwood")])


class FakeFreehire:
    """freehire's /companies?q= search: answers from `sites` ({name: website or None}); every
    asked name is logged. `script` overrides the status for the next requests."""

    def __init__(self, sites=None, script=None):
        self.sites = sites or {}
        self.asked: list[str] = []
        self.script = list(script or [])

    def __call__(self, url):
        from urllib.parse import parse_qs, urlsplit
        q = parse_qs(urlsplit(url).query)
        assert url.startswith("https://freehire.me/api/v1/companies?")
        assert q["limit"] == ["5"]
        name = q["q"][0]
        self.asked.append(name)
        if self.script:
            step = self.script.pop(0)
            if isinstance(step, Exception):
                raise step
            if step != 200:
                return step, {"Retry-After": "1"}, None
        data = [{"slug": "other", "name": name + " Holdings Group", "website": "https://wrong.com"}]
        if name in self.sites:
            data.append({"slug": "x", "name": name, "website": self.sites[name]})
        return 200, {}, {"data": data, "meta": {}}


def _resolve(rows, tmp_path, http, **kw):
    kw.setdefault("per_run", 100)
    kw.setdefault("minutes", 5)
    clock = [0.0]

    def sleep(s):
        clock[0] += s
    return cs.resolve(rows, tmp_path, http=http, sleep=sleep, clock=lambda: clock[0],
                      log=lambda *a: None, **kw)


# ------------------------------------------------------------------------- names and websites
def test_names_and_websites_read_the_same_way_as_the_app():
    assert company_key("Toast, Inc.") == company_key("toast") == "toast"
    assert company_key("The Comagine Health LLC") == "comagine health"
    assert site_domain("https://www.comagine.org/about") == "comagine.org"
    assert site_domain("cnginc.com") == "cnginc.com"
    assert site_domain("https://careers.bbc.co.uk") == "bbc.co.uk"
    # a profile page or a job board is not the company's own site...
    assert site_domain("https://www.linkedin.com/company/acme", "Acme") == ""
    assert site_domain("https://boards.greenhouse.io/acme", "Acme") == ""
    assert site_domain("https://sites.google.com/view/acme", "Acme") == ""
    # ...unless it IS the company
    assert site_domain("https://www.linkedin.com", "LinkedIn Corporation") == "linkedin.com"
    assert site_domain("not a url at all", "Acme") == ""
    assert site_domain("", "Acme") == ""


def test_only_plain_domains_get_through():
    assert clean_domain("Acme.COM") == "acme.com"
    for bad in ("acme.com/x", "https://acme.com", "acme", "1.2.3.4", "a b.com", "acme.com:80",
                "../etc", "", None, "-acme.com"):
        assert clean_domain(bad) == ""


def test_companies_go_most_jobs_first_with_their_legal_name_second():
    groups = cs.company_groups(_rows())
    assert [g["keys"] for g in groups] == [["toast"], ["comagine health"], ["millwood"]]
    assert [g["jobs"] for g in groups] == [3, 2, 1]
    g = cs.company_groups([_row(1, "Amazon.com Services LLC", "Amazon")])[0]
    assert g["keys"] == ["amazon", "amazon services"]
    assert g["names"] == {"amazon": "Amazon", "amazon services": "Amazon.com Services LLC"}


# ------------------------------------------------------------------------------- the lookups
def test_only_an_exact_name_match_gives_a_website(tmp_path):
    fh = FakeFreehire({"Toast": "https://pos.toasttab.com", "Comagine Health": "comagine.org"})
    domains, stats = _resolve(_rows(), tmp_path, fh)
    assert fh.asked == ["Toast", "Comagine Health", "Millwood"]       # most jobs first
    assert domains == {"toast": "toasttab.com", "comagine health": "comagine.org"}
    assert stats["found"] == 2 and stats["none"] == 1                  # "Millwood Holdings Group" is not Millwood
    assert stats["jobs_with_site"] == 5 and stats["jobs"] == 6


def test_the_per_run_cap_and_the_next_run_carries_on(tmp_path):
    fh = FakeFreehire({"Toast": "toasttab.com", "Millwood": "millwoodinc.com"})
    domains, stats = _resolve(_rows(), tmp_path, fh, per_run=2)
    assert fh.asked == ["Toast", "Comagine Health"] and stats["stopped"] == "per-run cap"
    assert domains == {"toast": "toasttab.com"}
    fh.asked.clear()
    domains, _ = _resolve(_rows(), tmp_path, fh, per_run=2)
    assert fh.asked == ["Millwood"]                                     # asked once, never again
    assert domains == {"toast": "toasttab.com", "millwood": "millwoodinc.com"}


def test_no_lookups_at_all_still_publishes_what_is_known(tmp_path):
    fh = FakeFreehire({"Toast": "toasttab.com"})
    _resolve(_rows(), tmp_path, fh)
    fh.asked.clear()
    domains, stats = _resolve(_rows(), tmp_path, fh, per_run=0)
    assert fh.asked == [] and domains == {"toast": "toasttab.com"}


def test_a_none_is_asked_again_after_30_days_a_website_after_180(tmp_path):
    fh = FakeFreehire({"Toast": "toasttab.com"})
    now = 1_800_000_000.0
    _resolve(_rows(), tmp_path, fh, now=now)
    fh.asked.clear()
    _resolve(_rows(), tmp_path, fh, now=now + 29 * DAY)
    assert fh.asked == []
    _resolve(_rows(), tmp_path, fh, now=now + 31 * DAY)
    assert fh.asked == ["Comagine Health", "Millwood"]                # the two "none" answers
    fh.asked.clear()
    _resolve(_rows(), tmp_path, fh, now=now + 181 * DAY)
    assert fh.asked == ["Toast", "Comagine Health", "Millwood"]


def test_the_legal_name_is_tried_when_the_shown_name_has_no_website(tmp_path):
    rows = [_row(1, "Amazon.com Services LLC", "Amazon")]
    fh = FakeFreehire({"Amazon.com Services LLC": "amazon.com"})
    domains, _ = _resolve(rows, tmp_path, fh)
    assert fh.asked == ["Amazon", "Amazon.com Services LLC"]
    assert domains == {"amazon": "amazon.com", "amazon services": "amazon.com"}


def test_failures_are_not_written_down_and_three_in_a_row_stop_the_step(tmp_path):
    fh = FakeFreehire({"Toast": "toasttab.com"}, script=[500, OSError("reset"), 503])
    domains, stats = _resolve(_rows(), tmp_path, fh)
    assert len(fh.asked) == 3 and stats["stopped"].startswith("3 failures in a row")
    assert domains == {} and cs.load_cache(tmp_path) == {}
    domains, _ = _resolve(_rows(), tmp_path, fh)                      # the next run asks again
    assert domains == {"toast": "toasttab.com"}


def test_a_429_is_waited_out_once_and_a_second_stops(tmp_path):
    fh = FakeFreehire({"Toast": "toasttab.com"}, script=[429])
    domains, stats = _resolve(_rows(), tmp_path, fh)
    assert fh.asked[:2] == ["Toast", "Toast"] and domains == {"toast": "toasttab.com"}
    fh = FakeFreehire({}, script=[429, 429])
    _, stats = _resolve(_rows(), tmp_path / "b", fh)
    assert stats["stopped"] == "rate limited twice" and len(fh.asked) == 2


def test_an_ignored_query_stops_rather_than_match_the_catalogue(tmp_path):
    def http(url):
        return 200, {}, {"data": [{"name": "Toast", "website": "evil.com"}],
                         "meta": {"ignored_params": ["q"]}}
    domains, stats = _resolve(_rows(), tmp_path, http)
    assert domains == {} and "ignored" in stats["stopped"]


def test_requests_are_spaced_and_the_time_cap_holds(tmp_path):
    starts: list[float] = []
    clock = [0.0]

    def http(url):
        starts.append(clock[0])
        clock[0] += 0.1                                   # each answer takes 0.1 s
        return 200, {}, {"data": [], "meta": {}}

    def sleep(s):
        clock[0] += s
    rows = [_row(i, f"Company{i}") for i in range(50)]
    _, stats = cs.resolve(rows, tmp_path, per_run=50, minutes=0.1, http=http, sleep=sleep,
                          clock=lambda: clock[0], log=lambda *a: None)
    gaps = [b - a for a, b in zip(starts, starts[1:])]
    assert gaps and min(gaps) >= cs.INTERVAL - 1e-9                    # 2 a second at most
    assert stats["stopped"] == "time cap" and len(starts) < 50


def test_it_never_raises(tmp_path):
    (tmp_path / cs.CACHE_FILE).write_bytes(b"not gzip")               # a damaged cache
    def http(url):
        raise RuntimeError("boom")
    domains, stats = _resolve(_rows(), tmp_path, http)
    assert domains == {}
    domains, stats = cs.resolve(None, tmp_path, log=lambda *a: None)    # nonsense in
    assert domains == {} and stats["stopped"].startswith("failed")


def test_the_build_step_never_stops_the_feed(tmp_path, monkeypatch):
    import scripts.build_feed as bf

    def boom(*a, **k):
        raise RuntimeError("down")
    monkeypatch.setattr(cs, "resolve", boom)
    assert bf.company_sites_step(_rows(), tmp_path, log=lambda *a: None) == {}


def test_forgotten_companies_leave_the_cache(tmp_path):
    fh = FakeFreehire({"Toast": "toasttab.com"})
    now = 1_800_000_000.0
    _resolve(_rows(), tmp_path, fh, now=now)
    _resolve(_rows()[:3], tmp_path, fh, now=now + 181 * DAY)          # Comagine, Millwood gone
    assert set(cs.load_cache(tmp_path)) == {"toast"}


def test_the_cache_is_one_gzip_file_in_the_data_dir(tmp_path):
    _resolve(_rows(), tmp_path, FakeFreehire({"Toast": "toasttab.com"}), now=5.0)
    data = json.loads(gzip.decompress((tmp_path / "company_sites.json.gz").read_bytes()))
    assert data["sites"]["toast"] == {"d": "toasttab.com", "at": 5.0}
    assert data["sites"]["millwood"] == {"d": "", "at": 5.0}


def test_the_workflow_sets_the_cap_on_the_merge_and_the_code_default_asks_nothing():
    from pathlib import Path
    wf = (Path(__file__).resolve().parents[1] / ".github" / "workflows" / "feed.yml").read_text()
    assert "COMPANY_SITES_PER_RUN: ${{ vars.COMPANY_SITES_PER_RUN || 600 }}" in wf
    assert cs.per_run_cap({}) == 0 and cs.per_run_cap({"COMPANY_SITES_PER_RUN": "x"}) == 0
    assert cs.per_run_cap({"COMPANY_SITES_PER_RUN": "600"}) == 600


class _R:
    status = 200
    headers: dict = {}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, *a):
        return b'{"data": []}'


@pytest.fixture
def keyless_after():
    from sourcing import ats
    yield ats
    ats.disable_freehire_key()


def test_the_lookup_carries_the_paid_key_as_the_other_freehire_calls_do(monkeypatch, keyless_after):
    ats = keyless_after
    seen: list = []

    def urlopen(req, timeout=None):
        seen.append(dict(req.header_items()))
        return _R()
    import urllib.request
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    url = "https://freehire.me/api/v1/companies?q=x&limit=5"
    assert ats.enable_freehire_key({"FREEHIRE_API_KEY": "test-key-123"})
    assert cs.http_get(url)[0] == 200
    assert seen[-1]["Authorization"] == ats.freehire_auth_headers(url)["Authorization"]
    assert seen[-1]["Authorization"] == "Bearer test-key-123"
    assert "test-key-123" not in url and "User-agent" in seen[-1]


def test_without_the_key_the_build_asks_nothing_and_publishes_what_is_saved(
        tmp_path, monkeypatch, keyless_after):
    ats = keyless_after
    _resolve(_rows(), tmp_path, FakeFreehire({"Toast": "toasttab.com"}))   # saved earlier
    ats.disable_freehire_key()
    import urllib.request

    def urlopen(*a, **k):
        raise AssertionError("asked freehire without the key")
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    logs: list = []
    domains, stats = cs.resolve(_rows(), tmp_path, per_run=600, minutes=5, now=1e12,
                                log=lambda *a: logs.append(" ".join(map(str, a))))
    assert domains == {"toast": "toasttab.com"} and stats["asked"] == 0
    assert stats["stopped"] == "no API key"
    assert any("no freehire API key in use" in line for line in logs)


def test_with_the_key_the_build_asks(tmp_path, monkeypatch, keyless_after):
    ats = keyless_after
    ats.enable_freehire_key({"FREEHIRE_API_KEY": "test-key-123"})
    fh = FakeFreehire({"Toast": "toasttab.com"})
    monkeypatch.setattr(cs, "http_get", fh)
    calls = []
    real = cs._Asker.ask

    def ask(self, name):
        calls.append(name)
        return real(self, name)
    monkeypatch.setattr(cs._Asker, "ask", ask)
    domains, stats = cs.resolve(_rows(), tmp_path, per_run=600, minutes=5, sleep=lambda s: None,
                                log=lambda *a: None)
    assert calls == ["Toast", "Comagine Health", "Millwood"]
    assert domains == {"toast": "toasttab.com"}


def test_the_key_is_never_logged(tmp_path, monkeypatch, capsys, keyless_after):
    ats = keyless_after
    ats.enable_freehire_key({"FREEHIRE_API_KEY": "test-key-123"})
    monkeypatch.setattr(cs, "http_get", FakeFreehire({}, script=[500, 500, 500]))
    cs.resolve(_rows(), tmp_path, per_run=600, minutes=5, sleep=lambda s: None)
    assert "test-key-123" not in capsys.readouterr().out


def test_the_merge_job_gets_the_key_from_the_secret_and_the_app_never_reads_it():
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    wf = (root / ".github" / "workflows" / "feed.yml").read_text()
    merge = wf.split("- name: Merge the shards and build the feed", 1)[1].split("- name:", 1)[0]
    assert "FREEHIRE_API_KEY: ${{ secrets.FREEHIRE_API_KEY }}" in merge
    runtime = sorted((root / "ui").rglob("*.py")) + sorted((root / "ui").rglob("*.js")) \
        + [root / "sourcing" / "feedclient.py", root / "sourcing" / "employer_domain.py"]
    for f in runtime:
        text = f.read_text(encoding="utf-8", errors="ignore")
        assert "FREEHIRE_API_KEY" not in text and "enable_freehire_key" not in text, f
        assert "company_sites import" not in text and "import company_sites" not in text, f


# --------------------------------------------------------------------------- the published map
def test_the_map_is_published_beside_the_list_without_touching_the_rows(tmp_path):
    rows = _rows()
    plain = write_feed(tmp_path / "a", rows, {}, generated_at="2026-12-18T00:00:00+00:00")
    m = write_feed(tmp_path / "b", rows, {}, generated_at="2026-12-18T00:00:00+00:00",
                   companies={"toast": "toasttab.com", "comagine health": "comagine.org"})
    block = m["companies"]
    assert block["url"].startswith("parts/c-") and block["count"] == 2 and block["format"] == 1
    data = loads_maybe_gz((tmp_path / "b" / block["url"]).read_bytes())
    assert data == {"format": 1, "domains": {"comagine health": "comagine.org", "toast": "toasttab.com"}}
    # the list's rows and parts are byte for byte the same as without the map
    assert (tmp_path / "a" / JOBS_FILE).read_bytes() == (tmp_path / "b" / JOBS_FILE).read_bytes()
    assert plain["stable"]["files"] == m["stable"]["files"]
    assert "companies" not in plain
    # the preview (read without the map) carries each row's own domain
    preview = loads_maybe_gz((tmp_path / "b" / PREVIEW_FILE).read_bytes())["jobs"]
    assert {r["company"]: r.get("domain") for r in preview} == {
        "Toast, Inc.": "toasttab.com", "Comagine Health": "comagine.org", "Millwood": None}
    man = json.loads((tmp_path / "b" / MANIFEST_FILE).read_text())
    assert man["companies"] == block


def test_the_uploader_sends_and_keeps_the_map(tmp_path):
    from scripts.upload_feed import _manifest_parts, object_headers
    m = write_feed(tmp_path, _rows(), {}, companies={"toast": "toasttab.com"})
    parts = _manifest_parts((tmp_path / MANIFEST_FILE).read_bytes())
    assert m["companies"]["url"] in parts                                # uploaded, kept from pruning
    assert object_headers(m["companies"]["url"])["CacheControl"].endswith("immutable")


def test_the_broker_serves_it_on_the_locked_route():
    from pathlib import Path
    ts = (Path(__file__).resolve().parents[1] / "worker" / "src" / "feed.ts").read_text()
    import re
    pat = re.search(r"export const FEED_FILE = /(.+)/;", ts).group(1)
    assert re.match(pat, "parts/c-0123456789abcdef0123.json.gz")


@pytest.mark.parametrize("companies", [None, {}])
def test_no_map_no_block(tmp_path, companies):
    m = write_feed(tmp_path, _rows(), {}, companies=companies)
    assert "companies" not in m


def test_shared_job_hosts_load_from_the_seed_file():
    """The job-board list is a packaged data file (seed/), so sourcing/ holds no board names
    (tests/test_sourcing.py's RED-lane guard) and a job board is still never a company's site."""
    from sourcing.employer_domain import SHARED_JOB_HOSTS
    for host in ("myworkdayjobs.com", "greenhouse.io", "linkedin.com", "indeed.com", "glassdoor.com"):
        assert host in SHARED_JOB_HOSTS
    assert not any(h.startswith("#") for h in SHARED_JOB_HOSTS)
