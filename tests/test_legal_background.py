"""Immigration and background questions by meaning (2026-11-26, autoapply/legalai.py).

On Axon the app left "Are you an alien who has been admitted to the United States under a
nonimmigrant visa?" for the person although their saved work authorization answers it. Now:

  * a work-authorization or immigration question the rules left open is answered from the saved
    work authorization, the model mapping question and options to it;
  * a background question (convictions, court orders, fugitive...) is NEVER filled without the
    person's own saved answer to a question with the same meaning, whatever the model says;
  * answers to background questions are saved when the person submits a form (the engine keeps
    only those the model reads as background, and only a value that is one of the options),
    shown in Memory with Edit and Forget, and not used while "Always ask me" is on.
Offline: FakeLLM, the model is a stub that records what it was sent. Made-up values only.
"""
from __future__ import annotations

import importlib
import json

import pytest

from autoapply import legalai

ALIEN = "Are you an alien who has been admitted to the United States under a nonimmigrant visa? (i.e. H-1B, TN, F1)"
FELONY = "Have you ever been convicted in any court of a felony?"
OPT = {"countries": {"US": {"status": "f1_opt", "authorized": "Yes", "sponsor_now": "No", "sponsor_future": "Yes"}}}


class Model:
    def __init__(self, topic, pick, kind="nonimmigrant", basis=1):
        self.topic, self.pick, self.kind, self.basis, self.calls = topic, pick, kind, basis, []

    def __call__(self, system, user):
        self.calls.append(user)
        t = self.topic(user) if callable(self.topic) else self.topic
        p = self.pick(user) if callable(self.pick) else self.pick
        return json.dumps({"topic": t, "pick": p, "kind": self.kind, "basis": self.basis})


@pytest.fixture
def model(tmp_path):
    def make(topic, pick, **kw):
        m = Model(topic, pick, **kw)
        legalai.configure(tmp_path / "legal.json", model=m)
        return m
    yield make
    legalai.configure(None, None)


def test_work_authorization_from_the_saved_profile(model):
    m = model("work_authorization", 1)
    v, topic = legalai.pick(ALIEN, ["Yes", "No"], "In the US: F-1 student on OPT, authorized to work now.", [])
    assert (v, topic) == ("Yes", "work_authorization")
    assert "F-1 student on OPT" in m.calls[0] and ALIEN in m.calls[0]
    # cached: the same question, options and facts cost nothing again
    legalai.pick(ALIEN, ["No", "Yes"], "In the US: F-1 student on OPT, authorized to work now.", [])
    assert len(m.calls) == 1


def test_a_background_question_is_never_filled_from_nothing(model):
    m = model("background", 2)                              # the model "picks" No with nothing saved
    v, topic = legalai.pick(FELONY, ["Yes", "No"], "In the US: F-1 student on OPT.", [])
    assert v is None and topic == "background"
    assert "Saved background answers: (none)" in m.calls[0]


def test_a_background_question_takes_the_saved_answer_with_the_same_meaning(model):
    model("background", 2)
    saved = [("Have you been convicted of a felony in any court?", "No")]
    v, topic = legalai.pick(FELONY, ["Yes", "No"], "", saved)
    assert (v, topic) == ("No", "background")


def test_parse_is_strict():
    assert legalai.parse("nothing", ["Yes", "No"]) == (None, "other")
    assert legalai.parse('{"topic": "weird", "pick": 1}', ["Yes", "No"]) == (None, "other")
    assert legalai.parse('{"topic": "background", "pick": 3}', ["Yes", "No"]) == (None, "background")
    assert legalai.parse('{"topic": "work_authorization", "pick": 2}', ["Yes", "No"]) == ("No", "work_authorization")


# ---------------------------------------------------------------------------------- the engine
@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    yield A, A.app.test_client()
    legalai.configure(None, None)


def _fields(*qs):
    return [{"ref": f"q{i}", "label": q, "type": "select", "required": True, "options": ["Yes", "No"]} for i, q in enumerate(qs)]


def test_the_plan_answers_the_immigration_question_and_never_a_background_one_from_nothing(client, monkeypatch):
    A, c = client
    m = Model(lambda u: "background" if "felony" in u else "work_authorization",
              lambda u: 2 if "felony" in u else 1)
    legalai.configure(A._DATA / "legal.json", model=m)
    monkeypatch.setattr(A, "_legal_facts", lambda lib=None: ("In the US: F-1 student on OPT, authorized to work now.", []))
    monkeypatch.setattr(A, "_work_auth", lambda: OPT)
    r = c.post("/api/autoapply/plan", json={"url": "https://job-boards.greenhouse.io/acme/jobs/1", "fields": _fields(ALIEN, FELONY)},
               headers={"X-Tailor-Extension": "1"}).get_json()
    ops = {o["ref"]: o for o in r.get("ops") or []}
    left = [x["ref"] for x in r.get("left") or []]
    assert "q1" not in ops and "q1" in left                 # the felony question: the person's
    if "q0" in ops:                                         # the immigration question: from the profile
        assert ops["q0"]["text"] == "Yes" and ops["q0"]["from"] == "workauth"
    else:
        pytest.fail(f"the immigration question was left: {r}")


def test_background_answers_are_saved_on_submit_shown_and_edited(client):
    A, c = client
    m = Model(lambda u: "background" if "felony" in u.lower() else "other", 0)
    legalai.configure(A._DATA / "legal.json", model=m)
    r = c.post("/api/autoapply/background/capture", json={"record_id": 1, "url": "https://x.test/apply", "items": [
        {"question": FELONY, "value": "No", "options": ["Yes", "No"]},
        {"question": "How did you hear about us?", "value": "LinkedIn", "options": ["LinkedIn", "Other"]},
        {"question": "Have you ever been convicted of a felony offence?", "value": "Maybe", "options": ["Yes", "No"]},
    ]}).get_json()
    assert r == {"ok": True, "saved": 1}
    page = c.get("/api/memory/page").get_json()
    rows = page["background"]
    assert [x["label"] for x in rows] == [FELONY] and rows[0]["value"] == "No"
    # never under Other answers as well
    assert page["others"] == 0
    # edit and forget
    page = c.post("/api/memory/answer", json={"key": rows[0]["key"], "value": "Yes"}).get_json()
    assert page["background"][0]["value"] == "Yes"
    page = c.post("/api/memory/forget", json={"id": rows[0]["id"]}).get_json()
    assert page["background"] == []


def test_a_submitted_answer_never_replaces_a_saved_one(client):
    A, c = client
    legalai.configure(A._DATA / "legal.json", model=Model(lambda u: "background", 0))
    send = lambda v: c.post("/api/autoapply/background/capture", json={"url": "https://x.test/apply", "items": [
        {"question": FELONY, "value": v, "options": ["Yes", "No"]}]}).get_json()
    assert send("No") == {"ok": True, "saved": 1}
    assert send("No") == {"ok": True, "saved": 0}        # the same answer: nothing new
    assert send("Yes") == {"ok": True, "saved": 0}       # another one waits for their yes
    assert A._legal_facts()[1] == [(FELONY, "No")]
    from applicant import learned
    st = A._brain()
    if st is not None:
        assert [(p["value"], p["why"]) for p in learned.pending(st)] == [("Yes", "replaces")]


def test_always_ask_me_keeps_the_saved_background_answers_out(client):
    A, c = client
    lib = A._answer_lib()
    try:
        lib.save(legalai.BG_PREFIX + FELONY, "No", "you")
    finally:
        lib.close()
    _wa, bg = A._legal_facts()
    assert bg == [(FELONY, "No")]
    page = c.post("/api/memory/background-ask", json={"on": True}).get_json()
    assert page["bg_always_ask"] is True
    assert A._legal_facts()[1] == []


# ------------------------------------------------------------- the model's pick is checked in code
def test_a_work_authorization_pick_that_contradicts_the_saved_profile_is_not_used(model):
    """The model says "No" to the nonimmigrant question, but the saved status is F-1 OPT."""
    model("work_authorization", 2)
    v, topic = legalai.pick(ALIEN, ["Yes", "No"], "In the US: F-1 student on OPT.", [], wa=OPT)
    assert v is None and topic == "work_authorization"


def test_a_work_authorization_pick_with_no_named_fact_is_not_used(model):
    model("work_authorization", 1, kind="")
    assert legalai.pick(ALIEN, ["Yes", "No"], "In the US: F-1 student on OPT.", [], wa=OPT)[0] is None


def test_a_work_authorization_pick_the_profile_cannot_settle_is_not_used(model):
    model("work_authorization", 1, kind="citizen")
    assert legalai.pick("Are you a citizen of Freedonia?", ["Yes", "No"], "", [], wa={})[0] is None


def test_a_work_authorization_pick_that_agrees_with_the_profile_is_used(model):
    model("work_authorization", 1)
    assert legalai.pick(ALIEN, ["Yes", "No"], "In the US: F-1 student on OPT.", [], wa=OPT)[0] == "Yes"


def test_a_background_pick_must_say_what_the_saved_answer_says(model):
    model("background", 1)                                  # "Yes", though the saved answer is No
    saved = [("Have you been convicted of a felony in any court?", "No")]
    assert legalai.pick(FELONY, ["Yes", "No"], "", saved)[0] is None


def test_a_background_pick_must_rest_on_a_saved_answer_about_the_same_subject(model):
    model("background", 2, basis=1)
    saved = [("Have you been terminated from a previous employer?", "No")]
    assert legalai.pick(FELONY, ["Yes", "No"], "", saved)[0] is None
    model("background", 2, basis=None)
    assert legalai.pick(FELONY, ["Yes", "No"], "", [("Have you been convicted of a felony?", "No")])[0] is None


# ------------------------------------------- the question's own words name the fact it is answered from
CITIZEN = "Do you hold U.S. citizenship by birth or naturalization?"
CITIZEN_WA = {"countries": {"US": {"status": "us_citizen"}}}
GREEN_WA = {"countries": {"US": {"status": "green_card"}}}
YN = ["Yes", "No"]


def _wa_pick(model, question, pick, kind, wa=OPT, options=None, **kw):
    legalai.configure(None, model=model("work_authorization", pick, kind=kind))      # nothing cached between picks
    return legalai.pick(question, options or YN, "In the US: F-1 student on OPT.", [], wa=wa, **kw)[0]


@pytest.mark.parametrize("question, kind", [
    (CITIZEN, "authorized"), (CITIZEN, "sponsor_future"),
    ("Do you have a green card?", "authorized"), ("Are you a lawful permanent resident?", "sponsor_any"),
    ("Is employer sponsorship something you would need later on?", "authorized"),
    ("\u00bfEs usted ciudadano de los Estados Unidos?", "authorized"),
    ("Do you possess clearance to begin?", "authorized"),              # names no such fact
])
def test_the_named_fact_must_be_the_one_the_question_asks(model, question, kind):
    assert _wa_pick(model, question, 1, kind) is None


def test_the_matching_fact_still_answers(model):
    assert _wa_pick(model, CITIZEN, 2, "citizen") == "No"
    assert _wa_pick(model, CITIZEN, 1, "citizen", wa=CITIZEN_WA) == "Yes"
    assert _wa_pick(model, CITIZEN, 1, "citizen", wa=GREEN_WA) is None
    assert _wa_pick(model, "Do you have a green card?", 1, "pr", wa=GREEN_WA) == "Yes"
    assert _wa_pick(model, "Is employer sponsorship something you would need later on?", 1, "sponsor_future") == "Yes"
    assert _wa_pick(model, "Would a U.S. employer have to sponsor you at present?", 2, "sponsor_now") == "No"
    assert _wa_pick(model, "Tell us your immigration situation", 1, "status", options=["F-1 (OPT/CPT)", "H-1B"]) == "F-1 (OPT/CPT)"


@pytest.mark.parametrize("question, pick, kind", [
    ("Are you not a U.S. citizen?", 2, "citizen"),                      # asked the other way round
    ("Is your spouse a U.S. citizen?", 2, "citizen"),                   # someone else
    ("Have you ever been a U.S. citizen?", 2, "citizen"),               # another time
    ("Have you applied for U.S. citizenship?", 2, "citizen"),
    ("Would you need sponsorship at present?", 1, "sponsor_future"),    # now, not later
    ("Are you a U.S. citizen or in need of sponsorship?", 2, "citizen"),  # two facts in one
])
def test_a_question_the_fact_does_not_settle_is_left(model, question, pick, kind):
    assert _wa_pick(model, question, pick, kind) is None


def test_an_option_that_states_another_fact_is_not_used(model):
    opts = ["I am a U.S. citizen", "I am authorized to work"]
    assert _wa_pick(model, "Which describes your right to work in the US?", 1, "authorized", options=opts) is None
    assert _wa_pick(model, "Which describes your right to work in the US?", 2, "authorized", options=opts) == opts[1]


def test_a_legal_question_is_never_answered_from_the_work_history(model):
    for q in ("Are you authorized to work for Acme?", "Have you been convicted of a crime against Acme?"):
        model("employer_history", 2)
        assert legalai.pick(q, YN, "", [], wa=OPT, history="Acme appears in none of the jobs", history_no=True)[0] is None


@pytest.mark.parametrize("question, saved", [
    ("Have you ever been convicted of a felony?", "Have you ever been convicted of a misdemeanor?"),
    ("Have you ever been convicted of a misdemeanor?", "Have you ever been convicted of a felony?"),
    ("Have you ever been convicted of a felony or misdemeanor?", "Have you ever been convicted of a felony?"),
    ("Have you ever been convicted of a felony?", "Have you ever been arrested for or charged with a felony?"),
    ("Have you ever been convicted of a crime?", "Have you ever been convicted of a misdemeanor?"),
    ("Have you ever been convicted of a felony?", "Have you been convicted of a felony in the last 7 years?"),
    ("Can you certify that you have not been convicted of a felony?", "Have you ever been convicted of a felony?"),
    ("Are you prohibited from possessing a firearm?", "Are you legally able to possess a firearm?"),
    ("Has anyone in your household been convicted of a felony?", "Have you ever been convicted of a felony?"),
    ("Have you been discharged from a previous employer?", "Have you been discharged from the military?"),
])
def test_a_saved_background_answer_only_answers_the_same_kind_of_question(model, question, saved):
    model("background", 2)
    assert legalai.pick(question, YN, "", [(saved, "No")])[0] is None


@pytest.mark.parametrize("question, saved", [
    ("Have you ever been convicted of a felony offence?", FELONY),
    ("Have you been convicted of a felony in the past seven (7) years?", "Were you convicted of a felony in the last 7 years?"),
    ("Have you been convicted of a felony in the last 7 years?", "Have you ever been convicted of a felony?"),   # never: not then either
    ("Are you a fugitive from justice?", "Are you now a fugitive from justice?"),
    ("Are you prohibited from possessing a firearm?", "Are you barred from having a firearm?"),
])
def test_a_saved_background_answer_answers_the_same_question_in_other_words(model, question, saved):
    model("background", 2)
    assert legalai.pick(question, YN, "", [(saved, "No")])[0] == "No"


def test_a_yes_at_any_time_says_nothing_about_a_shorter_time(model):
    model("background", 1)
    assert legalai.pick("Have you been convicted of a felony in the last 7 years?", YN, "",
                        [("Have you ever been convicted of a felony?", "Yes")])[0] is None


def test_the_jobs_country_decides_when_the_question_names_none(model):
    q = "Do you hold citizenship here?"
    assert _wa_pick(model, q, 1, "citizen", wa=CITIZEN_WA) == "Yes"
    assert _wa_pick(model, q, 1, "citizen", wa=CITIZEN_WA, job_country="CA") is None
