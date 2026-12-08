"""The free trial gets the whole app, with caps (the owner, 2026-12-08).

During an ACTIVE trial: Maud's chat and Autofill open (locked only in the preview, pinned in
tests/test_trial_app.py), ONE 5-minute live interview, and the broker may refuse Maud's chat with
402 trial_chat_used once the trial's share is spent. Pinned here, offline, on a temp data dir:
  * Round 2's status, start, briefing, timing and end for the trial interview;
  * a second trial interview (402 trial_interview_used) reaches the page as one inline line (no
    plan prompt on top);
  * the trial timekeeper: last question early, the goodbye at 4:30, never over an answer, the
    call ended well inside the broker's 6-minute stop;
  * trial_chat_used: its own reason end to end, one line in Maud's chat, never a wall;
  * the dev broker (backend/dev_trial.py) honours the same contract.
"""
from __future__ import annotations

import importlib
import io
import json
import re
import shutil
import subprocess
import urllib.error
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
EN = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
_GOOD = "At Acme I led a team of six and cut reporting time in half over eight weeks. " * 3
TRIAL_USAGE = {"plan": "free", "tier": "free", "avatar_seconds_left": 0, "access": "trial",
               "trial": {"state": "active", "ends_at": 1765818000}, "trial_interview_seconds": 300}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("RESUME_AGENT_DISABLE_STT", "1")
    import ui.app as A
    importlib.reload(A)
    monkeypatch.setattr(A, "_TRANSCRIPT_WAIT_S", 0)
    monkeypatch.setattr(A, "_broker_reachable", lambda: True)
    monkeypatch.setattr(A, "_broker_get", lambda path: (0, None))
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (0, None))
    return A, A.app.test_client()


def _prep(c):
    return c.post("/api/preps", json={"role": "Data Analyst", "company": "Acme",
                                      "jd": "SQL and Tableau dashboards for ops reporting."}).get_json()["prep"]


def _usage(A, monkeypatch, usage):
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, usage) if path == "/me/usage" else (404, None))


# --------------------------------------------------------------------------- Round 2 status
def test_the_trial_has_one_5_minute_live_interview(client, monkeypatch):
    A, c = client
    _usage(A, monkeypatch, TRIAL_USAGE)
    st = c.get("/api/interview/round2/status").get_json()
    assert st["available"] is True and st["source"] == "trial" and st["trial"] is True
    assert st["minutes"] == 5 and st["minutes_left"] is None
    # used: an active trial whose interview is done says so (a plan brings the full ones)
    _usage(A, monkeypatch, {**TRIAL_USAGE, "trial_interview_seconds": 0})
    st = c.get("/api/interview/round2/status").get_json()
    assert st["available"] is False and st["reason"] == "trial_used" and st["offer"] == "passes"
    # paid interviews come first: a plan's 20 minutes are not spent as the trial's 5
    _usage(A, monkeypatch, {**TRIAL_USAGE, "plan": "pass30", "tier": "pass30", "access": "paid",
                            "avatar_seconds_left": 1800})
    assert c.get("/api/interview/round2/status").get_json()["source"] == "plan"
    # an older broker that does not report the trial interview: as before, no live interview
    old = {k: v for k, v in TRIAL_USAGE.items() if k != "trial_interview_seconds"}
    _usage(A, monkeypatch, old)
    st = c.get("/api/interview/round2/status").get_json()
    assert st["available"] is False and st["reason"] == "no_pass"
    # the preview (no trial running): no trial interview, even if a stray count came back
    _usage(A, monkeypatch, {"plan": "free", "avatar_seconds_left": 0, "access": "preview",
                            "trial_interview_seconds": 0})
    assert c.get("/api/interview/round2/status").get_json()["reason"] == "no_pass"


# --------------------------------------------------------------------------- Round 2 start
def test_the_trial_start_sends_the_5_minute_briefing_and_timing(client, monkeypatch):
    A, c = client
    prep = _prep(c)
    _usage(A, monkeypatch, TRIAL_USAGE)
    sent = {}

    def post(path, body):
        sent["path"], sent["body"] = path, body
        return 200, {"session_url": "https://tavus/join?t=x", "provider_session_id": "c9",
                     "trial": True, "max_seconds": 300}
    monkeypatch.setattr(A, "_broker_post", post)
    r = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True})
    assert r.status_code == 200, r.get_json()
    d = r.get_json()
    assert d["source"] == "trial" and d["trial"] is True and d["max_minutes"] == 5
    prompt = sent["body"]["context"]["prompt"]
    assert "5-minute practice interview" in prompt and "about 2 questions" in prompt
    assert "There is no segment for the candidate's questions" in prompt
    assert "never ask whether they have a question for you" in prompt
    assert "20-minute" not in prompt and "4 to 6 questions" not in prompt
    assert len(re.findall(r"^- .*\(probes: ", prompt, re.M)) <= 2          # about 2 questions
    t = d["timing"]
    assert t["total"] == 300 and t["close_at"] == 270 and t["minutes"] == 5 and t["trial"] is True
    assert "candidate_questions" not in t                                  # no questions segment
    assert t["last_question"] + 90 <= t["close_at"]                        # time to answer it
    assert t["close_patient"] is True and t["answer_grace"] <= 45
    assert t["hard_end"] + 25 < 360                                        # inside the broker stop
    assert t["goodbye"].startswith("That brings us to the end of your trial interview.")
    assert "Full 20-minute interviews come with a SponsorJobs plan." in t["goodbye"]
    stored = c.get(f"/api/interviews/{d['interview_id']}").get_json()["interview"]
    assert stored["source"] == "trial" and stored["max_minutes"] == 5


def test_a_second_trial_interview_is_a_402_the_page_turns_into_the_plan_prompt(client, monkeypatch):
    A, c = client
    prep = _prep(c)
    # the engine's own check first: the trial interview is used, so the broker is never asked
    _usage(A, monkeypatch, {**TRIAL_USAGE, "trial_interview_seconds": 0})
    monkeypatch.setattr(A, "_broker_post", lambda path, body: pytest.fail("asked the broker"))
    r = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True})
    assert r.status_code == 402 and r.get_json()["reason"] == "trial_used"
    _usage(A, monkeypatch, TRIAL_USAGE)        # a status a moment old still says "available"
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (402, {
        "error": "Your trial interview is used.", "reason": "trial_interview_used",
        "tier": "free", "access": "trial"}))
    r = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True})
    assert r.status_code == 402
    d = r.get_json()
    assert d["error"] == "round2_unavailable" and d["reason"] == "trial_interview_used"
    assert d["offer"] == "passes" and d["can_buy"] is False
    # the page: the 402 with that reason says it once, inline (the intro's line and its See plans),
    # with no plan prompt on top
    begin = APP_JS.split("async function beginLive()", 1)[1][:2500]
    used = begin.split('data.reason === "trial_interview_used" || data.reason === "trial_used"', 1)[1][:400]
    assert 'renderR2Act({ available: false, reason: "trial_used", trial: true });' in used
    assert "__planPrompt" not in used.split("return;", 1)[0]
    assert "trial_interview_used: [" not in APP_JS and "plan.ivUsedH" not in EN


def test_a_short_trial_interview_is_scored_from_the_broker_transcript(client, monkeypatch):
    A, c = client
    prep = _prep(c)
    _usage(A, monkeypatch, TRIAL_USAGE)
    turns = [
        {"role": "interviewer", "content": "Hi, this is a 5-minute practice interview. Tell me about yourself.",
         "seconds_from_start": 0, "duration": 5},
        {"role": "candidate", "content": _GOOD, "seconds_from_start": 6, "duration": 50},
        {"role": "interviewer", "content": "Tell me about a time a dashboard changed a decision.",
         "seconds_from_start": 60, "duration": 4},
        {"role": "candidate", "content": _GOOD, "seconds_from_start": 65, "duration": 60},
        {"role": "candidate", "content": "TIME NOTE: The time is up. Close the interview now.",
         "seconds_from_start": 270, "duration": 1},
        {"role": "interviewer", "content": A.TRIAL_GOODBYE, "seconds_from_start": 271, "duration": 12},
    ]
    calls = []

    def post(path, body):
        calls.append(path)
        if path == "/avatar/session/start":
            return 200, {"session_url": "https://tavus/j?t=x", "provider_session_id": "c3",
                         "trial": True, "max_seconds": 300}
        if path == "/avatar/session/end":
            return 200, {"transcript": turns}
        return 404, None
    monkeypatch.setattr(A, "_broker_post", post)
    iid = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True}).get_json()["interview_id"]
    r = c.post("/api/interviews/cvi/end", json={"interview_id": iid})
    assert r.status_code == 200, r.get_json()
    assert "/avatar/session/end" in calls                 # the trial's call is ended on the broker too
    rep, iv = r.get_json()["report"], r.get_json()["interview"]
    assert iv["source"] == "trial" and rep["source"] == "trial"
    assert isinstance(rep["score"], int) and rep["why"] and rep["duration_s"] == 283
    assert len(rep["answers"]) == 2                       # the time note is never scored
    assert not any("TIME NOTE" in t["content"] for t in rep["transcript"])
    # one answer is enough for a report too
    turns[:] = turns[:2]
    iid = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True}).get_json()["interview_id"]
    rep = c.post("/api/interviews/cvi/end", json={"interview_id": iid}).get_json()["report"]
    assert len(rep["answers"]) == 1 and isinstance(rep["score"], int)


def test_the_report_after_a_trial_interview_has_one_plan_line_under_the_score():
    assert EN["rep.trialPlan"] == "Full 20-minute practice interviews come with a plan."
    assert "renderR2Report((d && d.report) || {}, id, { trial: ((d && d.interview) || {}).source === \"trial\" });" in APP_JS
    html = APP_JS.split("function reportA2Html(rep, o)", 1)[1]
    stats_end = html.index('<div class="a2-stats">')
    plan_at = html.index('${o.trial ? `<div class="a2-plan">')
    why_at = html.index('${rep.why ? `<p class="a2-why">')
    assert stats_end < plan_at < why_at                    # directly under the score band
    assert 'id="a2Plans"' in html and '$("#a2Plans")?.addEventListener("click", () => openUpgrade());' in APP_JS


def test_the_live_interview_entry_says_it_is_a_5_minute_trial_interview():
    assert EN["r2.trialLine"] == "Free trial: one 5-minute interview"
    assert EN["prep.tile2DTrial"] == "Five minutes with a live interviewer, free in your trial."
    assert "r2.tileTrial" not in EN
    act = APP_JS.split("function renderR2Act(st) {", 1)[1][:1800]
    assert 'T("r2.trialLine", "Free trial: one 5-minute interview")' in act
    assert 'st.reason === "trial_used"' in act
    tile = APP_JS.split("async function paintRound2Tile() {", 1)[1][:1400]
    # said once, in the tile's body; no Plan tags and no extra note while the trial interview is open
    assert 'T(key, "Five minutes with a live interviewer, free in your trial.")' in tile
    assert 'window.__trialIvOpen = trial;' in tile and "paintPassTags();" in tile
    assert 'el.hidden = !st || st.available || st.reason === "unreachable";' in tile
    tags = APP_JS.split("function paintPassTags() {", 1)[1][:400]
    assert "t.hidden = onPass || !!window.__trialIvOpen;" in tags



# --------------------------------------------------------------------------- the trial timekeeper (node)
NODE = shutil.which("node")
TK = ROOT / "ui" / "static" / "timekeeper.js"


def _tk(script, timing):
    from tests.test_timekeeper import HARNESS
    h = Path(__file__).with_name("_tk_trial_harness.js")
    h.write_text(HARNESS)
    try:
        out = subprocess.run([NODE, str(h), str(TK), json.dumps(timing), json.dumps(script)],
                             capture_output=True, text=True, timeout=60)
    finally:
        h.unlink(missing_ok=True)
    assert out.returncode == 0, out.stderr
    return [(int(s), kind, text) for s, kind, text in json.loads(out.stdout)]


def _turn(a, b, role):
    return [[a, "started_speaking", role], [b, "stopped_speaking", role]]


@pytest.fixture
def trial_timing(client):
    A, _ = client
    return A._cvi_trial_timing()


@pytest.mark.skipif(NODE is None, reason="needs node")
def test_trial_timekeeper_calls_the_last_question_and_closes_with_the_trial_goodbye(trial_timing):
    # intro 0-8, answer 10-70, Q1 72-78, answer 80-160, Q2 165-170, answer 172-250, quiet after
    script = (_turn(0, 8, "pal") + _turn(10, 70, "user") + _turn(72, 78, "pal") + _turn(80, 140, "user")
              + _turn(145, 150, "pal") + _turn(152, 250, "user") + _turn(271, 283, "pal"))
    log = _tk(script, trial_timing)
    notes = [(s, x) for s, k, x in log if k == "note"]
    says = [(s, x) for s, k, x in log if k == "say"]
    assert any(s == 150 and "last main question" in x for s, x in notes)
    assert not any("one question for you" in x for _, x in says)        # no candidate's questions
    close = [(s, x) for s, x in says if "time is up" in x.lower()]
    assert len(close) == 1 and close[0][0] == 270
    assert "That brings us to the end of your trial interview." in close[0][1]
    end = [s for s, k, _ in log if k == "end"]
    assert end == [286]                                                 # 3 s after the goodbye


@pytest.mark.skipif(NODE is None, reason="needs node")
def test_trial_goodbye_waits_for_an_answer_under_way(trial_timing):
    # the person is mid-answer at 4:30 and finishes at 4:58: the goodbye comes at their pause
    log = _tk(_turn(200, 205, "pal") + _turn(207, 298, "user") + _turn(299, 311, "pal"), trial_timing)
    close = [s for s, k, x in log if k == "say" and "time is up" in x.lower()]
    assert close == [298]
    assert [s for s, k, _ in log if k == "end"] == [314]


@pytest.mark.skipif(NODE is None, reason="needs node")
def test_trial_goodbye_hears_out_a_question_just_asked(trial_timing):
    # the interviewer asks at 4:25-4:32; the person thinks, answers 4:36-5:00; the goodbye follows
    script = _turn(265, 272, "pal") + _turn(276, 300, "user") + _turn(301, 313, "pal")
    log = _tk(script, trial_timing)
    close = [s for s, k, x in log if k == "say" and "time is up" in x.lower()]
    assert close == [300]
    assert [s for s, k, _ in log if k == "end"][0] < 340


@pytest.mark.skipif(NODE is None, reason="needs node")
def test_trial_call_always_ends_inside_the_broker_stop(trial_timing):
    # a person who never stops talking: the goodbye waits answer_grace, then the backstop ends it
    log = _tk([[200, "started_speaking", "user"]], trial_timing)
    close = [s for s, k, x in log if k == "say" and "time is up" in x.lower()]
    assert close == [270 + trial_timing["close_wait"]]
    end = [s for s, k, _ in log if k == "end"]
    assert end and end[0] <= 350


# --------------------------------------------------------------------------- trial_chat_used
def test_trial_chat_used_is_its_own_reason_end_to_end(client, monkeypatch):
    A, c = client
    import llm.broker_client as bc

    def err(code, body):
        return urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(json.dumps(body).encode()))
    msg, reason, _ = bc.BrokerLLM._error(err(402, {"error": "x", "reason": "trial_chat_used",
                                                    "tier": "free", "access": "trial"}))
    assert reason == "trial_chat_used" and msg == bc.TRIAL_CHAT_USED_TEXT
    assert not re.search("[–—]", msg) and "resume" in msg.lower()
    # Maud's request parse passes it up (no silent fallback to the rules) ...
    from llm.broker_client import BrokerUnavailable
    import agent.home as H
    monkeypatch.setattr(A, "_paid_access", lambda: True)
    monkeypatch.setattr(A, "_make_llm", lambda: object())
    monkeypatch.setattr(H, "parse_request",
                        lambda llm, text: (_ for _ in ()).throw(BrokerUnavailable(msg, "trial_chat_used")))
    with pytest.raises(BrokerUnavailable):
        A._agent_parse("find me data jobs")

    # ... and the guard answers 402 with the reason, never a 503 outage
    @A.app.get("/api/_test_chat_used")
    @A._guard
    def _r():
        raise BrokerUnavailable(msg, "trial_chat_used")
    r = A.app.test_client().get("/api/_test_chat_used")
    assert r.status_code == 402 and r.get_json()["reason"] == "trial_chat_used"


def test_maud_says_chat_is_used_up_in_one_line_with_see_plans():
    ww = APP_JS.split("async function withWorking(fn, label) {", 1)[1][:900]
    assert 'if (e.reason === "trial_chat_used") chatUsedBubble();' in ww
    fn = APP_JS.split("function chatUsedBubble() {", 1)[1][:900]
    assert 'T("trial.chatUsed", "Chat is used up for this trial. Your resumes still work, and a plan keeps chat going.")' in fn
    assert 'T("outage.upgrade.btn", "See plans")' in fn and 'window.__trialGo("plans")' in fn
    # never the full-screen outage: there is no OUTAGE entry for it, and showOutage stops there
    assert "trial_chat_used:" not in APP_JS.split("const OUTAGE = {", 1)[1].split("};", 1)[0]
    assert EN["trial.chatUsed"].count(".") == 2


def test_new_trial_words_have_no_dashes_and_say_resume():
    import ui.app as A
    words = [EN[k] for k in ("trial.chatUsed", "r2.trialLine", "r2.trialUsed", "prep.tile2DTrial",
                             "r2.tileTrialUsed", "rep.trialPlan")]
    words += [A.TRIAL_GOODBYE, A._PAL_TRIAL_STRUCTURE]
    for w in words:
        assert not re.search("[–—]", w), w
        assert not re.search(r"\bCVs?\b|résumé", w), w
    for lang in ("de", "es", "fr", "pt"):
        loc = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        for k in ("trial.chatUsed", "r2.trialLine", "rep.trialPlan", "prep.tile2DTrial"):
            assert loc.get(k) and not re.search("[–—]", loc[k]), (lang, k)


# --------------------------------------------------------------------------- the dev broker
def test_the_dev_broker_honours_the_trial_contract(monkeypatch):
    from backend.broker import create_app
    app = create_app(period_fn=lambda: "2026-12")
    b = app.test_client()
    H = {"X-Tailor-User": "dev"}
    before = b.get("/me/usage", headers=H).get_json()
    assert "access" not in before and "trial_interview_seconds" not in before   # off by default
    assert b.post("/dev/trial", json={"state": "active"}, headers=H).status_code == 200
    u = b.get("/me/usage", headers=H).get_json()
    assert u["access"] == "trial" and u["trial"]["state"] == "active" and u["trial_interview_seconds"] == 300
    s = b.post("/avatar/session/start", json={"context": {}}, headers=H)
    assert s.status_code == 200 and s.get_json()["trial"] is True and s.get_json()["max_seconds"] == 300
    assert b.get("/me/usage", headers=H).get_json()["trial_interview_seconds"] == 0
    s = b.post("/avatar/session/start", json={"context": {}}, headers=H)
    assert s.status_code == 402
    assert {k: s.get_json()[k] for k in ("reason", "access")} == {"reason": "trial_interview_used", "access": "trial"}
    assert set(s.get_json()) >= {"error", "reason", "tier", "access"}
    sid = "fake-sess-1"
    tr = b.post("/avatar/session/end", json={"conversation_id": sid}, headers=H).get_json()["transcript"]
    assert [t["role"] for t in tr][:2] == ["interviewer", "candidate"]
    # Maud's chat once the trial's share is spent; the resumes' AI still answers
    b.post("/dev/trial", json={"state": "active", "chat_used": True}, headers=H)
    r = b.post("/llm/complete", json={"prompt": "hi", "purpose": "orb"}, headers=H)
    assert r.status_code == 402 and r.get_json()["reason"] == "trial_chat_used"
    assert b.post("/llm/complete", json={"prompt": "hi"}, headers=H).status_code == 200
    b.post("/dev/trial", json={"state": "off"}, headers=H)
    assert "access" not in b.get("/me/usage", headers=H).get_json()
    # hosted: no dev trial at all
    monkeypatch.setenv("RENDER", "1")
    hosted = create_app(period_fn=lambda: "2026-12").test_client()
    assert hosted.post("/dev/trial", json={"state": "active"}, headers=H).status_code == 403
    assert hosted.post("/avatar/session/end", json={}, headers=H).status_code == 404


# --------------------------------------------------------------------------- a trial call too short to count
def test_a_trial_call_under_a_minute_is_offered_again_not_scored_as_used():
    fin = APP_JS.split("async function r2Finish(id, opt) {", 1)[1][:1800]
    assert "if (opt && opt.trial && opt.secs < 60) {" in fin
    assert 'if (st && st.available && st.source === "trial") { renderR2TooShort(); return; }' in fin
    end = APP_JS.split("async function endCvi(opt) {", 1)[1][:900]
    assert "CVI_HEARD && CVI_HEARD_AT ? (Date.now() - CVI_HEARD_AT) / 1000 : 0" in end
    assert 'const trial = !!(R2 && R2.source === "trial");' in end
    short = APP_JS.split("function renderR2TooShort() {", 1)[1][:900]
    assert 'T("r2.tooShort", "That call was too short to count. You can start your trial interview again.")' in short
    assert "startRound2(" in short and "paintRound2Tile();" in short
    assert "plan" not in EN["r2.tooShort"].lower()
    assert not re.search("[\u2013\u2014]", EN["r2.tooShort"])


def test_the_dev_broker_gives_a_short_trial_call_back_at_most_twice():
    from backend.broker import create_app
    b = create_app(period_fn=lambda: "2026-12").test_client()
    H = {"X-Tailor-User": "dev"}
    b.post("/dev/trial", json={"state": "active"}, headers=H)
    for _ in range(2):
        assert b.post("/avatar/session/start", json={}, headers=H).status_code == 200
        b.post("/avatar/session/end", json={"conversation_id": "fake-sess-x"}, headers=H)
        assert b.get("/me/usage", headers=H).get_json()["trial_interview_seconds"] == 300
    assert b.post("/avatar/session/start", json={}, headers=H).status_code == 200
    b.post("/avatar/session/end", json={"conversation_id": "fake-sess-x"}, headers=H)
    assert b.get("/me/usage", headers=H).get_json()["trial_interview_seconds"] == 0     # the third counts
    # a call that ran long enough counts at once
    b.post("/dev/trial", json={"state": "off"}, headers=H)
    b.post("/dev/trial", json={"state": "active", "min_seconds": 0}, headers=H)
    b.post("/avatar/session/start", json={}, headers=H)
    b.post("/avatar/session/end", json={"conversation_id": "fake-sess-y"}, headers=H)
    assert b.get("/me/usage", headers=H).get_json()["trial_interview_seconds"] == 0


# --------------------------------------------------------------------------- the trial call is metered
def test_a_trial_call_sends_heartbeats_with_its_conversation(client, monkeypatch):
    A, c = client
    prep = _prep(c)
    _usage(A, monkeypatch, TRIAL_USAGE)
    beats = []

    def post(path, body):
        if path == "/avatar/session/start":
            return 200, {"session_url": "https://tavus/j?t=x", "provider_session_id": "c5",
                         "trial": True, "max_seconds": 300, "remaining": 300}
        if path == "/avatar/heartbeat":
            beats.append(body)
            used = sum(b["seconds"] for b in beats)
            return 200, {"remaining": max(0, 300 - used), "stop": used >= 360, "charged": 0, "trial": True}
        return 404, None
    monkeypatch.setattr(A, "_broker_post", post)
    iid = c.post("/api/interviews/cvi/start", json={"prep_id": prep["id"], "skip_screen": True}).get_json()["interview_id"]
    for _ in range(11):                                  # 5:30 of a trial call
        d = c.post("/api/interviews/cvi/heartbeat", json={"interview_id": iid, "seconds": 30}).get_json()
    assert beats[0] == {"seconds": 30, "conversation_id": "c5"}
    assert d["remaining"] == 0 and d["stop"] is False    # 0 left from 5:00 never stops the call
    d = c.post("/api/interviews/cvi/heartbeat", json={"interview_id": iid, "seconds": 30}).get_json()
    assert d["stop"] is True                             # the broker's 6-minute stop
    # the page meters the trial's call like the plan's, and ends it only on stop
    assert '(s.source === "plan" || s.source === "trial") && ++CVI_UNBILLED >= 30' in APP_JS
    assert '(R2.source === "plan" || R2.source === "trial") && CVI_UNBILLED > 0' in APP_JS
    assert ".then(d => { if (d && d.stop && CVI_CLOCK) endCvi(); })" in APP_JS
    # counting starts only once the interviewer is on screen
    assert "if (CVI_CALL && !CVI_HEARD) return;                  // still connecting: free" in APP_JS


def test_a_trial_call_runs_only_in_the_in_app_call():
    stage = APP_JS.split("function renderCviStage(s, pick) {", 1)[1][:9000]
    assert 'if (!window.Daily && s.source === "trial") { endCvi({ early: "no call object" }); return; }' in stage
    assert stage.index('s.source === "trial"') < stage.index("if (window.Daily) {")


def test_the_dev_broker_meters_the_trial_call():
    from backend.broker import create_app
    b = create_app(period_fn=lambda: "2026-12").test_client()
    H = {"X-Tailor-User": "dev"}
    b.post("/dev/trial", json={"state": "active"}, headers=H)
    b.post("/avatar/session/start", json={}, headers=H)
    r = b.post("/avatar/heartbeat", json={"seconds": 330, "conversation_id": "fake-sess-1"}, headers=H).get_json()
    assert r == {"remaining": 0, "stop": False, "charged": 0, "trial": True}
    r = b.post("/avatar/heartbeat", json={"seconds": 30}, headers=H).get_json()
    assert r["stop"] is True
    b.post("/avatar/session/end", json={"conversation_id": "fake-sess-1"}, headers=H)
    assert b.get("/me/usage", headers=H).get_json()["trial_interview_seconds"] == 0   # counted: used


def test_maud_chat_draws_no_empty_bubble_for_a_message_of_buttons_only():
    """The empty pill under Maud's answer: the chat's suggestions are a message with buttons and no
    words, and the small chat drew a text bubble for it anyway (its padding made the pill)."""
    js = (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
    body = js.split("function msgEl(m) {", 1)[1].split("\n  }\n", 1)[0]
    assert 'if (m.role === "working" || (m.text || "").trim()) {' in body
    css = (ROOT / "ui" / "static" / "orb_chat.css").read_text(encoding="utf-8")
    assert ".oc-text:empty { display: none; }" in css
