"""(2026-12-14, Home Depot) a long button label in Maud's bubble wraps inside the bubble: before,
"Use the resume for Operations Business Analyst at The Home Depot" kept to one line (the base .btn
is nowrap) and ran out past the bubble's left edge."""
import re
from pathlib import Path

CSS = (Path(__file__).resolve().parent.parent / "ui" / "static" / "orb.css").read_text(encoding="utf-8")


def test_bubble_buttons_wrap_inside_the_bubble():
    rule = re.search(r"\.orb-bubble \.bb-fill \.btn \{([^}]*)\}", CSS)
    assert rule, "the bubble's button rule is missing"
    body = rule.group(1)
    assert "max-width: 100%" in body
    assert "white-space: normal" in body
