"""The person's own past role with the employer, from the work history (2026-12-14, Primerica).

Primerica's "Application Questions" left "Are you an active or former Primerica Agent?" and "Are you
now or have you ever been a supplier of goods and services for Primerica?" for the person although
"Were you ever previously employed by Primerica?" was answered No from the work history (Primerica
is in none of their jobs). Now a choice question that names the employer is read by meaning
(autoapply/legalai.py, topic employer_history) with that work history: No when the history shows
the employer nowhere. Never a Yes from here, and nothing without that verdict. The export-control
question (citizenship of Cuba, Iran...) stays the person's. Offline: the model is a stub that
answers as the prompt's facts say. Made-up values only.
"""
from __future__ import annotations

import importlib
import json

import pytest

from autoapply import legalai

AGENT = "Are you an active or former Primerica Agent?"
SUPPLIER = "Are you now or have you ever been a supplier of goods and services for Primerica?"
EMPLOYED = "Were you ever previously employed by Primerica?"
EXPORT = ("Certain positions may involve access to information and technology subject to export controls under "
          "U.S. law. Are you a citizen, national, or resident of Cuba, Iran, North Korea, Syria, or the Crimea region?")
HISTORY = "Primerica appears in none of the person's jobs on their resume and saved profile."


class Model:
    """The model, as a stub: a question about the person's own role with the employer is
    employer_history, answered with the row the saved work history says (No when the history shows
    the employer nowhere, 0 with no history); anything else is other, 0. ``say`` overrides the row."""

    def __init__(self, say=None):
        self.calls, self.say = [], say

    def __call__(self, system, user):
        self.calls.append(user)
        q = user.split("\n")[0]
        opts = [ln.split(". ", 1)[1] for ln in user.split("Options:")[1].split("Saved work authorization")[0].strip().splitlines()]
        if "Agent" in q or "supplier" in q:
            want = self.say or ("No" if "appears in none" in user else "")
            p = opts.index(want) + 1 if want in opts else 0
            return json.dumps({"topic": "employer_history", "pick": p, "kind": "", "basis": 0})
        return json.dumps({"topic": "other", "pick": 0, "kind": "", "basis": 0})


@pytest.fixture
def model(tmp_path):
    def make(**kw):
        m = Model(**kw)
        legalai.configure(tmp_path / "legal.json", model=m)
        return m
    yield make
    legalai.configure(None, None)


def test_no_from_a_history_that_shows_the_employer_nowhere(model):
    m = model()
    assert legalai.pick(AGENT, ["Yes", "No"], "", [], history=HISTORY, history_no=True) == ("No", "employer_history")
    assert "Saved work history: " + HISTORY in m.calls[0]
    assert legalai.pick(SUPPLIER, ["Yes", "No"], "", [], history=HISTORY, history_no=True) == ("No", "employer_history")


def test_never_a_yes_and_never_without_the_verdict(model):
    model(say="Yes")
    assert legalai.pick(AGENT, ["Yes", "No"], "", [], history=HISTORY, history_no=True) == (None, "employer_history")
    model(say="No")
    # the model says No but no history verdict stands behind it (a resume that lists the employer, or none)
    assert legalai.pick(AGENT, ["Yes", "No"], "", [])[0] is None


# ---------------------------------------------------------------------------------- the engine
@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    assert A._brain() is not None
    from ui.records import CVRecords
    recs = CVRecords(A.DB_PATH)
    rid = recs.add("Analyst", "Primerica", 70, "", data={})
    recs.close()
    yield A, A.app.test_client(), rid
    legalai.configure(None, None)


def _plan(c, rid):
    yn = ["Yes", "No"]
    fields = [{"ref": r, "label": q, "type": "radio", "options": yn, "required": True}
              for r, q in (("a", AGENT), ("s", SUPPLIER), ("p", EMPLOYED), ("x", EXPORT))]
    return c.post("/api/autoapply/plan", json={"url": "https://primerica.wd1.myworkdayjobs.com/en-US/PRI/job/x/apply",
                                               "record_id": rid, "fields": fields},
                  headers={"X-Tailor-Extension": "1"}).get_json()


def test_primericas_agent_and_supplier_questions_are_no_from_the_history(app, monkeypatch):
    A, c, rid = app
    monkeypatch.setattr(A, "_worked_here", lambda company: ("No", "history"))   # Primerica in none of their jobs
    legalai.configure(A._DATA / "legal.json", model=Model())
    d = _plan(c, rid)
    ops = {o["ref"]: o for o in d.get("ops") or []}
    for r in ("a", "s", "p"):
        assert ops.get(r, {}).get("text") == "No" and ops[r]["from"] == "history", d
    # the export-control question stays the person's
    assert "x" not in ops and [x["ref"] for x in d["left"]] == ["x"], d


def test_no_history_verdict_no_answer_from_here(app, monkeypatch):
    A, c, rid = app
    monkeypatch.setattr(A, "_worked_here", lambda company: ("Yes", "confirm"))  # their resume lists it: asked first
    legalai.configure(A._DATA / "legal.json", model=Model(say="No"))
    d = _plan(c, rid)
    assert not [o for o in d.get("ops") or [] if o["ref"] in ("a", "s") and o["from"] == "history"], d
