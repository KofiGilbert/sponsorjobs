"""Answers a form gives are saved as the person's own only when that is safe; the rest wait for
their yes. "Save what I changed" shows the changes first (tests/js/test_learn_review.js).
Made-up data only."""
from __future__ import annotations

import importlib
import shutil
import subprocess
from pathlib import Path

import pytest

from applicant import learned as L
from applicant import migrate as M

ROOT = Path(__file__).resolve().parents[1]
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


def _lib(st):
    from applicant.library import BrainLibrary
    return BrainLibrary(st)


def test_the_salary_and_legal_answers_wait_for_a_yes(st):
    lib = _lib(st)
    got = L.learn(lib, [{"question": "Desired salary", "kind": "text", "value": "$1"},
                        {"question": "Are you at least 18 years of age?", "kind": "radio", "options": ["Yes", "No"],
                         "value": "No"}], url=URL)
    assert [g.get("held") for g in got] == [True, True]
    assert lib.best("@salary") is None and lib.best("@over_18") is None
    assert sorted(h["why"] for h in L.pending(st)) == ["legal", "profile"]


def test_a_change_to_an_answer_the_person_gave_waits_and_not_this_keeps_theirs(st):
    lib = _lib(st)
    lib.save("Which shift do you prefer?", "Day", "you")
    got = L.learn(lib, [{"question": "Which shift do you prefer?", "value": "Night"}], url=URL)
    assert got and got[0]["held"] is True
    assert lib.lookup("Which shift do you prefer?")["answer"] == "Day"
    h = L.pending(st)[0]
    assert L.settle(st, lib, h["id"], False)["value"] == "Night"
    assert lib.lookup("Which shift do you prefer?")["answer"] == "Day"
    assert L.pending(st) == [] and L.settle(st, lib, h["id"], True) is None


def test_a_new_ordinary_answer_is_still_learned_at_once(st):
    lib = _lib(st)
    got = L.learn(lib, [{"question": "Which shift do you prefer?", "value": "Day"}], url=URL)
    assert got and not got[0].get("held")
    assert lib.lookup("Which shift do you prefer?")["answer"] == "Day" and L.pending(st) == []


def test_a_different_self_identification_answer_is_not_learned(st):
    lib = _lib(st)
    item = {"question": "Veteran status", "kind": "select",
            "options": ["I am a protected veteran", "I am not a protected veteran"]}
    assert L.learn(lib, [dict(item, value="I am not a protected veteran")], url=URL)
    assert L.learn(lib, [dict(item, value="I am a protected veteran")], url=URL) == []
    assert L.pending(st) == []
    assert st.q("SELECT value FROM fact WHERE store='answers.db' AND status='active'")[0]["value"] \
        == "I am not a protected veteran"


def test_the_memory_page_asks_and_saves_on_yes(app):
    A, c = app
    r = c.post("/api/answers/learn", json={"url": URL, "items": [
        {"question": "Desired salary", "kind": "text", "value": "$95,000"}]}, headers=H).get_json()
    assert (r["learned"], r["held"]) == (0, 1)
    page = c.get("/api/memory/page").get_json()
    need = next(n for n in page["needs"] if n["kind"] == "learned")
    assert "jobs.example-ats.com" in need["text"] and "$95,000" in need["text"]
    assert [a["label"] for a in need["acts"]] == ["Save it", "Not this"]
    pid = need["id"].split(":", 1)[1]
    assert c.post("/api/memory/learned", json={"id": pid, "save": True}).status_code == 200
    lib = A._answer_lib()
    try:
        assert "95,000" in lib.best("@salary")["answer"]
    finally:
        lib.close()
    assert c.post("/api/memory/learned", json={"id": pid, "save": True}).status_code == 404
    assert not [n for n in c.get("/api/memory/page").get_json()["needs"] if n["kind"] == "learned"]


def test_save_what_i_changed_keeps_only_the_answers_those_questions_take(app):
    A, c = app
    A._learn_from_corrections({"screening": {"work_auth_us": "yes", "needs_sponsorship": "Sure, why not",
                                             "willing_to_relocate": "No"}})
    p = A._load_prefs()
    assert p.get("work_auth_us") == "Yes" and p.get("willing_to_relocate") == "No"
    assert p.get("needs_sponsorship") != "Sure, why not"


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_shell_shows_the_changes_before_saving_them():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_learn_review.js")], capture_output=True,
                         text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
