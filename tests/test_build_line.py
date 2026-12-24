"""The resume build's live line in the chat (Kofi, 2026-12-03: "the way Claude Code does it").

While a build runs the chat shows ONE line: a small spinner and the step it is on now, in short
plain present tense ending in "…". The next step replaces the line with a short fade; finished
steps leave no ✓ list behind (they are listed, past tense, under the summary row once the build
ends). Pins:
* the feed itself, under node (tests/js/test_build_line.js): one line, replaced not appended,
  gone when the request ends;
* every step verb the engine emits has its own short line, and every locale carries it;
* the past-tense step list reads as sentences (the two broken lines Kofi saw are gone);
* the fade respects prefers-reduced-motion.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
ENGINE = [ROOT / "ui" / "session.py", ROOT / "tailoring" / "assembler.py", ROOT / "tailoring" / "linefit.py"]
STEP = re.compile(r"""(?:_say|_activity\.step)\(\s*(?:"[^"]*"|[^,()]+),\s*"([^"]+)"(?:,\s*f?"([^"]*)")?""")


def _bm_now() -> dict[str, tuple[str, str]]:
    block = APP[APP.index("  const BM_NOW = {"):APP.index("  const bmNowLine")]
    return {v: (k, w) for v, k, w in re.findall(r'"([^"]+)": \["([^"]+)", "([^"]+)"\]', block)}


def _engine_steps() -> list[tuple[str, str]]:
    out = []
    for p in ENGINE:
        out += STEP.findall(p.read_text(encoding="utf-8"))
    return out


def test_the_live_line_is_one_line_that_is_replaced_not_appended():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_build_line.js")], capture_output=True,
                         text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


def test_every_engine_step_has_a_short_present_tense_line():
    lines = _bm_now()
    verbs = {v for v, _s in _engine_steps()}
    assert {"Reading the job", "Crafting bullets", "Fitting the page", "Compiling"} <= verbs   # the scan works
    missing = sorted(verbs - set(lines))
    assert not missing, f"step verbs with no live line in app.js BM_NOW: {missing}"
    for verb, (_k, words) in lines.items():
        assert words.endswith("…") and ":" not in words and len(words) <= 48, words
        # present tense, its own verb ("Compiling" is the engine's word: the person reads "Making your PDF…")
        assert words.split(" ")[0] == ("Making" if verb == "Compiling" else verb.split(" ")[0]), (verb, words)


def test_every_locale_carries_the_lines():
    keys = {k for k, _w in _bm_now().values()}
    for loc in ("en", "de", "es", "fr", "pt"):
        data = json.loads((ROOT / "ui" / "static" / "locales" / f"{loc}.json").read_text(encoding="utf-8"))
        for k in keys:
            assert data.get(k, "").endswith("…"), (loc, k)
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    for k, w in _bm_now().values():
        assert en[k] == w, (k, en[k], w)                # English matches the fallback in app.js


def test_the_finished_steps_read_as_sentences():
    said = " | ".join(f"{v} {s}" for v, s in _engine_steps())
    for broken in ("kept: more lines reach the right edge", "every role's bullets, sized to the lines",
                   "that ran over one page, trying a smaller change", "no better than before, keeping"):
        assert broken not in said
    # A summary after its verb starts with a word that joins it ("by", "with", "and", "in", "to"...),
    # never a bare clause or a colon.
    for verb, summary in _engine_steps():
        if summary and not summary[0].isdigit() and not summary.startswith("{"):
            assert ":" not in summary, (verb, summary)


def test_no_check_list_while_it_builds_and_the_fade_respects_reduced_motion():
    feed = APP[APP.index("  (function buildFeed() {"):APP.index("    window.__buildFeed = {")]
    assert "bmStepsHTML" not in feed and "✓" not in feed and ".bm-live" not in feed
    assert 'el("span", "bm-now")' in feed and ".replaceWith(now)" in feed
    assert re.search(r"\.bm-now \{[^}]*animation: bm-now-in", CSS)
    reduced = CSS[CSS.index("@media (prefers-reduced-motion: reduce) {\n  .act-spin"):]
    assert ".bm-now { animation: none; }" in reduced[:reduced.index("}\n\n")]
