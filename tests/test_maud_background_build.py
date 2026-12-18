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
    assert "SJWorkspace.buildTick(); bgPaint(); })" in APP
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
    assert "if (ask) bgAskBox(box, decline);" in paint
    box = _fn(APP, "bgAskBox")
    assert 'el("input", "bb-ask-in")' in box and "sendTurn(v, esc(v))" in box
    assert '#declineRequiredAction button' in box and 'orb.bg.leaveOff' in box
    assert "BG_BUILD.returning === false" in box          # Upload only for someone with nothing saved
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
