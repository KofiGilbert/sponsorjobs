"""One Tracker card per job (Kofi's Tracker, 2026-12-03).

Capital One "Business Analysis Manager - SBB Deposits Strategy" showed twice: the feed's career-site
card in Applied (careersite:www.capitalonecareers.com:R1005179, tailored from Home and applied), and
a company-less "pasted:web-..." card in To apply with "Resume ready". The Browser had read the
company's Workday application page (..._R1005179-2/apply), found no job with that address, made a
new card with no company, and "Use my latest resume" made a second record for it. The confirmation
then marked only the first record. Pinned with the real addresses and title:

* the rule (sourcing/job_identity.py): the requisition with the same title is the same job; two
  feed rows with one title at one company are not;
* the Browser: that Workday page is the tailored application already, never a new card;
* the board: a record for it joins the career-site card and takes its company;
* the applied mark moves every record of the job;
* the cleanup merges the cards already made (keeps the applied one, moves the resume), once.
Runs on a temp data dir only.
"""
from __future__ import annotations

import importlib

import pytest

from sourcing.job_identity import describe, norm_company, requisitions, same_job

TITLE = "Business Analysis Manager - SBB Deposits Strategy"
CS_SID = "careersite:www.capitalonecareers.com:R1005179"
CS_URL = "https://www.capitalonecareers.com/job/mclean/business-analysis-manager-sbb-deposits-strategy/1732/104090363632"
WD_URL = ("https://capitalone.wd12.myworkdayjobs.com/Capital_One/job/McLean-VA/"
          "Business-Analysis-Manager---SBB-Deposits-Strategy_R1005179-2/apply")
WD_FORM = ("https://capitalone.wd12.myworkdayjobs.com/en-US/Capital_One/job/McLean-VA/"
           "Business-Analysis-Manager---SBB-Deposits-Strategy_R1005179-2/apply/applyManually")
PASTED = "pasted:web-c89d61cae66b"


# ------------------------------------------------------------------------------------ the rule
def test_the_workday_page_and_the_career_site_row_are_one_job():
    assert requisitions(CS_SID) == {"r1005179"} == requisitions(WD_URL) == requisitions(WD_FORM)
    feed = describe(CS_SID, [CS_URL], TITLE, "Capital One")
    assert same_job(feed, describe(PASTED, [WD_URL], TITLE, "")) == "requisition"
    # the Browser's read of the form page, even with no title read: the slug spells it
    assert same_job(feed, describe("", [WD_FORM], "", "")) == "requisition"


def test_what_is_not_the_same_job():
    feed = describe(CS_SID, [CS_URL], TITLE, "Capital One")
    # another requisition with the same title
    other = WD_URL.replace("R1005179-2", "R1009999")
    assert same_job(feed, describe(PASTED, [other], TITLE, "")) == ""
    # the same requisition number at another company
    assert same_job(feed, describe(PASTED, [WD_URL], TITLE, "Discover")) == ""
    # two feed rows, one title at one company (two cities): two postings
    a = describe("gh:1", ["https://boards.greenhouse.io/acme/jobs/1"], "Data Analyst", "Acme")
    b = describe("gh:2", ["https://boards.greenhouse.io/acme/jobs/2"], "Data Analyst", "Acme")
    assert same_job(a, b) == ""
    # ... but a pasted description with that title at that company is that job
    assert same_job(a, describe("pasted:x", [], "Data Analyst", "Acme Inc.")) == "title"
    assert norm_company("300 U.S. Bank National Association") == norm_company("U.S Bank National Association")
    assert norm_company("Capital One, N.A.") == norm_company("CAPITAL ONE FINANCIAL CORP") == "capital one"


# ------------------------------------------------------------------------------------ the app
@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    # no real posting check in the background: it fetched the made-up job links, found them gone
    # and closed the card before the assertion (flaky in CI on 2026-12-08)
    monkeypatch.setattr(mod, "_todo_liveness_kick", lambda jobs=None: False)
    yield mod


def _feed_card(A, stage="saved", applied_at=None):
    w = A._watchlist()
    try:
        w.track_job(CS_SID, stage, job={"source_id": CS_SID, "source": "careersite", "title": TITLE,
                                        "company": "Capital One", "url": CS_URL, "location": "McLean, VA"},
                    applied_at=applied_at)
    finally:
        w.close()


def _record(A, sid, url, company, status="ready", pdf=True, **extra):
    recs = A._records()
    try:
        rid = recs.add(TITLE, company, 0.9, "", data={"source_job": {"source_id": sid, "url": url,
                                                                     "source": sid.split(":")[0]},
                                                      "job_id": sid, "status": status, **extra})
    finally:
        recs.close()
    if pdf:
        (A.WORKDIR / f"cv-{rid}.pdf").write_bytes(b"%PDF-1.4\n")
    return rid


def _cards(A):
    c = A.app.test_client()
    board = c.get("/api/tracker/board").get_json()
    return [(stage, card) for stage, cards in board["columns"].items() for card in cards
            if card.get("title") == TITLE]


def test_the_browser_knows_the_workday_page_is_the_tailored_application(A):
    _feed_card(A)
    rid = _record(A, CS_SID, CS_URL, "Capital One")
    res = {"url": WD_FORM, "title": TITLE, "company": ""}          # what the Workday page reads as
    keys = A._page_keys(WD_FORM)
    assert A._record_for_page(keys) is None                       # the address alone never matched
    assert A._record_for_job(res, keys)["id"] == rid               # the job does
    # with no resume yet, the page is the career-site card, never a new company-less one
    (A.WORKDIR / f"cv-{rid}.pdf").unlink()
    sid, created = A._browser_job_card(res, keys)
    assert (sid, created) == (CS_SID, False)


def test_a_record_for_the_workday_page_joins_the_card_and_takes_its_company(A):
    _feed_card(A)
    rid = _record(A, PASTED, WD_URL, "", reused_from=1)            # "Use my latest resume" before the fix
    cards = _cards(A)
    assert len(cards) == 1 and cards[0][1]["source_id"] == CS_SID, cards
    recs = A._records()
    try:
        r = recs.get(rid)
        d = A._record_data(r)
    finally:
        recs.close()
    assert r["company"] == "Capital One"
    assert d["job_id"] == CS_SID and d["source_job"]["source_id"] == CS_SID and d["apply_url"] == WD_URL


def test_the_confirmation_moves_every_record_of_the_job(A):
    _feed_card(A)
    first = _record(A, CS_SID, CS_URL, "Capital One")
    copy = _record(A, PASTED, WD_URL, "")
    other = _record(A, "careersite:www.capitalonecareers.com:R1000001", "https://www.capitalonecareers.com/job/x/1",
                    "Capital One")
    out = A._mark_applied_from_page({"record_id": first, "url": CS_URL,
                                     "page_url": "https://capitalone.wd12.myworkdayjobs.com/en-US/Capital_One/userHome"})
    assert out["matched"]
    recs = A._records()
    try:
        st = {rid: A._record_data(recs.get(rid)) for rid in (first, copy, other)}
    finally:
        recs.close()
    assert st[first]["status"] == "applied"
    assert st[copy]["status"] == "applied" and st[copy]["same_job_as"] == first
    assert st[other].get("status") != "applied"                  # another job is left alone
    cards = sorted((c["source_id"], s) for s, c in _cards(A))
    # one card for this job, applied; the other requisition (same title) stays its own card
    assert cards == [("careersite:www.capitalonecareers.com:R1000001", "approved"), (CS_SID, "applied")]


def test_the_cleanup_merges_the_cards_already_made_once(A):
    # Kofi's state on 2026-12-03, row for row
    _feed_card(A, "applied", "2026-12-03T14:30:50-06:00")
    applied = _record(A, CS_SID, CS_URL, "Capital One", status="applied", stage="applied",
                      applied_at="2026-12-03T20:30:50+00:00")
    w = A._watchlist()
    try:
        w.track_job(PASTED, "approved", job={"source_id": PASTED, "source": "pasted", "title": TITLE,
                                             "company": "", "url": WD_URL}, note="Opened in the Browser")
        w.add_contact(PASTED, name="Dana Recruiter", email="dana@example.com")
        plan = A._duplicate_card_plan(w)                          # the dry run
    finally:
        w.close()
    assert [(p["dup"]["source_id"], p["keep"]["source_id"], p["reason"]) for p in plan] == \
        [(PASTED, CS_SID, "requisition")]
    copy = _record(A, PASTED, WD_URL, "", reused_from=applied)

    cards = _cards(A)                                             # the first board read merges
    assert [(s, c["source_id"], c.get("company")) for s, c in cards] == [("applied", CS_SID, "Capital One")]
    recs = A._records()
    try:
        r = recs.get(copy)
        d = A._record_data(r)
    finally:
        recs.close()
    assert r["company"] == "Capital One" and d["job_id"] == CS_SID and d["status"] == "applied"
    w = A._watchlist()
    try:
        assert w.stage_of(PASTED) is None and w.stage_of(CS_SID) == "applied"
        assert [c["name"] for c in w.contacts(CS_SID)] == ["Dana Recruiter"]     # contacts follow
        assert A._duplicate_card_plan(w) == []                     # nothing left: it runs once
    finally:
        w.close()
    assert len(_cards(A)) == 1                                    # and stays one card


def test_an_applied_duplicate_moves_the_card_that_stays_forward(A):
    _feed_card(A, "saved")
    w = A._watchlist()
    try:
        w.track_job(PASTED, "applied", job={"source_id": PASTED, "source": "pasted", "title": TITLE,
                                            "company": "", "url": WD_URL}, applied_at="2026-12-03T14:30:50-06:00")
    finally:
        w.close()
    cards = _cards(A)
    assert [(s, c["source_id"]) for s, c in cards] == [("applied", CS_SID)]
