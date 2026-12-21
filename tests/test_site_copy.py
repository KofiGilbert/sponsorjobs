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
    assert re.search(rf"{min(credit) // per_credit}\s*credits for \$15", pricing)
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
    """Words a visitor reads inside <main>, minus the employer panel's live data and the Autofill demo."""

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
                or "fd" in (a.get("class") or "").split())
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
    """Five blocks of text scroll past a pinned window that shows a still from Maud's tour per step.
    The tour itself plays once, in the hero frame (never twice on the page)."""
    html = (SITE / "index.html").read_text(encoding="utf-8")
    blocks = re.findall(r'<div class="val( is-on)?">\s*<picture class="val-pic">.*?alt="([^"]+)".*?</picture>\s*<h3>([^<]+)</h3>\s*<p>([^<]+)</p>', html, re.S)
    assert len(blocks) == 5, "five feature blocks, each with its own still for phones"
    assert blocks[0][0] == " is-on" and all(b[0] == "" for b in blocks[1:]), "only the first block is live without JS"
    for _, alt, h3, p in blocks:
        assert len(h3.split()) <= 8, f"heading too long: {h3}"
        assert len(p.split()) <= 20, f"line too long: {p}"
        assert len(alt.split()) >= 8, f"the still says what it shows: {alt}"
    assert html.count("<video") == 1 and html.count('class="vals-tag"') == 1 and 'class="fd"' not in html
    frames = html[html.index('<figure class="vals-frames">'):html.index("</figure>", html.index('<figure class="vals-frames">'))]
    assert "<video" not in frames and frames.count('class="vals-pic') == 5 and frames.count('class="vals-pic is-on"') == 1
    for name in ("find", "tailor", "apply", "projects", "interview"):
        for ext in ("avif", "webp"):
            f = SITE / "img" / f"tour-step-{name}-1.{ext}"
            assert f.is_file() and f.stat().st_size < 150_000, f
        assert html.count(f'img/tour-step-{name}-1.webp" width="1600" height="1000"') == 2
    for gone in ("find-tour", "tailor-tour", "projects-tour", "practise-tour", "tour-maud.mp4", "tour-maud-poster", "tour-maud-en-2"):
        assert gone not in html and not list((SITE / "img").glob(gone + "*")), gone


def test_hero_frame_is_the_tour_video():
    """The hero's screenshot turns into Maud's tour: one video in the same box, nothing loaded with the
    page, a phone file and an HD file, captions, the sound and pause buttons, and the row of parts."""
    html = (SITE / "index.html").read_text(encoding="utf-8")
    band = html[html.index('<div class="band band-app" id="fx-band">'):html.index('<section class="section" id="product"')]
    fig = band[band.index('<figure class="shot tv" id="tv">'):band.index("</figure>")]
    assert fig.index("<picture>") < fig.index("<video"), "the screenshot first, the video over it"
    assert 'fetchpriority="high"' in fig and 'img/jobs-window-tour-0ddcfe76.avif' in fig, "the screenshot stays the fast first paint"
    video = re.search(r"<video [^>]*>.*?</video>", fig, re.S).group(0)
    for attr in ('id="tvVideo"', " muted ", " playsinline ", 'preload="none"', 'width="2880" height="1800"',
                 'data-poster="img/tour-maud-hd-poster.webp"'):
        assert attr in video, attr
    assert " autoplay" not in video and " poster=" not in video and " controls" not in video, "script.js loads and starts it; nothing with the page"
    assert video.index('<source media="(max-width: 960px)" src="img/tour-maud-sm.mp4" type="video/mp4">') < video.index('<source src="img/tour-maud-hd.mp4" type="video/mp4">')
    assert '<track kind="captions" src="img/tour-maud-en-4.vtt" srclang="en" label="English">' in video
    for f, cap in (("tour-maud-hd.mp4", 10_500_000), ("tour-maud-sm.mp4", 6_000_000), ("tour-maud-hd-poster.webp", 200_000), ("tour-maud-en-4.vtt", 10_000)):
        assert (SITE / "img" / f).is_file() and (SITE / "img" / f).stat().st_size < cap, f
    for f in ("tour-maud-hd.mp4", "tour-maud-sm.mp4"):
        head = (SITE / "img" / f).read_bytes()[:400_000]
        assert 0 <= head.find(b"moov") < head.find(b"mdat"), f"{f}: faststart, the index comes before the media"
    for words in ('class="tv-btn tv-pause"', 'aria-label="Pause the tour"', 'aria-label="Tap for sound"', "<span>Tap for sound</span>", "<span>Play the tour</span>"):
        assert words in fig, words
    chapters = re.findall(r'<button class="tv-ch" type="button" aria-controls="tvVideo" data-t="([\d.]+)" data-end="([\d.]+)"( aria-current="step")?>(\w+)</button>', band)
    assert [c[3] for c in chapters] == ["Find", "Tailor", "Apply", "Projects", "Interview"]
    assert chapters[0][2] and not any(c[2] for c in chapters[1:]), "Find is marked to start with: the screenshot is the Jobs screen"
    parts = [(float(t), float(e)) for t, e, _, _ in chapters]
    assert parts[0][0] == 27.0, "the muted tour starts on the Jobs screen, like the screenshot"
    assert all(t < e for t, e in parts) and parts == sorted(parts) and all(e <= 152.2 for _, e in parts), parts
    assert parts[2][0] <= 74.82 and parts[2][1] >= 103.43, "the Apply part covers Autofill through Submit"
    assert 'class="tv-chapters" role="group" aria-label="Parts of the tour" hidden' in band, "the row shows only with the script"


def test_tour_captions_are_maud_s_own_words():
    """The captions are the app tour's voice lines word for word, timed in order, each cue one line of 42 characters at most.

    /img/* is cached a year as immutable, so a re-cut track gets a new file name (tour-maud-en-4.vtt,
    timed to the 2880x1800 recording)."""
    for gone in ("tour-maud-en.vtt", "tour-maud-en-2.vtt", "tour-maud-en-3.vtt"):
        assert not (SITE / "img" / gone).exists(), gone
    vtt = (SITE / "img" / "tour-maud-en-4.vtt").read_text(encoding="utf-8")
    assert vtt.startswith("WEBVTT\n")
    cues = re.findall(r"(\d\d):(\d\d):(\d\d\.\d{3}) --> (\d\d):(\d\d):(\d\d\.\d{3})\n((?:.+\n?)+)", vtt)
    assert len(cues) == 62
    sec = lambda h, m, s: int(h) * 3600 + int(m) * 60 + float(s)
    last = 0.0
    for c in cues:
        a, b, text = sec(*c[0:3]), sec(*c[3:6]), c[6].strip()
        assert last < a < b <= 152.2, ("cues never overlap and end inside the video", a, b, text)
        last = b
        assert "\n" not in text and len(text) <= 42, ("one line, 42 characters at most (Netflix English)", text)
    words = " ".join(c[6].replace("\n", " ").strip() for c in cues)
    for line in ("Hi, I'm Maud.", "Pick STEM OPT, for employers that use E-Verify.",
                 "When one feels right, press Tailor and apply.", "The last click is always yours. You press Submit.",
                 "You're ready. Let's find your next job."):
        assert line in words, line
    assert sec(*cues[0][0:3]) == 1.62, "the hello starts where Maud does in the Google recording"
    assert "—" not in vtt and "–" not in vtt


def test_tour_video_script_follows_the_steps():
    """The hero tour starts muted only when straight and in view; with sound on it plays from the hello.
    The features follow the scroll with stills, with no video code left there."""
    js = (SITE / "script.js").read_text(encoding="utf-8")
    hero = js[js.index("function wireHeroTour"):js.index("function wireValues")]
    for needle in ('setMode("muted")', "v.muted = false", "listen(0)", "reducedMotion", "IntersectionObserver",
                   'tt.mode = "hidden"', "userPaused", '"is-flat"', '"fx-flat"', 'v.preload = "auto"', "requestVideoFrameCallback",
                   '{ once: true, passive: true }'):
        assert needle in hero, needle
    vals = js[js.index("function wireValues"):js.index("// ---- 7.")]
    for gone in ("video", "tvVideo", "seek(", "play("):
        assert gone not in vals, gone
    fx = (SITE / "scroll-fx.js").read_text(encoding="utf-8")
    assert '"is-flat"' in fx and '"fx-flat"' in fx and ".tv-chapters" in fx
    css = (SITE / "styles.css").read_text(encoding="utf-8")
    assert "@keyframes band-ripple" in css and "@keyframes band-breathe" in css
    rm = css[css.index("@keyframes band-ripple"):]
    assert "@media (prefers-reduced-motion: reduce) { .band-bg::before, .band-bg::after { animation: none; }" in rm
    assert "wireFillDemo" not in js and "Filling: First name" not in js
    for gone in ("Telegram", "Approve", "application(s)"):
        assert gone not in (SITE / "index.html").read_text(encoding="utf-8"), gone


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
