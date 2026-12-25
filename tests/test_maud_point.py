"""(2026-12-25, the owner) Maud shows where: asked WHERE something is or HOW to do something, Maud's
answer names the control its steps end on, any control in the app (orb.help.POINTS, generated from
the app's own markup: orb/controls.generated.json; tests/test_maud_controls.py), and the app opens its
page and points at it with the first-run tour's blue pointer and ring (ui/static/maud_point.js, the
same ids). A plain "take me to the Tracker" opens the page with no pointer.

  * The model's "point" is never trusted: an id from POINTS, or words matched in our own code against
    a visible control's label (never a selector), never with a hand-off; the engine (_maud_go) gives
    the page {nav, point}, the nav taken from the id, never from the model.
  * The page (tests/js/test_maud_point.js): a control not on screen gets no pointer, and the pointer
    goes on the control's press (which goes through), a press elsewhere, Esc, another page or 10 s.
  * Website Maud shares the prompt and must never point: visitors have no app.

FakeLLM only; every job and person here is made up.
"""
from __future__ import annotations

import importlib.util
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

import ui.app as app
from llm.base import FakeLLM
from orb import help as H

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
PROMPT = (ROOT / "orb" / "help_prompt.md").read_text(encoding="utf-8")
POINT_JS = (ROOT / "ui" / "static" / "maud_point.js").read_text(encoding="utf-8")


def _fn(src, name):
    m = re.search(r"(?:async\s+)?function\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src)
    assert m, name
    i, depth = m.end(), 1
    while depth:
        depth += {"{": 1, "}": -1}.get(src[i], 0)
        i += 1
    return src[m.start():i]


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_pointer_node_and_page_suite():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_maud_point.js")], capture_output=True,
                         text=True, timeout=300)
    summary = (out.stdout.strip().splitlines() or [""])[-1]
    assert out.returncode == 0, out.stdout[-4000:] + out.stderr[-2000:]
    assert summary.endswith(", 0 failed") and not summary.startswith("0 passed"), summary


# ----------------------------------------------------------------------------- the list

def test_the_list_is_every_control_and_the_hand_made_ones():
    gen = json.loads((ROOT / "orb" / "controls.generated.json").read_text(encoding="utf-8"))["controls"]
    assert set(H.POINTS) == {c["id"] for c in gen} and len(H.POINTS) > 200
    # the hand-made ones (lists, cards, a job's own button) are in it
    assert {"home_paste", "home_start", "jobs_sponsorship", "jobs_search", "jobs_tailor", "resumes_new",
            "resumes_download", "tracker_add", "interview_start", "interview_choice", "projects_ideas",
            "projects_github", "settings_plan", "settings_autofill", "browser_autofill", "jobs_first",
            "resumes_open", "tracker_card", "tracker_status", "settings_signout"} <= set(H.POINTS)
    pages = {"dashboard", "jobs", "cvs", "tracker", "prep", "projects", "profile", "menu", "settings", ""}
    assert set(H.POINTS.values()) <= pages
    assert H.POINTS["settings_autofill"] == "settings" and H.POINTS["menuSettings"] == "menu"
    # the page's hand-made list is the same, id for id (the node suite checks the generated ones)
    for pid in re.findall(r"\n    ([a-z_]+): \{ page: ", POINT_JS):
        assert pid in H.POINTS, pid


def test_the_prompt_offers_the_list_and_screen_labels():
    sp = H.system_prompt()
    sec = sp.split("\nSHOWING WHERE IT IS\n", 1)[1].split("\nSTAY ON SPONSORJOBS\n", 1)[0]
    # every id the rules name is a real one, and the map lists every control by its id
    named = set(re.findall(r"\b([a-z]+_[a-z]+|[a-z]+[A-Z][A-Za-z]+|[a-z]+(?:-[a-z]+)+)\b(?:;|\))", sec))
    assert named and named <= set(H.POINTS), named - set(H.POINTS)
    ctl = sp.split("CONTROLS MAUD CAN POINT AT", 1)[1].split("\nHOW TO", 1)[0]
    for pid in H.POINTS:
        assert re.search(r"(?:^|[ \]])" + re.escape(pid) + r'(?:="|: )', ctl, re.M), pid
    assert '"point": null}' in sp and '- "point": null, or for a where or how question the control' in sp
    flat = " ".join(sec.split())
    assert 'ALWAYS also set "point" to the control the steps end on' in flat
    assert "its exact label as SCREEN writes it" in flat
    # a plain "open it" has no point; a how or where question has the steps and the point
    assert 'A plain request to open a page ("take me to the Tracker") is an action with no point' in " ".join(sec.split())
    assert "Never say you are pointing at something" in " ".join(sec.split())
    assert not re.search("[\u2013\u2014]", sec)


# ----------------------------------------------------------------------------- the answer

def test_the_answer_reads_a_point_and_never_trusts_it():
    base = {"message": "Click Sponsorship at the top of Jobs.", "escalate": False, "escalate_reason": None,
            "sources": [], "language": "en", "action": None}
    assert H.parse_answer(json.dumps({**base, "point": "jobs_sponsorship"}))["point"] == "jobs_sponsorship"
    assert H.parse_answer(json.dumps({**base, "point": "JOBS_SPONSORSHIP "}))["point"] == "jobs_sponsorship"
    for bad in ("#jfVisaSummary", "button.btn", "", None, 3, ["jobs_search"], "home_paste; drop",
                "[data-x=1]", ".cv-row", "made_up_id", "x" * 70, "123"):
        assert H.parse_answer(json.dumps({**base, "point": bad}))["point"] is None, bad
    # words that may be a control's label are kept, for the engine to match against SCREEN and the list
    assert H.parse_answer(json.dumps({**base, "point": "View posting"}))["point"] == "View posting"
    assert H.parse_answer(json.dumps(base))["point"] is None
    # never with a hand-off
    assert H.parse_answer(json.dumps({**base, "escalate": True, "escalate_reason": "bug", "point": "home_start"}))["point"] is None
    # a reply whose JSON does not parse (quotes left in "message") keeps its point
    raw = '{"message": "Click "Sponsorship" on Jobs.", "escalate": false, "escalate_reason": null, "sources": [], "point": "jobs_sponsorship"}'
    assert H.parse_answer(raw)["point"] == "jobs_sponsorship"
    assert H.parse_answer("just words")["point"] is None


def test_the_engine_gives_the_page_its_nav_from_the_id_never_the_model():
    go = app._maud_go
    assert go(None, None, "jobs_sponsorship") == {"nav": "jobs", "point": "jobs_sponsorship"}
    assert go(None, None, "resumes_download") == {"nav": "cvs", "point": "resumes_download"}
    assert go(None, None, "settings_autofill") == {"nav": "settings", "point": "settings_autofill"}
    assert go(None, None, "settings_plan") == {"nav": "menu", "point": "settings_plan"}
    assert go(None, None, "browser_autofill") == {"point": "browser_autofill"}      # stays where it is
    # a page action and a point: the point's own page (the model cannot send it elsewhere)
    assert go("open_tracker", None, "jobs_search") == {"nav": "jobs", "point": "jobs_search"}
    # an unknown id: no point at all
    assert go(None, None, "#homeGo") is None and go(None, None, "nope") is None
    assert go("open_tracker", None, "nope") == {"nav": "tracker"}
    assert go("open_tracker", None, None) == {"nav": "tracker"}
    # an interview the person asked to start wins over a point
    assert go("interview_recorded", None, "interview_choice")["do"] == "practice"
    assert go("interview_recorded", None, "interview_choice", asked="start a recorded interview")["do"] == "practice"


@pytest.fixture()
def eng(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.delenv("TAILOR_BROKER_URL", raising=False)
    monkeypatch.setattr(app, "_orb_quiet", lambda now: False)
    monkeypatch.setattr(app, "_orb_candidates", lambda now: [])
    monkeypatch.setattr(app, "_feed_base_url", lambda: "")
    app._SESSION.pop("s", None)
    fake = FakeLLM()
    monkeypatch.setattr(app, "_make_llm", lambda: fake)
    monkeypatch.setattr(app, "_access_state", lambda force=False: {"access": "trial", "trial": {"state": "active"}})
    c = app.app.test_client()
    yield c
    app._SESSION.pop("s", None)


def test_where_and_how_questions_point_and_open_it_does_not(eng):
    for q, want in (("Where is the filter for H-1B sponsorship?", {"nav": "jobs", "point": "jobs_sponsorship"}),
                    ("How do I download my resume as a PDF?", {"nav": "cvs", "point": "resumes_download"}),
                    ("Where do I start a practice interview?", {"nav": "prep", "point": "interview_choice"}),
                    ("Where is Autofill setup?", {"nav": "settings", "point": "settings_autofill"})):
        d = eng.post("/api/agent/ask", json={"text": q, "orb": True, "page": "dashboard"}).get_json()
        assert d["mode"] == "help" and d["go"] == want, (q, d.get("go"))
        h = eng.post("/api/help/ask", json={"question": q}).get_json()
        assert h["go"] == want and h["point"] == want["point"], q
    d = eng.post("/api/agent/ask", json={"text": "Take me to the Tracker", "orb": True}).get_json()
    assert d["mode"] == "help" and d["go"] == {"nav": "tracker"}


def test_the_orbs_own_sponsor_steps_point_too_but_only_for_where_and_how(eng):
    """"Where do I filter for H-1B jobs?" is one of the Orb's own questions (no AI): the same steps
    and button as before, and now Jobs opens with the pointer on its Sponsorship filter."""
    d = eng.post("/api/agent/ask", json={"text": "Where do I filter for H-1B jobs?", "orb": True}).get_json()
    assert d["mode"] == "local" and d["intent"]["intent"] == "orb_sponsors"
    assert d["go"] == {"nav": "jobs", "point": "jobs_sponsorship"} and d["orb_items"]
    d = eng.post("/api/agent/ask", json={"text": "how do I find STEM OPT jobs?", "orb": True}).get_json()
    assert d["intent"]["intent"] == "orb_stemopt" and d["go"]["point"] == "jobs_sponsorship"
    # a find request is not a where or how question: its button, no pointer
    d = eng.post("/api/agent/ask", json={"text": "show me jobs that sponsor H-1B", "orb": True}).get_json()
    assert d["intent"]["intent"] == "orb_sponsors" and "go" not in d
    # and "where do I start a practice interview?" goes to the help answers, which point at the choice
    d = eng.post("/api/agent/ask", json={"text": "Where do I start a practice interview?", "orb": True}).get_json()
    assert d["mode"] == "help" and d["go"] == {"nav": "prep", "point": "interview_choice"}


@pytest.mark.parametrize("text,want", [("Where do I filter for H-1B jobs?", True), ("how do I add a job by hand?", True),
                                       ("Maud, where is Autofill setup", True), ("take me to the Tracker", False),
                                       ("open jobs", False), ("what is a sponsor record?", False), ("", False)])
def test_a_where_or_how_question_is_told_from_the_rest(text, want):
    assert H.asks_where(text) is want


# ----------------------------------------------------------------------------- the page

def test_the_page_points_through_its_own_navigation():
    assert "maud_point.js" in INDEX and INDEX.index("maud_point.js") < INDEX.index("filename='app.js'")
    assert INDEX.index("maud_controls.generated.js") < INDEX.index("maud_point.js")
    og = _fn(APP, "orbGo")
    assert og.index("if (act.point || act.point_label) { await maudPointGo(act); return; }") < og.index("if (act.nav) { navTo(act.nav); return; }")
    pg = _fn(APP, "maudPointGo")
    # its page first, then the control; when it is not shown, the one to press first (via)
    assert "await maudOpenPage(M.pageOf(id))" in pg and "id = M.viaOf(id)" in pg and "maudPointAt(null, String(act.point_label))" in pg
    op = _fn(APP, "maudOpenPage")
    assert "openAcctMenu()" in op and "await openSettings()" in op and '.set-tab[data-set="${pane}"]' in op
    assert "navTo(page)" in op and "openMemory({})" in op
    # nothing is ever pressed for the person but a Settings section's own tab
    assert op.count(".click()") == 1 and "tab.click()" in op
    assert ".click()" not in pg and ".click()" not in _fn(APP, "maudPointAt")
    pa = _fn(APP, "maudPointAt")
    # one pointer at a time: never over the tour or a fill; asked again while the page draws; scrolled into view
    assert "ORB.tour || orbFillingNow()" in pa and "M.find(id, document, ok)" in pa and "scrollIntoView" in pa
    assert "M.findLabel(label, document, window)" in pa
    assert "M.labelFor(real, n, OT)" in pa
    mp = _fn(APP, "maudPt")
    # the tour's own pointer and ring, the pointer kept until this one's rules take it away
    assert "ringOn(n)" in mp and "P().at(n, label" in mp and "stay: true" in mp and "ringOff(n)" in mp
    # another page: it goes
    assert "if (window.__sjMaudPt) window.__sjMaudPt.page(name);" in _fn(APP, "showView")



def test_the_pointer_never_lands_under_maud_s_own_chat():
    # the shell tells the app page where Maud's view sits, in its CSS pixels, and again after a reload
    ov = (ROOT / "shell-electron" / "orb_view.js").read_text(encoding="utf-8")
    assert 'kind: "view", x: vi.x, y: vi.y, w: vi.w, h: vi.h' in ov and "tellApp(ready ? vi : null)" in ov
    assert 'view.setVisible(false); tellApp(null)' in ov and '"did-finish-load", () => { appKey = ""; }' in ov
    assert 'd.kind === "view"' in APP and "ORB.cover =" in APP
    pa = _fn(APP, "maudPointAt")
    # covered: scrolled clear, or the next of its kind, or no pointer; Maud and the chat never move
    assert "await M.settle(n)" in pa and pa.index("await M.settle(n)") < pa.index("const box = maudCover()")
    assert "M.under(n, box, maudWide(n), id ? maudPart(id) : false)" in pa and "M.clearOf(el, box, maudWide(el)" in pa and 'skip("under the chat")' in pa
    mp = _fn(APP, "maudPt")
    assert "avoid })" in mp and "covered: (n, id)" in mp
    assert 'document.querySelector(".sidebar")' in mp, "the label keeps off the left bar too"
    assert "setBounds" not in pa and "orbMove" not in pa


def test_left_bar_steps_use_the_label_the_left_bar_shows():
    # Kofi's left bar is the narrow one: "Home" and "Interview", not "Dashboard" and "Interview prep"
    index = INDEX
    wide = dict(re.findall(r'data-rail="([^"]+)">([^<]+)<', index))
    assert wide.get("Interview") == "Interview prep" and wide.get("Home") == "Dashboard"
    bad = [w for r, w in wide.items() if r != w]
    for p in sorted((ROOT / "orb" / "kb").glob("*.md")):
        text = p.read_text(encoding="utf-8")
        for w in bad:
            assert f"Click {w} in the left bar" not in text, f"{p.name}: says {w!r}, the left bar shows the short name"
    kb = (ROOT / "orb" / "kb" / "practice-interview-overview.md").read_text(encoding="utf-8")
    assert "Click Interview in the left bar." in kb
    assert "use THE APP MAP's label" in (ROOT / "orb" / "help_prompt.md").read_text(encoding="utf-8")

def test_nothing_new_in_the_chat_and_no_new_pointer_style():
    # no chips or buttons: the go runs from the answer as before (agentReply)
    assert "setTimeout(() => orbGo(r.go), 0)" in _fn(APP, "agentReply")
    # the pointer and ring are the tour's: no new pointer CSS, only the Download icon kept visible
    css = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
    assert css.count("is-maud-pointed") == 1 and ".cv-row.is-maud-pointed .cv-actions" in css
    assert "createElement" not in POINT_JS and "style." not in POINT_JS
    assert "preventDefault" not in POINT_JS and "stopPropagation" not in POINT_JS


# ----------------------------------------------------------------------------- the website

def test_website_maud_never_points():
    spec = importlib.util.spec_from_file_location("build_site_kb", ROOT / "scripts" / "build_site_kb.py")
    b = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(b)
    assert 'leave out "action" and "point"' in b.WEBSITE
    assert "cannot open or point at anything for the visitor" in b.WEBSITE
    gen = (ROOT / "worker" / "src" / "site_kb.generated.ts").read_text(encoding="utf-8")
    assert gen == b.render(), "run python3 scripts/build_site_kb.py"


def test_on_a_plan_maud_names_only_manage_plan():
    prompt = (ROOT / "orb" / "help_prompt.md").read_text(encoding="utf-8")
    assert 'PERSON CONTEXT "On a paid plan": the account menu shows "Manage plan", never "Upgrade plan"' in prompt
    assert 'Do not mention "Upgrade plan".' in prompt
    assert H.person_context({"access": "paid"}).startswith("On a paid plan.")
