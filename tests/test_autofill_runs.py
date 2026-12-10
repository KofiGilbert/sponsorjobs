"""The per-run summary of the app's stop log (scripts/autofill_runs.py): one line per Autofill run
(every event with the same run_id), then the totals. Made-up events, built the way the engine keeps
them (autoapply/stoplog.py build)."""
from __future__ import annotations

import json

from autoapply import stoplog
from scripts import autofill_runs as R

GH = "https://job-boards.greenhouse.io/acme/jobs/1"
WD = "https://acme.wd1.myworkdayjobs.com/en-US/x/apply"


def _log(tmp_path, raws):
    lines = [json.dumps(stoplog.build(r, {})) for r in raws]
    lines.insert(1, "not json")                          # a broken line is skipped
    p = tmp_path / "stoplog.jsonl"
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return p


RAWS = [
    # run A: Greenhouse, the agent skipped, ready to submit with nothing left
    {"type": "finish_decision", "run_id": "runaaaaaaaaa", "url": GH, "outcome": "skipped", "at": 1_000, "detail": {"why": ""}},
    {"type": "run_finished", "run_id": "runaaaaaaaaa", "url": GH, "outcome": "ready_to_submit", "pages": 1, "filled": 12,
     "left": [], "cost": 0.01, "at": 1_010},
    # run B: Workday, the agent sent in, a pop-up and a question on the way, then a second page
    # after the person's Next, which ended with two fields left
    {"type": "finish_decision", "run_id": "runbbbbbbbbb", "url": WD, "outcome": "sent", "at": 2_000, "detail": {"why": "empty"}},
    {"type": "popup_stop", "run_id": "runbbbbbbbbb", "url": WD, "question": "Cookie settings", "at": 2_001},
    {"type": "asked_person", "run_id": "runbbbbbbbbb", "url": WD, "question": "Veteran status", "at": 2_002},
    {"type": "asked_person", "run_id": "runbbbbbbbbb", "url": WD, "question": "Disability", "at": 2_003},
    {"type": "run_finished", "run_id": "runbbbbbbbbb", "url": WD, "outcome": "next_page", "pages": 2, "filled": 9, "left": [],
     "steps": 7, "cost": 0.12, "at": 2_010, "detail": {"part": 1, "agent": "sent"}},
    {"type": "run_finished", "run_id": "runbbbbbbbbb", "url": WD, "outcome": "needs_person", "pages": 3, "filled": 5,
     "left": ["Veteran status", "Desired salary"], "steps": 2, "cost": 0.03, "at": 2_100, "detail": {"part": 2}},
    # run C: refused (the free trial), one field left
    {"type": "finish_decision", "run_id": "runccccccccc", "url": GH, "outcome": "refused", "at": 3_000,
     "detail": {"why": "empty", "refused": "paid_only"}},
    {"type": "run_finished", "run_id": "runccccccccc", "url": GH, "outcome": "needs_person", "pages": 1, "filled": 10,
     "left": ["Desired salary"], "at": 3_010},
    # run D: no end yet (the app closed mid-run)
    {"type": "captcha", "run_id": "runddddddddd", "url": GH, "at": 4_000},
    # an older stop from before run ids
    {"type": "sign_in_wall", "url": GH, "at": 500},
]


def test_one_line_a_run_and_the_totals(tmp_path):
    s = R.summarize(R.read_events(_log(tmp_path, RAWS)))
    by = {r["run_id"]: r for r in s["runs"]}
    assert [r["run_id"] for r in s["runs"]] == ["runaaaaaaaaa", "runbbbbbbbbb", "runccccccccc", "runddddddddd"]
    a, b, c, d = (by[k] for k in ("runaaaaaaaaa", "runbbbbbbbbb", "runccccccccc", "runddddddddd"))
    assert (a["ats"], a["outcome"], a["filled"], a["left"], a["finish"]) == ("greenhouse", "ready_to_submit", 12, [], ["skipped"])
    # B: the last part decides the end; pages is the furthest, filled, steps and cost add up
    assert (b["ats"], b["outcome"], b["pages"], b["filled"], b["steps"]) == ("workday", "needs_person", 3, 14, 9)
    assert round(b["cost"], 4) == 0.15 and b["left"] == ["Veteran status", "Desired salary"] and b["finish"] == ["sent:empty"]
    assert dict(b["stops"]) == {"popup_stop": 1, "asked_person": 2} and b["parts"] == 2
    assert c["finish"] == ["refused:paid_only"] and d["outcome"] == "" and dict(d["stops"]) == {"captcha": 1}
    t = s["totals"]
    assert (t["runs"], t["ended"], t["complete"], t["completion_rate"]) == (4, 3, 1, 0.333)
    assert t["outcomes"] == {"needs_person": 2, "ready_to_submit": 1, "(no end)": 1}
    assert t["top_left"][0] == ("Desired salary", 2)
    assert t["finish"] == {"skipped": 1, "sent": 1, "refused": 1}
    assert s["loose_stops"] == 1

    text = R.render(s)
    lines = text.splitlines()
    assert len([ln for ln in lines if "  greenhouse " in ln or "  workday " in ln]) == 4
    assert "Completion: 1 of 3 ended ready to submit with nothing left (33%)" in text
    assert "Left empty most: Desired salary (2), Veteran status (1)" in text
    assert "stops popup_stop, asked_person x2" in text or "stops asked_person x2, popup_stop" in text


def test_days_and_the_command(tmp_path, capsys, monkeypatch):
    p = _log(tmp_path, RAWS)
    s = R.summarize(R.read_events(p), since=2_500)
    assert [r["run_id"] for r in s["runs"]] == ["runccccccccc", "runddddddddd"] and s["loose_stops"] == 0
    assert R.main([str(p), "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["totals"]["runs"] == 4 and out["runs"][1]["stops"] == {"popup_stop": 1, "asked_person": 2}
    assert R.main([str(tmp_path / "missing.jsonl")]) == 1
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path))
    assert R.default_log() == tmp_path / "stoplog.jsonl"
    assert R.main([]) == 0 and "Runs: 4" in capsys.readouterr().out
