"""The homepage's tour video: Maud's whole app tour, voice and captions, in the hero frame.

The hero's screenshot turns into the tour once the frame is straight and in view: muted, from the Jobs
part, pausing off screen. Tap for sound plays the whole tour with her voice; the row of parts under the
frame follows it and jumps it. No autoplay under reduced motion. The features below show a still per
step, and there is only one video on the page. The end to end run is tests/js/test_site_tour_video.js.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_tour_video_end_to_end():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_site_tour_video.js")],
                         capture_output=True, text=True, timeout=300)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
