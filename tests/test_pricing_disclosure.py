"""Plans renew automatically (2026-11-20), so every place that sells one must say so.

Since 2026-12-09 the plans panel is lean, like ChatGPT's and Claude's plan pickers: each card has
one "Get ..." button and nothing under it (Kofi 2026-12-08: no cancel line). Stripe's
own checkout page shows the price, the interval, the renewal terms and the consent next to its pay
button, so the app does not repeat them; the click on "Get ..." is what the broker records as
consent. This pins that, a checkout that starts with no checkbox, the website copy, and that
the old "nothing renews" promise is gone everywhere."""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui/static/app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui/templates/index.html").read_text(encoding="utf-8")
EN = json.loads((ROOT / "ui/static/locales/en.json").read_text(encoding="utf-8"))
LOCALES = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (ROOT / "ui/static/locales").glob("*.json")}
PRICING = (ROOT / "site/pricing.html").read_text(encoding="utf-8")
TERMS = (ROOT / "site/terms.html").read_text(encoding="utf-8")

NO_RENEW = re.compile(r"nothing (auto-)?renews|no auto-renew|never renews|paid once|pay once|nothing to cancel|"
                      r"does not renew\.\"", re.I)


def _buy_html() -> str:
    """The body of buyHtml(), the function that draws the buy area of a plan card."""
    start = APP_JS.index("function buyHtml(")
    return APP_JS[start:APP_JS.index("function switchHtml(", start)]


def test_the_card_has_no_cancel_line_and_repeats_no_terms():
    # Kofi 2026-12-08: no renew or cancel line on the plans screen. The full renewal terms and
    # the consent are on Stripe's checkout page, next to its pay button.
    body = _buy_html()
    assert "anytime" not in body
    assert 'btn(`data-get="${tier}"`, get);' in body
    assert EN["upg.title"] == "Choose the plan that fits your needs"
    for code, d in LOCALES.items():
        for gone in ("upg.cancelAnytime", "upg.terms", "upg.agree", "upg.subscribe", "upg.renewNote", "upg.renewNote3"):
            assert gone not in d, (code, gone)
    for gone in ("upg.terms", "upg.agree", "renewalTerms(", "data-consent", "upg-consent", "upg-terms", "upgRenew"):
        assert gone not in APP_JS and gone not in INDEX, gone


def test_each_card_lists_the_paid_features_in_order():
    keys = ("upg.featJobs", "upg.featApps", "upg.featAutofill", "upg.feat3", "upg.featRecorded",
            "upg.featTracker", "upg.featProjects", "upg.betterModel")
    start = APP_JS.index('querySelector("[data-feats]").innerHTML')
    block = APP_JS[start:APP_JS.index("].map(", start)]
    pos = [block.index(f'T("{k}"') for k in keys]
    assert pos == sorted(pos)
    for code, d in LOCALES.items():
        for k in keys:
            assert d.get(k) and not re.search("[\u2013\u2014]", d[k]), (code, k)


def test_a_card_has_one_get_button_and_no_checkbox():
    body = _buy_html()
    assert 'type="checkbox"' not in body and "disabled" not in body
    assert 'T("upg.getStudent", "Get Student")' in body and 'T("upg.getStandard", "Get Standard")' in body
    assert 'btn(`data-get="${tier}"`, get)' in body
    assert (EN["upg.getStudent"], EN["upg.getStandard"]) == ("Get Student", "Get Standard")


def test_the_get_button_starts_checkout_at_once_and_sends_the_consent_the_broker_needs():
    assert 'go?.addEventListener("click", () => subscribe(go));' in APP_JS
    sub = APP_JS[APP_JS.index("async function subscribe(btn)"):]
    sub = sub[:sub.index("\n  }\n")]
    assert "checked" not in sub                                          # nothing to tick first
    assert '{ interval: UPG_INTERVAL, consent: true }' in sub
    # The interval goes to the server, never a plan or a price. The one tier ever named is "pro"
    # (2026-12-09): Student or Standard is the broker's own student check, as before.
    assert "tier:" not in sub and "price" not in sub.split("api(")[1].split(")")[0]
    assert re.findall(r'body\.tier = "([a-z]+)"', sub) == ["pro"]
    assert 'btn.dataset.get === "pro"' in sub


def test_manage_opens_stripes_portal_where_cancel_lives_and_the_card_says_when_it_renews():
    # Since 2026-12-09 (ChatGPT style) the current plan's button is an outlined "Manage plan", which
    # opens Stripe's customer portal: cancel, resume, the card and invoices live there. Under it one
    # tiny muted line, "Renews Dec 29" or "Ends Dec 29". No badge, no green border, no "Your plan" box.
    body = _buy_html()
    assert 'btn("data-manage", T("acct.managePlan", "Manage plan"), "is-ghost") + subLine(sub)' in body
    assert "is-current-plan" not in APP_JS and '"Current plan"' not in (ROOT / "ui/static/styles.css").read_text(encoding="utf-8")
    assert 'manage?.addEventListener("click", () => openPortal(manage));' in APP_JS
    portal = APP_JS[APP_JS.index("async function openPortal("):]
    portal = portal[:portal.index("\n  }\n")]
    assert 'api("/api/billing/portal", {})' in portal
    line = APP_JS[APP_JS.index("function subLine("):APP_JS.index("function studentStep(")]
    assert 'T("upg.renewsOn", "Renews {date}")' in line and 'T("upg.endsOn", "Ends {date}")' in line
    assert (EN["upg.renewsOn"], EN["upg.endsOn"], EN["acct.managePlan"]) == ("Renews {date}", "Ends {date}", "Manage plan")
    for gone in ('id="upgMine"', 'id="upgMineText"', 'id="upgCancel"', 'id="upgResume"', 'id="upgCard"'):
        assert gone not in INDEX, gone
    for gone in ("upg.renewsLine", "upg.endsLine", "upg.cancel", "upg.resume", "upg.updateCard"):
        assert gone not in EN, gone
    # The portal's own settings allow cancelling (at the end of the paid period).
    setup = (ROOT / "scripts/stripe_setup.py").read_text(encoding="utf-8")
    assert '"subscription_cancel": {"enabled": True, "mode": "at_period_end"}' in setup
    assert 'T("acct.managePlan", "Manage plan")' in APP_JS


def test_the_website_shows_the_plans_and_says_they_renew():
    """Owner decision 2026-12-09: Pay as you go, Standard $49, Pro $119, and Student $29 as one line
    under the cards. No Cancel anytime line, no extra-interview packs."""
    text = re.sub(r"<[^>]+>", " ", PRICING)
    for price in ("$29", "$49", "$119", "$15"):
        assert price in text, price
    assert "Pay as you go" in text and "Standard" in text and "Pro" in text and "Students" in text
    # Since 2026-12-10 the comparison table's heads carry the price and when it ends or renews;
    # there is no Price or Renews row.
    assert _heads() == [["Free trial", "$0", "Ends after 7 days"],
                        ["Pay as you go", "$15", "150 credits, use within 12 months"],
                        ["Standard", "$49 a month", "$29 for students"],
                        ["Pro", "$119 a month", "Renews monthly"]]
    for gone in ("Price", "Renews"):
        assert not re.search(r'<th scope="row">%s</th>' % gone, PRICING), gone
    assert "Cancel anytime" not in PRICING and "$33" not in text
    # the trial reads as the whole app (2026-12-22), and both of its limits stay on the page
    assert "Free trial" in text and "3 tailored resumes" in text and "/ 7 days" in text
    assert "the whole app for 7 days" in text and "ends sooner once your 3 tailored resumes are used" in text


def _cell(html: str) -> str:
    """One table cell as read: a mark by its label ("Included" / "Not included"), else its text."""
    mark = re.search(r'aria-label="([^"]+)"', html)
    return mark.group(1) if mark else re.sub(r"<[^>]+>", "", html)


def _row(label: str) -> list[str]:
    """The cells of one comparison-table row on the pricing page, by its row heading."""
    m = re.search(r'<tr><th scope="row">%s</th>(.*?)</tr>' % re.escape(label), PRICING)
    assert m, label
    return [_cell(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", m.group(1))]


def _heads() -> list[list[str]]:
    """Each plan's column head in the comparison table: name, price, note."""
    head = re.search(r'<table class="compare">.*?<thead>(.*?)</thead>', PRICING, re.S).group(1)
    return [re.findall(r'<span class="p[npr]">([^<]*)</span>', th)
            for th in re.findall(r'<th scope="col"[^>]*>(.*?)</th>', head) if 'class="pn"' in th]


def test_the_compare_table_is_the_decided_rows_in_groups():
    """The rebuilt table (owner decision 2026-12-10): four groups, two rows each, the Standard
    column shaded on every cell. Autofill and the agent finishing a form are one feature to the
    person, and the finish is not promised: no row names the agent, assisted apply or the AI key."""
    table = PRICING[PRICING.index('<table class="compare">'):PRICING.index("</table>")]
    groups = re.findall(r'<tr class="grp"><th scope="rowgroup">([^<]+)</th>', table)
    assert groups == ["Jobs", "Resumes", "Applications", "Interviews"]
    rows = re.findall(r'<tr><th scope="row">([^<]+)</th>', table)
    assert rows == ["Sponsor jobs on the board", "Daily job alerts", "Tailored one-page resumes",
                    "Projects built for your resume", "Autofill on job applications", "Application tracker",
                    "Recorded practice interviews, scored", "Live AI interviews, 20 minutes"]
    Y, N = "Included", "Not included"
    assert _row("Sponsor jobs on the board") == ["All", "First 10 of any search", "All", "All"]
    assert _row("Daily job alerts") == [Y, N, Y, Y]
    assert _row("Autofill on job applications") == [Y, N, Y, Y]
    assert _row("Application tracker") == [Y, Y, Y, Y]
    for gone in ("agent", "Assisted apply", "AI included", "no key", "fills to the end", "finishes"):
        assert gone.lower() not in table.lower(), gone
    # the Standard column (the 4th cell of every row) is shaded, head included
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", table, re.S):
        cells = re.findall(r"<t[hd][^>]*>", tr)
        assert len(cells) == 5 and 'class="rec"' in cells[3], tr
        assert all('class="rec"' not in c for i, c in enumerate(cells) if i != 3), tr
    # the marks are drawn or a check, never a dash character
    # (2026-12-23) recorded practice interviews are on pay as you go credit, so two "Not included" marks
    assert table.count('<span class="no" role="img" aria-label="Not included"></span>') == 2


def test_the_website_sells_only_the_monthly_plans_and_states_the_free_limits():
    """Monthly plans only (2026-11-25), a one-time free trial (2026-12-08), and since 2026-12-09
    pay as you go credit and Pro $119. No every-3-months price, no 5-pack, no old pack prices, on
    the pricing page, the home page or the terms."""
    home = (ROOT / "site/index.html").read_text(encoding="utf-8")
    for name, page in (("pricing.html", PRICING), ("index.html", home), ("terms.html", TERMS)):
        text = re.sub(r"<[^>]+>", " ", page)
        assert not re.search(r"every 3 months|quarter", text, re.I), name
        for gone in ("$69", "$39", "$24", "$35", "$33"):
            assert gone not in page, (name, gone)
        assert not re.search(r"\$9(?!\d)", page), name
    assert _row("Tailored one-page resumes") == ["3 in total", "15 credits each", "60 a month", "100 a month"]
    # A month on the plans (2026-12-10), never "Unlimited"; projects the same way.
    # On pay as you go credit since 2026-12-23, 10 credits each.
    assert _row("Recorded practice interviews, scored") == ["1", "10 credits each", "20 a month", "40 a month"]
    # The free trial's 1 project build of its own (2026-12-10), not one of its resumes.
    assert _row("Projects built for your resume") == ["1", "15 credits each", "3 a month", "6 a month"]
    cards = PRICING[PRICING.index('<div class="plans">'):PRICING.index('class="student-line"')]
    assert "Unlimited" not in cards and "<li>20 recorded practice interviews a month</li>" in cards
    assert "<li>3 projects built for your resume a month</li>" in cards
    assert "<li>40 recorded practice interviews a month</li>" in cards
    assert "<li>6 projects built for your resume a month</li>" in cards
    assert _row("Live AI interviews, 20 minutes") == ["One 5-minute try", "120 credits each", "3 a month", "5 a month"]
    assert "a month" not in _row("Tailored one-page resumes")[0]            # no monthly free plan
    # The structured data lists exactly the offers on sale.
    for page in (PRICING, home):
        assert re.findall(r'"@type": "Offer", "name": "([^"]+)", "price": "(\d+)"', page) == [
            ("Free trial", "0"), ("Pay as you go credit", "15"), ("Standard, monthly", "49"),
            ("Standard for students, monthly", "29"), ("Pro, monthly", "119")]

def test_the_plans_panel_sells_monthly_only_and_shows_the_switch_only_when_the_broker_does():
    assert 'id="upgSeg" hidden' in INDEX                               # hidden until an offer needs it
    paint = APP_JS[APP_JS.index("function paintPlans()"):APP_JS.index("function paintMine()")]
    assert 'p.interval === "quarterly"' in paint and "seg.hidden = !quarterlySold" in paint
    assert EN["upg.feat3"] == "3 live interviews of 20 minutes a month"
    assert EN["upg.featApps"] == "{n} tailored resumes a month"
    # The number is the plan's own (Student 40, Standard 60), read from the broker's offers.
    assert '.replace("{n}", planPackages(id))' in paint and "p.packages" in APP_JS
    assert "student_monthly: 40" in APP_JS and "standard_monthly: 60" in APP_JS
    assert "upg.feat60" not in APP_JS and "upg.feat60" not in EN
    # A month on every plan (owner decision 2026-12-10), never "Unlimited": Standard 20 and 3, Pro 40 and 6.
    assert EN["upg.featRecorded"] == "{n} recorded practice interviews a month"
    assert EN["upg.featProjects"] == "{n} projects built for your resume a month"
    assert 'planMonthly(id, "recorded", PLAN_RECORDED)' in paint and 'planMonthly(id, "builds", PLAN_BUILDS)' in paint
    assert "{ student: 20, standard: 20, pro: 40 }" in APP_JS and "{ student: 3, standard: 3, pro: 6 }" in APP_JS
    for d in LOCALES.values():
        assert not re.search(r"(?i)unlimited|unbegrenzt|sin límite|illimit|sem limite",
                             d["upg.featRecorded"] + d["upg.featProjects"] + d["upg.recordedUsed"])
    assert "upg.free" not in EN and 'data-i18n="upg.free"' not in INDEX     # no Free plan since 2026-12-08


def test_the_plans_panel_uses_the_industry_copy():
    """Renewal is one line under the cards, not a panel subtitle; the panel carries no "plan starts
    when..." footer; the AI bullet names resumes; the cards carry no "For students" subtitle."""
    for key in ("upg.sub", "upg.msg"):
        assert all(key not in d for d in LOCALES.values()), key
        assert f'"{key}"' not in APP_JS and f'data-i18n="{key}"' not in INDEX
    assert 'id="upgMsg"' not in INDEX
    for gone in ("upg.studentFor", "upg.standardFor"):
        assert gone not in EN and gone not in INDEX, gone
    assert "upg-plan-for" not in INDEX
    assert EN["upg.betterModel"] == "Resumes tailored by our best AI model"
    assert 'T("upg.betterModel", "Resumes tailored by our best AI model")' in APP_JS
    # The own-key row is the only thing left in the footer, so the whole row hides in the official app.
    assert '<div class="upg-usage byok-only">' in INDEX


def test_the_upgrade_lines_are_the_decided_words_and_carry_no_price():
    """Every upgrade moment opens the ONE plans panel, so no price is repeated in any of them."""
    lines = {
        "upg.freeResumesUsed": "You've used your 3 free tailored resumes this month. Plans include 40 or 60 a month.",
        "upg.recordedUsed": "You've used this month's practice interview. Plans include 20 or 40 a month.",
        "upg.practiseLive": "Practise live with an interviewer",
        "outage.upgrade.btn": "See plans",
    }
    for key, text in lines.items():
        assert EN[key] == text, key
        for code, d in LOCALES.items():
            assert d[key].strip() and "$" not in d[key], (code, key)
    moments = APP_JS[APP_JS.index("// ---- Upgrade moments"):APP_JS.index("// toast(\"Moved\"")]
    assert moments.count("openUpgrade") >= 2 and "$" not in re.sub(r"\$\(|\$\{", "", moments)
    assert "window.__upgradeMoment" in moments and "window.__recordedLimit" in moments
    assert "window.__r1FreeUpsell" in moments and 'ACCT_PLAN !== "free"' in moments
    # The engine uses the same two lines.
    from ui import app as A
    assert A.FREE_RESUMES_USED_LINE == lines["upg.freeResumesUsed"]
    assert A.FREE_RECORDED_USED_LINE == lines["upg.recordedUsed"]


def test_the_terms_page_describes_the_subscription_and_cancelling():
    assert "renews automatically" in TERMS and "Manage plan" in TERMS and "Cancel renewal" not in TERMS
    # The student price is a school email check (2026-12-09); the 24-month graduate window is gone.
    assert "confirm a school email" in TERMS and "24 months" not in TERMS


def test_no_never_renews_promise_is_left():
    places = {"app.js": APP_JS, "index.html": INDEX, "pricing.html": PRICING,
              "index site": (ROOT / "site/index.html").read_text(encoding="utf-8")}
    places.update({f"{c}.json": json.dumps(d, ensure_ascii=False) for c, d in LOCALES.items()})
    for name, text in places.items():
        assert not NO_RENEW.search(text), (name, NO_RENEW.search(text).group(0))
