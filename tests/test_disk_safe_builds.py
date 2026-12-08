from __future__ import annotations

import errno
import json
import os
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from tailoring.compiler import compile_tex

DISK_FULL_ERROR = "Your disk is full. Free some space and try again."
GOOD_PDF = b"%PDF-1.4\nbody\n%%EOF\n"
OLD_PDF = b"%PDF-1.4\nprevious\n%%EOF\n"
MIN_TEX = r"\documentclass{article}\begin{document}hi\end{document}"


def _fake_run(workdir, output, returncode=0, log="Output written on resume.pdf (1 page, 10 bytes)."):
    def run(cmd, **kwargs):
        jobname = next(x.split("=", 1)[1] for x in cmd if x.startswith("-jobname="))
        Path(workdir, f"{jobname}.pdf").write_bytes(output)
        Path(workdir, f"{jobname}.log").write_text(log, encoding="utf-8")
        return SimpleNamespace(returncode=returncode, stdout="", stderr="")
    return run


def test_compile_installs_a_valid_pdf(monkeypatch, tmp_path):
    final = tmp_path / "resume.pdf"
    final.write_bytes(OLD_PDF)
    monkeypatch.setattr("tailoring.compiler.subprocess.run", _fake_run(tmp_path, GOOD_PDF))

    res = compile_tex(MIN_TEX, tmp_path, pdflatex="pdflatex")

    assert res.ok and res.error == ""
    assert res.pdf_path == final and final.read_bytes() == GOOD_PDF


@pytest.mark.parametrize("output", [b"", b"%PDF-1.4 truncated", b"not a pdf\n%%EOF\n"])
def test_compile_rejects_invalid_output_and_keeps_the_previous_pdf(monkeypatch, tmp_path, output):
    final = tmp_path / "resume.pdf"
    final.write_bytes(OLD_PDF)
    monkeypatch.setattr("tailoring.compiler.subprocess.run", _fake_run(tmp_path, output))

    res = compile_tex(MIN_TEX, tmp_path, pdflatex="pdflatex")

    assert not res.ok and res.pdf_path is None
    assert final.read_bytes() == OLD_PDF


def test_compile_reports_enospc_without_replacing_the_previous_pdf(monkeypatch, tmp_path):
    final = tmp_path / "resume.pdf"
    final.write_bytes(OLD_PDF)

    def full(*args, **kwargs):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr("tailoring.compiler.subprocess.run", full)
    res = compile_tex(MIN_TEX, tmp_path, pdflatex="pdflatex")

    assert not res.ok and res.error == DISK_FULL_ERROR
    assert final.read_bytes() == OLD_PDF


def test_compile_reports_pdflatex_write_failure_as_disk_full(monkeypatch, tmp_path):
    log = "! I can't write on file `resume.pdf'. No space left on device."
    monkeypatch.setattr("tailoring.compiler.subprocess.run",
                        _fake_run(tmp_path, b"", returncode=1, log=log))

    res = compile_tex(MIN_TEX, tmp_path, pdflatex="pdflatex")

    assert not res.ok and res.error == DISK_FULL_ERROR


def test_session_full_build_install_rejects_a_bad_candidate(tmp_path):
    from ui.session import WebIntake

    final = tmp_path / "cv.pdf"
    final.write_bytes(OLD_PDF)
    candidate = tmp_path / "cv-check.pdf"
    candidate.write_bytes(b"")
    s = object.__new__(WebIntake)
    s.workdir, s.jobname = tmp_path, "cv"
    s.assembled = SimpleNamespace()
    res = SimpleNamespace(pdf_path=candidate, fill_ratio=None)

    with pytest.raises(RuntimeError, match="previous PDF"):
        s._install_full_build(res)

    assert final.read_bytes() == OLD_PDF


def test_copy_pdf_reports_enospc_and_keeps_the_previous_pdf(monkeypatch, tmp_path):
    import tailoring.compiler as compiler

    src, dst = tmp_path / "new.pdf", tmp_path / "saved.pdf"
    src.write_bytes(GOOD_PDF)
    dst.write_bytes(OLD_PDF)

    def full(*args, **kwargs):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(compiler.shutil, "copyfile", full)
    with pytest.raises(RuntimeError, match="disk is full"):
        compiler.copy_pdf(src, dst)

    assert dst.read_bytes() == OLD_PDF
    assert not list(tmp_path.glob("*.install-*"))


def _times(path, current):
    paths = {}
    for name in (
        "cvabcdef12.pdf", "cvabcdef12.tex", "cvabcdef12.aux",
        "cvabcdef12-fit0.pdf", "cvabcdef12-plan.aux", "cvabcdef12-plan.pdf",
        "cvabcdef12-polish.log", "cvabcdef12-check.tex", "cvabcdef12-live.pdf",
        "cvabcdef12-live.out", "cvabcdef12-fill.pdf", "cv-7.pdf",
    ):
        p = path / name
        p.write_bytes(GOOD_PDF if p.suffix == ".pdf" else b"text")
        paths[name] = p
    for name, p in paths.items():
        when = current + 100 if name == "cvabcdef12-fill.pdf" else current - 100
        if name in ("cvabcdef12.pdf", "cvabcdef12.tex"):
            when = current
        os.utime(p, (when, when))
    return paths


def test_prune_preserves_current_record_and_live_session_files(tmp_path):
    from tailoring.build_artifacts import prune_resume_builds

    now = time.time()
    paths = _times(tmp_path, now)
    record = {"id": 7, "pdf_path": "",
              "data": json.dumps({"versions": [{"pdf": "cvabcdef12-plan.pdf"}]})}
    live = SimpleNamespace(
        jobname="cvabcdef12",
        assembled=SimpleNamespace(pdf_path=paths["cvabcdef12-live.pdf"],
                                  compile=SimpleNamespace(tex_path=tmp_path / "cvabcdef12-live.tex")),
    )

    prune_resume_builds(tmp_path, [record], live)

    for name in ("cvabcdef12-fit0.pdf", "cvabcdef12-plan.aux", "cvabcdef12-polish.log",
                 "cvabcdef12-check.tex", "cvabcdef12-live.out", "cvabcdef12.aux"):
        assert not paths[name].exists(), name
    for name in ("cvabcdef12.pdf", "cvabcdef12.tex", "cvabcdef12-plan.pdf",
                 "cvabcdef12-live.pdf", "cvabcdef12-fill.pdf", "cv-7.pdf"):
        assert paths[name].exists(), name


def test_after_build_prunes_even_when_no_overlap_question_is_needed(tmp_path):
    from ui.session import WebIntake

    now = time.time()
    paths = _times(tmp_path, now)
    s = object.__new__(WebIntake)
    s.workdir, s.jobname = tmp_path, "cvabcdef12"
    s.records = SimpleNamespace(list=lambda limit: [])
    s.overlap_ask, s.choice_ask = {}, None
    s.assembled = SimpleNamespace(pdf_path=paths["cvabcdef12.pdf"],
                                  compile=SimpleNamespace(tex_path=paths["cvabcdef12.tex"]))

    s._after_build()

    assert not paths["cvabcdef12-fit0.pdf"].exists()
    assert paths["cvabcdef12.pdf"].exists() and paths["cvabcdef12.tex"].exists()


def test_apply_check_surfaces_the_disk_full_error(tmp_path):
    from ui.session import WebIntake

    res = SimpleNamespace(ok=False, pages=None, overfull_count=0, error=DISK_FULL_ERROR)
    s = object.__new__(WebIntake)
    s.lock = threading.RLock()
    s.assembled = SimpleNamespace(profile_used={"identity": {}},
                                  compile=SimpleNamespace(overfull_count=0), fast_build=False)
    s._full_compile = lambda: ("tex", res)
    s._page_refs = lambda: []
    s._pdf_v = 0
    s.jobname = "cv"

    out = s.apply_check()

    assert out["ok"] is False and out["error"] == DISK_FULL_ERROR


def test_engine_start_runs_the_build_prune(monkeypatch):
    import ui.app as app

    calls = []
    monkeypatch.setattr(app, "_prune_cv_build", lambda: calls.append("prune"))
    monkeypatch.setattr(app, "_brain", lambda: None)
    monkeypatch.setattr(app, "start_auto_updater", lambda: None)
    monkeypatch.setattr(app, "start_notify_loop", lambda: None)
    monkeypatch.setattr(app, "_start_feed_download", lambda: None)
    monkeypatch.setattr(app.app, "run", lambda **kwargs: None)
    monkeypatch.setenv("TAILOR_SERVER_ONLY", "1")
    monkeypatch.setenv("TAILOR_PORT", "57991")

    app.main()

    assert calls == ["prune"]
