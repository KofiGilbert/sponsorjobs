"""Template previews ship inside the installed app, so a new account never sees blank template
cards (2026-12-18). On a fresh data folder every template used to compile on first view, all at
once, and the Resumes page showed white cards for about 11 seconds.

The shipped files are named by the same key as the cache, which hashes the template's .tex, so a
changed template must never pick up an old shipped picture."""
from __future__ import annotations

import threading
import time

import pytest

import ui.app as app
import tailoring.assembler as asm
import tailoring.preview as preview


@pytest.fixture
def dirs(tmp_path, monkeypatch):
    work, shipped = tmp_path / "cv", tmp_path / "shipped"
    shipped.mkdir()
    monkeypatch.setattr(app, "WORKDIR", work)
    monkeypatch.setenv("TAILOR_SHIPPED_PREVIEWS", str(shipped))
    return work, shipped


def _ship(shipped, name, pdf=b"%PDF-shipped", png=b"\x89PNG-shipped-440", png600=b"\x89PNG-shipped-600"):
    _tex, tname, _p, _s, _h, key = app._template_preview_spec(name)
    stem = f"preview-{tname}-{key}"
    (shipped / f"{stem}.pdf").write_bytes(pdf)
    (shipped / f"{stem}.png").write_bytes(png)
    (shipped / f"{stem}-600.png").write_bytes(png600)
    return stem


def _no_compile(*a, **k):
    raise AssertionError("compiled although a shipped preview matches")


def _no_render(*a, **k):
    raise AssertionError("rendered although a shipped picture matches")


def test_a_shipped_preview_is_used_without_compiling(dirs, monkeypatch):
    work, shipped = dirs
    stem = _ship(shipped, "software")
    monkeypatch.setattr(asm, "assemble_cv", _no_compile)
    monkeypatch.setattr(preview, "render_thumbnail_png", _no_render)
    pdf = app._template_preview_pdf("software")
    assert pdf == work / f"{stem}.pdf" and pdf.read_bytes() == b"%PDF-shipped"
    png = app._template_thumb_png("software", 440)
    assert png == work / f"{stem}.png" and png.read_bytes() == b"\x89PNG-shipped-440"


def test_the_thumb_endpoint_serves_the_shipped_picture(dirs, monkeypatch):
    _work, shipped = dirs
    _ship(shipped, "data")
    monkeypatch.setattr(asm, "assemble_cv", _no_compile)
    monkeypatch.setattr(preview, "render_thumbnail_png", _no_render)
    r = app.app.test_client().get("/api/templates/data/thumb.png")
    assert r.status_code == 200 and r.mimetype == "image/png"
    assert r.data == b"\x89PNG-shipped-440"


def test_the_more_templates_width_ships_too(dirs, monkeypatch):
    work, shipped = dirs
    stem = _ship(shipped, "data")
    monkeypatch.setattr(asm, "assemble_cv", _no_compile)
    monkeypatch.setattr(preview, "render_thumbnail_png", _no_render)
    png = app._template_thumb_png("data", 600)
    assert png == work / f"{stem}-600.png" and png.read_bytes() == b"\x89PNG-shipped-600"


def test_other_widths_render_from_the_shipped_pdf(dirs, monkeypatch):
    work, shipped = dirs
    stem = _ship(shipped, "data")
    monkeypatch.setattr(asm, "assemble_cv", _no_compile)
    made = []

    def fake_render(pdf, png, width=440, dpi=220):
        made.append((pdf.name, width))
        png.write_bytes(b"png")
        return str(png)
    monkeypatch.setattr(preview, "render_thumbnail_png", fake_render)
    png = app._template_thumb_png("data", 1200)
    assert png == work / f"{stem}-1200.png" and made == [(f"{stem}.pdf", 1200)]


def test_a_changed_template_never_uses_the_old_shipped_preview(dirs, monkeypatch):
    work, shipped = dirs
    old_stem = _ship(shipped, "software")
    real = app._load_template
    monkeypatch.setattr(app, "_load_template", lambda n: (real(n)[0] + "\n% edited\n", real(n)[1]))
    built = []

    def fake_assemble(tex, profile, jd, llm, workdir, jobname, **k):
        built.append(jobname)
        (workdir / f"{jobname}.pdf").write_bytes(b"%PDF-fresh")
    monkeypatch.setattr(asm, "assemble_cv", fake_assemble)
    pdf = app._template_preview_pdf("software")
    assert pdf.stem != old_stem and built == [pdf.stem]
    assert pdf.read_bytes() == b"%PDF-fresh"
    assert not (work / f"{old_stem}.pdf").exists()


def test_the_cache_wins_over_the_shipped_file(dirs, monkeypatch):
    work, shipped = dirs
    stem = _ship(shipped, "software")
    work.mkdir()
    (work / f"{stem}.pdf").write_bytes(b"%PDF-cached")
    assert app._template_preview_pdf("software").read_bytes() == b"%PDF-cached"


def test_one_template_compiles_once_when_asked_twice_at_the_same_time(dirs, monkeypatch):
    calls = []

    def slow_assemble(tex, profile, jd, llm, workdir, jobname, **k):
        calls.append(jobname)
        time.sleep(0.3)
        workdir.mkdir(parents=True, exist_ok=True)
        (workdir / f"{jobname}.pdf").write_bytes(b"%PDF-x")
    monkeypatch.setattr(asm, "assemble_cv", slow_assemble)
    out = []
    ts = [threading.Thread(target=lambda: out.append(app._template_preview_pdf("banking"))) for _ in range(3)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert len(calls) == 1 and len(out) == 3 and all(p and p.exists() for p in out)


def test_warm_up_goes_one_template_at_a_time_featured_first(monkeypatch):
    monkeypatch.setattr(app, "_templates", lambda: [
        {"name": "zeta", "featured": False, "order": 1},
        {"name": "beta", "featured": True, "order": 5},
        {"name": "alpha", "featured": True, "order": 2},
    ])
    seen, busy = [], []

    def fake_thumb(name, w=440, **k):
        busy.append(1)
        assert len(busy) == 1, "two previews at once"
        seen.append((name, w))
        busy.pop()
        return "ok"
    monkeypatch.setattr(app, "_template_thumb_png", fake_thumb)
    assert app.warm_template_previews() == 0
    assert seen == [("alpha", 440), ("alpha", 600), ("beta", 440), ("beta", 600),
                    ("zeta", 440), ("zeta", 600)]


def test_prerender_check_names_the_templates_with_no_shipped_preview(dirs, monkeypatch):
    _work, shipped = dirs
    monkeypatch.setattr(app, "_templates", lambda: [{"name": "software"}, {"name": "data"}])
    _ship(shipped, "software")
    assert app.prerender_template_previews(check=True) == ["data"]
    _ship(shipped, "data")
    assert app.prerender_template_previews(check=True) == []


def test_prerender_writes_each_pdf_and_picture_under_the_runtime_key(dirs, monkeypatch, tmp_path):
    _work, shipped = dirs
    monkeypatch.setattr(app, "_templates", lambda: [{"name": "software"}])
    (shipped / "preview-software-stale00000.pdf").write_bytes(b"old")

    def fake_assemble(tex, profile, jd, llm, workdir, jobname, **k):
        (workdir / f"{jobname}.pdf").write_bytes(b"%PDF-built")

    def fake_render(pdf, png, width=440, dpi=220):
        png.write_bytes(b"png%d" % width)
        return str(png)
    monkeypatch.setattr(asm, "assemble_cv", fake_assemble)
    monkeypatch.setattr(preview, "render_thumbnail_png", fake_render)
    assert app.prerender_template_previews() == []
    *_, key = app._template_preview_spec("software")
    names = sorted(p.name for p in shipped.iterdir())
    assert names == [f"preview-software-{key}-600.png", f"preview-software-{key}.pdf",
                     f"preview-software-{key}.png"]
    assert app.prerender_template_previews(check=True) == []


def test_the_release_build_ships_and_checks_the_previews():
    from pathlib import Path
    wf = (Path(app.ROOT) / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    pre = wf.index("--prerender-previews")
    assert "--prerender-previews --check" in wf
    # after the bundled LaTeX is inside the engine, before the installer is built
    assert wf.index("Put the LaTeX inside the engine") < pre < wf.index("npx electron-builder")
