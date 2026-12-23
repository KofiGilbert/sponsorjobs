"""The in-app review queue, its batch approval and the submit caps (CLAUDE.md §5/§7).

Approval routes through the sanctioned submit path: the auto lane (Recruitee) submits via its
API, everything else is marked for on-site submit. Fully offline.
"""

from __future__ import annotations

import ui.app as app
from submit.rate_limit import RateLimiter
from ui.records import CVRecords
import pytest

# The apply agent is off by default (assisted apply only); these tests cover it, so it is on here.
pytestmark = pytest.mark.usefixtures("apply_agent_on")


# --- rate limiter: cap + spacing (sanctioned-API courtesy) ------------------- #

def test_rate_limit_daily_cap(tmp_path):
    rl = RateLimiter(tmp_path / "r.json", cap=2, min_gap=0)
    assert rl.allow(100.0, "2026-07-14")[0] is True
    rl.record(100.0, "2026-07-14")
    rl.record(101.0, "2026-07-14")
    ok, reason = rl.allow(102.0, "2026-07-14")
    assert ok is False and reason == "daily_cap"
    # next day resets
    assert rl.allow(200.0, "2026-07-15")[0] is True


def test_rate_limit_spacing(tmp_path):
    rl = RateLimiter(tmp_path / "r.json", cap=99, min_gap=60, jitter=0, jitter_fn=lambda: 0)
    rl.record(1000.0, "2026-07-14")
    assert rl.allow(1030.0, "2026-07-14") == (False, "spacing")   # within 60s
    assert rl.allow(1061.0, "2026-07-14")[0] is True              # after the gap


# --- endpoints: settings default, queue, batch approve ----------------------- #

def _seed(tmp_path, monkeypatch, url="https://linkedin.com/jobs/1", status="ready"):
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.setattr(app, "WORKDIR", tmp_path / "cv")
    (tmp_path / "cv").mkdir(exist_ok=True)
    monkeypatch.setattr(app, "_PREFS_FILE", tmp_path / "prefs.json")
    monkeypatch.setattr(app, "_RATE_FILE", tmp_path / "rate.json")
    # the apply mode's files live beside this one: never the repo's own data folder, where an
    # earlier test (or a dev run) may have left "auto"
    monkeypatch.setattr(app, "_AUTONOMOUS_FILE", tmp_path / "autonomous_submit")
    monkeypatch.setattr(app, "_SESSION", {})
    recs = CVRecords(app.DB_PATH)
    rid = recs.add("Engineer", "Acme", 70, "",
                   data={"status": status, "source_job": {"url": url},
                         "screening": [{"question": "Q", "answer": "A"}], "cover_letter": "Hi"})
    recs.close()
    return rid


def test_submit_settings_default_to_review_first(tmp_path, monkeypatch):
    _seed(tmp_path, monkeypatch)
    d = app.app.test_client().get("/api/submit/settings").get_json()
    assert d["autonomous"] is False and "approve_all" not in d
    assert d["daily_cap"] == 40


def test_in_app_queue_lists_pending(tmp_path, monkeypatch):
    rid = _seed(tmp_path, monkeypatch)
    d = app.app.test_client().get("/api/review/queue").get_json()
    assert d["count"] == 1 and d["pending"][0]["id"] == rid
    assert d["pending"][0]["lane"] == "assisted"           # linkedin -> assisted


def test_in_app_batch_approve_assisted_marks_approved(tmp_path, monkeypatch):
    rid = _seed(tmp_path, monkeypatch)
    r = app.app.test_client().post("/api/review/approve", json={"approve": [rid]}).get_json()
    assert r["approved"][0]["ok"] is True
    # assisted site is marked approved (for on-site submit) — NOT auto-submitted
    recs = CVRecords(app.DB_PATH)
    try:
        import json
        data = json.loads(recs.get(rid)["data"])
    finally:
        recs.close()
    assert data["status"] == "approved" and data["submission"]["status"] == "approved"


def test_auto_lane_approve_submits_via_sanctioned_driver(tmp_path, monkeypatch):
    import submit
    rid = _seed(tmp_path, monkeypatch, url="https://acme.recruitee.com/o/eng")
    # Inject a fake sanctioned driver so no real network call happens.
    monkeypatch.setattr(submit, "driver_for",
                        lambda host: (lambda url, data: {"ok": True, "detail": "ok"}))
    r = app.app.test_client().post("/api/review/approve", json={"approve": [rid]}).get_json()
    assert r["approved"][0]["ok"] is True
    recs = CVRecords(app.DB_PATH)
    try:
        import json
        data = json.loads(recs.get(rid)["data"])
    finally:
        recs.close()
    assert data["status"] == "applied"                     # real sanctioned submission


def test_record_submit_respects_daily_cap(tmp_path, monkeypatch):
    # Regression: the per-record submit endpoint must honor the daily cap, not bypass it.
    from datetime import datetime
    rid = _seed(tmp_path, monkeypatch, url="https://acme.recruitee.com/o/eng")
    monkeypatch.setattr(app, "_AUTONOMOUS_FILE", tmp_path / "auto")
    app._set_autonomous(True)
    app._set_prefs({"daily_cap": 1})
    today = datetime.now().date().isoformat()
    (tmp_path / "rate.json").write_text(
        __import__("json").dumps({"date": today, "count": 1, "last_ts": 0.0}), encoding="utf-8")
    r = app.app.test_client().post(f"/api/record/{rid}/submit", json={}).get_json()
    assert r["ok"] is False and r["status"] == "auto_pending"   # cap enforced, NOT submitted


def test_record_submit_auto_counts_against_cap(tmp_path, monkeypatch):
    import json

    import submit
    rid = _seed(tmp_path, monkeypatch, url="https://acme.recruitee.com/o/eng")
    monkeypatch.setattr(app, "_AUTONOMOUS_FILE", tmp_path / "auto")
    app._set_autonomous(True)
    monkeypatch.setattr(submit, "driver_for",
                        lambda host: (lambda url, data: {"ok": True, "detail": "ok"}))
    r = app.app.test_client().post(f"/api/record/{rid}/submit", json={}).get_json()
    assert r["status"] == "auto_submitted"
    # the submission was counted against the cap (so it can't run unbounded)
    assert json.loads((tmp_path / "rate.json").read_text())["count"] == 1
