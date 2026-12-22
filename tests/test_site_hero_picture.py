"""The homepage opens on the live tour (2026-12-22, Kofi): right under the download button, the coded
tour starts leaning back like a half-closed laptop, swings up flat as the page scrolls, and only then
plays. The live-roles heading, its line and its buttons follow the tour. The still hero picture and its
wall photo are gone."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
HTML = (SITE / "index.html").read_text(encoding="utf-8")
FX = (SITE / "scroll-fx.js").read_text(encoding="utf-8")
TD = (SITE / "tour-demo.js").read_text(encoding="utf-8")


def test_tour_comes_right_after_the_hero():
    hero_end = HTML.index("</section>", HTML.index('<section class="hero"'))
    nxt = HTML.index("<section", hero_end)
    assert HTML[nxt:].startswith('<section class="section tdemo-sec" id="product"')
    for gone in ("fx-band", "hshot", "hero-shot.css", "hero-wall-", "Every job, with its sponsor record."):
        assert gone not in HTML, gone
    assert not (SITE / "hero-shot.css").exists()
    assert not list((SITE / "img").glob("hshot-*")) and not list((SITE / "img").glob("hero-wall-*"))


def test_live_roles_heading_follows_the_tour():
    sec = HTML[HTML.index('id="product"'):]
    order = [sec.index(x) for x in ('id="td-pane"', 'id="td-tabs"', 'id="product-h"', 'class="tdemo-lede"', 'id="td-tour"')]
    assert order == sorted(order)


def test_tour_tilts_open_and_plays_once_flat():
    assert 'getElementById("td-pane")' in FX and "rotateX(" in FX
    assert "dataset.flat" in FX and '"td-flat"' in FX
    assert "prefers-reduced-motion: reduce" in FX
    # tour-demo.js waits for the flat mark; with no mark at all (no tilt script) it plays as before
    assert "pane.dataset.flat!=='0'" in TD and "addEventListener('td-flat',go)" in TD
