"""Maud's eyes (2026-12-24): one look at ONE stubborn box during the first fill.

autoapply/eyes.py owns the prompt and the checks on the model's reply; /api/autoapply/look is the
route the shell's eyes (shell-electron/eyes.js) call once a step; tests/js/test_eyes.js runs the
whole look in headless Chromium (the long list, the nested list, the typeahead, the limits, the
safety checks, and the walk's hook: one look, no second pass)."""
from __future__ import annotations

import importlib
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from autoapply import eyes

ROOT = Path(__file__).resolve().parents[1]
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
REQ = {"question": "How did you hear about us?", "answer": "SponsorJobs", "fallback": ["Other", "Job board"],
       "kind": "list", "step": 1, "w": 600, "h": 400, "image": PNG}


class Seeing:
    """A scripted model: its replies in order, and what it was sent."""
    model = "claude-sonnet-5-5"

    def __init__(self, *replies):
        self.replies = list(replies)
        self.sent = []
        self.last_usage = {"input": 900, "output": 40}

    def form_look(self, system, user, image_b64):
        self.sent.append((system, user, image_b64))
        r = self.replies.pop(0) if self.replies else {"do": "stop"}
        return r if isinstance(r, str) else json.dumps(r)


def test_a_click_is_a_point_inside_the_picture():
    s = eyes.parse_step('{"do": "click", "x": 950, "y": -5, "row": "Other"}', REQ)
    assert s["ok"] and s["do"] == "click" and s["x"] == 599 and s["y"] == 0 and s["row"] == "Other"
    assert not eyes.parse_step('{"do": "click"}', REQ)["ok"]                     # a click with no point
    assert not eyes.parse_step('{"do": "submit", "x": 1, "y": 1}', REQ)["ok"]    # never a step it does not know
    assert not eyes.parse_step("I think you should click Other", REQ)["ok"]
    sc = eyes.parse_step('{"do": "scroll", "x": 10, "y": 10, "dy": 99999}', REQ)
    assert sc["dy"] == eyes.MAX_SCROLL
    assert eyes.parse_step('{"do": "scroll", "x": 10, "y": 10}', REQ)["dy"] == 300


def test_only_the_decided_answer_or_its_fallback_rows_are_typed():
    assert eyes.parse_step('{"do": "type", "x": 5, "y": 5, "text": "Other"}', REQ)["ok"]
    assert eyes.parse_step('{"do": "type", "x": 5, "y": 5, "text": "Spons"}', REQ)["ok"]      # the start of it
    assert not eyes.parse_step('{"do": "type", "x": 5, "y": 5, "text": "Indeed"}', REQ)["ok"]  # an answer nobody decided
    assert not eyes.parse_step('{"do": "type", "x": 5, "y": 5, "text": "Sp"}', REQ)["ok"]      # too short to be the answer
    path = dict(REQ, answer="Job Board > Other", fallback=[])
    assert eyes.may_type("Job Board", path["answer"], []) and eyes.may_type("Other", path["answer"], [])


def test_self_identification_and_no_answer_are_never_looked_at():
    llm = Seeing({"do": "click", "x": 1, "y": 1})
    for q in ("What is your gender?", "Race / Ethnicity", "Veteran status", "Do you have a disability?"):
        out = eyes.look_step(dict(REQ, question=q, answer="Decline"), llm)
        assert out == {"ok": False, "why": "self-identification", "cost": 0.0}
    assert eyes.look_step(dict(REQ, answer=""), llm)["why"] == "no answer decided"
    assert eyes.look_step(dict(REQ, image=""), llm)["why"] == "no picture"
    assert eyes.look_step(dict(REQ, step=eyes.MAX_STEPS + 1), llm)["why"] == "out of steps"
    assert llm.sent == []                                     # nothing reached the model


def test_one_step_sends_the_box_picture_and_the_decided_answer():
    llm = Seeing({"do": "scroll", "x": 300, "y": 200, "dy": 240, "note": "Other is below"})
    out = eyes.look_step(dict(REQ, did=["clicked “Select...”"], step=2), llm)
    assert out["ok"] and out["do"] == "scroll" and out["dy"] == 240 and out["cost"] > 0
    system, user, image = llm.sent[0]
    assert image == PNG
    assert "Never click Submit" in system and "Only ever pick the target answer" in system
    assert "Question: How did you hear about us?" in user and "Target answer: SponsorJobs" in user
    assert "Other; Job board" in user and "clicked “Select...”" in user and "Step 2 of at most" in user


@pytest.fixture()
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    return A, A.app.test_client()


def test_the_route_answers_a_step_and_never_on_a_fill_by_hand_site(app, monkeypatch):
    A, c = app
    body = dict(REQ, url="https://jobs.lever.co/acme/1")
    # the test double cannot see: it says so, and the box stays the person's
    d = c.post("/api/autoapply/look", json=body).get_json()
    assert d["ok"] is True and d["do"] == "stop"
    llm = Seeing({"do": "click", "x": 40, "y": 300, "row": "Other"})
    monkeypatch.setattr(A, "_eyes_llm", lambda: llm)
    d = c.post("/api/autoapply/look", json=body).get_json()
    assert d["ok"] and d["do"] == "click" and d["row"] == "Other"
    assert c.post("/api/autoapply/look", json=dict(body, url="https://www.linkedin.com/jobs/view/1")).get_json()["why"] == "fill-by-hand"


def test_a_broker_that_cannot_see_turns_the_eyes_off(app, monkeypatch):
    A, c = app
    from llm.broker_client import NoVision

    class Blind(Seeing):
        def form_look(self, system, user, image_b64):
            raise NoVision("old broker")
    monkeypatch.setattr(A, "_eyes_llm", lambda: Blind())
    d = c.post("/api/autoapply/look", json=dict(REQ, url="https://jobs.lever.co/acme/1")).get_json()
    assert d == {"ok": False, "why": "no-eyes", "cost": 0.0}


def test_past_the_picture_cap_the_eyes_switch_off_quietly(app, monkeypatch):
    """The broker's picture cap answers 429 image_daily_limit: the eyes go off for the session (the
    shell's no-eyes latch) and no words about a limit, a day or a count reach the person."""
    import io
    import urllib.error
    from llm.broker_client import BrokerLLM, BrokerUnavailable
    body = json.dumps({"error": "Autofill could not look at this box.", "reason": "image_daily_limit"}).encode()
    err = urllib.error.HTTPError("http://b/llm/complete", 429, "Too Many", {}, io.BytesIO(body))
    msg, reason, _ = BrokerLLM._error(err)
    assert reason == "image_daily_limit"
    assert not re.search(r"limit|day|tomorrow|\d", msg, re.I)
    A, c = app

    class Capped(Seeing):
        def form_look(self, system, user, image_b64):
            raise BrokerUnavailable(msg, "image_daily_limit")
    monkeypatch.setattr(A, "_eyes_llm", lambda: Capped())
    d = c.post("/api/autoapply/look", json=dict(REQ, url="https://jobs.lever.co/acme/1")).get_json()
    assert d == {"ok": False, "why": "no-eyes", "cost": 0.0}
    worker = (ROOT / "worker" / "src" / "images.ts").read_text(encoding="utf-8")
    line = worker[worker.index("status: 429"):].split("\n")[0]
    assert not re.search(r"limit|day|tomorrow|allows", line.split("reason")[0], re.I)


def test_the_broker_client_believes_only_a_broker_that_read_the_picture(monkeypatch):
    from llm.broker_client import BrokerLLM, NoVision
    llm = BrokerLLM(broker_url="http://127.0.0.1:9", auth_token="t")
    sent = {}

    def fake_send(payload):
        sent.update(payload)
        return {"text": '{"do": "stop"}', "usage": {"input_tokens": 700, "output_tokens": 9}}
    monkeypatch.setattr(llm, "_send", fake_send)
    with pytest.raises(NoVision):
        llm.form_look("s", "u", PNG)
    assert sent["image"] == {"media_type": "image/png", "data": PNG} and sent["max_tokens"] <= 300
    monkeypatch.setattr(llm, "_send", lambda p: {"text": '{"do": "stop"}', "image": True, "usage": {"input_tokens": 700, "output_tokens": 9}})
    assert llm.form_look("s", "u", PNG) == '{"do": "stop"}' and llm.last_usage == {"input": 700, "output": 9}


def _playwright() -> bool:
    for c in (ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if (c / "package.json").exists():
            return True
    return False


@pytest.mark.skipif(not shutil.which("node") or not _playwright(), reason="needs node and playwright")
def test_the_look_in_a_real_browser():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_eyes.js")], capture_output=True, text=True, timeout=300)
    assert out.returncode == 0, out.stderr[-3000:] or out.stdout[-3000:]
    got = json.loads(out.stdout.strip().splitlines()[-1])
    assert got["ok"] and all(x["ms"] < 10000 for x in got["looks"])
    assert [x["ok"] for x in got["walk"]["looks"]] == [True, True, True] and not got["walk"]["needs"]


def test_the_walk_calls_the_eyes_once_at_the_hand_over_and_never_after():
    src = (ROOT / "shell-electron" / "guided.js").read_text(encoding="utf-8")
    assert src.count("deps.eyes(") == 2                       # the hand-over after two tries, the source question the plan left
    hook = src[src.index("Maud's eyes: both tries failed"):]
    assert "n >= MAX_TRIES" in hook[:400]
    shell = (ROOT / "shell-electron" / "eyes.js").read_text(encoding="utf-8")
    assert "const LOOK_MS = 10000;" in shell and "const LOOKS_PER_APP = 3;" in shell
    # never a review pass: nothing outside the walk's hand-over calls a look
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert main.count("eyes.look(") == 1


def test_the_installed_app_never_sends_the_picture_past_the_broker():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    packaged = main[main.index("if (app.isPackaged) {\n    // The official installer"):]
    assert "delete env.SJ_EYES_DIRECT;" in packaged[:700]
