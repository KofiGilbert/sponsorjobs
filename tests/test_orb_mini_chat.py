"""(2026-12-02, owner approved) The Orb's mini chat: one click on the Orb opens a small chat panel next
to him, the SAME conversation as the main chat. The behaviour runs under node and a headless Chromium
(tests/js/test_orb_chat.js); here, that it passes and that the app page and the shell are wired the
way the design says: the panel shows and sends through the main chat, it never opens by itself, no
double click anywhere, Cmd/Ctrl+J from the site, "Hide the assistant" in the Orb's menu."""
import json
import pathlib
import re
import shutil
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
ORB = (ROOT / "ui" / "static" / "orb.js").read_text(encoding="utf-8")
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
VIEW = (ROOT / "shell-electron" / "orb_view.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "orb.html").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")


def _fn(src, name):
    """The body of `function name(...) {...}` (or `async function`), by brace counting."""
    m = re.search(r"(?:async\s+)?function\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src)
    assert m, name
    i, depth = m.end(), 1
    while depth:
        depth += {"{": 1, "}": -1}.get(src[i], 0)
        i += 1
    return src[m.start():i]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_mini_chat_node_and_page_suite():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_orb_chat.js")], capture_output=True, text=True, timeout=300)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0, out.stdout[-4000:] + out.stderr[-2000:]
    assert summary.endswith(", 0 failed") and not summary.startswith("0 passed"), summary


def test_one_click_opens_it_and_there_is_no_double_click():
    click = ORB[ORB.index('ball.addEventListener("click"'):ORB.index('ball.addEventListener("keydown"')]
    assert "if (e.detail >= 2) return;" in click
    assert "setTimeout" not in click and "S.reset()" not in click, "no delay and no reset on a double click"
    assert "clickTimer" not in ORB
    # "Put back in the corner" moved to the Orb's menu
    assert 'id="orbReset"' in HTML and "S.reset(); S.event({ kind: \"reset\" })" in ORB
    # the app: the Orb's open toggles the mini chat
    handler = APP[APP.index("window.tailorShell.onOrbEvent((d) => {"):]
    assert 'if (d.kind === "open") {' in handler and "miniToggle(d.how);" in handler[:handler.index('d.kind === "act"')]
    assert 'd.kind === "chat"' in handler and "miniEvent(d);" in handler


def test_it_never_opens_by_itself():
    # MINI.open turns true in one place, and only the person's click or keys reach it
    assert len(re.findall(r"MINI\.open\s*=\s*true", APP)) == 1 and "MINI.open = true" in _fn(APP, "miniOpen")
    callers = [m.start() for m in re.finditer(r"\bminiOpen\(", APP)]
    # asksAll: the person's "All questions" in Maud's bubble (tests/test_add_to_resume_js.py)
    # miniIntroAsk: the person's "How it works" in Maud's first-visit bubble (tests/test_maud_page_intro.py)
    # miniHelp: the person's click on Help in the account menu (tests/test_help_in_app.py)
    bodies = {n: _fn(APP, n) for n in ("miniToggle", "miniEvent", "miniFromEditor", "miniForBuild", "miniAnswer", "asksAll",
                                       "miniIntroAsk", "miniHelp")}
    defn = APP.index("function miniOpen(")
    for at in callers:
        if at == defn + len("function "):
            continue
        assert any(APP.find(b) <= at < APP.find(b) + len(b) for b in bodies.values()), APP[at - 80:at + 40]
    toggles = [m.start() for m in re.finditer(r"\bminiToggle\(", APP)]
    for at in toggles:
        ctx = APP[max(0, at - 400):at]
        assert ("function miniToggle" in APP[at - 9:at + 12] or 'd.kind === "open"' in ctx or "isToggleKey" in ctx
                or "function miniEvent" in ctx), APP[at - 120:at + 30]
    for name in ("orbShowNudge", "orbPoll", "orbSend", "orbApplyConfig", "orbStart"):
        assert "miniOpen(" not in _fn(APP, name) and "miniToggle(" not in _fn(APP, name), name
    # the keys move only on the person's ask (a new focus token from miniOpen), never with new messages
    assert "MINI.focus = Date.now();" in _fn(APP, "miniOpen")
    # (2026-12-17) and on the person's own click on "Connect me to an agent": the box they write in
    assert "MINI.focus = Date.now();" in _fn(APP, "supportFocus")
    assert "supportFocus()" in _fn(APP, "supportConnect")
    assert len(re.findall(r"MINI\.focus\s*=", APP)) == 2
    assert "c.focus && c.focus !== chat.focus" in VIEW


def test_it_is_the_same_chat_as_the_main_one():
    payload = _fn(APP, "miniPayload")
    assert "C.messages([...chat.children], miniKey)" in payload, "the main chat's own messages"
    assert "composerSend(val);" in _fn(APP, "miniSend"), "sent through the main chat's own send"
    submit = APP[APP.index('$("#composer").addEventListener("submit"'):]
    assert "composerSend(val);" in submit[:400], "the composer sends through the same function"
    assert "chat: miniPayload()," in _fn(APP, "orbSend")
    # a press on a copied button presses the original, checked by its words
    btn = _fn(APP, "miniBtn")
    assert "OrbChatCore.buttonsOf(el)" in btn and "b.click();" in btn and 'String(d.label || "")' in btn
    # (2026-12-07, the owner) the small chat IS the chat: nothing in it opens a full-page chat
    orb_html = (ROOT / "ui" / "templates" / "orb.html").read_text(encoding="utf-8")
    orb_js = (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
    for src in (APP, orb_html, orb_js):
        assert "miniFull" not in src and "ocFull" not in src and "ocLineFull" not in src and "orbChat.full" not in src
    # the editor's "Write a new line" opens it with the words to start from, never the big chat
    # (2026-12-08) orbChatOn(): the Orb is on AND the account may use Maud's chat (paid only)
    assert "openChat: (draft) => { if (orbChatOn()) miniFromEditor(draft); else window.SJWorkspace.chatPanel(draft); }," in APP
    oc = _fn(APP, "miniFromEditor")
    assert 'miniOpen("editor")' in oc and "showView" not in oc and "MINI.draft = " in oc
    assert "draft: MINI.draft || null," in _fn(APP, "miniPayload")
    assert "c.draft.at !== draftSeen" in orb_js
    assert INDEX.index("orb_chat_core.js") < INDEX.index("filename='app.js'")


def test_the_chips_call_the_existing_actions():
    chip = _fn(APP, "miniChip")
    assert '"#bbFill .bb-stop, #bbFill .bb-tr-stop"' in chip and "agentStop()" in chip, "Pause = the run's own Stop"
    assert "[data-fd-tailor], #feedDetail [data-fd-open]" in chip, "Tailor for this job = the job page's own button"
    assert "orbBackToApplication()" in _fn(APP, "miniContinue") and '$("#bbFillHere")' in _fn(APP, "miniContinue")
    assert '$("#jfSearch")' in _fn(APP, "miniSimilar")
    assert '.bb-details-box' in _fn(APP, "miniWhy")


def test_shortcut_and_clicks_beside_it_in_the_shell():
    assert "orbChatKeys(wc);" in MAIN and "orbChatKeys(win.webContents);" in MAIN
    keys = _fn(MAIN, "orbChatKeys")
    assert 'before-input-event' in keys and "orbView.isChatKey(input, process.platform)" in keys
    assert '{ kind: "chat", op: "toggle", how: "key" }' in keys
    assert 'ipcMain.on("orb:through"' in MAIN and 'sendInputEvent({ type: "mouseWheel"' in MAIN
    assert 'through: (d) => ipcRenderer.send("orb:through", d)' in (ROOT / "shell-electron" / "orb_preload.js").read_text()
    assert "focusBack: orbFocusBack" in MAIN


def test_hide_the_assistant_and_every_new_string_in_every_language():
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    assert en["orb.off"] == "Hide Maud" and en["orb.reset"] == "Put back in the corner"
    keys = set(re.findall(r'"(orbChat\.[A-Za-z.]+)"', (ROOT / "ui" / "static" / "orb_chat_core.js").read_text() + APP))
    assert keys >= {"orbChat.close", "orbChat.ask", "orbChat.send", "orbChat.whyA", "orbChat.chip.pause",
                    "orbChat.chip.why", "orbChat.chip.continue", "orbChat.chip.tailor", "orbChat.chip.similar",
                    "orbChat.greet", "orbChat.chip.sponsors", "orbChat.chip.stemOpt", "orbChat.chip.tailorHow",
                    "orbChat.chip.practice"}
    for code in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{code}.json").read_text(encoding="utf-8"))
        missing = sorted(k for k in keys | {"orb.reset"} if not str(d.get(k, "")).strip())
        assert not missing, (code, missing)


def test_there_is_no_full_page_chat_to_show():
    """(2026-12-07, the owner) "We made the chat a pop up and we removed the full chat." Nothing
    shows the old chat screen: every start, reopen and return goes through showBuild (the resume
    page: its page when there is one, else its building state), and the conversation is the Orb's
    small chat, opened only for the person's own click."""
    ws = (ROOT / "ui" / "static" / "resume_workspace.js").read_text(encoding="utf-8")
    for src in (APP, ws, ORB, HTML, (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")):
        assert not re.search(r"""showView\(\s*["']builder["']\s*\)""", src)
    sb = _fn(APP, "showBuild")
    assert "ws.build();" in sb and "ws.open().then((ok) => { if (!ok) ws.build(); });" in sb and "if (o && o.chat) miniForBuild();" in sb
    # the person's own starts open the small chat; a load at start or a return never does
    assert "showBuild({ fresh: true, chat: true });" in _fn(APP, "tailorJob")
    assert "showBuild({ fresh: true, chat: true });" in _fn(APP, "openBuilder")
    assert "chat: true" not in _fn(APP, "resumeBuilder") and "showBuild({ fresh: true });" in _fn(APP, "resumeBuilder")
    assert _fn(APP, "miniForBuild").count("miniOpen(") == 1 and "if (orbChatOn() && !MINI.open)" in _fn(APP, "miniForBuild")
    # the assistant: the small chat on the page the person is on; the page's chat panel without the Orb
    agent = _fn(APP, "openAgent")
    assert "if (orbChatOn()) miniForBuild(); else window.SJWorkspace.build();" in agent and "showView" not in agent
    # a new chat has no page: the building state shows, never the page of the chat before
    assert "WS_LAST = null;" in _fn(APP, "resetBuilder")
    # the paste gate sits over the resume page now
    resume = INDEX[INDEX.index('id="view-resume"'):INDEX.index('id="view-package"')]
    builder = INDEX[INDEX.index('id="view-builder"'):INDEX.index('id="view-resume"')]
    assert 'id="jdGate"' in resume and 'id="jdGate"' not in builder
    assert '$("#jdCancel").addEventListener("click", () => { $("#jdGate").hidden = true; navTo(WS_FROM || "dashboard"); });' in APP



def test_there_is_no_separate_paste_page():
    """Kofi, 2026-12-08: the old "Paste the job description" page is gone. Home's own box is where a
    job is pasted; the hidden gate only carries the start."""
    ob = _fn(APP, "openBuilder")
    assert '$("#jdGate").hidden = false' not in APP
    assert "askOnHome(\"\");" in ob and '$("#jdGate").hidden = true;' in ob
    ask = _fn(APP, "askOnHome")
    assert 'showView("dashboard")' in ask and '$("#homePrompt")' in ask and "box.focus()" in ask
    need = _fn(APP, "askForJdText")
    assert "askOnHome(message);" in need and "held: { url:" in need
    assert "if (looksLikeJd(text) || HOME_PENDING.ask) { tailor(text); return; }" in APP
    # (2026-12-14, Kofi) no grey note over Home's box: the line is Maud's bubble (a toast without her)
    assert 'id="homeNote"' not in INDEX and "orbSayLine(note)" in ask


def test_the_small_chat_carries_a_whole_build():
    core = (ROOT / "ui" / "static" / "orb_chat_core.js").read_text(encoding="utf-8")
    assert "const MAX_BTNS = 24;" in core and "const MAX_TEXT = 4000;" in core and "const MAX_MSGS = 14;" in core
    assert 'aria-pressed") === "true"' in core                      # a picked chip shows as picked
    oc = (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
    css = (ROOT / "ui" / "static" / "orb_chat.css").read_text(encoding="utf-8")
    # (2026-12-07, Kofi) Scout's panel, measured in his Chrome: no size switch, one tall panel
    assert "ocBig" not in HTML and "Bigger" not in oc and "is-big" not in css
    assert "width: 360px; height: var(--oc-h, auto);" in css and "border-radius: 24px;" in css
    assert "box-shadow: 0 1px 15px 2px rgba(0, 0, 0, .16);" in css
    assert ".oc-btns { flex-direction: column; align-items: flex-start; gap: 11px;" in css     # one answer per row
    assert "border-radius: 30px;" in css and "height: 48px;" in css                            # pills, the input pill
    fit = oc[oc.index("function fitHeight(compact) {"):oc.index("function render(d) {")]
    assert 'panel.style.setProperty("--oc-h", h + "px")' in fit and "room.h - 19" in fit
    assert "bigger" not in _fn(APP, "miniPayload")
    import json
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        assert "orbChat.bigger" not in d and "orbChat.smaller" not in d


def test_the_orb_only_dodges_what_is_on_show():
    """A view that is not active is hidden (visibility), not removed, so the old chat's input box
    still has a size. Dodging it folded the small chat to one line during a build (2026-12-07)."""
    send = _fn(APP, "orbSend")
    assert "n.checkVisibility({ visibilityProperty: true })" in send


def test_the_opening_line_and_starter_chips_follow_annalisa():
    """(2026-12-17, Kofi: "i don't think 'what's waiting on me' should be showing when a user has typed
    something! Is this how we designed Annalisa?") Annalisa (supercash-site ChatWidget.jsx) opens on a
    fixed greeting with no AI call, and shows its quick replies only while the chat holds just that
    greeting and the box is not in use. Maud's small chat does the same: the line is shown by the page
    (never sent to the model, never a help question) and kept in the chat once the person sends their
    first line, so it is said once; the starter chips only while the person has said nothing."""
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    assert en["orbChat.greet"] == "Hi! I'm Maud, your SponsorJobs assistant. How can I help you today?"
    assert en["orbChat.chip.tailorHow"] == "How do I tailor my resume?"
    # (2026-12-17, Kofi: "they will probably ask, How do I know which jobs offer sponsorship, or how do
    # i know which jobs i can work on stem-opt") the two visa questions lead; "Which jobs should I
    # apply to?" is no chip any more, in any language
    assert en["orbChat.chip.sponsors"] == "How do I find jobs that sponsor visas?"
    assert en["orbChat.chip.stemOpt"] == "How do I find STEM OPT jobs?"
    assert en["orbChat.chip.practice"] == "How do I practice for an interview?"
    assert "orbChat.chip.cancel" not in en, "starters never point at the way out"
    assert en["orb.q.waiting"] == "What's waiting on me?"
    for code in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{code}.json").read_text(encoding="utf-8"))
        assert "orbChat.chip.applyTo" not in d, code
        if code == "fr":                                    # the same space before "?" as the other chips
            assert d["orbChat.chip.sponsors"].endswith(" ?") and d["orbChat.chip.stemOpt"].endswith(" ?")
        for k in ("orbChat.greet", "orbChat.chip.sponsors", "orbChat.chip.stemOpt", "orbChat.chip.tailorHow",
                  "orbChat.chip.practice"):
            assert d[k].strip() and not re.search("[\u2013\u2014]", d[k]), (code, k)
            assert "\u2728" not in d[k], (code, k)                              # no sparkle
        if code == "en":
            assert " CV" not in d["orbChat.chip.tailorHow"] and "r\u00e9sum\u00e9" not in d["orbChat.chip.tailorHow"]
    payload = _fn(APP, "miniPayload")
    assert "C.greet(msgs, { convo, team: talking" in payload, "the opening line comes with the chat's messages"
    # ((2026-12-17) help mode passes its own asked: tests/test_help_in_app.py)
    assert 'chat.querySelector(".msg.user")' in payload and "{ asked, help }" in payload, "starters only before the first line"
    assert "starter: true" in payload, "the page is told which chips are starters"
    send = _fn(APP, "miniSend")
    assert send.index("miniGreetKeep()") < send.index("composerSend(val)"), "kept in the chat before the first line goes"
    keep = _fn(APP, "miniGreetKeep")
    assert '"msg agent msg-greet"' in keep and "chat.prepend(m)" in keep and ".msg.user, .msg-greet" in keep
    assert "api(" not in keep and "fetch(" not in keep, "never sent to the model"
    # the Orb's page reads the pure rules (chipsShown) before its own script runs
    assert HTML.index("filename='orb_chat_core.js'") < HTML.index("filename='orb_chat.js'")
    chat = (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
    assert "Core.chipsShown(chips, box)" in chat and 'input.addEventListener("input", redrawChips)' in chat
    assert "autoFocusing = true" in chat, "the panel's own focus is not the person's"


def test_show_stem_opt_jobs_ticks_that_box_the_way_the_filter_bar_does():
    """(2026-12-17, Kofi) Maud's "Show jobs that sponsor" / "Show STEM OPT jobs" open Jobs with only
    that box ticked under Sponsorship, through the bar's own state and repaint (VISA_SET,
    syncFilterControls), never a second filter path; on a Jobs page not opened yet the box is taken
    after the last search is restored, so the restore never undoes it. Driven live in a real page by
    the PR's screenshot run (the box ticked, the others cleared, "Sponsorship (1)")."""
    go = _fn(APP, "orbGo")
    assert 'act.nav === "jobs" && act.visa) { jobsShowVisa(act.visa)' in go
    assert go.index("jobsShowVisa") < go.index("if (act.nav) { navTo(act.nav)")
    take = _fn(APP, "takeWantedVisa")
    assert "VISA_SET.clear(); VISA_SET.add(code);" in take and "syncFilterControls();" in take
    show = _fn(APP, "jobsShowVisa")
    assert 'curViewName() === "jobs"' in show and "applyFilters()" in show and 'navTo("jobs")' in show
    feed = _fn(APP, "loadJobsFeed")
    assert feed.index("lastSearchRestore()") < feed.index("stratOnJobsOpen()") < feed.index("takeWantedVisa()") < feed.index("loadPage(1)")
    sync = _fn(APP, "syncFilterControls")
    assert "cb.checked = VISA_SET.has(cb.dataset.visa)" in sync and "updateVisaSummary()" in sync
    # the follow-up questions under an answer: the visa questions, never "Which jobs should I apply to today?"
    sug = _fn(APP, "orbSuggest")
    assert '"orbChat.chip.sponsors"' in sug and '"orbChat.chip.stemOpt"' in sug and "orb.q.today" not in sug
