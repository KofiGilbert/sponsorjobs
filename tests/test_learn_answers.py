"""Learn from your answers (2026-12-02, the owner: "for questions we never anticipated on job boards
we never visited before, the orb will keep learning my responses so that asking me repetitive
questions keeps getting less and less").

What the person answers on an application page is saved when they move on (applicant/learned.py,
POST /api/answers/learn): newest wins, history kept, Forget removes it. A later form that asks the
same thing, on any site and in other words, is filled from it, silently (the owner: learning and
reuse are never announced; the memory page lists learned answers with where they came from) (the normalized wording, and the
label mapper, which offers the person's own earlier questions as keys); a list is only ever given
the choice that says the same, else the field stays the person's. Never a password, a code, a card
or an id. Made-up data only; offline (FakeLLM and stub models)."""
from __future__ import annotations

import importlib
import json

import pytest

from applicant import learned as L
from applicant import mapper as MP
from applicant import migrate as M
from llm.base import FakeLLM

H = {"X-Tailor-Extension": "1"}
URL = "https://jobs.example-ats.com/acme/apply/123"


@pytest.fixture()
def st(tmp_path, monkeypatch):
    monkeypatch.delenv(M.ENV, raising=False)
    d = tmp_path / "data"
    d.mkdir()
    s = M.ensure(d)
    assert s is not None
    yield s
    M.forget_process_state(d)


@pytest.fixture()
def app(tmp_path, monkeypatch):
    monkeypatch.delenv(M.ENV, raising=False)
    data = tmp_path / "data"
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(data))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    A._memory().save("default", {"identity": {"name": "Avery Example", "email": "avery@example.com"}}, {}, [])
    assert A._brain() is not None
    yield A, A.app.test_client()
    M.forget_process_state(data)


def _learn(c, items, url=URL, step="Application questions"):
    r = c.post("/api/answers/learn", json={"url": url, "step": step, "items": items}, headers=H)
    assert r.status_code == 200
    return r.get_json()


def _plan(c, fields, url="https://boards.example-two.com/globex/jobs/9"):
    return c.post("/api/autoapply/plan", json={"url": url, "fields": fields}, headers=H).get_json()


def _lib_rows(A):
    lib = A._answer_lib()
    try:
        return lib.list()
    finally:
        lib.close()


class _Topics:
    """No model in these tests: a choice question's topic is "other" unless a test says so."""
    def __init__(self, said=None):
        self.said = said or {}

    def __call__(self, q, opts):
        return self.said.get(q, "other")


# --------------------------------------------------------------------------- save, merge, history
def test_saved_with_where_it_came_from_and_newest_wins_with_history(st):
    from applicant.library import BrainLibrary
    lib = BrainLibrary(st)
    got = L.learn(lib, [{"question": "Which shift do you prefer?", "kind": "select",
                         "options": ["Day", "Night", "Either"], "value": "Day"}],
                  url="https://www.jobs.example-ats.com/x", step="Questions")
    assert [g["question"] for g in got] == ["Which shift do you prefer?"]
    f = st.q("SELECT * FROM fact WHERE store='answers.db' AND status='active' AND question LIKE 'Which shift%'")[0]
    assert f["source"] == "you" and f["source_ref"] == "learned:jobs.example-ats.com|Questions"
    assert L.parse_ref(f["source_ref"]) == {"site": "jobs.example-ats.com", "step": "Questions"}
    # the same answer again: nothing new to learn
    assert L.learn(lib, [{"question": "Which shift do you prefer?", "value": "Day"}], url=URL) == []
    # a newer answer on another site waits for the person's yes; saved, it wins and the older
    # one is kept as history
    got = L.learn(lib, [{"question": "Which shift do you prefer? *", "value": "Either"}], url="https://other.example.org/a")
    assert [g.get("held") for g in got] == [True]
    assert lib.lookup("Which shift do you prefer?")["answer"] == "Day"
    held = L.pending(st)
    assert [(h["value"], h["site"], h["why"]) for h in held] == [("Either", "other.example.org", "replaces")]
    L.settle(st, lib, held[0]["id"], True)
    assert L.pending(st) == []
    assert lib.lookup("Which shift do you prefer?")["answer"] == "Either"
    key = lib.lookup("Which shift do you prefer?")["key"]
    assert [h["answer"] for h in L.history(st, key)] == ["Day"]
    assert key in L.learned_keys(st)
    # Forget removes it and its history
    assert lib.delete(key) and lib.lookup("Which shift do you prefer?") is None and L.history(st, key) == []


def test_never_kept_passwords_codes_cards_ids_files_and_other_stores(st):
    from applicant.library import BrainLibrary
    lib = BrainLibrary(st)
    items = [
        {"question": "Password", "kind": "password", "value": "hunter2-made-up"},
        {"question": "Create a password", "kind": "text", "value": "made-up-secret"},
        {"question": "Enter the verification code we emailed you", "kind": "text", "value": "123456"},
        {"question": "Card number", "kind": "text", "value": "4111111111111111"},
        {"question": "Social Security Number (SSN)", "kind": "text", "value": "000-00-0000"},
        {"question": "Passport number", "kind": "text", "value": "X0000000"},
        {"question": "Resume", "kind": "file", "value": "resume.pdf"},
        {"question": "Email", "kind": "email", "value": "avery@example.com"},
        {"question": "Are you legally authorized to work in the United States?", "kind": "radio",
         "options": ["Yes", "No"], "value": "Yes"},
        {"question": "Why do you want to work at Acme?", "kind": "textarea", "value": "Made-up reasons."},
        {"question": "I agree to the terms and conditions", "kind": "checkbox", "value": "Yes"},
    ]
    assert L.learn(lib, items, url=URL, company="Acme") == []
    assert lib.list() == []


def test_self_identification_is_learned_but_marked_sensitive(st):
    from applicant.library import BrainLibrary
    lib = BrainLibrary(st)
    got = L.learn(lib, [{"question": "Veteran status", "kind": "select",
                         "options": ["I am a protected veteran", "I am not a protected veteran"],
                         "value": "I am not a protected veteran"}], url=URL)
    assert got and got[0]["sensitive"] is True
    f = st.q("SELECT sensitivity FROM fact WHERE store='answers.db' AND status='active'")[0]
    assert f["sensitivity"] == "eeo"
    assert L.mapper_keys(st) == []                      # never offered to the model as a key


def test_background_questions_go_the_background_way_and_respect_always_ask(st):
    from applicant.library import BrainLibrary
    lib = BrainLibrary(st)
    q = "Have you ever been convicted of a felony?"
    topics = _Topics({q: "background"})
    item = {"question": q, "kind": "radio", "options": ["Yes", "No"], "value": "No"}
    assert L.learn(lib, [item], url=URL, topic_of=topics, background_ask=True) == []
    got = L.learn(lib, [item], url=URL, topic_of=topics)
    assert got and got[0]["question"].startswith("Background: ") and got[0]["held"] is True
    assert lib.list() == []                              # a legal answer waits for the person's yes
    L.settle(st, lib, L.pending(st)[0]["id"], True)
    assert any(r["question"] == "Background: " + q and r["answer"] == "No" for r in lib.list())


def test_the_route_counts_and_the_memory_page_says_where(app):
    A, c = app
    r = _learn(c, [{"question": "Which shift do you prefer?", "kind": "select", "options": ["Day", "Night"], "value": "Night"},
                   {"question": "Tell us about a tool you built", "kind": "textarea", "value": "A made-up CLI for notes."},
                   {"question": "Password", "kind": "password", "value": "nope"},
                   {"question": "Preferred work shift length", "kind": "text", "value": "8 hours", "was": "10 hours"}])
    assert r == {"ok": True, "learned": 3, "held": 0, "sensitive": 0, "corrections": 1}
    page = c.get("/api/answers?view=memory", headers=H).get_json()
    rows = {x["question"]: x for x in page["answers"]}
    assert rows["Which shift do you prefer?"]["learned"] is True
    assert rows["Which shift do you prefer?"]["from"] == "You, on jobs.example-ats.com"
    assert rows["Which shift do you prefer?"]["site"] == "jobs.example-ats.com"
    # Remove (the row's Forget) takes it away
    key = rows["Which shift do you prefer?"]["key"]
    assert c.post("/api/answers/delete", json={"key": key}, headers=H).get_json()["ok"]
    assert "Which shift do you prefer?" not in {x["question"] for x in _lib_rows(A)}


# --------------------------------------------------------------------------- reuse
def test_a_differently_worded_heard_question_gets_the_learned_answer(app):
    A, c = app
    _learn(c, [{"question": "How did you hear about us?", "kind": "text", "value": "A friend at a meetup"}])
    r = _plan(c, [{"ref": "h", "label": "How did you learn about this role?", "type": "text", "required": True}])
    assert [(o["ref"], o["text"]) for o in r["ops"]] == [("h", "A friend at a meetup")]
    assert "learned" not in r["ops"][0]                  # reuse is silent (the owner, 2026-12-02)


def test_a_new_wording_is_matched_by_meaning_through_the_mapper(app, monkeypatch):
    A, c = app
    _learn(c, [{"question": "Are you open to working night shifts?", "kind": "radio", "options": ["Yes", "No"],
                "value": "Yes"}])

    class Meaning(FakeLLM):
        """A stub model: matches the new wording to the person's earlier question by its key."""
        sent: list = []

        def map_labels(self, system, user):
            Meaning.sent.append(user)
            qs = json.loads(user.split("<questions>\n")[1].split("\n</questions>")[0])
            keys = json.loads(user.split("<keys>\n")[1].split("\n</keys>")[0])
            own = [k["key"] for k in keys if k["key"].startswith("q:") and "night" in k["means"]]
            return json.dumps({"map": [{"n": q["n"], "key": own[0] if own and "overnight" in q["question"] else "ask"}
                                       for q in qs]})
    monkeypatch.setattr(A, "_make_llm", lambda *a, **k: Meaning())
    fld = {"ref": "s", "label": "Would you be willing to work overnight shifts?", "type": "radio",
           "options": ["Yes, I would", "No, I would not"], "required": True}
    r = _plan(c, [fld])
    assert [(o["ref"], o["text"]) for o in r["ops"]] == [("s", "Yes, I would")]
    assert Meaning.sent and "asked before as: Are you open to working night shifts?" in Meaning.sent[0]
    assert '"Yes"' not in Meaning.sent[0].split("<keys>")[1]     # the earlier answer itself never reaches the model
    # a list without the learned value: never forced, the field stays the person's
    fld2 = {"ref": "t", "label": "Would you be willing to work overnight shifts?", "type": "select",
            "options": ["Weekdays only", "Weekends only"], "required": True}
    r2 = _plan(c, [fld2])
    assert not r2.get("ops") and [x["ref"] for x in r2["left"]] == ["t"]


def test_a_forgotten_answer_is_not_used_through_an_old_mapping(app, monkeypatch):
    A, c = app
    _learn(c, [{"question": "Are you open to working night shifts?", "kind": "text", "value": "Yes"}])
    st = A._brain()
    own = L.mapper_keys(st)[0]["key"]               # a mapping cached to that earlier answer
    MP.remember(st, "Would you be willing to work overnight shifts?", None, own, how="model")
    lib = A._answer_lib()
    try:
        lib.delete(own[2:])
    finally:
        lib.close()
    monkeypatch.setattr(A, "_make_llm", lambda *a, **k: FakeLLM())
    r = _plan(c, [{"ref": "s", "label": "Would you be willing to work overnight shifts?", "type": "text", "required": True}])
    assert not r.get("ops") or all(o["ref"] != "s" for o in r["ops"])


def test_an_ask_cached_before_the_answer_existed_is_worked_out_again(st):
    from applicant.library import BrainLibrary
    lab = "Would you be willing to work overnight shifts?"
    MP.remember(st, lab, None, MP.ASK, how="model")
    st.conn.execute("UPDATE label_map SET updated_at = updated_at - 100")
    st.conn.commit()
    L.learn(BrainLibrary(st), [{"question": "Are you open to working night shifts?", "value": "Yes"}], url=URL)
    own = L.mapper_keys(st)[0]["key"]

    class Stub(FakeLLM):
        def map_labels(self, system, user):
            return json.dumps({"map": [{"n": 1, "key": own}]})
    got = MP.map_page(st, Stub(), [{"label": lab}])
    assert got[lab]["key"] == own and MP.usable(got[lab])


def test_parse_accepts_only_the_own_keys_offered():
    assert MP.parse('{"map": [{"n": 1, "key": "q:night open shifts working"}, {"n": 2, "key": "q:made up"}]}', 2,
                    ["q:night open shifts working"]) == {1: "q:night open shifts working", 2: "ask"}


def test_the_mapper_never_offers_a_legal_drafted_or_background_answer(st):
    from applicant.library import BrainLibrary
    lib = BrainLibrary(st)
    lib.save("Do you have experience with Rust?", "Some, made up", "drafted")
    lib.save("Background: Have you ever been convicted of a felony?", "No", "you")
    lib.save("Which shift do you prefer?", "Day", "you")
    keys = [k["question"] for k in L.mapper_keys(st)]
    assert keys == ["Which shift do you prefer?"]


# --------------------------------------------------------------------------- across employers
# (2026-12-02, the owner, live on U.S. Bank: "have I not answered all these questions already!")
SIDLEY_Q = "Are any of your relatives presently employed by Sidley Austin LLP?"
COUNTRY_Q = "Do you know anyone that currently works at COUNTRY Financial?"
USB_FAMILY = "Do you have an immediate family member who is currently employed by U.S. Bank?"
USB_KNOW = "Do you know anyone that currently works at U.S. Bank?"
USB_URL = "https://usbank.wd1.example-ats.com/en-US/careers/job/1"


def _rec(A, company):
    recs = A._records()
    try:
        return recs.add(role="Analyst", company=company, coverage=0, pdf_path="", jd_label="Analyst", data={})
    finally:
        recs.close()


def _plan_for(c, rid, fields, url=USB_URL):
    return c.post("/api/autoapply/plan", json={"url": url, "fields": fields, "record_id": rid}, headers=H).get_json()


def _own(A, q, a):
    lib = A._answer_lib()
    try:
        assert lib.save(q, a, "you") is not None
    finally:
        lib.close()


def test_relatives_and_know_anyone_answered_for_one_employer_fill_at_another(app):
    A, c = app
    for co in ("Sidley Austin LLP", "COUNTRY Financial"):
        _rec(A, co)
    usb = _rec(A, "U.S. Bank")
    _own(A, SIDLEY_Q, "no")
    _own(A, COUNTRY_Q, "no")
    r = _plan_for(c, usb, [
        {"ref": "f", "label": USB_FAMILY, "type": "radio", "options": ["Yes", "No"], "required": True},
        {"ref": "k", "label": USB_KNOW, "type": "select", "options": ["Yes, I do", "No, I do not"], "required": True}])
    assert {o["ref"]: o["text"] for o in r["ops"]} == {"f": "No", "k": "No, I do not"}
    assert not r.get("left")


def test_a_yes_about_people_at_one_employer_is_not_carried_to_another(app):
    A, c = app
    _rec(A, "Sidley Austin LLP")
    usb = _rec(A, "U.S. Bank")
    _own(A, SIDLEY_Q, "Yes, my cousin")
    r = _plan_for(c, usb, [{"ref": "f", "label": USB_FAMILY, "type": "radio", "options": ["Yes", "No"], "required": True}])
    assert not [o for o in (r.get("ops") or []) if o["ref"] == "f"]        # theirs to answer here


def test_worked_applied_interviewed_here_stay_one_companys(app):
    A, c = app
    usb, acme = _rec(A, "U.S. Bank"), _rec(A, "Acme Robotics")
    got = c.post("/api/answers/learn", json={"url": USB_URL, "step": "Questions", "record_id": usb, "items": [
        {"question": "Have you previously applied to U.S. Bank?", "kind": "radio", "options": ["Yes", "No"], "value": "No"},
        {"question": "Have you previously worked for U.S. Bank?", "kind": "radio", "options": ["Yes", "No"], "value": "No"},
        {"question": "Have you ever interviewed with U.S. Bank?", "kind": "radio", "options": ["Yes", "No"], "value": "No"},
    ]}, headers=H).get_json()
    assert got["learned"] == 0 and _lib_rows(A) == []
    # and one saved by hand under an employer's name is never read as another employer's
    _own(A, "Have you ever interviewed with U.S. Bank?", "Yes")
    from autoapply.planner import KnownContext, generalized
    lib = A._answer_lib()
    try:
        ctx = KnownContext(library=lib, company="Acme Robotics", employers=("U.S. Bank", "Acme Robotics"))
        assert generalized("Have you ever interviewed with Acme Robotics?", ctx) is None
    finally:
        lib.close()
    assert acme


def test_learned_at_one_employer_is_saved_for_every_employer_and_reused(app):
    A, c = app
    usb, acme = _rec(A, "U.S. Bank"), _rec(A, "Acme Robotics")
    prohibition = "Are you subject to an order of prohibition issued by a federal banking agency?"
    items = [
        {"question": USB_FAMILY, "kind": "radio", "options": ["Yes", "No"], "value": "No"},
        {"question": prohibition, "kind": "radio", "options": ["Yes", "No"], "value": "No"},
        {"question": "Do you have any non-compete or non-solicitation obligations to a current or former employer?",
         "kind": "radio", "options": ["Yes", "No"], "value": "No"},
        {"question": "Have you ever been discharged or asked to resign from a position?", "kind": "radio",
         "options": ["Yes", "No"], "value": "No"},
        {"question": "Do you understand that any conditional offer of employment is contingent on a background check?",
         "kind": "radio", "options": ["Yes", "No"], "value": "Yes"},
    ]
    got = c.post("/api/answers/learn", json={"url": USB_URL, "step": "Questions", "record_id": usb, "items": items},
                 headers=H).get_json()
    # the two legal ones (restrictive covenants, a dismissal) wait for the person's yes
    assert (got["learned"], got["held"]) == (3, 2)
    page = c.get("/api/memory/page").get_json()
    for n in [n for n in page["needs"] if n["kind"] == "learned"]:
        assert c.post("/api/memory/learned", json={"id": n["id"].split(":", 1)[1], "save": True}).status_code == 200
    qs = {r["question"] for r in _lib_rows(A)}
    assert "Do you have an immediate family member who is currently employed by this company?" in qs
    assert not any("U.S. Bank" in q for q in qs)
    r = _plan_for(c, acme, [
        {"ref": "f", "label": "Do you have an immediate family member who is currently employed by Acme Robotics?",
         "type": "select", "options": ["Yes", "No"], "required": True},
        {"ref": "p", "label": prohibition, "type": "select", "options": ["No, I am not", "Yes, I am"], "required": True},
        {"ref": "n", "label": "Do you have any non-compete or non-solicitation obligations to a current or former employer?",
         "type": "radio", "options": ["Yes", "No"], "required": True},
        {"ref": "d", "label": "Have you ever been discharged or asked to resign from a position?", "type": "radio",
         "options": ["Yes", "No"], "required": True},
        {"ref": "o", "label": "Do you understand that any conditional offer of employment is contingent on a background check?",
         "type": "radio", "options": ["Yes", "No"], "required": True},
    ], url="https://jobs.acme-robotics.example.com/apply/7")
    assert {o["ref"]: o["text"] for o in r["ops"]} == {"f": "No", "p": "No, I am not", "n": "No", "d": "No", "o": "Yes"}


def test_the_mapper_sees_the_employer_as_a_placeholder(app, monkeypatch):
    A, c = app
    _rec(A, "COUNTRY Financial")
    usb = _rec(A, "U.S. Bank")
    _own(A, COUNTRY_Q, "no")

    class Meaning(FakeLLM):
        sent: list = []

        def map_labels(self, system, user):
            Meaning.sent.append(user)
            qs = json.loads(user.split("<questions>\n")[1].split("\n</questions>")[0])
            keys = json.loads(user.split("<keys>\n")[1].split("\n</keys>")[0])
            own = [k["key"] for k in keys if k["key"].startswith("q:") and "know anyone" in k["means"]]
            return json.dumps({"map": [{"n": q["n"], "key": own[0] if own and "acquainted" in q["question"] else "ask"}
                                       for q in qs]})
    monkeypatch.setattr(A, "_make_llm", lambda *a, **k: Meaning())
    r = _plan_for(c, usb, [{"ref": "a", "label": "Is anyone you are acquainted with currently on staff at U.S. Bank?",
                            "type": "radio", "options": ["Yes", "No"], "required": True}])
    assert Meaning.sent, r
    assert [(o["ref"], o["text"]) for o in r["ops"]] == [("a", "No")], r
    sent = Meaning.sent[0]
    assert "Is anyone you are acquainted with currently on staff at this company?" in sent
    assert "asked before as: Do you know anyone that currently works at this company?" in sent
    assert "U.S. Bank" not in sent and "COUNTRY Financial" not in sent


def test_employer_neutral_wordings():
    from autoapply.planner import employer_neutral as e
    assert e(SIDLEY_Q, "Sidley Austin LLP") == "Are any of your relatives presently employed by this company?"
    assert e("Are any of your relatives employed by Sidley?", "Sidley Austin LLP") == "Are any of your relatives employed by this company?"
    assert e(USB_FAMILY, "U.S. Bank") == "Do you have an immediate family member who is currently employed by this company?"
    assert e("Which bank do you use?", "U.S. Bank") == "Which bank do you use?"
    assert e(USB_FAMILY, "") == USB_FAMILY


def test_a_repeating_sections_entry_is_never_one_answer(st):
    """(2026-12-03, Tyson Foods) "School or University = DePaul University" and "Field of Study =
    Business Analytics" were learned from Education 1 as answers to every form. A job's or a
    school's own fields are that entry's: never learned; an ordinary question beside them still is."""
    from applicant.library import BrainLibrary
    lib = BrainLibrary(st)
    items = [
        {"question": "School or University", "kind": "combobox", "value": "DePaul University"},
        {"question": "Field of Study", "kind": "combobox", "value": "Business Analytics"},
        {"question": "Degree", "kind": "select", "value": "Master's Degree"},
        {"question": "Job Title", "kind": "text", "value": "Founder"},
        {"question": "Company", "kind": "text", "value": "BlackOrigin"},
        {"question": "Role Description", "kind": "textarea", "value": "Built it."},
        {"question": "From", "kind": "text", "value": "03/2026"},
        {"question": "Highest level of education completed", "kind": "select", "value": "Master's", "entry": "Education 1"},
        {"question": "What is your favorite programming language?", "kind": "text", "value": "Python"},
    ]
    got = L.learn(lib, items, url=URL, company="Acme")
    assert [x["question"] for x in got] == ["What is your favorite programming language?"]



def test_a_workday_select_button_answer_at_one_employer_is_reused_at_the_next(app):
    # (2026-12-03, Capital One: the second job asked every question of the first again)
    A, c = app
    co1, co2 = _rec(A, "Capital One"), _rec(A, "Gartner")
    q_basic = "Do you meet all of the Basic Qualifications for this role as specified in the job posting?"
    q_rel = "Do you have any close or intimate personal relationships with a Capital One employee?"
    got = c.post("/api/answers/learn", json={"url": "https://capitalone.wd12.example-ats.com/en-US/Capital_One/job/x/apply",
                                               "step": "Application Questions", "record_id": co1, "items": [
        {"question": q_basic, "kind": "listbutton", "options": ["Yes", "No"], "value": "Yes"},
        {"question": q_rel, "kind": "listbutton", "options": ["Yes", "No"], "value": "No"},
    ]}, headers=H).get_json()
    assert got["learned"] == 2
    qs = {r["question"] for r in _lib_rows(A)}
    assert not any("Capital One" in q for q in qs)             # the employer is a placeholder
    r = _plan_for(c, co2, [
        {"ref": "b", "label": q_basic, "type": "select", "options": ["Yes", "No"], "required": True},
        {"ref": "r", "label": "Do you have any close or intimate personal relationships with a Gartner employee?",
         "type": "select", "options": ["Yes", "No"], "required": True},
    ], url="https://gartner.wd5.example-ats.com/en-US/EXT/job/y/apply")
    assert {o["ref"]: o["text"] for o in r["ops"]} == {"b": "Yes", "r": "No"}, r
