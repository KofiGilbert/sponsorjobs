"""The job page's "At a glance" readers (sourcing/glance.py): each case is a real ad line that once
read wrong, or the shape the reader must keep reading right. A fact that is not plainly stated is
left out ("" or None), never guessed."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from sourcing import glance as G


def _e(t):
    r = G.education(t)
    return (r["text"], r["preferred"], r["orExperience"]) if r else None


def _x(t):
    r = G.experience(t)
    return (r["text"], r["preferred"]) if r else None


EDU = [
    ("Baccalaureate required, Master's preferred", ("Bachelor's degree", False, False)),
    ("BS/BA required; MBA preferred", ("Bachelor's degree", False, False)),
    ("We host MBA Consulting students every summer", None),
    ("Minimum Required: Bachelor’s degree OR Associate degree with 4 years of professional and/or related "
     "experience OR High school diploma with 6 years of professional experience", ("Bachelor's degree", False, True)),
    ("Bachelor's or Master's degree in Computer Science preferred", ("Bachelor's degree", True, False)),
    ("Preferred Qualifications\n• Master's degree in Statistics", ("Master's degree", True, False)),
    ("Basic Qualifications\n• Bachelor's degree in CS or related field, or equivalent practical experience\n"
     "Preferred Qualifications\n• PhD", ("Bachelor's degree", False, True)),
    ("High School diploma or GED preferred.", ("High school diploma", True, False)),
    ("Currently pursuing a Bachelor's or Master's degree in Computer Science", ("Bachelor's student", False, False)),
    ("Associate/Bachelor's Degree Preferred", ("Associate's degree", True, False)),
    ("We offer tuition reimbursement for a bachelor's degree", None),
    ("PhD in Pharmacokinetics or related field and 12 years experience", ("PhD", False, False)),
    ("Master's degree in Social Work required", ("Master's degree", False, False)),
    ("Bachelor’s degree and at least 15 years of experience or Master’s degree and at least 13 years",
     ("Bachelor's degree", False, False)),
    ("• Bachelor’s degree in nursing (BSN) preferred", ("Bachelor's degree", True, False)),
]

EXP = [
    ("5+ years of experience in data engineering", ("5+ years", False)),
    ("Less than 2 years related experience", ("Under 2 years", False)),
    ("0-2 years of experience", ("0 to 2 years", False)),
    ("1 year of retail experience is preferred.", ("1+ year", True)),
    ("With over 20 years of experience, our firm leads the market", None),
    ("Must be at least 18 years of age", None),
    ("Our team brings 15 years of experience to every project\n• 3+ years of experience in sales", ("3+ years", False)),
    ("5-10 years of related job experience", ("5 to 10 years", False)),
    ("• 10+ years of progressive experience in B2B marketing, food industry preferred", ("10+ years", False)),
    ("• 5–7+ years of Product Management experience, ideally in fintech", ("5 to 7 years", False)),
    ("Great Place to Work certified for 16 years running.", None),
    ("• Minimum of 1-3 years of experience, banking industry preferred", ("1 to 3 years", False)),
    ("Preferred Qualifications\n• 8+ years of experience\nRequired\n• 4+ years of experience", ("4+ years", False)),
]

LVL = [
    (("Key Lead - First Colony Mall, Hollister", "1 year of retail experience"), "Early career"),
    (("Staff Nurse, ICU", "2 years of nursing experience"), "Early career"),
    (("Staff Software Engineer", ""), "Senior"),
    (("Staff Accountant", ""), ""),
    (("Senior Data Analyst", "3+ years of experience"), "Senior"),
    (("Frontend Software Engineering Intern 2027", ""), "Internship"),
    (("Tech Lead, Payments", "5+ years of experience"), "Senior"),
    (("Data Engineer", "2+ years of experience"), "Early career"),
    (("Software Engineer I", "We welcome new grads. No experience required."), "Entry level"),
    (("Director of SOX", "10+ years of experience"), "Senior"),
    (("Analyst", "0-2 years of experience"), "Entry level"),
]

WP = [
    (dict(title="Sales and Service Technician"), "The SST is a unique hybrid role for stores", ""),
    (dict(title="Client Executive"), "While many positions offer remote or hybrid work options, these arrangements are subject to change.", ""),
    (dict(title="Product Builder"), "Please note: This role is based in NYC, and we are not considering fully remote candidates at this time.", ""),
    (dict(title="Fire Engineer"), "This is not a remote position; the candidate will work side-by-side", ""),
    (dict(title="Salesforce Manager"), "This is a hybrid position and involves regular travel", "Hybrid"),
    (dict(title="Director, Program Management (Hybrid)"), "", "Hybrid"),
    (dict(title="Solutions Engineer, Splunk - Remote"), "", "Remote"),
    (dict(title="Hybrid Cloud Engineer"), "", ""),
    (dict(title="Remote Sensing Scientist"), "", ""),
    (dict(title="Field Service Engineer - Remote Field Travel"), "", ""),
    (dict(title="Counselor", location="Work from home (Pennsylvania)"), "", "Remote"),
    (dict(title="UX Designer"), "This position is based in Boston, MA and follows a hybrid work mode.", "Hybrid"),
    (dict(title="Architect"), "This role is on-site in our Lake Forest, CA location", "In person"),
    (dict(title="X", remote="hybrid"), "", "Hybrid"),
    (dict(title="Rep"), "achieving targets through both in-person and virtual engagement", ""),
]


@pytest.mark.parametrize("text,want", EDU)
def test_education(text, want):
    assert _e(text) == want


@pytest.mark.parametrize("text,want", EXP)
def test_experience(text, want):
    assert _x(text) == want


@pytest.mark.parametrize("args,want", LVL)
def test_level(args, want):
    title, jd = args
    assert G.level(title, jd, G.experience(jd)) == want


@pytest.mark.parametrize("job,jd,want", WP)
def test_workplace(job, jd, want):
    assert G.workplace(job, jd) == want


# ---- workplace: an ad of two minds says nothing ----------------------------------------------------

@pytest.mark.parametrize("job,jd", [
    # Mindlance (feed, 2026-12-15): onsite first, remote "also an option" read Remote
    (dict(title="Senior Front-End Web Developer", location="Austin, United States"),
     "Job Description\n\nLocation: First preference is onsite at one of the 4 major Schwab locations: Austin, TX, "
     "Dallas, TX, Denver, CO or Phoenix, AZ\nLocation: REMOTE is also an option for a rockstar candidate\n"),
    # a place that says onsite first and work at home second is not a remote job
    (dict(title="Account Manager", location="First preference is onsite in Dallas, TX; Work at Home"), ""),
    (dict(title="Advisor", location="Remote - Strong Preference for SF Bay Area"), ""),
    # on-site with "eligibility for hybrid" read In person
    (dict(title="Specialist IV, Batch Disposition"),
     "This role is based on-site at our Columbus, OH location with hybrid flexibility of 2-3 days per week on-site."),
    (dict(title="Analyst"), "This position is on-site, with eligibility for hybrid work after 90 days."),
    # a company policy that lists all three is not this job's answer
    (dict(title="Director"), "Work Schedule : Ally designates roles as (1) fully on-site, (2) hybrid, or (3) fully remote."),
])
def test_workplace_unsure_says_nothing(job, jd):
    assert G.workplace(job, jd) == ""


def test_workplace_field_from_the_feed_wins():
    assert G.workplace({"title": "X", "remote": "onsite"}, "eligibility for hybrid work") == "In person"


# ---- benefits ------------------------------------------------------------------------------------

def test_benefits_read_the_perks_and_skip_what_the_job_sells():
    jd = ("What we offer\n• Medical, dental and vision insurance\n• 401(k) with match\n"
          "• Paid parental leave\n• Life and disability insurance\n\nResponsibilities\n"
          "• Explain dental and vision plans to customers")
    assert G.benefits(jd) == ["Health, dental and vision", "401(k)", "Parental leave", "Life and disability cover"]
    assert G.benefits("Relocation assistance is not available for this role.") == []


# ---- skills: the words a skill list must not mistake -----------------------------------------------

@pytest.mark.parametrize("jd,word", [
    ("Canada Base Pay Range\n$155,000 — $215,000 CAD\nUnited Kingdom Base Pay Range", "CAD"),
    ("A company match of $2 for every $1 contributed, up to $15,000 annually (USD in the US, CAD in Canada)", "CAD"),
    ("The annual base salary for this role is between $202,000 CAD and $293,000 CAD, plus equity.", "CAD"),
    ("Canada-based employees: $130,000–$150,000 CAD; U.S.-based employees: $160,000 USD", "CAD"),
    ("Thorough knowledge of cGMP in active pharmaceutical ingredient (API) manufacturing is preferable", "API"),
    ("Support API synthesis and drug substance release testing", "API"),
    ("US Casepicker. Notes the expiration date on the putaway document or RF device.", "RF"),
    ("Warehouse Loader. Verifying loading of orders by RF handhelds and/or voice headsets.", "RF"),
    ("Experience with Warehouse Management Systems (WMS) and RF scanning technology; RF technologies a plus", "RF"),
])
def test_skills_never_read_a_currency_a_drug_or_a_scanner_as_a_skill(jd, word):
    assert word not in G.job_skills(jd)


@pytest.mark.parametrize("jd,word", [
    ("• Proficiency in 3D CAD (SolidWorks, Onshape, or similar)", "CAD"),
    ("Experienced in computer-aided design (CAD)", "CAD"),
    ("Experience building an API in Python and documenting it", "API"),
    ("Strong background in RF systems, signal processing, and spectral analysis", "RF"),
])
def test_skills_still_read_the_real_skill(jd, word):
    assert word in G.job_skills(jd)


def test_skills_split_have_must_nice_from_the_resume_match():
    jd = "Requirements\n• Python and SQL\n• Tableau dashboards\nNice to have\n• Looker"
    match = {"present": ["Python", "SQL", "Canada"], "missing": ["Tableau", "Looker", "CAD"],
             "required_missing": ["Tableau"]}
    s = G.skills(jd, match)
    assert s["have"] == ["Python", "SQL"] and s["must"] == ["Tableau"] and s["nice"] == ["Looker"]
    assert s["total"] == 4 and s["noResume"] is False


def test_skills_with_no_resume_list_what_the_ad_asks_for():
    s = G.skills("We use Python, SQL and Tableau every day.", None)
    assert s["noResume"] and {"Python", "SQL", "Tableau"} <= set(s["all"])


def test_glance_bundles_every_fact():
    g = G.glance({"title": "Data Engineer", "location": "San Francisco, CA"},
                 "This role is hybrid: 3 days in office.\n• 2+ years of experience\n• Bachelor's degree required", None)
    assert g["level"] == "Early career" and g["experience"]["text"] == "2+ years"
    assert g["education"]["text"] == "Bachelor's degree" and g["workplace"] == "Hybrid"


@pytest.mark.parametrize("job,jd,want", [
    (dict(title="Senior Software Engineer"), "This is not a remote opportunity; it is 100% onsite (#LI-Onsite)", "In person"),
    (dict(title="Office Coordinator"), "Work Location: This position is an onsite role and is not eligible for a hybrid work schedule.", ""),
    (dict(title="Analyst"), "Work Flexibility\nThis role is eligible for hybrid work, with up to one day per week from home.", "Hybrid"),
])
def test_workplace_negations_and_eligible_hybrid(job, jd, want):
    assert G.workplace(job, jd) == want


def test_workplace_title_with_two_answers_says_nothing():
    assert G.workplace({"title": "Sr Financial Analyst, Reimbursement (Hybrid or Remote)"}, "") == ""
    assert G.workplace({"title": "Engineer", "location": "On-Site - Los Angeles CA; Hybrid - Santa Clara CA"}, "") == ""


def test_a_short_sub_heading_keeps_the_benefits_part_open():
    # WashU's "Benefits Statement" then "Personal", "Wellness": the sub-headings are still the perks
    jd = ("Benefits Statement\nPersonal\n\u2022 Up to 22 days of vacation, 10 recognized holidays, and sick time.\n"
          "\u2022 Competitive health insurance packages with priority appointments.\nWellness\n"
          "\u2022 Wellness challenges, annual health screenings, employee assistance program (EAP).\n"
          "Family\n\u2022 WashU covers the cost of tuition for you and your family.\n"
          "Questions\nFor frequently asked questions about vacation days, see the FAQ.")
    assert G.benefits(jd) == ["Health insurance", "Paid time off", "Tuition help", "Wellness"]
    # a section that is not about perks closes it
    assert G.benefits("Benefits\nHealth insurance included.\nResponsibilities\nTrack the 10 days of vacation each person takes.") == ["Health insurance"]


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_job_pane_js():
    root = Path(__file__).resolve().parents[1]
    out = subprocess.run(["node", str(root / "tests" / "js" / "test_job_pane.js")], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
