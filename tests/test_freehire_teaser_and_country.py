"""FreeHire rows relayed from a foreign job board, and cut-off descriptions (2026-12-14).

Found on the Jobs page: FreeHire relays Adzuna rows. Some come from Adzuna's UK and Australian
sites, placed in that site's own terms ("New York, Lincoln" is New York, Lincolnshire; "Norwich,
Norfolk"; "Marbelup, Albany Area"), yet tagged US by the relay, and looks_us read "New York" as New
York City. Their text is Adzuna's ~500-character snippet ending "Strong…" plus an advert line
("Full job description and one-click apply on <site>."), which was stored and shown as the full
job description and tailored from.

  * the country of a job board's country site decides, unless the place names the United States
  * a cut-off snippet loses its advert line and is a preview: the Jobs pane says so, and Tailor
    reads the posting itself (or asks for the text) instead of tailoring from the fragment
"""

from __future__ import annotations

import pytest

import ui.app as app
from sourcing import posting_read as P
from sourcing.ats import _freehire_row, looks_truncated, strip_teaser_tail
from sourcing.liveness import Resp
from sourcing.sponsors import SponsorDB, listing_country, role_in_us

SNIPPET = ("The work involves conducting real-world security assessments and building AI-powered "
           "security products. What you will do Conduct authorized offensive security engagements "
           "against client systems Design and ship AI-native security products What they look for "
           "Experience in offensive security, penetration testing, or vulnerability discovery Strong…")
ADVERT = "Full job description and one-click apply on Examplesite."

# the FreeHire payload as its search API returns it (fields trimmed to the ones read)
PAYLOAD = {
    "public_slug": "offensive-security-engineer-example-4k2eftt2", "source": "adzuna",
    "source_type": "aggregator", "external_id": "it-jobs:6003838272",
    "url": "https://www.adzuna.co.uk/jobs/details/6003838272?utm_medium=api",
    "title": "Offensive Security Engineer", "company": "Example Coverage",
    "location": "New York, Lincoln", "countries": ["us"], "cities": ["Lincoln", "New York City"],
    "posted_at": "2026-12-14T15:07:32Z", "description": SNIPPET + "\n\n" + ADVERT,
}


# ------------------------------------------------------------------------------- the country

def test_a_uk_job_board_row_is_not_a_us_role():
    row = _freehire_row(PAYLOAD)
    assert listing_country(row["url"]) == "GB"
    assert role_in_us(row) is False
    assert role_in_us({**row, "location": "Norwich, Norfolk"}) is False


def test_an_australian_job_board_row_is_not_a_us_role():
    url = "https://www.adzuna.com.au/details/6003369182?utm_medium=api"
    assert role_in_us({"url": url, "location": "Marbelup, Albany Area"}) is False
    # a two-letter state is not the country on its own: WA is Western Australia here
    assert role_in_us({"url": "https://jobs.example.com.au/1", "location": "Perth CBD, WA"}) is False


def test_tag_jobs_publishes_the_uk_row_as_not_us():
    db = SponsorDB(":memory:")
    jobs = [_freehire_row(PAYLOAD),
            {**_freehire_row(PAYLOAD), "url": "https://www.adzuna.com/details/1",
             "location": "New York City, New York"}]
    db.tag_jobs(jobs)
    assert jobs[0]["us"] is False and jobs[1]["us"] is True


@pytest.mark.parametrize("url, location", [
    ("https://www.adzuna.com/land/ad/1", "Chicago, Cook County"),             # the US site
    ("https://job-boards.greenhouse.io/acme/jobs/1", "San Francisco, CA"),    # .io carries no country
    ("https://acme.breezy.hr/p/1", "Vancouver, United States"),               # the place says US
    ("https://recruiting.ultipro.ca/x/1", "Greenville, South Carolina, United States"),
    ("https://secure.example.eu/1", "Chicago, IL, USA"),
    ("https://jobs.example.co.uk/1", "New York, US"),
])
def test_us_roles_stay_us(url, location):
    assert role_in_us({"url": url, "location": location}) is True


def test_listing_country_reads_only_country_domains():
    assert listing_country("https://www.adzuna.ca/details/1") == "CA"
    assert listing_country("https://www.adzuna.com/details/1") == ""
    assert listing_country("https://jobs.lever.co/acme/1") == ""
    assert listing_country("https://acme.ai/careers") == ""
    assert listing_country("not a link") == ""


# ------------------------------------------------------------------------------- the snippet

def test_a_relayed_snippet_drops_its_advert_line_and_is_a_preview():
    row = _freehire_row(PAYLOAD)
    assert "Examplesite" not in row["jd_text"] and "Full job description" not in row["jd_text"]
    assert row["jd_text"].endswith("Strong…")
    assert looks_truncated(row, row["jd_text"]) is True
    # the stored text from before the fix (advert line still on it) reads as a preview too
    assert looks_truncated(row, SNIPPET + "\n\n" + ADVERT) is True


def test_a_full_posting_keeps_its_last_line():
    full = "We build elevators.\nResponsibilities: everything.\nRead more on https://example.com/careers"
    assert strip_teaser_tail(full) == full
    assert looks_truncated({"source": "freehire"}, full) is False


# ------------------------------------------------------------------------------- the app

H = {"X-Tailor-Extension": "1"}
FEED_ROW = {"source_id": "freehire::offensive-security-engineer-example-4k2eftt2", "source": "freehire",
            "company": "Example Coverage", "title": "Offensive Security Engineer",
            "location": "New York, Lincoln", "url": PAYLOAD["url"],
            "jd_text": SNIPPET + "\n\n" + ADVERT, "posted_at": "", "salary": "", "remote": ""}


class _Feed:
    """The static feed's cached list, holding one teaser row."""

    def get(self, sid):
        return dict(FEED_ROW) if sid == FEED_ROW["source_id"] else None

    def jd_or_limit(self, sid):
        return (FEED_ROW["jd_text"], False) if sid == FEED_ROW["source_id"] else ("", False)

    def benchmarks(self):
        return {}


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "m.db"))
    monkeypatch.setattr(app, "UPLOADS_DIR", tmp_path / "up")
    monkeypatch.setattr(app, "WORKDIR", tmp_path / "cv")
    monkeypatch.setattr(app, "PALACE_DIR", tmp_path / "palace")
    monkeypatch.setattr(app, "_feed_serving", lambda: True)
    monkeypatch.setattr(app, "_static_feed", lambda: _Feed())
    monkeypatch.setattr(app, "_posting_check", lambda url, sid="": {"status": "open", "why": "", "at": 0})
    # freehire does not carry the full text, and the job board refuses plain requests (403)
    monkeypatch.setattr("sourcing.ats.freehire_fulltext", lambda *a, **k: "")
    monkeypatch.setattr(P, "http_get", lambda url, accept="", follow=True: Resp(403, "", url))
    app._ENRICH_MISS.discard(FEED_ROW["source_id"])
    app._ENRICH_FOUND.pop(FEED_ROW["source_id"], None)
    app._SESSION.pop("s", None)
    app._SESSION_SIG.clear()
    monkeypatch.setitem(app._SESSION_RESTORE, "tried", True)
    yield app.app.test_client()
    app._SESSION.pop("s", None)


def test_the_jobs_pane_shows_a_teaser_as_a_preview_without_the_advert(client):
    r = client.get("/api/jobs/detail?source_id=" + FEED_ROW["source_id"], headers=H)
    d = r.get_json()
    assert r.status_code == 200, d
    assert d["jd_preview"] is True
    assert "Examplesite" not in d["jd"] and d["jd"].endswith("Strong…")


def test_tailor_never_starts_from_a_teaser(client, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("a model call or a package count from a cut-off description")
    monkeypatch.setattr(app, "_count_package", boom)
    r = client.post("/api/session/start_job", headers=H, json={"source_id": FEED_ROW["source_id"]})
    body = r.get_json()
    assert r.status_code == 422 and body["need_text"] is True, body
    assert body["url"] == FEED_ROW["url"]


def test_tailor_uses_the_full_text_when_freehire_carries_it(client, monkeypatch):
    full = ("Location: New York, NY. Example Coverage replaces the traditional brokerage. "
            "Requirements: offensive security, penetration testing, Python, cloud. ") * 6
    monkeypatch.setattr("sourcing.ats.freehire_fulltext", lambda *a, **k: full)
    r = client.post("/api/session/start_job", headers=H, json={"source_id": FEED_ROW["source_id"]})
    assert r.status_code == 200, r.get_json()
    assert "penetration testing, Python" in app._SESSION["s"].jd
    assert "Strong…" not in app._SESSION["s"].jd
