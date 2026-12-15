"""Richer job detail (2026-08-09): pay pulled from the posting prose + a NAICS->industry name
for the "About the company" strip. Both are pure functions, pinned here.

The salary extractor is deliberately CONSERVATIVE: a missing range ("Salary TBD") is honest, a
wrong one is not (CLAUDE.md 8). So a dollar figure only counts as pay when a compensation cue
sits next to it -- funding rounds, referral bonuses and revenue never masquerade as salary.
"""

from __future__ import annotations

from sourcing.ats import salary_from_text
from sourcing.sponsors import naics_industry


def test_salary_range_from_body():
    assert salary_from_text("The base pay for this position is $78,000.00 - $156,000.00.") == "$78k-$156k/yr"
    assert salary_from_text("Salary range: $120k to $160k plus bonus.") == "$120k-$160k/yr"


def test_salary_en_dash_and_em_dash_ranges():
    assert salary_from_text("Base salary $90,000 – $110,000 per year.") == "$90k-$110k/yr"
    assert salary_from_text("Pay range $100,000 — $130,000 annually.") == "$100k-$130k/yr"


def test_salary_hourly_detected():
    assert salary_from_text("The hourly rate for this role is $45.00 - $60.00 per hour.") == "$45-$60/hr"
    assert salary_from_text("Pay range $28 - $34 / hour depending on experience.") == "$28-$34/hr"


def test_salary_single_cued_figure():
    assert salary_from_text("Base salary is $135,000 annually.") == "$135k/yr"


def test_salary_ignores_non_pay_dollars():
    # A missing figure is honest; these must NOT be read as pay.
    assert salary_from_text("Compensation will be commensurate with experience.") == ""
    assert salary_from_text("We raised $2 billion in funding and serve 160 countries.") == ""
    assert salary_from_text("Refer a friend and get a $500 referral bonus!") == ""
    assert salary_from_text("") == ""


def test_naics_industry_lookup():
    assert naics_industry("541511") == "Professional, Scientific & Technical Services"
    assert naics_industry("622110") == "Health Care & Social Assistance"
    assert naics_industry("336411") == "Manufacturing"          # 33x all -> Manufacturing


def test_naics_industry_unknown_is_blank():
    assert naics_industry("") == ""
    assert naics_industry("99") == ""                            # not a real sector
    assert naics_industry(None) == ""


def test_a_dollar_sign_with_no_digits_is_not_a_salary_and_never_crashes():
    """2026-10-31 feed build crashed on a description with "$," next to a pay word: the
    pattern matched a figure made only of commas. No digits means no salary, never a crash."""
    from sourcing.ats import salary_from_text
    for text in ("The base salary is $, - $,", "salary range: $,,,", "Compensation: $ , to $ ,"):
        assert salary_from_text(text) == ""
    assert salary_from_text("The base salary is $, - $, or $120,000 per year") != ""


def test_salary_hourly_range_label_keeps_cents():
    # The Gap Retail Supervisor ad (careersite:www.gapinc.com:R225789), word for word: the card
    # said "No salary listed" because "Hourly Range" was not a pay cue, and $20.50 read as $20.
    jd = ("Can move around the stockroom and office and can lift up to 30 pounds. Hourly Range: "
          "$17.00 - $20.50 Employee pay will vary based on factors such as qualifications.")
    assert salary_from_text(jd) == "$17-$20.50/hr"
    assert salary_from_text("Starting pay $18.25 per hour.") == "$18.25/hr"
    assert salary_from_text("Wage range: $22 - $26 per hour.") == "$22-$26/hr"
    # a whole-dollar hourly range is unchanged
    assert salary_from_text("Pay range $28 - $34 / hour depending on experience.") == "$28-$34/hr"
    # "hourly" alone near a dollar figure that is not pay still does not count
    assert salary_from_text("We pay hourly employees weekly. Raised $40 million in funding.") == ""
