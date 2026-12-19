"""Real company logos from the posting's own address, never letters (2026-12-18).

On Kofi's board most Jobs rows and Tracker cards showed letter tiles ("CO" for Capital One
Services, "LG" for Legal & General) because the app guessed "<filing name>.com"
(capitaloneservices.com), which has no logo. The employer's own choices in its address are
better evidence: the site it posts on (thermofisher.com, gdit.com, capitalonecareers.com) and the
name it gave itself in a hiring system (capitalone.wd12.myworkdayjobs.com,
jobs.smartrecruiters.com/LegalAndGeneral). The feed build also publishes the site each company
posts on, so its other rows get it too. A company with no logo gets a plain grey tile with a
building, never its letters. A logo that cannot really be seen on white (faint, tiny) counts as
none. And a department in the company field ("Information Technology") never names an employer.
"""
from __future__ import annotations

import importlib
import io
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from sourcing.employer_domain import (domains_from_rows, fix_department_companies,
                                      hiring_system_domain, is_department_name, label_is_company,
                                      own_site_domain)

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")


# ------------------------------------------------------------- the name in a hiring system
@pytest.mark.parametrize("url,company,want", [
    ("https://capitalone.wd12.myworkdayjobs.com/Capital_One/job/x", "Capital One Services", "capitalone.com"),
    ("https://jobs.smartrecruiters.com/LegalAndGeneral/7440", "Legal & General", "legalandgeneral.com"),
    ("https://jobs.ashbyhq.com/mistral.ai/bfbb8b96", "Mistral AI", "mistral.ai"),
    ("https://petco.wd504.myworkdayjobs.com/External/job/x", "Petco Animal Supplies Stores", "petco.com"),
    ("https://job-boards.greenhouse.io/adyen/jobs/1", "Adyen", "adyen.com"),
    ("https://cornell.wd1.myworkdayjobs.com/CCECareerPage/job/x", "Cornell University", "cornell.edu"),
])
def test_the_name_an_employer_gave_itself_in_a_hiring_system(url, company, want):
    assert hiring_system_domain(url, company) == want


@pytest.mark.parametrize("url,company", [
    ("https://worldwide.wd1.myworkdayjobs.com/External/job/x", "World Wide Technology Holding Co L"),
    ("https://american.wd1.myworkdayjobs.com/x", "American Transport Team"),
    ("https://wf.wd1.myworkdayjobs.com/WellsFargoJobs/job", "Wells Fargo Bank Na"),   # too short
    ("https://discord.wd1.myworkdayjobs.com/x", "Cisco"),                            # another name
    ("https://boards.greenhouse.io/", "Hooli"),                                      # no name at all
    ("https://careers.stark.com/x", "Stark Industries"),     # not a hiring system: own_site_domain
])
def test_a_plain_word_or_another_name_is_never_used(url, company):
    assert hiring_system_domain(url, company) == ""


# ------------------------------------------------------------- the site it posts on
@pytest.mark.parametrize("host,company,want", [
    ("jobs.thermofisher.com", "Thermo Fisher Scientific", "thermofisher.com"),
    ("www.gdit.com", "General Dynamics Information Technology", "gdit.com"),
    ("careers.hcsc.com", "Health Care Service Corporation", "hcsc.com"),
    ("capitalonecareers.com", "Capital One", "capitalone.com"),
    ("www.synchronycareers.com", "Synchrony Financial", "synchrony.com"),
    ("careers.toasttab.com", "Toast", "toasttab.com"),
    ("www.usbank.com", "U.S. Bank National Association", "usbank.com"),
    ("careers.stark.com", "Stark Industries", "stark.com"),
])
def test_the_site_an_employer_posts_on(host, company, want):
    assert own_site_domain(host, company) == want


@pytest.mark.parametrize("host,company", [
    ("www.gapinc.com", "Old Navy"),           # the parent's site, not this brand's
    ("jobs.cisco.com", "Discord"),            # letters inside a word are not a name
    ("umbrella.cisco.com", "Umbrella Labs"),
    ("www.adzuna.com", "Adzuna Client Co"),   # a job board is nobody's own site
    ("myworkdayjobs.com", "Workday Tenant"),
])
def test_a_site_that_is_not_the_company_is_ignored(host, company):
    assert own_site_domain(host, company) == ""


def test_initials_only_count_for_a_site_it_posts_on():
    assert label_is_company("gdit", "General Dynamics Information Technology", initials=True)
    assert not label_is_company("gdit", "General Dynamics Information Technology")


def test_the_feed_learns_each_companys_site_from_its_rows():
    rows = [
        {"company": "Target Enterprise", "url": "https://corporate.target.com/jobs/w33/30/x"},
        {"company": "Target Enterprise", "url": "https://target.wd5.myworkdayjobs.com/x"},
        {"company": "Thermo Fisher Scientific", "display_name": "Thermo Fisher",
         "url": "https://jobs.thermofisher.com/global/en/job/1"},
        {"company": "Old Navy", "url": "https://www.gapinc.com/en-us/jobs/1"},
        {"company": "Hooli", "url": "https://boards.greenhouse.io/hooli/jobs/1"},
    ]
    m = domains_from_rows(rows)
    assert m["target enterprise"] == "target.com"
    assert m["thermo fisher scientific"] == m["thermo fisher"] == "thermofisher.com"
    assert "old navy" not in m and "hooli" not in m


def test_the_feed_build_publishes_the_rows_sites_and_a_looked_up_answer_wins(tmp_path, monkeypatch):
    import scripts.build_feed as bf
    import sourcing.company_sites as cs
    monkeypatch.setattr(cs, "resolve", lambda rows, data_dir, log=print: ({"toast": "toast.com"}, {}))
    rows = [{"company": "Toast", "url": "https://careers.toasttab.com/jobs/1"},
            {"company": "Capital One", "url": "https://www.capitalonecareers.com/job/1"}]
    got = bf.company_sites_step(rows, tmp_path, log=lambda *a: None)
    assert got == {"toast": "toast.com", "capital one": "capitalone.com"}


# ------------------------------------------------------------- the app's logo lookup
@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    return mod


def test_a_row_gets_the_domain_its_address_names(A):
    row = {"company": "Capital One Services",
           "url": "https://capitalone.wd12.myworkdayjobs.com/Capital_One/job/Richmond-VA/x"}
    assert A._logo_domain_of(row) == "capitalone.com"
    row = {"company": "Legal & General", "url": "https://jobs.smartrecruiters.com/LegalAndGeneral/1-x"}
    assert A._logo_domain_of(row) == "legalandgeneral.com"
    # nothing in the address: the name as before
    assert A._logo_domain_of({"company": "Braze", "url": "https://job-boards.greenhouse.io/x/1"}) == "braze.com"


def test_the_logo_route_reads_the_first_path_part(A, monkeypatch):
    seen = []
    monkeypatch.setattr(A, "_fetch_logo", lambda d: (seen.append(d), (None, None))[1])
    A._LOGO_CACHE.clear()
    c = A.app.test_client()
    c.get("/api/logo?v=4&company=Legal%20%26%20General&host=jobs.smartrecruiters.com&path=LegalAndGeneral")
    c.get("/api/logo?v=4&company=Hooli&host=boards.greenhouse.io&path=..%2F..%2Fetc")
    assert seen == ["legalandgeneral.com", "hooli.com"]
    A._LOGO_CACHE.clear()


def _png(size, box, ink, bg=(255, 255, 255, 255)) -> bytes:
    im = Image.new("RGBA", (size, size), bg)
    ImageDraw.Draw(im).rectangle(box, fill=ink)
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


def test_the_visible_logo_rule(A):
    # a real mark: dark, a fair share of the tile, spread across it
    assert A._logo_visible(_png(64, (8, 20, 55, 44), (20, 40, 90, 255)))
    # faint: light grey on white
    assert not A._logo_visible(_png(64, (8, 8, 55, 55), (215, 215, 215, 255)))
    # tiny: a dark dot under 12% of the tile
    assert not A._logo_visible(_png(64, (28, 28, 44, 44), (0, 0, 0, 255)))
    # enough ink but bunched up, under 40% of the width and the height
    assert not A._logo_visible(_png(64, (20, 20, 44, 44), (0, 0, 0, 255)))
    # a wide wordmark: thin but spread across
    assert A._logo_visible(_png(64, (2, 26, 61, 38), (0, 0, 0, 255)))


# ------------------------------------------------------------- the page: never letters
def _fn(name: str) -> str:
    return APP_JS.split(f"function {name}(", 1)[1].split("\n  }\n", 1)[0]


def test_the_no_logo_tile_is_a_building_never_letters():
    av = _fn("companyAvatar")
    assert "CO_TILE" in av and "av-mono" not in APP_JS
    assert "function initials(" not in APP_JS and "hashHue" not in APP_JS
    tile = APP_JS.split("const CO_TILE =", 1)[1].split(";\n", 1)[0]
    assert "<svg" in tile and 'stroke="currentColor"' in tile and 'aria-hidden="true"' in tile
    rule = CSS.split(".av-none {", 1)[1].split("}", 1)[0]
    assert "var(--co-tile)" in rule and "var(--co-tile-ink)" in rule
    assert CSS.count("--co-tile:") == 2                   # dark and light themes


def test_every_avatar_goes_through_the_one_tile():
    # Jobs rows, the job pane, Tracker cards and panel, the autofill side: one function
    assert APP_JS.count("companyAvatar(") >= 12
    assert APP_JS.count('<div class="fr-logo">') == 1


def test_a_logo_still_being_looked_up_is_asked_once_more():
    assert "data-img-retry" in _fn("companyAvatar")
    handler = APP_JS.split('document.addEventListener("error"', 1)[1].split("}, true);", 1)[0]
    assert 'removeAttribute("data-img-retry")' in handler and "setTimeout(" in handler


def test_the_page_sends_the_first_path_part_only():
    src = _fn("logoSrc")
    assert "&path=" in src and 'pathname.split("/").find(Boolean)' in src


# ------------------------------------------------------------- a department is no employer
@pytest.mark.parametrize("name,want", [
    ("Information Technology", True), ("Human Resources", True), ("Manufacturing", True),
    ("Research & Development", True), ("IT", True),
    ("People Inc.", False), ("Capital One", False), ("Information Technology Management Consulting Inc", False),
])
def test_department_names(name, want):
    assert is_department_name(name) is want


def test_a_department_row_takes_the_employer_its_site_names():
    rows = [
        {"source_id": "a", "company": "Information Technology",
         "url": "https://careers.hcsc.com/job/chicago/data-engineer/43046/1"},
        {"source_id": "b", "company": "Health Care Service Corporation",
         "url": "https://careers.hcsc.com/job/chicago/analyst/43046/2"},
        {"source_id": "c", "company": "Human Resources", "url": "https://www.adzuna.com/details/1"},
        {"source_id": "d", "company": "People Inc.", "url": "https://people-inc.org/jobs/1"},
    ]
    kept, renamed, dropped = fix_department_companies(rows)
    assert [r["source_id"] for r in kept] == ["a", "b", "d"]
    assert kept[0]["company"] == "Health Care Service Corporation"
    assert (renamed, dropped) == (1, 1)


def test_the_freehire_parser_never_takes_a_department_as_the_company():
    from sourcing.ats import _freehire_row
    row = _freehire_row({"public_slug": "x1", "company": "Information Technology", "title": "Data Engineer",
                         "location": "Chicago, IL", "url": "https://careers.hcsc.com/job/chicago/x/1"})
    assert row["company"] == ""
    assert _freehire_row({"public_slug": "x2", "company": "Stripe", "title": "Analyst"})["company"] == "Stripe"


def test_the_sponsor_lookup_matches_no_employer_for_a_department(tmp_path):
    from sourcing.sponsors import SponsorDB
    db = SponsorDB(tmp_path / "s.db")
    try:
        assert db.lookup("Information Technology") is None
    finally:
        db.close()
