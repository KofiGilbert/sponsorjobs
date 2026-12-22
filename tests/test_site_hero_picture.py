"""The homepage picture (2026-12-22): a coded copy of the real app's Jobs screen (hero-shot.css plus
markup snapshotted from the running app), so its text stays sharp at any size, on a calm wall photo
like the tour's. Phones get the job's visa record, cropped from its own copy."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
HTML = (SITE / "index.html").read_text(encoding="utf-8")
CSS = (SITE / "styles.css").read_text(encoding="utf-8")
FX = (SITE / "scroll-fx.js").read_text(encoding="utf-8")


def _figure() -> str:
    m = re.search(r'<figure class="shot hshot"([^>]*)>(.*?)\n    </figure>', HTML, re.S)
    assert m, "the coded hero picture is missing"
    return m.group(1), m.group(2)


def test_picture_is_one_image_for_screen_readers():
    attrs, body = _figure()
    assert 'role="img"' in attrs
    label = re.search(r'aria-label="([^"]+)"', attrs).group(1)
    assert "Senior Staff Software Engineer, AI Edge" in label and "visa record" in label
    # the copied app is out of the tab order and hidden from screen readers
    stages = re.findall(r'<div class="hshot-stage (hshot-h[sr])" aria-hidden="true" inert>', body)
    assert stages == ["hshot-hs", "hshot-hr"]


def test_copy_has_no_page_level_tags_frames_or_inline_styles():
    _, body = _figure()
    for bad in ("<body", "</body>", "<html", "<iframe", "<script", " style="):
        assert bad not in body, bad
    assert "Saved. Showing sponsors only" not in body     # a hidden toast, not part of the picture
    assert "Free trial:" not in body                      # would go stale on the site


def test_stylesheet_and_images_are_linked_and_present():
    assert '<link rel="stylesheet" href="hero-shot.css">' in HTML
    assert (SITE / "hero-shot.css").is_file()
    _, body = _figure()
    imgs = set(re.findall(r'src="img/(hshot-[0-9a-f]{8}\.png)"', body))
    assert imgs
    for name in imgs:
        assert (SITE / "img" / name).is_file(), name
    # the old photo of the window is gone from the hero
    assert "jobs-record-phone-" not in HTML


def test_wall_photo_replaces_the_blue_band():
    bg = re.search(r"\.band-bg \{[^}]*\}", CSS, re.S).group(0)
    wall = re.search(r"url\(img/(hero-wall-[0-9a-f]{8}\.jpg)\)", bg)
    assert wall and (SITE / "img" / wall.group(1)).is_file()
    assert "linear-gradient" not in bg and ".band-bg::before" not in CSS
    assert "rgba(10,40,140" not in CSS


def test_script_scales_the_copy_and_crops_the_phone_view():
    assert ".hshot-stage" in FX and "scale(" in FX
    assert "max-width: 600px" in FX and "translate(" in FX
    assert "ResizeObserver" in FX
