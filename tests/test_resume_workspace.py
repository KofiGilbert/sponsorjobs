"""The resume workspace (Ready view, the real-page editor, and the guardrails while editing).

Kofi approved the mockups on 2026-12-07 (docs/design/workspace). The page the person edits is
the real compiled PDF; edits that would break the page stop as they happen:
  - typing past a line's space is undone with "Line full. Shorten something to add more.";
  - a long paste is kept and the extra words are marked; Apply waits and names the line;
  - Add a line and Add a section stay visible, greyed, with the reason.

The rules live in ui/static/resume_guard.js (no DOM) and run under node here. The wiring into
app.js and index.html is checked statically, and every word the workspace shows must exist in
all five languages. The browser run is shell-electron/e2e-workspace.mjs.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "ui" / "static"
WS_JS = STATIC / "resume_workspace.js"
GUARD_JS = STATIC / "resume_guard.js"
APP_JS = STATIC / "app.js"
INDEX = ROOT / "ui" / "templates" / "index.html"
LOCALES = STATIC / "locales"

NODE = shutil.which("node")
needs_node = pytest.mark.skipif(not NODE, reason="node is not installed")


@needs_node
def test_the_guard_rules_pass_under_node():
    r = subprocess.run([NODE, str(ROOT / "tests" / "js" / "test_resume_guard.js")],
                       capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr or r.stdout
    assert "all checks passed" in r.stdout


@needs_node
@pytest.mark.parametrize("path", [WS_JS, GUARD_JS, APP_JS], ids=lambda p: p.name)
def test_the_scripts_parse(path):
    r = subprocess.run([NODE, "-c", str(path)], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr


def test_the_view_and_its_scripts_are_on_the_page():
    html = INDEX.read_text(encoding="utf-8")
    assert 'id="view-resume"' in html
    for el in ("rwBack", "rwDownload", "rwEdit", "rwApply", "rwApplyNote", "rwImg", "rwBoxes",
               "rwEditor", "rwFix", "rwPop", "rwMeter", "rwLeft", "rwRight", "rwSecMenu", "rwTip"):
        assert f'id="{el}"' in html, f"#{el} is missing from the workspace"
    # the note after a revert is read out, politely
    pop = re.search(r'<[^>]*id="rwPop"[^>]*>', html).group(0)
    assert 'aria-live="polite"' in pop
    # the page is edited as plain text: a paste arrives as insertFromPaste, never as HTML
    ed = re.search(r'<[^>]*id="rwEditor"[^>]*>', html).group(0)
    assert 'contenteditable="plaintext-only"' in ed
    # a back link, never a close button
    back = re.search(r'<[^>]*id="rwBack"[^>]*>', html).group(0)
    assert "btn-back" in back
    # the guard loads before the controller, and both after app.js
    i_app = html.index("filename='app.js'")
    i_guard = html.index("filename='resume_guard.js'")
    i_ws = html.index("filename='resume_workspace.js'")
    assert i_app < i_guard < i_ws


def test_app_js_hands_finished_builds_to_the_workspace():
    js = APP_JS.read_text(encoding="utf-8")
    assert "SJWorkspace.takesOver(st, AGENT.on)" in js, "applyState no longer asks the workspace"
    assert "SJWorkspace.onState(st, wsTake)" in js, "applyState no longer tells the workspace"
    assert "window.SJWsBridge" in js, "the workspace's bridge to app.js is gone"
    # when the workspace takes a build, the old side panel stays shut but still knows the PDF
    assert "noteQuiet(pdfUrl)" in js and "Panel.noteQuiet(st.pdf)" in js


def test_the_workspace_feature_detects_the_engine():
    """On an engine without /api/session/layout the current editor stays exactly as it is."""
    js = WS_JS.read_text(encoding="utf-8")
    assert "/api/session/layout" in js
    assert "noRoute" in js, "a 404 from an older engine must mean 'not available', not an error"
    assert "available" in js


def test_disabled_controls_are_aria_disabled_with_a_reason():
    js = WS_JS.read_text(encoding="utf-8")
    # never the disabled attribute (it hides the reason from hover and from keyboard focus)
    assert not re.search(r"\.disabled\s*=\s*true", js)
    assert 'aria-disabled' in js and "data-why" in js


def _ws_keys() -> set[str]:
    src = WS_JS.read_text(encoding="utf-8") + GUARD_JS.read_text(encoding="utf-8")
    keys = set(re.findall(r'\bT\(\s*"(ws\.[A-Za-z0-9_]+)"', src))
    keys |= set(re.findall(r'data-i18n(?:-aria)?="(ws\.[A-Za-z0-9_]+)"', INDEX.read_text(encoding="utf-8")))
    return keys


@pytest.mark.parametrize("lang", ["en", "de", "es", "fr", "pt"])
def test_every_workspace_word_exists_in_every_language(lang):
    used = _ws_keys()
    assert len(used) > 50, "no translator calls found, the pattern moved"
    have = json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))
    missing = sorted(used - set(have))
    assert not missing, f"{lang}.json is missing workspace words: {missing}"
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    for k in used:
        # the placeholders survive translation
        assert set(re.findall(r"\{\w+\}", have[k])) == set(re.findall(r"\{\w+\}", en[k])), (lang, k)


def test_resume_not_cv_in_the_english_copy():
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    for k in _ws_keys():
        assert not re.search(r"\bCVs?\b|résumé", en[k]), (k, en[k])


def test_a_reopened_finished_resume_lands_on_its_page():
    """Opening a finished resume again (Home, Resumes, app start) shows its page, not the old chat;
    Back to chat keeps the chat for that visit, and leaving for another page resets it."""
    js = WS_JS.read_text(encoding="utf-8")
    assert "st.session_id !== W.sid" in js, "a reopened session no longer lands on the workspace"
    assert "W.sid = st.session_id" in js
    assert re.search(r'function viewShown\(name\)\s*\{\s*if \(name !== "builder" && name !== "resume"\) W\.sid = ""', js)
    app = APP_JS.read_text(encoding="utf-8")
    assert "SJWorkspace.viewShown(name)" in app, "showView no longer tells the workspace a page changed"
