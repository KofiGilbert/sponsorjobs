"""Maud on the website (site/maud-chat.js, 2026-12-21): the chat bubble and panel on every page.

The end to end run (tests/js/test_site_maud_chat.js) drives the real pages, served with the site's
own CSP, against the local fake of the /site/* API (tests/js/site_maud_fake.js). The checks here
guard the copy and the wiring that the run cannot see.
"""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
JS = (SITE / "maud-chat.js").read_text(encoding="utf-8")
try:
    from tests.test_form_widgets import _playwright_dir
except ImportError:                                   # run from the tests folder
    from test_form_widgets import _playwright_dir  # type: ignore

# Page-aware opening lines (Kofi, 12-21, after Nielsen Norman Group): plans on pricing, jobs elsewhere.
GREETINGS = ("Hi! I'm Maud, your SponsorJobs assistant. How can I help you today?",
             "Hi! I'm Maud.")   # the pop-out card: the same greeting, split over two lines
# Starter questions by page (Kofi, 12-22, after Intercom's pricing-page chips).
PAGE_CHIPS = {
    # Kofi, 12-25: testers did not know it is a desktop app, so getting started leads
    "index": ["How do I start using SponsorJobs?", "How do I find jobs that sponsor visas?", "What does the free trial include?"],
    "pricing": ["Which plan is right for me?", "What do I get with Pro?", "Is there a student plan?"],
    "download": ["How do I start my free trial?", "Which computers does it work on?", "What happens after I install it?"],
    "help": ["How do I fix my resume layout?", "How do I find STEM OPT jobs?", "Can I talk to a person?"],
    "paid": ["What do I do next?", "How do I tailor my first resume?", "How do I find jobs that sponsor visas?"],
    "notfound": ["Where do I download the app?", "How much does it cost?", "How do I find jobs that sponsor visas?"],
}


def _strings() -> list[str]:
    return re.findall(r'"((?:[^"\\\n]|\\.)*)"', JS)


def test_copy_rules():
    for s in _strings():
        assert not re.search(r"[–—]", s), f"dash in {s!r}"
        assert not re.search(r"\bCVs?\b", s), f"say resume: {s!r}"
        assert "!" not in s or s in GREETINGS, f"exclamation mark in {s!r}"
    for g in GREETINGS:
        assert g in JS
    for key, chips in PAGE_CHIPS.items():
        assert f"{key}: [" + ", ".join(f'"{c}"' for c in chips) + "]" in JS, key
        # chips are whole questions in the visitor's words (Kofi, 12-25), so up to 8 words
        assert all(len(c.split()) <= 8 and c.endswith("?") for c in chips), key
    assert "var CHIPS = PAGE_CHIPS[pageKey()] || PAGE_CHIPS.index;" in JS
    assert '<body data-page="notfound">' in (ROOT / "site" / "404.html").read_text(encoding="utf-8")
    assert "Is my data private?" not in JS, "the privacy chip left the chips (still answered when typed)"
    for words in ('"AI assistant"', '"Waiting for a teammate"', '"SponsorJobs team"', '"Maud, AI assistant"', '" joined the chat"'):
        assert words in JS, words
    assert "You're talking to our team" not in JS and "Answers about SponsorJobs" not in JS


def test_device_goes_with_each_question_and_names_the_download_button():
    """Kofi, 12-25: Maud's steps and the button under her answer fit the visitor's computer; a phone
    or tablet, which cannot run the app, gets no download button."""
    assert "function deviceKind()" in JS and "var DEVICE = deviceKind();" in JS
    body = re.search(r"var body = \{[^}]*\};", JS).group(0)
    assert "device: DEVICE" in body
    for kind in ('"mobile"', '"windows"', '"mac"', '"linux"', '"unknown"'):
        assert f"return {kind};" in JS, kind
    assert ('var DOWNLOAD_LABEL = { mac: "Download for Mac", windows: "Download for Windows", '
            'linux: "Download for Linux", unknown: "Download SponsorJobs" };') in JS
    assert 'a.type === "trial" && DOWNLOAD_LABEL[DEVICE]' in JS, "no button where the label is missing (a phone)"
    assert "mobile:" not in JS.split("var DOWNLOAD_LABEL")[1].split(";")[0]
    assert '"Start free trial"' not in JS
    # the same reading of a phone as the download buttons (site/script.js detectOS)
    script = (SITE / "script.js").read_text(encoding="utf-8")
    phone = '/iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)'
    assert phone in script and phone in JS


def test_team_faces_never_use_initials():
    """No letter-initial avatars (Kofi): a teammate without a photo gets the person placeholder."""
    assert "charAt(0)" not in JS and "[0].toUpperCase" not in JS and ".substr(0, 1)" not in JS
    assert "personIcon()" in JS


def test_never_explains_limits_or_escalation():
    """Kofi, 12-21: no counts, limits, ceilings, busy, or how the hand-off works in the widget."""
    words = " ".join(s for s in _strings() if " " in s).lower()
    for banned in ("left", "limit", "ceiling", "busy", "questions today", "quota", "escalat"):
        assert banned not in words, banned
    assert "d.left" not in JS and "d.reason" not in JS, "the widget never shows a count or a reason code"


def test_ai_first_no_person_offered_by_the_panel():
    """Kofi, 12-21 (Intercom Fin's pattern): the panel never offers a person by itself. The
    only ways to the hand-off form are a handoff action from the server and its human mode."""
    assert "mc-foot" not in JS and "mc-foot" not in (SITE / "styles.css").read_text(encoding="utf-8")
    assert JS.count('"Talk to a person"') == 2, "only the server action's button and the form title"
    assert '[{ type: "handoff" }]' not in JS, "the widget never adds a handoff action of its own"


def test_server_words_never_become_markup():
    assert "innerHTML" not in JS and "insertAdjacentHTML" not in JS and "outerHTML" not in JS
    assert "document.write" not in JS and "eval(" not in JS


def test_every_page_has_the_chat_and_none_loads_turnstile_up_front():
    footer = (ROOT / "scripts" / "site_partials" / "footer.html").read_text(encoding="utf-8")
    assert '<script src="maud-chat.js" defer></script>' in footer
    for page in SITE.glob("*.html"):
        html = page.read_text(encoding="utf-8")
        if "<!-- partial:footer -->" in html:
            assert "maud-chat.js" in html, page.name
        assert "challenges.cloudflare.com" not in html, f"{page.name} loads Turnstile with the page"


def test_config_constants():
    assert 'var API_BASE = "https://api.sponsorjobs.ai";' in JS
    assert re.search(r'var TURNSTILE_SITE_KEY = "[^"]+";', JS)
    assert "sessionStorage" in JS and "localStorage" not in JS


def test_csp_allows_the_chat():
    headers = (SITE / "_headers").read_text(encoding="utf-8")
    csp = next(l for l in headers.splitlines() if "Content-Security-Policy" in l)
    script = re.search(r"script-src ([^;]+);", csp).group(1)
    connect = re.search(r"connect-src ([^;]+);", csp).group(1)
    frame = re.search(r"frame-src ([^;]+);", csp).group(1)
    assert "https://challenges.cloudflare.com" in script
    assert "https://api.sponsorjobs.ai" in connect
    img = re.search(r"img-src ([^;]+);", csp).group(1)
    assert img.split() == ["'self'", "data:", "https://api.sponsorjobs.ai"], "team photos come from the API host only"
    assert frame.strip() == "https://challenges.cloudflare.com"
    assert "default-src 'none'" in csp and "frame-ancestors 'none'" in csp and "style-src 'self';" in csp


def test_privacy_policy_covers_the_website_chat():
    html = (SITE / "privacy.html").read_text(encoding="utf-8")
    assert 'href="#site-chat"' in html and 'id="site-chat"' in html
    section = html[html.index('id="site-chat"'):html.index('id="share"')]
    for words in ("30 days", "email address", "Turnstile", "AI model"):
        assert words in section, words


@pytest.mark.skipif(not shutil.which("node") or _playwright_dir() is None,
                    reason="needs node + playwright (shell-electron devDependency)")
def test_website_chat_end_to_end():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_site_maud_chat.js")],
                         capture_output=True, text=True, timeout=240)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-3000:] + out.stderr[-3000:]
