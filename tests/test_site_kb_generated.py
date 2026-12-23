"""Maud on the website (2026-12-21): the broker's copy of the website prompt
(worker/src/site_kb.generated.ts) must match orb/help_prompt.md, orb/kb/*.md and the WEBSITE
section in scripts/build_site_kb.py. Run `python3 scripts/build_site_kb.py` when this fails."""

from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build_site_kb.py"
GENERATED = ROOT / "worker" / "src" / "site_kb.generated.ts"
DASH = re.compile("[–—]")


def _build():
    spec = importlib.util.spec_from_file_location("build_site_kb", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_generated_prompt_is_up_to_date():
    assert GENERATED.read_text(encoding="utf-8") == _build().render(), \
        "worker/src/site_kb.generated.ts is stale: run python3 scripts/build_site_kb.py"


def test_site_prompt_is_the_app_prompt_plus_the_website_section():
    from orb import help as h
    b = _build()
    prompt = b.site_prompt()
    assert prompt.startswith(h.system_prompt())
    assert b.WEBSITE in prompt
    assert prompt.endswith(b.WEBSITE_OUTPUT)
    assert '"trial"' in b.WEBSITE_OUTPUT
    for k in ("https://sponsorjobs.ai/pricing.html", "replies by email", "Let me bring in someone from our", "Never talk about limits", "not legal or immigration advice"):
        assert k in b.WEBSITE
    for a in h.articles():
        assert f"[{a['id']}] {a['title']}" in prompt
    # byte-stable for the prompt cache: no date, and the copy rules hold
    assert not re.search(r"\b20\d\d-\d\d-\d\d\b", b.WEBSITE + b.sales_section())
    assert not DASH.search(b.WEBSITE + b.WEBSITE_OUTPUT + b.sales_section())


def test_sales_playbook_becomes_the_sales_section(tmp_path, monkeypatch):
    b = _build()
    assert b.sales_section().startswith("SALES")
    assert b.sales_section() in b.site_prompt()
    assert "The objection method" in b.sales_section()
    assert "Hard NEVER list" in b.sales_section()
    assert "Researched 2026-12-21" not in b.sales_section()  # only the text between the ===== lines
    plain = tmp_path / "plain.md"
    plain.write_text("Be honest.\n", encoding="utf-8")
    monkeypatch.setattr(b, "SALES_FILE", plain)
    assert b.sales_section().endswith("Be honest.")
    monkeypatch.setattr(b, "SALES_FILE", tmp_path / "missing.md")
    assert b.sales_section() == ""
    assert "SALES" not in b.site_prompt().split("WEBSITE (this section")[1]


def test_generated_file_holds_the_prompt_as_one_string():
    text = GENERATED.read_text(encoding="utf-8")
    m = re.search(r"export const SITE_SYSTEM_PROMPT: string = (\".*\");\n", text)
    assert m and json.loads(m.group(1)) == _build().site_prompt()
    assert "who-is-sponsorjobs-for" in text and "check-an-employer" in text


def test_app_help_prompt_is_the_site_prompt_cut_at_the_website_section():
    """The broker pins Maud's help answers to the app's help prompt by cutting the website prompt at
    its WEBSITE section (worker/src/help_prompt.ts, security batch 2): that cut must be the app's
    prompt byte for byte, and the marker must appear once."""
    from orb import help as h
    prompt = _build().site_prompt()
    mark = "\n\nWEBSITE (this section comes last"
    assert prompt.count(mark) == 1
    assert prompt.split(mark)[0] == h.system_prompt()
    assert f'WEBSITE_MARK = {json.dumps(mark)};' in (ROOT / "worker" / "src" / "help_prompt.ts").read_text(encoding="utf-8")
