"""Where Autofill and the agent stop (autoapply/stoplog.py): the event builder, the local log, the
background send, and the engine route. An event says where and why, never who: no saved profile
value, email address, phone, link or typed value gets through, whatever the shell sends. The agent
loop's side (which stops make an event) is tests/js/test_stoplog_events.js, run below. Every value
here is made up.
"""
from __future__ import annotations

import importlib
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from autoapply import stoplog

ROOT = Path(__file__).resolve().parents[1]
ME = {"full_name": "Avery Example", "email": "avery.example@mail.test", "phone": "5550102000",
      "city": "Springfield", "street": "12 Sample Street", "answer": "Northwind Labs Fellowship"}


def test_only_the_listed_fields_survive_and_texts_are_scrubbed():
    raw = {"type": "asked_person", "url": "https://acme.wd1.myworkdayjobs.com/en-US/x/apply?token=abc",
           "page_kind": "form", "question": "Is avery.example@mail.test still right? We call (555) 010-2000.",
           "options": ["Yes, Avery Example", "No", "x" * 200] + ["more"] * 10,
           "reason": "Typed 12 Sample Street into Address; see https://acme.test/help",
           "steps": 7, "cost": 0.04123, "version": "0.9.1",
           "name": "Avery Example", "answers": {"Gender": "Male"}, "resume": "my whole resume", "typed": "5550102000"}
    e = stoplog.build(raw, ME)
    assert set(e) == {"at", "host", "ats", "page_kind", "type", "question", "options", "reason", "steps", "cost", "version"}
    # "at" is the clock: digits like 555 can appear in it by chance, so it is left out of the scan
    flat = json.dumps({k: v for k, v in e.items() if k != "at"})
    for bad in ("Avery", "avery.example", "555", "010-2000", "12 Sample Street", "acme.test", "token=abc", "whole resume", "Male"):
        assert bad not in flat, bad
    assert e["host"] == "acme.wd1.myworkdayjobs.com" and e["ats"] == "workday"
    assert len(e["options"]) == 8 and len(e["options"][2]) == stoplog.MAX_OPTION
    assert e["question"] == "Is [x] still right? We call [x]."
    assert e["cost"] == 0.0412 and e["steps"] == 7


@pytest.mark.parametrize("host,ats", [("job-boards.greenhouse.io", "greenhouse"), ("jobs.lever.co", "lever"),
                                      ("jobs.ashbyhq.com", "ashby"), ("careers-x.icims.com", "icims"),
                                      ("careers.lamresearch.com", "careersite"), ("", "")])
def test_the_hiring_system_by_host(host, ats):
    assert stoplog.ats_of(host) == ats


def test_an_unknown_type_is_no_event():
    assert stoplog.build({"type": "drop table"}, ME) is None
    assert stoplog.build({"type": "captcha", "page_kind": "weird"}, ME)["page_kind"] == "other"


def test_the_local_log_and_the_background_send(tmp_path):
    sent = []
    ok = {"v": False}

    def send(evs):
        if not ok["v"]:
            return False                                   # offline: kept for the next batch
        sent.append(list(evs))
        return True

    stoplog.configure(tmp_path / "stoplog.jsonl", send=send)
    try:
        evs = [stoplog.build({"type": "captcha", "host": "a.test"}, ME) for _ in range(stoplog.BATCH + 5)]
        assert stoplog.record(evs) == stoplog.BATCH + 5
        assert stoplog.flush_once() == 0 and len(stoplog.pending()) == stoplog.BATCH + 5
        ok["v"] = True
        assert stoplog.flush_once() == stoplog.BATCH
        assert stoplog.flush_once() == 5
        assert stoplog.pending() == [] and [len(b) for b in sent] == [stoplog.BATCH, 5]
        # the log keeps the newest KEEP_LINES
        stoplog.record([evs[0]] * (stoplog.KEEP_LINES + 10))
        lines = (tmp_path / "stoplog.jsonl").read_text(encoding="utf-8").splitlines()
        assert len(lines) == stoplog.KEEP_LINES
    finally:
        stoplog.configure(None, None)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    return A, A.app.test_client()


def test_the_route_keeps_scrubbed_events_and_sends_them_in_the_background(client, monkeypatch):
    A, c = client
    posted = []
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (posted.append((path, body)) or (200, {"ok": True})))
    monkeypatch.setattr(A, "_stoplog_values", lambda: {"email": "avery.example@mail.test", "name": "Avery Example"})
    r = c.post("/api/autoapply/stoplog", json={"events": [
        {"type": "cost_cap", "url": "https://job-boards.greenhouse.io/acme/jobs/1", "question": "Avery Example, why us?",
         "reason": "budget", "steps": 12, "cost": 0.31, "email": "avery.example@mail.test"},
        {"type": "nonsense"}]})
    assert r.get_json() == {"ok": True, "kept": 1}
    import time
    for _ in range(50):
        if posted:
            break
        time.sleep(0.05)
    assert posted and posted[0][0] == "/v1/autofill/events"
    body = json.dumps(posted[0][1])
    assert "Avery" not in body and "avery.example" not in body
    assert posted[0][1]["events"][0]["ats"] == "greenhouse" and posted[0][1]["events"][0]["type"] == "cost_cap"


# ------------------------------------------------------------------ run logging (2026-12-10)
RID = "abcDEF123_-x"


def test_a_run_id_passes_through_and_a_bad_one_is_dropped():
    e = stoplog.build({"type": "captcha", "host": "a.test", "run_id": RID}, ME)
    assert e["run_id"] == RID
    for bad in ("avery.example@mail.test", "short", "x" * 41, "has space here", 12345678, "12345678", "a5550102000", ["abcdefgh"]):
        assert "run_id" not in stoplog.build({"type": "captcha", "run_id": bad}, ME), bad
    # an old stop without one keeps its old shape exactly
    assert "run_id" not in stoplog.build({"type": "captcha"}, ME)


def test_run_finished_keeps_labels_only_scrubbed_and_capped():
    left = ["Avery Example, why us?", "Email (avery.example@mail.test)", "  ", 42, None] + [f"Question {i} " + "y" * 200 for i in range(30)]
    raw = {"type": "run_finished", "run_id": RID, "url": "https://job-boards.greenhouse.io/acme/jobs/1", "outcome": "needs_person",
           "pages": 3, "filled": 14, "left": left, "steps": 9, "cost": 0.123456, "version": "0.9.1",
           "detail": {"part": 2, "agent": "sent", "values": {"email": "avery.example@mail.test"}},
           "values": ["Avery Example"], "answers": {"Why us?": "Northwind Labs Fellowship"}}
    e = stoplog.build(raw, ME)
    assert e["type"] == "run_finished" and e["run_id"] == RID and e["outcome"] == "needs_person"
    assert e["pages"] == 3 and e["filled"] == 14 and e["steps"] == 9 and e["cost"] == 0.1235 and e["ats"] == "greenhouse"
    assert e["detail"] == {"part": 2, "agent": "sent", "did": [], "replies": []}
    assert len(e["left"]) == stoplog.MAX_LEFT and all(len(x) <= stoplog.MAX_LABEL for x in e["left"])
    assert e["left"][:2] == ["[x], why us?", "Email ([x])"]
    flat = json.dumps({k: v for k, v in e.items() if k != "at"})
    for bad in ("Avery", "avery.example", "Northwind"):
        assert bad not in flat, bad
    assert set(e) == {"at", "host", "ats", "page_kind", "type", "question", "options", "reason", "steps", "cost", "version",
                      "run_id", "outcome", "pages", "filled", "left", "detail"}


def test_run_finished_and_finish_decision_take_only_listed_words():
    e = stoplog.build({"type": "run_finished", "outcome": "hacked", "pages": 10_000, "filled": -3, "left": "not a list",
                       "detail": {"part": 0, "agent": "maybe"}}, ME)
    assert e["outcome"] == "other" and e["pages"] == 99 and e["filled"] == 0 and e["left"] == []
    assert e["detail"] == {"part": 1, "agent": "", "did": [], "replies": []}
    for o in stoplog.OUTCOMES:
        assert stoplog.build({"type": "run_finished", "outcome": o}, ME)["outcome"] == o
    d = stoplog.build({"type": "finish_decision", "run_id": RID, "outcome": "refused", "url": "https://jobs.lever.co/acme/1",
                       "detail": {"why": "empty", "refused": "paid_only", "left": 3, "handed": 1, "invalid": 0, "next": 1, "modal": "",
                                  "label": "Avery Example"}}, ME)
    assert d["outcome"] == "refused" and d["ats"] == "lever" and d["run_id"] == RID
    assert d["detail"] == {"why": "empty", "refused": "paid_only", "left": 3, "handed": 1, "invalid": 0, "next": True, "modal": False}
    junk = stoplog.build({"type": "finish_decision", "outcome": "launch", "detail": {"why": "because", "refused": "no"}}, ME)
    assert junk["outcome"] == "skipped" and junk["detail"]["why"] == "" and junk["detail"]["refused"] == ""
    assert "left" not in d and "pages" not in d


def test_a_popup_stop_is_a_stop_with_its_title_scrubbed():
    e = stoplog.build({"type": "popup_stop", "run_id": RID, "page_kind": "form",
                       "question": "Welcome back, Avery Example! Call (555) 010-2000"}, ME)
    assert e["type"] == "popup_stop" and e["question"] == "Welcome back, [x]! Call [x]" and e["run_id"] == RID
    assert "outcome" not in e and "popup_stop" not in stoplog.RUN_TYPES


def test_the_route_keeps_the_new_kinds(client, monkeypatch):
    A, c = client
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (200, {"ok": True}))
    monkeypatch.setattr(A, "_stoplog_values", lambda: {"name": "Avery Example"})
    r = c.post("/api/autoapply/stoplog", json={"events": [
        {"type": "run_finished", "run_id": RID, "outcome": "ready_to_submit", "left": [], "filled": 12, "pages": 1},
        {"type": "finish_decision", "run_id": RID, "outcome": "skipped", "detail": {"why": ""}},
        {"type": "popup_stop", "run_id": RID, "question": "Avery Example, accept cookies?"}]})
    assert r.get_json() == {"ok": True, "kept": 3}
    lines = [json.loads(x) for x in (A._DATA / "stoplog.jsonl").read_text(encoding="utf-8").splitlines()]
    assert [x["type"] for x in lines] == ["run_finished", "finish_decision", "popup_stop"]
    assert {x["run_id"] for x in lines} == {RID} and lines[2]["question"] == "[x], accept cookies?"


def test_autofill_runlog_js():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_autofill_runlog.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def test_agent_stop_events_js():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_stoplog_events.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
