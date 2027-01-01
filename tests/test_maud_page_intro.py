"""Maud explains Projects on a person's first visit (Kofi, 2026-12-17).

One line in Maud's bubble, "How it works" (the small chat asks Maud's help) and "Got it". Once per
page on this computer, never over a nudge, a build, Autofill or typing, gone when they leave.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text()
BODY = re.search(r"function orbPageIntro\(page\) \{(.*?)\n  \}\n", JS, re.S).group(1)


def test_shown_from_show_view_once_per_page():
    show = re.search(r"function showView\(name\) \{(.*?)\n  \}\n", JS, re.S).group(1)
    assert "orbPageIntro(name)" in show
    assert "localStorage.getItem(orbIntroKey(page))" in BODY
    assert 'localStorage.setItem(orbIntroKey(page), "1")' in BODY
    # (2026-12-24) only the resume page keeps a line: the pages the tour shows have none
    assert re.search(r"resume: \{ text: \[\"orb\.intro\.resume\"", JS)
    for page in ("projects", "jobs", "cvs", "tracker", "prep"):
        assert not re.search(page + r": \{ text: \[\"orb\.intro\.", JS), page
    # no line on Home, Plans or Settings (no popup right after sign-in or on a pricing page)
    block = re.search(r"const ORB_INTRO = \{(.*?)\n  \};", JS, re.S).group(1)
    for page in ("dashboard", "profile", "setup", "upgrade", "plans"):
        assert not re.search(r"\n    " + page + r": \{", block), page


def test_never_over_other_work():
    for guard in ("BG_BUILD", "ORB.nudge", "orbAutofillBar()", "orbFillingNow()", "orbTyping()", "!ORB.on",
                  "classList.contains(\"is-active\")"):
        assert guard in BODY, guard
    # a nudge waits while the intro shows, and leaving the page takes it away
    assert "ORB.intro || ORB.nudge || BG_BUILD || orbWelcomeBusy() || orbOnSite()) q.set(\"peek\", \"1\")" in JS
    assert "if (ORB.intro && ORB.intro !== page) { orbHideMsg(); orbPush(); }" in BODY
    # (2026-12-18) every page gets its line on its first visit: no "one line a session" limit
    # any more. Never over a pop-up, Maud's welcome or tour, and Jobs waits for its own
    # sponsorship question
    assert "ORB.introSaid ||" not in BODY and "ORB.introSaid = true;" in BODY
    assert BODY.count("orbWelcomeBusy()") == 2
    assert "document.querySelectorAll(ORB_OVERLAYS)" in BODY
    assert "it.wait && it.wait()" in BODY


def test_buttons():
    assert '"orb.intro.how", "How it works"' in BODY and '"orb.intro.ok", "Got it"' in BODY
    assert "miniIntroAsk(OT(it.ask[0], it.ask[1]))" in BODY
    ask = re.search(r"function miniIntroAsk\(q\) \{(.*?)\n  \}\n", JS, re.S).group(1)
    assert 'miniOpen("bubble")' in ask and "if (MINI.open) miniSend(q)" in ask


def test_every_language_has_the_words_and_they_are_short():
    for lang in ("en", "de", "es", "fr", "pt"):
        loc = json.loads((ROOT / f"ui/static/locales/{lang}.json").read_text())
        for k in ("orb.intro.resume", "orb.intro.resumeQ", "orb.intro.how", "orb.intro.ok"):
            assert loc.get(k), (lang, k)
            assert "—" not in loc[k] and "–" not in loc[k], (lang, k)
