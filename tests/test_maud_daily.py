"""Maud's daily message (orb/daily.py, POST /api/orb/daily, the Home bubble in app.js).

Once a day from the second day, picked by the person's week, never repeated within 60 days, visa
lines retired after their review date, an off switch in Settings and in the bubble."""
from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest

import ui.app as app
from orb import daily as D

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui/static/app.js").read_text()
LANGS = ("en", "de", "es", "fr", "pt")


def _m(i, when="any", **kw):
    t = {l: f"{l} message {i}" for l in LANGS}
    return {"id": f"d{i:03d}", "kind": "tip", "when": when, "text": t, "action": None, "source": "s",
            "visa": False, "review_by": None, **kw}


# ---------------------------------------------------------------- the picker on its own
def test_situation_from_dates():
    today = date(2027, 1, 10)
    s = D.situation(today, rejected=["2027-01-09T10:00"], interviews=[], tailored=["2027-01-08"], last_open="2027-01-02")
    assert s == {"rejection", "progress", "returning"}
    assert D.situation(today, tailored=["2026-12-20"], moves=["2026-12-22"]) == {"quiet"}
    assert D.situation(today, tailored=["2026-12-20"], moves=["2027-01-08"]) == set()   # a Tracker move this week
    assert D.situation(today) == set()                                                   # never started: not "quiet"
    assert D.situation(today, interviews=["2027-01-07"]) == {"interview"}
    assert D.situation(today, interviews=["2027-01-05"]) == set()


def test_pick_prefers_the_pressing_situation_then_any():
    msgs = [_m(1), _m(2, "rejection"), _m(3, "interview"), _m(4, "quiet")]
    today = date(2027, 1, 10)
    assert D.pick(msgs, {"interview", "rejection"}, {}, today)["id"] == "d002"   # rejection first
    assert D.pick(msgs, {"quiet"}, {}, today)["id"] == "d004"
    assert D.pick(msgs, set(), {}, today)["id"] == "d001"
    # the rejection line seen last week: the next situation's, or any
    assert D.pick(msgs, {"rejection"}, {"d002": "2027-01-03"}, today)["id"] == "d001"


def test_no_repeat_within_60_days_then_the_oldest():
    msgs = [_m(i) for i in range(1, 4)]
    today = date(2027, 3, 1)
    seen = {"d001": "2027-02-27", "d002": "2027-02-28"}
    assert D.pick(msgs, set(), seen, today)["id"] == "d003"
    seen["d003"] = "2027-02-26"                                   # all seen recently: the oldest
    assert D.pick(msgs, set(), seen, today)["id"] == "d003"
    seen = {"d001": "2026-12-01"}                                  # 90 days ago: fair game again
    assert D.pick([_m(1)], set(), seen, today)["id"] == "d001"


def test_visa_lines_retire_after_review_and_counts_need_a_count():
    today = date(2027, 7, 1)
    old = _m(1, visa=True, review_by="2027-06-30")
    assert D.pick([old], set(), {}, today) is None
    prog = _m(2, "progress")
    prog["text"]["en"] = "You tailored {tailored} resumes this week."
    assert D.pick([prog, _m(3)], {"progress"}, {}, today, tailored_week=0)["id"] == "d003"
    got = D.pick([prog, _m(3)], {"progress"}, {}, today, tailored_week=2)
    assert D.render(got, "en", 2)["text"] == "You tailored 2 resumes this week."


def test_render_language_and_action():
    m = _m(1, action={"go": "jobs_stemopt", "label": {l: f"{l} go" for l in LANGS}})
    r = D.render(m, "fr")
    assert r["text"] == "fr message 1" and r["action"] == {"nav": "jobs", "visa": "STEM-OPT", "label": "fr go"}
    assert D.render(m, "xx")["text"] == "en message 1"
    assert D.render(_m(2, action={"go": "nowhere", "label": {"en": "x"}}), "en")["action"] is None


# ---------------------------------------------------------------- the route, on a fake clock
@pytest.fixture()
def orb(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "_DATA", tmp_path)
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.delenv("SJ_ORB", raising=False)
    path = tmp_path / "msgs.json"
    path.write_text(json.dumps([_m(i) for i in range(1, 91)] + [_m(91, "returning")]))
    monkeypatch.setattr(D, "MESSAGES_PATH", path)
    monkeypatch.setattr(D, "_CACHE", None)
    clock = {"now": datetime(2027, 1, 1, 9, 0)}
    monkeypatch.setattr(app, "_orb_now", lambda: clock["now"])
    c = app.app.test_client()
    c.clock = clock
    return c


def test_second_day_on_once_a_day_no_repeats_and_off(orb):
    first = orb.post("/api/orb/daily", json={"lang": "en"}).get_json()
    assert first["message"] is None                                  # day one: the app is new
    ids = []
    for day in range(1, 91):
        orb.clock["now"] = datetime(2027, 1, 1, 9, 0) + timedelta(days=day)
        m = orb.post("/api/orb/daily", json={"lang": "de"}).get_json()["message"]
        assert m and m["text"].startswith("de message")
        assert orb.post("/api/orb/daily", json={"lang": "de"}).get_json()["message"] is None   # once a day
        ids.append(m["id"])
    assert len(set(ids)) == len(ids)                                  # 90 days, 90 lines, no repeat
    # coming back after a week away: the returning line
    orb.clock["now"] += timedelta(days=7)
    assert orb.post("/api/orb/daily", json={}).get_json()["message"]["id"] == "d091"
    cfg = orb.post("/api/orb/settings", json={"daily": False}).get_json()
    assert cfg["daily"] is False
    orb.clock["now"] += timedelta(days=1)
    assert orb.post("/api/orb/daily", json={}).get_json()["message"] is None
    assert orb.post("/api/orb/settings", json={"daily": True}).get_json()["daily"] is True


# ---------------------------------------------------------------- the page
def test_bubble_on_home_once_a_session_with_an_off_switch():
    body = re.search(r"function orbDaily\(\) \{(.*?)\n  \}\n", JS, re.S).group(1)
    for guard in ("ORB.dailyAsked", "BG_BUILD", "ORB.nudge", "ORB.introSaid", "orbAutofillBar()", "orbTyping()",
                  "ORB_OVERLAYS", 'view-dashboard'):
        assert guard in body, guard
    assert '"/api/orb/daily"' in body and "bb-fill-text is-whole" in body
    assert 'orbSettings({ daily: false, from: "bubble" })' in body
    assert "orbGo(m.action)" in body
    assert 'if (name === "dashboard" && typeof orbDaily === "function") orbDaily();' in JS
    html = (ROOT / "ui/templates/index.html").read_text()
    assert 'id="setDailyRow"' in html and 'data-daily="on"' in html and 'data-daily="off"' in html
    for lang in LANGS:
        loc = json.loads((ROOT / f"ui/static/locales/{lang}.json").read_text())
        for k in ("orb.daily", "orb.dailyDesc", "orb.dailyLater", "orb.dailyOff", "orb.dailyOffToast"):
            assert loc.get(k), (lang, k)


def test_the_installer_ships_the_lines():
    spec = (ROOT / "packaging/tailor.spec").read_text()
    assert '(str(ROOT / "orb" / "daily_messages.json"), "orb")' in spec and '"orb.daily"' in spec


# ---- the shipped library itself
def _shipped():
    import json
    return json.loads((Path(D.__file__).parent / "daily_messages.json").read_text(encoding="utf-8"))


def test_library_has_100_lines_in_every_language():
    msgs = _shipped()
    assert len(msgs) == 100
    assert len({m["id"] for m in msgs}) == 100
    for m in msgs:
        assert m["kind"] in ("tip", "morale")
        assert m["when"] in D.WHENS
        assert set(D.LANGS) <= set(m["text"]), m["id"]
        if "{tailored}" in m["text"]["en"]:
            assert all("{tailored}" in m["text"][l] for l in D.LANGS), m["id"]
        if m.get("action"):
            assert m["action"]["go"] in D.GO, m["id"]
            assert set(D.LANGS) <= set(m["action"]["label"]), m["id"]
        if m.get("visa"):
            assert m.get("review_by"), m["id"]


def test_library_copy_rules():
    import re
    vendors = re.compile(r"\b(linkedin|indeed|glassdoor|handshake|huntr|teal|jobright|simplify|greenhouse|lever|workday|github|google|openai|anthropic|claude)\b", re.I)
    for m in _shipped():
        en = m["text"]["en"]
        assert len(en) <= 150, m["id"]
        assert not re.search(r"\bCV\b", en), m["id"]
        texts = list(m["text"].values()) + (list(m["action"]["label"].values()) if m.get("action") else [])
        for t in texts:
            assert "—" not in t and "–" not in t, m["id"]
            assert not vendors.search(t), (m["id"], t)


def test_every_situation_has_lines():
    from collections import Counter
    c = Counter(m["when"] for m in _shipped())
    assert c["rejection"] >= 10 and c["interview"] >= 6 and c["quiet"] >= 8 and c["any"] >= 50


def test_daily_bubble_says_tip_of_the_day_first():
    """Kofi 2026-12-18: label it so people know what it is."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui/static/app.js").read_text()
    assert 'OT("orb.dailyTip", "Tip of the day") + ":"' in js
    import json as _j
    for f in (root / "ui/static/locales").glob("*.json"):
        assert _j.loads(f.read_text()).get("orb.dailyTip"), f.name


def test_d035_is_plain():
    from orb import daily as D
    m = [x for x in D.load() if x["id"] == "d035"][0]
    assert m["text"]["en"] == ("Research shows that applying carefully to well-chosen jobs works better "
                               "than sending lots of applications.")


# ---------------------------------------------------------------- who a line is for (2026-12-22)
def test_audiences_from_the_work_authorization_answer():
    assert D.audiences("no", "us_citizen") == set()                       # citizen or permanent resident
    assert D.audiences("yes", "h1b") == {"visa"}                          # visa holder, not a student
    assert D.audiences("yes", "f1_opt") == {"visa", "student"}
    assert D.audiences("", "") == {"visa", "student"}                     # nothing saved yet
    assert D.audiences("unsure", "") == {"visa", "student"}


def test_pick_skips_other_audiences_and_waits_for_min_days():
    today = date(2027, 1, 10)
    msgs = [_m(1, audience="visa"), _m(2, audience="student"), _m(3, min_days=14), _m(4)]
    ids = lambda **kw: {D.pick(msgs, set(), {}, today, salt=str(s), **kw)["id"] for s in range(40)}  # noqa: E731
    assert ids(audience=set(), days_in=30) == {"d003", "d004"}
    assert ids(audience={"visa"}, days_in=30) == {"d001", "d003", "d004"}
    assert ids(audience={"visa", "student"}, days_in=2) == {"d001", "d002", "d004"}
    assert ids() == {"d001", "d002", "d003", "d004"}                       # no filter given


def test_sponsor_action_becomes_plain_jobs_without_a_visa():
    m = _m(1, action={"go": "jobs_sponsors", "label": {l: f"{l} sponsors" for l in LANGS}})
    assert D.render(m, "en")["action"] == {"nav": "jobs", "visa": "SPONSORED", "label": "en sponsors"}
    assert D.render(m, "fr", sponsors=False)["action"] == {"nav": "jobs", "label": "Parcourir les offres"}


def test_route_hides_visa_lines_from_a_citizen(orb, monkeypatch, tmp_path):
    path = tmp_path / "aud.json"
    path.write_text(json.dumps([_m(1, audience="visa"), _m(2, audience="student"), _m(3)]))
    monkeypatch.setattr(D, "MESSAGES_PATH", path)
    monkeypatch.setattr(app, "_work_auth", lambda: {"countries": {"US": {"status": "us_citizen"}}})
    orb.post("/api/orb/daily", json={})
    got = []
    for day in (1, 2, 3):
        orb.clock["now"] = datetime(2027, 1, 1, 9, 0) + timedelta(days=day)
        m = orb.post("/api/orb/daily", json={}).get_json()["message"]
        got.append(m and m["id"])
    assert set(got) == {"d003"}                     # only the general line, repeated once fresh ones run out


def test_shipped_audiences_and_the_clearance_tip():
    msgs = {m["id"]: m for m in _shipped()}
    for m in msgs.values():
        assert m.get("audience") in (None, "visa", "student"), m["id"]
        assert int(m.get("min_days") or 0) >= 0, m["id"]
    d092 = msgs["d092"]
    assert d092["audience"] == "visa" and d092["min_days"] >= 7
    assert "skip" in d092["text"]["en"].lower() and d092["action"]["go"] == "jobs_sponsors"
    for i in ("d085", "d086", "d087", "d091", "d070"):
        assert msgs[i]["audience"] == "student", i
    for i in ("d081", "d082", "d083", "d084", "d088", "d089", "d090", "d025"):
        assert msgs[i]["audience"] == "visa", i


def test_a_tip_with_nothing_to_do_closes_with_got_it():
    """"Not today" turns down an action. Half of the tips have none: those are read and closed."""
    line = next(x for x in JS.splitlines() if "later.textContent" in x and "orb.dailyLater" in x)
    assert 'm.action && m.action.label ? OT("orb.dailyLater", "Not today") : OT("orb.intro.ok", "Got it")' in line
    for lang in ("en", "de", "es", "fr", "pt"):
        assert json.loads((ROOT / f"ui/static/locales/{lang}.json").read_text())["orb.intro.ok"]
