"""The apply agent's asks wait longer and PARK instead of dying (live, Lam Research, 2026-10-31).

The agent met the Data Privacy Agreement, asked on the bar, waited 5 minutes, and ended the run
while the owner was away. Now (docs/apply-agent.md):

* an ask waits up to an hour (agent_ask_wait_min; SJ_AGENT_ASK_WAIT_S in the tests), in chunks
  the shell asks for again;
* past the wait the job PARKS: the question stays open (the bar, the Auto-apply row
  "Answer and continue") for the park window, and an answer marks the job ready to re-run;
  "Just this one" is remembered on that application, "Accept for all" sets the standing choice;
* a batch never waits: its asks park at once, and ONE digest lists every parked job;
* a captcha or a step on the page parks with "Continue";
* accepting the terms a site requires is on by default (2026-12-14); these tests run with the
  person's switch turned off ("ask"), the only state in which a terms ask opens.
"""
from __future__ import annotations

import importlib
import json
import shutil
import subprocess
import threading
import time
from pathlib import Path

import pytest

from autoapply import asks as AK
from tests.ask_reply import reply as _say

# The apply agent is off by default (assisted apply only); these tests cover it, so it is on here.
pytestmark = pytest.mark.usefixtures("apply_agent_on")

ROOT = Path(__file__).resolve().parents[1]
H = {"X-Tailor-Extension": "1"}
LAM_URL = "https://careers.lamresearch.com/careers/apply?pid=1099556233587&domain=lamresearch.com"
QUESTION = "Lam Research needs you to accept its Data Privacy Agreement to apply. Accept it?"
RUN = {"url": LAM_URL, "resume_path": "", "lane": "assisted", "autonomous": False, "company": "Lam Research"}


@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("SJ_AGENT_ASK_WAIT_S", raising=False)
    monkeypatch.delenv("SJ_AGENT_PARK_S", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    sent = []
    with mod._ASKS_LOCK:
        mod._ASKS.clear()
    from ui.records import CVRecords
    recs = CVRecords(mod.DB_PATH)
    rid = recs.add("Business Operations Analyst 2", "Lam Research", 70, "", data={"status": "approved"})
    rid2 = recs.add("Data Analyst", "Acme Corp", 70, "", data={"status": "approved"})
    recs.close()
    mod._merge_prefs({"accept_required_terms": "ask"})       # the switch off: terms are asked
    return mod, sent, rid, rid2


def _post(mod, path, body):
    return mod.app.test_client().post(path, json=body, headers=H).get_json()


def _get(mod, path):
    return mod.app.test_client().get(path, headers=H).get_json()


def _park(rid, page=LAM_URL, batch=False):
    return {"page_url": page, "run": RUN, "batch": batch}


def _parked(mod):
    return {str(e["record_id"]): e for e in _get(mod, "/api/autoapply/agent/parked")["parked"]}


def _row(mod, rid):
    b = _get(mod, "/api/autoapply/board")
    for t in b["tiles"].values():
        for it in t:
            if it["id"] == rid:
                return it
    return None


# --------------------------------------------------------------------------- the wait
def test_the_wait_is_an_hour_by_default_and_configurable(A, monkeypatch):
    mod = A[0]
    assert mod._ask_wait_s() == 3600
    mod._set_prefs({"agent_ask_wait_min": 30})
    assert mod._ask_wait_s() == 1800
    mod._set_prefs({"agent_ask_wait_min": 999})
    assert mod._ask_wait_s() == 180 * 60                     # capped at three hours
    mod._set_prefs({"agent_ask_wait_min": 1})
    assert mod._ask_wait_s() == 5 * 60
    monkeypatch.setenv("SJ_AGENT_ASK_WAIT_S", "7")
    assert mod._ask_wait_s() == 7
    assert mod._park_window_s() == 7 * 24 * 3600


def test_a_shell_ask_waits_in_chunks_then_parks(A, monkeypatch):
    mod, _sent, rid, _ = A
    monkeypatch.setenv("SJ_AGENT_ASK_WAIT_S", "3")
    r = _post(mod, "/api/autoapply/agent/ask", {"id": "w1", "question": "Years of experience?", "record_id": rid,
                                                "park": _park(rid), "chunk_s": 0.5})
    assert r == {"ok": False, "id": "w1", "reason": "waiting"}
    for _ in range(20):
        r = _post(mod, "/api/autoapply/agent/ask/wait", {"id": "w1", "chunk_s": 1})
        if r["reason"] != "waiting":
            break
    assert r == {"ok": False, "id": "w1", "reason": "parked"}
    # parked: the question is still open
    with mod._ASKS_LOCK:
        ask = mod._ASKS["w1"]
        assert ask["open"] and ask["parked"]
    e = _parked(mod)[str(rid)]
    assert e["state"] == "waiting" and e["kind"] == "questions" and e["questions"] == ["Years of experience?"]
    assert e["page_url"] == LAM_URL and e["run"]["url"] == LAM_URL
    assert e["ask_view"]["id"] == "w1"


def test_stop_ends_a_chunked_wait(A):
    mod, _sent, rid, _ = A
    r = _post(mod, "/api/autoapply/agent/ask", {"id": "w2", "question": "Years of experience?", "record_id": rid,
                                                "park": _park(rid), "chunk_s": 0.2})
    assert r["reason"] == "waiting"
    assert _post(mod, "/api/autoapply/agent/ask/close", {"id": "w2"}) == {"ok": True}
    assert _post(mod, "/api/autoapply/agent/ask/wait", {"id": "w2", "chunk_s": 1})["reason"] == "stopped"
    assert str(rid) not in _parked(mod)


def test_an_answer_within_the_wait_carries_on_as_before(A):
    mod, _sent, rid, _ = A
    r = _post(mod, "/api/autoapply/agent/ask", {"id": "w3", "question": "Years of experience?", "record_id": rid,
                                                "park": _park(rid), "chunk_s": 0.2})
    assert r["reason"] == "waiting"
    assert _post(mod, "/api/autoapply/agent/answer", {"id": "w3", "answer": "5", "exact": True, "index": 0})["done"]
    r = _post(mod, "/api/autoapply/agent/ask/wait", {"id": "w3", "chunk_s": 1})
    assert r["ok"] and r["answers"] == {"Years of experience?": "5"}
    assert _post(mod, "/api/autoapply/agent/ask/wait", {"id": "w3", "chunk_s": 1}) == r     # taken once
    assert str(rid) not in _parked(mod)


# --------------------------------------------------------------------------- parked questions
def test_a_parked_question_shows_on_the_row_and_an_answer_on_the_bar_resumes_it(A, monkeypatch):
    mod, _sent, rid, _ = A
    monkeypatch.setenv("SJ_AGENT_ASK_WAIT_S", "2")
    r = _post(mod, "/api/autoapply/agent/ask", {"id": "p1", "question": "Years of experience?", "record_id": rid,
                                                "park": _park(rid), "chunk_s": 5})
    assert r["reason"] == "parked"
    row = _row(mod, rid)
    assert row["tile"] == "needs" and row["action"] == "answer" and row["reason"] == "paused"
    assert row["stage_detail"] == "Paused: needs you. The application asks: Years of experience?"
    assert row["paused"]["questions"] == ["Years of experience?"]
    rec = mod._record_data(mod._get_record(rid))
    assert rec["agent_park"]["state"] == "waiting"
    # the bar answers it (Answer and continue): the job is ready to re-run
    d = _post(mod, "/api/autoapply/agent/answer", {"id": "p1", "answer": "5", "exact": True, "index": 0})
    assert d["done"] and d["parked"]
    assert d["reply"] == ("Got it: 5. I carry on with the application for Business Operations Analyst 2 at Lam Research "
                          "as soon as the browser is free.")
    e = _parked(mod)[str(rid)]
    assert e["state"] == "answered" and e.get("ask_view")
    lib = mod._answer_lib()
    try:
        assert lib.lookup("Years of experience?")["answer"] == "5"          # saved for next time
    finally:
        lib.close()
    assert _row(mod, rid)["action"] == "view"
    # the shell takes it to re-run: the park is gone, the row is back to normal
    t = _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {})
    assert t["ok"] and t["entry"]["state"] == "answered" and t["entry"]["run"]["url"] == LAM_URL
    assert str(rid) not in _parked(mod)
    assert mod._record_data(mod._get_record(rid)).get("agent_park") is None
    assert _row(mod, rid)["reason"] != "paused"


def test_a_waiting_park_is_not_taken_unless_dropped(A):
    mod, _sent, rid, _ = A
    _post(mod, "/api/autoapply/agent/ask", {"id": "p2", "question": "Years of experience?", "record_id": rid,
                                            "park": _park(rid, batch=True), "no_wait": True})
    assert _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {}) == {"ok": False, "reason": "waiting"}
    assert _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {"drop": True})["ok"]
    with mod._ASKS_LOCK:
        assert mod._ASKS["p2"]["open"] is False                  # a new run replaced the park
    assert _post(mod, "/api/autoapply/agent/answer", {"id": "p2", "answer": "5", "exact": True})["error"]


def test_a_job_only_answer_reaches_the_rerun_and_is_never_saved(A, monkeypatch):
    mod, _sent, rid, _ = A
    monkeypatch.setattr(mod, "_label_maps", lambda labels, company, lib: ({}, {}, {"Your ID at this company?"}))
    monkeypatch.setattr(mod, "_recall_ctx", lambda company, data: {"hold": frozenset()})
    r = _post(mod, "/api/autoapply/agent/ask", {"id": "p3", "question": "Your ID at this company?", "record_id": rid,
                                                "park": _park(rid, batch=True), "no_wait": True})
    assert r["reason"] == "parked"
    _post(mod, "/api/autoapply/agent/answer", {"id": "p3", "answer": "A-1234", "exact": True})
    e = _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {})["entry"]
    assert e["answers"] == {"Your ID at this company?": "A-1234"}
    lib = mod._answer_lib()
    try:
        assert not lib.lookup("Your ID at this company?")
    finally:
        lib.close()


# --------------------------------------------------------------------------- parked consent
def test_a_batch_terms_ask_parks_at_once_and_the_digest_lists_it(A):
    mod, _sent, rid, rid2 = A
    body = {"record_id": rid, "title": "Data Privacy Agreement", "url": LAM_URL, "id": "t1",
            "park": _park(rid, batch=True), "no_wait": True}
    r = _post(mod, "/api/autoapply/agent/terms", body)
    assert r == {"ok": False, "id": "t1", "reason": "parked"}
    _post(mod, "/api/autoapply/agent/ask", {"id": "q2", "question": "Years of experience?", "record_id": rid2,
                                            "park": _park(rid2, batch=True), "no_wait": True})
    d = _post(mod, "/api/autoapply/agent/digest", {"only_new": True})
    assert d["ok"] and d["count"] == 1 and d["jobs"] == [str(rid), str(rid2)]
    text = d["text"]
    assert text.startswith("Paused: 2 applications need you.")
    assert "1. Business Operations Analyst 2 at Lam Research: Lam Research needs you to accept its Data Privacy Agreement to apply." in text
    assert "2. Data Analyst at Acme Corp: The application asks: Years of experience?" in text
    assert "—" not in text and "–" not in text
    # nothing new parked: the next digest builds nothing
    assert _post(mod, "/api/autoapply/agent/digest", {"only_new": True})["text"] == ""
    assert _get(mod, "/api/autoapply/agent/digest")["last"]["jobs"] == [str(rid), str(rid2)]
    # two jobs parked: a typed reply is not guessed at
    assert _say(mod, "5") is None
    # the bar's choice answers the parked job: "Just this one" is remembered on THIS application
    got = _post(mod, "/api/autoapply/agent/answer", {"id": "t1", "answer": AK.TERMS_ONCE, "exact": True})
    assert got["parked"] and got["reply"] == (
        "Got it: Just this one. I carry on with the application for Business Operations Analyst 2 at "
        "Lam Research as soon as the browser is free.")
    e = _parked(mod)[str(rid)]
    assert e["state"] == "answered" and e["decision"] == "accept" and e["via"] == "once"
    assert mod._terms_pref() == "ask"
    chk = {"title": "Data Privacy Agreement", "url": LAM_URL, "check_only": True}
    assert _post(mod, "/api/autoapply/agent/terms", dict(chk, record_id=rid)) == {"ok": True, "decision": "accept", "via": "once"}
    assert _post(mod, "/api/autoapply/agent/terms", dict(chk, record_id=rid2))["decision"] == "ask"
    # one parked question left: a typed reply answers it
    assert _say(mod, "5").startswith("Got it: 5. I carry on with the application for Data Analyst")
    assert _parked(mod)[str(rid2)]["state"] == "answered"


def test_accept_for_all_from_a_parked_ask_sets_the_standing_choice(A):
    mod, _sent, rid, _ = A
    _post(mod, "/api/autoapply/agent/terms", {"record_id": rid, "title": "Data Privacy Agreement", "url": LAM_URL,
                                              "id": "t2", "park": _park(rid, batch=True), "no_wait": True})
    assert _post(mod, "/api/autoapply/agent/answer", {"id": "t2", "answer": AK.TERMS_ALL, "exact": True})["parked"]
    assert mod._terms_pref() == "always"
    assert _parked(mod)[str(rid)]["via"] == "all"


def test_stop_on_a_parked_terms_ask_declines_the_job(A):
    mod, _sent, rid, _ = A
    _post(mod, "/api/autoapply/agent/terms", {"record_id": rid, "title": "Data Privacy Agreement", "url": LAM_URL,
                                              "id": "t3", "park": _park(rid, batch=True), "no_wait": True})
    d = _post(mod, "/api/autoapply/agent/answer", {"id": "t3", "answer": AK.TERMS_STOP, "exact": True})
    assert d["done"] and d["reply"] == "Got it: Stop."
    e = _parked(mod)[str(rid)]
    assert e["state"] == "declined"
    assert _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {})["entry"]["state"] == "declined"
    assert mod._terms_pref() == "ask"


def test_a_single_parked_terms_ask_takes_a_typed_choice_and_lets_other_text_through(A, monkeypatch):
    mod, _sent, rid, _ = A
    monkeypatch.setenv("SJ_AGENT_ASK_WAIT_S", "1")
    r = _post(mod, "/api/autoapply/agent/terms", {"record_id": rid, "title": "Data Privacy Agreement", "url": LAM_URL,
                                                  "id": "t4", "park": _park(rid), "chunk_s": 5})
    assert r["reason"] == "parked"
    with mod._ASKS_LOCK:
        assert mod._ASKS["t4"]["items"][0]["question"].startswith(QUESTION)
    # chat text that is not a choice is not consent, and not swallowed: it goes on to the chat
    assert _say(mod, "what new jobs are there today?") is None
    assert _parked(mod)[str(rid)]["state"] == "waiting"
    got = _say(mod, "2")
    assert got.startswith("Got it: Just this one. I carry on with the application for")
    assert _parked(mod)[str(rid)]["via"] == "once"


# --------------------------------------------------------------------------- restart, expiry
def test_a_parked_question_survives_a_restart(A, monkeypatch):
    mod, _sent, rid, _ = A
    _post(mod, "/api/autoapply/agent/terms", {"record_id": rid, "title": "Data Privacy Agreement", "url": LAM_URL,
                                              "id": "r1", "park": _park(rid, batch=True), "no_wait": True})
    importlib.reload(mod)                                   # the app restarted: the registry is empty
    with mod._ASKS_LOCK:
        assert "r1" not in mod._ASKS
    got = _post(mod, "/api/autoapply/agent/answer", {"id": "r1", "answer": AK.TERMS_ONCE, "exact": True})
    assert got["reply"].startswith("Got it: Just this one. I carry on")
    e = _parked(mod)[str(rid)]
    assert e["state"] == "answered" and e["via"] == "once"


def test_past_the_window_the_question_closes_and_the_job_leaves_the_list(A, monkeypatch):
    mod, _sent, rid, _ = A
    monkeypatch.setenv("SJ_AGENT_PARK_S", "5")
    _post(mod, "/api/autoapply/agent/ask", {"id": "x1", "question": "Years of experience?", "record_id": rid,
                                            "park": _park(rid, batch=True), "no_wait": True})
    assert _parked(mod)[str(rid)]["state"] == "waiting"
    rows = mod._parked_load()
    rows[str(rid)]["expires_at"] = time.time() - 1
    mod._parked_save(rows)
    assert _parked(mod) == {}
    with mod._ASKS_LOCK:
        assert mod._ASKS["x1"]["open"] is False
    assert mod._record_data(mod._get_record(rid)).get("agent_park") is None


# --------------------------------------------------------------------------- captcha, sign-in
def test_a_captcha_parks_with_continue(A):
    mod, _sent, rid, _ = A
    r = _post(mod, "/api/autoapply/agent/park", {"record_id": rid, "kind": "captcha", "page_url": LAM_URL, "run": RUN,
                                                 "message": "This page has a captcha. Solve it on the page, then press Continue."})
    assert r["ok"]
    row = _row(mod, rid)
    assert row["action"] == "continue" and "captcha" in row["stage_detail"]
    assert _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {})["reason"] == "waiting"
    assert _post(mod, f"/api/autoapply/agent/parked/{rid}/continue", {})["ok"]
    assert _parked(mod)[str(rid)]["state"] == "answered"
    assert _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {})["ok"]


def test_continue_never_skips_a_question(A):
    mod, _sent, rid, _ = A
    _post(mod, "/api/autoapply/agent/ask", {"id": "c1", "question": "Years of experience?", "record_id": rid,
                                            "park": _park(rid, batch=True), "no_wait": True})
    r = mod.app.test_client().post(f"/api/autoapply/agent/parked/{rid}/continue", json={}, headers=H)
    assert r.status_code == 400


# --------------------------------------------------------------------------- the standing choice
def test_the_persons_off_switch_is_never_turned_back_on_for_them(A):
    mod, _sent, rid, _ = A
    c = mod.app.test_client()
    assert c.get("/api/answers/basics", headers=H).get_json()["accept_required_terms"] == "ask"
    # asking, parking, answering "Just this one" leaves the switch off
    _post(mod, "/api/autoapply/agent/terms", {"record_id": rid, "title": "Data Privacy Agreement", "url": LAM_URL,
                                              "id": "d1", "park": _park(rid, batch=True), "no_wait": True})
    _post(mod, "/api/autoapply/agent/answer", {"id": "d1", "answer": AK.TERMS_ONCE, "exact": True})
    _get(mod, "/api/autoapply/agent/parked")
    assert c.get("/api/answers/basics", headers=H).get_json()["accept_required_terms"] == "ask"
    # the person's own "Yes" turns it back on
    d = c.post("/api/answers/basics", json={"fields": {}, "accept_required_terms": "always"}, headers=H).get_json()
    assert d["accept_required_terms"] == "always" and "terms_decided" not in d


def test_the_shell_helpers_ask_in_chunks_and_resume_parked_jobs():
    """agent.js: askLong goes on through "waiting" chunks, Stop closes the ask; the poller takes
    an answered parked job and re-runs it (re-opening the job when the pane moved on); a batch
    runs every job, sends ONE digest at the end and says how it went."""
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_agent_park.js")], capture_output=True, text=True,
                         timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


# --------------------------------------------------------------------------- Ready to send, page gone
def test_a_job_left_ready_to_send_offers_send_on_its_row_and_clears_when_sent(A):
    """After an unattended batch the person comes back to several Ready to send jobs whose pages
    are gone: each row offers Send (the shell fills it again and submits it in one click, or
    parks it when anything new comes up), with the review page's fingerprint to compare."""
    mod, _sent, rid, _ = A
    r = _post(mod, "/api/autoapply/agent/ready", {"record_id": rid, "sig": "1234:abcd", "accepted": ["Data Privacy Agreement"],
                                                  "run": RUN})
    assert r["ok"] and r["ready"]["sig"] == "1234:abcd"
    row = _row(mod, rid)
    assert row["action"] == "send" and row["ready_sig"] == "1234:abcd" and row["tile"] == "waiting"
    assert row["stage_detail"].startswith("Ready to send.")
    # a paused job is never offered Send
    _post(mod, "/api/autoapply/agent/ask", {"id": "rs1", "question": "Years of experience?", "record_id": rid,
                                            "park": _park(rid, batch=True), "no_wait": True})
    assert _row(mod, rid)["action"] == "answer"
    _post(mod, f"/api/autoapply/agent/parked/{rid}/take", {"drop": True})
    assert _row(mod, rid)["action"] == "send"
    assert _post(mod, "/api/autoapply/agent/ready", {"record_id": rid, "clear": True})["ok"]
    assert _row(mod, rid)["action"] != "send"
    assert _post(mod, "/api/autoapply/agent/ready", {"sig": "x"})["reason"] == "no-record"
