"""The first run for a brand-new tester (Kofi, 2026-12-18, v0.1.2 fresh install).

A. The first sign-in opens the full-screen onboarding (the first-launch branch of signedIn used to
   return before obMaybeFirstRun, so it never opened).
B. Maud says hello once, when the onboarding ends (or right after the first sign-in when it does
   not open), and offers a six-step tour of the sidebar tabs that rings the tab and the page's
   main thing. Maud never moves for it.
C. Every page gets Maud's line on its first visit (no one-a-session limit), and the Resumes page's
   "How it works" asks about the Resumes page, whose article teaches the page's own way first.
D. The Resumes empty state puts its button under its line.
"""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from tests.test_agent_view import _playwright_dir

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui/templates/index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")
LOCALES = ROOT / "ui/static/locales"


def _fn(name):
    m = re.search(r"(?:async )?function " + name + r"\(([^)]*)\) \{(.*?)\n  \}\n", JS, re.S)
    assert m, name
    return m.group(2)


# --------------------------------------------------------------------------- A. onboarding
def test_first_sign_in_reaches_the_onboarding():
    body = _fn("signedIn")
    first_branch = body[body.index("if (first && ACCT_EMAIL) {"):body.index("else if (buy && (buy.kind")]
    assert "return" not in first_branch          # the bug: it returned before the onboarding
    call = "if (first || !buy) obMaybeFirstRun(first);"
    assert call in body
    # after every branch, so the first launch, the plain sign-in and Google all reach it
    assert body.index(call) > body.rindex("toast(")
    # and not over a checkout: a pending purchase that is not the first launch skips it
    assert "await buyPack(buy.id)" in body and body.index("await buyPack(buy.id)") < body.index(call)


def test_every_way_of_signing_in_ends_in_signed_in():
    # the email code, the desktop Google poll, and the web build's ?signin=ok
    assert "      await signedIn();\n    } catch (err) {" in JS
    assert "if (s && s.email) { stopGooglePoll(); await signedIn(); }" in JS
    assert 'if (v === "ok") signedIn();' in JS


def test_onboarding_opens_once_and_says_when_it_did():
    first = _fn("obMaybeFirstRun")
    assert "s && s.email" in first and "!ob.seen && !ob.done" in first
    assert "await openOnboarding(d);" in first and "opened = obShown();" in first
    # the first sign-in with nothing to onboard still gets Maud's hello
    assert 'if (!opened && first === true && typeof orbWelcomeQueue === "function") orbWelcomeQueue();' in first
    assert "return opened;" in first
    assert JS.count("obMaybeFirstRun();") == 1        # boot (no email yet on a first launch)


# --------------------------------------------------------------------------- B. welcome and tour
def test_the_welcome_comes_once_after_the_onboarding():
    done = JS[JS.index('$("#obDoneGo")?.addEventListener("click", () => {'):][:300]
    assert done.index("obClose();") < done.index("orbWelcomeQueue()")
    q = _fn("orbWelcomeQueue")
    assert "localStorage.getItem(ORB_WELCOME_KEY)" in q and "setInterval" in q
    show = _fn("orbWelcomeShow")
    assert 'localStorage.setItem(ORB_WELCOME_KEY, "1")' in show
    # a calm moment only: Maud on, no build, nudge, Autofill, typing, pop-up or open chat
    # on Home only, where the tour's first step starts (2026-12-18, the owner)
    assert 'curViewName() !== "dashboard"' in show
    for guard in ("!ORB.on", "orbGated()", "BG_BUILD", "ORB.nudge", "orbAutofillBar()", "orbFillingNow()", "orbTyping()",
                  "ORB_OVERLAYS", "MINI.open"):
        assert guard in show, guard
    # (2026-12-18, the owner) the tour is required: one button, no "Not now"
    assert '"orb.welcomeGo", "Start the tour"' in show and '"orb.notNow"' not in show
    # (2026-12-26, the owner: testers were startled) the hello shows in silence, says the tour has
    # sound, and gives the sound controls; Maud's recorded hello is said once the button is pressed
    assert "maudSay(" not in show and "maudSoundCtl()" in show and '"orb.welcomeSound", "This tour has sound."' in show
    assert "orbWelcomeGo(go)" in show
    press = _fn("orbWelcomeGo")
    assert 'maudSay("welcome")' in press and "orbTourStart()" in press
    # pressed again while it is said, muted, or the hello taken away: never two starts, never one too many
    assert "if (!ORB.welcomeSaid) return;" in press and "if (ORB.welcomeOn && !ORB.tour) orbTourStart();" in press
    # it is not remembered as seen until the tour is Done: a closed app shows it again
    assert "localStorage.setItem(ORB_TOUR_DUE, \"1\")" in show
    assert "localStorage.removeItem(ORB_TOUR_DUE)" in _fn("orbTourClear")
    assert "!orbTourDue()" in q


def test_nothing_else_takes_the_bubble_while_the_welcome_or_tour_is_on():
    assert "function orbWelcomeBusy() { return !!(ORB.welcomeDue || ORB.welcomeOn || ORB.tour); }" in JS
    assert "orbWelcomeBusy()" in _fn("orbDaily")
    assert "|| BG_BUILD || orbWelcomeBusy() || orbOnSite()) q.set(\"peek\", \"1\")" in JS      # nudges wait
    hide = _fn("orbHideMsg")
    assert "ORB.welcomeOn = false" in hide and "if (ORB.tour) orbTourClear();" in hide


def test_the_tour_is_one_step_per_sidebar_tab():
    block = re.search(r"const ORB_TOUR = \[(.*?)\n  \];", JS, re.S).group(1)
    navs = re.findall(r'nav: "(\w+)"', block)
    assert navs == ["dashboard", "cvs", "jobs", "tracker", "projects", "prep"]
    for nav in navs:
        assert f'class="nav-item' in HTML and f'data-nav="{nav}"' in HTML, nav
    # every page shows one real thing being done, by its own demo
    demos = re.findall(r'demo: (\w+)', block)
    assert demos == ["tourHome", "tourCvs", "tourJobs", "tourTracker", "tourProjects", "tourPrep"]
    for d in demos:
        assert f"async function {d}(d)" in JS, d
    paint = _fn("orbTourPaint")
    say = _fn("orbTourSay")
    for words in ('"orb.tour.count", "{n} of {m}"', '"orb.tour.back", "Back"',
                  '"orb.tour.next", "Next"', '"orb.tour.done", "Done"'):
        assert words in say, words
    assert "if (t.i > 0)" in say                   # no Back on the first step
    # (2026-12-18, the owner) the words and count change when the new page shows, after the tab's
    # press; a button of the words still showing does nothing while the page changes
    assert "tab.click();" in paint and paint.index("tab.click();") < paint.index("say(true);\n          demo(500);")
    assert "ORB.tour !== t || t.i !== at" in say and "t.i === at" in say
    assert "if (ORB.tourSay) ORB.tourSay();" in _fn("orbTourFollow")
    assert "orb.tour.skip" not in JS and "Skip tour" not in JS      # required: no way to skip it
    assert "navTo(step.nav)" in paint
    assert paint.index("orbDemoStop();") < paint.index("navTo(step.nav)")    # the last demo is undone first


def test_the_tour_never_moves_or_draws_maud():
    tour = JS[JS.index("const ORB_WELCOME_KEY"):JS.index("  function orbShowNudge(n) {")]
    for banned in ("orbSet(", "ORB_SHELL", "orb:reset", "orb:move", "offset", "celebrate"):
        assert banned not in tour, banned
    # the ring is in the app page: one box in Maud's blue drawn over the page (never clipped by a
    # scrolling column), hugging the one thing it rings, nothing moved
    assert "#tourRings .tour-ring-box" in CSS and "border: 2px solid #1E5BFF" in CSS
    assert "const RING_GAP = 2" in JS and "function ringOn(" in JS and "function ringOff(" in JS
    assert "ringOn(tab)" in _fn("orbTourRing")
    # the demos move the Autofill pointer only, never Maud, and say "stop" on every way out
    demo = JS[JS.index("  const TOUR_STOP"):JS.index("  function orbShowNudge(n) {")]
    assert "window.TailorPointer" in demo and "glide: ms" in demo
    # one continuous glide per move (the overlay's transform transition), no stepped hops
    assert "orbDemoGlide" not in JS and "glide: orbGlideMs(n, wide)" in _fn("orbPointGo")
    ov = (ROOT / "extension/pointer_overlay.js").read_text(encoding="utf-8")
    assert "if (Date.now() < glideUntil) return;" in ov and "show(m, opts.glide)" in ov
    stop = _fn("orbDemoStop")
    assert "u.pop()" in stop or "undo.pop()" in stop or ".reverse()" in stop


def test_the_words_in_every_language():
    # (2026-12-20) the steps' words are Maud's recorded lines now: no step sentence in the bubble
    keys = ("orb.welcome", "orb.welcomeGo", "orb.tour.homeN", "orb.tour.prepN", "orb.tour.count",
            "orb.tour.back", "orb.tour.next", "orb.tour.done", "orb.tour.mute", "orb.tour.unmute", "orb.intro.resumeQ",
            "orb.welcomeSound", "orb.tour.volume")
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    # the welcome card says the words of Maud's recorded hello
    assert en["orb.welcome"] == "Hi, I'm Maud. Job hunting on a visa is hard work. Let me show you how we make it lighter."
    for k in keys:
        v = en[k]
        assert "CV" not in v and "ésumé" not in v, k
        assert not re.search(r"\b(she|her|hers|herself)\b", v, re.I), k      # no pronouns for Maud
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))
        for k in keys:
            assert d.get(k), (lang, k)
            assert "—" not in d[k] and "–" not in d[k], (lang, k)
            assert "{n}" in d["orb.tour.count"] and "{m}" in d["orb.tour.count"], lang
        # Maud's bubble: the welcome stays short
        assert len(d["orb.welcome"]) <= 110, lang
        for k in ("orb.tour.home", "orb.tour.cvs", "orb.tour.jobs", "orb.tour.tracker", "orb.tour.projects", "orb.tour.prep"):
            assert k not in d, (lang, k)


# --------------------------------------------------------------------------- C. page lines
def test_only_the_resume_page_keeps_a_line_of_its_own():
    # (2026-12-24, the pop-up audit) the pages the tour shows never spoke a line of their own, so
    # their lines are gone; the resume page keeps its line
    body = _fn("orbPageIntro")
    assert "ORB.introSaid ||" not in body
    block = re.search(r"const ORB_INTRO = \{(.*?)\n  \};", JS, re.S).group(1)
    assert re.findall(r"\n    (\w+): \{ text:", "\n" + block) == ["resume"]
    for gone in ("orb.intro.cvs", "orb.intro.jobs", "orb.intro.tracker", "orb.intro.prep", "orb.intro.projects"):
        assert f'"{gone}"' not in JS, gone


def test_the_resumes_article_teaches_the_page_first():
    art = (ROOT / "orb/kb/resume-templates.md").read_text(encoding="utf-8")
    here = art.index("To tailor a resume from the Resumes page:")
    other = art.index("Other ways to start a resume.")
    assert here < other
    steps = art[here:other]
    for words in ("Use this template", "Paste the job description or a link", "Start tailoring", "saved on the Resumes page"):
        assert words in steps, words
    rest = art[other:]
    for words in ("New Resume, at the top right of Home", "box on Home", "On Jobs, open a job and click Tailor & apply"):
        assert words in rest, words
    assert "—" not in art and "–" not in art and " CV" not in art


def test_help_answers_start_on_the_page_that_is_open():
    from orb import help as H
    prompt = H.system_prompt()
    assert "answer for that page first" in prompt
    assert H.person_context(None, "cvs") == "Page open: Resumes."
    assert H.person_context(None, "prep") == "Page open: Interview prep."
    assert H.person_context(None, "resume") == "Page open: a resume's own page."
    assert H.person_context(None, "x<script>") == "Page open: xscript."
    home = (ROOT / "orb/kb/home-paste-a-job.md").read_text(encoding="utf-8")
    assert "(Tailor & apply)" in home and "(Tailor resume)" not in home


# --------------------------------------------------------------------------- D. empty state
def test_the_empty_resumes_button_sits_under_its_line():
    rule = re.search(r"\.cvs-ex-foot \{([^}]*)\}", CSS).group(1)
    assert "flex-direction: column" in rule and "align-items: center" in rule and "text-align: center" in rule
    js = JS[JS.index('<div class="cvs-ex-foot">'):][:300]
    assert js.index("cvs-ex-s") < js.index("cvsFirstTailor")


# --------------------------------------------------------------------------- show, not tell
def test_maud_points_with_the_autofill_pointer():
    # the one drawn pointer, served from the extension's own file (never a copy)
    assert '<script src="/ext/pointer_overlay.js"></script>' in HTML
    app_py = (ROOT / "ui/app.py").read_text(encoding="utf-8")
    assert '@app.get("/ext/pointer_overlay.js")' in app_py and 'ROOT / "extension" / "pointer_overlay.js"' in app_py
    spec = (ROOT / "packaging/tailor.spec").read_text(encoding="utf-8")
    assert '(str(ROOT / "extension" / "pointer_overlay.js"), "extension")' in spec
    assert not list((ROOT / "ui/static").glob("pointer_overlay*.js"))
    point = _fn("orbPoint")
    assert "ringOn(" in point and "orbPointGo(" in point
    go = _fn("orbPointGo")
    # beside a tab, chip or button (never over its name); on a wide card
    assert "window.TailorPointer" in go and "{ on: wide, stay: true, now: true, glide: orbGlideMs(n, wide) }" in go
    clear = _fn("orbPointClear")
    assert "TailorPointer.hide()" in clear
    assert "orbPointClear();" in _fn("orbHideMsg")


def test_the_tour_points_at_each_tab_and_esc_does_not_end_it():
    ring = _fn("orbTourRing")
    assert 'document.querySelector(`.nav-item[data-nav="${step.nav}"]`)' in ring
    # the pointer ON the tab (where a press goes), with its name
    assert "{ on: true, stay: true, now: true, glide: ms }" in ring and "OT(step.name[0], step.name[1])" in ring
    # (2026-12-18, the owner) the tour is required: Esc neither skips nor ends it
    assert 'if (e.key !== "Escape" || !ORB.tour) return;' not in JS
    orb = (ROOT / "ui/static/orb.js").read_text(encoding="utf-8")
    assert 'S.event({ kind: "act", op: "esc" })' in orb
    assert 'if (d.op === "esc") return;' in _fn("orbAct")


def test_every_page_line_points_at_what_it_names():
    block = re.search(r"const ORB_INTRO = \{(.*?)\n  \};", JS, re.S).group(1)
    assert "point: () =>" in block and '"#rwApply"' in block
    body = _fn("orbPageIntro")
    assert "orbPoint(points);" in body


# --------------------------------------------------------------------------- Maud waits until the person is in
def test_maud_is_not_there_before_sign_in_or_during_onboarding():
    gate = _fn("orbGated")
    for part in ('up("signinScreen")', 'up("onboard")', 'up("onboardDone")', "!SJ_ACCT || !SJ_ACCT.email"):
        assert part in gate, part
    # her window is not even made while the gate is down; it is made once it lifts
    boot = _fn("orbSendBoot")
    assert boot.index("if (orbGated()) { ORB.bootWait = true; return; }") < boot.index("ORB_SHELL.orbSet(")
    assert "if (ORB.bootWait && !ORB.ready && !orbGated()) orbSendBoot();" in _fn("orbPush")
    # a sign-out, or the onboarding, hides her again
    assert "const visible = !overlay && !orbGated() &&" in _fn("orbSend")
    assert 'if (typeof orbPush === "function") orbPush();' in _fn("loadAccount")
    # page lines never fire (and get marked as said) while she cannot be seen
    assert "orbGated() || BG_BUILD" in _fn("orbPageIntro")


def test_see_my_jobs_lands_on_home_for_the_welcome():
    i = JS.index('$("#obDoneGo")?.addEventListener("click", () => {')
    go = JS[i:JS.index("// ---- the controls", i)]
    assert go.index("orbWelcomeQueue()") < go.index('navTo("dashboard");')


# --------------------------------------------------------------------------- v0.1.3 first-run fixes (2026-12-18)
def test_a_first_sign_in_never_shows_home_before_the_onboarding():
    body = _fn("signedIn")
    assert body.index("if (first) obCover(true);") < body.index("signinEl.hidden = true")
    assert 'id="obWait"' in HTML and 'class="ob2 ob2-wait"' in HTML
    first = _fn("obMaybeFirstRun")
    assert first.index("obCover(false);") < first.index("return opened;")
    assert 'up("obWait")' in _fn("orbGated")


def test_citizenship_comes_into_view_with_the_focus():
    paint = _fn("obPaintStep")
    assert "citW.scrollIntoView(" in paint and '$("#obCit").focus({ preventScroll: true });' in paint
    assert 'class="ob-in ob-cit" id="obCitWrap"' in HTML
    # (2026-12-18, the approved redesign) inside the chosen status's own framed box
    assert ".ob2 .ob-optbox.has-in {" in CSS and ".ob2 .ob-in {" in CSS and "scroll-margin: 24px" in CSS


def test_tour_steps_are_a_slim_bar_and_maud_says_them():
    # (2026-12-20, the owner) no words in the corner bubble during the steps: the count, Maud's
    # mute button, Back and Next (Done); each step's recorded line plays as its page shows
    say = _fn("orbTourSay")
    assert "step.text" not in JS and 'OT(step.name[0], step.name[1]) + ": "' not in say
    assert '"bb-row bb-tourbar"' in say and "maudSoundCtl()" in say and "bb-fill-text" not in say
    block = re.search(r"const ORB_TOUR = \[(.*?)\n  \];", JS, re.S).group(1)
    assert re.findall(r'voice: "(\w+)"', block) == ["home", "resumes", "jobs", "tracker", "projects", "interview"]
    paint = _fn("orbTourPaint")
    assert "if (voice) maudSay(step.voice);" in paint and paint.index("maudHush();") < paint.index("orbDemoStop();")
    assert "maudHush();" in _fn("orbTourClear") and "maudHush();" in _fn("orbTourFollow")


def test_no_chat_while_the_tour_runs():
    assert "if (ORB.tour || ORB.welcomeOn) return;" in _fn("miniOpen")


def test_the_tour_follows_the_page_on_screen():
    follow = _fn("orbTourFollow")
    assert "ORB_TOUR.findIndex((x) => x.nav === name)" in follow and "orbTourPaint();" in follow
    assert "orbTourFollow(name);" in _fn("showView")


def test_the_tour_counts_as_each_pages_first_visit():
    clear = _fn("orbTourClear")
    assert "localStorage.setItem(orbIntroKey(step.nav)" in clear and "for (const step of ORB_TOUR)" in clear
    # only a finished tour counts; one cut short comes back
    assert clear.index("if (!done) return;") < clear.index("for (const step of ORB_TOUR)")


def test_maud_setting_says_what_off_means():
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert en["orb.setDesc"] == "Your helper. Answers questions, guides Autofill and tells you what is waiting."
    assert en["orb.setOff"] == "Maud is hidden. Help still opens Maud's chat."
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))
        assert d.get("orb.setDesc") and d.get("orb.setOff"), lang
        assert not re.search(r"\b(she|her)\b", d["orb.setOff"] + d["orb.setDesc"], re.I) or lang != "en", lang
    assert 'id="setOrbOff" hidden' in HTML
    assert "offLine.hidden = !!cfg.setting" in _fn("orbPaintSettings")


def test_an_answer_ends_the_chat_with_no_suggestions_under_it():
    assert "orbSuggest(true" not in _fn("agentReply")


def test_each_step_starts_clean_and_the_label_rides_with_its_target():
    paint = _fn("orbTourPaint")
    # nothing of the last step stays: its ring, and a focus ring on a sidebar tab
    assert paint.index("orbDemoStop();") < paint.index("ringOff();") < paint.index("navTo(step.nav)")
    assert '.closest(".nav-item, .sidebar")' in paint
    # no label shows while the pointer glides to its next target (it changes with the target)
    ov = (ROOT / "extension/pointer_overlay.js").read_text(encoding="utf-8")
    assert 'if (glideUntil) tag.style.visibility = "hidden";' in ov
    # the bubble gives focus back only to a box being typed in, never to Back or Next
    orb = (ROOT / "ui/static/orb.js").read_text(encoding="utf-8")
    assert "/^(INPUT|TEXTAREA)$/.test(act.tagName)" in orb
    # the Resumes step waits for the one picture it rings (3 s at most), and rings the paper alone
    cvs = _fn("tourCvs")
    assert "naturalWidth > 0" in cvs and "i < 30" in cvs and "d.wait(100)" in cvs
    assert 'true, paper);' in cvs


def test_the_tour_shows_real_jobs_never_invented_ones():
    tour = JS[JS.index("const ORB_WELCOME_KEY"):JS.index("  function orbShowNudge(n) {")]
    for banned in ("Acme", "Northwind", "Example:"):
        assert banned not in tour, banned
    assert "orb.tour.homeEx" not in JS
    assert "/api/jobs/detail" in _fn("tourRealJob") and "400" in _fn("tourRealJob")


def test_the_tours_tracker_never_flashes_the_empty_card():
    # the hold is set before the page is opened, and the board gets the samples in the same paint
    paint = _fn("orbTourPaint")
    assert paint.index('trkTourHold(toTrk)') < paint.index("navTo(step.nav)")
    # leaving the Tracker step: the hold ends only once the next page shows (the owner saw the empty
    # board during the glide to the next tab)
    assert 'if (toTrk || curViewName() !== "tracker") trkTourHold(toTrk);' in paint
    assert "tab.click();\n          if (!toTrk) trkTourHold(false);" in paint
    assert 'curViewName() === "tracker") { renderTrackerBoard(); return; }' in _fn("tourTracker")
    assert "trkTourHold(false);" in _fn("orbTourClear")
    assert "!TRK_TOUR_HOLD" in _fn("trkBlank") and "TRK_LOADED" in _fn("trkBlank")
    # no floating empty card at all: the empty board is the To apply column's own line and buttons
    assert "trk-empty-card" not in JS and "trk-empty-wrap" not in JS and "trkEmptyCard" not in JS
    assert "tracker.emptyH" not in JS
    assert "TRK_SAMPLES = [];" in _fn("renderTrackerBoard")      # the story starts on empty columns
    # outside the tour, only the engine's answer says the board is empty (never the local copy)
    load = _fn("loadTracker")
    assert "TRK_LOADED = true" not in load
    assert 'if (!$("#view-tracker")?.classList.contains("is-active")) TRK_LOADED = false;' in load


def test_samples_have_real_logos_and_rings_only_go_round_things_to_click():
    # (2026-12-18, the owner: no blurry Gap logo, top companies) the samples and the example job are
    # the best-known employers of the person's own list (most H-1B approvals, one job each), with a
    # sharp logo (its picture at least twice the job pane's 48 px tile) that shows on white
    prep = _fn("trkTourSamplesPrep")
    assert "const pool = tourPool();" in prep and "keep.slice(0, TRK_TOUR_N)" in prep
    pool = _fn("tourPool")
    assert "feedParams(pg)" in pool and 'q.set("per_page", "100");' in pool and 'tourTopJobs(rows, 6, "the tour\'s jobs")' in pool
    assert "tourPool();" in _fn("orbWelcomeShow")             # looked for while the hello is read
    top = _fn("tourTopJobs")
    assert "ranked.sort((a, b) => tourH1b(b) - tourH1b(a));" in top and "withLogos(top, top.length, 0, sizes, 4000)" in top
    assert "shows.filter(sharp).concat(shows.filter((j) => !sharp(j) && px(j) >= TOUR_TILE_PX))" in top   # sharp first, never a blurry one
    assert "const TOUR_LOGO_PX = 96, TOUR_TILE_PX = 48;" in JS and "j.sponsor.h1b_approvals" in JS
    real = _fn("tourRealJob")
    assert "onScreen ? tourScreenJobs() : await tourPool()" in real
    scr = _fn("tourScreenJobs")                                 # the logos the rows already show, no wait
    assert "im.complete && im.naturalWidth" not in scr and "!im.complete || !im.naturalWidth || !logoShows(im)" in scr
    assert "px >= TOUR_TILE_PX" in scr
    assert "tourRealJob(true)" in _fn("tourJobs")                # the Jobs demo opens a row it shows
    assert "trkTourSamplesPrep();" in _fn("orbTourPaint")
    # a line to read gets the pointer and its words, never a ring
    assert "ring === false ? null" in JS
    jobs = _fn("tourJobs")
    assert '"Does it sponsor your visa?", true, false)' in jobs
    assert '"Ideas picked for your target role", true, false)' in _fn("tourProjects")


def test_a_label_never_sits_on_the_pages_words():
    ov = (ROOT / "extension/pointer_overlay.js").read_text(encoding="utf-8")
    # only the places the label might take are looked at (Autofill runs this on big job sites)
    assert "function prober(" in ov and "document.elementFromPoint(x, y)" in ov and "function textLines(" not in ov
    assert "const { wc, pc } = probe(L, T, w, h, true);" in ov
    assert "new MutationObserver(refit)" in ov and "const REFIT_MS = 250;" in ov
    assert 'setInterval(() => { if (cur && shown) follow(); }, 500)' in ov   # the place followed, no full refit
    assert "fitAt = 0; fit(m);" in ov                  # a new target is placed afresh


def test_every_page_change_comes_from_the_pointers_press():
    paint = _fn("orbTourPaint")
    # the pointer reaches the tab, presses it (its own pressed look, the arrow's dip), then clicks it
    assert paint.index('tab.classList.add("tour-press")') < paint.index("window.TailorPointer?.press(TOUR_PRESS_MS)") < paint.index("tab.click()")
    assert "setTimeout(pressTab, Math.max(0, ms + 60 - (Date.now() - t0)))" in paint and "}, TOUR_PRESS_MS);" in paint
    assert "clearTimeout(ORB.tourNavTimer);" in _fn("orbDemoStop")
    css = (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")
    assert ".nav-item.tour-press { box-shadow: none !important; animation: none; transform: scale(0.98); }" in css
    # in a page, a press is awaited before what it does
    for fn, line in (("tourJobs", "await d.press(sum);\n    dd.open = true;"), ("tourJobs", "await d.press(row);"),
                     ("trkDemoPanel", "await d.press(x);"), ("tourPrep", "await d.press(tile);\n    d.unring();                                      // the tile goes with this click: its ring too\n    tile.click();")):
        assert line in _fn(fn), (fn, line)
    ov = (ROOT / "extension/pointer_overlay.js").read_text(encoding="utf-8")
    assert "function press(ms)" in ov and "function drag(x, y, opts)" in ov and ".p.down svg { transform: scale(.84); }" in ov


def test_the_tracker_story_drags_like_a_person():
    t = _fn("tourTracker")
    assert t.index('"Made a resume? It lands here"') < t.index('"Applied? It moves here by itself"') < t.index('"They called? Drag it along"')
    assert 'trkTourDrag(d, B, "offer", "orb.tour.ptr.dragOffer", "Got an offer? Drag it here")' in t
    assert "TRK_SAMPLES = TRK_TOUR_HOLD ? [] : null;" in t          # Back into the step: empty again
    drag = _fn("trkTourDrag")
    # pressed and held with the board's lifted look, then card and pointer move in the same frame
    assert drag.index("P.press(0);") < drag.index('card.classList.add("is-lifted");') < drag.index("await d.wait(250);")
    assert "P.drag(x, y);\n        place(x, y);" in drag and "requestAnimationFrame(frame)" in drag
    assert 'card.classList.add("is-dragging")' in drag and 'classList.toggle("is-over"' in drag
    assert "P.release();" in drag and "renderTrackerBoard();" in drag
    assert "trkMove(" not in drag and "api(" not in drag                     # a sample is never saved


def test_the_interview_step_makes_nothing_and_asks_for_no_camera():
    p = _fn("tourPrep")
    for banned in ("startFromSetup", "/api/preps", "/api/screens", "getUserMedia", "prepOpenCvFile", "attach.click"):
        assert banned not in p, banned
    assert "r1TourCheck(" in p and "PREP_APP = app0; PREP_FILL = fill0;" in p and "showPrepChoices();" in p
    chk = _fn("r1TourCheck")
    assert "getUserMedia" not in chk and "r1OpenStream" not in chk and "api(" not in chk
    assert 'const TOUR_IV_CLIP = "/static/tour/interview-answer.mp4";' in JS
    assert "await d.wait(3000);" in p and '"Answer on camera, get a score", true, false)' in p


def test_owner_watch_fixes_2026_12_18():
    # no page lines on the tour's pages: the tour teaches them, and a person who never had the tour
    # (an account from before it) gets the welcome and the tour when Maud is ready
    assert "if (ORB_TOUR.some((x) => x.nav === page)) return;" in _fn("orbPageIntro")
    assert "        orbWelcomeQueue();" in JS and "if (orbTourDue()) orbWelcomeQueue();" not in JS
    # a label always sits next to the arrow, never a faraway place
    ov = (ROOT / "extension/pointer_overlay.js").read_text(encoding="utf-8")
    assert "NEAR_PX = 44" in ov and "const list = cands.filter(([ml, mt]) => near(ml, mt));" in ov
    assert "far.push(" not in ov
    # Jobs: H-1B really ticked (its own change) and unticked at the end; the ring goes before the
    # menu closes; the visa record opened through its own click and shown from its top
    jobs = _fn("tourJobs")
    assert "box.click();" in jobs and "if (box.checked) box.click();" in jobs
    assert jobs.index("d.unring();") < jobs.index("dd.open = false;")
    assert "rec.click();" in jobs and '"Its visa record, year by year", true, false)' in jobs and "d.scrollTo(fold, true)" in jobs
    # a ring only once its part is whole in view, inside its own pane
    assert "if (!whole(n)) await d.scrollTo(n);" in JS
    # Home: the example stays until the step ends (undo), not cleared under "Then press Start"
    home = _fn("tourHome")
    assert 'box.setAttribute("placeholder", ph);    // the example goes' not in home
    # Interview: no camera check while no clip ships; the step ends on Start
    prep = _fn("tourPrep")
    assert 'if (!clip) { await d.go(start, "orb.tour.ptr.startReady", "Press Start when you\'re ready"); return; }' in prep
    assert prep.index("if (!clip)") < prep.index("await d.press(start);")


def test_words_go_while_the_pane_scrolls_2026_12_18():
    # a label hunting a new place on every scroll frame flickered: it goes, the next point brings words
    assert "d.quiet();" in JS and "if (P && P.quiet) P.quiet();" in JS
    overlay = (ROOT / "extension" / "pointer_overlay.js").read_text(encoding="utf-8")
    assert "function quiet()" in overlay and " quiet, COLOR" in overlay



def test_what_the_person_sees_goes_back_once_the_page_has_gone_2026_12_18():
    # the typed example, the ticked H-1B and the opened job stay until the next page shows
    assert 'd.later(() => box.setAttribute("placeholder", ph));' in JS
    assert "d.later(() => { if (box.checked) box.click(); });" in JS
    stop = _fn("orbDemoStop")
    assert "ORB.demoLater = { nav: run.nav, fns: run.later }; orbDemoLaterWatch();" in stop
    watch = _fn("orbDemoLaterWatch")
    assert "!ORB.tour || curViewName() !== l.nav" in watch and "5000" in watch
    # every stop has its words: near the right edge the tour points on the thing (no bare arrow)
    assert "if (!on && f && (window.innerWidth || 1200) - n.getBoundingClientRect().right - 12 < 330) on = true;" in JS


def test_maud_voice_one_line_at_a_time_2026_12_20():
    voice = JS[JS.index("Maud's voice (2026-12-20)"):JS.index("Maud's welcome and tour (2026-12-18)")]
    # the files ship with the app (ui/static is packaged whole) under stable names
    names = re.search(r"const MAUD_VOICE_LINES = \[(.*?)\];", voice).group(1)
    for line in re.findall(r'"(\w+)"', names):
        assert (ROOT / "ui/static/tour/voice" / f"{line}.mp3").is_file(), line
    assert '(str(ROOT / "ui" / "static"), "ui/static")' in (ROOT / "packaging/tailor.spec").read_text(encoding="utf-8")
    # a new line stops the one playing; muted, nothing plays and no wait holds the tour
    say = _fn("maudSay")
    assert say.index("maudHush();") < say.index("play()") and "maudMuted()" in say
    assert "if (!v.line || !v.end) return Promise.resolve();" in _fn("maudSaid")
    assert "if (cfg.muted) maudHush();" in _fn("orbApplyConfig")
    # the mute button is kept in Maud's own preferences (her menu's Mute and Settings use the same)
    mute = _fn("maudSoundCtl")
    assert 'orbSettings({ muted: m, from: "tour" })' in mute and '"Mute Maud"' in mute and '"Unmute Maud"' in mute
    # (2026-12-26) and how loud: the slider beside it, zero is mute, kept the same way
    assert 'r.type = "range"' in mute and "maudVolumeSet(v)" in mute and "mute(v === 0)" in mute
    assert "a.volume = maudVolume() / 100;" in say
    assert 'orbSettings({ volume: sent, from: "tour" })' in _fn("maudVolumeSet")
    # autoplay with no click, in the app's own window only (never Maud's view)
    main = (ROOT / "shell-electron/main.js").read_text(encoding="utf-8")
    assert 'autoplayPolicy: "no-user-gesture-required"' in main
    assert "new Audio(" not in (ROOT / "ui/static/orb.js").read_text(encoding="utf-8")


def test_the_jobs_step_waits_for_each_line_2026_12_20():
    tailor = _fn("tourTailorApply")
    assert tailor.index("await d.said(TOUR_LINE_WAIT_MS);") < tailor.index("await d.press(btn);")
    assert tailor.index("const seenAt = await seen;") < tailor.index('maudSay("writes")')
    assert tailor.index('maudSay("writes")') < tailor.index("await d.said(TOUR_LINE_WAIT_MS);         // the cut")
    assert tailor.index("SJWorkspace.tourShow") < tailor.index('maudSay("resume")')
    fill = _fn("tourAutofill")
    assert 'maudSay("fill")' in fill and "beforeEnd: tourFillYours" in fill
    assert fill.index("await S.assistApply(") < fill.index('maudSay("submit")')
    pre = (ROOT / "shell-electron/preload.js").read_text(encoding="utf-8")
    assert "const { beforeEnd, ...o } = opts || {};" in pre and 'onTourMoment: (cb) => ipcRenderer.on("tour:moment"' in pre
    main = (ROOT / "shell-electron/main.js").read_text(encoding="utf-8")
    assert 'win.webContents.send("tour:moment", "fill")' in main


def test_maud_looks_at_the_person_during_the_tour_2026_12_20():
    # (the owner: "isn't she supposed to be looking at the user rather than looking away?") from the
    # welcome to Done the app tells Maud's view the tour is on; she holds look_c and ignores the pointer
    assert "tour: !!(ORB.welcomeOn || ORB.tour)," in JS
    orb = (ROOT / "ui/static/orb.js").read_text(encoding="utf-8")
    assert 'if (data.tour) { if (looking !== "c" && !blinking) lookAt("c"); return; }' in orb
    assert 'if (data.tour) { if (mayLook() && looking !== "c") lookAt("c"); return; }' in orb
    assert "function tourLook()" in orb and "setTimeout(tourLook, 0);" in orb
    # when it ends, back to where the pointer is
    assert "else if (lastPtr && mayLook()) pointerAt(lastPtr.x, lastPtr.y, true);" in orb


def test_interview_step_says_what_to_give_2026_12_20():
    # (the owner) the Interview step tells the person to type the title, paste the job description and
    # attach the resume they sent, as the pointer fills each, then "You're ready" on Start
    prep = _fn("tourPrep")
    setup = prep.index('maudSay("interview_setup")')
    # (2026-12-20) the pointer is on the title box as she starts; she speaks as it types
    assert prep.index("await d.said(TOUR_LINE_WAIT_MS);") < prep.index('"orb.tour.ptr.role"') < setup < prep.index("role.value = title.slice(0, i)")
    ready = prep.index('maudSay("interview_ready")')
    assert prep.index('"orb.tour.ptr.attach"') < ready < prep.index('"orb.tour.ptr.startReady"')
    assert prep.rindex("await d.said(TOUR_LINE_WAIT_MS);", 0, ready) > setup


def test_jobs_lines_follow_the_pointer_2026_12_20():
    # (the owner) each Jobs line starts as the pointer does what it says: open, record, Tailor & apply
    jobs = _fn("tourJobs")
    for line, ptr in (("jobs_open", '"orb.tour.ptr.open"'), ("jobs_record", '"orb.tour.ptr.record"'),
                      ("jobs_tailor", '"orb.ptr.tailor"')):
        say = jobs.index(f'maudSay("{line}")')
        assert jobs.rindex("await d.said(TOUR_LINE_WAIT_MS);", 0, say) < say < jobs.index(ptr)


def test_tracker_lines_teach_the_drag_2026_12_20():
    # (the owner) Maud says the card moves by itself on applying, and to drag it, as the pointer drags
    trk = _fn("tourTracker")
    a, g = trk.index('maudSay("tracker_applied")'), trk.index('maudSay("tracker_drag")')
    assert a < trk.index('"orb.tour.ptr.byItself"') < g < trk.index('"orb.tour.ptr.dragAlong"')


def test_resumes_and_projects_lines_follow_the_pointer_2026_12_20():
    cvs = _fn("tourCvs")
    assert cvs.index('maudSay("resumes_kept")') < cvs.index('"orb.tour.ptr.recents"')
    proj = _fn("tourProjects")
    assert proj.index('if (gh) maudSay("projects_github")') < proj.index('"orb.tour.ptr.github"')


def test_autofill_explained_with_the_persons_question_2026_12_20():
    # (the owner: explain Autofill better) after the fill line, the pointer rests on the question only
    # the person can answer while Maud says she leaves those and remembers every answer; then Submit
    af = _fn("tourAutofill")
    assert "beforeEnd: tourFillYours" in af
    yours = af[af.index("const tourFillYours"):af.index("let res = null;")]
    assert yours.index("await maudSaid(TOUR_LINE_WAIT_MS);") < yours.index("S.tourPointYours") < yours.index('maudSay("fill_yours")')
    assert "data-tour-yours" in (ROOT / "ui/static/tour/apply-form.html").read_text(encoding="utf-8")
    main = (ROOT / "shell-electron/main.js").read_text(encoding="utf-8")
    pre = (ROOT / "shell-electron/preload.js").read_text(encoding="utf-8")
    assert 'ipcMain.handle("tour:point-yours"' in main and "isTourForm(wc.getURL()" in main
    assert 'tourPointYours: (label) => ipcRenderer.invoke("tour:point-yours", label)' in pre


def test_autofill_button_named_and_pressed_2026_12_20():
    # (the owner) the tour names the bar's "Autofill this page" as the pointer presses it, form open first
    af = _fn("tourAutofill")
    say = af.index('maudSay("fill_press")')
    assert af.index("S.openAndWait(url)") < say < af.index('await d.go(fh, "", "", true);') < af.index("await d.press(fh);")
    assert af.index("await d.press(fh);") < af.index("orbFilling(+1);") < af.index("await S.assistApply(")
    assert "res = await S.assistApply({ url, loaded," in af


def test_jobs_names_a_few_visas_2026_12_20():
    # (the owner) a few visas ticked, each as Maud names who it is for; the others pointed at
    jobs = _fn("tourJobs")
    for code, line in (("STEM-OPT", "jobs_opt"), ("H-1B", "jobs_h1b"), ("GREEN-CARD", "jobs_gc")):
        assert f'["{code}", "{line}",' in jobs
    loop = jobs[jobs.index("for (const [code, line, key, words] of VISA_TICKS)"):]
    assert loop.index("maudSay(line);") < loop.index("await d.go(lab, key, words);") < loop.index("box.click();")
    assert "d.later(() => { if (box.checked) box.click(); });" in loop
    assert jobs.index('maudSay("jobs_more")') < jobs.index('"orb.tour.ptr.visaMore"')


def test_jd_pasted_by_right_click_2026_12_20():
    """(2026-12-20, the owner) the job description is pasted the way a person pastes: a right-click
    menu with Paste pressed, then the text is there at the top, no jump to the end and back."""
    prep = JS[JS.index("async function tourPrep("):]
    prep = prep[:prep.index('const start = $("#prepStart")')]
    assert "tourPasteMenu(jd)" in prep
    assert 'menu.querySelector("[data-act=paste]")' in prep
    assert prep.index("await d.press(paste)") < prep.index("jd.value = text")
    assert "jd.scrollTop = jd.scrollHeight" not in prep
    assert "d.undo(() => menu.remove())" in prep
    for lang in ("en", "de", "es", "fr", "pt"):
        words = json.loads((ROOT / "ui/static/locales" / f"{lang}.json").read_text(encoding="utf-8"))
        assert words.get("tour.menu.paste")


def test_tour_never_shows_a_broken_moment_2026_12_20():
    """(2026-12-20, the owner, on the v0.1.5 installer test: an empty practice form and the AI's
    "briefly unavailable" pop-up over the tour) the tour shows the same sample every time."""
    main = (ROOT / "shell-electron/main.js").read_text(encoding="utf-8")
    assert "fetchAutofillPayload(recordId, _tourRun && isTourForm(url))" in main
    assert '"?sample=tour"' in main
    # no outage pop-up while the tour runs
    assert "else if (data.reason && !tourRunning()) showOutage(data.reason, data.limit, data);" in JS
    # the Projects step: fixed sample ideas, never the AI, gone again after the tour
    load = JS[JS.index("async function loadIdeas(body) {"):][:300]
    assert 'if (tourRunning() && curViewName() === "projects") { tourIdeasShow(); return; }' in load
    assert "const TOUR_IDEAS = [" in JS and "examples" not in JS[JS.index("const TOUR_IDEAS = ["):JS.index("function tourIdeasShow")]
    proj = JS[JS.index("async function tourProjects(d) {"):][:700]
    assert "tourIdeasGone()" in proj and "tourIdeasShow()" in proj


def test_tour_points_at_the_one_row_and_keeps_time_with_maud_2026_12_20():
    # (2026-12-20, the owner: "when you were clicking through the visa types, the mouse moved
    # glitchy") the tour names one checkbox of a list: the arrow goes to that row (own), never the
    # list's middle, and the half-second re-check keeps it there
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "app.js").read_text()
    ov = (root / "extension" / "pointer_overlay.js").read_text()
    assert "{ on: !!on, own: true, stay: true, now: true, glide: ms }" in js
    assert "opts && (opts.on || opts.own) ? { rect: el.getBoundingClientRect(), group: null }" in ov
    assert "cur.on || cur.modal || cur.own ?" in ov
    # ("the mouse pointer did not move the speech speed") the Interview steps start on their words
    assert "const TOUR_IV_CUES = { paste: 1.61, attach: 3.3 };" in js
    body = js[js.index("async function tourPrep(d)"):js.index("function orbShowNudge(")]
    assert body.index('await d.go(role, "orb.tour.ptr.role"') < body.index('maudSay("interview_setup")')
    assert "await cue(TOUR_IV_CUES.paste - 0.45);" in body and "await cue(TOUR_IV_CUES.attach - 0.25);" in body


def test_jobs_record_ring_never_under_the_window_edge_2026_12_20():
    # a new person's board runs past the window (its question above): the tour fits it while it
    # shows the record, and puts it back after
    jobs = _fn("tourJobs")
    assert "feed.getBoundingClientRect().bottom > (window.innerHeight || 800)" in jobs
    assert "d.later(() => { feed.style.height = h0; });" in jobs

def test_back_to_the_job_before_tailor_and_apply_2026_12_20():
    # (the owner) "When one feels right" is said over the job, not over its sponsor record
    jobs = _fn("tourJobs")
    back = jobs.index("if (det && det.scrollTop > 4) {")
    assert back < jobs.index('maudSay("jobs_tailor")') and "d.whole(tailor)" not in jobs[back - 300:back + 200]


# ------------------------------------------------------------- Maud's volume (2026-12-26, the owner)
def test_the_volume_is_kept_and_never_silences_by_itself(tmp_path, monkeypatch):
    from ui import app as A
    from orb.store import OrbStore
    monkeypatch.setattr(A, "_orb_store", lambda: OrbStore(str(tmp_path / "orb.db")))
    c = A.app.test_client()
    assert c.get("/api/orb/config").get_json()["volume"] == A.ORB_VOLUME
    assert c.post("/api/orb/settings", json={"volume": 30}).get_json()["volume"] == 30
    got = c.post("/api/orb/settings", json={"muted": True}).get_json()
    assert (got["volume"], got["muted"]) == (30, True)          # muting forgets nothing
    for bad, want in ((0, 1), (500, 100), ("loud", A.ORB_VOLUME), (None, A.ORB_VOLUME)):
        assert c.post("/api/orb/settings", json={"volume": bad}).get_json()["volume"] == want, bad


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None, reason="needs node + playwright")
def test_the_slider_survives_its_own_redraws():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    r = subprocess.run(["node", str(ROOT / "tests/js/orb_volume_browser.js")], capture_output=True, text=True,
                       timeout=60, env=env)
    assert r.returncode == 0 and "ok" in r.stdout, r.stdout + r.stderr
