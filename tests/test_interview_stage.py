"""The recorded interview runs on one stage. These tests check behaviour, not looks: the
exact layout, sizes and wording live in the code and may change whenever the owner asks.

What is checked:

* focus mode: the app's own chrome is hidden only while a session runs, and leaving brings it
  back; Escape asks and never ends a recording;
* the stage has its parts (a status, a clock, a progress bar, the video, the actions);
* a question is never cut off, and a very long one can step down in size;
* a person can choose the camera and the microphone, the choice is remembered, an unplugged
  device falls back to the default, and devices are locked while recording;
* the intro's numbers come from the engine's settings, and extra time rides on the start call;
* a title that cannot fit is allowed to wrap rather than being cut;
* every string the stage uses exists in every language.

The rules that need no page run in Node (tests/js/test_interview_stage.js). The layout and the
flow run in a real Chromium with a fake camera and microphone
(tests/js/interview_stage_harness.js), skipped where Playwright is not installed. The source
checks below run everywhere.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = ROOT / "ui" / "static" / "app.js"
STAGE_JS = ROOT / "ui" / "static" / "interview_stage.js"
CSS = ROOT / "ui" / "static" / "styles.css"
INDEX = ROOT / "ui" / "templates" / "index.html"
LOCALES = ROOT / "ui" / "static" / "locales"
MAIN_JS = ROOT / "shell-electron" / "main.js"
UNIT = ROOT / "tests" / "js" / "test_interview_stage.js"
HARNESS = ROOT / "tests" / "js" / "interview_stage_harness.js"


def _stage_src() -> str:
    """The Round 1 section of app.js."""
    src = APP_JS.read_text(encoding="utf-8")
    return src.split("Round 1: one-way recorded interview", 1)[1].split("Round 2: live interview (Tavus)", 1)[0]


def _playwright_dir() -> Path | None:
    for c in (os.environ.get("SJ_PLAYWRIGHT_DIR"),
              ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if c and (Path(c) / "package.json").exists():
            return Path(c)
    return None


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# ------------------------------------------------------------------ source-level (always runs)

def test_the_stage_script_loads_before_the_app():
    html = INDEX.read_text(encoding="utf-8")
    assert "filename='interview_stage.js'" in html
    assert html.index("filename='interview_stage.js'") < html.index("filename='app.js'")


def test_focus_mode_is_tied_to_a_live_stage_in_the_open_interview_view():
    """Pure CSS: the chrome is hidden only while a .r1-stage is on screen, so it cannot be left
    hidden by a flag nobody cleared."""
    css = CSS.read_text(encoding="utf-8")
    assert re.search(r":has\([^{]*\.r1-stage\)[^{]*\.sidebar\s*\{\s*display:\s*none", css), \
        "the side menu hides only while a stage is on screen"
    # Leaving empties the stage, which is what brings the chrome back.
    quit_body = _stage_src().split("function quitScreen()", 1)[1].split("\n  }\n", 1)[0]
    assert '$("#scrStage").innerHTML = ""' in quit_body


def test_escape_asks_and_never_ends_a_recording():
    src = _stage_src()
    esc_handler = src.split("It never ends a recording by itself.", 1)[1].split("\n  });\n", 1)[0]
    assert "r1LeaveAsk(true)" in esc_handler
    for forbidden in ("quitScreen(", "stopRecording(", ".stop()"):
        assert forbidden not in esc_handler, f"Escape must not call {forbidden}"


def test_devices_cannot_be_switched_while_recording():
    src = _stage_src()
    switch = src.split("async function r1DevSwitch", 1)[1].split("\n  }\n", 1)[0]
    assert switch.lstrip().split("\n", 2)[1].strip().startswith("if (r1Busy()"), "switching is refused first thing while busy"
    assert 'SCR_PHASE === "countdown" || SCR_PHASE === "recording"' in src
    assert "gear.disabled = busy" in src


def test_the_choice_is_remembered_and_storage_failures_are_harmless():
    src = _stage_src()
    for line in (l for l in src.splitlines() if "localStorage" in l):
        assert "try {" in line and "catch" in line, f"unguarded storage access: {line.strip()}"
    assert '"sj.r1." + kind' in src
    assert 'addEventListener("devicechange", r1DevChanged)' in src
    assert 'removeEventListener("devicechange", r1DevChanged)' in src


def test_the_stage_uses_no_emoji_and_a_good_connection_is_silent():
    src = _stage_src()
    stage = src.split("// Screen 1: the intro.", 1)[1].split("function uploadTake", 1)[0]
    assert "&#127908;" not in src and "\U0001F3A4" not in src, "icons are inline SVG, not emoji"
    # A status only when there is a problem: the connection line is empty while online.
    conn = stage.split("function r1ConnPaint()", 1)[1].split("\n  }\n", 1)[0]
    assert "navigator.onLine === false ?" in conn and conn.rstrip().endswith(': "";')


def test_the_question_size_rule_lives_in_code_and_css():
    src = _stage_src()
    assert 'data-size="${SJStage.questionTier(text)}"' in src
    css = CSS.read_text(encoding="utf-8")
    for tier in ("m", "s"):
        assert f'.r1-q[data-size="{tier}"]' in css, f"no size rule for tier {tier}"
    rule = css.split(".r1-q {", 1)[1].split("}", 1)[0]
    assert "text-overflow" not in rule and "line-clamp" not in rule, "a question is never truncated"


def test_the_status_and_the_clock_have_one_place_each():
    src = _stage_src()
    assert src.count('id="r1Status"') == 1 and src.count('id="r1Clock"') == 1


def test_the_recording_screens_have_their_parts():
    """The device check and each question show the video with a clock, a progress bar and the
    actions; the device check is shared with the live round (r1CheckBody)."""
    src = _stage_src()
    assert "r1CheckBody(" in src.split("function renderR1Devices()", 1)[1].split("\n  }\n", 1)[0]
    for fn in ("function r1CheckBody(action)", "function renderR1Question(opts)"):
        body = src.split(fn, 1)[1].split("\n  }\n", 1)[0]
        assert "${r1Strip(" in body and 'class="scr-video-wrap"' in body and 'id="r1Under"' in body, fn
    strip = src.split("const r1Strip = ", 1)[1].split("`;", 1)[0]
    for part in ('id="r1Clock"', 'id="r1Prog"', 'id="r1Acts"'):
        assert part in strip, part


def test_the_intro_starts_the_interview():
    src = _stage_src()
    assert "renderR1Notice" not in src and "renderR1Landing" not in src
    body = src.split("function renderR1Intro()", 1)[1].split("\n  }\n", 1)[0]
    assert 'r1Stage("intro", { solo: true' in body and 'id="scrBegin"' in body
    assert 'id="scrExtra"' in body and "extra_time: SCR_EXTRA" in body, "the extra-time choice rides on the start call"
    assert "drill: SCR_DRILL" in body, "a re-drill still hands its questions over"
    # Back here after the camera was refused: the interview that exists is reused, not made twice.
    assert "SCREEN.i == null) { goDevices(); return; }" in body
    assert src.count("renderR1Intro(); return; }") == 2, "both camera failures come back to the intro"


def test_the_intro_states_the_real_clocks():
    """The numbers come from the engine's own settings, not from a sentence somebody typed."""
    import ui.app as app
    c = app.app.test_client()
    d = c.get("/api/screens/config").get_json()
    assert d == {"prep_s": app._SCREEN_PREP_S, "answer_s": app._SCREEN_ANSWER_S, "retakes": app._SCREEN_RETAKES,
                 "questions": app._SCREEN_DEFAULT_Q, "extra_time_factor": app._SCREEN_EXTRA_FACTOR}
    src = _stage_src()
    facts = src.split("function r1Facts()", 1)[1].split("\n  }\n", 1)[0]
    assert "SCR_DEFAULTS" in facts and "extra_time_factor" in facts
    assert not re.search(r'"[^"]*\b(30 sec|2 min|20 min)', facts), "no clock is hard-coded in the copy"
    for lang in ("en", "de", "es", "fr", "pt"):
        loc = json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))
        assert "{n}" in loc["r1.unitMin"] and "{n}" in loc["r1.unitSec"]


def test_a_title_that_cannot_fit_wraps_instead_of_being_cut():
    """Titles are fitted in code: one that overflows its box is allowed to wrap, never cut."""
    src = _stage_src()
    fit = src.split("function r1FitTitles()", 1)[1].split("\n  }\n", 1)[0]
    assert "scrollWidth > h.clientWidth" in fit and 'classList.add("is-wrap")' in fit
    assert "new MutationObserver(r1FitTitles)" in src and "new ResizeObserver(r1FitTitles)" in src


def test_the_facts_show_every_clock():
    facts = _stage_src().split("function r1Facts()", 1)[1].split("\n  }\n", 1)[0]
    for key in ("r1.statQuestions", "r1.statTotal", "r1.statPrep", "r1.statAnswer"):
        assert key in facts


def test_a_second_press_while_starting_does_nothing():
    body = _stage_src().split("function renderR1Intro()", 1)[1].split("\n  }\n", 1)[0]
    click = body.split('$("#scrBegin")?.addEventListener("click"', 1)[1]
    assert 'classList.add("is-busy")' in click
    css = CSS.read_text(encoding="utf-8")
    assert re.search(r"\.r1-btn\.is-busy\s*\{[^}]*pointer-events:\s*none", css)


def test_media_permission_is_still_limited_to_the_apps_own_origin():
    """Device menus need no new permission: the hardening stays exactly as it was."""
    main = MAIN_JS.read_text(encoding="utf-8")
    assert 'const allowMedia = (host) => host === "127.0.0.1" || host === "localhost"' in main
    assert "(daily\\.co|tavus\\.io|tavusapi\\.com)$" in main
    assert "callback(MEDIA.includes(permission) && allowMedia(" in main
    assert "setDevicePermissionHandler" not in main and "selectDevice" not in STAGE_JS.read_text(encoding="utf-8")


def test_new_strings_exist_in_every_language():
    keys = sorted(set(re.findall(r'T\("(r1\.[A-Za-z0-9]+)"', _stage_src())))
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))
        missing = [k for k in keys if k not in d]
        assert not missing, f"{lang} is missing {missing}"


# ------------------------------------------------------------------ in Node

@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_device_menu_and_question_rules():
    out = subprocess.run(["node", str(UNIT)], capture_output=True, text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


# ------------------------------------------------------------------ in a real browser

@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
@pytest.mark.skipif(_playwright_dir() is None,
                    reason="needs playwright (shell-electron devDependency)")
def test_the_stage_in_a_real_browser(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    import importlib

    import ui.app as app
    importlib.reload(app)
    app.WORKDIR.mkdir(parents=True, exist_ok=True)

    port = _free_port()
    server = threading.Thread(
        target=lambda: app.app.run(host="127.0.0.1", port=port, debug=False, use_reloader=False),
        daemon=True)
    server.start()
    base = f"http://127.0.0.1:{port}"
    for _ in range(100):                       # wait for the port to answer
        try:
            import urllib.request
            urllib.request.urlopen(base, timeout=1).read(1)
            break
        except Exception:
            time.sleep(0.1)

    out = subprocess.run(["node", str(HARNESS), base, str(_playwright_dir())],
                         capture_output=True, text=True, timeout=420)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr
