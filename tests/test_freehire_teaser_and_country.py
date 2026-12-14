"""FreeHire rows relayed from a foreign job board, and cut-off descriptions (2026-12-14).

Found on the Jobs page: FreeHire relays Adzuna rows. Some come from Adzuna's UK and Australian
sites, placed in that site's own terms ("New York, Lincoln" is New York, Lincolnshire; "Norwich,
Norfolk"; "Marbelup, Albany Area"), yet tagged US by the relay, and looks_us read "New York" as New
York City. Their text is Adzuna's ~500-character snippet ending "Strong…" plus an advert line
("Full job description and one-click apply on <site>."), which was stored and shown as the full
job description and tailored from.

  * the country of a job board's country site decides, unless the place names the United States
  * a role we cannot show in full is not listed: a cut-off snippet leaves the feed, and when the
    employer's own copy of the job is on the board only that copy is listed (the owner, 2026-12-14:
    the app never asks the person to paste the description of a job it listed)
"""

from __future__ import annotations

import pytest

from sourcing.ats import _freehire_row, looks_truncated, strip_teaser_tail
from sourcing.quality import drop_listing_copies, drop_snippets, is_listing_copy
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

def test_a_relayed_snippet_reads_as_cut_off_even_with_its_advert_line():
    row = _freehire_row(PAYLOAD)
    assert looks_truncated(row, row["jd_text"]) is True
    assert strip_teaser_tail(SNIPPET + "\n\n" + ADVERT) == SNIPPET


def test_a_full_posting_keeps_its_last_line():
    full = "We build elevators.\nResponsibilities: everything.\nRead more on https://example.com/careers"
    assert strip_teaser_tail(full) == full
    assert looks_truncated({"source": "freehire"}, full) is False


# ------------------------------------------------------------------------------- the feed

FULL = ("About the role. Example Coverage replaces the traditional brokerage. Responsibilities: "
        "authorized offensive security engagements. Requirements: penetration testing, Python. ") * 8
EMPLOYER = {"source_id": "greenhouse:examplecoverage:4529052009", "source": "greenhouse",
            "company": "Example Coverage", "title": "Offensive Security Engineer",
            "location": "New York, NY", "url": "https://job-boards.greenhouse.io/examplecoverage/jobs/4529052009",
            "jd_text": FULL, "remote": "", "posted_at": "2026-12-10"}
SNIP_ROW = {"source_id": "freehire::offensive-security-engineer-example-4k2eftt2", "source": "freehire",
            "company": "Example Coverage Inc.", "title": "Offensive Security Engineer",
            "location": "New York, New York", "url": "https://www.adzuna.com/details/6003838272",
            "jd_text": SNIPPET + "\n\n" + ADVERT, "remote": "", "posted_at": "2026-12-14"}
LONE_SNIP = {**SNIP_ROW, "source_id": "freehire::lone-1", "company": "Lone Example",
             "title": "Data Analyst", "url": "https://www.adzuna.com/details/1"}
FULL_COPY = {**SNIP_ROW, "source_id": "freehire::full-copy", "company": "Example Coverage",
             "title": "Offensive Security Engineer", "jd_text": FULL}
FULL_LONE = {**FULL_COPY, "source_id": "freehire::full-lone", "company": "Only Here Example",
             "title": "Platform Engineer", "url": "https://www.adzuna.com/details/2"}


def _feed(tmp_path, monkeypatch, rows):
    import backend.feed as feed
    from sourcing.watchlist import Watchlist
    jobs_db = tmp_path / "jobs.db"
    monkeypatch.setattr(feed, "_paths", lambda: (str(jobs_db), str(tmp_path / "s.db")))

    class _Tag:
        def tag_jobs(self, rows):
            for j in rows:
                j["us"], j["visa"] = True, ["H-1B"]
            return rows
    monkeypatch.setattr(feed, "_sponsors", lambda _p: _Tag())
    w = Watchlist(str(jobs_db))
    w.upsert_jobs([dict(r) for r in rows])
    w.close()
    return {j["source_id"] for j in feed.feed_jobs()}, feed.FUNNEL


def test_a_snippet_row_with_an_employer_copy_lists_only_the_employer_copy(tmp_path, monkeypatch):
    got, funnel = _feed(tmp_path, monkeypatch, [EMPLOYER, SNIP_ROW])
    assert got == {EMPLOYER["source_id"]}
    assert funnel["jd_snippet"] == 1


def test_a_snippet_row_with_no_employer_copy_is_not_in_the_feed(tmp_path, monkeypatch):
    got, _ = _feed(tmp_path, monkeypatch, [EMPLOYER, LONE_SNIP])
    assert LONE_SNIP["source_id"] not in got and EMPLOYER["source_id"] in got


def test_a_full_job_board_copy_gives_way_to_the_employer_copy_and_stays_when_alone(tmp_path, monkeypatch):
    got, funnel = _feed(tmp_path, monkeypatch, [EMPLOYER, FULL_COPY, FULL_LONE])
    assert got == {EMPLOYER["source_id"], FULL_LONE["source_id"]}
    assert funnel["listing_copy"] == 1


def test_the_filters_on_their_own():
    texts = {r["source_id"]: r["jd_text"] for r in (EMPLOYER, SNIP_ROW, FULL_LONE)}
    kept, n = drop_snippets([EMPLOYER, SNIP_ROW, FULL_LONE], texts)
    assert n == 1 and SNIP_ROW not in kept
    assert is_listing_copy(FULL_COPY) and not is_listing_copy(EMPLOYER)
    kept, n = drop_listing_copies([FULL_COPY, EMPLOYER, FULL_LONE])
    assert n == 1 and kept == [EMPLOYER, FULL_LONE]
    # a row without stored text is not judged here (is_jd_checked decides)
    assert drop_snippets([LONE_SNIP], {})[1] == 0


def test_the_local_board_follows_the_same_rules(tmp_path, monkeypatch):
    import ui.app as app
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "m.db"))

    class _Tag:
        def tag_jobs(self, rows):
            for j in rows:
                j["us"], j["visa"] = True, ["H-1B"]
            return rows
    monkeypatch.setattr(app, "_sponsors", lambda: _Tag())
    w = app._watchlist()
    try:
        w.upsert_jobs([dict(r) for r in (EMPLOYER, SNIP_ROW, LONE_SNIP, FULL_COPY, FULL_LONE)])
        got = {j["source_id"] for j in app._local_board_rows(w)}
    finally:
        w.close()
    assert got == {EMPLOYER["source_id"], FULL_LONE["source_id"]}


def test_tailor_has_no_preview_or_paste_path_for_feed_jobs():
    """A listed job always has its full description, so the static-feed detail never flags a
    preview and Tailor of a feed job has no snippet branch (the owner, 2026-12-14)."""
    import inspect

    import ui.app as app
    assert '"jd_preview": False' in inspect.getsource(app._feed_detail_response)
    assert "looks_truncated" not in inspect.getsource(app.start_from_job)
