"""The upgrade confirm pop-up (2026-12-16, Kofi picked "E2").

  * A move up (Student to Standard, Standard or Student to Pro, monthly or every 3 months) opens
    its own pop-up built on the welcome pop-up's card (.welcome-pass, its x, title and sub), with
    the broker's preview line by line: the new plan until the renewal, the credit for the plan
    already paid with its period, Due today in bold, and the card on file with "Change" (the
    billing portal). No card on file: no card row.
  * A tick box with the terms ("I agree to pay {due} today, then **{price} a month from {date}**
    until I cancel. I can cancel any time in Your plan."); nothing due today drops the "pay ...
    today" part. Upgrade stays off until it is ticked, "Tick the box to continue" under the
    buttons until then. Cancel has the focus on open, so Enter on open never pays. Esc and the x
    close it (never the plans page under it).
  * While paying the button is busy; success closes it and shows the welcome pop-up; a declined
    card says so inside the pop-up.
  * A move down keeps "Changes to X on date / Keep X" and never opens it. The small inline
    confirm on the plan card (Confirm and pay / Cancel) is gone.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
LOCALES = ROOT / "ui" / "static" / "locales"

NEW_KEYS = ["upg.cfTitle", "upg.cfSub", "upg.cfLine", "upg.cfCredit", "upg.cfPeriod", "upg.cfDue", "upg.cfCard",
            "upg.cfCardPlain", "upg.cfChange", "upg.cfAgree", "upg.cfAgreeFree", "upg.cfGo", "upg.cfBusy",
            "upg.cfHint", "upg.cfDeclined", "upg.cfCanceling", "upg.cfFailed", "upg.welcomeRenewsFree"]


def _fn(name: str, size: int = 2400) -> str:
    i = APP_JS.index(f"function {name}(")
    return APP_JS[i:i + size]


def _popup() -> str:
    i = INDEX.index('id="upgConfirm"')
    return INDEX[i:INDEX.index("</div>\n  </div>", i)]


def test_the_popup_is_the_welcome_cards_family():
    html = _popup()
    for cls in ('class="welcome-pass cf"', 'class="welcome-pass-x"', 'class="welcome-pass-h"', 'class="welcome-pass-sub"',
                'class="cf-lines"', 'type="checkbox"', 'class="btn btn-ghost cf-cancel"', 'class="btn btn-primary cf-go"',
                'class="welcome-pass-foot cf-hint"', 'role="dialog"', 'aria-modal="true"'):
        assert cls in html, cls
    assert re.search(r'id="upgConfirmGo" type="button" disabled', html), "Upgrade starts off"
    # Cancel comes first, Upgrade second, side by side.
    assert html.index("cf-cancel") < html.index("cf-go")
    assert ".cf-btns { display: flex;" in CSS
    # It sits over the plans page.
    assert re.search(r"\.cf-ov \{ z-index: 9[3-9]; \}", CSS)


def test_a_move_up_opens_it_with_the_preview_and_a_move_down_never_does():
    sw = _fn("switchHtml", 1600)
    assert "data-switch-confirm" not in APP_JS and "data-switch-cancel" not in APP_JS
    assert "upg.switchPay" not in APP_JS
    # The down branch returns before anything else.
    assert sw.index("if (down)") < sw.index('T("upg.switchPro"')
    click = _fn("switchClick", 1600)
    assert 'await api("/api/billing/switch", { tier, preview: true });' in click
    assert "openUpgConfirm(tier, d && d.preview" in click
    # Student and Pro to Standard switch straight away (from the renewal), never via the pop-up.
    assert click.index('await doSwitch("student", btn)') < click.index("openUpgConfirm")
    assert click.index('planTier(sub.plan) === "pro"') < click.index("openUpgConfirm")


def test_lines_card_and_terms_come_from_the_preview():
    paint = _fn("paintUpgConfirm", 4200)
    for key in ('"upg.cfTitle"', '"upg.cfSub"', '"upg.cfLine"', '"upg.cfCredit"', '"upg.cfPeriod"', '"upg.cfDue"'):
        assert key in paint, key
    assert "pv.remaining" in paint and "pv.unused" in paint and "pv.next_date" in paint and "pv.next_amount" in paint
    # No card on file: no card row. Change opens the billing portal.
    assert "const card = pv.card && pv.card.last4 ? pv.card : null;" in paint
    assert "if (card) {" in paint
    assert "openPortal(btn)" in _fn("upgConfirmChangeCard", 400)
    # The terms in bold; nothing due today: no "pay $0.00 today".
    assert "<b>${esc(terms)}</b>" in paint
    assert 'due > 0 ? T("upg.cfAgree"' in paint and 'T("upg.cfAgreeFree"' in paint
    # Money as an invoice shows it: two decimals, a credit with its minus.
    assert "minimumFractionDigits: 2" in _fn("fmtMoneyExact", 500)


def test_tick_to_enable_cancel_focused_and_keys():
    sync = _fn("upgConfirmSync", 1400)
    assert "go.disabled = UC.busy || !ticked;" in sync
    assert 'card?.classList.toggle("is-ticked", ticked);' in sync
    assert ".cf.is-ticked .cf-hint { visibility: hidden; }" in CSS
    opener = _fn("openUpgConfirm", 700)
    assert 'if (ck) ck.checked = false;' in opener
    assert '$("#upgConfirmCancel")?.focus();' in opener
    # Esc closes only this pop-up (capture phase, stops the plans page's own Esc), Tab stays inside.
    i = APP_JS.index("// Esc closes this pop-up only")
    keys = APP_JS[i:i + 1100]
    assert "e.stopImmediatePropagation();" in keys and '}, true);' in keys
    assert 'e.key === "Tab"' in keys
    assert '$("#upgConfirmX")?.addEventListener("click"' in APP_JS
    # The quiet focus ring on Cancel.
    assert re.search(r"\.cf-cancel:focus[^{]*\{[^}]*var\(--accent-ring\)", CSS)


def test_pay_busy_success_and_error():
    go = _fn("upgConfirmGo", 1800)
    assert "if (UC.busy || !ck || !ck.checked || !UC.tier) return;" in go
    assert "body.proration_date = pv.proration_date" in go
    assert "UC.busy = true;" in go
    assert "showWelcomePass({ paid: Number(pv.amount_due) > 0 })" in go
    assert 'e.reason === "payment_failed"' in go and "upgConfirmErr(" in go
    sync = _fn("upgConfirmSync", 1400)
    assert 'T("upg.cfBusy"' in sync and "cf-spin" in sync
    # A $0 upgrade's welcome does not say "Payment received".
    assert 'T("upg.welcomeRenewsFree", "Renews {date}.")' in _fn("showWelcomePass", 1400)


def test_new_words_in_every_locale_plain():
    for path in sorted(LOCALES.glob("*.json")):
        d = json.loads(path.read_text(encoding="utf-8"))
        for k in NEW_KEYS:
            assert d.get(k, "").strip(), f"{path.name} lacks {k}"
            v = d[k]
            assert not re.search(r"[–—]", v), f"{path.name} {k} has a dash"
            assert "stripe" not in v.lower() and "CV" not in v, f"{path.name} {k}"
        assert "{terms}" in d["upg.cfAgree"] and "{amount}" in d["upg.cfAgree"]
        assert "{terms}" in d["upg.cfAgreeFree"] and "{amount}" not in d["upg.cfAgreeFree"]
        for dead in ("upg.switchPay", "upg.switchCharge", "upg.switchFree", "upg.switchConfirm"):
            assert dead not in d, f"{path.name} still has {dead}"
