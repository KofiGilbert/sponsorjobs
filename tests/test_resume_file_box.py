"""(2026-12-14, Turo on Workday, the owner: "how can it not attach a resume !!!") A file box on a job
application gets this application's tailored resume unless it clearly asks for another document.

Turo's "My Experience" step had the heading "Resume/CV", the line "If you would like, please upload
a cover letter along with your resume" and ONE required box labelled only "Upload a file (5MB
max)*". The planner gave the resume only to a box whose OWN label said resume or CV, so this box
went to the model, which planned no upload: nothing was attached, and the end line was the sign-in
page's "First time here: press Upload a file (5MB max)* and choose your resume".

The decision is the planner's (autoapply/planner.py file_kind / resume_box): the box's own label,
else its section's words (extension/autofill_core.js fileContext reads them off the page); a cover
letter's box keeps the letter rule, another document's box (a transcript, a portfolio...) gets
nothing, and the resume goes in once. The upload on Workday's drop zone and its read-back are in the
replay suite (tests/js/test_replay_forms.js, workday_resume_box*), and the fields as the page engine
reads them from the fixture are planned here too.
"""
from __future__ import annotations

import importlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from autoapply.fields import FormField
from autoapply.planner import KnownContext, file_kind, plan_known, resume_box

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "fixtures" / "forms" / "workday_resume_box.html"
TURO_CONTEXT = "Resume/CV\nIf you would like, please upload a cover letter along with your resume"


def _ctx(**kw) -> KnownContext:
    kw.setdefault("resume_path", "/tmp/Avery Example Resume.pdf")
    return KnownContext(**kw)


def _uploads(res) -> dict:
    return {a.ref: a.origin for a in res.actions if a.op == "upload"}


def test_turo_box_under_resume_cv_gets_the_resume():
    f = FormField("t0", "Upload a file (5MB max) *", "file", required=True, context=TURO_CONTEXT)
    assert file_kind(f) == "resume"
    res = plan_known([f], _ctx())
    assert _uploads(res) == {"t0": "resume"}
    assert not res.rest and not res.left                 # never left to the model


def test_a_box_that_says_nothing_is_the_resume_box():
    f = FormField("t0", "Upload a file (5MB max) *", "file", required=True)
    assert file_kind(f) == ""
    assert _uploads(plan_known([f], _ctx())) == {"t0": "resume"}


def test_a_cover_letter_box_gets_the_letter_or_nothing():
    f = FormField("c", "Cover Letter", "file", required=False)
    assert _uploads(plan_known([f], _ctx(cover_letter_path="/tmp/letter.pdf"))) == {"c": "letter"}
    res = plan_known([f], _ctx())
    assert _uploads(res) == {} and not res.left and not res.rest
    # by its section: a box labelled only "Upload a file" under the heading "Cover Letter"
    g = FormField("c2", "Upload a file (5MB max)", "file", required=False, context="Cover Letter")
    assert file_kind(g) == "letter"
    assert _uploads(plan_known([g], _ctx())) == {}
    assert _uploads(plan_known([g], _ctx(cover_letter_path="/tmp/letter.pdf"))) == {"c2": "letter"}


def test_a_transcript_box_gets_nothing():
    for label, context in (("Transcript", ""), ("Upload a file", "Unofficial transcripts"),
                           ("Portfolio", ""), ("Writing sample", ""), ("References", ""),
                           ("Upload a file", "Copy of your driver's license or ID")):
        f = FormField("x", label, "file", required=False, context=context)
        assert file_kind(f) == "other", (label, context)
        assert _uploads(plan_known([f], _ctx())) == {}, (label, context)
    req = FormField("x", "Transcript *", "file", required=True)
    res = plan_known([req], _ctx())
    assert _uploads(res) == {} and [x.ref for x in res.left] == ["x"]    # the person's, named


def test_two_unlabelled_boxes_get_the_resume_once():
    a = FormField("a", "Attachments", "file", required=False)
    b = FormField("b", "Upload a file", "file", required=True)
    c = FormField("c", "Upload a file", "file", required=False)
    assert _uploads(plan_known([a, b, c], _ctx())) == {"b": "resume"}            # the first required one
    a2 = FormField("a", "Attachments", "file", required=False)
    c2 = FormField("c", "Upload a file", "file", required=False)
    assert _uploads(plan_known([a2, c2], _ctx())) == {"a": "resume"}             # else the first
    # a box in a resume section comes before a box that says nothing
    d = FormField("d", "Upload a file", "file", required=False, context="Resume/CV")
    assert _uploads(plan_known([b, d], _ctx())) == {"d": "resume"}
    # a box that asks for the resume by its own label comes first, the other boxes get nothing
    r = FormField("r", "Resume/CV", "file", required=True)
    assert _uploads(plan_known([b, r, FormField("l", "Cover letter", "file")], _ctx())) == {"r": "resume"}


def test_never_a_second_copy_while_another_box_shows_the_resume():
    # the walk's later round plans only the boxes still open: another box already shows the resume
    b = FormField("b", "Upload a file", "file", required=True, held_elsewhere=1)
    res = plan_known([b], _ctx())
    assert _uploads(res) == {} and [x.ref for x in res.left] == ["b"]
    assert resume_box([b]) == ""
    # the box that shows it is the one planned again (the shell's listed check never uploads twice)
    a = FormField("a", "Upload a file", "file", required=True, held=True)
    assert resume_box([a, FormField("b", "Upload a file", "file", required=True, held_elsewhere=1)]) == "a"


def test_no_resume_path_leaves_a_required_box_for_the_person():
    f = FormField("t0", "Upload a file (5MB max) *", "file", required=True, context=TURO_CONTEXT)
    res = plan_known([f], KnownContext())
    assert _uploads(res) == {} and [x.ref for x in res.left] == ["t0"] and not res.rest


def test_the_page_engine_and_the_planner_name_other_documents_alike():
    from autoapply import planner
    js = (ROOT / "extension" / "autofill_core.js").read_text(encoding="utf-8")
    m = re.search(r"const OTHER_DOC_RE = /(.+?)/i;", js)
    assert m, "OTHER_DOC_RE in autofill_core.js"
    assert m.group(1).replace("\\/", "/") == planner._OTHER_DOC.pattern


# ---- the endpoint: the box's section words reach the planner -------------------------------------
@pytest.fixture()
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    A._memory().save("default", {"identity": {"name": "Avery Example", "email": "avery@example.com"},
                                 "experience": [{"org": "X"}]}, {}, [])
    from ui.records import CVRecords
    recs = CVRecords(A.DB_PATH)
    rid = recs.add("Engineer", "Turo", 70, "", data={"jd_text": "We need Python."})
    recs.close()
    A.WORKDIR.mkdir(parents=True, exist_ok=True)
    (A.WORKDIR / f"cv-{rid}.pdf").write_bytes(b"%PDF-1.4 test resume")
    return A, A.app.test_client(), rid


def test_the_plan_route_attaches_the_resume_in_turos_box(app):
    _, c, rid = app
    d = c.post("/api/autoapply/plan", json={
        "url": "https://turo.wd12.myworkdayjobs.com/en-US/Turo/job/x/apply/applyManually", "record_id": rid,
        "fields": [{"ref": "t0", "label": "Upload a file (5MB max) *", "type": "file", "required": True,
                    "context": TURO_CONTEXT}],
    }).get_json()
    assert d["ok"] is True, d
    ops = [o for o in d["ops"] if o["op"] == "upload"]
    assert [(o["ref"], o["from"]) for o in ops] == [("t0", "resume")] and ops[0]["path"].endswith(".pdf")
    assert d["wants_letter"] is False                    # a cover letter is optional there


# ---- the fixture as the page engine reads it -------------------------------------------------------
def _playwright_dir() -> Path | None:
    for cand in (os.environ.get("SJ_PLAYWRIGHT_DIR"), ROOT / "shell-electron" / "node_modules" / "playwright",
                 Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if cand and (Path(cand) / "package.json").exists():
            return Path(cand)
    return None


_READ_JS = r"""
const fs = require("fs");
const { chromium } = require(process.argv[1]);
(async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage();
    await p.goto("file://" + process.argv[2]);
    await p.evaluate(fs.readFileSync(process.argv[3], "utf8"));
    const fields = await p.evaluate("window.TailorAutofill.extractForm()");
    const guest = await p.evaluate("window.TailorAutofill.guestPath()");
    process.stdout.write(JSON.stringify({ fields, guest }));
  } finally { await b.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
"""


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None, reason="needs node + playwright")
def test_the_fixture_as_the_engine_reads_it_is_planned_a_resume_upload():
    out = subprocess.run(["node", "-e", _READ_JS, str(_playwright_dir()), str(FIXTURE),
                          str(ROOT / "extension" / "autofill_core.js")],
                         capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr[-2000:]
    got = json.loads(out.stdout)
    files = [f for f in got["fields"] if f["type"] == "file"]
    assert len(files) == 1 and files[0]["required"] is True
    assert files[0]["context"].split("\n")[0] == "Resume/CV", files[0]
    fields = [FormField(f["ref"], f["label"], f["type"], required=f["required"], context=f.get("context", ""),
                        held=bool(f.get("held")), held_elsewhere=int(f.get("held_elsewhere") or 0)) for f in files]
    assert _uploads(plan_known(fields, _ctx())) == {files[0]["ref"]: "resume"}
    # an application's own file box is never a sign-in page's "first time here" way in
    assert not (got["guest"] or {}).get("choice"), got["guest"]
