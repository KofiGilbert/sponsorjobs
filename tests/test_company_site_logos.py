"""The app uses each company's real website for its logo (2026-12-18).

The feed now carries a company -> website map (sourcing/company_sites.py, written by
sourcing/feedfile.write_companies). These pin the app side: the feed client fetches the map only
when it changed and never fails the list for it; /api/logo looks the company's real website up
first (from the row's own `domain`, else the map), then falls back to today's guess; the logo
sources go freehire's logo service (its generic placeholder is a miss), apistemic, then the
DuckDuckGo favicon, which needs no own-site check for a real website; a "no logo" remembered for
a guessed domain never blocks the real website; and the page passes the row's domain on.
No network: every source is a fake, the feed origin a local test server.
"""

from __future__ import annotations

import hashlib
import importlib
import io
import urllib.error
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from sourcing import feedclient
from sourcing.feedclient import COMPANIES_FILE, StaticFeed
from sourcing.feedfile import write_feed
from test_feed_parts import Origin

APP_JS = (Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def _png(ink=(20, 60, 140, 255), size=48) -> bytes:
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(im).rectangle((6, 6, size - 7, size - 7), fill=ink)
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


LOGO = _png()
PLACEHOLDER = _png(ink=(40, 180, 90, 255), size=40)         # stands in for freehire's green plus


def _row(i, company, display=None):
    r = {"source_id": f"greenhouse:x:{i}", "source": "greenhouse", "company": company,
         "title": "Data Analyst", "location": "Chicago, IL",
         "url": f"https://boards.greenhouse.io/x/jobs/{i}", "posted_at": "2026-12-10",
         "first_seen": "2026-12-10 10:00:00", "us": True}
    if display:
        r["display_name"] = display
    return r


# --------------------------------------------------------------------------- the feed client
@pytest.fixture
def origin(tmp_path, monkeypatch):
    monkeypatch.setattr(feedclient, "PART_PAUSE", 0)
    site = tmp_path / "site"
    o = Origin(site)
    o.site = site
    yield o
    o.close()


def test_the_client_fetches_the_map_once_and_reads_it_by_name(tmp_path, origin):
    rows = [_row(1, "Toast, Inc.", "Toast"), _row(2, "Comagine Health")]
    m = write_feed(origin.site, rows, {}, generated_at="2026-12-18T01:00:00+00:00",
                   companies={"toast": "toasttab.com", "comagine health": "comagine.org"})
    sf = StaticFeed(origin.url, tmp_path / "cache", retry_pause=0)
    assert sf.company_domains() == {}                            # nothing yet, no network
    assert sf.refresh(force=True) is True
    assert m["companies"]["url"] in origin.log
    assert (tmp_path / "cache" / COMPANIES_FILE).exists()
    assert sf.company_domain("Toast") == "toasttab.com"
    assert sf.company_domain("The Comagine Health LLC") == "comagine.org"   # same words
    assert sf.company_domain("Unknown Co") == ""
    assert sf.company_domain("", "Toast, Inc.") == "toasttab.com"          # the legal name too
    # an unchanged map is not fetched again, also after a restart
    origin.log.clear()
    sf2 = StaticFeed(origin.url, tmp_path / "cache", retry_pause=0)
    sf2.refresh(force=True)
    assert m["companies"]["url"] not in origin.log
    assert sf2.company_domain("Toast") == "toasttab.com"


def test_a_new_map_replaces_the_old(tmp_path, origin):
    rows = [_row(1, "Toast")]
    write_feed(origin.site, rows, {}, companies={"toast": "toasttab.com"})
    sf = StaticFeed(origin.url, tmp_path / "cache", retry_pause=0)
    sf.refresh(force=True)
    write_feed(origin.site, rows + [_row(2, "Millwood")], {},
               companies={"toast": "toasttab.com", "millwood": "millwoodinc.com"})
    sf.refresh(force=True)
    assert sf.company_domain("Millwood") == "millwoodinc.com"


def test_a_broken_map_never_fails_the_list(tmp_path, origin):
    rows = [_row(1, "Toast")]
    m = write_feed(origin.site, rows, {}, companies={"toast": "toasttab.com"})
    origin.corrupt[m["companies"]["url"]] = 5                    # fails its sha256 every time
    sf = StaticFeed(origin.url, tmp_path / "cache", retry_pause=0)
    assert sf.refresh(force=True) is True
    assert [r["company"] for r in sf.jobs()[0]] == ["Toast"]
    assert sf.company_domains() == {}
    assert not (tmp_path / "cache" / COMPANIES_FILE).exists()
    (origin.site / m["companies"]["url"]).unlink()               # and a 404
    assert sf._sync_companies(m["companies"]) is False


# ---------------------------------------------------------------------------------- the app
@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    yield mod
    for f in (mod._LEARN_FILE, mod._PREFS_PATH):
        f.unlink(missing_ok=True)


class _Resp:
    def __init__(self, body, url=""):
        self.body, self._url = body, url

    def read(self, n=-1):
        return self.body

    def geturl(self):
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _nf(url):
    return urllib.error.HTTPError(url, 404, "nf", {}, None)


def _sources(monkeypatch, *, fh=None, apistemic=None, ddg=None, calls=None, own_site=None):
    """Fake logo sources: each serves its bytes, or 404s when None. A made-up probe domain on
    logo.freehire.me gets PLACEHOLDER. Every URL is logged in `calls`."""
    import urllib.request

    def urlopen(req, timeout=None):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if calls is not None:
            calls.append(url)
        if url.startswith("https://logo.freehire.me/"):
            if "zqxjnosuchcompany" in url:
                return _Resp(PLACEHOLDER)
            if fh is None:
                raise _nf(url)
            return _Resp(fh(url) if callable(fh) else fh)
        if "apistemic" in url:
            if apistemic is None:
                raise _nf(url)
            return _Resp(apistemic)
        if "duckduckgo" in url:
            if ddg is None:
                raise _nf(url)
            return _Resp(ddg)
        if own_site is not None and url.endswith("/") and url.startswith("https://"):
            return own_site(url)
        raise AssertionError(f"unexpected request {url}")
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr("sourcing.netguard.open_public", urlopen)


def test_a_real_website_is_asked_first_and_counts_as_trusted(A, monkeypatch):
    calls: list = []
    _sources(monkeypatch, ddg=LOGO, calls=calls)                 # only DuckDuckGo has it
    # No own-site probe is made for the real website (it would raise "unexpected request").
    r = A.app.test_client().get("/api/logo?v=4&company=Toast&domain=toasttab.com")
    assert r.status_code == 200 and r.data == LOGO
    assert calls[0] == "https://logo.freehire.me/toasttab.com"
    assert calls[1].startswith("https://logos-api.apistemic.com/domain:toasttab.com")
    assert calls[2] == "https://icons.duckduckgo.com/ip3/toasttab.com.ico"
    assert A._logo_known("site:toasttab.com")[0] == LOGO


def test_freehire_logo_wins_when_it_has_one(A, monkeypatch):
    calls: list = []
    _sources(monkeypatch, fh=LOGO, apistemic=b"x" * 5000, calls=calls)
    r = A.app.test_client().get("/api/logo?company=Toast&domain=toasttab.com")
    assert r.status_code == 200 and r.data == LOGO and r.mimetype == "image/webp"
    assert len([u for u in calls if "zqxjnosuchcompany" not in u]) == 1


def test_freehires_placeholder_is_a_miss(A, monkeypatch):
    _sources(monkeypatch, fh=PLACEHOLDER)                       # the same art as its made-up domain
    r = A.app.test_client().get("/api/logo?company=Nowhere&domain=nowhere-co.com")
    assert r.status_code == 404
    assert A._logo_disk_get("site:nowhere-co.com") == (None, None)


def test_a_known_placeholder_is_a_miss_without_asking(A, monkeypatch):
    calls: list = []
    known = b"RIFF-known-placeholder" * 10
    monkeypatch.setattr(A, "_FH_PLACEHOLDERS", frozenset({hashlib.md5(known).hexdigest()}))
    _sources(monkeypatch, fh=known, calls=calls)
    assert A._fetch_logo("nowhere-co.com", trusted=True) == (None, None)
    assert not [u for u in calls if "zqxjnosuchcompany" in u]


def test_the_placeholder_probe_is_asked_once_per_tld(A, monkeypatch):
    calls: list = []
    _sources(monkeypatch, fh=LOGO, calls=calls)
    for d in ("a-co.com", "b-co.com", "c-co.org"):
        assert A._fetch_logo(d, trusted=True) == (LOGO, "image/webp")
    probes = [u for u in calls if "zqxjnosuchcompany" in u]
    assert len(probes) == 2 and probes[0].endswith(".com") and probes[1].endswith(".org")
    A._FH_PROBED.clear()                                        # a restart: read from disk
    A._fetch_logo("d-co.com", trusted=True)
    assert len([u for u in calls if "zqxjnosuchcompany" in u]) == 2


def test_a_guess_still_needs_its_own_site_for_the_favicon(A, monkeypatch):
    asked: list = []

    def own_site(url):
        asked.append(url)
        return _Resp(b"<title>x</title>", "https://umbrella.cisco.com/")   # redirects away
    _sources(monkeypatch, ddg=LOGO, own_site=own_site)
    assert A._fetch_logo("umbrella.com") == (None, None)          # guessed: checked, refused
    assert asked == ["https://umbrella.com/"]
    assert A._fetch_logo("umbrella.com", trusted=True) == (LOGO, "image/x-icon")


def test_a_guessed_domain_never_asks_freehires_logo_service(A, monkeypatch):
    """For a made-up hyphenated name it answered with another brand's logo (qq-x.com -> Tencent QQ,
    2026-12-18), so only a company's real website goes there."""
    calls: list = []
    _sources(monkeypatch, fh=LOGO, apistemic=None, ddg=None, calls=calls,
             own_site=lambda url: _Resp(b"<title>x</title>", url))
    assert A._fetch_logo("toast.com") == (None, None)
    assert not [u for u in calls if "freehire" in u]
    r = A.app.test_client().get("/api/logo?company=Toast")
    assert r.status_code == 404 and not [u for u in calls if "freehire" in u]


def test_the_feed_map_supplies_the_website_by_name(A, monkeypatch):
    seen = []

    class _Feed:
        def company_domain(self, *names):
            return {"toast": "toasttab.com"}.get(names[0].lower(), "")
    monkeypatch.setattr(A, "_feed_base_url", lambda: "https://feed.example")
    monkeypatch.setattr(A, "_static_feed", lambda: _Feed())
    monkeypatch.setattr(A, "_fetch_logo", lambda d, trusted=False: (seen.append((d, trusted)), (None, None))[1])
    c = A.app.test_client()
    c.get("/api/logo?company=Toast")                             # from the map
    c.get("/api/logo?company=Initech&host=boards.greenhouse.io")  # not in it: the guess
    c.get("/api/logo?company=Initech&domain=initech.io")         # the row's own domain wins
    c.get("/api/logo?company=Initech&domain=bad/../x")           # not a domain: ignored
    assert seen == [("toasttab.com", True), ("initech.com", False), ("initech.io", True)]


def test_an_old_miss_for_the_guess_never_blocks_the_real_website(A, monkeypatch):
    A._logo_disk_put("toast.com", (None, None))                  # the guess: no logo, remembered
    _sources(monkeypatch, fh=LOGO)
    c = A.app.test_client()
    assert c.get("/api/logo?company=Toast").status_code == 404   # the guess (no map, no domain)
    r = c.get("/api/logo?company=Toast&domain=toasttab.com")
    assert r.status_code == 200 and r.data == LOGO
    assert A._logo_disk_get("toast.com") == (None, None)


def test_home_judges_a_row_by_the_same_key_the_page_asks_for(A, monkeypatch):
    A._logo_disk_put("site:toasttab.com", (LOGO, "image/png"))
    A._logo_disk_put("toast.com", (None, None))
    row = {"company": "Toast", "url": "https://boards.greenhouse.io/toast/jobs/1"}
    assert A._logo_known_missing(row)                             # no website: the guess's miss
    assert not A._logo_known_missing({**row, "domain": "toasttab.com"})
    assert A._logo_domain_of({**row, "domain": "toasttab.com"}) == "site:toasttab.com"


def test_the_cache_moved_to_v5_and_the_old_one_is_removed(A, monkeypatch):
    old = A._LOGO_DIR.parent / "v4"
    old.mkdir(parents=True, exist_ok=True)
    (old / "x.miss").write_bytes(b"")
    assert A._LOGO_DIR.name == "v5"
    A._logo_drop_old_dirs()
    assert not old.exists()


# ------------------------------------------------------------------------------------ the page
def test_the_page_passes_the_rows_domain():
    body = APP_JS.split("function logoSrc(", 1)[1].split("\n  }\n", 1)[0]
    assert "j.domain" in body and "&domain=${encodeURIComponent(site)}" in body
    assert "/api/logo?v=4&company=" in body
