"""After applying (Kofi, 2026-12-03, after his Amazon application went through).

1. "After applying for a job, shouldn't the job page close and leave the tracker page alone open?"
   When the site's confirmation marked the application Applied, the Orb celebrates once, then the
   Browser (and Apply mode) closes and the Tracker opens full width with that card ringed in
   Applied. Never on a less sure signal. The sequence itself: tests/js/test_after_apply.js.
2. "After I apply for a job, shouldn't it be removed from the homepage?" Home's Today strip leaves
   out every job already applied to (or moved on from), matched by the record's job key and by its
   address, and refills from the next roles so it keeps its length. The Jobs page keeps them, with
   a small "Applied" tag.
"""
from __future__ import annotations

import importlib
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    mod._merge_prefs({"needs_sponsorship": "No"})          # nothing hidden for visa reasons here
    yield mod
    for f in (mod._LEARN_FILE, mod._PREFS_PATH):
        f.unlink(missing_ok=True)


def _job(sid, title="Data Engineer", company="Acme", url=None):
    return {"source_id": sid, "title": title, "company": company, "location": "Seattle, WA",
            "url": url or f"https://jobs.example.com/{sid}"}


def _board(A, monkeypatch, rows):
    class _Feed:
        def jobs(self):
            return rows, {"generated_at": None}
    monkeypatch.setattr(A, "_feed_base_url", lambda: "https://feed.example")
    monkeypatch.setattr(A, "_static_feed", lambda: _Feed())
    c = A.app.test_client()
    return lambda q: c.get("/api/jobs" + q).get_json()["jobs"]


def _applied_record(A, source_job: dict, *, apply_url: str = "") -> int:
    recs = A._records()
    try:
        rid = recs.add("Business Intelligence Engineer", "Amazon", 0.9, "",
                       data={"source_job": source_job, **({"apply_url": apply_url} if apply_url else {})})
    finally:
        recs.close()
    out = A._mark_applied_from_page({"record_id": rid})       # what the confirmation page does
    assert out["matched"] and out["record_id"] == rid
    return out


# --------------------------------------------------------------------------------- Home + Jobs
def test_home_leaves_out_an_applied_job_and_refills_to_its_length(A, monkeypatch):
    rows = [_job("amazon:10619093", "Business Intelligence Engineer, Compliance Analytics", "Amazon")] \
        + [_job(f"gh:{i}") for i in range(1, 6)]
    get = _board(A, monkeypatch, rows)
    before = [j["source_id"] for j in get("?home=1&per_page=4")]
    assert "amazon:10619093" in before and len(before) == 4

    out = _applied_record(A, {"source_id": "amazon:10619093", "url": rows[0]["url"]})
    assert out["source_id"] == "amazon:10619093"            # the app rings this Tracker card

    after = [j["source_id"] for j in get("?home=1&per_page=4")]
    assert "amazon:10619093" not in after
    assert len(after) == 4                                   # refilled from the next roles
    # The Jobs page keeps it, tagged; the others carry no tag.
    jobs = {j["source_id"]: j for j in get("?per_page=30")}
    assert jobs["amazon:10619093"].get("my_applied") == "applied"
    assert all("my_applied" not in j for sid, j in jobs.items() if sid != "amazon:10619093")


def test_a_record_is_matched_by_its_address_when_the_key_differs(A, monkeypatch):
    rows = [_job("feed:1", url="https://www.amazon.jobs/en/jobs/10619093?utm_source=x"), _job("feed:2")]
    get = _board(A, monkeypatch, rows)
    # tailored from a pasted copy of the ad: another key, the same posting address
    _applied_record(A, {"source_id": "pasted:abc", "url": "https://amazon.jobs/en/jobs/10619093"})
    assert [j["source_id"] for j in get("?home=1")] == ["feed:2"]
    assert {j["source_id"]: j.get("my_applied") for j in get("")}["feed:1"] == "applied"


def test_tracker_stages_after_applying_leave_home_and_only_sent_ones_are_tagged(A, monkeypatch):
    rows = [_job(s) for s in ("int", "closed", "fresh", "saved")]
    get = _board(A, monkeypatch, rows)
    w = A._watchlist()
    try:
        w.track_job("int", "interviewing", job=rows[0])     # moved on by hand in the Tracker
        w.track_job("closed", "archived", job=rows[1])      # closed by the person, never sent
        w.track_job("saved", "saved", job=rows[3])          # only saved: still a role to act on
    finally:
        w.close()
    assert sorted(j["source_id"] for j in get("?home=1")) == ["fresh", "saved"]
    tags = {j["source_id"]: j.get("my_applied") for j in get("")}
    assert tags == {"int": "applied", "closed": None, "fresh": None, "saved": None}


def test_the_jobs_card_shows_the_tag_and_home_asks_the_filtered_list():
    row = APP_JS.split("list.innerHTML = jobs.map(", 1)[1].split("pagerHtml()", 1)[0]
    assert "feedRowMark(j)" in row                                           # the list card's mark
    mark = APP_JS[APP_JS.index("function feedRowMark(j)"):][:900]
    assert "j.my_applied" in mark and 'jobs.appliedTag' in mark              # says Applied
    seg = APP_JS[APP_JS.index("async function loadHomeToday"):]
    assert 'api("/api/jobs?home=1&per_page=60")' in seg[:400] and ".slice(0, 12)" in seg[:3000]
    for code in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{code}.json").read_text(encoding="utf-8"))
        for k in ("jobs.appliedTag", "tracker.movedAppliedCo", "tracker.movedApplied", "tracker.seePage"):
            assert d.get(k), (code, k)


# ------------------------------------------------------------------- the close after a confirmation
def test_the_close_sequence_under_node():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_after_apply.js")], capture_output=True,
                         text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr


def test_the_app_runs_it_from_both_confirmation_roads():
    html = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
    assert "after_apply.js" in html
    # one handler for a sure confirmation: the computer away, the ribbons, then the close
    fn = APP_JS[APP_JS.index("function afterConfirmed(info) {"):]
    fn = fn[:fn.index("\n  }\n")]
    assert "SJAfterApply.isSure(info)" in fn and "orbWorkDone" in fn
    assert "orbCelebrate(); orbConfetti(\"submitted\")" in fn and "window.Panel.close()" in fn
    assert "AGENT.on" not in fn                     # the assistant's mode is no reason to wait
    # road 1: the shell's success watch (main.js sentFired -> assist:applied)
    on_applied = APP_JS[APP_JS.index("window.tailorShell.onApplied((info) => {"):]
    on_applied = on_applied[:on_applied.index("\n    });")]
    assert on_applied.index("orbCelebrate()") < on_applied.index("afterConfirmed(info)")
    # road 2: the apply agent's run ending on the confirmation (2026-12-03, Capital One: the
    # builder's Apply ran the finishing agent; no ribbons and no Tracker before this)
    prog = APP_JS[APP_JS.index("window.tailorShell.onAutoApplyProgress((info) => {"):]
    prog = prog[:prog.index("applyChatProgress(info);")]
    assert 'info.state === "submitted"' in prog and "afterConfirmed(info)" in prog
    assert "AFTER_APPLY_BATCH_AT = Date.now()" in prog            # a visible batch keeps its pane
    agent = (ROOT / "shell-electron" / "agent.js").read_text(encoding="utf-8")
    for line in ('"Submitted. Marked as applied.", { steps: history.length, confirmed: true }',
                 '"The site confirmed the application.", { steps: step, confirmed: true }',
                 '"Submitted.", { steps: step, confirmed: true }', "batchOn ? { batch: true } : {}"):
        assert line in agent, line
    # the person's own "Yes, I sent it" is another event: it never closes anything
    ask = APP_JS[APP_JS.index("window.tailorShell.onAskSent("):APP_JS.index("// (2026-12-03) A sure confirmation, by either road")]
    assert "afterConfirmed" not in ask and "SJAfterApply" not in ask
    # the Orb puts the computer away on a confirmation
    assert "window.orbWorkDone = () => orbDeskEnd();" in APP_JS
    assert "function orbDeskEnd() { ORB.desk = false; ORB.filling = 0;" in APP_JS
    # the Tracker rings the card (found by its record on the agent's road) and offers the page back
    flash = APP_JS[APP_JS.index("function trkFlashPending()"):APP_JS.index("function afterApplyShowTracker(")]
    assert "record_ids" in flash and "is-just-moved" in flash and "See the page" in flash and "confirm(" not in flash


def test_a_tracker_card_lists_its_records(A, monkeypatch):
    rows = [_job("amazon:10619093", "Business Intelligence Engineer, Compliance Analytics", "Amazon")]
    _board(A, monkeypatch, rows)
    out = _applied_record(A, {"source_id": "amazon:10619093", "url": rows[0]["url"]})
    board = A.app.test_client().get("/api/tracker/board").get_json()
    card = next(c for cs in board["columns"].values() for c in cs if c["source_id"] == "amazon:10619093")
    assert card["record_ids"] == [out["record_id"]]
