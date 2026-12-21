"""The first-run tour's Tailor & apply demo (the owner, 2026-12-19).

"the tour can do them for real when you get to tailor and apply, don't add the whole wait when
maud makes the resume, just cut it out and go straight to the resume created page ... then click
apply and continue with the auto fill just flying through a form you drew"

1. The Jobs step presses Tailor & apply for real; the click is the tour's (no tailoring, no model,
   no credit, no record); Maud writes for a moment; the cut is the real resume page.
2. The resume page always shows the Classic template's full sample page, never the person's own
   resume or profile ("A full page John Doe is always the same and never glitches").
3. Its Apply opens the real Apply mode on a practice form the app ships, never the internet; the
   real Autofill fills it from saved answers only (no model call) and never presses its Submit.
4. Everything goes back when the step ends.
"""
from __future__ import annotations

import importlib
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
WS = (ROOT / "ui/static/resume_workspace.js").read_text(encoding="utf-8")
MAIN = (ROOT / "shell-electron/main.js").read_text(encoding="utf-8")
FORM = (ROOT / "ui/static/tour/apply-form.html").read_text(encoding="utf-8")


def _fn(src, name):
    m = re.search(r"(?:async )?function " + name + r"\(([^)]*)\) \{(.*?)\n  \}\n", src, re.S)
    assert m, name
    return m.group(2)


# --------------------------------------------------------------------------- the page side
def test_the_tours_press_of_tailor_and_apply_starts_nothing():
    body = _fn(JS, "tailorJob")
    first = body.strip().splitlines()[2].strip()       # after the two comment lines
    assert first.startswith("if (ORB.tourTailorArm)") and "return;" in first
    # the arm is set only for the tour's own click, and always cleared
    demo = _fn(JS, "tourTailorApply")
    assert "ORB.tourTailorArm = () => { took = true; };" in demo
    assert "try { btn.click(); } finally { ORB.tourTailorArm = null; }" in demo
    assert "if (!took) return;" in demo


def test_the_jobs_step_goes_on_to_tailor_and_apply():
    jobs = _fn(JS, "tourJobs")
    assert jobs.rstrip().endswith('if (tailor && tailor.matches("[data-fd-tailor]")) await tourTailorApply(d, tailor);')
    demo = _fn(JS, "tourTailorApply")
    # pressed (the pointer's press), Maud writes about 3 s with the button's own busy look, then the cut
    assert demo.index("await d.press(btn);") < demo.index("btn.click()")
    assert "orbWriting(+1);" in demo and "d.undo(unwrite);" in demo
    # (2026-12-19, the owner: "the resume is ready on the screen before maud can pull out her board")
    # the cut waits until Maud is seen writing (capped), then TOUR_WRITE_SEEN_MS of it; without her
    # (hidden, off, reduced motion) the old moment's wait
    assert "S.orbWorkShown(TOUR_WRITE_CAP_MS)" in demo and "await d.wait(TOUR_WRITE_SEEN_MS);" in demo
    assert demo.index("S.orbWorkShown(") < demo.index("SJWorkspace.tourShow")
    assert "Math.max(0, 2600 - (Date.now() - t0))" in demo
    # her writing ends inside the board's get-out clip, so the put away follows at once
    assert "setTimeout(unwrite, left - TOUR_WRITE_END_EARLY_MS)" in demo
    assert "const TOUR_WRITE_SEEN_MS = 2500, TOUR_WRITE_CAP_MS = 7000, TOUR_WRITE_END_EARLY_MS = 400;" in JS
    # Apply waits (capped) until the board is about away
    assert demo.index("ORB.tourBoardAway || 0") < demo.index("await d.press(apply);")
    assert "Math.min(hold, TOUR_APPLY_HOLD_MAX_MS)" in demo
    assert '"orb.tour.ptr.writes", "Maud writes your resume", false, false' in demo
    assert "SJWorkspace.tourShow" in demo and "d.later(() => tourResumeBack(from0));" in demo
    assert demo.index("d.later(() => tourResumeBack(from0));") < demo.index("SJWorkspace.tourShow")
    assert '"orb.tour.ptr.ready", "Your resume is ready", true, false' in demo
    assert '"orb.ptr.apply", "Apply"' in demo and "await d.press(apply);" in demo
    assert "ORB.tourApplyArm = () => { applied = true; };" in demo and "await tourAutofill(d);" in demo


def test_the_tours_autofill_is_the_real_one_on_the_practice_form():
    body = _fn(JS, "tourAutofill")
    assert "paidLocked()" in body                       # Autofill is a plan's: the tour stops at Apply without one
    assert 'P.enterApply({ origin: "resume", sid: null });' in body
    call = body[body.index("S.assistApply({"):body.index("});", body.index("S.assistApply({"))]
    for part in ("url, loaded", "recordId: null", "submit: false", "finish: false", "tour: true",
                 'tourEnd: OT("orb.tour.ptr.submit", "You press Submit")'):
        assert part in call, part
    assert 'const TOUR_FORM_URL = "/static/tour/apply-form.html";' in JS
    # put back, the fill first: Stop, then Apply mode and the Browser closed
    assert "S.fillStop && S.fillStop()" in body and "d.undo(tourApplyCloseSoon);" in body
    assert body.index("d.undo(tourApplyCloseSoon);") < body.index("S.fillStop && S.fillStop()")
    close = _fn(JS, "tourApplyClose")
    assert 'getElementById("bbLeave")?.click()' in close and "closeBrowser" in close


def test_the_practice_fill_says_nothing_over_the_tours_words():
    for hook in ("onNeeds", "onLearned", "onAutoApplyProgress", "onSiteSaid", "onAskSent", "onApplied"):
        i = JS.index(f"window.tailorShell.{hook}(")
        assert "tourFillQuiet()" in JS[i:i + 400], hook


def test_the_tours_resume_page_is_put_back_and_followed():
    assert 'if (ORB.tourView && ORB.tourView === name) return;' in _fn(JS, "orbTourFollow")
    back = _fn(JS, "tourResumeBack")
    assert "ws.tourEnd()" in back and "WS_FROM = from0;" in back and 'navTo(from0 || "jobs")' in back
    # the workspace: the tour's page, its Apply the tour's, no questions panel, and what it held put back
    assert "if (W.tour) { if (B().tourApply) B().tourApply(); return; }" in _fn(WS, "onApply")
    assert "!W.tour" in _fn(WS, "askData")
    assert "tourShow, tourEnd," in WS and "tourOn: () => !!W.tour" in WS
    end = _fn(WS, "tourEnd")
    assert "Object.assign(W, s.W);" in end and "W.tour = false;" in end
    assert "tourApply: () => {" in JS


def test_the_tours_resume_picture_is_always_the_full_sample():
    # (2026-12-19, the owner: "we should put our best foot forward in a tour, not half page resume
    # ... A full page John Doe is always the same and never glitches")
    body = _fn(JS, "tourResumeSrc")
    assert 'const TOUR_RESUME = "/api/templates/shetty/thumb.png?w=1600";' in JS
    assert "im.src = TOUR_RESUME;" in body
    assert "api(" not in body and "/api/tour/resume" not in JS     # never the person's resume
    # loaded ahead of the step, so the cut is instant
    assert "tourResumeSrc();" in _fn(JS, "orbTourPaint")
    assert "const pic = tourResumeSrc();" in _fn(JS, "tourTailorApply")


# --------------------------------------------------------------------------- the shell side
def test_the_shell_never_finishes_or_submits_the_practice_form():
    assert 'const TOUR_FORM = "/static/tour/apply-form.html";' in MAIN
    i = MAIN.index("async function assistApply(opts)")
    head = MAIN[i:i + 900]
    assert "_tourRun = !!(opts && opts.tour) && isTourForm((opts && opts.url) || \"\");" in head
    assert "submit: false, finish: false, recordId: null" in head
    fin = MAIN[MAIN.index('ipcMain.handle("assist:finish"'):]
    fin = fin[:fin.index("\n});")]
    tour = fin.index("if (_tourRun && opts && opts.tour)")
    assert tour < fin.index("finishAndEnd(")             # never the finishing agent
    assert "return tourEnd(" in fin[tour:tour + 300]
    end = MAIN[MAIN.index("async function tourEnd(label)"):]
    end = end[:end.index("\n}\n")]
    assert "TailorPointer" in end and ".click()" not in end and "submit()" not in end
    # the practice form is only ever the engine's own page
    assert "originGuard.sameOrigin(url, SERVER) && u.pathname === TOUR_FORM" in MAIN


def test_maud_says_when_her_work_is_seen():
    orb = (ROOT / "ui/static/orb.js").read_text(encoding="utf-8")
    view = (ROOT / "shell-electron/orb_view.js").read_text(encoding="utf-8")
    pre = (ROOT / "shell-electron/preload.js").read_text(encoding="utf-8")
    assert "window.__orbWorkShown = (ms) =>" in orb and "const SHOWN_AT = { getwork: 4.75 };" in orb
    assert "resolve({ shown: false }); return;" in orb                 # nothing to wait for: at once
    assert "workShown(ms)" in view and "window.__orbWorkShown" in view
    assert 'orbWorkShown: (ms) => ipcRenderer.invoke("orb:work-shown", ms)' in pre
    assert 'ipcMain.handle("orb:work-shown", (e, ms) => (fromApp(e) && orb && orb.workShown' in MAIN


def test_the_practice_form_is_walked_in_sight_even_with_nothing_saved():
    # (2026-12-19, the owner: "you just drop straight to the submit button") a new person with
    # nothing saved still sees the walk go through the form; nothing is made up
    assert "if (opts.guided && pointer && (havePayload || (_tourRun && isTourForm(url)))) {" in MAIN
    assert "const TOUR_WALK_TIMING = { min: 480, move: 60, scroll: 220, needs: 480, perChar: 9, gap: 420 };" in MAIN


# --------------------------------------------------------------------------- the practice form
def test_the_practice_form_sends_nothing_and_loads_nothing():
    assert "action=" not in FORM
    assert not re.search(r"(src|href)=\"https?://", FORM)            # nothing from the internet
    assert "e.preventDefault(); e.stopImmediatePropagation();" in FORM
    assert "data-tour-submit" in FORM
    for name in ("first_name", "last_name", "email", "phone", "location", "linkedin", "resume",
                 "work_authorized", "sponsorship"):
        assert f'name="{name}"' in FORM, name
    text = re.sub(r"<[^>]+>", " ", re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", FORM, flags=re.S))
    assert "—" not in text and "–" not in text


# --------------------------------------------------------------------------- the engine
@pytest.fixture()
def eng(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    return A, A.app.test_client()


def test_is_tour_form_is_the_engines_own_page_only(eng):
    A, _ = eng
    assert A._is_tour_form("http://127.0.0.1:57010/static/tour/apply-form.html")
    assert A._is_tour_form("http://localhost:5000/static/tour/apply-form.html?x=1")
    assert not A._is_tour_form("https://127.0.0.1/static/tour/apply-form.html")
    assert not A._is_tour_form("http://example.com/static/tour/apply-form.html")
    assert not A._is_tour_form("http://127.0.0.1:57010/static/tour/other.html")
    assert not A._is_tour_form("")


def test_the_engine_has_no_personal_tour_resume_picture(eng):
    _, c = eng
    assert c.get("/api/tour/resume").status_code == 404
    assert c.get("/api/tour/resume.png").status_code == 404


def test_nothing_personal_is_rendered_for_the_tour(eng):
    """No profile render and no picture route: the page never depends on what the person saved."""
    A, _ = eng
    assert not hasattr(A, "_tour_profile_pdf") and not hasattr(A, "tour_resume")
    assert not hasattr(A, "tour_resume_png")


def test_the_practice_forms_upload_is_the_newest_resume_made(eng):
    A, _ = eng
    from ui.records import CVRecords
    recs = CVRecords(A.DB_PATH)
    rid = recs.add("Engineer", "Acme", 70, "", data={})
    recs.close()
    A.WORKDIR.mkdir(parents=True, exist_ok=True)
    (A.WORKDIR / f"cv-{rid}.pdf").write_bytes(b"%PDF-1.4 test resume")
    assert A._tour_resume_file().lower().endswith(".pdf")


def test_the_practice_forms_plan_asks_no_model(eng, monkeypatch):
    A, c = eng
    A._memory().save("default", {"identity": {"name": "Priya Raman", "email": "priya@example.com",
                                              "phone": "555-100-2000"}, "experience": [{"org": "X"}]}, {}, [])
    import autoapply

    def boom(*a, **k):
        raise AssertionError("the practice form never asks the model")
    monkeypatch.setattr(autoapply, "build_fill_plan", boom)
    monkeypatch.setattr(A, "_make_llm", boom, raising=False)
    fields = [{"ref": "f1", "label": "First name", "type": "text", "required": True},
              {"ref": "f2", "label": "Email", "type": "email", "required": True},
              {"ref": "f3", "label": "Why do you want to work here?", "type": "textarea", "required": True}]
    d = c.post("/api/autoapply/plan", json={"url": "http://127.0.0.1:57010/static/tour/apply-form.html",
                                            "record_id": None, "fields": fields}).get_json()
    assert d["ok"] is True and d["cost"] == 0
    by = {o["ref"]: o for o in d["ops"]}
    # (2026-12-20, the owner) always the tour's sample person, never the person's own data
    assert by["f1"]["text"] == "John" and by["f2"]["text"] == "john.doe@example.com"
    assert "Priya" not in str(d) and "priya@" not in str(d)
    assert "f3" not in by and any(x["ref"] == "f3" for x in d["left"])   # left for the person


def test_the_practice_form_fills_as_john_doe_for_a_new_person_with_nothing_saved(eng):
    # (2026-12-20, the owner: "i did not see any text getting entered in the boxes") a new person
    # who skipped the onboarding: every box but the "why" is filled, as John Doe
    A, c = eng
    fields = [{"ref": "f1", "label": "First name", "type": "text", "required": True},
              {"ref": "f2", "label": "Last name", "type": "text", "required": True},
              {"ref": "f3", "label": "Email", "type": "email", "required": True},
              {"ref": "f4", "label": "Phone", "type": "tel", "required": True},
              {"ref": "f5", "label": "Location (city)", "type": "text", "required": True},
              {"ref": "f6", "label": "LinkedIn profile", "type": "url"},
              {"ref": "f7", "label": "Are you legally authorized to work in the United States?", "type": "radio",
               "options": ["Yes", "No"], "required": True},
              {"ref": "f8", "label": "Will you now or in the future require sponsorship for employment visa status (for example, H-1B)?",
               "type": "radio", "options": ["Yes", "No"], "required": True},
              {"ref": "f9", "label": "Are you at least 18 years of age?", "type": "select",
               "options": ["Select...", "Yes", "No"], "required": True},
              {"ref": "f10", "label": "How did you hear about this job?", "type": "select",
               "options": ["Select...", "LinkedIn", "Company website", "Job board", "Referral", "Other"], "required": True},
              {"ref": "f11", "label": "Why do you want to work here?", "type": "textarea", "required": True}]
    d = c.post("/api/autoapply/plan", json={"url": "http://127.0.0.1:57010/static/tour/apply-form.html",
                                            "record_id": None, "fields": fields}).get_json()
    by = {o["ref"]: o["text"] for o in d["ops"]}
    assert by.get("f1") == "John" and by.get("f2") == "Doe" and by.get("f3") == "john.doe@example.com"
    assert by.get("f4") and by.get("f6") and "Anytown" in (by.get("f5") or "")
    # "How did you hear": the app's own rule with nothing saved (2026-12-12), "Other"
    assert by.get("f7") == "Yes" and by.get("f8") == "Yes" and by.get("f9") == "Yes" and by.get("f10") == "Other"
    assert "f11" not in by


def test_the_practice_forms_upload_without_a_resume_is_the_sample_under_a_resume_name(eng, monkeypatch):
    A, _ = eng
    sample = A.WORKDIR / "preview-shetty-test.pdf"
    A.WORKDIR.mkdir(parents=True, exist_ok=True)
    sample.write_bytes(b"%PDF-1.4 sample")
    monkeypatch.setattr(A, "_template_preview_pdf", lambda name, **k: sample if name == "shetty" else None)
    got = A._tour_resume_file()
    assert got.endswith(".pdf") and "preview-shetty" not in got


# --------------------------------------------------------------------------- Maud's computer
def test_the_computer_goes_away_when_the_fill_ends_and_the_next_page_waits_for_it():
    # (2026-12-19, the owner: "when Maud is done typing on her computer for autofill, the computer
    # should go off screen before you click to the tracker page")
    body = _fn(JS, "tourAutofill")
    assert body.index("unfill();\n") < body.index("ORB.tourFillOver = true;\n    orbDeskEnd();") < body.index("await d.wait(1300);")
    assert "ORB.tourDeskOut = true;" in body and "ORB.tourFillOver = true;" in body
    # the practice bar's last words no longer keep her typing once the fill is over
    assert "if (ORB.tourFillOver) return \"\";" in _fn(JS, "orbBarMood")
    # the resume page waits for the held move instead of sending the tour back to Jobs
    assert "Math.max(until, ORB.tourNavHoldUntil || 0)" in _fn(JS, "tourResumeBack")
    assert "ORB.tourNavHoldUntil = 0;                  // the held move is made" in _fn(JS, "orbTourPaint")
    # the practice form stays on screen until then, and closes in the same move as the tab's click:
    # no frame of the resume page in between
    soon = _fn(JS, "tourApplyCloseSoon")
    assert "if (!ORB.tourDeskOut) { tourApplyClose(); return; }" in soon and "ORB.tourApplyPending = tourApplyClose;" in soon
    assert "setTimeout(tourApplyPendingRun, TOUR_DESK_AWAY_MAX_MS + 4500)" in soon      # closed anyway
    paint = _fn(JS, "orbTourPaint")
    i = paint.index('if (cut) document.body.classList.add("tour-cut");')
    assert i < paint.index("if (curViewName() !== step.nav) tab.click();") < paint.index("tourApplyPendingRun();\n          if (cut)")
    css = (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")
    assert "body.tour-cut .view { transition: none !important; }" in css
    assert "tourApplyPendingRun();" in _fn(JS, "orbTourClear")
    paint = _fn(JS, "orbTourPaint")
    assert "S.orbComputerAway(TOUR_DESK_AWAY_MAX_MS)" in paint and "ORB.tourDeskOut = false;" in paint
    assert "if (away) away.then(() => { if (live()) press(); }); else press();" in paint
    assert paint.index("orbDemoStop();") < paint.index("S.orbComputerAway(")      # the fill's undo first
    assert "const TOUR_DESK_AWAY_MAX_MS = 4000;" in JS
    orb = (ROOT / "ui/static/orb.js").read_text(encoding="utf-8")
    view = (ROOT / "shell-electron/orb_view.js").read_text(encoding="utf-8")
    pre = (ROOT / "shell-electron/preload.js").read_text(encoding="utf-8")
    assert "window.__orbComputerAway = (ms) =>" in orb
    # a put away playing at the cap finishes (bounded): never cut off half way
    assert 'if (past >= 0 && !(cur === "putcomp" && past < PUTCOMP_MAX_MS)) { resolve(false); return; }' in orb
    assert '"getcomp", "type", "desk", "deskwait", "deskturn", "deskturnback", "putcomp"' in orb
    assert "computerAway(ms)" in view and "window.__orbComputerAway" in view
    assert 'orbComputerAway: (ms) => ipcRenderer.invoke("orb:computer-away", ms)' in pre
    assert 'ipcMain.handle("orb:computer-away", (e, ms) => (fromApp(e) && orb && orb.computerAway' in MAIN
