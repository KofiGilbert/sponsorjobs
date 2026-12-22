"""The homepage picture (2026-12-21): a clean Jobs screen (no tour pointer, no visa question bar,
no stale-list note) and, on phones, a close-up of the job's visa record that can be read at
phone width. The old tour-frame picture is gone."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
HTML = (SITE / "index.html").read_text(encoding="utf-8")


def _hero_picture() -> str:
    m = re.search(r'<figure class="shot">\s*<picture>(.*?)</picture>', HTML, re.S)
    assert m, "the hero picture is missing"
    return m.group(1)


def test_phone_gets_the_visa_record_close_up_first():
    pic = _hero_picture()
    sources = re.findall(r"<source[^>]*>", pic)
    phone = [s for s in sources if "max-width: 600px" in s]
    assert phone and all("jobs-record-phone-" in s for s in phone)
    # the phone sources come before the wide ones, or the browser picks the wide picture
    assert sources.index(phone[0]) == 0
    assert all('width="1060"' in s and 'height="1032"' in s for s in phone)


def test_wide_picture_is_the_clean_jobs_screen():
    pic = _hero_picture()
    assert re.search(r'<img src="img/jobs-window-clean-[0-9a-f]{8}\.png" width="2880" height="1800"', pic)
    assert 'fetchpriority="high"' in pic


def test_every_picture_file_exists_and_the_old_one_is_gone():
    for name in re.findall(r'img/(jobs-(?:window-clean|record-phone)-[0-9a-f]{8}\.(?:avif|webp|png))', HTML):
        assert (SITE / "img" / name).is_file(), name
    assert not list((SITE / "img").glob("jobs-window-tour-*"))
    assert "jobs-window-tour-" not in HTML
