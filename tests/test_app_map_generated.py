"""Maud's app map (2026-12-23): orb/app_map.generated.md must match the app's own code (the left bar
and buttons in ui/templates/index.html, the labels in ui/static/locales/en.json, the labels written
in ui/static/*.js) and the SPEC in scripts/build_app_map.py. Run `python3 scripts/build_app_map.py`
when this fails. A label that left the code fails the build itself: update SPEC or TASKS there."""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_app_map.py"
GENERATED = ROOT / "orb" / "app_map.generated.md"


def _build():
    spec = importlib.util.spec_from_file_location("build_app_map", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_generated_app_map_is_up_to_date():
    assert GENERATED.read_text(encoding="utf-8") == _build().render(), \
        "orb/app_map.generated.md is stale: run python3 scripts/build_app_map.py"


def test_every_label_in_the_map_comes_from_the_code():
    b = _build()
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    ui = b._ui_text()
    words = {b._plain(v) for v in en.values() if isinstance(v, str)}
    body = GENERATED.read_text(encoding="utf-8")
    for label in set(re.findall(r'"([^"]+)"', body)):
        assert label in words or label in ui or label.replace("&", "&amp;") in ui, label


def test_a_label_gone_from_the_code_fails_the_build(monkeypatch):
    b = _build()
    monkeypatch.setattr(b, "TASKS", [("Gone", ["{k:no.such.key}"])])
    with pytest.raises(b.Missing):
        b.render()
    monkeypatch.setattr(b, "TASKS", [("Gone", ["{t:A button nobody wrote}"])])
    with pytest.raises(b.Missing):
        b.render()


def test_the_map_answers_the_12_23_question():
    """Reopening a tailored resume: three ways, by their real buttons, never "the job card"."""
    body = GENERATED.read_text(encoding="utf-8")
    block = body.split("Go back to a resume you tailored:")[1].split("\n\n")[0]
    assert '"Jobs" > click the job >' in block and '"Resumes" > click the resume' in block
    assert '"Tracker" > click the job\'s card > "Open resume"' in block
    assert "job card" not in body
    assert not re.search("[–—]", body)
