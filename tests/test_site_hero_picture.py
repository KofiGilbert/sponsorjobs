"""The homepage opens on the live tour (2026-12-22, Kofi): right under the download button, the coded
tour starts leaning back like a half-closed laptop, swings up flat as the page scrolls, and only then
plays. The live-roles heading sits above the tour; its line and its buttons follow it. The still hero picture and its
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


def test_live_roles_heading_opens_the_tour():
    """(2026-12-22, Kofi) The live count heads the section, above the tilted app, like intercom.com's
    heading over its product picture; the line and the buttons still close it. Said once."""
    sec = HTML[HTML.index('id="product"'):]
    order = [sec.index(x) for x in ('id="product-h"', 'id="td-pane"', 'id="td-tabs"', 'class="tdemo-lede"', 'id="td-tour"')]
    assert order == sorted(order)
    assert HTML.count('id="live-roles"') == 1
    h = sec[sec.index('id="product-h"'):sec.index("</h2>")]
    assert 'class="vals-big"' in h and "at sponsoring employers." in h


def test_tour_tilts_open_and_plays_once_flat():
    assert 'getElementById("td-pane")' in FX and "rotateX(" in FX
    assert "dataset.flat" in FX and '"td-flat"' in FX
    assert "prefers-reduced-motion: reduce" in FX
    # tour-demo.js waits for the flat mark; with no mark at all (no tilt script) it plays as before
    assert "pane.dataset.flat!=='0'" in TD and "addEventListener('td-flat',go)" in TD


def test_hero_fills_the_first_screen_with_the_tour_peeking():
    """(2026-12-22, Kofi) An Intercom-style first screen: the hero fills the window above a strip of
    the tilted tour, with pictures on the edges, and Watch the tour lives in the header."""
    css = (SITE / "styles.css").read_text(encoding="utf-8")
    assert "--peek:" in css and "min-height: calc(100svh - 64px - var(--peek))" in css
    hero = HTML[HTML.index('<section class="hero"'):HTML.index("</section>", HTML.index('<section class="hero"'))]
    assert 'class="hero-art" aria-hidden="true"' in hero and hero.count('class="ha ha-') == 4
    for src in re.findall(r'src="(img/hero-[^"]+)"', hero):
        assert (SITE / src).exists(), src
    assert "hero-tour" not in hero and "7-day free trial. No card." in hero


def test_watch_the_tour_sits_in_the_header_on_every_page():
    nav = (ROOT / "scripts" / "site_partials" / "nav.html").read_text(encoding="utf-8")
    links = nav[nav.index('class="nav-links"'):]
    assert links.index('href="pricing.html"') < links.index('class="hide-m nav-tour" href="index.html#tour"') < links.index('href="download.html"')
    assert "#td-tour,.nav-tour" in TD and "location.hash==='#tour'" in TD


def test_scrolling_back_up_pauses_and_the_top_rewinds():
    assert '"td-tilt"' in FX and '"td-top"' in FX
    assert "addEventListener('td-tilt',pause)" in TD and "addEventListener('td-top'" in TD
    assert "rewind?0:cur" in TD


def test_live_count_rolls_up_once_and_respects_reduced_motion():
    """(2026-12-22, Kofi) The count rolls up to the live figure, slowing at the end, the first time it is
    on screen; fixed width so the centred heading never shifts; reduced motion just shows it."""
    js = (SITE / "script.js").read_text(encoding="utf-8")
    body = js[js.index("function rollUp("):js.index("async function liveNumbers")]
    assert "prefers-reduced-motion: reduce" in body and "IntersectionObserver" in body
    assert "1 - Math.pow(1 - t, 4)" in body                      # ease-out: slows near the end
    assert 'el.style.width = el.getBoundingClientRect().width + "px"' in body
    assert "roles.dataset.target = String(count)" in js           # the live figure lands it
