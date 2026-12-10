"""Plans and renew wording (2026-12-09, the owner's feedback on rc21).
  * The plans panel never says "Plans aren't on sale yet": each card shows its renewal terms, the
    consent box and Subscribe. A checkout that cannot start (no price set up) says so in one short
    line under the button after the click.
  * No sparkles or stars anywhere: plan cards carry no icons, Save / Saved a bookmark.
  * The student check is the school email only: no graduation month field. The student price
    holds 12 months after the check, then "Confirm your school email again to keep the student
    price." with the email form shown again.
  * Words by account state, like real subscription apps: only someone with no account hears
    "Sign up"; a trial that ended says "Upgrade"; a cancelled plan ("paid_before") says "Renew"
    everywhere, its menu line is "Subscription cancelled", and it gets its own once-only dialog.
    "Plan ended" is gone.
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
TRIAL_JS = ROOT / "ui" / "static" / "trial_core.js"
LOCALES = ROOT / "ui" / "static" / "locales"
NODE = shutil.which("node")

NONE = "{access:'preview',trial:{state:'none'}}"
TRIAL = "{access:'trial',trial:{state:'active',resumes_left:2}}"
ENDED = "{access:'preview',trial:{state:'ended',ended_reason:'time'}}"
NO_TRIAL = "{access:'preview',trial:{state:'ended',ended_reason:'email'}}"
CANCELLED = "{access:'preview',trial:{state:'ended',ended_reason:'paid_before'}}"
PAID = "{access:'paid',trial:{state:'ended',ended_reason:'time'}}"


def _node(expr: str):
    code = f"const S = require({json.dumps(str(TRIAL_JS))}); console.log(JSON.stringify({expr}));"
    out = subprocess.run([NODE, "-e", code], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def _fn(name: str, size: int = 1600) -> str:
    return APP_JS.split(f"function {name}(", 1)[1][:size]


def _locales():
    for f in sorted(LOCALES.glob("*.json")):
        yield f.name, json.loads(f.read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- words by state
@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_who_each_state_is():
    for st, want in ((NONE, "none"), (TRIAL, "trial"), (ENDED, "trial_ended"), (NO_TRIAL, "no_trial"),
                     ("{access:'preview',trial:{state:'ended',ended_reason:'device'}}", "no_trial"),
                     (CANCELLED, "cancelled"), (PAID, "paid"), ("{tier:'free'}", None)):
        assert _node(f"S.who({st})") == want, st


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_the_jobs_main_button_says_sign_up_only_without_an_account():
    for st, want in ((NONE, "Sign up to apply"), (ENDED, "Upgrade to apply"), (NO_TRIAL, "Upgrade to apply"),
                     (CANCELLED, "Renew to apply")):
        assert _node(f"S.applyLabel({st})") == want, st
    assert "SJTrial.applyLabel(previewAcct(), T)" in _fn("fdMainBtn", 900)


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_the_header_the_menu_and_the_jobs_link_say_renew_after_a_cancelled_plan():
    for st, want in ((NONE, "Upgrade"), (TRIAL, "Upgrade"), (ENDED, "Upgrade"), (CANCELLED, "Renew")):
        assert _node(f"S.headerLabel({st})") == want, st
    for st, paid, want in ((TRIAL, False, "Upgrade plan"), (ENDED, False, "Upgrade plan"),
                           (CANCELLED, False, "Renew plan"), (PAID, True, "Manage plan")):
        assert _node(f"S.menuItem({st}, {json.dumps(paid)})") == want, st
    assert _node(f"S.menuStatus({CANCELLED})") == "cancelled"
    assert _node(f"S.sideLink({CANCELLED})") == {"text": "", "link": "Renew plan", "go": "plans"}
    assert _node(f"S.sideLink({NO_TRIAL})")["link"] == "Choose a plan"
    assert _node(f"S.sideLink({ENDED})")["link"] == "See plans"
    assert _node(f"S.sideLink({NONE})")["link"] == "Sign up for your free trial"
    # wired: the header's text (and its i18n key), the menu item and its neutral circular arrow
    up = _fn("paintUpgrade", 900)
    assert "SJTrial.headerLabel(st, T)" in up and '"home.renew"' in up
    plan = _fn("paintPlan", 2800)
    assert "SJTrial.menuItem(s, paid, T)" in plan and 'up.classList.toggle("is-renew"' in plan
    assert 'T("acct.subCancelled", "Subscription cancelled")' in plan
    assert 'class="ic-renew"' in INDEX


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_a_cancelled_plan_gets_its_own_once_only_dialog():
    assert _node(f"S.cancelledNotice({CANCELLED})") is True
    assert _node(f"S.endedNotice({CANCELLED})") is False
    for st in (NONE, TRIAL, ENDED, NO_TRIAL, PAID):
        assert _node(f"S.cancelledNotice({st})") is False, st
    assert ('cancelled_notice: ["plan.cancelledH", "Your subscription was cancelled", "plan.cancelledP", '
            '"Renew to keep using SponsorJobs."]') in APP_JS
    notice = _fn("maybeTrialNotice", 900)
    assert "SJTrial.cancelledNotice(SJ_ACCT)" in notice and '"cancelled_notice"' in notice
    assert '"sj.cancelNoticeSeen."' in APP_JS                    # remembered apart from the trial's
    prompt = APP_JS.split("window.__planPrompt = (kind) => {", 1)[1][:2400]
    assert 'T("home.renew", "Renew")' in prompt and "RENEW_HEADS[kind]" in prompt


def test_lock_lines_say_renew_for_a_cancelled_plan():
    assert 't("preview.renewApply", "Renew to apply")' in TRIAL_JS.read_text(encoding="utf-8")
    assert 'T("preview.jdLimitedRenew", "Renew your plan to read more job descriptions.")' in APP_JS
    # (2026-12-09) no alerts lock line on Jobs any more: the job's "Renew to apply" is the one prompt
    assert "preview.alertsRenew" not in APP_JS
    assert 'T("r2.renewLine", "Renew to use live interviews.")' in APP_JS
    for k in ("plan.renewChatH", "plan.renewFillH", "plan.renewAgentH", "plan.renewAlertsH", "plan.renewPaidH"):
        assert f'"{k}"' in APP_JS, k


def test_plan_ended_is_gone_from_the_code_and_every_locale():
    for text in (APP_JS, INDEX, TRIAL_JS.read_text(encoding="utf-8")):
        assert "Plan ended" not in text and "acct.planEnded" not in text and "plan_ended" not in text
    for name, d in _locales():
        assert "acct.planEnded" not in d, name


def test_new_words_are_in_every_locale_without_dashes():
    keys = ("acct.subCancelled", "acct.renewPlan", "home.renew", "preview.renewApply", "preview.upgradeApply",
            "preview.jdLimitedRenew", "plan.cancelledH", "plan.cancelledP",
            "plan.renewChatH", "plan.renewFillH", "plan.renewAgentH", "plan.renewAlertsH", "plan.renewPaidH",
            "r2.renewLine", "upg.unavailable", "upg.stuFill", "upg.stuAgain", "upg.getStudent",
            "upg.getStandard", "upg.stuTitle", "upg.stuCodeTitle", "upg.stuContinue", "upg.backPlans")
    for name, d in _locales():
        for k in keys:
            assert d.get(k) and not re.search("[–—]", d[k]), (name, k)
    en = dict(_locales())["en.json"]
    assert (en["acct.subCancelled"], en["acct.renewPlan"], en["home.renew"], en["preview.renewApply"],
            en["preview.upgradeApply"], en["plan.cancelledH"], en["plan.cancelledP"]) == (
        "Subscription cancelled", "Renew plan", "Renew", "Renew to apply", "Upgrade to apply",
        "Your subscription was cancelled", "Renew to keep using SponsorJobs.")


# --------------------------------------------------------------------------- the plans panel
def test_never_says_plans_arent_on_sale():
    assert "aren't on sale" not in APP_JS and "upg.notOnSale" not in APP_JS and "onSale" not in APP_JS
    for name, d in _locales():
        assert "upg.notOnSale" not in d, name
    buy = _fn("buyHtml", 2600)
    assert "data-get=" in buy and "if (!loaded)" not in buy          # the button shows before offers load


def test_a_checkout_that_cannot_start_says_so_under_the_button():
    err = _fn("buyError", 900)
    assert 'e.reason === "not_configured" || e.reason === "not_on_sale"' in err
    assert 'T("upg.unavailable", "Checkout isn\'t available right now. Try again in a little while.")' in err
    assert 'btn.insertAdjacentHTML("afterend", `<p class="upg-err upg-buy-err" role="alert">' in err
    assert "else buyError(btn, e);" in _fn("subscribe", 1400)


def test_the_student_check_is_the_school_email_only():
    assert "data-stu-grad" not in APP_JS and "upg.stuGrad" not in APP_JS and "STU.grad" not in APP_JS
    for name, d in _locales():
        assert "upg.stuGrad" not in d, name
    send = _fn("studentSend", 900)
    assert 'api("/api/account/student/start", { email: STU.email })' in send
    assert 'T("upg.stuFill", "Enter your school email.")' in send
    buy = _fn("buyHtml", 2600)
    # A lapsed student price: the button says so and opens the same email form.
    assert 'btn("data-stu-open", stu && stu.verified ? T("upg.stuAgain", "Confirm student email") : get)' in buy
    assert "studentHtml" not in APP_JS and "data-stu-email" not in buy   # nothing on the card itself
    # The check is its own step in place of the cards (Spotify / Apple Music style).
    step = _fn("studentStep", 2600)
    assert 'T("upg.stuTitle", "Confirm you\'re a student")' in step and 'T("upg.stuContinue", "Continue")' in step
    assert 'T("upg.stuCodeTitle", "Enter the code we sent to {email}")' in step and 'T("upg.backPlans", "Plans")' in step
    assert 'T("upg.stuBack", "Use another email")' in step
    paint = _fn("paintPlans", 4400)
    assert "const stepOn = !!(STU.open && ACCT_EMAIL && (!sub || STU.after === \"switch\") && ctx.pays !== \"student\");" in paint
    assert 'upgModal.querySelectorAll(".upg-head, .upg-plans, .upg-usage").forEach(n => n.classList.toggle("is-away", stepOn));' in paint
    assert '<div class="upg-stu-step" id="upgStu" hidden></div>' in INDEX
    for gone in ("upg.stuEnded", "upg.stuVerified", "upg.stuHow", "upg.stuOpen"):
        assert gone not in APP_JS, gone


def test_after_the_code_checkout_starts_without_another_click():
    conf = _fn("studentConfirm", 1200)
    assert "await loadOffers();" in conf
    assert """upgModal.querySelector('[data-buy="student"] [data-get]')""" in conf and "subscribe(go)" in conf
    assert "upg.stuDone" not in APP_JS


def test_the_current_plan_card_says_manage_and_closing_resets_the_student_form():
    buy = _fn("buyHtml", 2600)
    assert 'if (sub.plan === id) return btn("data-manage", T("acct.managePlan", "Manage plan"), "is-ghost")' in buy
    assert "return switchHtml(tier, id, sub, btn, ctx);" in buy      # the other card offers the switch
    assert 'manage?.addEventListener("click", () => openPortal(manage));' in APP_JS
    assert "/api/billing/portal" in _fn("openPortal", 700)
    assert 'STU.open = false; STU.step = "form"; STU.err = "";' in _fn("closeUpgrade", 400)


# --------------------------------------------------------------------------- no stars or sparkles
def test_no_stars_or_sparkles_in_the_app():
    for text in (APP_JS, INDEX):
        for ch in ("★", "☆", "✦", "✧", "✨", "⭐"):
            assert ch not in text, ch
    for hd in INDEX.split('<div class="upg-plan-hd">')[1:]:          # plan cards carry no icons (2026-12-09)
        assert "<svg" not in hd.split('<div class="upg-buy"', 1)[0]
    assert "upg-plan-ic" not in INDEX
    assert "M12 3l1.9 4.8" not in INDEX                              # the old sparkle path


# --------------------------------------------------------------------------- refusals say renew
@pytest.fixture
def engine(tmp_path, monkeypatch):
    import importlib
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("RESUME_AGENT_DISABLE_STT", "1")
    import ui.app as A
    importlib.reload(A)
    monkeypatch.setattr(A, "_broker_get", lambda path: (0, None))
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (0, None))
    return A


def _http(code, body):
    import io
    import urllib.error
    return urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(json.dumps(body).encode()))


def test_the_broker_client_says_renew_for_a_cancelled_plan():
    import llm.broker_client as bc
    assert bc.RENEW_TEXT == "Your subscription was cancelled. Renew to keep using SponsorJobs."
    assert bc.TRIAL_ENDED_TEXT == "Your free trial has ended. Choose a plan to keep going."
    for body in ({"error": "Your plan has ended. A plan keeps you going.", "reason": "trial_ended"},       # old broker
                 {"error": "Your subscription was cancelled. Renew to keep going.", "reason": "trial_ended"},
                 {"error": "x", "reason": "trial_ended", "ended_reason": "paid_before"}):
        assert bc.BrokerLLM._error(_http(402, body))[:2] == (bc.RENEW_TEXT, "trial_ended"), body
    for body in ({"error": "Your free trial has ended. Choose a plan to keep going.", "reason": "trial_ended"},
                 {"error": "This email already had a free trial. Choose a plan to keep going.", "reason": "trial_ended"}):
        assert bc.BrokerLLM._error(_http(402, body))[:2] == (bc.TRIAL_ENDED_TEXT, "trial_ended"), body


def test_the_engine_says_renew_for_a_cancelled_plan(engine, monkeypatch):
    A = engine
    from llm.broker_client import BrokerLLM, BrokerUnavailable, RENEW_TEXT, TRIAL_ENDED_TEXT
    # the package count: the broker's refusal text decides, else the account's last known access
    monkeypatch.setattr(A, "_broker_post", lambda p, b: (402, {"reason": "trial_ended",
                                                               "error": "Your plan has ended. A plan keeps you going."}))
    llm = BrokerLLM.__new__(BrokerLLM)
    with pytest.raises(BrokerUnavailable) as e:
        A._count_package(llm)
    assert str(e.value) == RENEW_TEXT and e.value.reason == "trial_ended"
    monkeypatch.setattr(A, "_broker_post", lambda p, b: (402, {"reason": "trial_ended", "error": "x"}))
    with pytest.raises(BrokerUnavailable) as e:
        A._count_package(llm)
    assert str(e.value) == TRIAL_ENDED_TEXT
    monkeypatch.setitem(A._ACCESS_CACHE, "val", {"access": "preview", "trial": {"state": "ended", "ended_reason": "paid_before"}})
    with pytest.raises(BrokerUnavailable) as e:
        A._count_package(llm)
    assert str(e.value) == RENEW_TEXT
    # Telegram / the agent's line
    assert A._friendly_failure("this role", BrokerUnavailable(RENEW_TEXT, "trial_ended")) == \
        "I couldn't tailor this role: your subscription was cancelled. Open SponsorJobs to renew."
    monkeypatch.setitem(A._ACCESS_CACHE, "val", None)
    assert "free trial has ended" in A._friendly_failure("this role", BrokerUnavailable(TRIAL_ENDED_TEXT, "trial_ended"))


def test_no_rejected_or_ended_plan_wording_is_left():
    texts = [APP_JS, (ROOT / "ui" / "app.py").read_text(encoding="utf-8"),
             (ROOT / "llm" / "broker_client.py").read_text(encoding="utf-8"),
             (ROOT / "worker" / "src" / "metering.ts").read_text(encoding="utf-8"),
             (ROOT / "worker" / "src" / "index.ts").read_text(encoding="utf-8")]
    texts += [f.read_text(encoding="utf-8") for f in LOCALES.glob("*.json")]
    for t in texts:
        assert not re.search(r"A plan keeps|a plan keeps chat|Your plan has ended\. A plan", t)
    metering = texts[3]
    assert '"Your subscription was cancelled. Renew to keep going."' in metering


def test_a_renew_prompt_is_its_heading_and_buttons_only():
    """A cancelled plan's "Renew to ..." prompt carries no second line (2026-12-10)."""
    body = APP_JS.split("window.__planPrompt = (kind) => {", 1)[1][:1600]
    renew = body.split("if (renew && kind !== \"cancelled_notice\") {", 1)[1].split("}", 1)[0]
    assert 'p = [h[0], h[1], "", ""]' in renew
    assert '$("#planPromptP").hidden = !!sg || !p[2];' in body
