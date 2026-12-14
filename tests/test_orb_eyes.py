"""(2026-12-02, Kofi: "go ahead with the eyes following my mouse") While the Orb rests, his eyes follow
the mouse pointer: nine small stills of the rest clip's first frame (only the pupils differ). The
behaviour runs under node (tests/js/test_orb_eyes.js); here, that it passes, that the shell feeds the
pointer, where the pointer lands in the Orb's page, and that the nine stills exist and stay small."""
import json
import pathlib
import shutil
import struct
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
LOOKS = ["c", "u", "ur", "r", "dr", "d", "dl", "l", "ul"]
needs_node = pytest.mark.skipif(not shutil.which("node"), reason="needs node")


@needs_node
def test_his_eyes_follow_the_pointer_while_he_rests():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_orb_eyes.js")], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr or out.stdout
    assert out.stdout.strip().endswith("ok")


def _webp_size(p):
    """(width, height) of a VP8/VP8L/VP8X WebP, read from its header"""
    b = p.read_bytes()
    assert b[:4] == b"RIFF" and b[8:12] == b"WEBP", p.name
    kind = b[12:16]
    if kind == b"VP8X":
        return 1 + int.from_bytes(b[24:27], "little"), 1 + int.from_bytes(b[27:30], "little")
    if kind == b"VP8L":
        bits = int.from_bytes(b[21:25], "little")
        return 1 + (bits & 0x3FFF), 1 + ((bits >> 14) & 0x3FFF)
    w, h = struct.unpack("<HH", b[26:30])
    return w & 0x3FFF, h & 0x3FFF


def test_the_nine_stills_exist_are_small_and_match_the_rest_clip():
    d = ROOT / "ui" / "static" / "orb"
    total = 0
    for k in LOOKS:
        p = d / f"look_{k}.webp"
        assert p.exists(), p.name
        assert p.stat().st_size < 40_000, (p.name, p.stat().st_size)
        assert _webp_size(p) == (778, 740), p.name          # the rest clip's frame: they lie exactly over it
        assert p.read_bytes()[12:16] == b"VP8X"              # with alpha
        total += p.stat().st_size
    assert total < 300_000
    html = (ROOT / "ui" / "templates" / "orb.html").read_text(encoding="utf-8")
    for k in LOOKS:
        assert f'id="orbLook-{k}"' in html and f"orb/look_{k}.webp" in html


def test_the_shell_sends_the_pointer_to_the_orb():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    view = (ROOT / "shell-electron" / "orb_view.js").read_text(encoding="utf-8")
    preload = (ROOT / "shell-electron" / "orb_preload.js").read_text(encoding="utf-8")
    # main: polled about 12 times a second while shown; once a second (and nothing read) otherwise
    assert "screen.getCursorScreenPoint()" in main and "const ORB_CURSOR_MS = 80;" in main
    assert "orb.shownOnScreen() && win.isVisible() && !win.isMinimized()" in main
    assert "live ? ORB_CURSOR_MS : 1000" in main and "orbCursorTick();" in main
    # the view sends it only when it moved; the preload exposes it
    assert 'view.webContents.send("orb:cursor", p)' in view and "if (key === cursorKey) return;" in view
    assert 'onCursor: (cb) => ipcRenderer.on("orb:cursor"' in preload


@needs_node
@pytest.mark.parametrize("point,content,view,zoom,want", [
    ({"x": 1500, "y": 900}, {"x": 100, "y": 50}, {"x": 1200, "y": 700}, 1, {"x": 200, "y": 150}),
    ({"x": 1500, "y": 900}, {"x": 100, "y": 50}, {"x": 1200, "y": 700}, 0.76, {"x": 263, "y": 197}),
    ({"x": 0, "y": 0}, {"x": 100, "y": 50}, {"x": 1200, "y": 700}, 1, {"x": -1300, "y": -750}),
])
def test_the_pointer_lands_in_the_orb_pages_pixels(point, content, view, zoom, want):
    script = ("const {cursorInView}=require(process.argv[1]);const a=JSON.parse(process.argv[2]);"
              "console.log(JSON.stringify(cursorInView(a[0],a[1],a[2],a[3])))")
    out = subprocess.run(["node", "-e", script, str(ROOT / "shell-electron" / "orb_view.js"),
                          json.dumps([point, content, view, zoom])], capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == want


def _pupil_offsets(path):
    """Each eye's pupil, measured from the centre of its eye white (frame px, x right, y down):
    [(dx, dy) of his left-on-screen eye, (dx, dy) of the other]."""
    np = pytest.importorskip("numpy")
    Image = pytest.importorskip("PIL.Image")
    a = np.array(Image.open(path).convert("RGBA")).astype(int)
    roi, axis = a[285:420, 280:490], 381 - 280                  # both eyes; the face's centre line
    out = []
    for x0, x1 in ((0, axis), (axis, roi.shape[1])):
        h = roi[:, x0:x1]
        solid = h[..., 3] > 200
        ys, xs = np.nonzero(solid & (h[..., :3].min(-1) > 196))  # the eye white
        dark = solid & (h[..., :3].max(-1) < 120)               # the pupil
        dark[: ys.min()] = False; dark[ys.max() + 1:] = False
        dark[:, : xs.min()] = False; dark[:, xs.max() + 1:] = False
        py, px = np.nonzero(dark)
        out.append((px.mean() - (xs.min() + xs.max()) / 2, py.mean() - (ys.min() + ys.max()) / 2))
    return out


@pytest.mark.parametrize("k", LOOKS)
def test_both_pupils_point_the_way_the_still_is_named(k):
    """(2026-12-02, Kofi: "when I send it left up, middle or down both pupils look in the opposite
    direction as if he had an eye problem") The three left stills from the image edits were wall-eyed:
    each pupil toward its own eye's outer corner. Every still now has BOTH pupils on the named side."""
    (lx, ly), (rx, ry) = _pupil_offsets(ROOT / "ui" / "static" / "orb" / f"look_{k}.webp")
    if k.endswith("l"):
        assert lx < -8 and rx < -8, (k, lx, rx)
    if k.endswith("r"):
        assert lx > 8 and rx > 8, (k, lx, rx)
    if k.startswith("u"):
        assert ly < -5 and ry < -5, (k, ly, ry)
    if k.startswith("d"):
        assert ly > 15 and ry > 15, (k, ly, ry)
    if k in ("l", "c", "r"):
        assert -5 < ly < 15 and -5 < ry < 15, (k, ly, ry)
