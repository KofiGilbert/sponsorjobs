"""(2026-12-11) Job matching moved out of the Telegram alerts into sourcing/fit.py when Telegram
was removed. These numbers were worked out by the old notify/alerts.py on the same inputs just
before the move: the match a person sees on Jobs, Home and the Tracker must not change."""
from sourcing.fit import match_percent, profile_targets, profile_titles, title_fit, too_thin_to_score

PROFILE = {"experience": [{"roles": [{"title": "Data Analyst"}, {"title": "Senior Product Manager"}]}],
           "projects": [{"title": "Churn model in Python"}], "target_titles": ["Analytics Engineer"],
           "skills": {"languages": ["Python", "SQL"], "tools": "Tableau, Airflow"}}


def test_profile_targets_unchanged():
    t = profile_targets(PROFILE)
    assert sorted(t["title_words"]) == ["analyst", "analytics", "churn", "data", "engineer", "manager",
                                        "model", "product", "python"]
    assert sorted(t["skill_words"]) == ["airflow", "python", "sql", "tableau"]
    assert profile_titles(PROFILE) == ["Data Analyst", "Senior Product Manager", "Churn model in Python",
                                       "Analytics Engineer"]


def test_title_fit_unchanged():
    t, titles = profile_targets(PROFILE), profile_titles(PROFILE)
    got = {x: title_fit(x, t, titles) for x in ("Data Analyst", "Senior Data Engineer",
                                                "Staff Machine Learning Engineer", "Barista", "")}
    assert got == {"Data Analyst": 1.0, "Senior Data Engineer": 1.0,
                   "Staff Machine Learning Engineer": 0.33, "Barista": 0.0, "": 0.0}
    assert title_fit("Data Analyst", {"title_words": set()}) is None


def test_match_percent_unchanged():
    cases = [
        (None, None, False),
        ({"total": 3, "ratio": 1.0}, None, True),
        ({"total": 5, "ratio": 0.8}, 80, False),
        ({"total": 6, "ratio": 0.5, "title_fit": 0.9}, 50, False),
        ({"total": 10, "ratio": 0.7, "required_total": 4, "required_covered": 2, "title_fit": 0.5}, 52, False),
        ({"total": 12, "ratio": 0.9, "required_total": 2, "required_covered": 0}, 90, False),
        ({"total": 7, "ratio": 1.0}, 95, False),
    ]
    for m, pct, thin in cases:
        assert match_percent(m) == pct, m
        assert too_thin_to_score(m) is thin, m
