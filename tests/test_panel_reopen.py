"""(2026-12-01, the owner) Reopening a resume chat after closing the side panel showed only the
chat: no resume and no Apply button. A new visit reveals the resume panel again on its first state;
inside one visit, closing the panel is still respected on later messages."""
from pathlib import Path

APP = (Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def test_a_new_visit_reveals_the_resume_again():
    i = APP.index("async function resumeBuilder()")
    body = APP[i:i + 600]
    assert "Panel.forgetPdf()" in body and body.index("Panel.forgetPdf()") < body.index('showView("builder")')
    assert 'forgetPdf() { lastPdf = ""; },' in APP


def test_inside_a_visit_a_closed_panel_stays_closed():
    i = APP.index("noteBuild(pdfUrl) {")
    body = APP[i:i + 400]
    assert "if (pdfUrl !== lastPdf)" in body and 'open("cv")' in body
