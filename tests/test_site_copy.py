"""The public website (site/) keeps the house copy rules and stays internally consistent.

Copy rules (docs: the website brief, 2026-10-18): no em or en dashes, no exclamation marks,
"resume" never "CV", no marketing filler words, and every number the page states is one we
can source (checked by hand; this test only guards the words).

Structure rules: the nav and footer are shared partials stitched in by scripts/build_site.py,
so the committed pages must match the partials; every local link must resolve to a file in
site/; the images referenced must exist; sponsor_core.js is a verbatim copy of the extension's.
"""

from __future__ import annotations

import re
from html.parser import HTMLParser
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
PAGES = sorted(SITE.glob("*.html"))

DASH = re.compile(r"[—–]")
HTML_DASH = re.compile(r"&(mdash|ndash|#8211|#8212|#x201[34]);", re.I)
BANNED = re.compile(
    r"\b(seamless(ly)?|supercharged?|unlock(s|ed|ing)?|effortless(ly)?|10x|revolutionary|"
    r"game.changing|cutting.edge|next.gen(eration)?|AI-powered)\b", re.I)
CV = re.compile(r"\bCVs?\b")


class _Text(HTMLParser):
    """Visible text plus alt/title/meta-description text: what a person reads."""

    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self._skip += 1
        a = dict(attrs)
        for key in ("alt", "title", "aria-label", "placeholder", "content"):
            if a.get(key):
                self.parts.append(a[key])

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self._skip -= 1

    def handle_data(self, data):
        if not self._skip:
            self.parts.append(data)


def _visible(path: Path) -> str:
    p = _Text()
    p.feed(path.read_text(encoding="utf-8"))
    return "\n".join(p.parts)


@pytest.mark.parametrize("page", PAGES, ids=[p.name for p in PAGES])
def test_copy_rules(page: Path):
    raw = page.read_text(encoding="utf-8")
    text = _visible(page)
    assert not DASH.search(raw) and not HTML_DASH.search(raw), f"{page.name}: em/en dash"
    assert "!" not in text, f"{page.name}: exclamation mark in copy"
    assert not CV.search(text), f"{page.name}: say resume, not CV"
    hit = BANNED.search(text)
    assert not hit, f"{page.name}: banned word {hit.group(0)!r}"


def test_script_copy_rules():
    js = (SITE / "script.js").read_text(encoding="utf-8")
    strings = re.findall(r'"([^"\n]*)"', js)
    for s in strings:
        assert not DASH.search(s), f"script.js string has a dash: {s!r}"
        assert not CV.search(s), f"script.js string says CV: {s!r}"


def test_pages_match_partials():
    import importlib.util
    spec = importlib.util.spec_from_file_location("build_site", ROOT / "scripts" / "build_site.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.main(["--check"]) == 0, "run scripts/build_site.py and commit the pages"


def _links(page: Path) -> list[str]:
    html = page.read_text(encoding="utf-8")
    return re.findall(r'(?:href|src|srcset)="([^"]+)"', html)


@pytest.mark.parametrize("page", PAGES, ids=[p.name for p in PAGES])
def test_local_links_resolve(page: Path):
    for raw in _links(page):
        for href in raw.split(","):
            href = href.strip().split(" ")[0]
            if not href or href.startswith(("http://", "https://", "mailto:", "#", "data:", "sponsorjobs:")):
                continue
            target = href.split("#")[0].split("?")[0]
            if not target:
                continue
            assert (SITE / target).exists(), f"{page.name} links to missing {href}"


def test_shared_head_requirements():
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        assert "<title>" in html and 'name="description"' in html, page.name
        assert 'rel="stylesheet" href="styles.css"' in html, page.name
        if page.name != "404.html":
            assert 'rel="canonical"' in html, page.name
            assert 'property="og:image"' in html, page.name


def test_sponsor_core_is_verbatim_copy():
    assert (SITE / "sponsor_core.js").read_bytes() == (ROOT / "extension" / "sponsor_core.js").read_bytes(), \
        "site/sponsor_core.js must stay a verbatim copy of extension/sponsor_core.js"


def test_csp_allows_the_live_hosts():
    headers = (SITE / "_headers").read_text(encoding="utf-8")
    csp = next(l for l in headers.splitlines() if "Content-Security-Policy" in l)
    assert "https://feed.sponsorjobs.ai" in csp and "https://api.github.com" in csp
    assert "font-src 'self'" in csp
    assert "/fonts/*" in headers and "immutable" in headers


def test_prices_agree_with_the_broker():
    """The prices on the site are the ones the broker labels for what is SOLD (owner decision
    2026-12-09): Standard $49 (Student $29 as the line under the cards), Pro $119, and pay as you go
    credit: the smallest credit amount, and each use in credits. The retired
    extra-interview packs and every-3-months plans are not on the site."""
    metering = (ROOT / "worker" / "src" / "metering.ts").read_text(encoding="utf-8")
    pricing = _visible(SITE / "pricing.html")
    plans = dict(re.findall(r'^  (\w+): \{ name: "\w+".*?priceLabel: "(\$\d+)"', metering, re.M | re.S))
    packs = dict(re.findall(r'(pack_\d): "(\$\d+)"', re.search(r"PACK_PRICE_LABEL[^;]+;", metering).group(0)))
    sold_packs = re.findall(r'"(pack_\d)"', re.search(r"SOLD_PACKS[^;]+;", metering).group(0))
    cents = lambda name: int(re.search(name + r" = (\d+);", metering).group(1))
    dollars = lambda c: f"${c // 100}" if c % 100 == 0 else f"${c / 100:.2f}"
    credit = [int(c) for c in re.findall(r"credit_\d+: (\d+)", re.search(r"export const CREDIT_PACKS[^;]+;", metering).group(0))]
    assert plans["student_monthly"] == "$29" and plans["standard_monthly"] == "$49" and plans["pro_monthly"] == "$119"
    assert sold_packs == []
    sold = {plans["student_monthly"], plans["standard_monthly"], plans["pro_monthly"], dollars(min(credit))}
    for label in sold:
        assert re.search(re.escape(label) + r"(?![\d.])", pricing), f"price {label} missing from pricing.html"
    # Pay as you go is told in credits, never as a dollar price per item (the owner, 2026-12-10,
    # after Devin, Lovable and ElevenLabs). One credit is 10 cents; the numbers are the broker's.
    per_credit = 10
    # (2026-12-23, Kofi) the dollar figure leads, like the plans: "$15 for 150 credits"
    assert re.search(rf"\$15\s*for {min(credit) // per_credit} credits", pricing)
    assert f"{cents('CREDIT_RESUME_CENTS') // per_credit} credits each" in pricing
    assert f"{cents('CREDIT_INTERVIEW_CENTS') // per_credit} credits each" in pricing
    for per_item in (dollars(cents("CREDIT_RESUME_CENTS")), dollars(cents("CREDIT_INTERVIEW_CENTS"))):
        assert not re.search(re.escape(per_item) + r"(?![\d.])", pricing), f"{per_item} per item is on pricing.html"
    not_sold = {plans["student_quarterly"], packs["pack_3"], packs["pack_5"], "$9", "$24"} - sold
    for label in not_sold:
        assert not re.search(re.escape(label) + r"(?!\d)", pricing), f"{label} is not sold but is on pricing.html"


# ---- the home page stays short and plain ---------------------------------------------------
# The features section (five blocks, each a heading of at most eight words and one line of at
# most twenty) is the bulk of this. The Autofill demo in the Apply step is a picture of the
# product, not page copy, and is left out of the count.
HOME_WORD_BUDGET = 270


class _HomeWords(HTMLParser):
    """Words a visitor reads inside <main>, minus the employer panel's live data and the coded tour's
    picture (role="img": a drawing of the app, read as one picture with its own label)."""

    VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__()
        self.words: list[str] = []
        self._main = 0
        self._skip = 0
        self._stack: list[bool] = []

    def handle_starttag(self, tag, attrs):
        if tag in self.VOID:
            return
        a = dict(attrs)
        skip = (tag in ("script", "style") or a.get("id") == "employer" or tag == "footer"
                or "fd" in (a.get("class") or "").split() or a.get("role") == "img"
                or a.get("aria-hidden") == "true")
        self._stack.append(skip)
        if skip:
            self._skip += 1
        if tag == "main":
            self._main += 1

    def handle_endtag(self, tag):
        if tag in self.VOID or not self._stack:
            return
        if self._stack.pop():
            self._skip -= 1
        if tag == "main":
            self._main -= 1

    def handle_data(self, data):
        if self._main and not self._skip:
            self.words += re.findall(r"[A-Za-z0-9$][\w$.,'-]*", data)


def _home_word_count() -> int:
    # (2026-12-18) the shared Questions block (Kofi approved it on Home) is left out: its answers stay
    # folded until opened, so it does not add to what a visitor reads at a glance. It must start closed.
    html = (SITE / "index.html").read_text(encoding="utf-8")
    html = re.sub(r"<!-- partial:faq -->.*?<!-- /partial:faq -->", "", html, flags=re.S)
    # (2026-12-22) the plan cards on Home are the pricing page's own cards (Kofi asked for them on Home);
    # they are counted with pricing.html, and test_home_plans_match_pricing keeps the two copies identical.
    html = re.sub(r'<section class="section home-plans".*?</section>', "", html, flags=re.S)
    # (2026-12-22) reviews are the reviewers' own words, not our copy, so they sit outside the budget.
    html = re.sub(r'<section class="section reviews".*?</section>', "", html, flags=re.S)
    p = _HomeWords()
    p.feed(html)
    return len(p.words)


def test_home_questions_start_folded():
    html = (SITE / "index.html").read_text(encoding="utf-8")
    block = re.search(r"<!-- partial:faq -->(.*?)<!-- /partial:faq -->", html, re.S).group(1)
    assert block.count("<details>") == 6 and "<details open" not in block
    pricing = (SITE / "pricing.html").read_text(encoding="utf-8")
    assert pricing.count("<details>") == 10


def test_home_page_word_budget():
    n = _home_word_count()
    assert n < HOME_WORD_BUDGET, f"home page has {n} words of copy; the budget is {HOME_WORD_BUDGET}"


def test_only_inter_is_loaded():
    css = (SITE / "styles.css").read_text(encoding="utf-8")
    faces = re.findall(r"@font-face\s*{[^}]*font-family:\s*\"([^\"]+)\"", css)
    assert set(faces) == {"Inter", "Inter Fallback"}, faces
    assert not re.search(r"mono", css, re.I), "no monospace face or mono styles on the site"
    for decl in re.findall(r"font(?:-family)?:\s*([^;]+);", css):
        if "var(--sans)" in decl or "Inter" in decl:
            continue
        assert re.fullmatch(r"\s*(inherit|normal|[\d.]+\w*)\s*", decl), f"unexpected font declaration: {decl}"
    fonts = sorted(p.name for p in (SITE / "fonts").iterdir())
    assert all(n.lower().startswith(("inter", "ofl-inter")) for n in fonts), fonts
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        for href in re.findall(r'rel="preload" href="([^"]+)"', html):
            assert "inter" in href, f"{page.name} preloads {href}"
        assert "fonts.googleapis" not in html and "mono" not in html.lower(), page.name


def test_no_kicker_labels_or_display_italics():
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        assert "<i>" not in html and "<em>" not in html, f"{page.name}: italic display text"
        assert not re.search(r'class="[^"]*\b(eyebrow|kicker|mono)\b', html), page.name
    css = (SITE / "styles.css").read_text(encoding="utf-8")
    assert "text-transform: uppercase" not in css and "background-clip: text" not in css


def test_home_features_section_is_whole():
    """(2026-12-22) The coded tour: four tabs under one picture of the app, drawn in HTML and played by
    tour-demo.js (intercom.com's tabbed section). Maud's voiced tour video opens from Watch the tour, in a
    pop-up with captions. No inline styles anywhere in it: the CSP allows style-src 'self' only."""
    html = (SITE / "index.html").read_text(encoding="utf-8")
    sec = re.search(r'<section class="section tdemo-sec" id="product".*?</section>', html, re.S).group(0)
    assert 'aria-label="Product tour"' in sec, "the mission strip above heads the tour"
    tabs = re.findall(r'<div class="tab" id="td-tab(\d)">.*?<button class="tx" type="button" role="tab"[^>]*>([^<]+)</button>'
                      r'</h3><div class="bd"><p>([^<]+)</p><a class="lm" href="([^"]+)">Learn more</a>', sec)
    assert [t[0] for t in tabs] == ["0", "1", "2", "3"], "four tabs: Jobs, a tailored resume, Autofill, Interview"
    for _, h3, p, href in tabs:
        assert len(h3.split()) <= 8, f"heading too long: {h3}"
        assert len(p.split()) <= 20, f"line too long: {p}"
        assert href.startswith("help.html#") and f'id="{href.split("#")[1]}"' in (SITE / "help.html").read_text(encoding="utf-8")
    pic = re.search(r'<div class="fit" id="td-fit" role="img" aria-label="([^"]+)">', sec)
    assert pic and len(pic.group(1).split()) >= 12, "the picture has a label that says what it shows"
    assert "style=" not in sec, "no inline styles: the CSP blocks them"
    for f in ("tour-demo.css", "tour-demo.js"):
        assert (SITE / f).is_file(), f
    js = (SITE / "tour-demo.js").read_text(encoding="utf-8")
    assert 'style="' not in js, "no inline styles in the markup the script writes either"
    assert '<link rel="stylesheet" href="tour-demo.css">' in html and '<script src="tour-demo.js" defer></script>' in html
    for img in re.findall(r'img/tdemo-[\w-]+\.(?:png|jpg)', sec + js + (SITE / "tour-demo.css").read_text(encoding="utf-8")):
        assert (SITE / img).is_file(), img
    assert html.count("<video") == 1 and html.count("<dialog") == 1
    dlg = re.search(r'<dialog class="tdemo-dlg" id="td-dlg"[^>]*>.*?</dialog>', sec, re.S).group(0)
    video = re.search(r"<video [^>]*>.*?</video>", dlg, re.S).group(0)
    for attr in ('id="tvVideo"', " controls ", " playsinline ", 'preload="none"',
                 'poster="img/tour-maud-hd-poster.webp"', 'width="1376" height="860"'):
        assert attr in video, attr
    assert " autoplay" not in video and " muted" not in video, "it plays only when asked, with sound"
    assert '<source src="img/tour-maud-sm.mp4" type="video/mp4">' in video
    assert '<track kind="captions" src="img/tour-maud-en-4.vtt" srclang="en" label="English" default>' in video
    # (2026-12-22) the tour's closing line and buttons gave way to the plans; the header link opens the tour
    assert "tdemo-after" not in html and 'id="td-tour"' not in html
    assert '<a class="hide-m nav-tour" href="index.html#tour">Watch the tour</a>' in html
    for f in ("tour-maud-sm.mp4", "tour-maud-hd-poster.webp", "tour-maud-en-4.vtt"):
        assert (SITE / "img" / f).is_file(), f
    assert (SITE / "img" / "tour-maud-sm.mp4").stat().st_size < 8_000_000, "the tour stays under 8 MB"
    head = (SITE / "img" / "tour-maud-sm.mp4").read_bytes()[:400_000]
    assert 0 <= head.find(b"moov") < head.find(b"mdat"), "faststart: the index comes before the media"
    for gone in ("find-tour", "tailor-tour", "projects-tour", "practise-tour", 'class="val"', 'class="val is-on"', "tv-btn"):
        assert gone not in html, gone


def test_tour_captions_are_maud_s_own_words():
    """The captions are the app tour's voice lines word for word, timed in order, each cue one line of 42 characters at most.

    /img/* is cached a year as immutable, so a re-cut track gets a new file name (tour-maud-en-4.vtt)."""
    for old in ("tour-maud-en.vtt", "tour-maud-en-2.vtt", "tour-maud-en-3.vtt", "tour-maud.mp4", "tour-maud-hd.mp4"):
        assert not (SITE / "img" / old).exists(), old
    vtt = (SITE / "img" / "tour-maud-en-4.vtt").read_text(encoding="utf-8")
    assert vtt.startswith("WEBVTT\n")
    cues = re.findall(r"(\d\d):(\d\d):(\d\d\.\d{3}) --> (\d\d):(\d\d):(\d\d\.\d{3})\n((?:.+\n?)+)", vtt)
    assert len(cues) > 30
    sec = lambda h, m, s: int(h) * 3600 + int(m) * 60 + float(s)
    last = 0.0
    for c in cues:
        a, b, text = sec(*c[0:3]), sec(*c[3:6]), c[6].strip()
        assert last < a < b <= 153, ("cues never overlap", a, b, text)
        last = b
        assert "\n" not in text and len(text) <= 42, ("one line, 42 characters at most (Netflix English)", text)
    words = " ".join(c[6].replace("\n", " ").strip() for c in cues)
    for line in ("Hi, I'm Maud.", "Pick STEM OPT, for employers that use E-Verify.",
                 "When one feels right, press Tailor and apply.", "The last click is always yours. You press Submit.",
                 "You're ready. Let's find your next job."):
        assert line in words, line
    assert "\u2014" not in vtt and "\u2013" not in vtt


def test_tour_demo_script_plays_the_tabs():
    """tour-demo.js plays one tab's scene at a time, stops for reduced motion, opens the tour in a pop-up."""
    js = (SITE / "tour-demo.js").read_text(encoding="utf-8")
    for needle in ("const root=$('td-root');if(!root)return;", "IntersectionObserver", "prefers-reduced-motion",
                   "endState", "showModal()", "tv.pause()", "'(max-width:900px)'"):
        assert needle in js, needle
    assert "wireValues" not in (SITE / "script.js").read_text(encoding="utf-8")
    home = (SITE / "index.html").read_text(encoding="utf-8")
    for gone in ("Telegram", "application(s)"):
        assert gone not in home, gone
    assert not re.search(r"\bApprove\b", home), "no batch approvals (the visa chart's 'Approved by year' is fine)"


def test_employer_lookup_is_wired():
    html = (SITE / "index.html").read_text(encoding="utf-8")
    for el in ("employer", "emp-form", "emp-q", "emp-verdict", "emp-for", "emp-since", "emp-h1b",
               "emp-perm", "emp-last", "emp-everify", "emp-status"):
        assert f'id="{el}"' in html, f"index.html lost #{el}, which script.js fills"
    assert '<script src="sponsor_core.js" defer></script>' in html and '<script src="script.js" defer></script>' in html


def test_site_is_light_only_and_has_no_inline_script():
    """The site is light only (Kofi, 2026-12-18): no theme switch, no dark styles, no theme.js."""
    assert not (SITE / "theme.js").exists()
    css = (SITE / "styles.css").read_text(encoding="utf-8")
    assert "prefers-color-scheme: dark" not in css and 'data-theme="dark"' not in css
    for page in PAGES:
        html = page.read_text(encoding="utf-8")
        assert "theme.js" not in html and "theme-toggle" not in html, page.name
        for body in re.findall(r"<script(?![^>]*\bsrc=)(?![^>]*application/ld\+json)[^>]*>(.*?)</script>", html, re.S):
            assert not body.strip(), f"{page.name}: inline script breaks the CSP"
        assert "style=" not in html, f"{page.name}: inline style breaks the CSP"


def test_home_plans_match_pricing():
    """(2026-12-22) Home shows the pricing page's plan cards and student line, word for word, after the tour;
    the compare table and benefits stay on pricing.html."""
    home = (SITE / "index.html").read_text(encoding="utf-8")
    pricing = (SITE / "pricing.html").read_text(encoding="utf-8")
    sec = re.search(r'<section class="section home-plans" aria-labelledby="plans-h">(.*?)</section>', home, re.S).group(1)
    norm = lambda t: re.sub(r"\s+", " ", t).strip()
    cards = lambda t: norm(re.search(r'<div class="plans">(.*?)</div>\s*<p class="student-line">', t, re.S).group(1))
    assert cards(sec) == cards(pricing), "the Home plan cards drifted from pricing.html"
    student = lambda t: norm(re.search(r'<p class="student-line">(.*?)</p>', t, re.S).group(1))
    assert student(sec) == student(pricing)
    assert '<a class="link" href="pricing.html">Compare all plans</a>' in sec
    assert "<table" not in sec, "the full comparison stays on the pricing page"
    order = [home.index(m) for m in ('id="product"', 'class="section home-plans"', 'id="check"')]
    assert order == sorted(order), "plans sit between the tour and the employer check"


def test_home_reviews_are_real_and_honest():
    # (2026-12-22) four real DePaul testers, their exact words, given by Kofi. No star ratings (none were
    # given), no country (none was given), no made-up faces: the plain placeholder until each sends a photo.
    html = (SITE / "index.html").read_text(encoding="utf-8")
    sec = re.search(r'<section class="section reviews".*?</section>', html, re.S).group(0)
    names = re.findall(r"<strong>([^<]+)</strong>", sec)
    assert names[:4] == ["Kobe", "Luka", "Aravind", "AJ"]
    assert set(names) == {"Kobe", "Luka", "Aravind", "AJ"}
    assert "rv-stars" not in sec and "out of 5" not in sec
    # (2026-12-23) real photos only, sent by Kofi; everyone else keeps the plain placeholder
    PHOTOS = {"Aravind": "img/rv-aravind-f3160c64.webp"}
    for li in re.findall(r'<li class="rv"[^>]*>(.*?)</li>', sec, re.S):
        who = re.search(r"<strong>([^<]+)</strong>", li).group(1)
        imgs = re.findall(r'<img src="([^"]+)"', li)
        assert imgs == ([PHOTOS[who]] if who in PHOTOS else []), (who, imgs)
    for src in PHOTOS.values():
        assert (SITE / src).exists()
    # the first row's repeats and the whole second row are hidden from screen readers
    first = re.search(r'<ul class="rv-row">(.*?)</ul>', sec, re.S).group(1)
    assert first.count('<li class="rv">') == 4 and first.count('<li class="rv" aria-hidden="true">') == 4
    assert html.index('id="product"') < html.index('class="section reviews"') < html.index('class="section home-plans"')


def test_security_txt():
    # (2026-12-22) RFC 9116: how to report a security problem. Expires must stay within a year; renew it.
    import datetime
    txt = (SITE / ".well-known" / "security.txt").read_text(encoding="utf-8")
    assert "Contact: mailto:support@sponsorjobs.ai" in txt
    exp = re.search(r"^Expires: (\S+)$", txt, re.M).group(1)
    when = datetime.datetime.fromisoformat(exp.replace("Z", "+00:00"))
    now = datetime.datetime.now(datetime.timezone.utc)
    assert now < when <= now + datetime.timedelta(days=366), "security.txt Expires is past or more than a year out; renew it"
