"""A list with no row for the planned answer: the closest TRUE row (2026-12-14, Primerica's Workday).

Primerica's required "How Did You Hear About Us?" lists Campus Recruiting, Career Builder, Corporate
Website, Dice, "I am a current employee", ..., Twitter, and no "Other". The plan's answer ("Other":
found in SponsorJobs, which no list names) was on no row, so the field went to the person. Now the
engine asks the model for the closest TRUE row from what code knows about this application
(autoapply/closest.py): the job came from Primerica's own Workday careers site, so "Corporate
Website". A row only counts when it rests on one of those facts; no row true, the field stays the
person's with the row the model would suggest. Offline: the model is a stub that reads the prompt
the way an honest applicant would. Made-up values only.

tests/js/test_closest_choice.js drives the walk with the reply this route gives.
"""
from __future__ import annotations

import importlib
import json
import re

import pytest

from autoapply import closest

HEAR = "How Did You Hear About Us?"
PRIMERICA = ["Campus Recruiting", "Career Builder", "Corporate Website", "Dice", "I am a current employee",
             "I am a former Primerica employee", "I know someone at the company.", "Indeed", "Job Fair", "Linked In",
             "Monster", "Primerica Representative", "Recruiting Event", "Simply Hired", "Twitter"]
JOB = "https://primerica.wd1.myworkdayjobs.com/en-US/PRI/job/Duluth-GA/Analyst_R0001"
APPLY = "https://primerica.wd1.myworkdayjobs.com/en-US/PRI/job/Duluth-GA/Analyst_R0001/apply/applyManually"


class Honest:
    """The model, as a stub: a row is taken only when a numbered fact says it (the employer's own
    careers site is its corporate website; a board the facts name is that board); none: 0, with the
    closest row suggested."""

    def __init__(self, suggest: str = ""):
        self.calls, self.suggest = [], suggest

    def __call__(self, system, user):
        self.calls.append((system, user))
        choices = re.findall(r"^(\d+)\. (.+)$", user.split("Choices:")[1].split("Facts:")[0], re.M)
        facts = re.findall(r"^(\d+)\. (.+)$", user.split("Facts:")[1].split("Limits:")[0], re.M)
        for fn, ft in facts:
            if "own careers website" in ft:
                for cn, ct in choices:
                    if re.search(r"corporate website|company website|our web ?site", ct, re.I):
                        return json.dumps({"pick": int(cn), "basis": int(fn), "closest": 0})
            m = re.search(r"listed this job from ([A-Za-z]+)\.$", ft)
            if m:
                for cn, ct in choices:
                    if re.sub(r"\W", "", ct).lower() == m.group(1).lower():
                        return json.dumps({"pick": int(cn), "basis": int(fn), "closest": 0})
        near = next((int(cn) for cn, ct in choices if ct == self.suggest), 0)
        return json.dumps({"pick": 0, "basis": 0, "closest": near})


@pytest.fixture
def model(tmp_path):
    def make(m):
        closest.configure(tmp_path / "closest.json", model=m)
        return m
    yield make
    closest.configure(None, None)


def _facts(source="workday", job=JOB, apply=APPLY, worked=None):
    return closest.heard_facts(job_source=source, job_url=job, apply_url=apply, company="Primerica", worked_here=worked)


def test_the_facts_say_where_the_job_came_from_and_what_nothing_supports():
    fx = _facts()
    usable = [t for t, ok in fx if ok]
    limits = [t for t, ok in fx if not ok]
    assert any("Primerica's own careers website (primerica.wd1.myworkdayjobs.com)" in t for t in usable)
    assert any("applying on primerica.wd1.myworkdayjobs.com" in t for t in usable)
    # a relationship or a referral is never a fact a pick may rest on
    assert any("works or has worked at Primerica" in t for t in limits)
    assert any("referred" in t for t in limits)
    # a job from a board names the board; records that say they worked there make it a fact
    assert any("listed this job from LinkedIn" in t for t, ok in _facts(source="linkedin") if ok)
    assert any("worked at Primerica before" in t for t, ok in _facts(worked=("Yes", "history")) if ok)
    assert not any("worked at Primerica before" in t for t, ok in _facts(worked=("Yes", "confirm")) if ok)


def test_primerica_corporate_website_for_a_job_from_its_own_workday_site(model):
    m = model(Honest())
    assert closest.pick(HEAR, PRIMERICA, closest.HEARD_PLANNED, _facts()) == ("Corporate Website", None)
    system, user = m.calls[0]
    assert "TRUE" in system and HEAR in user and "Corporate Website" in user and "Limits:" in user
    # cached: the same question, rows and facts cost nothing again
    closest.pick(HEAR, PRIMERICA, closest.HEARD_PLANNED, _facts())
    assert len(m.calls) == 1


def test_no_true_row_leaves_it_with_a_suggestion(model):
    model(Honest(suggest="Job Fair"))
    rows = ["I am a current employee", "I know someone at the company.", "Primerica Representative", "Job Fair"]
    assert closest.pick(HEAR, rows, closest.HEARD_PLANNED, _facts()) == (None, "Job Fair")


def test_a_pick_that_rests_on_no_fact_is_never_taken(model):
    model(lambda s, u: json.dumps({"pick": 5, "basis": 0, "closest": 0}))       # "I am a current employee", no basis
    assert closest.pick(HEAR, PRIMERICA, closest.HEARD_PLANNED, _facts()) == (None, "I am a current employee")
    assert closest.parse('{"pick": 3, "basis": 9}', PRIMERICA, 3) == (None, "Corporate Website")
    assert closest.parse("nothing", PRIMERICA, 3) == (None, None)
    closest.configure(None, None)
    assert closest.pick(HEAR, PRIMERICA, closest.HEARD_PLANNED, _facts()) == (None, None)   # no model: the person's


# ---------------------------------------------------------------------------------- the engine
@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    from ui.records import CVRecords
    recs = CVRecords(A.DB_PATH)
    rid = recs.add("Analyst", "Primerica", 70, "", data={"source_job": {"source": "workday", "url": JOB}})
    other = recs.add("Analyst", "Primerica", 70, "", data={})
    recs.close()
    yield A, A.app.test_client(), rid, other
    closest.configure(None, None)


def _plan(c, rid, options, url=APPLY):
    # the routine's one-field question, as wd_input.js planPicker sends it
    return c.post("/api/autoapply/plan", json={"url": url, "record_id": rid, "fields": [
        {"ref": "wdpick", "label": HEAR, "type": "select", "options": options, "required": True}]},
        headers={"X-Tailor-Extension": "1"}).get_json()


def test_the_plan_answers_primericas_list_with_corporate_website(app):
    A, c, rid, _other = app
    closest.configure(A._DATA / "closest.json", model=Honest())
    d = _plan(c, rid, PRIMERICA)
    ops = {o["ref"]: o for o in d.get("ops") or []}
    assert ops.get("wdpick", {}).get("text") == "Corporate Website", d
    assert ops["wdpick"]["from"] == "common_sense"
    assert not [x for x in d.get("left") or [] if x["ref"] == "wdpick"]


def test_the_plan_leaves_it_with_a_suggestion_when_no_row_is_true(app):
    A, c, _rid, other = app
    closest.configure(A._DATA / "closest.json", model=Honest(suggest="Job Fair"))
    rows = ["I am a current employee", "I know someone at the company.", "Primerica Representative", "Job Fair"]
    d = _plan(c, other, rows)
    assert not [o for o in d.get("ops") or [] if o["ref"] == "wdpick"], d
    left = [x for x in d.get("left") or [] if x["ref"] == "wdpick"]
    assert left and left[0].get("hold") and left[0].get("suggest") == "Job Fair", d


def test_a_list_with_other_keeps_the_owners_rule(app):
    # (2026-12-12, the owner) nothing saved and an "Other": Other, no model call
    A, c, rid, _other = app
    m = Honest()
    closest.configure(A._DATA / "closest.json", model=m)
    d = _plan(c, rid, ["LinkedIn", "Indeed", "Corporate Website", "Other"])
    ops = {o["ref"]: o for o in d.get("ops") or []}
    assert ops.get("wdpick", {}).get("text") == "Other", d
    assert not m.calls
