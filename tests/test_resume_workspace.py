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
    for el in ("rwBack", "rwDownload", "rwVersions", "rwApply", "rwApplyNote", "rwRibbon", "rwImg", "rwBoxes",
               "rwEditor", "rwFix", "rwPop", "rwMeter", "rwZoom", "rwLegend", "rwRight", "rwSecMenu", "rwTip"):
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
    # (2026-12-07, the owner) it goes back to the page the person came from, never to a chat screen
    assert 'data-i18n="ws.back">Back<' in html and "Back to chat" not in html
    ws = WS_JS.read_text(encoding="utf-8")
    assert 'if (B().back) B().back(); });' in ws and 'showView("builder")' not in ws
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert 'back: () => navTo(WS_FROM || "dashboard"),' in app
    # the guard loads before the controller, and both after app.js
    i_app = html.index("filename='app.js'")
    i_guard = html.index("filename='resume_guard.js'")
    i_ws = html.index("filename='resume_workspace.js'")
    assert i_app < i_guard < i_ws


def test_the_editing_tools_are_always_in_view_and_worded():
    """Direction A, "Toolbar on top" (Kofi, 2026-12-07): one editing screen. The tools row sits
    under the top bar from the first second, every tool is a word, the line tools are grey with
    the reason until a line is clicked, and a click on a line puts the cursor in it."""
    html = INDEX.read_text(encoding="utf-8")
    js = WS_JS.read_text(encoding="utf-8")
    # the row is between the top bar and the page, and there is no Edit / Done switch or left rail
    assert html.index('class="rw-head"') < html.index('id="rwRibbon"') < html.index('id="rwStage"')
    assert 'id="rwEdit"' not in html and 'id="rwLeft"' not in html and "paintReady" not in js
    assert 'data-i18n="ws.downloadPdf"' in html, "Download says the file type"
    row = js[js.index("  function paintRibbon() {"):js.index("  function paintLeft()")]
    for act, key in (("undo", "ws.undo"), ("redo", "ws.redo"), ("edit", "ws.editText"), ("rewrite", "ws.rewrite"),
                     ("shorten", "ws.shorten"), ("up", "ws.moveUp"), ("down", "ws.moveDown"), ("hide", "ws.hide"),
                     ("addline", "ws.addLineT"), ("sections", "ws.jobsProjects")):
        assert re.search(r'tool\("%s", ICON\.\w+, T\("%s"' % (act, re.escape(key)), row), act
    assert "<span>${esc(label)}</span>" in row, "a tool is never an icon alone"
    assert 'T("ws.clickLine"' in row and "aria-disabled" in row and "data-why" in row
    assert 'T("ws.jobWords"' in row and 'data-act="match"' in row
    # a click on a line selects it and opens the edit box
    assert re.search(r'if \(line\) \{ select\(line\.dataset\.ref, \{ from: "page" \}\); if \(!W\.cmp\) openEditor\(line\.dataset\.ref\)', js)
    # the tools row never takes the cursor out of the line being edited
    assert '["#rwRibbon", "#rwZoom", "#rwSecMenu"].forEach' in js
    # one panel at a time on the right, closed until asked for
    assert 'panel: null,' in js and 'function setPanel(name)' in js
    for name in ('"match"', '"sections"', '"versions"'):
        assert name in js[js.index("  function paintPanel() {"):js.index("  function sectionsHTML()")]
    # a draft from Rewrite or Shorten: Use this, Try again, Keep mine
    note = js[js.index("  function showTools() {"):js.index("  function hideTools()")]
    assert note.index('T("ws.useThis"') < note.index('T("ws.tryAgainB"') < note.index('T("ws.keepMine"')
    # Add line offers the job's missing words and the Orb
    add = js[js.index("  function toggleAddMenu(btn) {"):js.index("  /* ------------------------------------------------------------------ keyword card */")]
    assert "data-miss" in add and 'data-addline="orb"' in add and "G.addLine(" in add


def test_the_building_state_is_the_resume_page_not_a_chat_screen():
    """(2026-12-07, the owner) no full-page chat. A resume with no page yet shows this view in its
    building state: a blank sheet, ONE live line, the tools grey with the reason. Without the Orb
    the chat (one node app.js owns) sits in the right panel and goes home before a repaint."""
    js = WS_JS.read_text(encoding="utf-8")
    html = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    css = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
    for el in ("rwBuild", "rwBuildLine", "rwBuildAnswer", "rwBuildUpload"):
        assert f'id="{el}"' in html
    assert 'id="rwBuildLine" role="status" aria-live="polite"' in html
    assert "detect, takesOver, onState, open, viewShown, build, buildTick, chatPanel," in js
    assert 'v.dataset.mode = W.mode === "build" ? "build" : "edit";' in js
    assert 'const building = W.mode === "build" ? T("ws.buildFirst", "Your resume is being written.") : "";' in js
    assert 'const why = building || o.why || "";' in js
    # the finished page takes over from the building state, as a fresh landing
    assert "if (isOn() && W.mode !== \"build\") {" in js
    assert 'if (!took) { if (W.mode === "build" && isOn()) paintBuild(); return; }' in js
    # the chat node goes home BEFORE the panel's markup is replaced (it would be destroyed with it)
    pp = js[js.index("  function paintPanel() {"):js.index("    delete host.dataset.chat;")]
    assert pp.index('if (name !== "chat" && B().chatDock) B().chatDock(null);') < pp.index('host.innerHTML = "";')
    assert 'W.mode === "build" ? (buildInfo().mini ? null : "chat")' in pp
    assert "chatDock: (host) => {" in app and "to.appendChild(CHAT_PANEL)" in app and "buildInfo: () => {" in app
    assert "SJWorkspace.buildTick()" in app
    # an upload stays reachable: on the sheet, and in the editor's menu
    assert '$("#rwBuildUpload")?.addEventListener("click", () => B().upload && B().upload());' in js
    assert 'out.push(["upload", T("ws.uploadFile", "Upload a file")]);' in js
    assert '.view-resume[data-mode="build"] .rw-actions' in css and ".view-resume { position: relative; }" not in css


def test_names_titles_places_and_dates_are_edited_on_the_page():
    """Kofi, 2026-12-07: no second, side-by-side editor. What is not a bullet (a name, an employer,
    a title, a place, a date) is clicked and typed over on the page like a line."""
    js = WS_JS.read_text(encoding="utf-8")
    sess = (ROOT / "ui" / "session.py").read_text(encoding="utf-8")
    lf = (ROOT / "tailoring" / "livefit.py").read_text(encoding="utf-8")
    # the page map lists them with their boxes, addressed for the two existing save routes
    assert '"fields": fields,' in sess and "def _page_fields(self, pdf_path)" in sess
    assert "def field_boxes(pdf_path, groups" in lf
    # (and since the same day the headings: h:<key> saves through /api/session/heading)
    assert '{"date": "d:", "heading": "h:"}.get(kind, "f:")' in sess
    assert 'date ? "/api/session/date" : head ? "/api/session/heading" : "/api/session/field"' in js
    assert "ref: ref.slice(2)" in js
    # they get a box on the page, open the same edit box, and are steps for Undo
    assert 'class="rw-line is-field' in js and "const itemOf = (ref) => bulletOf(ref) || fieldOf(ref);" in js
    save = js[js.index("  async function saveField(ref, text, prev) {"):js.index("  /* ------------------------------------------------------------------ Undo and Redo */")]
    assert "pushUndo({" in save and 'T("ws.dateNo"' in save
    # typing in one is not checked against a line budget (its save is the gate)
    assert "if (!W.ed || isField(W.ed.ref)) return;" in js
    # the bullet tools say why they are grey on a field
    assert 'T("ws.bulletsOnly"' in js


def test_undo_and_redo_are_steps_of_this_visit():
    js = WS_JS.read_text(encoding="utf-8")
    assert "undo: [], redo: []," in js and "function pushUndo(step)" in js and "async function history(dir)" in js
    # a step's own saves are not new steps, and a new step clears Redo
    push = js[js.index("  function pushUndo(step) {"):js.index("  function clearUndo()")]
    assert "if (W.replaying) return;" in push and "W.redo = [];" in push
    # text edits, hide, move and the job / project switch are steps
    assert js.count("pushUndo({") == 5
    # a line is found again by its words when the page moved under it
    assert "function refFor(ref, text)" in js and "x.text === text" in js
    # what rebuilds the page another way forgets the steps
    for fn in ("async function restore(", "async function kwDo(", "async function better(", "async function putBack("):
        body = js[js.index(fn):]
        assert "clearUndo()" in body[:body.index("\n  }\n")], fn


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
    Leaving for another page resets it."""
    js = WS_JS.read_text(encoding="utf-8")
    assert "st.session_id !== W.sid" in js, "a reopened session no longer lands on the workspace"
    assert "W.sid = st.session_id" in js
    assert re.search(r'function viewShown\(name\)\s*\{\s*if \(name !== "builder" && name !== "resume"\) W\.sid = ""', js)
    app = APP_JS.read_text(encoding="utf-8")
    assert "SJWorkspace.viewShown(name)" in app, "showView no longer tells the workspace a page changed"
