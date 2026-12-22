"""The homepage opens on the live tour (2026-12-22, Kofi): right under the download button, the coded
tour starts leaning back like a half-closed laptop, swings up flat as the page scrolls, and only then
plays. A one-line heading sits above the tour; its line and its buttons follow it. The live count heads Check an employer. The still hero picture and its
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
    assert HTML[nxt:].startswith('<section class="mission"')
    after = HTML.index("<section", HTML.index("</section>", nxt))
    assert HTML[after:].startswith('<section class="section tdemo-sec" id="product"')
    for gone in ("fx-band", "hshot", "hero-shot.css", "hero-wall-", "Every job, with its sponsor record."):
        assert gone not in HTML, gone
    assert not (SITE / "hero-shot.css").exists()
    assert not list((SITE / "img").glob("hshot-*")) and not list((SITE / "img").glob("hero-wall-*"))


def test_mission_strip_opens_the_tour():
    """(2026-12-22, Kofi) A sunken band like migratemate.com's mission strip, square edges and light, replaces
    the tour's one-line heading. The heading stays still; employer logos scroll in a loop under it (two copies of
    the row, the second hidden from screen readers), and sit still in a centred row under reduced motion. Only
    employers with live sponsored jobs in our feed, and no invented social proof."""
    ms = HTML[HTML.index('<section class="mission"'):]
    ms = ms[:ms.index("</section>")]
    h = re.search(r'<h2 id="mission-h" class="ms-h">([^<]+)</h2>', ms).group(1)
    assert len(h.split()) <= 8
    assert 'id="product-h"' not in HTML and "tdemo-h" not in HTML
    lists = re.findall(r'<ul class="ms-logos"( aria-hidden="true")?>(.*?)</ul>', ms, re.S)
    assert len(lists) == 2 and not lists[0][0] and lists[1][0], "one row for readers, one hidden copy for the loop"
    names = re.findall(r"</svg>([^<]+)</li>", lists[0][1])
    assert len(names) >= 8 and names == re.findall(r"</svg>([^<]+)</li>", lists[1][1])
    for gone in ("Trusted by", "happy jobseekers", "4.7/5"):
        assert gone not in HTML
    css = (SITE / "styles.css").read_text(encoding="utf-8")
    assert "@keyframes ms-scroll" in css
    rm = css[css.index("@media (prefers-reduced-motion: reduce) {\n  .ms-track"):]
    assert "animation: none" in rm[:400]


def test_live_roles_count_heads_check_an_employer():
    """(2026-12-22, Kofi) The live count of roles moved down to sit above Check an employer, centred."""
    assert HTML.count('id="live-roles"') == 1
    chk = HTML[HTML.index('id="check"'):]
    assert chk.index('id="live-roles"') < chk.index('class="check-card"') < chk.index('id="check-h"')
    h = chk[chk.index('class="vals-h roles-h"'):chk.index("</h2>")]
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


def test_download_band_codes_its_app_window():
    """(2026-12-22) The download band near the footer: full width, the hero's order (title, OS tabs, button
    with the trial note beside it), and a coded copy of the tour's Jobs window that tilts in on scroll."""
    html = (SITE / "index.html").read_text(encoding="utf-8")
    band = re.search(r'<section class="get get-end".*?</section>', html, re.S).group(0)
    row = re.search(r'<div class="dlc-row">.*?</p>\s*</div>', band, re.S).group(0)
    assert 'class="dlc-pill"' in row and "7-day free trial. No card." in row, "the note sits beside the button"
    assert '<div class="get-peek" aria-hidden="true">' in band, "the picture is decoration"
    assert '<script src="get-app.js" defer></script>' in html
    assert html.index('src="tour-demo.js"') < html.index('src="get-app.js"'), "the copy is taken after the tour fills it"
    js = (SITE / "get-app.js").read_text(encoding="utf-8")
    assert "#td-s0 .win" in js and 'removeAttribute("id")' in js, "a copy of the tour's Jobs window, without duplicate ids"
    assert "prefers-reduced-motion" in js and "passive: true" in js
    assert "innerHTML" not in js and 'style="' not in js
    css = (SITE / "styles.css").read_text(encoding="utf-8")
    assert ".get-peek > img" in css, "the old screenshot rules must not reach the logos inside the coded window"
    assert re.search(r"#check \.check-card, \.get-end \.get-card \{[^}]*border-radius: 0", css), "both bands run edge to edge"
