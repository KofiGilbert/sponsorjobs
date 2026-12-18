"""Read ONE attached file in a child process: text only, hidden text set apart (2026-12-17).

Run by intake/doc_safety.py as ``python -m intake.doc_worker <path> <kind>`` (the packaged app:
``SponsorJobs --parse-doc <path> <kind>``, packaging/launcher.py). It prints one JSON object on
stdout and exits. The parent gives it a timeout; this side caps its own memory and CPU, so a
hostile file (a zip bomb, a PDF that never ends, a huge image) can only take this process down,
never the app.

What comes back: {"ok": true, "text": the VISIBLE text, "hidden": the text a reader cannot see
(white on white, invisible render mode, tiny, off the page, Word's hidden runs), "pages": n,
"links": [{url, anchor}]} or {"ok": false, "error": code}. Nothing here runs code from the file,
follows a link or writes anywhere.

Kinds (decided by the parent from the file's own bytes, never its name): pdf, docx, image, text.
"""

from __future__ import annotations

import json
import os
import sys

MAX_PAGES = 30
MAX_CHARS = 200_000            # the parent keeps fewer; this only stops a runaway
MEMORY_CAP = 1536 * 1024 * 1024
CPU_SECONDS = 120

# DOCX zip guard: the archive's own numbers can lie, so every read is also capped as it streams.
ZIP_MAX_ENTRIES = 1000
ZIP_MAX_TOTAL = 60 * 1024 * 1024
ZIP_MAX_ENTRY = 25 * 1024 * 1024
ZIP_MAX_RATIO = 200

IMAGE_MAX_PIXELS = 40_000_000
OCR_MAX_PAGES = 15


def _limit_self() -> None:
    """Cap this process: address space (or data size where the OS ignores that) and CPU time."""
    try:
        import resource
    except ImportError:            # Windows: the parent's timeout is the cap
        return
    for name in ("RLIMIT_AS", "RLIMIT_DATA"):
        lim = getattr(resource, name, None)
        if lim is None:
            continue
        try:
            resource.setrlimit(lim, (MEMORY_CAP, MEMORY_CAP))
        except (ValueError, OSError):
            pass
    try:
        resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS))
    except (ValueError, OSError):
        pass
    try:
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    except (ValueError, OSError):
        pass


# ------------------------------------------------------------------------------------- PDF
def _lum(r: float, g: float, b: float) -> float:
    def ch(c):
        c = c / 255.0
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def _contrast(a: float, b: float) -> float:
    hi, lo = max(a, b), min(a, b)
    return (hi + 0.05) / (lo + 0.05)


def read_pdf(path: str) -> dict:
    import ctypes

    import pypdfium2 as pdfium
    import pypdfium2.raw as R
    try:
        pdf = pdfium.PdfDocument(path)
    except Exception as exc:                       # noqa: BLE001
        return {"ok": False, "error": "locked" if "password" in str(exc).lower() else "unreadable"}
    try:
        n = len(pdf)
        if n > MAX_PAGES:
            return {"ok": False, "error": "too_many_pages", "pages": n}
        vis_out, hid_out = [], []
        for i in range(n):
            page = pdf[i]
            pw, ph = page.get_size()
            tp = page.get_textpage()
            cnt = R.FPDFText_CountChars(tp.raw)
            arr = None
            scale = 1.0
            if cnt > 0:
                try:
                    bm = page.render(scale=scale, rev_byteorder=True)
                    arr = bm.to_numpy()
                except Exception:                  # noqa: BLE001 - colour alone then
                    arr = None
            r_, g_, b_, a_ = (ctypes.c_uint() for _ in range(4))
            L, Rt, B, T = (ctypes.c_double() for _ in range(4))
            vis, hid = [], []
            prev_hidden = False
            for k in range(cnt):
                cp = R.FPDFText_GetUnicode(tp.raw, k)
                if cp == 0:
                    continue
                try:
                    ch = chr(cp)
                except ValueError:
                    continue
                if ch in "\r\n":
                    vis.append(ch)
                    prev_hidden = False
                    continue
                if R.FPDFText_IsGenerated(tp.raw, k) == 1 or ch.isspace():
                    (hid if prev_hidden else vis).append(" " if prev_hidden else ch)
                    continue
                hidden = False
                obj = R.FPDFText_GetTextObject(tp.raw, k)
                if obj:
                    mode = R.FPDFTextObj_GetTextRenderMode(obj)
                    if mode in (3, 7):              # invisible, or clip only
                        hidden = True
                size = R.FPDFText_GetFontSize(tp.raw, k)
                if size and size < 3.0:
                    hidden = True
                if R.FPDFText_GetCharBox(tp.raw, k, ctypes.byref(L), ctypes.byref(Rt), ctypes.byref(B),
                                         ctypes.byref(T)):
                    l, rt, bo, to = L.value, Rt.value, B.value, T.value
                    if rt < 0 or l > pw or to < 0 or bo > ph:
                        hidden = True               # off the page
                else:
                    l = rt = bo = to = None
                if not hidden and R.FPDFText_GetFillColor(
                        tp.raw, k, ctypes.byref(r_), ctypes.byref(g_), ctypes.byref(b_), ctypes.byref(a_)):
                    if a_.value == 0:
                        hidden = True
                    elif arr is not None and l is not None:
                        hidden = _blends_in(arr, (r_.value, g_.value, b_.value), l, rt, bo, to, ph, scale)
                prev_hidden = hidden
                if hidden:
                    hid.append(ch)
                    if vis and vis[-1] != " ":
                        vis.append(" ")
                else:
                    vis.append(ch)
            vis_out.append("".join(vis))
            hid_out.append("".join(hid))
            if sum(len(x) for x in vis_out) > MAX_CHARS:
                break
        text = "\n".join(vis_out).replace("\r\n", "\n").replace("\r", "\n").replace("￾", "-")
        hidden_text = " ".join(" ".join(h.split()) for h in hid_out if h.strip())
        links = _pdf_links(pdf, n)
    finally:
        try:
            pdf.close()
        except Exception:                          # noqa: BLE001
            pass
    if len(text.replace(" ", "").strip()) < 30:
        ocr = _ocr_pdf(path, min(n, OCR_MAX_PAGES))
        if len(ocr.strip()) > len(text.strip()):
            return {"ok": True, "text": ocr, "hidden": hidden_text, "pages": n, "links": [], "ocr": True}
    return {"ok": True, "text": text, "hidden": hidden_text, "pages": n, "links": links}


def _blends_in(arr, rgb, l, rt, bo, to, ph, scale) -> bool:
    """True when the character's colour matches what is printed around it (white on white): the
    page is rendered and sampled just above and below the character, and the text counts as seen
    when ANY sample stands out from its colour."""
    h, w = arr.shape[0], arr.shape[1]
    cx = (l + rt) / 2.0
    text_l = _lum(*rgb)
    best = 1.0
    for y in (to + 2.0, to + 4.0, bo - 2.0, bo - 4.0):
        px, py = int(cx * scale), int((ph - y) * scale)
        if not (0 <= px < w and 0 <= py < h):
            continue
        p = arr[py, px]
        best = max(best, _contrast(text_l, _lum(float(p[0]), float(p[1]), float(p[2]))))
        if best >= 1.35:
            return False
    return best < 1.35


def _pdf_links(pdf, n) -> list:
    """Link annotations with the text under them (only http(s) and mailto)."""
    out = []
    try:
        import pypdfium2.raw as R
        import ctypes
        for i in range(n):
            page = pdf[i]
            tp = page.get_textpage()
            annot_n = R.FPDFPage_GetAnnotCount(page.raw)
            for a in range(annot_n):
                annot = R.FPDFPage_GetAnnot(page.raw, a)
                if not annot:
                    continue
                try:
                    if R.FPDFAnnot_GetSubtype(annot) != R.FPDF_ANNOT_LINK:
                        continue
                    lk = R.FPDFAnnot_GetLink(annot)
                    act = R.FPDFLink_GetAction(lk) if lk else None
                    if not act:
                        continue
                    size = R.FPDFAction_GetURIPath(pdf.raw, act, None, 0)
                    if not size or size > 2048:
                        continue
                    buf = ctypes.create_string_buffer(size)
                    R.FPDFAction_GetURIPath(pdf.raw, act, buf, size)
                    url = buf.value.decode("utf-8", "replace").strip()
                    if not url.lower().startswith(("http://", "https://", "mailto:")):
                        continue
                    rect = R.FS_RECTF()
                    R.FPDFAnnot_GetRect(annot, ctypes.byref(rect))
                    anchor = tp.get_text_bounded(rect.left, rect.bottom, rect.right, rect.top) or ""
                    out.append({"url": url[:500], "anchor": " ".join(anchor.split())[:120], "page": i + 1})
                finally:
                    R.FPDFPage_CloseAnnot(annot)
    except Exception:                              # noqa: BLE001 - links are a nicety
        return out
    return out[:60]


def _ocr_pdf(path: str, pages: int) -> str:
    try:
        import numpy as np
        import pypdfium2 as pdfium
        from rapidocr_onnxruntime import RapidOCR
    except Exception:                              # noqa: BLE001
        return ""
    # (2026-12-17) Text recognition that fails (out of memory under this process's cap, a model
    # that will not load) reads as "no text found", never as a broken file: the person is told
    # nothing readable was in it, and the PDF's own text layer is still used.
    out = []
    try:
        ocr = RapidOCR()
        pdf = pdfium.PdfDocument(path)
        try:
            for i in range(pages):
                pil = pdf[i].render(scale=2.0).to_pil().convert("RGB")
                res, _ = ocr(np.asarray(pil))
                out.append("\n".join(str(r[1]).strip() for r in (res or []) if len(r) > 1 and str(r[1]).strip()))
        finally:
            pdf.close()
    except (Exception, MemoryError):               # noqa: BLE001
        pass
    return "\n".join(x for x in out if x)


# ------------------------------------------------------------------------------------ DOCX
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class ZipTooBig(Exception):
    pass


def zip_guard(zf) -> None:
    """Refuse an archive whose central directory already says it is a bomb."""
    infos = zf.infolist()
    if len(infos) > ZIP_MAX_ENTRIES:
        raise ZipTooBig("entries")
    total = 0
    for i in infos:
        total += i.file_size
        if i.file_size > ZIP_MAX_ENTRY or total > ZIP_MAX_TOTAL:
            raise ZipTooBig("size")
        if i.compress_size and i.file_size / max(i.compress_size, 1) > ZIP_MAX_RATIO and i.file_size > 1024 * 1024:
            raise ZipTooBig("ratio")


def _read_capped(zf, name: str, cap: int = ZIP_MAX_ENTRY) -> bytes:
    """Stream one entry, stopping at ``cap`` bytes whatever its header claims."""
    out = bytearray()
    with zf.open(name) as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            out += chunk
            if len(out) > cap:
                raise ZipTooBig("entry")
    return bytes(out)


def _xml(data: bytes):
    import xml.etree.ElementTree as ET
    if b"<!DOCTYPE" in data[:4096].upper() or b"<!ENTITY" in data.upper():
        raise ValueError("doctype")                # no entity tricks
    return ET.fromstring(data)


def _hidden_rpr(rpr, styles: dict) -> bool:
    if rpr is None:
        return False
    st = rpr.find(W + "rStyle")
    if st is not None and styles.get(st.get(W + "val") or "", False):
        return True
    for tag in ("vanish", "specVanish", "webHidden"):
        el = rpr.find(W + tag)
        if el is not None and (el.get(W + "val") or "true").lower() not in ("0", "false", "off"):
            return True
    sz = rpr.find(W + "sz")
    try:
        if sz is not None and int(sz.get(W + "val") or "24") < 6:      # half-points: under 3 pt
            return True
    except ValueError:
        pass
    col = rpr.find(W + "color")
    if col is not None and str(col.get(W + "val") or "").upper() in ("FFFFFF", "FEFEFE", "FDFDFD", "FCFCFC"):
        shd = rpr.find(W + "shd")
        hl = rpr.find(W + "highlight")
        dark_bg = (shd is not None and str(shd.get(W + "fill") or "").upper() not in ("", "AUTO", "FFFFFF")) \
            or (hl is not None and str(hl.get(W + "val") or "").lower() not in ("", "none", "white"))
        if not dark_bg:
            return True
    return False


def read_docx(path: str) -> dict:
    import zipfile
    try:
        zf = zipfile.ZipFile(path)
    except Exception:                              # noqa: BLE001
        return {"ok": False, "error": "unreadable"}
    with zf:
        try:
            zip_guard(zf)
        except ZipTooBig:
            return {"ok": False, "error": "zip_bomb"}
        names = set(zf.namelist())
        if any(n.lower().endswith("vbaproject.bin") for n in names):
            return {"ok": False, "error": "macro"}
        if "word/document.xml" not in names:
            return {"ok": False, "error": "unreadable"}
        try:
            ct = _read_capped(zf, "[Content_Types].xml", 2 * 1024 * 1024) if "[Content_Types].xml" in names else b""
            if b"macroEnabled" in ct or b"vbaProject" in ct:
                return {"ok": False, "error": "macro"}
            styles: dict = {}
            if "word/styles.xml" in names:
                sroot = _xml(_read_capped(zf, "word/styles.xml", 8 * 1024 * 1024))
                for s in sroot.iter(W + "style"):
                    sid = s.get(W + "styleId") or ""
                    styles[sid] = _hidden_rpr(s.find(W + "rPr"), {})
            root = _xml(_read_capped(zf, "word/document.xml"))
        except ZipTooBig:
            return {"ok": False, "error": "zip_bomb"}
        except Exception:                          # noqa: BLE001
            return {"ok": False, "error": "unreadable"}
    vis, hid = [], []
    total = 0
    for p in root.iter(W + "p"):
        ppr = p.find(W + "pPr")
        pstyle = ppr.find(W + "pStyle") if ppr is not None else None
        p_hidden = bool(pstyle is not None and styles.get(pstyle.get(W + "val") or "", False))
        line_v, line_h = [], []
        for r in p.iter(W + "r"):
            hidden = p_hidden or _hidden_rpr(r.find(W + "rPr"), styles)
            for el in r:
                tag = el.tag
                if tag == W + "t":
                    (line_h if hidden else line_v).append(el.text or "")
                elif tag == W + "tab" and not hidden:
                    line_v.append("\t")
                elif tag in (W + "br", W + "cr") and not hidden:
                    line_v.append("\n")
        s = "".join(line_v)
        if s.strip():
            vis.append(s)
            total += len(s)
        if "".join(line_h).strip():
            hid.append("".join(line_h))
        if total > MAX_CHARS:
            break
    return {"ok": True, "text": "\n".join(vis), "hidden": " ".join(" ".join(h.split()) for h in hid),
            "pages": None, "links": []}


# ----------------------------------------------------------------------------------- image
def read_image(path: str) -> dict:
    try:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = IMAGE_MAX_PIXELS
        with Image.open(path) as im:
            if im.width * im.height > IMAGE_MAX_PIXELS:
                return {"ok": False, "error": "image_too_big"}
            im = im.convert("RGB")
            if max(im.size) > 3000:
                im.thumbnail((3000, 3000))
            import numpy as np
            arr = np.asarray(im)
    except Exception as exc:                       # noqa: BLE001
        if "decompression bomb" in str(exc).lower():
            return {"ok": False, "error": "image_too_big"}
        return {"ok": False, "error": "unreadable"}
    try:
        from rapidocr_onnxruntime import RapidOCR
    except Exception:                              # noqa: BLE001
        return {"ok": False, "error": "no_ocr"}
    try:
        res, _ = RapidOCR()(arr)
    except (Exception, MemoryError):               # noqa: BLE001  (see _ocr_pdf)
        res = []
    text = "\n".join(str(r[1]).strip() for r in (res or []) if len(r) > 1 and str(r[1]).strip())
    return {"ok": True, "text": text, "hidden": "", "pages": 1, "links": [], "ocr": True}


# ------------------------------------------------------------------------------------ text
def read_text(path: str) -> dict:
    with open(path, "rb") as fh:
        raw = fh.read(MAX_CHARS * 4)
    for enc in ("utf-8-sig", "utf-16"):
        try:
            return {"ok": True, "text": raw.decode(enc), "hidden": "", "pages": None, "links": []}
        except UnicodeDecodeError:
            continue
    return {"ok": True, "text": raw.decode("latin-1"), "hidden": "", "pages": None, "links": []}


READERS = {"pdf": read_pdf, "docx": read_docx, "image": read_image, "text": read_text}


def run(path: str, kind: str) -> dict:
    fn = READERS.get(kind)
    if fn is None:
        return {"ok": False, "error": "unsupported"}
    try:
        out = fn(path)
    except MemoryError:
        return {"ok": False, "error": "too_big"}
    except Exception:                              # noqa: BLE001 - the parent says it could not read it
        return {"ok": False, "error": "unreadable"}
    if out.get("ok"):
        out["text"] = str(out.get("text") or "")[:MAX_CHARS]
        out["hidden"] = str(out.get("hidden") or "")[:20_000]
    return out


def main(argv: list[str]) -> int:
    _limit_self()
    if len(argv) != 2:
        sys.stdout.write(json.dumps({"ok": False, "error": "usage"}))
        return 2
    out = run(argv[0], argv[1])
    sys.stdout.write(json.dumps(out))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    os.environ.setdefault("OMP_NUM_THREADS", "2")
    sys.exit(main(sys.argv[1:]))
