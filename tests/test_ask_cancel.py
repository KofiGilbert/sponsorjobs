"""(2026-12-12, the owner) A new Autofill, or leaving the page, cancels any question still waiting
on the person: the engine's wait closes and the bar lets it go, so Maud never stays mid-form."""
import re
from pathlib import Path

SRC = (Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js").read_text()


def _body(name: str) -> str:
    i = SRC.index(f"function {name}(")
    return SRC[i:SRC.index("\n  }\n", i)]


def test_new_autofill_and_page_gone_cancel_open_questions():
    assert "askCancelAll();" in _body("fillRunStart")
    assert "askCancelAll();" in _body("pageGone")


def test_cancel_closes_each_open_ask_on_the_engine_and_clears_the_bar():
    body = _body("askCancelAll")
    assert '"/api/autoapply/agent/ask/close"' in body and "st.id" in body and "AA_ASK.clear()" in body
    assert re.search(r"st = \{ answers: \{\}, cur: null, note: \"\", id: ask\.id \|\| \"\" \}", SRC)



MAIN = (Path(__file__).resolve().parents[1] / "shell-electron" / "main.js").read_text()


def test_leaving_the_page_with_questions_on_it_tells_the_app():
    # guideEnd remembers the page the person has questions on
    assert "_needsPage = guide.where && guide.where !== \"none\" ? { wc, path: pathOf(wc.getURL()) } : null;" in MAIN
    body = MAIN[MAIN.index("function needsPageLeft("):MAIN.index("\n}\n", MAIN.index("function needsPageLeft("))]
    assert "appDriving()" in body and "pathOf(url) === _needsPage.path" in body and "page_gone: true" in body
    # both kinds of pane navigation check it
    assert "paneNavigated(wc, url); needsPageLeft(wc, url); });" in MAIN
    assert "{ paneNavigated(wc, url); needsPageLeft(wc, url); }" in MAIN
