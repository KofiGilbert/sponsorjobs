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


STEPS_3_TO_5 = (
    "3. Open SponsorJobs and enter your email. Type the 6-digit code we send you. Your 7-day free trial starts, no card needed.",
    "4. Tell us your visa and the jobs you want, and add your resume.",
    "5. Follow the short tour. It ends on Home.",
)


def test_website_visitors_get_the_steps_from_download_to_jobs():
    """Kofi, 12-25: visitors do not have the app yet, so every how-to answer starts with the steps
    from the download to the job board, worded for their computer, then answers the question."""
    w = _build().WEBSITE
    assert "Visitors on the website do not have the app yet" in w
    assert "Every how-to answer starts with the five steps below" in w
    for line in ("1. Download SponsorJobs for your Mac with the button below.",
                 "2. Open the file and drag SponsorJobs to Applications.",
                 "1. Download SponsorJobs for your Windows PC with the button below.",
                 "2. Open SponsorJobs-Setup.exe and follow the steps.",
                 "1. Download SponsorJobs for Linux with the button below.",
                 "2. Open the .deb file, or run the .AppImage.",
                 "1. Download SponsorJobs for your computer with the button below.",
                 "SponsorJobs is an app for your computer. Open sponsorjobs.ai on your laptop to download it.",
                 *STEPS_3_TO_5):
        assert line in w, line
    # the device names in the prompt are the broker's words for PERSON CONTEXT (src/site_chat.ts)
    ts = (ROOT / "worker" / "src" / "site_chat.ts").read_text(encoding="utf-8")
    for word in ("Mac", "Windows PC", "Linux computer", "phone or tablet", "unknown"):
        assert f'"{word}"' in ts, word
    for heading in ("  Mac:", "  Windows PC:", "  Linux computer:", "  unknown:", "Device phone or tablet"):
        assert heading in w, heading
    # the tour ends on Home: each question carries on from there, never Jobs and straight back to Home
    assert "then click Jobs on the left" not in w
    assert 'A question about getting started ends with "6. Click Jobs on the left."' in w
    assert "tailoring a resume goes straight to pasting the job on Home" in w
    sales = _build().sales_section()
    assert "5. Follow the short tour. It ends on Home.\n6. Click Jobs on the left." in sales
    for how in ("finding\n  jobs", "tailoring a resume", "Autofill", "practice interviews", "buying a plan or\n  credit",
                "the student price", "signing in on another computer", "cancelling a plan"):
        assert how in w, how


def test_website_answers_are_steps_or_short_parts_never_a_wall():
    """Kofi, 12-25: no lumped paragraphs. Doing more than one thing = numbered steps, one action a
    line; anything else = a one-line answer, then parts of at most 2 short sentences; plan choice
    is never steps."""
    w = _build().WEBSITE
    assert "numbered steps: one action per step,\n     one line each" in w
    assert "one line that answers the question first" in w
    assert "at most 2 short sentences each, with a blank line between them" in w
    assert "Never one long\n     paragraph" in w
    assert "Choosing a plan, prices and what a plan or the trial includes are never steps" in w
    sales = _build().sales_section()
    assert "four buttons" not in sales and "Open Jobs in the SponsorJobs app" not in sales
    assert "\n".join(STEPS_3_TO_5) in sales, "the Home questions' examples use the same steps"


def test_no_install_warning_talk_for_customers():
    """Kofi, 12-25: written for a paying customer of a signed app: no unsigned or security-warning
    wording anywhere Maud or a customer reads it."""
    prompt = _build().site_prompt()
    for banned in ("code-signed", "Open Anyway", "SmartScreen", "Run anyway", "not signed", "install-warning"):
        assert banned not in prompt, banned
        for page in (ROOT / "site").glob("*.html"):
            assert banned not in page.read_text(encoding="utf-8"), (banned, page.name)
    assert not (ROOT / "orb" / "kb" / "install-warning.md").exists()
