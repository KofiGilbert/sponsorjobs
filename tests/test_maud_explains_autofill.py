"""Maud explains Autofill (2026-12-17, the owner: Autofill is Maud's own skill, it asks less the more
it is used, and every field Maud leaves comes with a short reason; Google PAIR "set the right
expectations", Microsoft HAX guidelines 1, 2 and 11).

* the reason classes (autoapply/left_reason.py), the plan route's ``reasons`` map, and the words
  each class shows in Maud's needs list (app.js REASON_WORDS), with no line for no class;
* the three learning lines, each at its moment and never twice (orb/rules.py autofill_moment and
  /api/orb/autofill-moment): the first result ever, the first saved answer, and a page that
  needed at least 2 fewer answers than the first one, at most once a week;
* the result lines in Maud's voice in all 5 languages, no dashes; the help article ships.
"""
from __future__ import annotations

import importlib
import json
import re
import shutil
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from autoapply import left_reason
from orb import rules

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
LANGS = ("en", "de", "es", "fr", "pt")
DASH = re.compile("[–—]")
REASON_KEYS = ("fill.reason.code", "fill.reason.captcha", "fill.reason.file", "fill.reason.fileRefused",
               "fill.reason.perJob", "fill.reason.new", "fill.reason.notListed", "fill.reason.eeoAsk")
LEARN_KEYS = ("fill.learn.intro", "fill.learn.saved", "fill.learn.fewer", "fill.learn.none")
VOICE_KEYS = ("fill.doneAll", "fill.doneAllGo", "fill.doneNone", "fill.doneSome", "fill.doneSomeOne",
              "fill.allFilled", "fill.allDoneGo", "fill.pageAll", "fill.yourTurn", "trail.headDone")


class Lib:
    """An answer library with a few saved questions."""
    def __init__(self, saved=()):
        self.saved = {s.lower() for s in saved}

    def lookup(self, q):
        return {"answer": "Yes"} if str(q).lower() in self.saved else None


# ---- 1. the reason classes ------------------------------------------------------------------------

@pytest.mark.parametrize("label, kind, options, kw, want", [
    ("Resume", "file", [], {}, "file"),
    ("SMS code sent to your phone", "text", [], {}, "code"),
    ("Verification code", "text", [], {}, "code"),
    ("Digit 2 of 6", "text", [], {}, "code"),
    ("Please complete the captcha", "text", [], {}, "captcha"),
    ("What is your gender?", "select", ["Male", "Female"], {}, "eeo_ask"),
    ("Please select one", "select", ["I am a protected veteran", "I am not a veteran"], {}, "eeo_ask"),
    ("What is your gender?", "select", ["Male", "Female"], {"eeo_decline": True}, ""),
    ("Why do you want to work at Acme?", "textarea", [], {"company": "Acme"}, "per_job"),
    ("Cover letter", "textarea", [], {}, "per_job"),
    ("Do you hold a forklift license?", "select", ["Yes", "No"], {"library": Lib()}, "new"),
    ("Do you hold a forklift license?", "select", ["Yes", "No"], {"library": Lib(["Do you hold a forklift license?"])}, ""),
    ("Do you hold a forklift license?", "select", ["Yes", "No"], {"library": None}, ""),
    ("Password", "password", [], {"library": Lib()}, ""),
    ("Social security number", "text", [], {"library": Lib()}, ""),
    ("Have you worked at Acme before?", "radio", ["Yes", "No"], {"company": "Acme", "library": Lib()}, ""),
    ("Email", "email", [], {"library": Lib()}, ""),
])
def test_reason_classes(label, kind, options, kw, want):
    assert left_reason.classify(label, kind, options, **kw) == want


def test_every_class_has_words_and_the_page_knows_them():
    core = (ROOT / "extension" / "autofill_core.js").read_text(encoding="utf-8")
    m = re.search(r"const REASONS = \[([^\]]*)\]", core)
    page = re.findall(r'"([a-z_]+)"', m.group(1))
    assert sorted(page) == sorted(left_reason.REASONS)
    for code in left_reason.REASONS:
        assert re.search(r"\n    " + code + r": \[\"fill\.reason\.", APP), code
    # the page's own classes: a code box, a captcha, a refused upload, an answer not on their list
    assert "if (codeBox(el) || splitCodeBox(el)) return \"code\";" in core
    assert "CAPTCHA_SEL" in core and "return \"not_listed\";" in core
    # verifyAndMark: one beside each item, and every item (2026-12-24: no cap hides a box)
    assert "items: items.slice(0, 20)" not in core and re.search(r"needs: items\.length, filled: v\.filled, total: v\.total, items, reasons,", core)
    guided = (ROOT / "shell-electron" / "guided.js").read_text(encoding="utf-8")
    assert "plan.reasons" in guided and '"file_refused"' in guided and 'reason: "not_listed"' in guided
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert "guide.reasons = gate.reasons" in main and "guide.reason = String(g.reason)" in main


def _node(code: str):
    return json.loads(subprocess.run(["node", "-e", code], capture_output=True, text=True, check=True).stdout)


def _bar_src() -> str:
    i = APP.index("  function guideLine(r) {")
    j = APP.index("  let GUIDE_MSG = null;", i)
    return "const T = (k, f) => f; const FILL_CTX = { company: 'Acme' };\n" + APP[i:j]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_reason_words_and_no_invented_reason():
    out = _node(_bar_src() + """
const codes = ["code", "captcha", "file", "file_refused", "per_job", "new", "not_listed", "eeo_ask", "", "other"];
console.log(JSON.stringify({
  words: codes.map(reasonWords),
  lines: [needsLineFor(1, "Do you hold a forklift license?", 0, { reason: "new" }),
          needsLineFor(1, "Resume", 0, { reason: "file" }),
          needsLineFor(1, "SMS code", 0, { reason: "code" }),
          needsLineFor(1, "State", 0, { reason: "not_listed", why: "Illinois isn't on their list: pick the closest", why_code: "list" }),
          needsLineFor(1, "State", 0, { reason: "new", why: "I couldn't pick Illinois. Pick it here", why_code: "wrong", suggest: "Illinois" }),
          needsLineFor(1, "Email", 0, { reason: "new", site_error: "Invalid email" }),
          needsLineFor(1, "Email", 0, {})],
}));""")
    assert out["words"] == [
        "Only you get this code.", "Sites want a person for this one.", "Pick the file here.",
        "Pick the file here; this site won't take my upload.", "This one is about this job, so it's yours to write.",
        "First time I've seen this. Answer it once and I'll remember.",
        "Your answer isn't in their list. Pick the closest, or Other.", "You asked me to leave these to you.", "", ""]
    assert out["lines"] == [
        "Do you hold a forklift license? First time I've seen this. Answer it once and I'll remember.",
        "Resume: pick the file here.",
        "SMS code: only you get this code.",                      # its own name, never "messages from the recruiter?"
        "State: your answer isn't in their list. Pick the closest, or Other.",
        "State: I couldn't pick Illinois. Pick it here.",         # the answer meant stays first
        "Email: the site says “Invalid email.” Fix it here, then carry on.",   # the site's words first
        "Email: I don't have an answer for this. Fill it in here."]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_result_in_mauds_voice_names_each_field_with_why():
    out = _node(_bar_src() + """
const g = { where: "needs", needs: 4, label: "SMS code", reason: "code", verified: 14,
            items: ["Do you hold a forklift license?", "SMS code", "Why do you want to work at Acme?", "Resume", "Resume"],
            reasons: ["new", "code", "per_job", "file_refused", "file_refused"] };
console.log(JSON.stringify({ head: doneSomeLine(14, 4), items: needsItems(g),
  none: needsItems({ items: ["Phone"], reasons: [""] }),
  all: guideLine({ filled: 3, guide: { where: "submit", needs: 0, verified: 3 } }),
  go: guideLine({ filled: 3, guide: { where: "none", needs: 0, verified: 3 } }),
  nothing: guideLine({ filled: 0, guide: { where: "none", needs: 0, verified: 0 } }) }));""")
    assert out["head"] == "I filled 14 of 18. These 4 are yours:"
    # the pointer's field first, each named once, each with its reason
    assert out["items"] == [
        {"name": "SMS code", "why": "Only you get this code."},
        {"name": "Do you hold a forklift license?", "why": "First time I've seen this. Answer it once and I'll remember."},
        {"name": "Why do you want to work at Acme?", "why": "This one is about this job, so it's yours to write."},
        {"name": "Resume", "why": "Pick the file here; this site won't take my upload."}]
    assert out["none"] == [{"name": "Phone", "why": ""}]              # no class: no reason line
    assert out["all"] == "I filled it all. Check it, then submit on the site."
    assert out["go"] == "I filled it all. Check it, then continue on the site."
    assert out["nothing"] == "I found nothing new to fill here."


def test_the_bubble_draws_the_list_and_the_learning_line():
    say = APP[APP.index("  function sayNow(msg) {"):]
    say = say[:say.index("\n  }\n")]
    assert 'note.className = "bb-learn"' in say and 'ul.className = "bb-needs"' in say
    assert 'q.className = "bb-need-q"' in say and 'w.className = "bb-need-why"' in say
    g = APP[APP.index("  function guideSay(r) {"):APP.index("  async function pkgFill(here) {")]
    assert "items.length >= 2 ? items : null" in g and "needs: listed, note: learnNote" in g
    assert 'afMoment({ event: "end", left: needs })' in g
    assert 'afMoment({ event: "learned", learned: Number(d.learned) })' in g
    css = (ROOT / "ui" / "static" / "orb.css").read_text(encoding="utf-8")
    assert ".orb-bubble .bb-fill .bb-needs" in css and ".orb-bubble .bb-fill .bb-learn" in css
    # the Orb reads "These 3 are yours:" as the person being asked
    core = (ROOT / "ui" / "static" / "orb_core.js").read_text(encoding="utf-8")
    assert "(is|are) yours" in core


# ---- 2. the learning lines ------------------------------------------------------------------------

NOW = datetime(2026, 12, 17, 10, 0)


def test_the_first_result_ever_says_the_intro_once_and_keeps_its_count():
    say, st = rules.autofill_moment({}, "end", left=7, now=NOW)
    assert say == {"intro": True} and st["first_left"] == 7 and st["intro_at"]
    say2, st2 = rules.autofill_moment(st, "end", left=7, now=NOW + timedelta(minutes=5))
    assert say2 == {} and st2 == st                                    # never twice


def test_the_first_saved_answer_is_said_once():
    say, st = rules.autofill_moment({}, "learned", learned=0, now=NOW)
    assert say == {} and "learned_at" not in st                       # nothing saved: nothing said
    say, st = rules.autofill_moment(st, "learned", learned=2, now=NOW)
    assert say == {"learned": True} and st["learned_at"]
    say, st = rules.autofill_moment(st, "learned", learned=1, now=NOW + timedelta(days=30))
    assert say == {}
    assert rules.autofill_moment({}, "learned", learned="many", now=NOW)[0] == {}


@pytest.mark.parametrize("n, says", [(5, True), (0, True), (6, False), (7, False), (9, False)])
def test_improvement_needs_at_least_two_fewer(n, says):
    _, st = rules.autofill_moment({}, "end", left=7, now=NOW)
    say, _ = rules.autofill_moment(st, "end", left=n, now=NOW + timedelta(days=1))
    assert (say == {"improved": {"n": n, "m": 7}}) is says


def test_improvement_at_most_once_a_week():
    _, st = rules.autofill_moment({}, "end", left=8, now=NOW)
    say, st = rules.autofill_moment(st, "end", left=3, now=NOW + timedelta(days=1))
    assert say == {"improved": {"n": 3, "m": 8}}
    say, st = rules.autofill_moment(st, "end", left=2, now=NOW + timedelta(days=6))
    assert say == {}
    say, st = rules.autofill_moment(st, "end", left=2, now=NOW + timedelta(days=8, hours=1))
    assert say == {"improved": {"n": 2, "m": 8}}


def test_a_first_run_with_no_count_takes_the_next_one():
    say, st = rules.autofill_moment({}, "end", left=None, now=NOW)
    assert say == {"intro": True} and st.get("first_left") is None
    say, st = rules.autofill_moment(st, "end", left=6, now=NOW)
    assert say == {} and st["first_left"] == 6


@pytest.fixture()
def client(tmp_path, monkeypatch):
    import ui.app as app
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    return app.app.test_client()


def test_the_route_stores_each_line_so_it_never_repeats(client):
    post = lambda body: client.post("/api/orb/autofill-moment", json=body).get_json()
    assert post({"event": "end", "left": 6}) == {"ok": True, "say": {"intro": True}}
    assert post({"event": "end", "left": 6}) == {"ok": True, "say": {}}
    assert post({"event": "learned", "learned": 1}) == {"ok": True, "say": {"learned": True}}
    assert post({"event": "learned", "learned": 3}) == {"ok": True, "say": {}}
    assert post({"event": "end", "left": 2}) == {"ok": True, "say": {"improved": {"n": 2, "m": 6}}}
    assert post({"event": "end", "left": 1}) == {"ok": True, "say": {}}                 # this week: said already
    assert post({"event": "nonsense"}) == {"ok": True, "say": {}}


def test_the_shell_tells_the_app_only_when_something_was_saved():
    la = (ROOT / "shell-electron" / "learn_answers.js").read_text(encoding="utf-8")
    assert "Number(r.learned) > 0 && typeof deps.onLearned === \"function\"" in la
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert 'win.webContents.send("assist:learned", { learned: Number(r.learned) || 0 })' in main
    pre = (ROOT / "shell-electron" / "preload.js").read_text(encoding="utf-8")
    assert 'onLearned: (cb) => ipcRenderer.on("assist:learned"' in pre


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_learner_hands_the_saved_count_on():
    code = """
const L = require(process.argv[1]);
const heard = [];
const posts = [{ ok: true, learned: 0 }, { ok: true, learned: 2 }];
const l = L.create({ post: async () => posts.shift(), said: (m) => m.startsWith('K') ? m.slice(1) : null,
                     recordId: () => 7, onLearned: (r) => heard.push(r.learned) });
const wc = { id: 1, getURL: () => 'https://jobs.example.com/apply' };
(async () => {
  l.onConsole(wc, 'K' + JSON.stringify({ commit: true, items: [{ question: 'Shift?', value: 'Night' }] }));
  await new Promise((r) => setTimeout(r, 20));
  l.onConsole(wc, 'K' + JSON.stringify({ commit: true, items: [{ question: 'Forklift?', value: 'Yes' }] }));
  await new Promise((r) => setTimeout(r, 20));
  console.log(JSON.stringify(heard));
})();"""
    out = subprocess.run(["node", "-e", code, str(ROOT / "shell-electron" / "learn_answers.js")],
                         capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == [2]


# ---- 3. the words, in every language --------------------------------------------------------------

def _locale(lang):
    return json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("lang", LANGS)
def test_every_line_in_every_language(lang):
    d = _locale(lang)
    for k in REASON_KEYS + LEARN_KEYS + VOICE_KEYS:
        assert d.get(k), (lang, k)
        assert not DASH.search(d[k]), (lang, k, d[k])
        assert "✨" not in d[k]
    en = _locale("en")
    for k in REASON_KEYS + LEARN_KEYS + VOICE_KEYS:      # the same blanks as English
        assert set(re.findall(r"\{\w\}", d[k])) == set(re.findall(r"\{\w\}", en[k])), (lang, k)
    # short enough for Maud's bubble: a reason is one line, a learning line two at most
    for k in REASON_KEYS:
        assert len(d[k]) <= 80, (lang, k)
    for k in LEARN_KEYS:
        assert len(d[k]) <= 160, (lang, k)


def test_english_is_mauds_own_voice_and_says_resume():
    en = _locale("en")
    assert en["fill.doneAll"] == "I filled it all. Check it, then submit on the site."
    assert en["fill.doneSome"] == "I filled {f} of {t}. These {n} are yours:"
    assert en["fill.learn.intro"] == ("I fill this form for you. Anything I don't know yet, I ask you once and "
                                      "remember it, so every form gets quicker.")
    assert en["fill.learn.saved"] == "Got it. I'll fill that in for you on every form from now on."
    assert en["fill.learn.fewer"] == "This form needed {n} answers from you. Your first one needed {m}."
    for k in REASON_KEYS + LEARN_KEYS + VOICE_KEYS:
        assert not re.search(r"\bCVs?\b", en[k]) and "Autofill does" not in en[k]


# ---- 4. Maud's help article -----------------------------------------------------------------------

def test_the_help_article_is_there_and_ships():
    art = ROOT / "orb" / "kb" / "autofill-why-maud-asks.md"
    text = art.read_text(encoding="utf-8")
    assert text.startswith("---\nid: autofill-why-maud-asks\ntitle: Why does Maud ask me some questions?\n")
    assert not DASH.search(text)
    body = text.split("---", 2)[2]
    for words in ("Only you get this code", "Sites want a person", "Pick the file here", "about this job",
                  "First time I've seen this", "isn't in their list", "leave these to you", "fewer questions"):
        assert words in body, words
    assert not re.search(r"\b(she|her)\b", body, re.I)           # Maud by name, never a pronoun
    how = (ROOT / "orb" / "kb" / "autofill-how-it-works.md").read_text(encoding="utf-8")
    assert "Maud fills" in how and "Autofill does" not in how
    spec = (ROOT / "packaging" / "tailor.spec").read_text(encoding="utf-8")
    assert '(str(ROOT / "orb" / "kb"), "orb/kb")' in spec
    from orb import help as H
    H.articles.cache_clear()
    assert "autofill-why-maud-asks" in {a["id"] for a in H.articles()}


@pytest.fixture()
def planner(tmp_path, monkeypatch):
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
    rid = recs.add("Engineer", "Acme", 70, "", data={"jd_text": "We need Python."})
    recs.close()
    yield A.app.test_client(), rid
    importlib.reload(A)


def test_the_plan_route_sends_why_each_unanswered_field_is_the_persons(planner):
    c, rid = planner
    d = c.post("/api/autoapply/plan", json={
        "url": "https://boards.greenhouse.io/acme/jobs/1", "record_id": rid, "fields": [
            {"ref": "f1", "label": "First name", "type": "text"},
            {"ref": "f2", "label": "What is your gender?", "type": "select", "options": ["Male", "Female"], "required": True},
            {"ref": "f3", "label": "Portfolio", "type": "file", "required": True},
            {"ref": "f4", "label": "Do you hold a forklift license?", "type": "select", "options": ["Yes", "No"], "required": True},
            {"ref": "f5", "label": "Why do you want to work at Acme?", "type": "textarea", "required": True},
        ]}).get_json()
    answered = {o["ref"] for o in d.get("ops") or []}
    assert "f1" in answered and "f1" not in d["reasons"]
    assert d["reasons"]["f2"] == "eeo_ask"
    # a file box the plan does not take up gets its class on the page itself (autofill_core needReason)
    assert d["reasons"].get("f3", "file") == "file"
    assert d["reasons"]["f4"] == "new" and d["reasons"]["f5"] == "per_job"
    assert not (set(d["reasons"]) & answered)


def test_a_code_sent_by_text_is_never_filled_with_the_phone_number(planner):
    # (2026-12-17, the live check) "SMS code sent to your phone" got the phone number from the contact rules
    c, rid = planner
    d = c.post("/api/autoapply/plan", json={
        "url": "https://careers.northwind.example/jobs/1/apply", "record_id": rid, "fields": [
            {"ref": "f1", "label": "Phone", "type": "tel", "required": True},
            {"ref": "f2", "label": "SMS code sent to your phone", "type": "text", "required": True},
            {"ref": "f3", "label": "Enter the code we sent to your email", "type": "text", "required": True},
        ]}).get_json()
    answered = {o["ref"] for o in d.get("ops") or []}
    assert "f2" not in answered and "f3" not in answered
    assert d["reasons"]["f2"] == "code" and d["reasons"]["f3"] == "code"
    assert {x["ref"] for x in d["left"]} >= {"f2", "f3"}


def _playwright_dir():
    import os
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"), ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return Path(c)
    return None


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None, reason="needs node + playwright")
def test_the_page_keeps_a_reason_beside_each_field_it_leaves():
    import os
    env = dict(os.environ, SJ_PLAYWRIGHT_DIR=str(_playwright_dir()))
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_maud_reasons.js")], capture_output=True, text=True,
                         timeout=180, env=env)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]
