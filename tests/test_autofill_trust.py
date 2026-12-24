"""The Autofill trust fixes from the 30-real-job measurement (2026-12-24). Made-up values only.

The page-side fixes run in a real Chromium on made-up pages (tests/js/test_autofill_trust.js);
the engine-side ones are checked here: the county from the ZIP code, one box for the whole
address, a bare "Degree" list of levels, no guessed office or condition of the job, and written
answers that never argue against the person.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from autoapply import commonsense as C
from autoapply import drafts, planner, protocol
from autoapply.county import county_for
from autoapply.fields import applicant_from_record

ROOT = Path(__file__).resolve().parents[1]


def _playwright_dir() -> Path:
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"), ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return Path(c)
    pytest.skip("playwright not installed")


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_page_side_fixes_on_made_up_pages():
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_autofill_trust.js")], capture_output=True,
                         text=True, timeout=240, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


# ----------------------------------------------------------------- AutoZone: County from the ZIP code
def test_the_county_comes_from_the_zip_code_never_a_guess():
    assert county_for("60615") == "Cook" and county_for("60615", "IL") == "Cook"
    assert county_for("60106") == "DuPage"
    assert county_for("60615-1234") == "Cook"
    assert county_for("60615", "CA") == ""            # a state that does not match: theirs
    assert county_for("") == "" and county_for("ABCDE") == "" and county_for("00000") == ""
    a = applicant_from_record({"identity": {"name": "Dana Lee", "address": "1 Main St, Chicago, IL 60615"}})
    assert a.get("county") == "Cook"
    assert planner.contact_key("County *") == "county" and planner.contact_key("County of residence") == "county"


# ----------------------------------------------------------------- Bluesight: the whole address
def test_one_box_for_the_whole_address_takes_the_whole_address():
    lbl = "Please enter your address (Street Address, City, State, Zip Code)"
    assert planner.full_address(lbl) and planner.contact_key(lbl) == "address"
    assert planner.full_address("Full mailing address")
    for part in ("Zip Code", "Street Address", "Address Line 2", "City", "Home address"):
        assert not planner.full_address(part), part
    assert planner.contact_key("Zip Code") == "postal_code"
    f = [planner.FormField("a", lbl, "text"), planner.FormField("c", "City", "text")]
    ctx = planner.KnownContext(applicant={"address": "1 Main St, Chicago, IL 60615", "street": "1 Main St",
                                          "city": "Chicago", "postal_code": "60615"})
    acts = {x.ref: x for x in planner.plan_known(f, ctx).actions}
    assert acts["a"].source == "address" and acts["c"].source == "city"


# ----------------------------------------------------------------- AutoZone: Degree from the MBA
def test_a_bare_degree_list_of_levels_gets_the_level():
    opts = ["Associate's Degree/College Diploma (13 years)", "Bachelor's Degree (16 years)",
            "Doctorate Degree (over 19 years)", "High School Diploma/GED (11 years)", "Higher Degree", "Master's Degree"]
    assert C.education_question("Degree", opts) == "level"
    assert C.education_answer("Degree", opts, "masters") == ("Master's Degree", "history")
    # a bare "Degree" box of a school entry (no list of levels) stays as before
    assert C.education_question("Degree") == ""
    assert C.education_question("Degree", ["Computer Science", "Economics"]) == ""


# ----------------------------------------------------------------- OpenAI, Whoop, TMEIC, Smarsh: no guess
def test_office_and_days_on_site_are_never_the_models_guess():
    for q in ("Which location are you applying for?", "Are you able to work from our office three days a week?",
              "Are you open to working on-site?", "Are you comfortable with a hybrid schedule?"):
        assert planner.is_fact_question(q), q
    raw = {"actions": [{"ref": "l", "op": "select", "value": "US - Atlanta"}]}
    f = [planner.FormField("l", "Which location are you applying for?", "select", options=["US - Atlanta", "US - New York"])]
    assert planner.parse_plan(raw, f) == []


def test_no_start_date_or_condition_with_nothing_saved():
    for q in ("Are you available to travel, domestically and internationally, less than 15%?",
              "Are you able to work from our office three days a week?"):
        v = protocol.check({"op": "click", "index": 4, "value": "Yes", "source": "posting", "class": "common_sense"}, q, ["Yes", "No"], None)
        assert not v.ok, q


# ----------------------------------------------------------------- Smarsh: never against the person
def test_written_answers_never_argue_against_the_person():
    bad = "I have no formal Product Manager title, so I can't claim years of hands-on PM."
    assert drafts.disclaims(bad)
    assert drafts.disclaims("Although I haven't worked in healthcare, I built data pipelines.")
    assert not drafts.disclaims("I led the payments roadmap for three years.")
    assert not drafts.disclaims("I never stop learning.")
    good = "I owned the reporting product end to end, from discovery to launch, for regulated clients."
    out = drafts.clean(bad + " " + good, 600)
    assert out == good
    assert "never volunteer" in drafts.guidance("Why this role?", 600).lower()
    v = protocol.check({"op": "type", "index": 3, "text": bad + " " + good, "source": "resume", "class": "factual"},
                       "State your total years in hands-on product management", [], None)
    assert not v.ok and "argues for the person" in v.reason


def test_office_days_question_is_not_work_authorization():
    """(2026-12-24, OpenAI) 'able to work from our US office three days per week' is where and when,
    the person's to answer; the legal questions stay work authorization."""
    from autoapply import workauth
    assert workauth.classify("Are you able to work from our US office three days per week?") is None
    assert workauth.classify("Are you able to work onsite in our New York office?") is None
    assert workauth.classify("Are you able to work in the US?") == "authorized"
    assert workauth.classify("Are you authorized to work remotely in the United States?") == "authorized"
    assert workauth.classify("Can you work on-site without visa sponsorship?") == "authorized_no_sponsor"


def test_a_posting_naming_two_offices_picks_neither():
    """(2026-12-24, Smarsh) 'US - Atlanta / US - New York' on the posting: which office is the
    person's choice for a Chicago applicant; a posting naming one still decides it."""
    from autoapply import protocol, qclass

    class Two:
        posting = {"location": "US - Atlanta / US - New York"}
        place = {"city": "Chicago", "state": "Illinois", "code": "IL"}

    class One:
        posting = {"location": "US - Atlanta"}
        place = Two.place

    q, opts = "Which location are you applying for?", ["Select...", "US - Atlanta", "US - New York"]
    assert protocol.default_answer(qclass.OFFICE, "US - Atlanta", q, opts, Two)[0] is False
    assert protocol.default_answer(qclass.OFFICE, "US - Atlanta", q, opts, One)[0] is True
    assert protocol.default_answer(qclass.OFFICE, "Chicago, IL", q, ["Chicago, IL", "US - New York"], Two)[0] is True


def test_the_postings_own_office_lines_leave_the_choice_open():
    """(2026-12-24, Smarsh) the feed said 'US - Atlanta'; the posting said 'Join our Atlanta, or New
    York office': which one is the person's choice."""
    from autoapply import material, protocol, qclass
    post = material.posting_facts("Senior Product Manager", "US - Atlanta",
                                  "Who are we? Join our Atlanta, or New York office and work side by side with a team.")
    assert post["place_lines"] and "New York" in post["place_lines"][0]

    class M:
        posting = post
        place = {"city": "Chicago", "state": "Illinois", "code": "IL"}

    q, opts = "Which location are you applying for?", ["Select...", "US - Atlanta", "US - New York"]
    assert protocol.default_answer(qclass.OFFICE, "US - Atlanta", q, opts, M)[0] is False


def test_the_shells_photo_box_checks_are_valid_code_and_see_an_image_only_box():
    """(2026-12-24, Mirantis) the page-world fallback of the file-box check was a syntax error (one
    backslash inside a template string), so a profile image box took the resume."""
    import subprocess
    js = r"""
global.window = {};
const fs = require("fs");
const mk = (acc, aria) => ({ getAttribute: (k) => k === "accept" ? acc : (k === "aria-label" ? aria : null), name: "", id: "", title: "" });
for (const [file, name] of [["shell-electron/main.js", "NOT_DOC_BOX_JS"], ["shell-electron/agent.js", "NOT_RESUME_JS"]]) {
  const m = fs.readFileSync(file, "utf8").match(new RegExp("const " + name + " = (`[\\s\\S]*?`);"));
  const f = new Function("return " + eval(m[1]))();
  if (f.call(mk(".bmp,.gif,.jfif,.jpeg,.jpg,.png,.tif,.tiff,.webp", "Upload profile image")) !== "photo") throw new Error(name + " photo");
  if (f.call(mk(".pdf,.doc,.docx", "Resume")) !== "") throw new Error(name + " resume");
}
console.log("ok");
"""
    out = subprocess.run(["node", "-e", js], cwd=ROOT, capture_output=True, text=True)
    assert out.returncode == 0 and "ok" in out.stdout, out.stderr
