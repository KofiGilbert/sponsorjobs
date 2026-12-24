"""The first-run onboarding (2026-12-17, the owner approved the mockups): a full-screen takeover
(#onboard) that opens by itself once, right after sign-in, in place of the automatic Apply setup.
(2026-12-18, the approved redesign) Seven steps (visa status with the citizenship inside it, the jobs
wanted, the resume or "Type it in", the contact details, the address, the background, the questions
job forms ask), a live preview, and a Done card with real numbers. Every step saves through the Apply setup savers and the sponsorship
answer the Jobs banner asks, so these tests drive the same calls the page makes.

All offline, no model: RESUME_AGENT_DEV + RESUME_AGENT_FAKE_LLM, a fresh data folder per test."""
from __future__ import annotations

import importlib
import json
import re
from pathlib import Path

import pytest

from autoapply import setup as S
from autoapply.answers import normalize

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
LOCALES = ROOT / "ui" / "static" / "locales"


@pytest.fixture()
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    return A, A.app.test_client()


def _save(c, step, fields):
    r = c.post("/api/apply-setup/save", json={"step": step, "fields": fields})
    assert r.status_code == 200, r.get_json()
    return r.get_json()


def _block(start: str, end: str) -> str:
    i = HTML.index(start)
    return HTML[i:HTML.index(end, i)]


ONBOARD = _block('<div class="ob2" id="onboard"', '<div class="ob2-done" id="onboardDone"')
DONE = _block('<div class="ob2-done" id="onboardDone"', "<!-- After a purchase")


def _fn(name: str) -> str:
    i = APP_JS.index(f"function {name}(")
    return APP_JS[i:APP_JS.index("\n  }\n", i)]


# --------------------------------------------------------------------------- the markup
def test_a_full_screen_takeover_with_seven_steps_and_a_preview():
    assert 'role="dialog" aria-modal="true"' in ONBOARD and " hidden>" in ONBOARD.split("\n")[0]
    for t in ("What is your visa status?", "So the jobs that can hire you come first.", "What jobs do you want?",
              "Add a few titles and cities. Change them any time.", "Add your resume",
              "SponsorJobs reads it and fills in your details.", "Drop your resume here", "Choose file", "PDF or Word",
              "No resume handy?", "Type it in instead.", "Try another file", "Type it in",
              "Confirm your details", "We pulled these from your resume. Fix anything that is off.", "Add photo",
              "Do this once. We reuse it for every application.", "Optional",
              "Confirm where you live", "Job forms ask for your address.",
              "Street address", "Apartment, suite or unit", "City", "State", "ZIP code", "Country",
              "Review your background", "Your resume as we read it. Fix anything that is off.", "Edit resume",
              "Questions job forms ask", "All optional. Only used for voluntary questions on forms.",
              "I am 18 or older", "Gender", "Race or ethnicity", "I am a protected veteran", "I am a military spouse",
              "I have or had a disability", "Decline to answer", "Remote jobs too", "Skip"):
        assert t in ONBOARD, t
    assert [m for m in re.findall(r'data-ob-step="(\w+)"', ONBOARD)] == ["visa", "wants", "resume", "details", "address",
                                                                       "background", "questions"]
    # gone from the onboarding: the relatives questions and the one EEO decline choice (Autofill asks per form)
    for t in ("A relative works at the company", "A relative is a public official", "Decline to answer for me",
              "Ask me on each form", "Is this right?", "A few quick answers"):
        assert t not in ONBOARD, t
    for opt in ("F-1 OPT", "F-1 STEM OPT", "F-1, still in school", "CPT or looking for an internship", "H-1B",
                "Green card or US citizen", "Something else"):
        assert f">{opt}<" in ONBOARD, opt
    for t in ("You're all set", "visa sponsor jobs", "form answers ready", "resumes to tailor",
              "Anything else a form asks, SponsorJobs asks once and remembers.", "See my jobs"):
        assert t in DONE, t
    assert 'class="ob2-r"' in ONBOARD and 'id="obPv"' in ONBOARD       # the live preview
    # above everything, like the sign-in screen; the preview drops below 900px
    assert re.search(r"\.ob2 \{ position: fixed; inset: 0; z-index: 160;", CSS)
    assert "@media (max-width: 900px) { .ob2 { grid-template-columns: minmax(0, 1fr); } .ob2-r { display: none; }" in CSS


def test_nothing_is_preselected_and_continue_waits_for_a_pick():
    visa = _block('<div class="ob-list" id="obVisa"', "</section>")
    assert visa.count('class="ob-opt"') == 6 and ' on"' not in visa and 'aria-checked="true"' not in visa
    assert '<button class="btn btn-primary ob2-go" id="obGo" type="button" disabled>' in ONBOARD
    paint = _fn("obPaintStep")
    assert '(OB.step === "visa" && !OB.visa)' in paint and 'OB.step === "resume"' in paint
    assert 'visa: ""' in _fn("openOnboarding")                       # never a remembered pick either


def test_the_questions_and_their_choices():
    rows = re.findall(r'<div class="ob-yn"(?: role="group")?(?: aria-labelledby="\w+")? data-ob-q="(\w+)">(.*?)</div>', ONBOARD)
    got = {}
    for q, body in rows:
        got.setdefault(q, []).extend(re.findall(r'data-v="(\w+)"[^>]*>([^<]+)<', body))
    assert got["over_18"] == [("No", "No"), ("Yes", "Yes")]
    assert got["military_spouse"] == [("No", "No"), ("Yes", "Yes")]
    assert got["gender"] == [("male", "Male"), ("female", "Female"), ("nonbinary", "Non-binary"), ("decline", "Decline to answer")]
    assert got["race"] == [("hispanic", "Hispanic or Latino"), ("white", "White"), ("black", "Black or African American"),
                           ("asian", "Asian"), ("pacific", "Native Hawaiian or Other Pacific Islander"),
                           ("two_or_more", "Two or more races"), ("american_indian", "American Indian or Alaska Native"),
                           ("decline", "Decline to answer")]
    assert got["veteran"] == [("not", "No"), ("protected", "Yes"), ("decline", "Decline to answer")]
    assert got["disability"] == [("no", "No"), ("yes", "Yes"), ("decline", "Decline to answer")]
    assert list(got) == ["over_18", "gender", "race", "veteran", "military_spouse", "disability"]
    # (2026-12-19) every question is its own fieldset, its question as the legend above the choices
    qs = _block('<div class="ob-qs">', '<p class="ob-err" id="obQsErr"')
    assert qs.count('<fieldset class="ob-eq">') == 6 and qs.count('<legend class="ob-eq-t"') == 6 and 'class="ob-q"' not in qs
    # every self-identification code is one basics.py saves (and Autofill matches)
    from autoapply import basics
    for f in ("gender", "veteran", "disability"):
        assert {c for c, _ in got[f]} <= {c for c, _ in basics.CHOICES[f]}, f
    assert {c for c, _ in got["race"]} - {"hispanic"} <= {c for c, _ in basics.CHOICES["race"]}


def test_the_citizenship_list_is_the_apply_setup_one_and_not_for_a_citizen():
    assert 'id="obCit"' in ONBOARD and "d0.countries" in _fn("openOnboarding")
    paint = _fn("obPaintStep")
    assert 'OB.visa && OB.visa !== "gc"' in paint and '$("#obCitWrap").hidden = !box;' in paint
    # inside the chosen status's own box, as the approved mockup
    assert 'box.appendChild(citW)' in paint and 'class="ob-in ob-cit" id="obCitWrap"' in ONBOARD
    assert ONBOARD.count('<div class="ob-optbox">') == 6


def test_the_resume_uses_the_same_import_as_add_resume():
    # (2026-12-17) the same SAFE import as Add resume: impUpload, POST /api/resume_import
    imp = _fn("impUpload")
    assert '"/api/resume_import"' in imp
    assert "await impUpload(file, OB_IMP)" in _fn("obUpload")
    assert "resume_import" not in _fn("obUpload")                         # no upload path of its own
    assert "impUpload(file, WIZ_IMP)" in APP_JS[APP_JS.index('$("#wizCvFile")'):]   # Add resume's too


def test_the_preview_uses_the_jobs_page_rows_and_api():
    row = _fn("obJobRow")
    assert 'class="feed-row"' in row and "companyAvatar(j)" in row and "visaBadges(j, { one: true })" in row
    load = APP_JS[APP_JS.index("async function obJobsLoad"):APP_JS.index("// ---- the steps' answers")]
    assert '"/api/jobs?"' in load and 'scope: "sponsors"' in load
    assert "setTimeout(obJobsLoad, 400)" in _fn("obJobsSoon")             # debounced
    pv = _fn("obPaintPv") + _fn("obPhotoHTML")
    assert "OB_PERSON" in pv and "ACCT_HAS_PHOTO" in pv and "Sample person" not in APP_JS


# --------------------------------------------------------------------------- first run
def test_it_opens_once_after_sign_in_in_place_of_apply_setup():
    assert "suMaybeFirstRun" not in APP_JS
    assert APP_JS.count("obMaybeFirstRun();") == 1 and APP_JS.count("obMaybeFirstRun(first);") == 1
    first = _fn("obMaybeFirstRun")
    assert "s.email" in first and "const ob = d.onboarding || {};" in first and "!ob.seen && !ob.done" in first
    assert "openApplySetup" not in first
    assert 'api("/api/onboarding/state", { seen: true })' in _fn("openOnboarding")


def test_the_state_is_kept_in_prefs(app):
    _, c = app
    assert c.get("/api/apply-setup").get_json()["onboarding"] == {"seen": False, "done": False}
    c.post("/api/onboarding/state", json={"seen": True})
    assert c.get("/api/apply-setup").get_json()["onboarding"] == {"seen": True, "done": False}
    c.post("/api/onboarding/state", json={"done": True})
    assert c.get("/api/apply-setup").get_json()["onboarding"] == {"seen": True, "done": True}


def test_maud_waits_while_it_shows():
    assert re.search(r'const ORB_OVERLAYS = "[^"]*\.ob2, \.ob2-done', APP_JS)
    markup = re.sub(r"<!--.*?-->", "", ONBOARD + DONE, flags=re.S)
    assert "orb" not in markup.lower() and "Maud" not in markup            # Maud is not drawn here


# --------------------------------------------------------------------------- the save mapping
def _visa_status_fields(code: str) -> dict:
    """What obSaveVisa posts for a status, mirrored from OB_VISA (pinned below)."""
    wa = {"f1_opt": {"status": "f1_opt", "authorized": "Yes", "sponsor_now": "No", "sponsor_future": "Yes"},
          "h1b": {"status": "h1b", "authorized": "Yes", "sponsor_now": "Yes", "sponsor_future": "Yes"},
          "gc": {"status": "", "authorized": "Yes", "sponsor_now": "No", "sponsor_future": "No"}}[code]
    return {"work_auth": {"countries": {"US": dict({"auth_end": ""}, **wa)}}}


def test_the_visa_map_in_the_page():
    m = APP_JS[APP_JS.index("const OB_VISA = {"):APP_JS.index("const OB_WHEN")]
    assert 'f1_opt: { status: "f1_opt", wa: { authorized: "Yes", sponsor_now: "No", sponsor_future: "Yes" }, sponsor: "yes"' in m
    assert 'f1_stem_opt: { status: "f1_stem_opt", wa: { authorized: "Yes", sponsor_now: "No", sponsor_future: "Yes" }, sponsor: "yes"' in m
    assert 'f1_cpt: { status: "f1_cpt", wa: { sponsor_future: "Yes" }, sponsor: "yes"' in m
    assert 'h1b: { status: "h1b", wa: { authorized: "Yes", sponsor_now: "Yes", sponsor_future: "Yes" }, sponsor: "yes"' in m
    assert 'gc: { status: "", wa: { authorized: "Yes", sponsor_now: "No", sponsor_future: "No" }, sponsor: "no"' in m
    assert 'other: { status: "", wa: null, sponsor: "unsure"' in m
    save = _fn("obSaveVisa")
    assert '"/api/apply-setup/save", { step: "workauth", fields }' in save and "saveSponsorAnswer(v.sponsor)" in save


def test_step_one_saves_the_status_citizenship_and_hides_the_sponsor_banner(app):
    _, c = app
    assert c.get("/api/workauth/sponsorship").get_json()["ask"] is True       # the Jobs banner would show
    d = _save(c, "workauth", dict(_visa_status_fields("f1_opt"), citizenship="Ghana"))
    us = d["workauth"]["work_auth"]["countries"]["US"]
    assert us["status"] == "f1_opt" and us["authorized"] == "Yes" and us["sponsor_now"] == "No" and us["sponsor_future"] == "Yes"
    assert d["workauth"]["citizenship"] == "Ghana"
    st = c.post("/api/workauth/sponsorship", json={"answer": "yes"}).get_json()
    assert st["answer"] == "yes" and st["ask"] is False                         # #sponsorAsk stays hidden


@pytest.mark.parametrize("code,answer", [("gc", "no"), ("h1b", "yes")])
def test_other_statuses_answer_sponsorship_the_same_way(app, code, answer):
    _, c = app
    _save(c, "workauth", _visa_status_fields(code))
    st = c.post("/api/workauth/sponsorship", json={"answer": answer}).get_json()
    assert st["answer"] == answer and st["ask"] is False


def test_something_else_is_not_sure_and_states_nothing(app):
    _, c = app
    st = c.post("/api/workauth/sponsorship", json={"answer": "unsure"}).get_json()
    assert st["answer"] == "unsure" and st["ask"] is False
    us = c.get("/api/apply-setup").get_json()["workauth"]["work_auth"]["countries"].get("US") or {}
    assert not any(us.values())


def test_step_two_saves_titles_cities_and_remote(app):
    _, c = app
    d = _save(c, "wants", {"titles": ["Data analyst", "Business analyst"], "locations": ["Chicago, IL", "New York, NY"],
                           "work_style": ["remote", "hybrid", "onsite"]})
    assert d["wants"]["titles"] == ["Data analyst", "Business analyst"]
    assert d["wants"]["locations"] == ["Chicago, IL", "New York, NY"]
    assert "remote" in d["wants"]["work_style"]
    save = _fn("obSaveWants")
    assert 'step: "wants", fields: { titles: OB.titles, locations: OB.cities, work_style: style }' in save


def test_step_four_saves_the_checked_contact(app):
    _, c = app
    d = _save(c, "contact", {"name": "Daniel Osei", "email": "daniel.osei@example.com", "phone": "(312) 555 0148",
                             "linkedin": "https://www.linkedin.com/in/daniel-osei"})
    assert d["contact"]["name"] == "Daniel Osei" and d["contact"]["linkedin"].endswith("daniel-osei")
    assert d["has_profile"] is True
    assert '{ step: "contact", fields }' in _fn("obSaveDetails")


def test_step_five_saves_the_address_where_autofill_reads_it(app):
    A, c = app
    _save(c, "contact", {"name": "Daniel Osei", "email": "daniel.osei@example.com"})
    d = _save(c, "contact", {"street": "123 Main St", "street2": "Apt 4B", "city": "Chicago", "state": "Illinois",
                             "postal_code": "60601", "country": "United States"})
    ct = d["contact"]
    assert (ct["street"], ct["street2"], ct["city"], ct["state"], ct["postal_code"], ct["country"]) == \
        ("123 Main St", "Apt 4B", "Chicago", "Illinois", "60601", "United States")
    ap = A._applicant_for(A._saved_full_profile() or {})          # what Autofill's planner fills from
    assert ap["street"] == "123 Main St Apt 4B" and ap["city"] == "Chicago" and ap["state"] == "Illinois"
    assert ap["postal_code"] == "60601" and ap["country"] == "United States"
    save = _fn("obSaveAddress")
    for k in ("street", "street2", "city", "state", "postal_code", "country"):
        assert f"{k}: " in save, k


def test_month_boxes_say_month_and_year_and_a_current_job_has_no_end_date():
    """(2026-12-18 review) an empty month box reads "Month and year", not the native dashes, and
    ticking "I work here now" takes the End date box away."""
    rows = _fn("obPaintBgRows")
    assert 'obT("ob.bg.monthPh", "Month and year")' in rows and "data-ob-month" in rows
    assert '(val ? "month" : "text")' in rows and '${o.off ? " hidden" : ""}' in rows
    assert 'end.closest("label").hidden = inp.checked' in APP_JS
    assert 'if (m && m.type !== "month") m.type = "month";' in APP_JS and 'if (m && !m.value) m.type = "text";' in APP_JS


def test_step_six_typed_background_is_a_usable_profile(app):
    A, c = app
    r = c.post("/api/onboarding/background", json={
        "experience": [{"title": "Data Analyst", "company": "Northwind Health", "start": "2024-07", "end": "", "current": True},
                       {"title": "Analyst Intern", "company": "Lakeview", "start": "2023-05", "end": "2023-08"}],
        "education": [{"school": "University of Illinois Chicago", "degree": "MS", "field": "Business Analytics", "date": "2024-12"}],
        "skills": ["SQL", "Python", "Tableau"]})
    assert r.status_code == 200, r.get_json()
    p = c.get("/api/profile").get_json()
    assert p["experience"][0]["org"] == "Northwind Health"
    assert p["experience"][0]["roles"][0] == {"title": "Data Analyst", "dates": "Jul 2024 - Present", "bullets": []}
    assert p["experience"][1]["roles"][0]["dates"] == "May 2023 - Aug 2023"
    assert p["education"][0]["degree"] == "MS in Business Analytics" and p["education"][0]["date"] == "Dec 2024"
    assert p["skills"] == {"Skills": "SQL, Python, Tableau"}
    ap = A._applicant_for(A._saved_full_profile() or {})
    assert ap["current_company"] == "Northwind Health" and ap["current_title"] == "Data Analyst"
    assert c.post("/api/onboarding/background", json={}).status_code == 400
    assert '"/api/onboarding/background"' in _fn("obSaveBg")


def test_step_seven_saves_each_answer_where_autofill_reads_it(app):
    A, c = app
    from autoapply import eeo
    d = _save(c, "forms", {"over_18": "Yes", "military_spouse": "No"})
    assert d["forms"]["over_18"] == "Yes" and d["forms"]["military_spouse"] == "No"
    d = _save(c, "selfid", {"gender": "female", "hispanic": "no", "race": "asian", "veteran": "not", "disability": "decline"})
    v = d["selfid"]["values"]
    assert (v["gender"], v["race"], v["hispanic"], v["veteran"], v["disability"]) == ("female", "asian", "no", "not", "decline")
    lib = A._answer_lib()
    try:
        got = {k: (lib.best(k) or {}).get("answer") for k in ("@over_18", "@military_spouse", "@gender", "@race",
                                                              "@hispanic_latino", "@veteran", "@disability")}
    finally:
        lib.close()
    assert got["@over_18"] == "Yes" and got["@military_spouse"] == "No"
    # Autofill picks the form's own option from them, the decline one for "Decline to answer"
    race = ["Hispanic or Latino", "White (Not Hispanic or Latino)", "Asian (Not Hispanic or Latino)", "Decline To Self Identify"]
    assert eeo.choose("@race", race, got, "Race") == "Asian (Not Hispanic or Latino)"
    assert eeo.choose("@gender", ["Male", "Female", "Decline To Self Identify"], got, "Gender") == "Female"
    assert eeo.choose("@disability", ["Yes, I have a disability", "No, I do not have a disability", "I do not want to answer"],
                      got, "Disability Status") == "I do not want to answer"
    _save(c, "selfid", {"gender": "decline", "race": "decline", "hispanic": "decline", "veteran": "decline"})
    lib = A._answer_lib()
    try:
        dec = {k: (lib.best(k) or {}).get("answer") for k in ("@gender", "@race", "@hispanic_latino", "@veteran")}
    finally:
        lib.close()
    assert eeo.choose("@gender", ["Male", "Female", "Decline To Self Identify"], dec, "Gender") == "Decline To Self Identify"
    assert eeo.choose("@race", race, dec, "Race") == "Decline To Self Identify"
    assert eeo.choose("@veteran", ["I am a protected veteran", "I am not a protected veteran", "I don't wish to answer"],
                      dec, "Veteran Status") == "I don't wish to answer"
    q = _fn("obSaveQuestions")
    assert '{ step: "forms", fields: forms }' in q and '{ step: "selfid", fields: sel }' in q
    assert 'Object.assign(sel, { hispanic: "yes", race: "" })' in q
    assert 'Object.assign(sel, { hispanic: "decline", race: "decline" })' in q
    assert 'Object.assign(sel, { hispanic: "no", race: q.race })' in q
    assert "relatives" not in q and "gov_official" not in q and "eeo_decline" not in q


def test_a_file_that_cant_be_read_offers_another_file_or_typing_it_in():
    assert "No resume handy?" in ONBOARD and 'id="obTypeIn"' in ONBOARD
    imp = APP_JS[APP_JS.index("const OB_IMP = {"):APP_JS.index("function obAnother()")]
    assert "This file is a picture, so we can't read the words. Upload the Word or PDF version, or type it in." in imp
    assert 'obT("ob.resume.another", "Try another file"), false, obAnother' in imp
    assert 'obT("ob.resume.typeBtn", "Type it in"), false, obTypeIn' in imp
    assert "ui.emptyLine ? ui.emptyLine(up)" in _fn("impThen")
    assert "if (ui.extra) ui.extra(add);" in _fn("impNotResume")
    assert 'add(OT("imp.anyway", "Use it anyway")' in _fn("impNotResume")      # kept


def test_the_done_count_is_real_saved_answers(app):
    _, c = app
    assert c.get("/api/apply-setup").get_json()["ready"] == 0
    _save(c, "workauth", dict(_visa_status_fields("f1_opt"), citizenship="Ghana"))
    n1 = c.get("/api/apply-setup").get_json()["ready"]
    assert n1 == 3                                         # authorized, sponsorship, citizenship
    d = _save(c, "forms", {"over_18": "Yes", "military_spouse": "No"})
    assert d["ready"] == n1 + 2


def test_the_new_questions_have_their_own_keys():
    assert S.KEYS["gov_official"] == "@gov_official_relative" and S.KEYS["military_spouse"] == "@military_spouse"
    assert normalize("Is any member of your immediate family a government official?") == "@gov_official_relative"
    assert normalize("Are you the spouse of an active duty service member?") == "@military_spouse"
    # never a question about the person too, never a spouse-or-dependent question
    assert normalize("Are you or a relative a government official?") != "@gov_official_relative"
    assert normalize("Are you a military spouse or dependent?") != "@military_spouse"


def test_see_my_jobs_lands_on_home_and_keeps_the_search_for_jobs():
    # (2026-12-18, the owner) the person lands on Home (its jobs strip), where Maud says hello;
    # Jobs keeps the search for the first title in the first city for when they open it
    i = APP_JS.index('$("#obDoneGo")?.addEventListener')
    go = APP_JS[i:APP_JS.index("// ---- the controls", i)]
    assert 'JF_WANT_SEARCH = { q: OB.jobsQ || OB.titles[0] || "", loc: (OB.cities[0] || "").split(",")[0].trim() }' in go
    assert 'navTo("dashboard");' in go and 'navTo("jobs")' not in go
    feed = _fn("loadJobsFeed")
    assert feed.index("takeWantedVisa()") < feed.index("takeWantedSearch()") < feed.index("loadPage(1)")


# --------------------------------------------------------------------------- copy
def _ob_keys():
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    return en, [k for k in en if k.startswith("ob.")]


def test_every_string_is_in_all_five_languages():
    en, keys = _ob_keys()
    assert len(keys) >= 60
    used = set(re.findall(r'data-i18n(?:-ph)?="(ob\.[\w.]+)"', ONBOARD + DONE))
    used |= set(re.findall(r'obT\("(ob\.[\w.]+)"', APP_JS)) | set(re.findall(r'\["(ob\.[\w.]+)", "', APP_JS))
    assert used <= set(keys), used - set(keys)
    for code in ("de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{code}.json").read_text(encoding="utf-8"))
        assert all(str(d.get(k) or "").strip() for k in keys), code


def test_no_dashes_no_cv_no_sparkles():
    _, keys = _ob_keys()
    for code in ("en", "de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{code}.json").read_text(encoding="utf-8"))
        assert not [k for k in keys if re.search("[–—]", d[k])], code
    en, _ = _ob_keys()
    assert not [k for k in keys if re.search(r"\bCV\b|résumé", en[k])]
    assert not re.search("[–—]|&mdash;|&ndash;", ONBOARD + DONE)
    assert "sparkle" not in (ONBOARD + DONE).lower() and "✨" not in ONBOARD + DONE


def test_a_long_title_widens_until_jobs_are_found():
    """(2026-12-17) "Senior AI Business Intelligence Manager" found 0 jobs in the preview and on
    See my jobs: the board matches exact words, so the title widens (level words dropped, then its
    last phrases) and See my jobs searches what worked; a zero count never shows."""
    js = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
    assert "function obQueries(t)" in js and "const widen = async t =>" in js
    assert "q: OB.jobsQ || OB.titles[0]" in js
    assert "OB.titles.length && OB.jobsN > 0" in js


def test_the_profile_band_is_not_blue():
    css = (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")
    band = css[css.index(".ob2 .pv-cover"):].split("}", 1)[0]
    assert "#1E5BFF" not in band and "var(--ink)" in band


def test_the_resume_is_always_one_whole_page_that_never_scrolls():
    # (2026-12-19, the owner: "no matter what happens a resume should fit one page") one US-letter
    # sheet scaled to the pane, a longer resume's content shrunk to fit it, refit on every resize
    fit = _fn("obFitDoc")
    assert "OB_PAGE_W * 11 / 8.5" in APP_JS and "fit.offsetHeight * z <= innerH" in fit and "paper.style.transform" in fit
    paint = _fn("obPaintDoc")
    assert 'class="ob-docfit"' in paint and "obFitDoc();" in paint and "new ResizeObserver" in paint
    assert ".ob2 .ob2-r.ob-doc { place-items: start center; padding: 40px 48px; overflow: hidden; }" in CSS
    assert ".ob2 .ob-docwrap .paper { width: 620px; max-width: none; height: 802px; min-height: 0; overflow: hidden;" in CSS
