"""(2026-12-07, the owner) Tailor & apply keeps the person on the page they clicked it on (the job
board): Maud writes the resume in the corner, the bubble over Maud says the step, a waiting question
(with Answer) and that it is ready; the job's own button says the same. The resume page opens when
the resume is done if they are still there; if they moved on, the bubble offers Open instead of
pulling them away. And Maud's small chat has the upload button the old chat screen had (a resume, a
transcript, a certificate). The page behaviour runs in shell-electron/e2e-maud-bg.mjs; here, the
wiring and the rules that keep it honest."""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CHAT = (ROOT / "ui" / "static" / "orb_chat.js").read_text(encoding="utf-8")
ORB_HTML = (ROOT / "ui" / "templates" / "orb.html").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")


def _fn(src, name):
    m = re.search(r"(?:async\s+)?function\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src)
    assert m, name
    i, depth = m.end(), 1
    while depth:
        depth += {"{": 1, "}": -1}.get(src[i], 0)
        i += 1
    return src[m.start():i]


def test_tailor_stays_on_the_page_with_maud_on():
    body = _fn(APP, "tailorJob")
    # with Maud on, the build runs in the background; without, the building page shows it as before
    assert "if (ORB.on && curViewName() !== \"resume\") bgStart(sid);" in body
    assert "else showBuild({ fresh: true, chat: true });" in body
    # a second press on the same job never starts it again: it answers or opens
    assert body.index("bgJobAct()") < body.index("++START_GEN")


def test_the_bubble_never_opens_the_chat_by_itself():
    for name in ("bgStart", "bgPaint", "bgReady", "bgEnd", "bgJobBtns", "bgJobAct"):
        assert "miniOpen(" not in _fn(APP, name) and "miniAnswer()" not in _fn(APP, name), name
    # the chat opens only from a button the person presses (Upload, for a new user with nothing saved)
    callers = [m.start() for m in re.finditer(r"\bminiAnswer\(\)", APP)]
    for at in callers:
        ctx = APP[at - 120:at + 20]
        assert 'addEventListener("click", () => miniAnswer())' in ctx or "function miniAnswer" in ctx, ctx


def test_the_bubble_steps_aside_for_the_chat_and_the_page():
    body = _fn(APP, "bgPaint")
    assert 'curViewName() === "resume"' in body and "MINI && MINI.open" in body
    # repainted when the chat changes, the small chat opens or closes, and the page changes
    i = APP.index("let BG_LATE = 0;")
    assert "SJWorkspace.buildTick();\n    bgPaint();" in APP[i:i + 600]
    assert "bgPaint();" in _fn(APP, "miniOpen") and "bgPaint();" in _fn(APP, "miniClose")
    assert "bgPaint()" in _fn(APP, "showView")
    # a new question: one look and one chime, keyed so it never repeats
    assert "info.ask !== BG_BUILD.askKey" in body and "ORB.chime = Date.now()" in body


def test_done_opens_only_if_they_stayed():
    body = _fn(APP, "applyState")
    assert "if (wsTake && bgStillThere() && !BG_BUILD.quiet) { BG_BUILD.opening = true;" in body
    assert 'if (BG_BUILD.opening && curViewName() === "resume") { bgEnd(); return; }' in _fn(APP, "bgPaint")
    assert "else { bgHold = true; wsTake = false; bgReady(st); }" in body
    # moved on: the side panel stays shut too (no resume popping over the page they went to)
    assert "(wsTake || bgHold || onSite || UPLOAD_QUIET) && Panel.noteQuiet" in body
    still = _fn(APP, "bgStillThere")
    assert "BG_BUILD.from" in still and "ORB_OVERLAYS" in still and "applyOn" in still


def test_server_nudges_wait_while_a_build_talks():
    assert "if (!box || !n || BG_BUILD) return;" in _fn(APP, "orbShowNudge")
    assert "ORB.nudge || BG_BUILD || orbWelcomeBusy()) q.set(\"peek\", \"1\")" in _fn(APP, "orbPoll")
    assert "bgEnd();" in _fn(APP, "resetBuilder")


def test_a_failed_start_ends_the_bubble_and_says_why():
    body = _fn(APP, "tailorJob")
    assert "bgEnd(); askForJdText(" in body
    assert "if (gen === START_GEN && BG_BUILD) { bgEnd();" in body and "toast(msg" in body


def test_upload_in_maud_chat_uses_the_same_route():
    old = re.search(r'id="uploadFile" accept="([^"]+)"', INDEX).group(1)
    new = re.search(r'id="ocFile" type="file" accept="([^"]+)"', ORB_HTML).group(1)
    assert old == new
    assert 'id="ocAttach"' in ORB_HTML and ORB_HTML.index('id="ocAttach"') < ORB_HTML.index('id="ocIn"')
    assert 'ev("upload", { name: f.name, type: f.type || "", data: String(r.result || ""), note })' in CHAT
    assert 'd.op === "upload" && !miniBusy()) miniUpload(d)' in _fn(APP, "miniEvent")
    assert "uploadDoc(new File(" in _fn(APP, "miniUpload")
    # (2026-12-17) files go to the safe reader (ui/uploads.py), never the resume import
    assert '"/api/uploads"' in _fn(APP, "uploadDoc") and "/api/session/upload" not in APP
    # the old picker goes the same way
    assert "if (file) uploadDoc(file," in APP


def test_new_words_in_every_language():
    keys = ["orb.bg.loading", "orb.bg.readyAt", "orb.bg.ready", "orb.bg.open", "orb.bg.btnOpen", "orb.bg.btnBusy",
            "orb.bg.typeAnswer", "orb.bg.reading", "orb.bg.send", "orb.bg.leaveOff", "orb.bg.upload", "tracker.openResume",
            "orbChat.attach", "orbChat.tooBig", "orbChat.readFail", "upl.what", "upl.hidden", "upl.save"]
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        missing = [k for k in keys if not d.get(k)]
        assert not missing, (lang, missing)
        assert all("—" not in d[k] and "–" not in d[k] for k in keys), lang


def test_the_bubble_shows_the_question_not_the_greeting():
    assert "const q = bgQuestion() || info.ask;" in _fn(APP, "bgPaint")
    q = _fn(APP, "bgQuestion")
    assert 'match(/[^.!?]*\\?/g)' in q and '!msgs[i].classList.contains("user")' in q
    # no "Tailor for this job" suggestion while that job is being written
    assert "job: !BG_BUILD &&" in _fn(APP, "miniCtx")


def test_a_saved_profile_builds_without_asking():
    # (2026-12-07, the owner) the click on Tailor & apply is the answer to "build it from my profile?"
    after = _fn(APP, "bgAfterStart")
    assert "if (st.can_autobuild) {" in after and 'sendTurn("just build it from my saved profile", "")' in after
    assert "if (bgAfterStart(st)) return;" in _fn(APP, "tailorJob")


def test_a_job_pasted_on_home_builds_in_the_background_too():
    body = _fn(APP, "openBuilder")
    assert 'if (ORB.on && curViewName() !== "resume") bgStart("home");' in body
    assert "else showBuild({ fresh: true, chat: true });" in body
    start = APP[APP.index('$("#jdStart").addEventListener("click"'):]
    start = start[:start.index("/* ----")]
    assert "if (bgAfterStart(st)) return;" in start
    # a failed start ends the bubble and says why where the person is (the chat is out of sight)
    assert "if (gen === START_GEN && BG_BUILD) { bgEnd();" in start and "toast(e.message" in start


def test_tracker_says_a_built_resume_is_ready():
    # (2026-12-08) a resume built but not yet saved is not "Tailoring": the card and its button say so
    st = _fn(APP, "trkState")
    assert 'trkBuilt(c) ? loz("built", "success", "tracker.loz.ready", "Resume ready")' in st
    assert "c.session.pdf" in _fn(APP, "trkBuilt")
    assert 'trkBuilt(j) ? trkT("tracker.openResume", "Open resume")' in _fn(APP, "trkPanelActions")


def test_a_real_question_is_answered_in_the_bubble():
    paint = _fn(APP, "bgPaint")
    assert "else if (ask) bgAskBox(box, decline);" in paint
    box = _fn(APP, "bgAskBox")
    assert 'el("input", "bb-ask-in")' in box and "sendTurn(v, esc(v))" in box
    assert '#declineRequiredAction button' in box and 'orb.bg.leaveOff' in box
    assert "orb.bg.upload" not in box                      # a typed question has no Upload button
    # the job's button never asks: Tailoring... until it is ready
    btns = _fn(APP, "bgJobBtns")
    assert "Answer Maud" not in APP and 'OT("orb.bg.btnBusy", "Tailoring...")' in btns


def test_the_bubble_never_cuts_a_word():
    # the question is shown in whole sentences (a 220-character cut once ended the bubble on "Ei")
    assert "text = bgSentences(q, 240);" in _fn(APP, "bgPaint")
    assert "return last;" in _fn(APP, "bgQuestion")


def test_the_tracker_redraws_when_a_background_build_is_done():
    # (2026-12-08, PG&E) the Tracker on screen while the resume was written kept saying "Tailoring"
    body = _fn(APP, "applyState")
    i = body.index("bgReady(st); }")
    assert 'if (curViewName() === "tracker") trkReloadCards();' in body[i:i + 200]


def test_the_job_being_built_never_offers_open_early():
    # (2026-12-11) the session exists from the first step: "Open your resume" mid-build opened a
    # blank page. The job being written keeps its Tailor button, which says "Tailoring...".
    body = _fn(APP, "fdMainBtn")
    assert "BG_BUILD.job === String(j.source_id) && !BG_BUILD.ready" in body
    assert "j.my_session && !building" in body


def test_an_off_screen_autofill_bar_never_rests_maud():
    # (2026-12-11) a left-form bar on a hidden pane read as "needs you", which outranks writing,
    # so Maud folded his arms while a resume was being written
    body = _fn(APP, "orbBarMood")
    # (2026-12-14) the pane being open decides, never the bar's size: with Maud on the bar is
    # display:none, so a size test blanked every mood and she never looked at the person
    assert 'window.Panel.isOpen("browser"))) return "";' in body
    assert "getBoundingClientRect" not in body


def test_maud_writes_from_the_press_of_tailor_2026_12_20():
    # the owner: "why has Maud's animation stopped tailoring when the resume is not ready". The read
    # of the job ("Reading the job...") is part of the tailoring: Maud writes through it, as she does
    # for a job pasted on Home (withWorking), and hands on to the build's own writing (sendTurn)
    body = _fn(APP, "tailorJob")
    start = body.index("orbWriting(+1)")
    assert start < body.index('api("/api/session/start_job"')
    # never left writing: a question, an error or the hand-on all end this one
    assert "finally { unwrite(); }" in body
    assert body.index("bgAfterStart(st)") < body.rindex("unwrite()")


def test_a_question_before_any_writing_reaches_the_bubble_2026_12_20():
    # the owner: "it has been tailoring forever, it is stuck". The question came while sendTurn still
    # counted as busy, the chat never changed again, and the bubble said "Reading the job..." for
    # good. The chat's watcher reads the line again once the turn has settled.
    i = APP.index("let BG_LATE = 0;")
    watcher = APP[i:i + 600]
    assert "bgPaint();" in watcher and "BG_LATE = setTimeout(" in watcher


def test_the_resume_maud_asked_for_is_one_upload_button_2026_12_21():
    # Kofi: "if it is just an upload we are looking for i don't think we need two buttons, we just
    # need an upload button". The opening asks for the resume only, and its bubble has one button
    # that opens the file picker in the same click (Maud's own window, data-pick).
    paint = _fn(APP, "bgPaint")
    assert "if (ask && BG_BUILD.wantsResume) bgUploadBtn(box);" in paint
    up = _fn(APP, "bgUploadBtn")
    assert 'OT("orb.bg.upload", "Upload your resume")' in up and 'up.setAttribute("data-pick", "file")' in up
    assert "input" not in up and "orb.bg.send" not in up
    assert 'BG_BUILD.wantsResume = !!st.wants_resume' in _fn(APP, "applyState")
    orb = (ROOT / "ui" / "static" / "orb.js").read_text(encoding="utf-8")
    core = (ROOT / "ui" / "static" / "orb_core.js").read_text(encoding="utf-8")
    assert '"data-pick"' in orb and '"data-pick"' in core
    assert 'if (t.dataset.pick === "file") { const f = document.querySelector("#ocFile"); if (f) f.click(); }' in orb
    for lang in ("en", "de", "es", "fr", "pt"):
        words = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        assert words.get("orb.bg.upload"), lang
    # the engine says when the opening is still waiting for the resume
    src = pathlib.Path(ROOT / "ui" / "session.py").read_text(encoding="utf-8")
    assert '"wants_resume": bool(not self.returning' in src
    assert "or just tell me about yourself" not in src


def test_a_new_session_hands_its_id_to_the_page_2026_12_21():
    # the chat header said "Globex · BI Analyst" while Initech was written: the start answered
    # without the new session's id, so the page kept the earlier one
    app_py = (ROOT / "ui" / "app.py").read_text(encoding="utf-8")
    assert "return jsonify(session.start())" not in app_py
    assert app_py.count('return jsonify({**session.start(), "session_id": str(session.jobname)})') == 2


def test_a_resume_with_a_question_left_is_never_called_ready_2026_12_21():
    # after Save on the file Maud asked for, she asked for the degree, then a second line said
    # "Your resume is ready." with Open resume, which opened an empty resume page
    i = APP.index('if (job && r.state) {')
    block = APP[i:i + 1400]
    gate = block.index('if (!(st.pdf && (st.phase === "review" || st.phase === "done"))) return;')
    assert gate < block.index('OT("upl.ready", "Your resume is ready.")')
    assert gate > block.index("applyState(r.state)")
