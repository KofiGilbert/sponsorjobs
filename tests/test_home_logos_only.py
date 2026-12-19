"""Home's Today strip shows only employers whose real logo loads (Kofi, 2026-12-16).

A letter tile ("CI") made the first screen look unfinished. The ranked list is filtered, never
reordered, the wait is capped so the strip never hangs, and if no logo loads at all the ranked
list is kept so the strip is never emptied by the filter. The Jobs tab still shows every role."""
from pathlib import Path

APP_JS = (Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def _fn(name: str) -> str:
    return APP_JS.split(f"function {name}(", 1)[1].split("\n  }\n", 1)[0]


def test_home_keeps_only_rows_with_a_loaded_logo_in_rank_order():
    body = APP_JS.split("async function loadHomeToday", 1)[1][:3200]
    assert "(await withLogos(ranked)).slice(0, 12)" in body
    w = _fn("withLogos")
    assert "rows.filter((_, i) => ok[i])" in w            # filtered in place: rank order kept
    assert "resolve(keep);" in w                          # no logo at all -> no cards, never initials
    assert "keep.length ? keep : rows" not in w
    assert "setTimeout(finish, HOME_LOGO_WAIT + (again ? again + 3000 : 0))" in w   # capped wait (Home: again = 0)
    assert "im.naturalWidth > 0" in w and "im.onerror" in w


def test_home_asks_for_a_pool_big_enough_to_leave_12_with_logos():
    body = APP_JS.split("async function loadHomeToday", 1)[1][:600]
    assert 'api("/api/jobs?home=1&per_page=60")' in body


def test_the_card_and_the_probe_ask_for_the_same_logo():
    assert "logoSrc(j)" in _fn("companyAvatar")
    assert "im.src = logoSrc(j)" in _fn("withLogos")
    assert APP_JS.count("/api/logo?v=4&company=") == 1     # one place builds the address


def test_the_jobs_board_is_not_filtered_by_logo():
    board = APP_JS.split("list.innerHTML = jobs.map(", 1)[0][-4000:]
    assert "withLogos" not in board
