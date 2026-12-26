"""Every "Add your resume" path reads the file the safe way (owner decision 2026-12-17).

PR #633 made files attached in Maud's chat safe: type from the bytes, a child process with limits,
hidden text and instruction lines out, private numbers masked, the text sent as DATA, and nothing
saved until the person confirms a review. Kofi then extended it to the other resume imports: the
Add resume box (every "Add resume" button opens it), the onboarding's resume step and My profile's
upload. They ask nothing (the button says what the file is for), but a file that is clearly not a
resume is said in one line with the action that fits it and "Use it anyway". One way out: the
box's Not now and the onboarding's Skip drop a file still waiting on its review (no second Cancel),
and the buttons are the surface's own normal ones, never mini ones.
"""

from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path

import pytest

pytest.importorskip("reportlab")

from intake import doc_safety as D  # noqa: E402
from tests.test_maud_uploads import RESUME, Ctx, Naive, _hidden, _pdf  # noqa: E402
from ui import uploads as U  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")

LEASE = ["Residential Lease Agreement", "Monthly rent: 1,450 dollars.",
         "The Tenant may not sublet without consent.", "Security deposit: one month."]
TRANSCRIPT = ["Lakeshore State University", "Official Transcript", "Office of the Registrar",
              "Fall 2021", "STA 301 Regression Analysis A 3", "CSC 220 Data Structures B+ 3",
              "Credits 6", "Cumulative GPA: 3.72"]
POSTING = ["Data Analyst", "About the role", "We are hiring a data analyst to join our team.",
           "Responsibilities: build dashboards.", "Requirements: 3 years of experience with SQL.",
           "Full-time, hybrid. Benefits included."]


def _fn(name: str) -> str:
    m = re.search(r"\n  (?:async )?function " + re.escape(name) + r"\(", APP)
    assert m, name
    i = m.start()
    return APP[i:APP.index("\n  }\n", i)]


def _imp(tmp_path, path: Path, ctx):
    with open(path, "rb") as fh:
        return U.import_resume(tmp_path / "uploads", fh, path.name, "en", ctx)


# ----------------------------------------------------------------------- the flow
def test_a_resume_goes_straight_to_the_review_and_nothing_is_saved(tmp_path):
    ctx = Ctx(llm=Naive())
    out = _imp(tmp_path, _pdf(tmp_path / "r.pdf", RESUME), ctx)
    assert out["ok"] and out["said"]["kind"] == "resume" and "choices" not in out
    assert out["first"] is True                                  # nothing saved yet
    labels = [i["label"] for i in out["review"]["items"]]
    assert "Name: Jordan Avery Lee" in labels and "Data Analyst, Northwind Analytics (2022 to 2025)" in labels
    assert "Made Up Corp" not in json.dumps(labels) and "Rust" not in labels    # model inventions
    assert not any("linkedin" in x.lower() for x in labels)       # not in the file
    ident = [i for i in out["review"]["items"] if i["field"] == "identity"]
    assert {"key": "name", "value": "Jordan Avery Lee"}.items() <= ident[0].items()
    assert ctx.saves == 0 and ctx.store == {"profile": {}, "essentials": {}}
    done = U.save(tmp_path / "uploads", out["upload"]["id"], [i["id"] for i in out["review"]["items"]], ctx)
    assert done["ok"] and ctx.saves == 1 and "SQL" in done["saved"]
    assert ctx.store["profile"]["identity"]["email"] == "jordan.lee@example.com"


def test_an_existing_profile_is_not_first_and_is_never_written_over(tmp_path):
    ctx = Ctx(llm=Naive(), saved={"profile": {"identity": {"name": "Kept Name"}}, "essentials": {}})
    out = _imp(tmp_path, _pdf(tmp_path / "r.pdf", RESUME), ctx)
    assert out["first"] is False
    assert not any(i["label"].startswith("Name:") for i in out["review"]["items"])


def test_a_lease_is_said_and_never_imported_silently(tmp_path):
    ctx = Ctx(llm=Naive())
    out = _imp(tmp_path, _pdf(tmp_path / "lease.pdf", LEASE), ctx)
    assert out["ok"] and out["not_resume"] is True and out["offer"] == ""
    assert "review" not in out and ctx.saves == 0
    assert not [s for s in ctx._llm.seen if "RÉSUMÉ" in s]       # never read as a resume
    # "Use it anyway": the same review, still nothing saved
    got = U.import_act(tmp_path / "uploads", out["upload"]["id"], "profile", ctx)
    assert got["ok"] and got["choice"] == "profile" and "review" in got and ctx.saves == 0
    # an action that does not fit a lease is refused
    assert U.import_act(tmp_path / "uploads", out["upload"]["id"], "courses", ctx)["error"] == "not_for_this_file"


def test_a_transcript_or_a_posting_offers_the_action_that_fits(tmp_path):
    ctx = Ctx(llm=Naive())
    tr = _imp(tmp_path, _pdf(tmp_path / "t.pdf", TRANSCRIPT), ctx)
    assert tr["not_resume"] and tr["said"]["kind"] == "transcript" and tr["offer"] == "courses"
    rev = U.import_act(tmp_path / "uploads", tr["upload"]["id"], "courses", ctx)["review"]
    assert "GPA 3.72" in [i["label"] for i in rev["items"]] and ctx.saves == 0
    jp = _imp(tmp_path, _pdf(tmp_path / "p.pdf", POSTING), ctx)
    assert jp["not_resume"] and jp["offer"] == "tailor"
    got = U.import_act(tmp_path / "uploads", jp["upload"]["id"], "tailor", ctx)
    assert got["choice"] == "tailor" and "dashboards" in got["jd"] and ctx.saves == 0


def test_hidden_text_and_private_numbers_never_reach_the_model(tmp_path):
    llm = Naive()
    out = _imp(tmp_path, _pdf(tmp_path / "h.pdf", RESUME[:2] + ["SSN: 123-45-6789"] + RESUME[2:], _hidden), Ctx(llm=llm))
    assert out["said"]["hidden"] is True and out["said"]["masked"] == ["ssn"]
    assert llm.seen and all(s.startswith("<sj-document") for s in llm.seen)      # DATA, every call
    blob = " ".join(D.unmark(s) for s in llm.seen)
    assert "Kubernetes" not in blob and "123-45-6789" not in blob
    assert "Kubernetes" not in json.dumps(out["review"])


def test_unsafe_files_are_refused_before_anything_reads_them(tmp_path):
    macro = tmp_path / "cv.docx"
    with zipfile.ZipFile(macro, "w") as z:
        z.writestr("[Content_Types].xml", "<Types>application/vnd.ms-word.document.macroEnabled.main+xml</Types>")
        z.writestr("word/document.xml", "<w:document/>")
        z.writestr("word/vbaProject.bin", b"\x00" * 10)
    bomb = tmp_path / "bomb.docx"
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        with z.open("word/document.xml", "w", force_zip64=True) as fh:
            for _ in range(70):
                fh.write(b"\0" * (1024 * 1024))
    svg = tmp_path / "resume.pdf"
    svg.write_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")
    big = tmp_path / "big.pdf"
    big.write_bytes(b"%PDF-1.4\n" + b"0" * (D.MAX_BYTES + 10))
    llm = Naive()
    for path, code in ((macro, "macro"), (bomb, "zip_bomb"), (svg, "unsupported"), (big, "too_big")):
        out = _imp(tmp_path, path, Ctx(llm=llm))
        assert out["ok"] is False and out["refused"] == code, path.name
    assert not llm.seen
    assert not [p for p in (tmp_path / "uploads" / "chat").iterdir() if not p.suffix == ".json"]


def test_a_file_with_no_text_says_nothing_found_and_is_not_kept(tmp_path):
    out = _imp(tmp_path, _pdf(tmp_path / "blank.pdf", []), Ctx(llm=Naive()))
    assert out["ok"] and out["said"]["empty"] and out["review"]["empty"], out
    assert not list((tmp_path / "uploads" / "chat").iterdir())


def test_a_pdf_profile_link_comes_from_the_file_not_the_model(tmp_path):
    def link(c):
        c.drawString(60, 760, "LinkedIn")
        c.linkURL("https://www.linkedin.com/in/jordan-lee", (58, 756, 110, 772))

    class NoLink(Naive):
        def extract_profile_from_doc(self, doc):
            p = super().extract_profile_from_doc(doc)
            p["identity"].pop("linkedin", None)
            return p
    out = _imp(tmp_path, _pdf(tmp_path / "l.pdf", RESUME, link), Ctx(llm=NoLink()))
    labels = [i["label"] for i in out["review"]["items"]]
    assert "LinkedIn: https://www.linkedin.com/in/jordan-lee" in labels


# ----------------------------------------------------------------------- the routes
def test_the_routes_read_review_and_save_only_on_save(tmp_path, monkeypatch):
    import ui.app as app
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "m.db"))
    monkeypatch.setattr(app, "UPLOADS_DIR", tmp_path / "uploads")
    monkeypatch.setattr(app, "_make_llm", lambda *a, **k: Naive())
    c = app.app.test_client()
    pdf = _pdf(tmp_path / "r.pdf", RESUME)
    with open(pdf, "rb") as fh:
        r = c.post("/api/resume_import", data={"file": (fh, "r.pdf"), "lang": "en"}, content_type="multipart/form-data")
    d = r.get_json()
    assert r.status_code == 200 and d["ok"] and d["review"]["items"]
    assert not (app._memory().load("default") or {}).get("profile")          # nothing saved yet
    keep = [i["id"] for i in d["review"]["items"]]
    s = c.post(f"/api/resume_import/{d['upload']['id']}/save", json={"keep": keep}).get_json()
    assert s["ok"] and s["saved"] and isinstance(s["missing"], list)
    prof = app._memory().load("default")["profile"]
    assert prof["identity"]["name"] == "Jordan Avery Lee" and prof["experience"][0]["org"] == "Northwind Analytics"
    lease = _pdf(tmp_path / "lease.pdf", LEASE)
    with open(lease, "rb") as fh:
        d2 = c.post("/api/resume_import", data={"file": (fh, "lease.pdf")}, content_type="multipart/form-data").get_json()
    assert d2["not_resume"] and "review" not in d2
    bad = tmp_path / "x.pdf"
    bad.write_bytes(b"<!DOCTYPE html><html><script></script></html>")
    with open(bad, "rb") as fh:
        d3 = c.post("/api/resume_import", data={"file": (fh, "x.pdf")}, content_type="multipart/form-data").get_json()
    assert d3 == {"ok": False, "refused": "unsupported", "name": "x.pdf"}


def test_the_resume_import_is_not_a_paid_only_part():
    src = (ROOT / "ui" / "app.py").read_text(encoding="utf-8")
    i = src.index("class _ImportCtx(_UploadCtx):")
    assert "return _make_llm()" in src[i:i + 300] and "_llm_for" not in src[i:i + 300]


def test_the_interview_prep_resume_is_read_the_safe_way(tmp_path, monkeypatch):
    import ui.app as app
    monkeypatch.setattr(app, "WORKDIR", tmp_path / "w")
    pdf = _pdf(tmp_path / "cv.pdf", RESUME[:2] + ["SSN: 123-45-6789"] + RESUME[2:], _hidden)
    with open(pdf, "rb") as fh:
        d = app.app.test_client().post("/api/preps/attach-cv", data={"file": (fh, "cv.pdf")},
                                       content_type="multipart/form-data").get_json()
    assert "Northwind" in d["text"] and "123-45-6789" not in d["text"] and "Kubernetes" not in d["text"]
    assert d["hidden"] is True and d["masked"] == ["ssn"]
    assert not [p for p in (tmp_path / "w").rglob("*") if p.is_file()]        # read, then deleted
    bad = tmp_path / "m.docx"
    with zipfile.ZipFile(bad, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", "<w:document/>")
        z.writestr("word/vbaProject.bin", b"\x00")
    with open(bad, "rb") as fh:
        d = app.app.test_client().post("/api/preps/attach-cv", data={"file": (fh, "m.docx")},
                                       content_type="multipart/form-data").get_json()
    assert d["refused"] == "macro"


# ----------------------------------------------------------------------- the page
def test_no_page_path_calls_the_old_import_any_more():
    assert "/api/profile/from_cv" not in APP
    assert "function resumeImport(" not in APP
    up = _fn("impUpload")
    assert '"/api/resume_import"' in up and 'fd.append("lang", uplLang())' in up
    # Add resume (every button opens the box), the onboarding and My profile all use it
    assert "impUpload(file, WIZ_IMP)" in APP and "impUpload(file, OB_IMP)" in _fn("obUpload")
    assert "impUpload(file, PROF_IMP)" in _fn("memReadResume")
    for sel in ("#suAddResume", "#aaAddResume"):
        assert sel in APP
    assert APP.count("openResumeBox()") >= 3
    # (2026-12-17) no "Add your resume" line on the Jobs board
    assert "firstBanner" not in APP


def test_only_save_saves_and_messages_say_what_was_saved():
    save = _fn("impSave")
    assert "/api/resume_import/${up.id}/save" in save and "upl.savedProfileH" in save and "upl.nothing" in save
    assert APP.count("/api/resume_import/${up.id}/save") == 1
    rev = _fn("impReview")
    assert "impSave(up, [...on])" in rev and "upl.nothing" in rev and "impHold(up, ui)" in rev
    nr = _fn("impNotResume")
    assert "imp.anyway" in nr and 'go("profile")' in nr and "r.offer" in nr and "impHold(up, ui)" in nr


def test_one_way_out_and_normal_size_buttons():
    """Kofi's review of #635: no Cancel link beside Not now or Skip, and no mini buttons."""
    block = APP[APP.index("const IMP = {"):APP.index("const WIZ_IMP = {")]
    assert "upl.cancel" not in block and "imp-cancel" not in block
    for name in ("impNotResume", "impReview"):
        assert "btn-sm" not in _fn(name).replace("btn btn-sm btn-ghost upl-item", "")   # the item toggles stay
    # each surface's own button classes: the box and My profile the app's pop-up buttons, the
    # onboarding Continue's size
    assert 'cls: { main: "btn btn-primary", other: "btn btn-ghost" }' in APP
    assert 'cls: { main: "btn btn-primary ob2-go", other: "btn btn-ghost ob2-go" }' in APP
    # the exits drop the waiting file: Not now (closeResumeBox), Skip on the resume step, and
    # My profile's own Not now (it has no other way out)
    assert "impDiscard(WIZ_IMP)" in _fn("closeResumeBox")
    assert "impDiscard(OB_IMP)" in APP[APP.index("async function obNext("):APP.index("const OB_IMP = {")]
    assert "if (!ui.exit) add(" in _fn("impActs") and "impDiscard(ui)" in _fn("impActs")
    assert "impDrop(p.up)" in _fn("impDiscard")
    # the box's buttons sit beside Not now in its own footer
    assert 'id="wizImpActs"' in HTML and 'acts: $("#wizImpActs")' in APP
    assert ".imp-cancel" not in CSS


def test_a_brand_new_profile_is_saved_at_upload_and_confirmed_in_the_next_steps():
    """(2026-12-18, the approved redesign) a brand-new resume is saved whole when it is read, then
    steps 4 to 6 (details, address, background) show it to confirm; no separate check screen."""
    ob = APP[APP.index("const OB_IMP = {"):APP.index("function obAnother(")]
    assert "impSave(up, rev.items.map(i => i.id))" in ob and 'obShow("details")' in ob
    assert "impDrop(OB.imp)" not in APP and "obFillCheck" not in APP
    assert 'id="obImp"' in HTML and 'id="obCheckAlso"' not in HTML


def test_new_words_are_in_every_language():
    keys = ["imp.reading", "imp.notResume", "imp.notResumeOther", "imp.notResumeTail", "imp.anyway",
            "imp.continue", "ob.resume.picture", "ob.resume.another", "ob.resume.typeBtn"]
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        for k in keys:
            assert d.get(k), (lang, k)
            assert "\u2014" not in d[k] and "\u2013" not in d[k]
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    assert not any(re.search(r"\bCV\b", en[k]) for k in keys)


def test_text_recognition_that_fails_reads_as_no_text(tmp_path, monkeypatch):
    # (2026-12-17) On Linux CI the reader's memory cap made the recognition engine fail on a blank
    # PDF and the import came back as an error. A failing engine now means "nothing found".
    import sys
    import types
    import intake.doc_worker as W

    class Boom:
        def __init__(self, *a, **k):
            raise MemoryError("no room")
    monkeypatch.setitem(sys.modules, "rapidocr_onnxruntime", types.SimpleNamespace(RapidOCR=Boom))
    pdf = _pdf(tmp_path / "blank.pdf", [])
    assert W._ocr_pdf(str(pdf), 1) == ""


# ------------------------------------------------- the bar and whose fault it is (2026-12-26, the owner)
def test_the_bar_follows_the_real_steps(tmp_path):
    seen = []

    class Watched(Ctx):
        def stage(self, name):
            seen.append(name)

    out = _imp(tmp_path, _pdf(tmp_path / "r.pdf", RESUME), Watched(llm=Naive()))
    assert out["ok"] and out["review"]["items"] and seen == ["reading", "filling"]

    class Broken(Ctx):
        def stage(self, name):
            raise RuntimeError("no page is listening")

    assert _imp(tmp_path, _pdf(tmp_path / "r.pdf", RESUME), Broken(llm=Naive()))["ok"]      # never stops the read


def test_the_page_can_ask_which_step_it_is_at(monkeypatch):
    from ui import app as A
    c, token = A.app.test_client(), "abcdef12-3456"
    assert c.get(f"/api/resume_import/stage/{token}").get_json()["stage"] == ""
    A._ImportCtx(token).stage("filling")
    assert c.get(f"/api/resume_import/stage/{token}").get_json()["stage"] == "filling"
    A._IMPORT_STAGE.clear()
    A._ImportCtx("").stage("filling")                            # no token: nothing kept
    assert A._IMPORT_STAGE == {}


def test_a_failure_on_our_side_never_blames_the_file():
    line = _fn("impFailLine")
    assert '"imp.ours", "Something went wrong on our side. Your resume is fine."' in line and "impCantRead" not in line
    up = _fn("impUpload")
    # a file we truly can't read keeps its own words; ours says so, once (no pop-up over it)
    assert 'ui.say(impRefusal(r, file.name), "err")' in up and 'ui.say(impFailLine(r, true), "ours")' in up
    assert "if (impOwnPopup(r)) apiFailed(res, data);" in up
    # Try again reads the same file; one bar in all three places
    assert "IMP.again = file;" in up and "obUpload(IMP.again)" in APP
    for host in ("#obRead", "#wizRead", "#profRead"):
        assert f'bar: $("{host}")' in APP, host
