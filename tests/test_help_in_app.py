"""(2026-12-17, Kofi: "what is the purpose of having Maud!") Help ALWAYS opens Maud.

Account menu > Help opens Maud's small chat in help mode (miniHelp): her line "What can I help with?
Ask anything about the app, or talk to a person on our team.", "Connect me to an agent" from the
start, the four common questions, and "Or email support@sponsorjobs.ai" with Copy at the bottom.
There is no help panel, pop-up or page of its own, not even as a fallback.

  * No plan, trial or credit (chatLocked): help mode still opens, and its questions go to the free
    help answers (POST /api/help/ask, the broker's purpose "help", 20 a day), never the paid chat.
  * Maud switched off in Settings: she comes up for this help visit only (ORB.visit), the saved
    setting unchanged, and goes away again when the person closes her chat.
  * A resume being written or worked on: help opens at the end of that same chat.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

import ui.app as app
from llm.base import FakeLLM

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
CORE = ROOT / "ui" / "static" / "orb_chat_core.js"
ORB_CHAT = (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
ORB_HTML = (ROOT / "ui" / "templates" / "orb.html").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
LOCALES = sorted((ROOT / "ui" / "static" / "locales").glob("*.json"))
SUPPORT = "support@sponsorjobs.ai"
KEYS = ("help.title", "help.greet", "help.orEmail", "help.q.autofill", "help.q.plans", "help.copy", "help.copied")
GONE_KEYS = ("acct.help", "help.sub", "help.common", "help.askPh", "help.send", "help.backAsk", "help.gmail",
             "help.mailApp")


def _fn(src, name):
    m = re.search(r"(?:async\s+)?function\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src)
    assert m, name
    i, depth = m.end(), 1
    while depth:
        depth += {"{": 1, "}": -1}.get(src[i], 0)
        i += 1
    return src[m.start():i]


# ---------------------------------------------------------------- no help panel anywhere
def test_there_is_no_help_panel_or_help_modal_anywhere():
    for word in ("helpModal", "help-card", "helpPanel", "helpThread", "helpConnect", "helpGmail", "helpMailApp",
                 "closeHelp", 'id="helpAsk"', 'id="helpIn"'):
        assert word not in INDEX, word
        assert word not in APP, word
    for name in ("helpPanelOpen", "helpPanelPaint", "helpPanelSend", "helpPanelSupport", "helpPanelOn",
                 "helpQsPaint", "supportDraft"):
        assert not re.search(r"function\s+" + name + r"\b", APP), name
    for sel in (".help-card", ".help-thread", ".help-addr", ".help-email", ".help-gmail", ".help-mailapp",
                ".help-connect", ".help-ask", ".help-in ", ".help-qs"):
        assert sel not in CSS, sel
    # no mail app or Gmail from the app for Help
    assert "openSupportMail" not in APP and "openSupportGmail" not in APP


def test_menu_help_calls_mini_help_only():
    assert '$("#menuHelp")?.addEventListener("click", openHelp);' in APP
    body = _fn(APP, "openHelp")
    calls = set(re.findall(r"\b([A-Za-z_$][\w$]*)\s*\(", body)) - {"function", "openHelp"}
    assert calls == {"closeAcctMenu", "miniHelp"}, calls


# ---------------------------------------------------------------- help mode
def test_mini_help_opens_maud_in_help_mode_with_her_line_and_the_agent_button():
    mini = _fn(APP, "miniHelp")
    # never returns early for a locked chat: help is free for everyone
    assert "chatLocked" not in mini and "planGate" not in mini and "return false" not in mini
    assert "helpGreet()" in mini and "MINI.help = true" in mini and 'miniOpen("help")' in mini
    greet = _fn(APP, "helpGreet")
    assert 'OT("help.greet", "What can I help with? Ask anything about the app, or talk to a person on our team.")' in greet
    assert 'supportConnectBtn(m, "human_requested")' in greet and "msg-help" in greet
    # the gate: help mode opens with no plan; every other open keeps the plan prompt
    opener = _fn(APP, "miniOpen")
    assert "if (chatLocked() && !MINI.help) {" in opener and 'planGate("chat")' in opener
    # help mode ends when the chat closes
    assert "MINI.help = false" in _fn(APP, "miniClose")


def test_a_resume_being_built_keeps_its_chat_and_help_opens_at_its_end():
    mini = _fn(APP, "miniHelp")
    assert 'miniConvo() === "resume"' in mini and "BG_BUILD" in mini and "miniBusy()" in mini
    assert "if (!AGENT.on && !resumeHere) { resetBuilder(); setAgentMode(true); }" in mini
    # the help line goes at the end of whatever chat is on
    assert "chat.appendChild(m)" in _fn(APP, "helpGreet")
    # a build running does not hold the help box: only its own answer or the case being sent
    pay = _fn(APP, "miniPayload")
    assert "busy: help ? helpBusy() : miniBusy()" in pay
    assert "MINI.help ? helpBusy() : miniBusy()" in _fn(APP, "miniSend")
    # the case's words, the team line and the box follow help mode in a resume's chat too
    assert 'const sup = convo !== "resume" || help;' in pay and "team: sup && supportTalking()" in pay
    assert "const sup = supportHere();" in _fn(APP, "composerSend")
    assert "!supportHere()" in _fn(APP, "supportRender")


def test_help_questions_go_to_the_free_help_path_never_the_paid_chat():
    send = _fn(APP, "composerSend")
    # the case first, then help mode, before the paid assistant (agentAsk) or a resume turn
    i_help = send.index("helpAsk(val)")
    assert send.index("supportRequest(val)") < i_help < send.index("agentAsk(val)") < send.index("sendTurn(")
    ask = _fn(APP, "helpAsk")
    assert '"/api/help/ask"' in ask and "keep: true" in ask and "lang" in ask and "history" in ask
    assert "agentReply(" in ask and "rate_id: r.rate_id" in ask and "help_daily_limit" in ask
    for name in ("helpAsk", "helpRoute", "miniHelp", "helpGreet"):
        body = _fn(APP, name)
        assert "planGate" not in body and "/api/agent/ask" not in body and "agentAsk(" not in body, name
    # the common questions are chips that say themselves in the chat (miniChip -> miniSend -> composerSend)
    assert "else miniSend(label);" in _fn(APP, "miniChip")


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_help_route_matrix():
    """Help mode, or Maud's chat locked: the help answers. Otherwise the usual chat."""
    src = _fn(APP, "helpRoute")
    script = src + """
const cases = [];
for (const open of [false, true]) for (const help of [false, true]) for (const agent of [false, true])
  for (const locked of [false, true]) for (const page of [false, true]) {
    global.MINI = { open, help }; global.AGENT = { on: agent }; global.HELPQ = { page };
    global.chatLocked = () => locked;
    cases.push({ open, help, agent, locked, page, out: helpRoute() });
  }
console.log(JSON.stringify(cases));
"""
    out = json.loads(subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True).stdout)
    for c in out:
        if c["open"]:
            want = c["help"] or (c["agent"] and c["locked"])
        else:
            want = c["agent"] and (c["page"] or c["locked"])
        assert c["out"] == want, c
    # the small chat in help mode, locked or not, always goes to help
    assert all(c["out"] for c in out if c["open"] and c["help"])
    # the assistant with a plan, outside help mode: the usual chat
    assert not any(c["out"] for c in out if c["agent"] and not c["locked"] and not c["help"] and not c["page"])


# ---------------------------------------------------------------- Maud switched off in Settings
def test_maud_off_is_a_temporary_help_visit_and_the_setting_is_unchanged():
    mini = _fn(APP, "miniHelp")
    assert 'cfg.off_reason === "setting"' in mini and "ORB.visit = true" in mini and "ORB.visitHelp = true" in mini
    assert "orbApplyConfig()" in mini
    apply_ = _fn(APP, "orbApplyConfig")
    assert "(cfg.enabled || ORB.visit)" in apply_ and "if (on && !ORB.ready) orbSendBoot();" in apply_
    assert "if (ORB.on && !ORB.visit) orbDaily();" in apply_          # no daily line on a help visit
    # her window loaded after the click: help opens then
    assert "if (ORB.visitHelp && ORB.on) miniHelp();" in APP
    # closing the chat ends the visit: Maud goes away again
    close = _fn(APP, "miniClose")
    assert "if (ORB.visit) { ORB.visit = false; orbApplyConfig(); }" in close
    # the saved setting is never written by Help
    for name in ("openHelp", "miniHelp", "helpGreet", "helpInPage", "miniClose"):
        body = _fn(APP, name)
        assert "orbSettings(" not in body and "/api/orb/settings" not in body, name
    # paused by SponsorJobs, or no desktop shell: Maud's chat in the page, never a panel
    assert "helpInPage()" in mini
    page = _fn(APP, "helpInPage")
    assert "openAgent()" in page and "helpGreet(true)" in page and "HELPQ.page = AGENT.on" in page


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_maud_off_visit_shows_her_then_hides_her_on_close():
    """orbApplyConfig with the visit flag, run on its own: on during the visit, off after."""
    src = _fn(APP, "orbApplyConfig")
    script = src + """
const sent = [];
global.ORB_SHELL = {}; global.OrbCore = {}; global.MINI = { open: true };
global.ORB = { cfg: { enabled: false, setting: false, off_reason: "setting" }, ready: true, visit: false, on: false };
global.document = { documentElement: { classList: { toggle: () => {} } } };
global.orbDaily = () => sent.push("daily"); global.orbHideMsg = () => {}; global.orbSendBoot = () => sent.push("boot");
global.orbPaintSettings = () => {}; global.orbPush = () => {};
orbApplyConfig(); const before = ORB.on;
ORB.visit = true; orbApplyConfig(); const during = ORB.on;
ORB.visit = false; orbApplyConfig(); const after = ORB.on;
console.log(JSON.stringify({ before, during, after, sent, setting: ORB.cfg.setting }));
"""
    out = json.loads(subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True).stdout)
    assert out == {"before": False, "during": True, "after": False, "sent": [], "setting": False}


# ---------------------------------------------------------------- the address line
def test_the_address_line_and_copy_are_in_maud_s_chat():
    pay = _fn(APP, "miniPayload")
    assert "const help = !!MINI.help;" in pay and "miniHelpAsked()" in pay and "{ asked, help }" in pay
    assert 'OT("help.title", "Help")' in pay
    assert "email: SUPPORT_EMAIL" in pay and 'OT("help.orEmail", "Or email")' in pay and 'OT("help.copy", "Copy")' in pay
    assert 'id="ocMail"' in ORB_HTML and 'id="ocMailCopy"' in ORB_HTML and "mailto" not in ORB_HTML
    assert "navigator.clipboard.writeText(String(h.email" in ORB_CHAT and "drawMail(compact ? {} : c)" in ORB_CHAT
    # her chat in the page (no Maud window): the same line inside her help line
    extras = _fn(APP, "helpPageExtras")
    assert "SUPPORT_EMAIL" in extras and "navigator.clipboard.writeText(SUPPORT_EMAIL)" in extras
    assert "OrbChatCore.HELP_STARTER" in extras and "helpAsk(b.textContent)" in extras


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_help_chips_are_the_four_help_questions_until_the_person_asks():
    script = (
        "const C = require(process.argv[1]);"
        "console.log(JSON.stringify({"
        " fresh: C.chips({ help: true, convo: 'assistant' }),"
        " asked: C.chips({ help: true, convo: 'assistant', asked: true }),"
        " filling: C.chips({ help: true, convo: 'assistant', filling: true, stop: true }).map(c => c.id),"
        " plain: C.chips({ convo: 'assistant' }).map(c => c.id), starters: C.HELP_STARTER }));"
    )
    out = json.loads(subprocess.run(["node", "-e", script, str(CORE)], capture_output=True, text=True, check=True).stdout)
    assert [c["id"] for c in out["fresh"]] == ["autofillHow", "sponsors", "tailorHow", "plans"] == out["starters"]
    assert all(c["starter"] for c in out["fresh"])
    assert out["fresh"][0]["k"] == "help.q.autofill" and out["fresh"][3]["k"] == "help.q.plans"
    assert out["asked"] == []
    assert out["filling"] == []        # no action chips in the chat (2026-12-23)
    assert out["plain"] == ["sponsors", "stemOpt", "tailorHow", "practice"]


# ---------------------------------------------------------------- the engine: no plan needed
class Broker:
    def __init__(self):
        self.cases = []

    def post(self, path, body):
        if path == "/support/cases":
            self.cases.append(body)
            return 200, {"case": {"ref": "SJ-1234", "status": "waiting"}, "team_online": True}
        return 404, {}

    def get(self, path):
        return 200, {"case": None, "messages": []}


@pytest.fixture()
def eng(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.delenv("TAILOR_BROKER_URL", raising=False)
    monkeypatch.setattr(app, "_orb_quiet", lambda now: False)
    monkeypatch.setattr(app, "_orb_candidates", lambda now: [])
    fake = FakeLLM()
    monkeypatch.setattr(app, "_make_llm", lambda: fake)
    # a preview account: no plan, no trial, no credit
    monkeypatch.setattr(app, "_access_state", lambda force=False: {"access": "preview", "trial": {"state": "none"}})
    b = Broker()
    monkeypatch.setattr(app, "_broker_post", b.post)
    monkeypatch.setattr(app, "_broker_get", b.get)
    c = app.app.test_client()
    c.broker = b
    return c


def test_with_no_plan_help_mode_gets_an_answer_and_a_case_carries_it(eng):
    from orb.store import OrbStore
    r = eng.post("/api/help/ask", json={"question": "How does Autofill work?", "page": "jobs", "lang": "en", "keep": True})
    d = r.get_json()
    assert r.status_code == 200 and d["ok"] and d["message"] and "rate_id" in d
    st = OrbStore(app.DB_PATH)
    try:
        turns = st.turns()
    finally:
        st.close()
    assert [t["role"] for t in turns][-2:] == ["you", "assistant"]
    # without keep (the eval) nothing is kept and nothing is rated
    d2 = eng.post("/api/help/ask", json={"question": "Is there a free trial?"}).get_json()
    assert d2["rate_id"] is None
    st = OrbStore(app.DB_PATH)
    try:
        assert len(st.turns()) == len(turns)
    finally:
        st.close()
    # "Connect me to an agent" and the request, with no plan
    c = eng.post("/api/support/connect", json={"reason": "human_requested"}).get_json()
    assert c["ok"] and c["line"] == "ask" and c["support"]["asking"]
    s = eng.post("/api/support/send", json={"request": "Autofill skipped my school", "app_version": "0.9"}).get_json()
    assert s["ok"] and s["ref"] == "SJ-1234" and s["line"] == "sent_online"
    sent = eng.broker.cases[-1]
    assert sent["summary"] == "Autofill skipped my school"
    assert any("How does Autofill work?" in str(m) for m in sent["messages"])


# ---------------------------------------------------------------- words
def test_help_words_are_in_every_language_without_dashes_and_the_panel_words_are_gone():
    for loc in LOCALES:
        d = json.loads(loc.read_text("utf-8"))
        for k in KEYS:
            v = d.get(k)
            assert v, (loc.name, k)
            assert not re.search(r"[—–]", v), (loc.name, k)
            if loc.name == "en.json":
                assert not re.search(r"\bCV\b", v) and "résumé" not in v.lower(), k
        for k in GONE_KEYS:
            assert k not in d, (loc.name, k)
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text("utf-8"))
    assert en["help.greet"] == "What can I help with? Ask anything about the app, or talk to a person on our team."
    assert en["help.q.autofill"] == "How does Autofill work?"
    # the new code and comments carry no dashes either
    for name in ("openHelp", "miniHelp", "helpGreet", "helpInPage", "helpPageExtras", "helpAsk", "helpRoute"):
        assert not re.search(r"[—–]", _fn(APP, name)), name


def test_maud_s_chat_shows_the_reply_after_the_person_acts():
    """Live check 2026-12-17: "Connect me to an agent" sits at the top of a long help chat; after the
    click the reply came below the fold. What the person sends or presses brings the chat to its latest
    line, and it stays there while the chips and the team line change its size."""
    assert 'if (op === "send" || op === "chip" || op === "btn") pinned = true;' in ORB_CHAT
    assert "new ResizeObserver(() => { if (pinned && !list.hidden && !atKey) toBottom(); })" in ORB_CHAT
    assert "const stay = pinned || nearBottom();" in ORB_CHAT
