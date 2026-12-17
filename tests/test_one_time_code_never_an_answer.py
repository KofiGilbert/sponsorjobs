"""(2026-12-17, careers.walmart.com) The six boxes of an emailed sign-in code were saved as the
answers to "Digit 2 of 6" ... "Digit 6 of 6", offered again on later forms and listed under Needs a
look. A one-time code is never an answer: never saved, never used, never asked about."""
from __future__ import annotations

import sqlite3
import time

import pytest

from autoapply import answers as A
from applicant import learned as L


@pytest.mark.parametrize("q", ["Digit 2 of 6", "Digit 6 of 6", "Character 3 of 6", "Enter verification code",
                               "One-time code", "SMS code", "Security code"])
def test_a_code_box_is_a_one_time_code(q):
    assert A.one_time_code(A.normalize(q))
    assert A.unusable(A.normalize(q), "4")


@pytest.mark.parametrize("q", ["Zip code", "Postal code", "Area code", "Country code", "Phone number",
                               "Employment eligibility verification", "Security clearance", "8-digit employee ID",
                               "Middle initial"])
def test_real_questions_stay_answers(q):
    assert not A.one_time_code(A.normalize(q))


def test_never_saved_and_an_old_row_is_never_used(tmp_path):
    lib = A.AnswerLibrary(tmp_path / "answers.db")
    assert lib.save("Digit 2 of 6", "5") is None
    # a row an older version saved stays visible to delete, but is never handed out
    lib.conn.execute("INSERT INTO answers (key, question, answer, source, created_at, updated_at, last_used, uses)"
                     " VALUES (?,?,?,?,?,?,?,?)", (A.normalize("Digit 2 of 6"), "Digit 2 of 6", "5", "you",
                                                   time.time(), time.time(), 0, 2))
    lib.conn.commit()
    assert lib.lookup("Digit 2 of 6") is None
    assert lib.save("Zip code", "60616") is not None and lib.lookup("Zip code")["answer"] == "60616"


def test_never_learned_and_never_asked_about():
    assert L.never("Digit 2 of 6") and L.never("Character 3 of 6")
    assert not L.never("Zip code")

    class St:
        def __init__(self, rows):
            self.rows = rows

        def meta(self, *a, **k):
            return None

    rows = [{"id": "a", "question": "Digit 2 of 6", "value": "5"}, {"id": "b", "question": "Preferred shift", "value": "Night"}]
    orig = L._pending_load
    try:
        L._pending_load = lambda st: st.rows
        assert [h["id"] for h in L.pending(St(rows))] == ["b"]
    finally:
        L._pending_load = orig


def test_the_page_refuses_code_boxes_by_shape_too():
    from pathlib import Path
    js = (Path(__file__).resolve().parents[1] / "extension/autofill_core.js").read_text(encoding="utf-8")
    # (2026-12-17) the split-box test has its own name, so it no longer hides the one-box code test
    assert "function codeBox(el)" in js and "function splitCodeBox(el)" in js
    assert "if (codeBox(el) || splitCodeBox(el)) return true;" in js
    assert js.count("function codeBox(el)") == 1
    assert "\\bdigit \\d+\\b" in js
