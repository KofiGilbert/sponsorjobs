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
