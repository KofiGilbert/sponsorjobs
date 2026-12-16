"""The tidied Jobs board (2026-12-09). These check behaviour, not wording or styling: every filter
still reaches the query, the filters sit in one row with Save search at its end, sort and All |
Saved sit on the results header, saved searches can be saved, applied and deleted from the menu,
there is one upgrade prompt, and the job card's header has its parts in order.

The real app is driven by shell-electron/e2e-jobs-tidy.mjs."""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
PANE = (ROOT / "ui" / "static" / "job_pane.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
LOCALES = ROOT / "ui" / "static" / "locales"


def _fn(name: str) -> str:
    return JS.split(f"function {name}(", 1)[1].split("\n  }\n", 1)[0]


def _bar() -> str:
    return HTML.split('<div class="jobs-filters" id="jobsFilters">', 1)[1].split('<div class="active-filters"', 1)[0]


def _pos(block: str, *ids: str) -> list[int]:
    return [block.index(f'id="{i}"') for i in ids]


def test_every_filter_control_is_in_one_row_with_save_search_last():
    bar = _bar()
    pos = _pos(bar, "jfSearch", "jfLocation", "jfVisaDD", "jfDate", "jfMoreDD", "jfSavesDD")
    assert pos == sorted(pos)
    more = bar.split('id="jfMoreDD"', 1)[1].split("</details>", 1)[0]
    for i in ("jfRemote", "jfPay", "jfEntry", "jfSponsored"):
        assert f'id="{i}"' in more, i


def test_every_filter_still_reaches_the_query_and_saved_searches():
    params = _fn("feedParams")
    for k in ('"q"', '"loc"', '"days"', '"remote"', '"level"', '"visa"', '"pay"', '"sort"', '"sponsored"', '"saved"'):
        assert k in params, k
    strat = _fn("stratCurrentFilters")
    for k in ("JF_SEARCH", "JF_LOC", "JF_DATE", "JF_REMOTE", "VISA_SET", "JF_LEVEL", "JF_PAY", "JF_SPONSORED"):
        assert k in strat, k
    for sel in ("#jfRemote", "#jfPay", "#jfEntry", "#jfSponsored", "#jfSort"):
        assert f'$("{sel}")?.addEventListener("change"' in JS, sel


def test_sort_and_all_saved_sit_on_the_results_header():
    head = HTML.split('id="feedHead"', 1)[1].split('id="feed"', 1)[0]
    for i in ("jfAll", "jfSaved", "jobsNote", "jfSort"):
        assert f'id="{i}"' in head, i
    assert 'id="jfSort"' not in _bar() and 'id="jfSaved"' not in _bar()


def test_saved_searches_live_in_the_save_search_menu():
    assert 'id="stratRail"' not in HTML
    menu = _bar().split('id="jfSavesDD"', 1)[1].split("</details>", 1)[0]
    assert 'id="stratSaveBtn"' in menu and 'id="stratList"' in menu
    rail = _fn("paintStratRail")
    assert "stratActivate(" in rail and "stratDeleteById(" in rail


def test_one_upgrade_prompt_on_jobs():
    # no alerts lock pill; a locked Save search opens the plan prompt instead of its menu
    assert 'id="stratLocked"' not in HTML
    handler = JS.split('$("#jfSavesSummary")?.addEventListener("click"', 1)[1].split("});", 1)[0]
    assert "FEED_PREVIEW" in handler and "__planPrompt(" in handler


def test_the_job_header_has_logo_two_lines_title_and_meta_in_order():
    # (2026-12-15) the job pane is drawn by ui/static/job_pane.js: logo, company and industry,
    # the actions, then the title and its one grey meta line
    head = PANE.split("function render(", 1)[1].split('<div class="pz-cols">', 1)[0]
    pos = [head.index(x) for x in ("job.logoHtml", 'class="pz-co"', 'class="pz-ind"', 'data-act="menu"', 'data-act="save"',
                                   "job.mainBtn", 'class="pz-title"', 'class="pz-meta"')]
    assert pos == sorted(pos)
    assert "companyAvatar(j)" in _fn("paneJob") and "fdMainBtn(j)" in _fn("paneJob")


def test_list_cards_carry_one_sponsorship_tag_and_no_category_pills():
    row = _fn("paintFeed").split("list.innerHTML = jobs.map(", 1)[1].split("pagerHtml()", 1)[0]
    assert "roleTags(" not in row and "visaBadges(j, { one: true })" in row
    one = _fn("visaBadges").split("opts.one", 1)[1].split("\n    }\n", 1)[0]
    assert one.count("return") >= 3                      # stance, first visa, or nothing


def test_prior_activity_sits_on_the_meta_line():
    assert "metaExtra: viaLink(j) + fdMineLine(j)" in _fn("paneJob")
    assert "job.metaExtra" in PANE.split("function render(", 1)[1].split('class="pz-meta"', 1)[0]


def test_new_words_are_in_every_locale():
    en = json.loads((LOCALES / "en.json").read_text(encoding="utf-8"))
    used = set(re.findall(r'(?:sjT|I18N\.t|T)\("(jobs\.[\w]+)"', JS)) | set(re.findall(r'data-i18n(?:-\w+)?="(jobs\.\w+)"', HTML))
    keys = sorted(used & set(en))
    assert keys
    for code in ("de", "es", "fr", "pt"):
        d = json.loads((LOCALES / f"{code}.json").read_text(encoding="utf-8"))
        missing = [k for k in keys if not d.get(k)]
        assert not missing, (code, missing)
