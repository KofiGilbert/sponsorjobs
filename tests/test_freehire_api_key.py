"""The freehire API plan key: sent by the FEED BUILD only, in the documented way
(`Authorization: Bearer <key>`, https://freehire.me/docs/api "API plans"), to freehire.me only,
never logged; keyless when unset; and never switched on by anything a user's machine runs."""
from __future__ import annotations

import io
import json
import re
import urllib.request
from pathlib import Path

import pytest

from sourcing import ats
from sourcing import freehire_sponsors as fs

ROOT = Path(__file__).resolve().parents[1]
KEY = "fhk_test_0123456789abcdef"


@pytest.fixture(autouse=True)
def _keyless_after():
    ats.disable_freehire_key()
    yield
    ats.disable_freehire_key()


class _Resp(io.BytesIO):
    status = 200
    headers = {}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture
def sent(monkeypatch):
    """Every urllib Request the code under test opens (nothing leaves the machine)."""
    reqs: list[urllib.request.Request] = []

    def fake_urlopen(req, timeout=None):
        reqs.append(req)
        return _Resp(json.dumps({"data": [], "meta": {}}).encode())

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    return reqs


def _auth(req):
    return {k.lower(): v for k, v in req.header_items()}.get("authorization")


def test_header_sent_to_freehire_when_the_key_is_on(sent):
    assert ats.enable_freehire_key({"FREEHIRE_API_KEY": KEY}) and ats.freehire_keyed()
    ats.fetch_json("https://freehire.me/api/v1/agent/jobs/search?q=x")
    fs.http_get("https://freehire.me/api/v1/companies?q=acme")
    assert [_auth(r) for r in sent] == [f"Bearer {KEY}", f"Bearer {KEY}"]
    assert all(KEY not in r.full_url for r in sent)               # never in the URL


def test_no_header_when_unset_or_blank(sent):
    for env in ({}, {"FREEHIRE_API_KEY": ""}, {"FREEHIRE_API_KEY": "   "}):
        assert not ats.enable_freehire_key(env)
        ats.fetch_json("https://freehire.me/api/v1/agent/jobs/search?q=x")
        fs.http_get("https://freehire.me/api/v1/companies?q=acme")
    assert sent and all(_auth(r) is None for r in sent)


@pytest.mark.parametrize("url", [
    "https://boards-api.greenhouse.io/v1/boards/acme/jobs",
    "http://freehire.me/api/v1/jobs/search",                     # not https
    "https://freehire.me.evil.example/api/v1/jobs/search",
    "https://api.freehire.me.example/x",
])
def test_key_never_goes_to_another_host(sent, url):
    ats.enable_freehire_key({"FREEHIRE_API_KEY": KEY})
    ats.fetch_json(url)
    assert _auth(sent[-1]) is None


def test_the_key_comes_from_the_process_env_only(monkeypatch, tmp_path):
    """Not from config/credentials.env (the desktop app's own file): _cred is not consulted."""
    monkeypatch.delenv("FREEHIRE_API_KEY", raising=False)
    monkeypatch.setattr(ats, "_cred", lambda name: KEY)
    assert not ats.enable_freehire_key()
    monkeypatch.setenv("FREEHIRE_API_KEY", KEY)
    assert ats.enable_freehire_key()


def test_keyed_bulk_joins_employer_links_and_keyless_bulk_is_unchanged():
    long_jd = "Full description of the role. " * 20
    agent = {"data": [{"public_slug": "a", "company": "Acme", "title": "Engineer",
                       "location": "Austin, TX", "url": "", "description": long_jd},
                      {"public_slug": "b", "company": "Acme", "title": "Analyst",
                       "location": "Austin, TX", "url": "", "description": long_jd}]}
    data = {"data": [{"public_slug": "a", "url": "https://careers.acme.com/jobs/a",
                      "description": long_jd[:40]}]}
    urls: list[str] = []

    def fetch(u, **k):
        urls.append(u)
        return data if "/data/jobs/search" in u else agent

    assert ats.freehire_bulk(fetch=fetch, cap=100) == []          # keyless: no links, as today
    assert len(urls) == 1 and "/agent/jobs/search" in urls[0]

    urls.clear()
    ats.enable_freehire_key({"FREEHIRE_API_KEY": KEY})
    rows = ats.freehire_bulk(fetch=fetch, cap=100, sleep=lambda s: None)
    assert [(r["source_id"], r["url"]) for r in rows] == [("freehire::a", "https://careers.acme.com/jobs/a")]
    assert rows[0]["jd_text"].startswith("Full description of the role.") and len(rows[0]["jd_text"]) > 200
    assert [u.split("?")[0] for u in urls] == ["https://freehire.me/api/v1/agent/jobs/search",
                                               ats.FREEHIRE_DATA_SEARCH]
    q = dict(re.findall(r"([a-z_]+)=([^&]*)", urls[1].split("?", 1)[1]))
    assert q["countries"] == "US" and q["limit"] == "100" and q["offset"] == "0"
    assert not {"include_description", "description_format", "semantic_ratio"} & set(q)
    assert all(KEY not in u for u in urls)


def test_key_never_appears_in_logged_output(monkeypatch, capsys, tmp_path):
    """The build logs only whether the key is on; the pass logs failures and 429s without it."""
    import scripts.build_feed as bf
    monkeypatch.setenv("FREEHIRE_API_KEY", KEY)
    monkeypatch.setattr(bf, "build", lambda *a, **k: None)
    bf.main(["--data", str(tmp_path / "d"), "--out", str(tmp_path / "o")])
    out = capsys.readouterr()
    assert "[build_feed] freehire: API plan key" in out.out
    assert KEY not in out.out + out.err

    lines: list[str] = []
    replies = iter([(429, {"Retry-After": "1"}, None), (200, {}, {"data": []}),
                    (503, {}, None), (0, {}, None)])

    def http(url):
        r = next(replies, (200, {}, {"data": []}))
        if r[0] == 0:
            raise OSError("connection reset")
        return r

    c = fs.Client(10, http=http, sleep=lambda s: None, log=lambda *a: lines.append(" ".join(map(str, a))))
    for _ in range(4):
        c.get("/agent/jobs/search", [("company_slug", "a"), ("offset", "0")])
    assert lines and not any(KEY in ln for ln in lines)


# -- nothing a user's machine runs ever switches the key on ------------------------------- #

RUNTIME = ["ui", "extension", "shell-electron", "backend", "sourcing/feedclient.py",
           "sourcing/service.py", "sourcing/scheduler.py", "sourcing/watchlist.py"]


def _files(rel):
    p = ROOT / rel
    if p.is_file():
        return [p]
    return [f for f in p.rglob("*") if f.is_file() and "node_modules" not in f.parts
            and f.suffix in (".py", ".js", ".mjs", ".cjs", ".ts", ".html", ".json", ".sh")]


def test_runtime_code_never_reads_the_key():
    hits = [str(f.relative_to(ROOT)) for rel in RUNTIME for f in _files(rel)
            if re.search(r"FREEHIRE_API_KEY|enable_freehire_key|FREEHIRE_KEY_ENV",
                         f.read_text(encoding="utf-8", errors="ignore"))]
    assert hits == []


def test_only_the_feed_build_switches_the_key_on():
    callers = sorted(str(f.relative_to(ROOT)) for f in ROOT.rglob("*.py")
                     if "tests" not in f.relative_to(ROOT).parts
                     and not any(part.startswith(".") or part == "node_modules"
                                 for part in f.relative_to(ROOT).parts)
                     and "enable_freehire_key(" in f.read_text(encoding="utf-8", errors="ignore"))
    assert callers == ["scripts/build_feed.py", "sourcing/ats.py"]   # the call, and the definition


def test_app_freehire_reads_stay_keyless_even_with_the_variable_set(sent, monkeypatch):
    """The desktop app's own freehire calls (live search, full-text lookup) send no key even if a
    variable of that name were set on the machine: only the feed build turns it on."""
    monkeypatch.setenv("FREEHIRE_API_KEY", KEY)
    import sourcing.feedclient  # noqa: F401 - the app's feed client imports cleanly, key stays off
    ats.freehire_jobs("data engineer")
    ats.freehire_fulltext("Data Engineer", "Acme")
    assert not ats.freehire_keyed()
    assert sent and all(_auth(r) is None for r in sent)


def test_keyed_sponsor_pass_covers_20000_employers_and_keyless_keeps_4000():
    # 2026-12-14: one keyed run used up the 4,000-employer list in 1,096 requests, so the keyed
    # pass now reaches the top 20,000 H-1B employers, with the budget to resolve them in a few runs.
    wf = (ROOT / ".github" / "workflows" / "feed.yml").read_text(encoding="utf-8")
    assert ("FREEHIRE_SPONSOR_PASS_EMPLOYERS: ${{ vars.FREEHIRE_SPONSOR_PASS_EMPLOYERS || "
            "(secrets.FREEHIRE_API_KEY != '' && 20000 || 4000) }}") in wf
    assert "(secrets.FREEHIRE_API_KEY != '' && 4000 || 200)" in wf
    assert "(secrets.FREEHIRE_API_KEY != '' && 40 || 15)" in wf
    import sourcing.freehire_sponsors as fs
    assert fs.DEFAULT_EMPLOYERS == 4000                     # the keyless code default is unchanged
