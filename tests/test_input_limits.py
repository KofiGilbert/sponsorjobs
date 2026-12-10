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


def test_reply_questions_on_a_long_unpunctuated_body():
    from inbox import replies
    msg = {"body": "Could you share your availability next week?\n\n" + "a " * 1_000_000}
    assert _fast(replies.extract_questions, msg) == ["Could you share your availability next week?"]
    assert _fast(replies.confirmed_time, {"subject": "x", "body": " " * 500_000}) == ""
    assert _fast(replies.own_text, "\n" * 500_000 + "from: " + "x" * 200_000) is not None


@pytest.mark.parametrize("bad", ["<style" * 60_000, "<" * 300_000, "<li" * 100_000,
                                 "<li><p" * 60_000, "<script>" * 60_000])
def test_job_html_with_unclosed_tags(bad):
    from sourcing.ats import html_to_text
    _fast(html_to_text, "<p>Real words</p>" + bad)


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


def test_mail_html_with_unclosed_tags():
    from inbox.mailbox import html_to_text
    _fast(html_to_text, "<script" * 50_000 + "<a " * 50_000)
    out = html_to_text('<style>p{}</style><p>Verify: <a href="https://acme.example/v?t=1">here</a></p>')
    assert "https://acme.example/v?t=1" in out and "p{}" not in out


def test_mail_sanitizer_with_deep_nesting():
    from inbox.sanitize import MAX_DEPTH, sanitize_html
    out = _fast(sanitize_html, "<b>" * 200_000 + "</i>" * 100_000)
    assert out.count("<b>") <= MAX_DEPTH
    assert sanitize_html("<p>Hi <b>there</b></p>") == "<p>Hi <b>there</b></p>"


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
