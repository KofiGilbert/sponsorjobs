"""(2026-12-25, the owner: "no limit to what she can point at") Every control in the app, generated.

scripts/build_app_map.py reads ui/templates/index.html and writes the list of every button, link, tab,
filter, box, menu item and Settings row Maud can point at (orb/controls.generated.json for the
engine, ui/static/maud_controls.generated.js for the page, the CONTROLS section of
orb/app_map.generated.md for the prompt), each with a stable id (its own id, a data-maud, or a unique
data-* value), its exact label, its page and what to press first when it is hidden.

  * Coverage: a new interactive element with no id or no words fails the build (and this test) until
    it gets one, or is listed in EXCLUDE with the reason.
  * The engine matches the model's words against SCREEN and the list (never a selector), and when an
    answer's steps end on a control but it set no point, the control its last step names is pointed at.

FakeLLM only; every job and person here is made up.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

import ui.app as app
from orb import help as H

ROOT = Path(__file__).resolve().parents[1]
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")


def _build():
    spec = importlib.util.spec_from_file_location("build_app_map", ROOT / "scripts" / "build_app_map.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


B = _build()


def test_the_generated_lists_are_up_to_date():
    items = B.controls()[0]
    assert (ROOT / "orb" / "controls.generated.json").read_text(encoding="utf-8") == B.render_controls_json(items), \
        "run python3 scripts/build_app_map.py"
    assert (ROOT / "ui" / "static" / "maud_controls.generated.js").read_text(encoding="utf-8") == B.render_controls_js(items), \
        "run python3 scripts/build_app_map.py"


def test_the_list_holds_the_controls_people_ask_about():
    got = {c["id"]: c for c in B.controls()[0]}
    want = {"jfSaved": "jobs", "jfLocation": "jobs", "jfMoreSummary": "jobs", "jfSavesSummary": "jobs",
            "jfSort": "jobs", "newFolderBtn": "cvs", "cvsMoreTpl": "cvs", "trkReadyChip": "tracker",
            "trkViewTable": "tracker", "trkViewBoard": "tracker", "projIdeasQ": "projects",
            "projIdeasCat": "projects", "prepFullMock": "prep", "set-general": "settings",
            "set-lock": "settings", "set-connections": "settings", "set-data": "settings",
            "setAnswersOpen": "settings:applying", "settings_signout": "settings:applying",
            "theme-opt-dark": "settings:general", "menuProfile": "menu", "menuLanguage": "menu",
            "menuHelp": "menu", "menuSignout": "menu", "menuSettings": "menu"}
    for cid, page in want.items():
        assert cid in got, cid
        assert got[cid]["page"] == page, (cid, got[cid]["page"])
    assert got["setAnswersOpen"]["row"] == "Your answers"
    assert got["visa-SPONSORED"]["box"] == "label" and got["visa-SPONSORED"]["via"] == "jobs_sponsorship"
    assert sum(1 for c in got.values() if c["page"] == "profile") >= 20
    # every id is unique, every selector names that one control, every via is a control
    for c in got.values():
        assert c["label"] and len(c["label"]) <= 90, c
        if c.get("via"):
            assert c["via"] in got, c
    # what is left out says why
    for left in B.controls()[1]:
        assert left["why"], left


def _with(extra: str) -> str:
    """index.html with extra markup on the Jobs page."""
    mark = 'id="view-jobs"'
    i = INDEX.index(mark)
    j = INDEX.index(">", i) + 1
    return INDEX[:j] + extra + INDEX[j:]


def test_a_new_control_with_no_id_or_no_words_fails_the_build():
    with pytest.raises(B.Missing, match="no id"):
        B.controls(_with('<button class="btn">Brand new thing</button>'))
    with pytest.raises(B.Missing, match="no label"):
        B.controls(_with('<button id="brandNewIcon" class="btn"></button>'))
    with pytest.raises(B.Missing, match="no id"):
        B.controls(_with('<a href="#x" class="link">Another new link</a>'))


def test_a_new_control_with_an_id_or_data_maud_joins_the_list():
    items, _ = B.controls(_with('<button id="brandNewBtn" class="btn">Brand new thing</button>'
                                '<button data-maud="brand-new-two" class="btn">Second new thing</button>'))
    got = {c["id"]: c for c in items}
    assert got["brandNewBtn"]["label"] == "Brand new thing" and got["brandNewBtn"]["page"] == "jobs"
    assert got["brandNewBtn"]["sel"] == "#brandNewBtn"
    assert got["brand-new-two"]["sel"] == '[data-maud="brand-new-two"]'


def test_a_new_control_left_out_on_purpose_needs_its_reason():
    B.EXCLUDE["brandNewBtn"] = "a test control, never shown"
    try:
        items, left = B.controls(_with('<button id="brandNewBtn" class="btn"></button>'))
    finally:
        B.EXCLUDE.pop("brandNewBtn")
    assert "brandNewBtn" not in {c["id"] for c in items}
    assert {"id": "brandNewBtn", "tag": "button", "why": "a test control, never shown"} in left


def test_the_agent_only_parts_and_sign_in_screens_are_left_out():
    for scope in ("#view-autoapply", "[data-agent-only]", "#signinScreen", "#lockScreen", "#onboard"):
        assert B.EXCLUDE_SCOPES.get(scope), scope


# ----------------------------------------------------------------------------- the engine

SCREEN = {"page": "jobs", "dialog": "", "headings": ["Data Analyst"],
          "controls": ["Tailor & apply", "View posting ↗", "Save", "Saved 3", "Sponsorship", "Open"]}


def test_a_label_is_matched_in_our_own_code_never_trusted():
    # an id from the list
    assert H.resolve_point("Saved", SCREEN, "en", "jobs") == {"point": "jfSaved"}
    # a label on SCREEN the list does not hold: the label, for the page to find among visible controls
    assert H.resolve_point("View posting", SCREEN, "en", "jobs") == {"point_label": "View posting ↗"}
    # a word that names nothing alone needs its row; an unknown label points at nothing
    assert H.resolve_point("Open", None, "en", "settings") is None
    assert H.resolve_point("Something that is not there", SCREEN, "en", "jobs") is None
    # the app's language: a Spanish label is the same control
    assert H.resolve_point("Guardados", None, "es", "jobs") == {"point": "jfSaved"}


def test_the_last_step_is_pointed_at_when_the_answer_forgot():
    said = ('1. Click your name at the bottom of the left bar.\n2. Click "Settings".\n'
            '3. Click "Applying", then "Open" next to "Your answers".')
    got = H.last_step_point(said, None, "en", "dashboard")
    assert got == {"point": "setAnswersOpen"}, got
    assert H.last_step_point('Go to Jobs and click "Saved" at the top.', None, "en", "jobs") == {"point": "jfSaved"}
    assert H.last_step_point("Jobs sponsored by employers are shown first.", None, "en", "jobs") is None


def test_the_engine_points_at_the_last_step_but_never_for_take_me_to():
    go = app._maud_go
    said = '1. Open Jobs.\n2. Click "Saved" at the top of the list.'
    assert go(None, SCREEN, None, said=said, asked="where are my saved jobs?", page="jobs") == {"nav": "jobs", "point": "jfSaved"}
    # a plain "take me to": the page only
    assert go("open_jobs", SCREEN, None, said=said, asked="take me to Jobs", page="jobs") == {"nav": "jobs"}
    assert go(None, SCREEN, None, said=said, asked="open my saved jobs", page="jobs") is None
    # a label on screen
    assert go(None, SCREEN, "View posting", page="jobs") == {"point_label": "View posting ↗"}
    # a selector or made-up id: nothing
    assert go(None, SCREEN, "#feedDetail a", page="jobs") is None and go(None, SCREEN, "made_up", page="jobs") is None
    # the nav comes from the id
    assert go(None, None, "menuSettings") == {"nav": "menu", "point": "menuSettings"}
    assert go(None, None, "setAnswersOpen") == {"nav": "settings", "point": "setAnswersOpen"}
    assert go(None, None, "nav-tracker") == {"point": "nav-tracker"}          # the left bar is everywhere


def test_the_list_is_cheap_enough_for_every_question():
    ctl = H.system_prompt().split("CONTROLS MAUD CAN POINT AT", 1)[1].split("\nHOW TO", 1)[0]
    assert len(ctl) // 4 < 4000, len(ctl) // 4          # about tokens: one cached block with the rest
    data = json.loads((ROOT / "orb" / "controls.generated.json").read_text(encoding="utf-8"))
    assert len(data["controls"]) == len(H.POINTS)


def test_steps_without_quotes_still_point_at_their_last_control():
    said = "Click your name or picture at the bottom of the left bar and choose Manage plan."
    assert H.last_step_point(said, None, "en", "dashboard") == {"point": "settings_plan"}
    # a French answer that names its controls in French, last step first, earlier steps when it names none
    fr = ("1. Cliquez sur votre nom en bas de la barre de gauche, puis choisissez Paramètres.\n"
          "2. Saisissez un nouveau code et confirmez-le.")
    got = H.last_step_point(fr, None, "fr", "dashboard")
    assert got == {"point": "menuSettings"}, got
    # a sentence that only mentions a page, with nothing to press: nothing
    assert H.last_step_point("Saved jobs stay on Jobs until you remove them.", None, "en", "jobs") is None


def test_a_first_step_point_gives_way_to_the_control_it_leads_to():
    go = app._maud_go
    said = "Click your name or picture at the bottom of the left bar and choose Manage plan."
    assert go(None, None, "acctBtn", said=said, asked="how do I upgrade?") == {"nav": "menu", "point": "settings_plan"}
    # a point that is not a first step of the last one stays
    assert go(None, None, "jfSaved", said=said, asked="where are my saved jobs?") == {"nav": "jobs", "point": "jfSaved"}
    # the model's own short word on SCREEN is that control
    assert go(None, SCREEN, "Save", said="Click Save on the job.", page="jobs") == {"point_label": "Save"}


def test_the_installed_app_ships_the_list_and_the_map():
    spec = (ROOT / "packaging" / "tailor.spec").read_text(encoding="utf-8")
    assert '(str(ROOT / "orb" / "controls.generated.json"), "orb")' in spec
    assert '(str(ROOT / "orb" / "app_map.generated.md"), "orb")' in spec
    assert '(str(ROOT / "ui" / "static"), "ui/static")' in spec        # maud_controls.generated.js with it
