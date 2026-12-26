"""The trial notice and the job list's load error (2026-12-09, the owner disliked both).

  * Home has no trial line under its title any more (the grey "Your free trial has ended. See
    plans" that "destroys the page").
  * A trial that really ran out (its 7 days or its 3 resumes) gets ONE small dialog the first time
    the app sees it: "Your free trial has ended", one line, See plans / Not now. It is remembered
    per account once closed by any way (a button, the x, Esc, outside) and never shows again.
  * An account that never could have a trial here ("paid_before", "email", "device") is never
    told its trial ended: no dialog, and plan copy says "Choose a plan". The engine keeps
    "paid_before" from the broker's /me/usage (it used to drop it).
  * No plan status in the sidebar (removed the same day: tests/test_upgrade_fade_rail.py has the
    header's "Upgrade" and the profile menu's "Choose a plan" that replaced it).
  * A job list that could not load is ONE centred block (icon, heading, one line, Try again).
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
TRIAL_JS = ROOT / "ui" / "static" / "trial_core.js"
LOCALES = ROOT / "ui" / "static" / "locales"
NODE = shutil.which("node")

ENDED_TIME = "{access:'preview',trial:{state:'ended',ended_reason:'time'}}"
ENDED_RESUMES = "{access:'preview',trial:{state:'ended',ended_reason:'resumes'}}"
PAID_BEFORE = "{access:'preview',trial:{state:'ended',ended_reason:'paid_before'}}"
EMAIL_HAD = "{access:'preview',trial:{state:'ended',ended_reason:'email'}}"
DEVICE_HAD = "{access:'preview',trial:{state:'ended',ended_reason:'device'}}"
NONE = "{access:'preview',trial:{state:'none'}}"
PAID = "{access:'paid',trial:{state:'ended',ended_reason:'time'}}"
NOW = "Date.parse('2026-12-10T12:00:00Z')"


def _node(expr: str):
    code = f"const S = require({json.dumps(str(TRIAL_JS))}); console.log(JSON.stringify({expr}));"
    out = subprocess.run([NODE, "-e", code], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def _fn(name: str, size: int = 1600) -> str:
    return APP_JS.split(f"function {name}(", 1)[1][:size]


# --------------------------------------------------------------------------- the engine
def test_access_from_usage_keeps_paid_before():
    import ui.app as A
    for why in ("time", "resumes", "email", "device", "paid_before"):
        got = A._access_from_usage({"access": "preview", "trial": {"state": "ended", "ended_reason": why}})
        assert got["trial"]["ended_reason"] == why, why
    assert A._access_from_usage({"access": "preview", "trial": {"state": "ended",
                                 "ended_reason": "made_up"}})["trial"]["ended_reason"] is None


# --------------------------------------------------------------------------- Home
def test_home_has_no_trial_line():
    home = INDEX.split('id="view-dashboard"', 1)[1].split('id="view-jobs"', 1)[0]
    assert "trial-line" not in home and "homeTrialLine" not in home
    assert "homeTrialLine" not in APP_JS
    # the words that sat there are not painted on Home by any other route
    paint = _fn("paintTrialLines", 900)
    assert "#jobsTrialLine" in paint and "preview.ended" not in paint


# --------------------------------------------------------------------------- the rules (node)
@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_only_a_trial_that_ran_out_gets_the_notice():
    assert _node(f"[S.endedNotice({ENDED_TIME}), S.endedNotice({ENDED_RESUMES})]") == [True, True]
    for st in (PAID_BEFORE, EMAIL_HAD, DEVICE_HAD, NONE, PAID, "{access:'trial',trial:{state:'active'}}", "{}"):
        assert _node(f"S.endedNotice({st})") is False, st


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_never_eligible_accounts_hear_choose_a_plan():
    for st in (EMAIL_HAD, DEVICE_HAD):
        assert _node(f"S.neverEligible({st})") is True, st
        assert _node(f"S.sideLink({st})") == {"text": "", "link": "Choose a plan", "go": "plans"}
        assert _node(f"S.sideStatus({st}, {NOW})") == {"top": "", "link": "Choose a plan", "go": "plans"}
    # a cancelled plan is never told its trial ended either, and says renew (2026-12-09)
    assert _node(f"S.neverEligible({PAID_BEFORE})") is True
    assert _node(f"S.sideLink({PAID_BEFORE})") == {"text": "", "link": "Renew plan", "go": "plans"}
    assert _node(f"S.sideStatus({PAID_BEFORE}, {NOW})") == {"top": "Subscription cancelled", "link": "Renew plan",
                                                            "go": "plans"}
    for st in (ENDED_TIME, ENDED_RESUMES, NONE, PAID):
        assert _node(f"S.neverEligible({st})") is False, st


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_sidebar_status_words():
    assert _node(f"S.sideStatus({ENDED_TIME}, {NOW})") == {"top": "Trial ended", "link": "See plans", "go": "plans"}
    act = "{access:'trial',trial:{state:'active',ends_at:'2026-12-15T12:00:00Z',resumes_left:%s}}"
    assert _node(f"S.sideStatus({act % 2}, {NOW})") == {"top": "Free trial", "link": "2 resumes left", "go": "plans"}
    assert _node(f"S.sideStatus({act % 1}, {NOW})")["link"] == "1 resume left"
    soon = "{access:'trial',trial:{state:'active',ends_at:'2026-12-11T08:00:00Z',resumes_left:2}}"
    assert _node(f"S.sideStatus({soon}, {NOW})")["link"] == "Ends tomorrow"
    # nothing on a plan, before any trial, or from a broker that does not say
    for st in (PAID, NONE, "{tier:'free'}", "null"):
        assert _node(f"S.sideStatus({st}, {NOW})") is None, st


# --------------------------------------------------------------------------- the page
def test_the_notice_is_the_plan_prompt_once_per_account():
    body = _fn("maybeTrialNotice", 700)
    assert "SJTrial.endedNotice(SJ_ACCT)" in body and "trialNoticeSeen(which)" in body
    assert 'window.__planPrompt?.(which === "cancelled" ? "cancelled_notice" : "trial_notice")' in body
    # never over another dialog, the sign-in screen or the interview stage
    assert '".down, #signinScreen, #upgModal"' in body and ".r1-stage" in body
    # remembered per account, set when it closes by ANY way (Not now, See plans, x, Esc, outside:
    # each of them runs closePlanPrompt)
    assert ('(which === "cancelled" ? "sj.cancelNoticeSeen." : "sj.trialNoticeSeen.")\n'
            '    + String(ACCT_EMAIL || "anon").toLowerCase()') in APP_JS
    close = _fn("closePlanPrompt", 300)
    assert 'b.dataset.kind === "trial_notice"' in close and "markTrialNoticeSeen()" in close
    assert 'b.dataset.kind === "cancelled_notice"' in close and 'markTrialNoticeSeen("cancelled")' in close
    assert '$("#planPromptGo")?.addEventListener("click", () => { closePlanPrompt();' in APP_JS
    for wire in ('$("#planPromptLater")?.addEventListener("click", closePlanPrompt)',
                 '$("#planPromptClose")?.addEventListener("click", closePlanPrompt)',
                 'if (e.key === "Escape" && !$("#planPrompt")?.hidden) closePlanPrompt();',
                 'if (e.target === e.currentTarget) closePlanPrompt();'):
        assert wire in APP_JS, wire
    # read after every account read, once the sign-up screen has had its say
    acct = APP_JS.split("async function loadAccount() {", 1700)[1][:900]
    assert acct.index("syncSignupFirst();") < acct.index("maybeTrialNotice();")


def test_the_notice_words_and_one_primary():
    assert ('trial_notice: ["plan.endedH", "Your free trial has ended", "plan.noticeP", '
            '"Choose a plan to keep using SponsorJobs."]') in APP_JS
    # the owner (2026-12-09): standard wording, never "A plan keeps you tailoring."
    assert "keeps you tailoring" not in APP_JS
    box = INDEX.split('id="planPrompt"', 1)[1].split("</div>\n  </div>", 1)[0]
    assert box.count("btn-primary") == 1 and 'id="planPromptLater"' in box
    # the trial notice never turns into the sign-up gate
    assert 'kind === "trial_notice" || kind === "trial_ended") return null' in APP_JS


def test_a_trial_ended_refusal_for_a_never_eligible_account_says_choose_a_plan():
    assert 'never_trial: ["plan.choose", "Choose a plan"' in APP_JS
    pp = APP_JS.split("window.__planPrompt = (kind) => {", 1)[1][:400]
    assert 'if (kind === "trial_ended" && window.SJTrial && SJTrial.neverEligible(SJ_ACCT)) kind = "never_trial";' in pp


def test_the_sidebar_has_no_plan_status_any_more():
    foot = INDEX.split('<div class="sidebar-foot">', 1)[1].split("</aside>", 1)[0]
    assert 'id="sidePlan"' not in foot and "side-plan" not in foot
    assert "sidePlan" not in APP_JS and ".side-plan" not in CSS


# --------------------------------------------------------------------------- the load error
def test_the_load_error_is_one_centred_block():
    html = _fn("feedFailHtml", 900)
    assert 'class="feed-fail" role="alert"' in html and "FEED_FAIL_ICON" in html
    assert 'class="feed-fail-h"' in html and '"jobs.failH", "Couldn\'t load jobs"' in html
    assert '"jobs.failP", "Check your connection and try again."' in html
    assert "data-feed-retry" in html and '"jobs.tryAgain", "Try again"' in html
    assert "btn-ghost" in html and "btn-primary" not in html     # outline, not the accent
    assert html.count("<button") == 1
    # the button spins and stays disabled while it retries
    wire = _fn("wireFeedRetry", 700)
    assert "b.disabled = true;" in wire and "sp.hidden = false" in wire and 'aria-busy' in wire
    # centred, grey icon (never the warning colour)
    assert re.search(r"\.feed-fail \{[^}]*margin: auto", CSS)
    assert re.search(r"\.feed-fail-ic \{[^}]*color: var\(--faint\)", CSS)
    assert ".feed-list:has(> .feed-fail) { justify-content: center; padding-right: 0; }" in CSS
    # Jobs: the board is cut to the window while the block shows, so it centres in what is seen
    assert "fitFeedFail();" in APP_JS.split("function paintFeed()", 1)[1][:1600]
    assert ".today-list:has(> .feed-fail) { flex: 1 0 auto; justify-content: center; }" in CSS


def test_jobs_hides_the_count_while_the_error_shows():
    note = APP_JS.split("function renderNote()", 1)[1][:600]
    assert 'if (FEED_DL || FEED_FAIL) { el.textContent = ""; return; }' in note
    paint = APP_JS.split("function paintFeed()", 1)[1][:1400]
    assert ": FEED_FAIL ? feedFailHtml()" in paint


def test_new_words_are_in_every_locale_without_dashes_and_say_resume():
    keys = ["plan.noticeP", "plan.choose", "plan.chooseP", "side.trialEnded", "side.endsTomorrow", "side.endsOn",
            "jobs.failH", "jobs.failP", "jobs.tryAgain"]
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in keys:
            assert d.get(k), (f.name, k)
            assert not re.search("[–—]", d[k]), (f.name, k)
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert not re.search(r"\bCVs?\b", json.dumps({k: en[k] for k in keys}))
    assert len(list(LOCALES.glob("*.json"))) == 5
