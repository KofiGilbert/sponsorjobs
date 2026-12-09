"""Three UI changes of 2026-12-09 (second pass on the plan status, the bottom strip and the rail).

  * The plan's way in: ONE quiet "Upgrade" (a ghost button, never the accent) left of "+ New
    Resume" at the top right of Home, shown for any account without a plan (the preview, a trial
    that ended, an account that never could have one, and a running trial), never on a plan. It
    opens the plans. The narrow rail carries no plan status and the avatar no plan tooltip.
  * Under the sidebar avatar: the person's first name in the rail's nav-label type ("Account"
    without one), one line; a long one fades at its right edge and scrolls once on hover or focus
    (never under reduced motion). The tooltip is the full name, else the email.
  * The profile menu opens with an account card (like Google's): the picture, the email, and the
    plan ("Free trial", "Trial ended", "Subscription cancelled", "Standard plan"; none before any trial).
    "Upgrade plan" (a neutral up arrow, never a sparkle) is its FIRST item without a plan, "Manage plan" (a card) on one.
  * A bottom fade instead of an empty strip: Home's roles and Jobs' page and list fade their last
    40px into the bottom edge while there is more to scroll (a mask-image gradient), and stop at
    the end.
  * The right icon rail wears the left sidebar's surface (--sidebar) in both themes, with token
    colours only.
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


def _node(expr: str):
    code = f"const S = require({json.dumps(str(TRIAL_JS))}); console.log(JSON.stringify({expr}));"
    out = subprocess.run([NODE, "-e", code], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def _fn(name: str, size: int = 1600) -> str:
    return APP_JS.split(f"function {name}(", 1)[1][:size]


def _rule(selector: str) -> str:
    m = re.search(re.escape(selector) + r" \{[^}]*\}", CSS)
    assert m, selector
    return m.group(0)


# --------------------------------------------------------------------------- Upgrade
def test_the_header_shows_one_button_upgrade_in_new_resumes_place():
    head = INDEX.split('<header class="page-head home-head">', 1)[1].split("</header>", 1)[0]
    acts = head.split('<div class="home-head-acts">', 1)[1]
    assert acts.index('id="homeUpgrade"') < acts.index('id="newCvBtn"')
    up = re.search(r'<button[^>]*id="homeUpgrade"[^>]*>([^<]*)</button>', acts)
    assert up and up.group(1) == "Upgrade"                 # just the word: no icon (no "AI" sparkle)
    assert "btn-primary" in up.group(0) and "btn-ghost" not in up.group(0)   # filled, like New Resume
    assert " hidden" in up.group(0)                       # app.js shows it
    # New Resume is untouched (as on main); app.js swaps the two so only one ever shows
    assert '<button class="btn btn-primary" id="newCvBtn">' in acts
    paint = _fn("paintUpgrade", 400)
    assert "const up = !!(window.SJTrial && SJTrial.upgradeShown(st));" in paint
    assert "b.hidden = !up;" in paint and "n.hidden = up;" in paint
    assert "#newCvBtn[hidden], .head-upgrade[hidden] { display: none; }" in CSS
    assert ".head-upgrade { line-height: 15px; }" in CSS          # the same height as New Resume
    assert "homehead" not in CSS and ".head-upgrade { color" not in CSS
    assert "--spark" not in CSS and "ic-spark" not in CSS and "ic-spark" not in INDEX   # no sparkle, no violet token


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_upgrade_shows_for_every_account_without_a_plan():
    for st in ("{access:'preview',trial:{state:'none'}}",
               "{access:'preview',trial:{state:'ended',ended_reason:'time'}}",
               "{access:'preview',trial:{state:'ended',ended_reason:'paid_before'}}",
               "{access:'trial',trial:{state:'active',resumes_left:2}}"):
        assert _node(f"S.upgradeShown({st})") is True, st
    for st in ("{access:'paid'}", "{tier:'free'}", "null", "{}"):
        assert _node(f"S.upgradeShown({st})") is False, st


def test_upgrade_is_painted_from_the_account_and_opens_the_plans():
    paint = _fn("paintUpgrade", 300)
    assert "SJTrial.upgradeShown(st)" in paint and "b.hidden = !" in paint
    assert "paintUpgrade(st);" in _fn("paintTrialLines", 700)
    assert '$("#homeUpgrade")?.addEventListener("click", () => openUpgrade());' in APP_JS


def test_upgrade_label_is_in_every_locale_without_dashes():
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        assert d.get("home.upgrade"), f.name
        assert not re.search("[–—]", d["home.upgrade"]), f.name
        assert len(d["home.upgrade"]) <= 16, f.name     # a short label beside New Resume


# --------------------------------------------------------------------------- the plan under the avatar
def test_no_plan_pill_in_the_sidebar_and_no_plan_tooltip_on_the_avatar():
    side = INDEX.split('<aside class="sidebar"', 1)[1].split("</aside>", 1)[0]
    assert "sidePlan" not in side and "side-plan" not in side and "Choose a plan" not in side
    assert "sidePlan" not in APP_JS and ".side-plan" not in CSS
    ident = _fn("paintIdentity", 2000)
    title = re.search(r'const btn = \$\("#acctBtn"\); if \(btn\) btn\.title = ([^;]*);', ident).group(1)
    assert title == 'ACCT_PROFILE_NAME || ACCT_EMAIL || t("acct.account", "Account")'
    assert "btn.title" not in _fn("paintPlan", 2600)


# --------------------------------------------------------------------------- the profile menu
def _menu() -> str:
    return INDEX.split('<div class="acct-menu" id="acctMenu"', 1)[1].split("<!-- App Lock screen", 1)[0]


def test_the_account_menu_is_three_groups_with_the_plan_first():
    menu = _menu()
    order = re.findall(r'class="acct-menu-item[^"]*" id="(\w+)"|class="(acct-menu-sep)"', menu)
    seq = [i or sep for i, sep in order]
    assert seq == ["menuUpgrade", "acct-menu-sep", "menuProfile", "menuSettings", "menuLanguage", "menuHelp",
                   "menuGetKey", "acct-menu-sep", "menuSignin", "menuLock", "menuSignout"], seq
    assert re.search(r'id="menuUpgradeLbl">Upgrade plan<', menu)
    assert re.search(r'data-i18n="acct.helpItem">Help<', menu) and "Help and support" not in menu
    # no photo item, no "Signed in" label, no moving anchor
    assert "menuPhoto" not in menu and "Change photo" not in menu and "Signed in" not in menu
    assert "menuUpgradeHome" not in menu and "menuUpgradeSep" not in menu
    # Lock app: hidden until a passcode is set, in the last group with Sign out
    lock = re.search(r'<button class="acct-menu-item" id="menuLock"[^>]*>', menu).group(0)
    assert " hidden" in lock and 'data-i18n="acct.lockApp">Lock app<' in menu
    plan = _fn("paintPlan", 2600)
    assert 'const paid = onPass || s.access === "paid";' in plan
    assert 'paid ? T("acct.managePlan", "Manage plan") : T("acct.upgradePlan", "Upgrade plan")' in plan
    assert "insertBefore" not in plan
    assert '$("#menuUpgrade")?.addEventListener("click", openUpgrade);' in APP_JS


def test_the_first_name_sits_under_the_avatar_like_the_nav_labels():
    btn = INDEX.split('id="acctBtn"', 1)[1].split("</button>", 1)[0]
    assert btn.index('id="acctAva"') < btn.index('id="acctRailName"')      # under the avatar
    assert '<span class="acct-rail-name" id="acctRailName"><span class="acct-rail-name-in" id="acctRailNameIn">Account</span></span>' in btn
    assert 'id="acctPlan"' not in btn
    rail = _rule(".app.is-rail .acct-rail-name")
    nav = _rule(".app.is-rail .nav-label")
    for prop in ("font-size: 11.5px", "font-weight: 500", "line-height: 1.15"):
        assert prop in rail and prop in nav, prop
    assert "color: var(--muted)" in rail and "white-space: nowrap" in rail and "overflow: hidden" in rail
    assert "ellipsis" not in rail and "flex-direction: column" in _rule(".app.is-rail .acct")
    ident = _fn("paintIdentity", 2000)
    assert 'const first = ACCT_PROFILE_NAME.split(/\\s+/)[0] || "";' in ident
    assert 'rn.textContent = first || t("acct.account", "Account");' in ident
    assert "fitRailName();" in ident


def test_a_long_first_name_fades_then_scrolls_once_on_hover():
    long = _rule(".app.is-rail .acct-rail-name.is-long")
    assert "mask-image: linear-gradient(to right, #000 calc(100% - 14px), transparent)" in long and "ellipsis" not in long
    assert "padding-right: 14px" in _rule(".acct-rail-name.is-long .acct-rail-name-in")   # the end clears the fade
    assert "transparent, #000 10px" in _rule(".app.is-rail .acct-rail-name.is-moving")
    fit = _fn("fitRailName", 500)
    assert 'box.classList.toggle("is-long", box.clientWidth > 0 && inn.offsetWidth > box.clientWidth + 1);' in fit
    run = _fn("scrollRailName", 1400)
    assert 'matchMedia("(prefers-reduced-motion: reduce)").matches) return;' in run
    assert "const go = (d / 30) * 1000, hold = 1000" in run            # about 30px a second, a 1s hold
    assert "RAIL_NAME_ANIM ||" in run                                    # once per hover
    assert '$("#acctBtn")?.addEventListener("mouseenter", scrollRailName);' in APP_JS
    assert '$("#acctBtn")?.addEventListener("focus", scrollRailName);' in APP_JS


def test_the_name_follows_my_profile_when_it_is_saved():
    assert "paintNameFrom(d);" in _fn("memLoad", 500)
    assert "if (d && d.about) { MEM.data = d; paintNameFrom(d); memPaint(); }" in _fn("memPost", 600)
    assert "paintAccount({ identity: { name } });" in _fn("paintNameFrom", 300)


def test_account_and_plan_words_are_in_every_locale_and_the_rail_words_are_gone():
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in ("acct.account", "acct.subCancelled", "trial.name", "side.trialEnded", "upg.standardPlan", "upg.studentPlan"):
            assert d.get(k) and not re.search("[–—]", d[k]), (f.name, k)
        assert len(d["acct.account"]) <= 8, f.name                       # fits the rail on one line
        assert not [k for k in d if k.startswith("rail.")], f.name
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert (en["acct.account"], en["acct.subCancelled"]) == ("Account", "Subscription cancelled")


def test_the_menu_opens_with_the_account_card():
    menu = _menu()
    card = menu.split('<div class="acct-menu-card" id="acctMenuCard" hidden>', 1)[1].split("\n    </div>", 1)[0]
    assert menu.index("acctMenuCard") < menu.index('id="menuUpgrade"')
    assert card.index('class="acct-menu-ava"') < card.index('id="acctMenuEmail"') < card.index('id="acctPlan"')
    assert 'id="acctMenuPhoto"' in card
    for gone in ("acctMenuName", "acctMenuSub", "acctMenuPlan", "acctMenuCancel", "acct-menu-head"):
        assert gone not in menu and gone not in APP_JS, gone
    ident = _fn("paintIdentity", 2000)
    assert "card.hidden = !ACCT_EMAIL;" in ident and 'em.textContent = ACCT_EMAIL || "";' in ident
    assert "paintAvatars();" in ident


    assert "width: 36px; height: 36px" in _rule(".acct-menu-ava")
    em = _rule(".acct-menu-email")
    assert "font-size: 13px" in em and "font-weight: 400" in em and "color: var(--ink)" in em
    pl = _rule(".acct-menu-plan")
    assert "font-size: 12px" in pl and "color: var(--muted)" in pl
    card_rule = _rule(".acct-menu-card")
    assert "background" not in card_rule and "border-radius" not in card_rule      # no box
    plan = _fn("paintPlan", 2600)
    assert "const name = onPass ? PASS_NAMES[s.plan]()" in plan
    for k, v in (("trial.name", "Free trial"), ("acct.subCancelled", "Subscription cancelled"), ("side.trialEnded", "Trial ended")):
        assert f'T("{k}", "{v}")' in plan
    assert "el.textContent = name; el.hidden = !name;" in plan


def test_both_avatars_match_photo_else_the_person_icon():
    side = INDEX.split('id="acctAva"', 1)[1].split('<span class="acct-meta">', 1)[0]
    card = _menu().split('<span class="acct-menu-ava">', 1)[1].split('<span class="acct-menu-who">', 1)[0]
    for part in (side, card):
        assert 'class="acct-photo"' in part and '<svg class="acct-ph"' in part
        assert "initial" not in part.lower()                         # never a letter
    assert "acct-initial" not in CSS and "Initial" not in APP_JS
    paint = _fn("paintAvatars", 600)
    assert '["#acctPhoto", "#acctMenuPhoto"]' in paint
    assert "img.hidden = !ACCT_HAS_PHOTO;" in paint and 'svg.style.display = ACCT_HAS_PHOTO ? "none" : "";' in paint
    photo = _fn("loadPhoto", 900)
    assert "ACCT_HAS_PHOTO = true; paintAvatars();" in photo and "ACCT_HAS_PHOTO = false; paintAvatars();" in photo
    assert "color: var(--muted)" in _rule(".acct-menu-ava") and "background: var(--surface-2)" in _rule(".acct-menu-ava")


def test_upgrade_plan_has_an_up_arrow_and_manage_plan_a_card():
    item = _menu().split('id="menuUpgrade"', 1)[1].split("</button>", 1)[0]
    assert '<svg class="ic-up"' in item and '<svg class="ic-manage"' in item and "spark" not in item
    assert item.index("ic-up") < item.index("ic-manage") < item.index("ic-renew") < item.index('id="menuUpgradeLbl"')
    assert ('#menuUpgrade .ic-manage, #menuUpgrade .ic-renew, #menuUpgrade.is-manage .ic-up, '
            '#menuUpgrade.is-renew .ic-up { display: none; }') in CSS
    assert '#menuUpgrade.is-manage .ic-manage, #menuUpgrade.is-renew .ic-renew { display: block; }' in CSS
    assert 'up.classList.toggle("is-manage", paid);' in _fn("paintPlan", 2800)
    # the resume editor keeps its own AI colour
    assert "--rw-ai: #6a55d8" in CSS and "--rw-ai: #a596ff" in CSS


def test_lock_app_shows_only_when_a_passcode_is_set():
    lock = _fn("paintLockItem", 600)
    assert "it.hidden = !enabled;" in lock and "it.hidden = !LOCK_ENABLED;" in lock and "/api/lock/status" in lock
    assert "window.__paintLockItem?.();" in _fn("openAcctMenu", 200)
    assert "paintLockItem(!!st.enabled);" in _fn("renderLockSettings", 400)


def test_the_photo_is_changed_on_my_profile():
    prof = INDEX.split('id="view-profile"', 1)[1].split('<div class="mem-wrap">', 1)[0]
    assert 'id="memPhoto"' in prof and 'data-i18n="mem.changePhoto">Change photo<' in prof
    assert 'id="acctPhotoFile"' in prof and INDEX.count('id="acctPhotoFile"') == 1
    assert '$("#memPhoto")?.addEventListener("click", () => $("#acctPhotoFile")?.click());' in APP_JS
    assert '$("#acctPhotoFile")?.addEventListener("change"' in APP_JS
    assert '[$("#memPhotoImg"), $("#acctMenuPhoto")]' in _fn("loadPhoto", 700)


def test_menu_words_are_in_every_locale_and_old_keys_are_gone():
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in ("acct.upgradePlan", "acct.managePlan", "acct.renewPlan", "acct.helpItem", "acct.lockApp", "mem.changePhoto"):
            assert d.get(k) and not re.search("[\u2013\u2014]", d[k]), (f.name, k)
        for k in ("acct.signedInAs", "acct.passes", "acct.yourPass", "acct.planUntil", "acct.freeLeft",
                  "acct.finishLeft", "acct.renewsOn", "acct.endsOn", "acct.cancel", "side.planEnded", "acct.planEnded"):
            assert k not in d, (f.name, k)
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert (en["acct.upgradePlan"], en["acct.managePlan"], en["acct.helpItem"], en["acct.lockApp"]) == \
        ("Upgrade plan", "Manage plan", "Help", "Lock app")


# --------------------------------------------------------------------------- the bottom fade
def test_home_and_jobs_scrollers_carry_the_fade():
    assert '<div class="home-roles-scroll edge-fade">' in INDEX
    assert '<section class="view view-jobs edge-fade" id="view-jobs">' in INDEX
    assert '<div class="feed-list edge-fade" id="feedList">' in INDEX
    # never on the views that own their bottom edge
    for v in ("view-builder", "view-package", "view-resume", "view-projects"):
        tag = re.search(r'<section class="view %s[^"]*"' % v, INDEX)
        assert tag and "edge-fade" not in tag.group(0), v


def test_the_fade_is_a_mask_only_while_there_is_more_to_scroll():
    base = _rule(".edge-fade")
    assert "--fade-h: 40px" in base and "--fade-foot: 0px" in base and "mask" not in base
    more = _rule(".edge-fade.fade-more")
    assert "mask-image: linear-gradient(to top, #000 0, #000 var(--fade-foot), transparent var(--fade-foot)" in more
    assert "-webkit-mask-image" in more
    home = _rule(".home-roles-scroll.edge-fade.fade-more")
    assert "transparent calc(100% - var(--fade-foot))" in home
    # Home's resting mask is the top edge only; the bottom fade is no longer always on
    rest = _rule(".home-roles-scroll")
    assert "calc(100% - 28px)" not in rest and "padding: 6px 24px 40px" in rest
    # no animated transition on it
    assert "transition" not in more and "transition" not in home


def test_the_fade_class_follows_the_scroll_position():
    body = _fn("edgeFade", 2200)
    assert "el.scrollHeight - el.clientHeight - el.scrollTop > 2" in body
    assert 'el.classList.toggle("fade-more", more);' in body
    assert 'el.addEventListener("scroll", soon, { passive: true });' in body
    assert "new ResizeObserver(soon)" in body and "new MutationObserver(" in body
    # lifted over the list's sticky pager and over the update note
    assert 'el.querySelector(":scope > .feed-pager")' in body and '"sticky"' in body
    assert 'document.querySelector(".privacy-line")' in body
    assert 'el.style.setProperty("--fade-foot", foot + "px");' in body
    assert 'document.querySelectorAll(".edge-fade").forEach(edgeFade);' in APP_JS


def test_the_update_note_still_works():
    assert '<a class="update-note" id="updateNote" hidden' in INDEX
    assert ".privacy-line:has(> .update-note[hidden]) { display: none; }" in CSS


# --------------------------------------------------------------------------- the right rail
def test_the_rail_uses_the_sidebar_surface_and_tokens_only():
    rail = _rule(".panel-rail")
    assert "background: var(--sidebar)" in rail and "border-left: 1px solid var(--border)" in rail
    assert re.search(r"\n\.sidebar \{[^}]*background: var\(--sidebar\);", CSS)
    rules = re.findall(r"\.(?:panel-rail|rail-ic)[^{]*\{[^}]*\}", CSS)
    assert len(rules) >= 5
    for r in rules:
        assert not re.search(r"#[0-9a-fA-F]{3,8}\b", r), r          # no hard-coded colours
    assert "color: var(--muted)" in _rule(".rail-ic")
    assert "var(--ink" in _rule(".rail-ic:hover")
    active = _rule(".rail-ic.is-active")
    assert "background: var(--surface)" in active and "color: var(--ink)" in active
    assert "background: var(--good)" in _rule(".rail-ic.has-doc::after")
    # the panel head beside it follows the theme too
    assert "background: var(--sidebar)" in _rule(".sp-head")
    for sel in (".sp-tab:hover", ".sp-tab.is-active"):
        assert not re.search(r"#[0-9a-fA-F]{3,8}\b", _rule(sel)), sel


# --------------------------------------------------------------------------- no free plan
@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_the_menu_status_per_state():
    cases = {
        "{access:'trial',trial:{state:'active',resumes_left:2}}": "trial",
        "{access:'preview',trial:{state:'ended',ended_reason:'time'}}": "trial_ended",
        "{access:'preview',trial:{state:'ended',ended_reason:'resumes'}}": "trial_ended",
        "{access:'preview',trial:{state:'ended',ended_reason:'email'}}": "trial_ended",
        "{access:'preview',trial:{state:'ended',ended_reason:'device'}}": "trial_ended",
        "{access:'preview',trial:{state:'ended'}}": "trial_ended",
        "{access:'trial',trial:{state:'ended',ended_reason:'time'}}": "trial_ended",
        "{access:'preview',trial:{state:'ended',ended_reason:'paid_before'}}": "cancelled",
    }
    for st, want in cases.items():
        assert _node(f"S.menuStatus({st})") == want, st
    for st in ("{access:'paid'}", "{access:'preview',trial:{state:'none'}}", "{tier:'free'}", "null"):
        assert _node(f"S.menuStatus({st})") is None, st


def test_never_says_no_plan_or_free_plan():
    for text in (APP_JS, INDEX, (ROOT / "ui" / "static" / "trial_core.js").read_text(encoding="utf-8")):
        assert '"No plan"' not in text and "Free plan" not in text
    assert "trial.noPlan" not in APP_JS and "upg.freeName" not in APP_JS
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        assert "trial.noPlan" not in d and "upg.freeName" not in d, f.name
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert not any(v in ("No plan", "Free plan") for v in en.values() if isinstance(v, str))
