"""Crash reports (2026-12-23, owner decision "use our own server for the crash reports").

The shell side runs in Node (tests/js/test_crash_log.js: the log cleaning, the rotating files, the
next-launch question and the report it builds). Here: the engine's /api/crash/report passing the
report on to the broker's POST /crash with the account's token and never registering an account for
it, and the wiring in the shell and the page (the engine's output is logged, nothing is sent without
"Send report", the pop-up reuses the plan prompt's card)."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

import ui.app as app

ROOT = Path(__file__).resolve().parents[1]
REPORT = {"kind": "engine", "reason": "exit 1", "app_version": "0.1.5", "os": "windows", "os_version": "10.0.22631",
          "arch": "x64", "crashed_at": 1766500000, "log": "--- app ---\nline", "dump_b64": "AAAA", "dump_encoding": "gzip", "dump_bytes": 3,
          "extra": "dropped"}


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_the_shell_side_in_node():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_crash_log.js")], capture_output=True, text=True,
                         timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


class _Resp:
    def __init__(self, status):
        self.status_code = status


@pytest.fixture()
def eng(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    sent = []
    answers = []

    def post(url, json=None, headers=None, timeout=None):
        sent.append({"url": url, "json": json, "headers": dict(headers or {})})
        return _Resp(answers.pop(0) if answers else 200)

    import requests
    monkeypatch.setattr(requests, "post", post)
    registered = []
    monkeypatch.setattr(app, "_account_token", lambda: registered.append(1) or "new-token")
    c = app.app.test_client()
    c.sent, c.answers, c.registered = sent, answers, registered
    return c


def test_the_report_goes_to_the_broker_with_the_saved_token(eng, monkeypatch):
    monkeypatch.setattr(app, "_cred", lambda name: "saved-token" if name == "TAILOR_ACCOUNT_TOKEN" else "")
    r = eng.post("/api/crash/report", json=REPORT)
    assert r.status_code == 200 and r.get_json() == {"ok": True}
    [s] = eng.sent
    assert s["url"] == f"{app.BROKER_URL}/crash"
    assert s["headers"]["Authorization"] == "Bearer saved-token"
    assert "extra" not in s["json"] and s["json"]["kind"] == "engine" and s["json"]["dump_b64"] == "AAAA" and s["json"]["dump_encoding"] == "gzip"
    assert eng.registered == []


def test_with_no_account_it_goes_without_one_and_never_registers(eng, monkeypatch):
    monkeypatch.setattr(app, "_cred", lambda name: "")
    assert eng.post("/api/crash/report", json=REPORT).status_code == 200
    assert "Authorization" not in eng.sent[0]["headers"] and eng.registered == []


def test_a_token_the_broker_does_not_know_is_dropped_and_a_refusal_is_said(eng, monkeypatch):
    monkeypatch.setattr(app, "_cred", lambda name: "old-token" if name == "TAILOR_ACCOUNT_TOKEN" else "")
    eng.answers.extend([401, 200])
    assert eng.post("/api/crash/report", json=REPORT).status_code == 200
    assert "Authorization" in eng.sent[0]["headers"] and "Authorization" not in eng.sent[1]["headers"]
    eng.answers.append(429)
    assert eng.post("/api/crash/report", json=REPORT).status_code == 502
    assert eng.post("/api/crash/report", data="nope", content_type="application/json").status_code == 400


def test_the_shell_logs_the_engine_and_sends_only_on_send_report():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert 'stdio: "ignore"' not in main[main.index("function spawnEngine("):main.index("async function startEngine(")]
    assert "crash.pipeEngine(child)" in main and "crash.start();" in main
    assert "uploadToServer: false" in (ROOT / "shell-electron" / "crash_watch.js").read_text(encoding="utf-8")
    # the report is built and sent only from the "crash:send" handler (the page's "Send report")
    assert main.count("crash.buildReport()") == 1
    send = main[main.index('ipcMain.handle("crash:send"'):]
    assert send.index("crash.buildReport()") < 200
    assert 'render-process-gone' in main and "reloadWithNotice(\"page\")" in main and "onEngineGone(" in main


def test_the_pop_up_is_the_apps_pop_up_card_with_plain_words():
    html = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
    box = html[html.index('id="crashAsk"'):]
    box = box[:box.index("</div>\n  </div>")]
    assert '<div class="upg welcome-overlay cf-ov" id="crashAsk"' in html
    for cls in ("welcome-pass cf", "welcome-pass-h", "welcome-pass-sub", "cf-btns", "btn btn-ghost", "btn btn-primary", "welcome-pass-x"):
        assert cls in box, cls
    assert "SponsorJobs quit unexpectedly" in box and "Send a report so we can fix it?" in box
    assert "Send report" in box and "Not now" in box
    js = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    page = js[js.index("(function crashAsk()"):]
    assert "Something went wrong, so SponsorJobs reloaded." in page
    for text in (box, page):
        assert not re.search("[–—]", text) and " CV" not in text and "résumé" not in text
