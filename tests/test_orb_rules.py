"""The Orb's pacing and limits (orb/rules.py, orb/store.py): nudges from real data only, at most 3
unasked bubbles a day and one per 30 minutes, never while typing or during Autofill or in quiet
hours, two dismissals of a kind turn it off for a week, and the chat drops to rules-only answers
past its hourly or daily cap. Every check runs on its own clock."""
from __future__ import annotations

from datetime import datetime, timedelta

import pytest

from orb import rules
from orb.store import OrbStore

T0 = datetime(2026, 11, 26, 10, 0, 0)


@pytest.fixture()
def st(tmp_path):
    s = OrbStore(tmp_path / "orb.db")
    yield s
    s.close()


def _c(kind, key, text="x"):
    return {"type": kind, "key": key, "text": text, "action": {"nav": "tracker", "label": "Open Tracker"}}


def test_flags_and_switches():
    assert rules.flag("SJ_ORB", env={}) is True
    assert rules.flag("SJ_ORB", env={"SJ_ORB": "0"}) is False
    assert rules.flag("SJ_ORB", env={"SJ_ORB": "1"}) is True
    assert rules.enabled(env_on=True, setting_on=True, remote_on=True) == (True, "")
    assert rules.enabled(env_on=False, setting_on=True, remote_on=True) == (False, "env")
    assert rules.enabled(env_on=True, setting_on=True, remote_on=False) == (False, "remote")
    assert rules.enabled(env_on=True, setting_on=False, remote_on=True) == (False, "setting")


def test_quiet_hours_wrap_midnight():
    assert rules.in_quiet_hours(23, 22, 8) and rules.in_quiet_hours(3, 22, 8)
    assert not rules.in_quiet_hours(12, 22, 8)
    assert not rules.in_quiet_hours(5, 7, 7)


@pytest.mark.parametrize("why,kw", [
    ("typing", {"typing": True}), ("autofill", {"autofill": True}), ("quiet", {"quiet": True}),
    ("cap", {"shown_today": 3}), ("gap", {"last_shown": (T0 - timedelta(minutes=10)).isoformat()}),
])
def test_may_show_refuses(why, kw):
    args = {"now": T0, "shown_today": 0, "last_shown": None, "typing": False, "autofill": False, "quiet": False}
    args.update(kw)
    assert rules.may_show(**args) == (False, why)


def test_may_show_after_the_gap():
    ok, _ = rules.may_show(now=T0, shown_today=2, last_shown=(T0 - timedelta(minutes=31)).isoformat(),
                           typing=False, autofill=False, quiet=False)
    assert ok


def test_sync_pick_and_priority(st):
    st.sync([_c("matches", "m:1"), _c("ready", "r:1"), _c("followup", "f:1")], T0)
    rows = st.nudges()
    assert [r["type"] for r in rows] == ["matches", "ready", "followup"]
    assert rules.pick(rows, snoozed=set())["type"] == "followup"
    assert rules.pick(rows, snoozed={"followup"})["type"] == "ready"
    # a kind already shown today steps back for one that was not
    assert rules.pick(rows, snoozed=set(), shown_kinds={"followup": 1})["type"] == "ready"
    assert rules.pick(rows, snoozed=set(), shown_kinds={"followup": 1, "ready": 1})["type"] == "matches"


def test_rank_takes_one_of_each_kind_before_a_second():
    rows = ([{"type": "followup", "text": f"f{i}"} for i in range(15)] + [{"type": "ready", "text": "r0"},
            {"type": "ready", "text": "r1"}] + [{"type": "practice", "text": "p0"}])
    top = [r["text"] for r in rules.rank(rows)]
    assert top[:3] == ["f0", "p0", "r0"] and top[3:5] == ["f1", "r1"] and len(top) == len(rows)
    assert rules.rank([]) == []


def test_no_kind_is_a_vague_total():
    # (2026-11-27) "40 things wait on you today" is gone: every kind is one concrete thing
    assert "daily" not in rules.KINDS


@pytest.mark.parametrize("text,kind", [
    ("What's waiting on me?", "waiting"), ("what is waiting for me", "waiting"), ("What do I need to do today?", "waiting"),
    ("Which jobs should I apply to today?", "today"), ("what jobs should I apply for", "today"),
    ("Practice for my next interview", "practice"), ("mock interview please", "practice"),
    ("How do you work?", "how"), ("what can you do", "how"),
    ("Do I have any interviews coming up?", "practice"), ("any follow-ups due?", "waiting"),
    ("who should I follow up with", "waiting"),
    ("Find me 5 data analyst jobs in Chicago", ""), ("tailor my resume for this job", ""), ("", ""),
])
def test_the_orbs_own_questions_need_no_ai(text, kind):
    assert rules.orb_question(text) == kind


# (2026-12-17, Kofi: "they will probably ask, How do I know which jobs offer sponsorship, or how do i
# know which jobs i can work on stem-opt") the two FIND questions are answered here with the steps
@pytest.mark.parametrize("text", [
    "How do I find jobs that sponsor visas?", "How do I know which jobs offer sponsorship",
    "how do i know which jobs offer visa sponsorship?", "Which companies sponsor H-1B?",
    "where can I see jobs that offer visa sponsorship", "visa sponsorship jobs", "jobs that sponsor",
    "How do I find H1B jobs", "show me jobs that sponsor visas", "Which jobs sponsor a green card?",
    "Which jobs should I apply to that sponsor visas?",
])
def test_finding_jobs_that_sponsor_is_answered_here(text):
    assert rules.orb_question(text) == "sponsors"


@pytest.mark.parametrize("text", [
    "How do I find STEM OPT jobs?", "how do i know which jobs i can work on stem-opt", "stem-opt jobs",
    "STEM OPT jobs", "Which jobs can I work on STEM OPT?", "what jobs can I do on stem opt",
    "Which employers use E-Verify?", "how do I find stem opt jobs that sponsor",
    "Which jobs can I apply to on STEM OPT?",
])
def test_finding_stem_opt_jobs_is_answered_here(text):
    assert rules.orb_question(text) == "stemopt"


@pytest.mark.parametrize("text", [
    # what a word means: the help articles answer (orb/kb/stem-opt-eligible.md, sponsor-records-explained.md)
    "What does STEM OPT eligible mean?", "what is a sponsor record", "What's STEM OPT?",
    "Does a sponsor record mean this job sponsors?", "What are E-Verify employers?",
    "Explain the H-1B badge on jobs", "how long is stem opt", "Is STEM OPT eligible the same as sponsorship?",
    # one job, the person's own employer, asking someone: the help answers too
    "Is this job STEM OPT eligible?", "Does the company sponsor visas?", "how do I ask my employer to sponsor me",
    "how do I tell a recruiter I need sponsorship for this job",
    # a search with its own details stays a request
    "Find me 5 data analyst jobs in Chicago that sponsor H-1B",
    "How do I tailor my resume?",
])
def test_definitions_and_one_job_questions_still_go_to_help(text):
    assert rules.orb_question(text) == ""


def test_the_find_answers_teach_the_steps_and_carry_one_button():
    a, b = rules.FIND_ANSWERS["sponsors"], rules.FIND_ANSWERS["stemopt"]
    assert a["action"] == {"nav": "jobs", "visa": "SPONSORED", "label": "Show jobs that sponsor"}
    assert b["action"] == {"nav": "jobs", "visa": "STEM-OPT", "label": "Show STEM OPT jobs"}
    assert "1. Open Jobs." in a["text"] and "Sponsors a visa" in a["text"] and "Hover a badge" in a["text"]
    assert "Sponsorship available" in a["text"] and "H-1B or Green Card" in a["text"]
    assert "E-Verify" in b["text"] and "pick STEM OPT" in b["text"] and "STEM OPT eligible badge" in b["text"]
    assert "confirm with the employer" in b["text"]
    for t in (a["text"], b["text"]):
        assert "\u2014" not in t and "\u2013" not in t and " - " not in t and " CV" not in t
        assert len(t.split()) <= 60
    # the codes are the Jobs page's own Sponsorship boxes
    from pathlib import Path
    html = (Path(__file__).resolve().parents[1] / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
    for code in ("SPONSORED", "STEM-OPT"):
        assert f'data-visa="{code}"' in html


def test_the_how_text_is_short_plain_and_true():
    t = rules.HOW_TEXT
    assert "\u2014" not in t and "\u2013" not in t and " - " not in t
    assert "You press Submit" in t and "never" not in t.lower()
    assert len(t.split()) <= 20


def test_data_gone_expires_and_repeat_window(st):
    st.sync([_c("ready", "r:1"), _c("followup", "f:1")], T0)
    r = next(x for x in st.nudges() if x["type"] == "ready")
    st.mark(r["id"], "shown", T0)
    # the follow-up was sent: its nudge goes; the ready one stays shown inside its window
    st.sync([_c("ready", "r:1")], T0 + timedelta(hours=1))
    left = {x["dedup_key"]: x["status"] for x in st.nudges(statuses=None)}
    assert left == {"r:1": "shown", "f:1": "expired"}
    # two days later it may come back
    st.sync([_c("ready", "r:1")], T0 + timedelta(days=2, minutes=1))
    assert st.get(r["id"])["status"] == "pending"


def test_matches_never_repeat_and_expire_on_time(st):
    st.sync([_c("matches", "m:1")], T0)
    m = st.nudges()[0]
    st.mark(m["id"], "shown", T0)
    st.sync([_c("matches", "m:1")], T0 + timedelta(days=2))
    assert st.get(m["id"])["status"] == "shown"
    st.sync([_c("matches", "m:1")], T0 + timedelta(days=4))
    assert st.get(m["id"])["status"] == "expired"


def test_two_dismissals_turn_a_kind_off_for_a_week(st):
    st.sync([_c("followup", "f:1"), _c("followup", "f:2")], T0)
    a, b = st.nudges()
    st.mark(a["id"], "dismissed", T0)
    assert "followup" not in st.snoozed(T0)
    st.mark(b["id"], "dismissed", T0)
    assert "followup" in st.snoozed(T0 + timedelta(days=6))
    assert "followup" not in st.snoozed(T0 + timedelta(days=7, minutes=1))


def test_acting_resets_the_dismiss_count(st):
    st.sync([_c("ready", "r:1"), _c("ready", "r:2"), _c("ready", "r:3")], T0)
    a, b, c = st.nudges()
    st.mark(a["id"], "dismissed", T0)
    st.mark(b["id"], "acted", T0)
    st.mark(c["id"], "dismissed", T0)
    assert st.snoozed(T0) == set()


def test_shown_today_counts_the_log(st):
    st.sync([_c("ready", f"r:{i}") for i in range(4)], T0)
    for n in st.nudges()[:3]:
        st.mark(n["id"], "shown", T0)
    count, last = st.shown_today(T0)
    assert count == 3 and last.startswith("2026-11-26T10:00")
    assert st.shown_today(T0 + timedelta(days=1))[0] == 0


def test_event_log_keeps_ids_and_kinds_and_prunes_after_180_days(st):
    st.log("chat", "ai", T0 - timedelta(days=200))
    st.log("chat", "ai", T0)
    st.prune(T0)
    assert st.count_events("chat", T0 - timedelta(days=400)) == 1


def test_chat_limits_drop_to_rules(st, monkeypatch):
    assert st.chat_mode(T0) == "ai"
    for _ in range(rules.CHAT_PER_HOUR):
        st.log("chat", "ai", T0)
    assert st.chat_mode(T0) == "rules"
    assert st.chat_mode(T0 + timedelta(hours=1, minutes=1)) == "ai"
    later = T0 + timedelta(days=1)
    for _ in range(int(rules.CHAT_DAILY_CENTS / rules.CHAT_TURN_CENTS) + 1):
        st.add_spend(later)
    assert st.chat_mode(later) == "rules"


def test_mute_command():
    assert rules.mute_command("Mute") == "mute"
    assert rules.mute_command("unmute.") == "unmute"
    assert rules.mute_command("mute the job alerts for Acme") == ""


def test_chat_memory_summarises_and_is_bounded(st):
    for i in range(rules.CHAT_KEEP + 10):
        st.add_turn("user", f"q{i}", T0)
    assert len(st.turns()) == rules.CHAT_KEEP
    for i in range(rules.MEMORY_KEEP + 5):
        st.close_chat(f"topic {i}", T0)
    assert st.turns() == []
    mem = st.memory()
    assert len(mem) == rules.MEMORY_KEEP and mem[0]["topics"] == f"topic {rules.MEMORY_KEEP + 4}"


def test_erase_clears_everything_but_settings(st):
    st.set_pref("enabled", False, T0)
    st.sync([_c("ready", "r:1")], T0)
    st.log("chat", "ai", T0)
    st.erase()
    assert st.nudges(statuses=None) == [] and st.count_events("chat", T0 - timedelta(days=1)) == 0
    assert st.pref("enabled") is False


@pytest.mark.parametrize("event,total,kw,want", [
    ("submitted", 1, {}, "big"),            # the first application ever
    ("submitted", 2, {}, "light"),
    ("submitted", 9, {}, "light"),
    ("submitted", 10, {}, "big"),           # every 10th
    ("submitted", 30, {}, "big"),
    ("submitted", 0, {}, "light"),          # the count failed: a light one, never none
    ("interviewing", 3, {}, "big"),
    ("offer", 3, {}, "big"),
    ("submitted", 1, {"reduced_motion": True}, ""),   # the Orb's face and the bubble say it then
    ("submitted", 10, {"enabled": False}, ""),        # Celebrations off in Settings
    ("saved", 1, {}, ""),
])
def test_celebrations(event, total, kw, want):
    assert rules.celebration(event, applied_total=total, **kw) == want


def test_an_acted_nudge_whose_data_still_holds_comes_back_after_its_window(st):
    st.sync([_c("practice", "p:1")], T0)
    n = st.nudges()[0]
    st.mark(n["id"], "shown", T0)
    st.mark(n["id"], "acted", T0)
    st.sync([_c("practice", "p:1")], T0 + timedelta(days=1))
    assert st.get(n["id"])["status"] == "acted"
    st.sync([_c("practice", "p:1")], T0 + timedelta(days=3, minutes=1))
    assert st.get(n["id"])["status"] == "pending"


def test_pick_follows_the_datas_order_within_a_kind(st):
    st.sync([_c("ready", "r:old"), _c("ready", "r:best")], T0)
    rows = st.nudges()
    assert rules.pick(rows, snoozed=set())["dedup_key"] == "r:old"
    assert rules.pick(rows, snoozed=set(), order={"r:best": 0, "r:old": 1})["dedup_key"] == "r:best"


def test_orb_works_in_every_busy_state():
    """(2026-12-01) The apply agent is "working"/"thinking", not "writing": the Orb must still
    get to work instead of resting with folded arms."""
    from pathlib import Path
    js = (Path(__file__).resolve().parents[1] / "ui" / "static" / "orb.js").read_text()
    assert 'const BUSY = new Set(["writing", "working", "thinking", "typing"]);' in js
    assert 'if (BUSY.has(data.state)) return (data.state === "typing" || data.work === "type") && hasComputer() ? "typing" : "writing";' in js


def test_orb_puts_away_when_the_work_ends():
    """(2026-12-01) When the work ends he puts the board and pen away (get-to-work backwards) instead
    of cutting from writing to rest; it starts where the writing loop matches its first frame."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "orb.js").read_text()
    html = (root / "ui" / "templates" / "orb.html").read_text()
    assert (root / "ui" / "static" / "orb" / "putaway.webm").stat().st_size > 50_000
    assert 'id="orbPutaway"' in html and "orb/putaway.webm" in html
    assert 'putaway: $("#orbPutaway")' in js
    assert 'if (LOOP_OF[cur] && LOOP_OF[cur] !== w && V[WORK[LOOP_OF[cur]].put]) { putAwaySoon(); return; }' in js
    assert 'if (V[c.put]) { show(c.put); return; }' in js
    assert 'const ONCE = new Set(["getwork", "putaway", "getcomp", "putcomp", "doze", "wake", "deskturn", "deskturnback"]);' in js
    assert "if (ONCE.has(cur)) return;" in js     # a one-shot: it finishes before anything else shows


def test_autofill_waits_for_the_orb_to_write():
    from pathlib import Path
    ROOT = Path(__file__).resolve().parents[1]
    """(2026-12-01, Kofi) "the filling started before the orb grabbed its pen and board": the Orb
    gets to work at the Autofill click, and the walk's first visible change waits for him (capped)."""
    app = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    view = (ROOT / "shell-electron" / "orb_view.js").read_text(encoding="utf-8")
    orb = (ROOT / "ui" / "static" / "orb.js").read_text(encoding="utf-8")
    i = app.index("async function applyInPane(opts)")
    # (+300: the free trial's paid-only gate sits at the top of applyInPane, 2026-12-08)
    assert "orbFilling(+1)" in app[i:i + 1300] and "orbFilling(-1)" in app[i:i + 1300]
    # (2026-12-19, the owner: "Maud's animation is late with her typing animation") the first-run
    # tour's practice form waits for her typing too, with its own cap
    assert "const w = orb && orb.whenWriting ? orb.whenWriting(_tourRun ? TOUR_READY_MS : ORB_READY_MS) : null;" in main
    # (2026-12-20) the tour's walk tells the app page when it starts (Maud's "fill" line)
    assert 'if (!_tourRun) return w;' in main and 'win.webContents.send("tour:moment", "fill")' in main
    assert "const TOUR_READY_MS = 10000;" in main
    assert "const ORB_READY_MS = 7000;" in main
    assert "whenWriting(ms)" in view and "cap + 500" in view
    assert "window.__orbWhenWorking = " in orb and "window.__orbWhenWriting = window.__orbWhenWorking;" in orb
    assert 'if (isWork(w) && cur === WORK[w].loop) { resolve(true); return; }' in orb
    assert "window.__orbWhenWorking" in view
    # the bar says "Reading the page" at once: a stale line with a button read as "needs you" and
    # kept him resting for the first 5 s (live check, 2026-12-01)
    assert 'T("fill.reading", "Reading the page' in app


def test_orb_keeps_off_the_forms_next_button():
    from pathlib import Path
    ROOT = Path(__file__).resolve().parents[1]
    """(2026-12-03, Kofi: "if the user wants to move it because it is blocking something, the user can
    do that") the Orb no longer steps aside for the form's buttons: it stays where it is, the person
    drags it."""
    view = (ROOT / "shell-electron" / "orb_view.js").read_text(encoding="utf-8")
    assert "pageFooterNextButton" not in view and "const out = orbRect({ anchor, offset: off, content, win: size, zoom: z });" in view


def test_autofill_types_at_the_computer_and_resume_building_writes():
    """(2026-12-01, Kofi) "the pen and board make sense for writing a resume, but for filling out a job
    application it looks awkward": Autofill and the apply agent pull up a small 90s computer and type
    (getcomp -> type loop -> putcomp, put away = get out reversed); resume building keeps the board."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "orb.js").read_text()
    html = (root / "ui" / "templates" / "orb.html").read_text()
    app = (root / "ui" / "static" / "app.js").read_text()
    for name, kb in (("getcomp", 50), ("type", 50), ("putcomp", 50)):
        assert (root / "ui" / "static" / "orb" / f"{name}.webm").stat().st_size > kb * 1000
        assert f"orb/{name}.webm" in html
    assert 'id="orbGetcomp"' in html and 'id="orbType"' in html and 'id="orbPutcomp"' in html
    assert 'typing: { get: "getcomp", loop: "type", put: "putcomp" }' in js
    assert 'writing: { get: "getwork", loop: "write", put: "putaway" }' in js
    # the app: a form fill counts as filling (typing); the builder's steps stay writing
    i = app.index("async function applyInPane(opts)")
    assert "orbWriting" not in app[i:i + 1000]
    j = app.index("async function withWorking(fn, label)")
    assert "orbWriting(+1)" in app[j:j + 600] and "orbFilling" not in app[j:j + 600]
    assert 'work: orbFillingNow() || ORB.desk || mood === "working" ? "type" : "write",' in app
    assert "filling: orbFillingNow()" in app
    # (2026-12-03) a run of several pages is one piece of typing: a fill's end lingers before he
    # puts the computer away, so the next page's fill finds him still typing
    assert "function orbFillingNow() { return (ORB.filling || 0) > 0 || Date.now() < (ORB.fillUntil || 0); }" in app
    # the typing loop is left only at its seam (first or last quarter second), no jump into putcomp
    assert 'const at = loop === "type" ? TYPE_AT() : PUT_AT;' in js


def test_orb_stays_at_the_desk_for_one_application():
    """(2026-12-14, the owner) "I don't think she needs to push her computer away after filling every
    page ... when we hit submit, she can push her computer away": one application keeps the computer
    out from its first fill to its end; between pages she waits at it (the typing loop held on its
    key frame, no new art). The behaviour runs in tests/js/test_orb_awake.js (sections 10-12)."""
    from pathlib import Path
    import shutil
    import subprocess
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "orb.js").read_text()
    app = (root / "ui" / "static" / "app.js").read_text()
    # the Orb's page: a "desk" scene made from the existing typing clip, never its own media
    assert 'const CLIP_OF = { desk: "type" };' in js
    assert 'if (data.desk && hasComputer()) return data.state === "needs" && hasDeskWait() ? "deskwait" : "desk";' in js
    assert not (root / "ui" / "static" / "orb" / "desk.webm").exists()
    # the app: a fill starts the desk; what ends it
    assert "desk: !!ORB.desk," in app
    assert "if (step > 0) { ORB.fillUntil = 0; ORB.desk = true; }" in app
    assert "function orbDeskEnd() { ORB.desk = false; ORB.filling = 0; ORB.fillUntil = 0; orbPush(); }" in app
    sub = app[app.index("window.orbSubmitted = () => {"):]
    assert sub.index("orbDeskEnd();") < sub.index("orbCelebrate();")                 # submitted
    stop = app[app.index("async function fillStopNow()"):]
    assert stop.index("window.orbDeskEnd()") < stop.index("if (r && r.tracked) return;")   # Stop, tracked or not
    am = app[app.index("function amSet(ev) {"):app.index("function enterApply(o) {")]
    assert "if (was.on && !am.on && typeof window.orbDeskEnd === \"function\") window.orbDeskEnd();" in am   # left Apply mode
    drop = app[app.index("function dropCtx() {"):app.index("function dropCtx() {") + 300]
    assert "window.orbDeskEnd()" in drop                                              # another job
    # the person's own Next (page_gone, not submitted) keeps the desk: orbFillStop only stops the typing
    assert "window.orbFillStop = () => { ORB.filling = 0; ORB.fillUntil = 0; orbPush(); };" in app
    if shutil.which("node"):
        out = subprocess.run(["node", str(root / "tests" / "js" / "test_orb_awake.js")], capture_output=True, text=True)
        assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


def test_orb_looks_at_the_person_while_they_answer():
    """(2026-12-14, the owner) "isn't she supposed to be looking at me as if she is waiting for me to
    complete my part, rather than looking at her screen?": at the desk, when the person is asked (the
    app's "needs"), she turns to look at them (deskturn), waits looking at them (deskwait), and turns
    back (deskturnback) when the fill goes on. Higgsfield clips; behaviour in tests/js/test_orb_awake.js."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    js = (root / "ui" / "static" / "orb.js").read_text()
    html = (root / "ui" / "templates" / "orb.html").read_text()
    for name, vid, loop in (("deskturn", "orbDeskturn", False), ("deskwait", "orbDeskwait", True), ("deskturnback", "orbDeskturnback", False)):
        assert (root / "ui" / "static" / "orb" / f"{name}.webm").stat().st_size > 50_000
        tag = html[html.index(f'id="{vid}"'):][:200]
        assert f"orb/{name}.webm" in tag and (" loop " in tag) == loop
        assert f'{name}: $("#{vid}")' in js
    assert '"deskturn", "deskturnback"]);' in js                                     # one-shot clips
    assert 'if (k === "deskturn") { show(wanted() === "deskwait" ? "deskwait" : "deskturnback"); return; }' in js


def test_orb_looks_at_the_person_on_a_human_check():
    """(2026-12-14, the owner: Maud kept typing on Cloudflare's "Verify you are human") the agent's
    human-check wait and any parked step are the person's turn: the bar is a wall (orb_core mood
    "needs"), so she turns from the desk to look at the person instead of typing."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    agent = (root / "shell-electron" / "agent.js").read_text()
    app = (root / "ui" / "static" / "app.js").read_text()
    core = (root / "ui" / "static" / "orb_core.js").read_text()
    assert 'progress(recordId, "guide", line, { human_check: true' in agent
    assert ('bar.classList.toggle("is-wall", info.state === "stopped" || info.state === "parked" '
            '|| !!info.human_check);') in app
    assert "bar.wall" in core                                                          # a wall reads as "needs"
