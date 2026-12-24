"""Maud's chat carries only the conversation (2026-12-23, Kofi: "remove them and send people to the
resume page"). No build summary rows ("✓Updated your resume · 8 skills added · one page"), no step
lists or "6 steps · took 10 s" footers, no apply-run rows ("!Applying to ..."), and no Put back in
the chat. A finished build is ONE plain line with Open resume (tests/js/test_build_done_line.js).
What the fit cut is added back on the resume page ("Not on this resume", Add), which still uses
the trim/restore endpoint."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from intake.memory import ConversationMemory
from llm.base import FakeLLM
from ui.records import CVRecords
from ui.session import WebIntake

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
WS = (ROOT / "ui" / "static" / "resume_workspace.js").read_text(encoding="utf-8")


def test_the_finished_build_line_runs_under_node():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_build_done_line.js")],
                         capture_output=True, text=True, timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


def test_no_summary_rows_steps_footers_or_put_back_in_the_chat():
    for gone in ("bm-sum", "bm-back", "bmRow", "bmLatestOnly", "tw.putBack", "tw.putting", "bm.took",
                 "act.nSteps", "put_back_error", "/api/cv/live/trim/restore"):
        assert gone not in APP, gone
    for gone in (".bm-sum", ".bm-body", ".bm-row", ".bm-foot", ".bm-flag", ".bm-term"):
        assert gone not in CSS, gone
    end = APP[APP.index("  function applyChatEnd(message) {"):APP.index("  function applyChatProgress(info) {")]
    assert "✓" not in end and '"!"' not in end and "bmStepsHTML" not in end and "innerHTML" not in end


def test_a_restored_chat_shows_no_old_put_back_note():
    restore = APP[APP.index("  async function restoreSession() {"):APP.index("  function renderClosedNote(st) {")]
    assert '/^Put back: /.test(String(t.content || ""))' in restore
    assert "renderBuildMsg(t.build)" in restore


def test_put_back_keys_are_gone_from_every_locale_and_the_line_is_in_all():
    for f in sorted((ROOT / "ui" / "static" / "locales").glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in ("tw.putBack", "tw.putting", "tw.cuts", "tw.writtenHead", "bm.took", "act.nSteps"):
            assert k not in d, (f.name, k)
        assert d.get("bm.updated") and d.get("upl.ready") and d.get("upl.openResume"), f.name


def test_the_resume_page_keeps_its_own_add_for_what_the_fit_cut():
    # the one shared piece: the resume page's "Not on this resume" Add still puts a cut back
    assert '"/api/cv/live/trim/restore"' in WS and "data-putback" in WS


def _session(tmp_path):
    return WebIntake("Data Analyst. SQL.", "x", FakeLLM(), ConversationMemory(":memory:"),
                     CVRecords(":memory:"), tmp_path, jobname="cv", palace_dir=tmp_path / "p")


def test_a_cut_is_pointed_to_the_resume_page_never_a_summary_or_put_back(tmp_path):
    s = _session(tmp_path)

    class A:
        trims = [{"id": "t1"}, {"id": "t2"}]
    s.assembled = A()
    text = s._trims_note()
    text = text if isinstance(text, str) else json.dumps(text)
    assert "Not on this resume" in text
    assert "Put back" not in text and "summary above" not in text


def test_a_put_back_build_says_nothing_about_putting_back(tmp_path):
    s = _session(tmp_path)
    bits = s._build_bits({"kind": "put_back", "args": ("t1",)}, {}, {})
    assert not any("put back" in b for b in bits)
    src = (ROOT / "ui" / "session.py").read_text(encoding="utf-8")
    assert 'note = f"Put back:' not in src and "summary above" not in src
