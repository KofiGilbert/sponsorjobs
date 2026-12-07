"""A STUB of the live-fit engine's contract, for tests and design screenshots only.

The resume workspace (ui/static/resume_workspace.js) is built against the engine's API on the
``feat/live-fit-engine`` branch:

    GET  /api/session/layout      the page's geometry: bullets and their line boxes, fill, sections
    POST /api/session/fit         does this text fit the bullet's lines (fast, saves nothing)
    GET  /api/session/apply_check every line that stops Apply, named
    GET  /api/cv.png              page 1 as a PNG

Until that engine is merged, ``install(app)`` adds stand-ins for any of these routes the app
does not have yet. They read the REAL compiled PDF (``pdftotext -bbox-layout`` for the line
boxes, ``pdftoppm`` for the picture), so boxes sit on the real page; only the fit is an estimate
(a greedy word wrap at the bullet's measured characters per point), where the engine asks TeX.
Never imported by the product.
"""
from __future__ import annotations

import html
import re
import subprocess
import tempfile
from pathlib import Path

PAGE_W, PAGE_H = 612.0, 792.0

# Knobs a test can set on ``app.config``:
#   STUB_FREE_LINES   force fill.free_lines (else measured from the page's last line)
#   STUB_PROBLEMS     a list of problems /apply_check returns
#   STUB_FIT_SLACK    characters of slack per bullet (default 0)
#   STUB_NO_LAYOUT    answer /api/session/layout with a plain 404 (an older engine)
# POST /api/_stub/config {free_lines, problems, no_layout} sets them from a browser test.


def _norm_words(text: str) -> list[str]:
    t = html.unescape(str(text or "")).replace("ﬁ", "fi").replace("ﬂ", "fl")
    t = t.replace("’", "'").replace("‘", "'")
    return [w for w in re.split(r"[^a-z0-9]+", t.lower()) if w]


def _pdf_lines(pdf: Path) -> list[dict]:
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "bb.html"
        subprocess.run(["pdftotext", "-f", "1", "-l", "1", "-bbox-layout", str(pdf), str(out)],
                       check=True, capture_output=True, timeout=20)
        raw = out.read_text(encoding="utf-8", errors="replace")
    lines = []
    for m in re.finditer(r'<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</line>',
                         raw, re.S):
        words = [(float(a), float(b), float(c), float(d), html.unescape(w)) for a, b, c, d, w in re.findall(
            r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</word>', m.group(5))]
        if not words:
            continue
        lines.append({"x0": float(m.group(1)), "y0": float(m.group(2)), "x1": float(m.group(3)),
                      "y1": float(m.group(4)), "words": words,
                      "text": " ".join(w[4] for w in words)})
    return lines


def _page_bullets(payload: dict) -> list[dict]:
    """Every bullet the page can show, with its ref, section and org, from the session payload."""
    p = payload.get("preview") or {}
    shown = {it.get("pos"): bool(it.get("shown")) for it in ((payload.get("choices") or {}).get("items") or [])}
    projects = p.get("projects") or []
    out = []
    for gi, x in enumerate(projects):
        if shown.get(f"proj-{gi}", True):
            for bi, t in enumerate(x.get("bullets") or []):
                out.append({"ref": f"g{gi}-r0-b{bi}", "section": "projects", "org": x.get("org") or "", "index": bi, "text": t})
    for ei, x in enumerate(p.get("experience") or []):
        for ri, r in enumerate(x.get("roles") or [x]):
            if shown.get(f"exp-{ei}-{ri}", True):
                for bi, t in enumerate(r.get("bullets") or []):
                    out.append({"ref": f"g{len(projects) + ei}-r{ri}-b{bi}", "section": "experience",
                                "org": x.get("org") or "", "index": bi, "text": t})
    for xi, x in enumerate(p.get("extracurricular") or []):
        for bi, t in enumerate(x.get("bullets") or []):
            out.append({"ref": f"x{xi}-b{bi}", "section": "extracurricular", "org": x.get("title") or "", "index": bi, "text": t})
    return out


def _wrap(words: list[str], cap: float) -> int:
    """Greedy wrap: how many lines ``words`` take at ``cap`` characters a line."""
    n, cur = 1, 0.0
    for w in words:
        add = len(w) + (1 if cur else 0)
        if cur and cur + add > cap:
            n, cur = n + 1, float(len(w))
        else:
            cur += add
    return n


def layout_for(payload: dict, pdf: Path, free_override=None, app_extra_allowed=("awards",)) -> dict:
    lines = _pdf_lines(pdf)
    starts = [i for i, ln in enumerate(lines) if ln["text"].startswith("•")]
    text_x = min((ln["words"][1][0] for i in starts for ln in [lines[i]] if len(ln["words"]) > 1), default=45.0)
    right = max((ln["x1"] for ln in lines), default=PAGE_W - 20)
    full_w = right - text_x
    bullets = []
    used = set()
    for b in _page_bullets(payload):
        want = _norm_words(b["text"])[:5]
        hit = None
        for i in starts:
            if i in used:
                continue
            if _norm_words(lines[i]["text"])[:5] == want:
                hit = i
                break
        if hit is None:
            continue
        used.add(hit)
        group = [lines[hit]]
        j = hit + 1
        while j < len(lines):
            ln = lines[j]
            if ln["text"].startswith("•") or ln["x0"] < text_x - 4:
                break
            if ln["x0"] > 300:            # a date or place set on the right of the next entry
                j += 1
                continue
            group.append(ln)
            j += 1
        boxes = []
        for k, ln in enumerate(group):
            x0 = ln["words"][1][0] if k == 0 and len(ln["words"]) > 1 else ln["x0"]
            boxes.append([round(x0, 2), round(ln["y0"], 2), round(ln["x1"] - x0, 2), round(ln["y1"] - ln["y0"], 2)])
        chars = sum(len(" ".join(w[4] for w in (ln["words"][1:] if k == 0 else ln["words"]))) for k, ln in enumerate(group))
        width = sum(bx[2] for bx in boxes) or 1.0
        cpp = chars / width                      # characters per point, this bullet's own type
        nlines = len(boxes)
        last_w = boxes[-1][2]
        bullets.append({**b, "lines": boxes, "budget_lines": nlines, "max_lines": nlines,
                        "room_pt": round(max(0.0, full_w - last_w), 2), "_cpp": cpp, "_full_w": full_w})
    bottom = max((ln["y1"] for ln in lines), default=PAGE_H)
    line_h = 12.0
    free = int(max(0.0, (PAGE_H - 24 - bottom)) // line_h) if free_override is None else int(free_override)
    tpl = list(payload.get("template_sections") or [])
    labels = {"education": "Education", "skills": "Skills", "projects": "Projects", "experience": "Experience",
              "extracurricular": "Activities", "interests": "Interests", "summary": "Summary",
              "awards": "Awards", "publications": "Publications", "volunteering": "Volunteering"}
    pv = payload.get("preview") or {}
    present = {k for k in tpl if pv.get(k)}
    sections = []
    extra_allowed = set(app_extra_allowed or ())
    for k in tpl + [x for x in ("summary", "awards", "publications") if x not in tpl]:
        allowed = k in tpl or k in extra_allowed
        est = 3 if k in ("awards", "publications") else 2
        reason = ""
        if k in present:
            reason = "Already on your resume."
        elif not allowed:
            reason = "This template does not have it."
        elif free < est:
            reason = f"Needs about {est} lines. The page is full, so hide or shorten lines first."
        sections.append({"key": k, "label": labels.get(k, k.title()), "present": k in present,
                         "allowed": allowed, "required": k in ("experience", "education"),
                         "est_lines": est, "reason": reason,
                         **({"templates": ["Academic", "Research"]} if not allowed else {})})
    sections.sort(key=lambda x: (x["present"], not x["allowed"]))
    return {"ok": True, "png": f"/api/cv.png?job={pdf.stem}&dpi=144",
            "page": {"w_pt": PAGE_W, "h_pt": PAGE_H},
            "fill": {"used_pt": round(bottom - 20, 1), "total_pt": PAGE_H - 44, "free_lines": free},
            "bullets": bullets, "sections": sections, "custom": False, "checker": "stub"}


def fit_text(bullet: dict, text: str, slack: int = 0) -> dict:
    words = str(text or "").split()
    cap = bullet["_full_w"] * bullet["_cpp"] + slack
    first_cap = cap - 2
    def lines_for(ws):
        if not ws:
            return 1
        return _wrap(ws, first_cap) if _wrap(ws, first_cap) == 1 else _wrap(ws, cap)
    n = lines_for(words)
    fits = n <= bullet["max_lines"]
    fit_chars = len(text or "")
    if not fits:
        k = len(words)
        while k > 0 and lines_for(words[:k]) > bullet["max_lines"]:
            k -= 1
        prefix = " ".join(words[:k])
        # the prefix's length in the ORIGINAL text (keeps the person's own spacing)
        pos, idx = 0, 0
        src = str(text or "")
        for w in words[:k]:
            idx = src.find(w, pos)
            pos = idx + len(w)
        fit_chars = pos if k else 0
        if not prefix:
            fit_chars = 0
    return {"ok": True, "lines": n, "max_lines": bullet["max_lines"], "fits": fits,
            "room_pt": bullet["room_pt"], "fit_chars": fit_chars}


def install(app) -> list[str]:
    """Add the contract's routes the app lacks. Returns the routes added."""
    from flask import jsonify, request, send_file
    import ui.app as A

    have = {r.rule for r in app.url_map.iter_rules()}
    added = []

    def _pdf_of(s) -> Path:
        return A.WORKDIR / f"{s.jobname}.pdf"

    def _payload():
        s = A._SESSION.get("s")
        if s is None or getattr(s, "assembled", None) is None:
            return None, None
        return s, A._session_payload(s)

    if "/api/session/layout" not in have:
        def stub_layout():
            if app.config.get("STUB_NO_LAYOUT"):     # an older engine: Flask's own 404 page
                from flask import abort
                abort(404)
            s, pl = _payload()
            if s is None or not _pdf_of(s).exists():
                return jsonify({"ok": False, "error": "no resume yet"})
            lay = layout_for(pl, _pdf_of(s), app.config.get("STUB_FREE_LINES"))
            for b in lay["bullets"]:
                b.pop("_cpp", None); b.pop("_full_w", None)
            lay["png"] += f"&v={getattr(s, '_pdf_v', 0)}"
            return jsonify(lay)
        app.add_url_rule("/api/session/layout", "stub_layout", stub_layout, methods=["GET"])
        added.append("/api/session/layout")

    if "/api/session/fit" not in have:
        def stub_fit():
            s, pl = _payload()
            body = request.get_json(silent=True) or {}
            if s is None:
                return jsonify({"ok": False, "error": "no resume yet"})
            lay = layout_for(pl, _pdf_of(s), app.config.get("STUB_FREE_LINES"))
            b = next((x for x in lay["bullets"] if x["ref"] == body.get("ref")), None)
            if b is None:
                return jsonify({"ok": False, "error": "unknown line"})
            return jsonify(fit_text(b, str(body.get("text") or ""), int(app.config.get("STUB_FIT_SLACK") or 0)))
        app.add_url_rule("/api/session/fit", "stub_fit", stub_fit, methods=["POST"])
        added.append("/api/session/fit")

    if "/api/session/apply_check" not in have:
        def stub_apply_check():
            return jsonify({"ok": True, "problems": list(app.config.get("STUB_PROBLEMS") or [])})
        app.add_url_rule("/api/session/apply_check", "stub_apply_check", stub_apply_check, methods=["GET"])
        added.append("/api/session/apply_check")

    if "/api/cv.png" not in have:
        def stub_png():
            job = "".join(ch for ch in request.args.get("job", "cv") if ch.isalnum() or ch in "-_")
            dpi = max(36, min(300, int(request.args.get("dpi") or 144)))
            pdf = A.WORKDIR / f"{job}.pdf"
            if not pdf.exists():
                return jsonify({"error": "not built yet"}), 404
            import io
            with tempfile.TemporaryDirectory() as td:
                out = Path(td) / "page"
                subprocess.run(["pdftoppm", "-png", "-r", str(dpi), "-f", "1", "-l", "1", "-singlefile",
                                str(pdf), str(out)], check=True, capture_output=True, timeout=30)
                data = (Path(str(out) + ".png")).read_bytes()
            resp = send_file(io.BytesIO(data), mimetype="image/png", max_age=0)
            resp.headers["Cache-Control"] = "no-store"
            return resp
        app.add_url_rule("/api/cv.png", "stub_png", stub_png, methods=["GET"])
        added.append("/api/cv.png")
    if added and "/api/_stub/config" not in have:
        def stub_config():
            """Test knobs for the stand-ins above (free lines, Apply problems, no layout)."""
            body = request.get_json(silent=True) or {}
            for k, key in (("free_lines", "STUB_FREE_LINES"), ("problems", "STUB_PROBLEMS"),
                           ("no_layout", "STUB_NO_LAYOUT")):
                if k in body:
                    app.config[key] = body[k]
            return jsonify({"ok": True})
        app.add_url_rule("/api/_stub/config", "stub_config", stub_config, methods=["POST"])
        added.append("/api/_stub/config")
    return added
