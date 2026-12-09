"""Three UI changes of 2026-12-09 (second pass on the plan status, the bottom strip and the rail).

  * The plan's way in: ONE quiet "Upgrade" (a ghost button, never the accent) left of "+ New
    Resume" at the top right of Home, shown for any account without a plan (the preview, a trial
    that ended, an account that never could have one, and a running trial), never on a plan. It
    opens the plans. The narrow rail carries no plan status and the avatar no plan tooltip.
  * The profile menu: "Upgrade plan" is its FIRST item without a plan ("Manage plan" on one); a running trial's status
    ("2 resumes left") is the muted line under "Free trial" in its head.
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
def test_upgrade_sits_left_of_new_resume_as_a_quiet_ghost_button():
    head = INDEX.split('<header class="page-head home-head">', 1)[1].split("</header>", 1)[0]
    acts = head.split('<div class="home-head-acts">', 1)[1]
    assert acts.index('id="homeUpgrade"') < acts.index('id="newCvBtn"')
    up = re.search(r'<button[^>]*id="homeUpgrade"[^>]*>([^<]*)</button>', acts)
    assert up and up.group(1) == "Upgrade"
    assert "btn-ghost" in up.group(0) and "btn-primary" not in up.group(0)
    assert " hidden" in up.group(0)                       # app.js shows it
    # New Resume stays the page's one primary
    assert head.count("btn-primary") == 1
    # same height as New Resume, and a head too narrow for both drops Upgrade
    assert "align-items: stretch" in _rule(".home-head-acts")
    assert "--accent" not in _rule(".head-upgrade")
    assert "@container homehead (max-width: 340px) { .head-upgrade { display: none; } }" in CSS
    assert "container: homehead / inline-size" in _rule(".home-head")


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


# --------------------------------------------------------------------------- no plan in the rail
def test_no_plan_pill_in_the_sidebar_and_no_plan_tooltip_on_the_avatar():
    side = INDEX.split('<aside class="sidebar"', 1)[1].split("</aside>", 1)[0]
    assert "sidePlan" not in side and "side-plan" not in side and "Choose a plan" not in side
    assert "sidePlan" not in APP_JS and ".side-plan" not in CSS
    plan = _fn("paintPlan", 5200)
    title = re.search(r'const btn = \$\("#acctBtn"\); if \(btn\) btn\.title = ([^;]*);', plan).group(1)
    assert title == 'ACCT_EMAIL || T("acct.profileName", "Your profile")'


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
    plan = _fn("paintPlan", 5200)
    assert 'const paid = onPass || s.access === "paid";' in plan
    assert 'paid ? T("acct.managePlan", "Manage plan") : T("acct.upgradePlan", "Upgrade plan")' in plan
    assert "insertBefore" not in plan
    assert '$("#menuUpgrade")?.addEventListener("click", openUpgrade);' in APP_JS


def test_the_menu_head_names_the_person_then_the_plan():
    ident = _fn("paintIdentity", 1400)
    assert 'mn.textContent = ACCT_PROFILE_NAME || ACCT_EMAIL || generic;' in ident
    assert 'const under = ACCT_PROFILE_NAME && ACCT_EMAIL ? ACCT_EMAIL : "";' in ident
    assert "signedInAs" not in APP_JS
    assert '<div class="acct-menu-name" id="acctMenuName">' in _menu()     # no i18n overwrite
    assert "color: var(--faint)" in _rule(".acct-menu-sub")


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
    assert 'const mem = $("#memPhotoImg");' in _fn("loadPhoto", 700)


def test_menu_words_are_in_every_locale_and_old_keys_are_gone():
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        for k in ("acct.upgradePlan", "acct.managePlan", "acct.helpItem", "acct.lockApp", "mem.changePhoto"):
            assert d.get(k) and not re.search("[\u2013\u2014]", d[k]), (f.name, k)
        for k in ("acct.signedInAs", "acct.passes", "acct.yourPass"):
            assert k not in d, (f.name, k)
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert (en["acct.upgradePlan"], en["acct.managePlan"], en["acct.helpItem"], en["acct.lockApp"]) == \
        ("Upgrade plan", "Manage plan", "Help", "Lock app")


def test_a_running_trial_shows_its_status_as_a_muted_line_in_the_menu():
    plan = _fn("paintPlan", 5200)
    assert "SJTrial.sideStatus(s, Date.now(), T, lang)" in plan
    assert 'const inTrial = !!trialNow && s.access === "trial";' in plan
    assert ": inTrial ? trialNow.link" in plan
    assert "color: var(--muted)" in _rule(".acct-menu-plan-left")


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
        "{access:'preview',trial:{state:'ended',ended_reason:'paid_before'}}": "plan_ended",
    }
    for st, want in cases.items():
        assert _node(f"S.menuStatus({st})") == want, st
    for st in ("{access:'paid'}", "{access:'preview',trial:{state:'none'}}", "{tier:'free'}", "null"):
        assert _node(f"S.menuStatus({st})") is None, st


def test_the_menu_head_has_no_grey_box_and_never_says_no_plan_or_free_plan():
    plan = _fn("paintPlan", 5200)
    assert '"side.planEnded", "Plan ended"' in plan and '"side.trialEnded", "Trial ended"' in plan
    assert '"trial.name", "Free trial"' in plan
    assert "box.hidden = !name;" in plan
    assert "const known = onPass || inTrial;" in plan          # nothing like "0 left" when over
    rule = _rule(".acct-menu-plan")
    assert "background" not in rule and "padding" not in rule and "border" not in rule
    assert ".acct-menu-plan.is-pass {" not in CSS
    for text in (APP_JS, INDEX, (ROOT / "ui" / "static" / "trial_core.js").read_text(encoding="utf-8")):
        assert '"No plan"' not in text and "Free plan" not in text
    assert "trial.noPlan" not in APP_JS and "upg.freeName" not in APP_JS
    for f in sorted(LOCALES.glob("*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        assert d.get("side.planEnded") and d.get("side.trialEnded"), f.name
        assert "trial.noPlan" not in d and "upg.freeName" not in d, f.name
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    assert en["side.planEnded"] == "Plan ended"
    assert not any(v in ("No plan", "Free plan") for v in en.values() if isinstance(v, str))
