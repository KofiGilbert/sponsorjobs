"""Cross-feed dedup (sourcing/dedup.py): one opening reached through two feeds is shown once,
and a refresh of an already-known posting is never mistaken for a duplicate."""

from __future__ import annotations

from sourcing.dedup import DedupIndex, role_key, url_key
from sourcing.service import refresh_watchlist
from sourcing.watchlist import Watchlist


def test_url_key_strips_tracking_but_keeps_functional_params():
    a = url_key("https://boards.greenhouse.io/acme/jobs/123?gh_src=abc&utm_source=x")
    b = url_key("https://BOARDS.greenhouse.io/acme/jobs/123/#apply")
    assert a == b == "https://boards.greenhouse.io/acme/jobs/123"
    # gh_jid selects the job: two ids stay two keys.
    assert url_key("https://stripe.com/jobs?gh_jid=1") != url_key("https://stripe.com/jobs?gh_jid=2")
    assert url_key("mailto:jobs@acme.com") == "" and url_key("") == ""


def test_role_key_ignores_trailing_location_tags_and_city_order():
    assert role_key("Acme", "Data Engineer (Remote)", "Chicago, IL; Remote") == \
        role_key("ACME", "Data Engineer", "Remote | Chicago, IL")
    # A comma is not a separator: "Chicago, IL" is one place, so it differs from Chicago alone.
    assert role_key("Acme", "Data Engineer", "Chicago, IL") != role_key("Acme", "Data Engineer", "Chicago")
    assert role_key("", "Engineer") == ""


def test_role_key_keeps_role_words_but_strips_real_places_and_work_modes():
    assert role_key("Acme", "Software Engineer (Backend)", "Remote") != \
        role_key("Acme", "Software Engineer (Frontend)", "Remote")
    assert role_key("Acme", "Software Engineer (Backend)", "Remote") != \
        role_key("Acme", "Software Engineer", "Remote")
    for place in ("Remote", "Hybrid", "On-site", "Austin, TX", "London, UK"):
        assert role_key("Acme", f"Software Engineer ({place})", "Remote") == \
            role_key("Acme", "Software Engineer", "Remote")


def _job(sid, company, title, url, location="Remote"):
    return {"source_id": sid, "source": sid.split(":")[0], "company": company, "title": title,
            "location": location, "remote": "remote", "url": url, "jd_text": "x", "posted_at": ""}


def test_index_drops_the_same_posting_from_a_second_feed_but_not_a_refresh():
    gh = _job("greenhouse:acme:1", "Acme", "ML Engineer",
              "https://boards.greenhouse.io/acme/jobs/1?gh_src=feed")
    idx = DedupIndex([gh])
    again = _job("greenhouse:acme:1", "Acme", "ML Engineer", "https://boards.greenhouse.io/acme/jobs/1")
    assert not idx.is_duplicate(again)                     # same source_id: a refresh
    via_agg = _job("remotive:0:77", "Acme", "ML Engineer (Remote)",
                   "https://boards.greenhouse.io/acme/jobs/1#apply")
    assert idx.is_duplicate(via_agg)                        # same URL, different door
    other = _job("remotive:0:78", "Acme", "Data Engineer", "https://remotive.com/j/78")
    kept, dropped = idx.filter([via_agg, other])
    assert kept == [other] and dropped == 1


def test_refresh_reports_duplicates_and_stores_the_opening_once(tmp_path):
    store = Watchlist(str(tmp_path / "w.db"))
    store.add_company("Acme", "greenhouse", "acme")
    store.set_criteria({"titles": ["engineer"], "remote": "any", "aggregators": ["remotive"]})
    gh = {"jobs": [{"id": 1, "title": "ML Engineer", "location": {"name": "Remote"},
                    "absolute_url": "https://boards.greenhouse.io/acme/jobs/1",
                    "content": "Train models."}]}
    remotive = {"jobs": [{"id": 77, "title": "ML Engineer", "company_name": "Acme",
                          "candidate_required_location": "Remote",
                          "url": "https://boards.greenhouse.io/acme/jobs/1?utm_source=remotive",
                          "description": "Train models.", "publication_date": "2026-07-01"}]}

    def fetch(url, timeout=20):
        return gh if "greenhouse" in url else remotive

    out = refresh_watchlist(store, fetch=fetch)
    assert out["duplicates"] == 1 and out["new"] == 1
    assert len(store.list_jobs()) == 1
    store.close()


# -- one requisition on an employer's Workday board and on its own career site ----------- #

def _mirror_site(monkeypatch):
    from sourcing import careersite
    monkeypatch.setitem(careersite.SITES, "jobs.acme.example", {
        "company": "Acme", "job_url": r"^https://jobs\.acme\.example/", "workday": ["acme"]})


def test_req_keys_join_a_workday_row_to_its_career_site_copy(monkeypatch):
    from sourcing.dedup import req_keys
    _mirror_site(monkeypatch)
    wd = _job("workday:acme.wd5/External:R0624346-1", "Acme Holdings Inc", "Data Engineer",
              "https://acme.wd5.myworkdayjobs.com/External/job/Austin-TX/Data-Engineer_R0624346-1",
              location="Austin, TX")
    cs = _job("careersite:jobs.acme.example:R0624346", "Acme", "Data Engineer",
              "https://jobs.acme.example/us/en/job/R0624346/Data-Engineer", location="Austin, Texas, US")
    assert req_keys(wd) == ["req::acme::624346"]
    assert "req::acme::624346" in req_keys(cs)
    idx = DedupIndex([cs])
    assert idx.is_duplicate(wd)                       # different names and places, one requisition


def test_req_keys_stay_off_for_unmapped_sites_short_numbers_and_one_feed(monkeypatch):
    from sourcing.dedup import req_keys
    _mirror_site(monkeypatch)
    # a career site whose entry names no Workday tenant gets no requisition keys
    assert req_keys(_job("careersite:careers.other.example:R0624346", "Other", "X",
                         "https://careers.other.example/job/R0624346")) == []
    # a short requisition number is too easy to meet by chance
    assert req_keys(_job("workday:acme.wd5/External:00263", "Acme", "X", "https://a/1")) == []
    # another tenant's requisition with the same number is another employer's posting
    other = _job("workday:beta.wd1/Ext:R0624346", "Beta", "Data Engineer", "https://b/1")
    cs = _job("careersite:jobs.acme.example:R0624346", "Acme", "Data Engineer",
              "https://jobs.acme.example/us/en/job/R0624346/Data-Engineer")
    assert not DedupIndex([cs]).is_duplicate(other)
    # two rows of the SAME feed never merge on a requisition number: Workday's "-1"/"-2" reposts,
    # or a number every URL of one site carries (a Radancy organisation id)
    a = _job("workday:acme.wd5/External:R0624346-1", "Acme", "Nurse", "https://a/1", location="Austin, TX")
    b = _job("workday:acme.wd5/External:R0624346-2", "Acme", "Nurse", "https://a/2", location="Dallas, TX")
    assert not DedupIndex([a]).is_duplicate(b)
    s1 = _job("careersite:jobs.acme.example:h1", "Acme", "Engineer",
              "https://jobs.acme.example/job/austin/engineer/44408/11111111", location="Austin, TX")
    s2 = _job("careersite:jobs.acme.example:h2", "Acme", "Analyst",
              "https://jobs.acme.example/job/dallas/analyst/44408/22222222", location="Dallas, TX")
    assert not DedupIndex([s1]).is_duplicate(s2)
