"""A job's many places (2026-12-16): one shared formatter (ui/static/places.js) for the Jobs cards,
the Home Today cards and the job pane's At a glance column; "your city" from the saved profile.

* the formatter's own checks run under node (tests/js/test_places.js);
* /api/profile carries the person's city, read from the saved address;
* places.js loads before the job pane and app.js, and both cards draw their place line from it;
* the new words are in all five locales.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

import ui.app as app
from intake.memory import ConversationMemory

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
PANE_JS = (ROOT / "ui" / "static" / "job_pane.js").read_text(encoding="utf-8")
KEYS = ("jobs.morePlaces", "jobs.locations", "jobs.yourCity", "jobs.showAllLocations", "jobs.showFewer")


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_places_js():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_places.js")], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr


def _profile(tmp_path, monkeypatch, ident):
    db = str(tmp_path / "p.db")
    monkeypatch.setattr(app, "DB_PATH", db)
    monkeypatch.setattr(app, "_memory_contact", lambda: {})   # no brain facts: the saved address only
    app._SESSION.pop("s", None)
    m = ConversationMemory(db)
    m.save("default", {"identity": dict(ident), "experience": [{"org": "Acme", "roles": []}]},
           {"identity": dict(ident), "education": [], "experience": []}, [])
    m.close()
    return app.app.test_client().get("/api/profile").get_json()


def test_profile_city_comes_from_the_saved_address(tmp_path, monkeypatch):
    d = _profile(tmp_path, monkeypatch, {"name": "Ada Lovelace", "address": "123 Lakeshore Ave, Chicago, IL 60615"})
    assert d["city"] == "Chicago"


def test_profile_city_is_blank_without_an_address(tmp_path, monkeypatch):
    d = _profile(tmp_path, monkeypatch, {"name": "Ada Lovelace"})
    assert d["city"] == ""


def test_places_js_loads_before_the_pane_and_app():
    html = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
    assert html.index("filename='places.js'") < html.index("filename='job_pane.js'") < html.index("filename='app.js'")


def test_both_cards_draw_their_place_line_from_the_formatter():
    # the Jobs list card and the Home Today card
    assert re.search(r"const place = \[placeText\(j\), workplaceLabel\(j\)\]", APP_JS)
    assert re.search(r'class="tc-loc">\$\{esc\(placeText\(j\)', APP_JS)
    # one place reads exactly as before: the usLocation line
    assert "return s ? s.text : usLocation(j.location);" in APP_JS
    # the pane is handed the person's city and the Jobs location filter
    assert "myCity: MY_CITY, locFilter: JF_LOC" in APP_JS


def test_the_pane_row_is_locations_at_the_bottom_for_four_or_more():
    assert 'PL.t("jobs.locations", "Locations")' in PANE_JS
    assert 'aria-expanded="false" data-n=' in PANE_JS          # the Show all button is a real toggle
    assert 'PL.t("jobs.yourCity", "your city")' in PANE_JS


def test_the_new_words_are_in_all_five_locales_without_dashes():
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        for k in KEYS:
            assert d.get(k), (lang, k)
            assert not re.search(r"[–—]", d[k]), (lang, k)
        assert "{n}" in d["jobs.morePlaces"] and "{n}" in d["jobs.showAllLocations"], lang
