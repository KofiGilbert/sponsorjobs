"""Home says "Getting your jobs ready" above the grey cards while the first job list downloads
(Kofi chose this on 2026-12-18)."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text()


def test_loading_answer_shows_the_line_above_the_skeleton():
    assert "el.innerHTML = homeLoadingLineHtml() + feedLoadingHtml(r.feed)" in JS
    assert 'I18N.t("home.gettingReady", "Getting your jobs ready")' in JS


def test_every_locale_has_the_line():
    for f in (ROOT / "ui/static/locales").glob("*.json"):
        assert json.loads(f.read_text()).get("home.gettingReady"), f.name


def test_line_is_quiet_text():
    css = (ROOT / "ui/static/styles.css").read_text()
    assert ".home-loading-line {" in css and "color: var(--muted)" in css
