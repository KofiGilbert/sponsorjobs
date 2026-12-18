"""(2026-12-14, the owner) the browser bar's buttons are ONE style in light and dark: Back to
Tracker, back, forward, reload, Resume and Open in browser share the theme tokens; only Autofill,
the feature, has its own colour."""
import re
from pathlib import Path

CSS = (Path(__file__).resolve().parents[1] / "ui" / "static" / "styles.css").read_text()


def _rules(sel_re):
    return [m.group(0) for m in re.finditer(r"(?m)^[^{}\n]*" + sel_re + r"[^{}\n]*\{[^}]*\}", CSS)]


def test_bar_buttons_share_one_themed_style():
    base = CSS[CSS.index(".bb-btn, .bb-leave {"):][:300]
    for tok in ("var(--border-strong)", "var(--surface)", "var(--ink-2)"):
        assert tok in base
    for rule in _rules(r"\.bb-(?:btn|leave)"):
        if "bb-fillhere" in rule:
            continue
        assert not re.search(r"#[0-9a-fA-F]{3,6}\b", rule), rule          # no dark-only hex colours
        assert "--good" not in rule and "--accent" not in rule, rule


def test_only_autofill_has_its_own_colour():
    # (2026-12-17, the owner) Autofill wears Maud's blue, solid with white text, the same in light
    # and dark (like VS Code's blue Update button), so it stands out and people remember it.
    fill = "".join(_rules(r"\.bb-fillhere"))
    assert "background: #1E5BFF" in fill and "color: #fff" in fill
    assert "--good" not in fill                                             # no longer the green
    base = CSS[CSS.index(".bb-btn.bb-fillhere {"):][:200]
    assert "#1E5BFF" in base
