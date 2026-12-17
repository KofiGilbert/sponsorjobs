"""The plan welcome pop-up's three numbers each carry a ONE-line label (the owner, 2026-12-17):
"resumes a month", never the period on a second line. The pop-up is 560 wide so the longest label
in every language fits in three equal boxes (measured in a browser, Portuguese quarterly)."""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")


def _show_welcome() -> str:
    i = JS.index("function showWelcomePass(")
    return JS[i:JS.index("\n  }\n", i)]


def test_no_second_line_for_the_period():
    body = _show_welcome()
    assert "<br>" not in body
    assert "const each = (label) => per ?" in body


def test_labels_never_wrap_and_boxes_are_equal():
    assert re.search(r"\.welcome-pass-stats span \{[^}]*white-space: nowrap", CSS)
    assert "grid-template-columns: repeat(3, minmax(0, 1fr))" in CSS
    assert "#welcomePass .welcome-pass { width: min(560px" in CSS


def test_every_language_keeps_labels_short():
    # The browser check passed with these lengths; anything longer needs a new measurement.
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / f"ui/static/locales/{lang}.json").read_text(encoding="utf-8"))
        for per in ("upg.perMonth", "upg.perQuarter"):
            for k in ("upg.statResumes", "upg.statInterviews"):
                assert len(f"{d[k]} {d[per]}") <= 25, (lang, k, per)
        assert len(d["upg.statAlerts"]) <= 18, lang
