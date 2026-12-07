"""The resume workspace's guardrail routes (ui/app.py + WebIntake.layout/fit/apply_check, the
contract the workspace UI builds on):

  GET  /api/session/layout       the page map (bullets' line boxes, budgets, free lines, sections)
  POST /api/session/fit          would this text fit this bullet (exact, read-only, fast)
  POST /api/session/bullet       the save: fast compile, still the server-side final gate
  GET  /api/cv.png               page 1 as a PNG
  GET  /api/session/apply_check  the Apply gate on the real (full) compile

A made-up person (tests/livefit_people.py) in a throwaway data folder, never the real one.
"""

from __future__ import annotations

import importlib

import pytest

from conftest import requires_latex
from intake.memory import ConversationMemory
from livefit_people import person
from tailoring import livefit as L
from ui.records import CVRecords
from ui.session import WebIntake

JD = "Data Analyst. Required skills: SQL, Python, dashboards, statistics, Tableau, Excel."


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    monkeypatch.delenv("LIVEFIT_MODE", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    yield mod
    mod._SESSION.pop("s", None)
    L.shutdown_all()


def _built(A, template_source, fake_llm, profile=None, name="software"):
    s = WebIntake(JD, template_source, fake_llm, ConversationMemory(":memory:"),
                  CVRecords(A.DB_PATH), A.WORKDIR, jobname="cvlive", palace_dir=A.WORKDIR / "p",
                  template_name=name)
    s.profile = profile or person()
    s._assemble()
    s.stage = "review"
    assert s.assembled is not None and s.assembled.ok
    A._SESSION["s"] = s
    return s


def _grow_to(chk, text: str, lines: int) -> str:
    """``text`` lengthened word by word until TeX sets it in ``lines`` lines."""
    extra = ("and partnered with finance leaders on weekly forecasting reviews for the regional "
             "sales teams across every store ").split()
    t, i = text, 0
    while L.measure_many(chk, [("bullet", L.bullet_tex(t))])[0].lines < lines:
        t += " " + extra[i % len(extra)]
        i += 1
    return t


@requires_latex
def test_layout_is_the_contract(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    lay = c.get("/api/session/layout").get_json()
    assert lay["ok"] is True and lay["checker"] == "warm" and lay["custom"] is False
    assert lay["png"] == f"/api/cv.png?job=cvlive&v={s._pdf_v}"
    assert 600 < lay["page"]["w_pt"] < 620 and 780 < lay["page"]["h_pt"] < 800
    fill = lay["fill"]
    assert fill["total_pt"] > fill["used_pt"] > 0
    assert fill["free_lines"] == int((fill["total_pt"] - fill["used_pt"]) // 12.0)
    assert lay["bullets"]
    for b in lay["bullets"]:
        assert set(b) >= {"ref", "section", "org", "index", "text", "lines", "budget_lines",
                          "max_lines", "room_pt"}
        assert b["ref"] and b["lines"] and b["budget_lines"] == len(b["lines"])
        assert b["checker_lines"] == b["budget_lines"]            # TeX agrees with the page
        assert b["max_lines"] == max(b["budget_lines"],
                                     min(b["budget_lines"] + fill["free_lines"], L.BULLET_MAX_LINES))
        for x, y, w, h in b["lines"]:
            assert 0 < x < 612 and 0 < y < 792 and w > 0 and h > 0
    refs = {b["ref"] for b in lay["bullets"]}
    assert set(s._bullet_slots()) >= refs
    keys = {x["key"]: x for x in lay["sections"]}
    assert keys["projects"]["required"] and keys["projects"]["present"]
    assert keys["summary"]["allowed"] is False and keys["summary"]["est_lines"] > 0
    assert {"key", "label", "present", "allowed", "required", "est_lines", "reason"} <= set(keys["skills"])


@requires_latex
def test_the_png_is_page_one(A, template_source, fake_llm):
    _built(A, template_source, fake_llm)
    r = A.app.test_client().get("/api/cv.png?job=cvlive&dpi=144")
    assert r.status_code == 200 and r.mimetype == "image/png"
    assert r.headers["Cache-Control"] == "no-store"
    body = r.get_data()
    assert body[:8] == b"\x89PNG\r\n\x1a\n"
    w, h = int.from_bytes(body[16:20], "big"), int.from_bytes(body[20:24], "big")
    assert (w, h) == (1224, 1584)                       # US Letter at 144 dpi
    assert A.app.test_client().get("/api/cv.png?job=../../etc/passwd").status_code == 404


def test_the_png_encoder_without_pillow(tmp_path, monkeypatch):
    """No Pillow: the plain zlib writer still makes a valid PNG."""
    import builtins
    import zlib
    from reportlab.pdfgen import canvas
    import ui.app as mod
    pdf = tmp_path / "p.pdf"
    c = canvas.Canvas(str(pdf), pagesize=(72, 36))
    c.drawString(5, 10, "hi")
    c.save()
    real_import = builtins.__import__

    def no_pil(name, *a, **k):
        if name == "PIL" or name.startswith("PIL."):
            raise ImportError("no Pillow")
        return real_import(name, *a, **k)
    monkeypatch.setattr(builtins, "__import__", no_pil)
    png = mod._pdf_page_png(pdf, 72)
    monkeypatch.setattr(builtins, "__import__", real_import)
    assert png[:8] == b"\x89PNG\r\n\x1a\n" and b"IEND" in png[-12:]
    i = png.index(b"IDAT")
    n = int.from_bytes(png[i - 4:i], "big")
    assert len(zlib.decompress(png[i + 4:i + 4 + n])) > 0


@requires_latex
def test_fit_is_exact_fast_and_saves_nothing(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    lay = c.get("/api/session/layout").get_json()
    b = lay["bullets"][1]
    v = s._pdf_v
    r = c.post("/api/session/fit", json={"ref": b["ref"], "text": b["text"]}).get_json()
    assert r["ok"] and r["fits"] and r["lines"] == b["budget_lines"]
    assert r["max_lines"] == b["max_lines"] and r["fit_chars"] == len(b["text"])
    assert r["room_pt"] == pytest.approx(b["room_pt"], abs=0.01)
    chk = s._livefit_checker()
    long = _grow_to(chk, b["text"], b["max_lines"] + 1)
    pasted = long.replace(" ", "  ", 3) + "\n"
    r = c.post("/api/session/fit", json={"ref": b["ref"], "text": pasted}).get_json()
    assert r["ok"] and r["fits"] is False and r["lines"] == b["max_lines"] + 1
    head = pasted[: r["fit_chars"]]
    assert L.fit_check(chk, head, b["max_lines"])["fits"]           # the unmarked part fits
    assert len(head) < len(pasted.rstrip())
    assert s._pdf_v == v and b["text"] in str(s.assembled.profile_used)   # nothing saved
    assert c.post("/api/session/fit", json={"ref": "nope", "text": "x"}).get_json()["ok"] is False


@requires_latex
def test_a_save_that_fits_takes_the_fast_path(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    lay = c.get("/api/session/layout").get_json()
    b = lay["bullets"][1]
    new = b["text"] + " weekly"
    v = s._pdf_v
    r = c.post("/api/session/bullet", json={"ref": b["ref"], "text": new}).get_json()
    assert r["edit_ok"] is True
    assert r["layout"]["fast"] is True and r["layout"]["version"] == v + 1
    after = next(x for x in r["layout"]["bullets"] if x["ref"] == b["ref"])
    assert after["text"] == new and after["lines"]
    bl, i = s._bullet_slots()[b["ref"]]
    assert bl[i] == new                                  # the person's words, kept as typed
    assert new in s.assembled.tex_source
    # Apply's gate compiles the page the normal way and installs that build.
    chk = c.get("/api/session/apply_check").get_json()
    assert chk["ok"] and chk["clear"] and chk["problems"] == [] and chk["pages"] == 1
    assert s.assembled.fast_build is False


@requires_latex
def test_a_save_that_adds_a_line_the_page_cannot_give_is_refused(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    lay = s.layout()
    b = lay["bullets"][2]
    too_long = _grow_to(s._livefit_checker(), b["text"], b["max_lines"] + 1)
    v, before = s._pdf_v, s.assembled.tex_source
    r = A.app.test_client().post("/api/session/bullet",
                                 json={"ref": b["ref"], "text": too_long}).get_json()
    assert r["edit_ok"] is False and b["label"] in r["edit_error"]
    assert r["edit_fit"]["lines"] == b["max_lines"] + 1
    assert s._pdf_v == v and s.assembled.tex_source == before     # nothing changed
    bl, i = s._bullet_slots()[b["ref"]]
    assert bl[i] == b["text"]
    assert r["layout"]["version"] == v


@requires_latex
def test_the_compile_is_still_the_final_gate(A, template_source, fake_llm, monkeypatch):
    """With no line checker at all (the PDF-only fallback), a save that would make two pages is
    refused by the compile, and the page on screen stays the last good one."""
    monkeypatch.setenv("LIVEFIT_MODE", "pdf")
    s = _built(A, template_source, fake_llm)
    lay = s.layout()
    assert lay["checker"] == "pdf" and all(b["lines"] for b in lay["bullets"])
    b = lay["bullets"][1]
    fit = s.fit(b["ref"], b["text"] + " more")
    assert fit["ok"] and fit["checker"] == "pdf" and fit["lines"] is None
    huge = " ".join([b["text"]] * (lay["fill"]["free_lines"] + 6))[:4900]
    v = s._pdf_v
    pdf = (A.WORKDIR / "cvlive.pdf").read_bytes()
    r = s.edit_bullet(b["ref"], huge)
    assert r["edit_ok"] is False and "second page" in r["edit_error"]
    assert s._pdf_v == v and (A.WORKDIR / "cvlive.pdf").read_bytes() == pdf


@requires_latex
def test_the_one_shot_fallback_serves_the_same_layout(A, template_source, fake_llm, monkeypatch):
    s = _built(A, template_source, fake_llm)
    warm = s.layout()
    monkeypatch.setenv("LIVEFIT_MODE", "oneshot")
    cold = s.layout(force=True)
    assert cold["checker"] == "oneshot"
    assert [b["checker_lines"] for b in cold["bullets"]] == [b["checker_lines"] for b in warm["bullets"]]
    b = cold["bullets"][0]
    assert s.fit(b["ref"], b["text"])["fits"] is True


@requires_latex
def test_apply_check_names_the_problem(A, template_source, fake_llm, monkeypatch):
    s = _built(A, template_source, fake_llm)
    assert s.apply_check()["clear"] is True
    # A page that runs onto a second page (built behind the gate's back) is named.
    used = s.assembled.profile_used
    used["experience"][0]["roles"][0]["bullets"].append(" ".join(["Long words to overflow"] * 400))
    r = s.apply_check()
    assert r["clear"] is False
    assert any(p["label"] == "The page" and "pages" in p["issue"] for p in r["problems"])


@requires_latex
def test_accept_saves_a_full_build_after_fast_edits(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    b = s.layout()["bullets"][0]
    assert s.edit_bullet(b["ref"], b["text"] + " now")["edit_ok"]
    assert s.assembled.fast_build is True
    s._ensure_full_build()
    assert s.assembled.fast_build is False and s.assembled.pdf_path.exists()


@requires_latex
def test_a_restored_page_keeps_its_map(A, template_source, fake_llm):
    """A chat reopened from storage keeps no compile log: the free lines come from its fill ratio,
    and the map, the check and the save all still work."""
    import json as _json
    from ui import builder_sessions as BS
    s = _built(A, template_source, fake_llm)
    before = s.layout()
    data = _json.loads(_json.dumps(BS.dump(s), default=str))
    r = BS.restore(data, template_source=template_source, llm=fake_llm,
                   memory=ConversationMemory(":memory:"), records=CVRecords(A.DB_PATH),
                   workdir=A.WORKDIR, palace_dir=A.WORKDIR / "p")
    assert not (getattr(r.assembled.compile, "log", "") or "")
    lay = r.layout()
    assert lay["ok"] and abs(lay["fill"]["free_lines"] - before["fill"]["free_lines"]) <= 1
    assert [b["budget_lines"] for b in lay["bullets"]] == [b["budget_lines"] for b in before["bullets"]]
    b = lay["bullets"][0]
    assert r.edit_bullet(b["ref"], b["text"] + " again")["edit_ok"] is True


@requires_latex
def test_a_bullet_never_grows_into_a_paragraph(A, template_source, fake_llm):
    """BULLET_MAX_LINES: with free lines on the page a 1-line bullet may reach 2 lines, never 3,
    by fit, by the save gate or by Apply; a bullet already 3 lines long keeps its 3."""
    s = _built(A, template_source, fake_llm)
    lay = s.layout()
    assert lay["fill"]["free_lines"] >= 5 and L.BULLET_MAX_LINES == 2
    chk = s._livefit_checker()
    one = next(b for b in lay["bullets"] if b["budget_lines"] == 1)
    assert one["max_lines"] == 2
    two = _grow_to(chk, one["text"], 2)
    three = _grow_to(chk, one["text"], 3)
    assert s.fit(one["ref"], two)["fits"] is True
    r = s.fit(one["ref"], three)
    assert r["fits"] is False and r["max_lines"] == 2 and r["lines"] == 3
    v = s._pdf_v
    st = s.edit_bullet(one["ref"], three)
    assert st["edit_ok"] is False and s._pdf_v == v
    st = s.edit_bullet(one["ref"], two)
    assert st["edit_ok"] is True
    grown = next(b for b in st["layout"]["bullets"] if b["ref"] == one["ref"])
    assert grown["budget_lines"] == 2 and grown["max_lines"] == 2
    # The person's own 3-line bullet is never squeezed: it keeps 3, and may not grow to 4.
    long3 = next(b for b in st["layout"]["bullets"] if b["budget_lines"] == 3)
    assert long3["max_lines"] == 3
    assert s.fit(long3["ref"], long3["text"])["fits"] is True
    assert s.fit(long3["ref"], _grow_to(chk, long3["text"], 4))["fits"] is False
    assert s.apply_check()["clear"] is True
