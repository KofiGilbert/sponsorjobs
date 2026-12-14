"""The exact line checker (tailoring/livefit.py): TeX itself says how many lines a bullet sets in.

The core test builds a resume in every one of the 16 templates (a made-up person, plus texts cut
right at the 1-to-2 and 2-to-3 line edges, with and without bold metrics), compiles it the normal
way, and checks that for EVERY bullet the checker's line count equals the line count on the real
PDF. Then the fallbacks, the watchdog, the fast compile and the font-size trap.
"""

from __future__ import annotations

import json
import re
import statistics
import time
from collections import Counter
from pathlib import Path

import pytest

from conftest import requires_latex
from livefit_people import EDGE, person
from tailoring import livefit as L
from tailoring.assembler import extract_preamble, render_cv
from tailoring.compiler import compile_tex

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = sorted((ROOT / "config" / "templates").glob("*.json"))
BASE = ("Partnered with finance and operations leaders to design weekly forecasting reviews that "
        "replaced four spreadsheets with one shared model and a short written summary for "
        "executives").split()


def _manifest(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _preamble(m: dict) -> str:
    return extract_preamble((ROOT / m["tex"]).read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- pure logic

def test_clean_text_is_one_line_without_invisible_characters():
    assert L.clean_text("Built  dash\u200bboards\nfor\t120\x07 stores ") == "Built dashboards for 120 stores"
    assert L.clean_text(None) == ""


def test_the_checker_escapes_exactly_like_the_page():
    """The TeX the checker measures is byte for byte the \\item line the renderer writes, for
    special characters, quotes, accents, bold metrics and AI-tell dashes alike."""
    texts = EDGE + ["Grew revenue 40% \u2014 from $2M to $2.8M in May 2024", "Plain words"]
    for bold in (False, True):
        p = person(bold_metrics=bold)
        p["experience"][0]["roles"][0]["bullets"] = list(texts)
        m = _manifest(ROOT / "config" / "templates" / "software.json")
        tex = render_cv(_preamble(m), p, m["sections"], headings=m.get("headings"))
        items = [ln.strip() for ln in tex.splitlines() if ln.strip().startswith("\\item ")]
        for t in texts:
            assert "\\item " + L.bullet_tex(t, bold) in items, t


def test_prefix_lengths_map_back_to_what_was_pasted():
    raw = "Built  dash\u200bboards\nfor  120 stores"
    clean = L.clean_text(raw)
    assert raw[: L.orig_prefix_len(raw, clean.index("boards") + 6)] == "Built  dash\u200bboards"
    assert L.orig_prefix_len(raw, len(clean)) == len(raw)
    assert L.orig_prefix_len(raw, 0) == 0


def test_free_lines_come_from_the_fill_probe():
    log = "x\nTAILORFILL=740.5pt:775.05315pt\n"
    assert L.fill_from_log(log, 12.0) == {"used_pt": 740.5, "total_pt": 775.05, "free_lines": 2}
    assert L.fill_from_log("", 12.0)["free_lines"] == 0
    # A page restored from storage has no log, only its fill ratio.
    assert L.fill_from_log("", 12.0, 0.9, 775.0)["free_lines"] == 6


def test_a_bullet_may_grow_to_two_lines_and_keeps_what_it_has():
    assert L.BULLET_MAX_LINES == 2
    assert L.allowed_lines(1, 5) == 2          # room on the page, but never a paragraph
    assert L.allowed_lines(1, 0) == 1          # a full page: no growth
    assert L.allowed_lines(2, 5) == 2
    assert L.allowed_lines(3, 5) == 3          # the person's own long bullet keeps its lines
    assert L.allowed_lines(3, 0) == 3


def test_page_bullets_follow_the_template_order():
    m = _manifest(ROOT / "config" / "templates" / "software.json")
    got = L.page_bullets(person(), m["sections"])
    assert [b["section"] for b in got][:1] == ["projects"]          # projects before experience
    assert {b["section"] for b in got} == {"projects", "experience", "extracurricular"}
    assert got[1]["org"] == "Northwind Retail" and got[1]["index"] == 0
    phd = _manifest(ROOT / "config" / "templates" / "phd.json")
    order = [b["section"] for b in L.page_bullets(person(), phd["sections"])]
    assert order.index("experience") < order.index("extracurricular") < order.index("projects")


def test_section_rules_name_allowed_required_and_present():
    m = _manifest(ROOT / "config" / "templates" / "software.json")
    p = person()
    p.pop("extracurricular")
    rules = {r["key"]: r for r in L.section_rules(m, p, chk=None, free_lines=2)}
    assert rules["projects"]["required"] and rules["projects"]["present"]
    assert not rules["summary"]["allowed"] and "doesn't have a Summary" in rules["summary"]["reason"]
    ex = rules["extracurricular"]
    assert ex["allowed"] and not ex["present"] and ex["label"] == "Activities & Honors"
    assert ex["est_lines"] > 2 and "free line" in ex["reason"]


# --------------------------------------------------------------------------- the real thing

def _edge_texts(chk) -> list[str]:
    """Texts cut at the edges: the longest that still sets in N lines and the shortest that takes
    N+1, for N = 1 and 2, grown word by word and then character by character."""
    out = []
    words = BASE * 2
    for target in (1, 2):
        prev, k = "", 0
        for k in range(1, len(words) + 1):
            t = " ".join(words[:k])
            if L.measure_many(chk, [("bullet", L.bullet_tex(t))])[0].lines > target:
                break
            prev = t
        w, lo = words[k - 1], prev
        for c in range(1, len(w) + 1):
            t = prev + " " + w[:c]
            if L.measure_many(chk, [("bullet", L.bullet_tex(t))])[0].lines > target:
                out += [lo, t]
                break
            lo = t
    return out


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """Every template, with and without bold metrics, compiled the normal way."""
    if not _latex():
        pytest.skip("no pdflatex")
    work = tmp_path_factory.mktemp("livefit")
    out = []
    for path in TEMPLATES:
        m = _manifest(path)
        pre = _preamble(m)
        chk = L.get_checker(pre, work)
        assert chk is not None and chk.kind == "warm"
        edges = _edge_texts(chk)
        for bold in (False, True):
            p = person(bold_metrics=bold)
            p["experience"][1]["roles"][0]["bullets"] += edges
            res = compile_tex(render_cv(pre, p, m["sections"], probe=True, headings=m.get("headings")),
                              work, jobname=f"cv-{m['name']}-{int(bold)}")
            out.append({"m": m, "pre": pre, "chk": chk, "p": p, "bold": bold, "res": res,
                        "edges": edges})
    yield out
    L.shutdown_all()


def _latex() -> bool:
    try:
        from tailoring.compiler import find_pdflatex
        find_pdflatex()
        return True
    except FileNotFoundError:
        return False


@requires_latex
def test_every_bullet_in_every_template_matches_the_real_pdf(built):
    """THE acceptance test: the checker's line count equals the compiled PDF's for every bullet,
    in all 16 templates, including texts at the fuzzy 1-to-2 and 2-to-3 line edges."""
    assert len({b["m"]["name"] for b in built}) == 16
    checked, wrong = 0, []
    for b in built:
        res = b["res"]
        assert res.ok and res.pages == 1, b["m"]["name"]
        pm = L.page_lines(res.pdf_path)
        bullets = L.page_bullets(b["p"], b["m"]["sections"])
        spans = L.locate(pm.lines, [x["text"] for x in bullets])
        fits = L.measure_many(b["chk"], [("bullet", L.bullet_tex(x["text"], b["bold"]))
                                         for x in bullets])
        for x, sp, f in zip(bullets, spans, fits):
            assert sp is not None, (b["m"]["name"], x["text"][:50])
            assert not f.error, f.error
            checked += 1
            if sp[1] - sp[0] + 1 != f.lines:
                wrong.append((b["m"]["name"], b["bold"], sp[1] - sp[0] + 1, f.lines, x["text"][:60]))
    assert not wrong, wrong
    assert checked >= 16 * 2 * 10


@requires_latex
def test_the_edge_texts_really_sit_on_the_fuzzy_edge(built):
    """The 'still one line' edge text is wider than the line at its natural size (TeX squeezes
    it): exactly the case a width estimate gets wrong."""
    b = built[0]
    one, two = b["edges"][0], b["edges"][1]
    f1, f2 = L.measure_many(b["chk"], [("bullet", L.bullet_tex(one)), ("bullet", L.bullet_tex(two))])
    assert f1.lines == 1 and f2.lines == 2
    assert f1.last_pt / f1.width_pt > 1.0


@requires_latex
def test_the_body_font_is_the_size_the_template_asks_for(built):
    """The font-size trap: T1 Computer Modern silently sets an in-between size (10.5pt) at the
    next available one (10.95pt). Every template asks for article's 10pt and gets 10pt."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    for b in built:
        cls = re.search(r"\\documentclass(?:\[([^\]]*)\])?", b["pre"])
        asked = float((re.search(r"(\d+(?:\.\d+)?)pt", cls.group(1) or "") or [None, "10"])[1])
        assert "substituted" not in re.sub(r"Package xcolor Info:.*", "", b["res"].log)
        doc = pdfium.PdfDocument(str(b["res"].pdf_path))
        try:
            tp = doc[0].get_textpage()
            sizes = Counter(round(raw.FPDFText_GetFontSize(tp.raw, i), 2)
                            for i in range(tp.count_chars()) if tp.get_text_range(i, 1).isalpha())
        finally:
            doc.close()
        body_bp = sizes.most_common(1)[0][0]
        assert abs(body_bp - asked * 72 / 72.27) < 0.02, (b["m"]["name"], body_bp, asked)


@requires_latex
def test_room_on_the_last_line_matches_the_page(built):
    b = built[0]
    pm = L.page_lines(b["res"].pdf_path)
    right = L.right_edge(pm)
    bullets = L.page_bullets(b["p"], b["m"]["sections"])
    spans = L.locate(pm.lines, [x["text"] for x in bullets])
    fits = L.measure_many(b["chk"], [("bullet", L.bullet_tex(x["text"])) for x in bullets])
    for x, sp, f in zip(bullets, spans, fits):
        if f.lines >= 2:                     # a ragged last line: room is the gap to the margin
            assert abs(f.room_pt - (right - pm.lines[sp[1]].x1)) < 4.0, x["text"][:40]


@requires_latex
def test_fit_chars_is_the_longest_prefix_that_fits(built):
    chk = built[0]["chk"]
    text = " ".join(BASE * 3)
    r = L.fit_check(chk, text, 1)
    assert not r["fits"] and r["lines"] >= 2 and 0 < r["fit_chars"] < len(text)
    head = text[: r["fit_chars"]]
    nxt = text[: text.find(" ", r["fit_chars"] + 1) if " " in text[r["fit_chars"] + 1:] else len(text)]
    assert L.fit_check(chk, head, 1)["fits"]
    assert not L.fit_check(chk, nxt, 1)["fits"]
    ok = L.fit_check(chk, "Short bullet", 1)
    assert ok["fits"] and ok["fit_chars"] == len("Short bullet") and ok["room_pt"] > 400


@requires_latex
def test_user_text_is_only_ever_text(built):
    """Escaped like the page, so no command in the text runs: no file is read, no shell."""
    chk = built[0]["chk"]
    for t in ("\\input{/etc/passwd} \\write18{touch /tmp/x} \\def\\x{y}", "100% & $5 # _ ~ ^ { }",
              "caf\u00e9 \u00fcber na\u00efve \u2019quoted\u2019 \u201cfine\u201d"):
        f = L.measure_many(chk, [("bullet", L.bullet_tex(t))])[0]
        assert f.lines == 1 and not f.error, (t, f.error)


@requires_latex
def test_a_character_tex_cannot_set_is_reported_and_the_checker_lives_on(built):
    chk = built[0]["chk"]
    f = L.measure_many(chk, [("bullet", L.bullet_tex("Shipped it \U0001F680 fast"))])[0]
    assert f.error                          # the real compile would fail on it too
    assert not L.fit_check(chk, "Shipped it \U0001F680 fast", 3)["fits"]
    assert L.measure_many(chk, [("bullet", L.bullet_tex("Still answering"))])[0].lines == 1


@requires_latex
def test_the_warm_checker_is_fast(built):
    chk = built[0]["chk"]
    times = []
    for i in range(200):
        t0 = time.perf_counter()
        L.fit_check(chk, f"Built dashboards for {i} stores and regional managers with SQL and "
                         f"Python, cutting weekly reporting time", 1)
        times.append((time.perf_counter() - t0) * 1000)
    assert statistics.median(times) < 20.0, statistics.median(times)


@requires_latex
def test_the_watchdog_restarts_a_dead_or_hung_checker(tmp_path):
    pre = _preamble(_manifest(TEMPLATES[0]))
    chk = L.WarmChecker(pre, tmp_path)
    chk.start()
    try:
        chk.proc.kill()
        chk.proc.wait(5)
        assert chk.query([("bullet", "After a crash")])[0].lines == 1      # restarted
        assert chk.restarts >= 1
        chk.QUERY_TIMEOUT = 0.5
        t0 = time.monotonic()
        with pytest.raises(L.CheckerError):
            chk.query([("bullet", "\\loop\\iftrue\\repeat")])               # never answers
        assert time.monotonic() - t0 < 10
        assert chk.query([("bullet", "After a hang")])[0].lines == 1
    finally:
        chk.close()
    assert not chk.alive()


@requires_latex
def test_the_one_shot_fallback_agrees_with_the_warm_checker(built, tmp_path):
    b = built[0]
    one = L.OneShotChecker(b["pre"], tmp_path)
    texts = [L.bullet_tex(t) for t in b["edges"] + EDGE]
    warm = b["chk"].query([("bullet", t) for t in texts])
    cold = one.query([("bullet", t) for t in texts])
    assert [f.lines for f in warm] == [f.lines for f in cold]
    assert [round(f.last_pt, 2) for f in warm] == [round(f.last_pt, 2) for f in cold]


@requires_latex
def test_forced_modes_pick_the_fallback(monkeypatch, tmp_path):
    pre = _preamble(_manifest(TEMPLATES[0]))
    monkeypatch.setenv("LIVEFIT_MODE", "oneshot")
    assert L.get_checker(pre, tmp_path).kind == "oneshot"
    monkeypatch.setenv("LIVEFIT_MODE", "pdf")
    assert L.get_checker(pre, tmp_path) is None


@requires_latex
def test_idle_checkers_are_reaped(tmp_path):
    pre = _preamble(_manifest(TEMPLATES[0]))
    chk = L.WarmChecker(pre, tmp_path)
    chk.start()
    chk.last_used -= 3600
    assert L.reap_idle(60) >= 1
    assert not chk.alive()


@requires_latex
def test_the_fast_compile_makes_the_same_page(tmp_path):
    """The precompiled-preamble compile and the normal one put every character in the same place."""
    import pypdfium2 as pdfium
    m = _manifest(ROOT / "config" / "templates" / "software.json")
    pre = _preamble(m)
    tex = render_cv(pre, person(), m["sections"], probe=True, headings=m.get("headings"))
    full = compile_tex(tex, tmp_path / "full", jobname="cv")
    fast = L.fast_compile(tex, pre, tmp_path / "fast", jobname="cv")
    assert fast.ok and fast.pages == 1 and getattr(fast, "fast", False)
    assert fast.fill_ratio == full.fill_ratio and fast.overfull_count == full.overfull_count

    def boxes(p):
        doc = pdfium.PdfDocument(str(p))
        try:
            tp = doc[0].get_textpage()
            return [(tp.get_text_range(i, 1), tuple(round(v, 2) for v in tp.get_charbox(i)))
                    for i in range(tp.count_chars())]
        finally:
            doc.close()
    assert boxes(full.pdf_path) == boxes(fast.pdf_path)
    # The format is cached: a second compile builds nothing new.
    fmts = list((tmp_path / "fast" / ".livefit" / "fmt").glob("*.fmt"))
    assert len(fmts) == 1
    again = L.fast_compile(tex, pre, tmp_path / "fast", jobname="cv2")
    assert again.ok and list((tmp_path / "fast" / ".livefit" / "fmt").glob("*.fmt")) == fmts


@requires_latex
def test_page_map_gives_every_bullet_its_line_boxes(built):
    b = built[0]
    pm = L.page_lines(b["res"].pdf_path)
    assert 600 < pm.width < 620 and 780 < pm.height < 800            # US Letter
    bullets = L.page_bullets(b["p"], b["m"]["sections"])
    spans = L.locate(pm.lines, [x["text"] for x in bullets])
    for sp in spans:
        boxes = L.line_boxes(pm, sp)
        assert boxes and all(w > 0 and 6 < h < 14 for _x, _y, w, h in boxes)
        ys = [y for _x, y, _w, _h in boxes]
        assert ys == sorted(ys)                                    # top to bottom
    assert abs(L.baseline_from_page(pm) - 12.0) < 0.2
