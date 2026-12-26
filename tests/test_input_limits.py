"""Text from mail, job pages, job ads and page labels is read in time that grows with its size,
never with its square (or worse): each reader caps what it reads and its patterns are bounded."""

from __future__ import annotations

import time

import pytest


def _fast(fn, *a, limit=3.0):
    t = time.perf_counter()
    out = fn(*a)
    assert time.perf_counter() - t < limit, f"{fn.__name__} took too long"
    return out


@pytest.mark.parametrize("bad", ["<style" * 60_000, "<" * 300_000, "<li" * 100_000,
                                 "<li><p" * 60_000, "<script>" * 60_000])
def test_job_html_with_unclosed_tags(bad):
    from sourcing.ats import html_to_text
    _fast(html_to_text, "<p>Real words</p>" + bad)


@pytest.mark.parametrize("unit", ["<br>", "\n", "\\n", "*", "a**", "</p>\n", "&nbsp;\n", "\u2022\n", "<li> ", "<script a", "$"])
def test_long_runs_of_one_mark_in_a_job_page(unit):
    from sourcing.ats import html_to_text
    from sourcing.careersite import extract_jobposting
    from sourcing.liveness import closed_phrase, has_job_posting, page_text
    bad = "<p>Real words</p>a" + unit * (400_000 // len(unit)) + "x>"
    assert "Real words" in _fast(html_to_text, bad)
    assert _fast(closed_phrase, _fast(page_text, bad)) == ""
    assert _fast(has_job_posting, bad) is False and _fast(extract_jobposting, bad) is None


def test_a_number_entity_too_long_to_be_a_character():
    from sourcing.ats import html_to_text
    assert html_to_text("<p>Pay &#36;20</p>&#" + "9" * 5000 + "; end") == "Pay $20\n\ufffd end"


def test_the_spacing_and_bold_rules_read_as_before():
    from sourcing.ats import html_to_text
    assert html_to_text("Duties\n\n\n\n\u2022 One\n\n\u2022 Two\n\n\n\nEnd") == "Duties\n\u2022 One\n\u2022 Two\n\nEnd"
    assert html_to_text("**Bold** and ***strong*** and 2 ** 3") == "Bold and strong and 2 ** 3"


def test_job_posting_blocks_are_found_as_before():
    from sourcing.careersite import extract_jobposting
    from sourcing.liveness import has_job_posting
    post = '{"@type": "JobPosting", "title": "Analyst"}'
    page = ('<script src="a.js"></script><script>var a = "<script";</script><SCRIPT id="x" type="application/ld+json" data-a>'
            + post + "</Script>")
    assert has_job_posting(page) and extract_jobposting(page)["title"] == "Analyst"
    assert not has_job_posting("<script type='application/ld+json'>{\"@type\": \"Person\"}</script><script>" + post + "</script>")
    assert not has_job_posting("<script type='application/ld+json'>" + post)


def test_job_html_still_reads_as_before():
    from sourcing.ats import html_to_text
    out = html_to_text("<div><style>.a{}</style><script>x()</script><ul><li><p>One</p></li>"
                       "<li>Two</li></ul><p>Done <b>now</b></p></div>")
    assert "x()" not in out and ".a{}" not in out
    assert "• One" in out and "• Two" in out and "Done now" in out


def test_liveness_page_text_with_unclosed_head_tags():
    from sourcing.liveness import page_text
    out = _fast(page_text, "<head><title>t</title></head><p>This job is no longer available</p>" + "<head" * 200_000)
    assert "no longer available" in out


def test_tacked_on_list_check_on_a_long_comma_run():
    from tailoring.filler import tacked_on_terms
    cand = "Built pipelines for Acme, " + ", ".join(["a"] * 40) + ";"
    _fast(tacked_on_terms, "Built pipelines for Acme.", cand)
    hits = tacked_on_terms("Built data pipelines for reporting.",
                           "Built data pipelines for reporting, Python, Airflow and Snowflake.")
    assert hits                                        # the tacked-on list is still caught


def test_acronym_pairs_on_a_long_word():
    from tailoring.keywords import acronym_pairs, extract_jd_terms, skill_terms
    long_jd = "a" * 200_000
    _fast(acronym_pairs, long_jd)
    _fast(extract_jd_terms, long_jd)
    _fast(skill_terms, long_jd)
    assert acronym_pairs("Experience with Large Language Models (LLMs) is a plus.") == \
        {"large language models": "llm"}


def test_agent_labels_are_cut_before_matching():
    from autoapply.answers import clean_label, normalize
    _fast(normalize, "are you " + "x " * 200_000 + " legal age to work")
    assert len(clean_label("Why? " * 10_000)) <= 300
    assert normalize("Are you at least 18 years of age?") == "@over_18"
