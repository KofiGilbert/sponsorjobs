"""A made-up person for the exact line checker's agreement test (tests/test_livefit.py). Nobody
here is real; every name and number is invented. The bullets cover one, two and three lines, the
TeX special characters, ligatures, curly quotes, accents and a very long word."""

from __future__ import annotations

import copy

# Base bullets: short, one full line, two lines, three lines.
LONG = ("Rebuilt the SQL and Python ETL that feeds the finance warehouse in Snowflake, cutting the "
        "nightly load from four hours to fifty minutes and giving analysts fresh data each morning "
        "for the weekly forecast, the board pack and the regional sales reviews across the company")

EDGE = [
    # TeX specials, escaped by the assembler exactly as on the page
    "Cut vendor costs 25% & saved $40,000 for team #3 by rewriting the data_pipeline jobs "
    "with {templated} configs, ~5 retries and x^2 backoff on C:\\jobs",
    # ligatures (ff, fi, fl, ffi, ffl) and curly / straight quotes
    "Led an efficient office workflow for fifty affiliated firms, shuffling offline flows; "
    "the company\u2019s \u201cfast lane\u201d cut \"official\" waiting by a fifth",
    # accents and other Latin-1 letters
    "Coordinated with Soci\u00e9t\u00e9 G\u00e9n\u00e9rale and M\u00fcller GmbH on caf\u00e9 "
    "r\u00e9sum\u00e9 reviews, na\u00efve Bayes tests and a S\u00e3o Paulo pilot",
    # a very long unbreakable word
    "Shipped Internationalizationmicroservicesframeworkconfigurationautomationtoolkit "
    "to production",
]

PERSON = {
    "identity": {"name": "Rina Testwell", "email": "rina.test@example.com",
                 "phone": "(555) 010-3000", "address": "Columbus, OH",
                 "linkedin": "linkedin.com/in/rina-test", "github": "github.com/rina-test"},
    "summary": ("Data analyst with six years of reporting, forecasting and pipeline work for "
                "finance and operations teams, known for dashboards people actually open."),
    "education": [{"school": "Lakeside State University", "location": "Columbus, OH",
                   "degree": "Bachelor of Science in Statistics", "date": "May 2018",
                   "courses": "Regression, Time Series, Databases"}],
    "skills": {"Analytics & BI": "SQL, Power BI, Tableau, Excel",
               "Data & Automation": "Python, pandas, Airflow, dbt",
               "Methods": "Forecasting, A/B Testing, Statistics"},
    "experience": [
        {"org": "Northwind Retail", "location": "Columbus, OH", "roles": [
            {"title": "Senior Data Analyst", "dates": "March 2021 - Present", "bullets": [
                "Built Power BI dashboards tracking weekly sales and margin for 120 stores, "
                "used by every regional manager",
                LONG,
                EDGE[0],
                EDGE[1],
            ]}]},
        {"org": "Contoso Logistics", "location": "Dayton, OH", "roles": [
            {"title": "Business Analyst", "dates": "June 2018 - February 2021", "bullets": [
                EDGE[2],
                EDGE[3],
                "Automated freight cost reporting with SQL, saving ten hours a week",
            ]}]},
    ],
    "projects": [
        {"org": "Budget Lens", "link": "github.com/rina-test/budget-lens", "bullets": [
            "Built a Python app that turns city budget PDFs into searchable tables for "
            "residents and reporters, with 2,000 monthly users"]},
    ],
    "extracurricular": [
        {"title": "Data Club Mentor", "date": "2019 - Present", "bullets": [
            "Teach SQL and Excel basics to adult learners on weekday evenings"]},
    ],
    "certifications": ["Tableau Desktop Specialist (2022)"],
    "interests": "Chess, trail running, community radio",
}


def person(**over) -> dict:
    p = copy.deepcopy(PERSON)
    p.update(over)
    return p
