"""Monthly caps on the paid plans (owner decision 2026-12-10), app side.

Recorded practice interviews: Student and Standard 20 a month, Pro 40 (the free trial keeps its 1).
Project builds: Student and Standard 3 a month, Pro 6, counted by the broker's /projects/build when
a build STARTS; a build that fails before making any files is given back once. The free trial has 1
build of its own on the same counter (2026-12-10), not one of its 3 resumes; out of it, the trial's
line and "See plans". Pay as you go is unchanged: a build there is one tailored resume
(/llm/package). Out of one on a plan: one plain line, what ran out and when it resets, and no plans.

Offline: FakeLLM stands in for the bundled AI, and the broker is two monkeypatched functions.
"""

from __future__ import annotations

import importlib

import pytest

IDEA = {"title": "Invoice Parser", "pitch": "Parse invoices into rows.", "tech": "Python",
        "skills": ["Python", "parsing"], "repo": "invoice-parser"}
BUILDS_LINE = "You've used this month's project builds. More on Jan 1."
TRIAL_BUILD_LINE = "You've used your trial project build."
RECORDED_LINE = "You've used this month's 20 practice interviews. They reset on Jan 1."


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("RESUME_AGENT_DISABLE_STT", "1")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    import ui.app as A
    importlib.reload(A)
    A._BUILD_INLINE = True
    # The FakeLLM plays the bundled AI: the counting code treats it as the broker's.
    import llm.broker_client as bc
    from llm.base import FakeLLM
    monkeypatch.setattr(bc, "BrokerLLM", FakeLLM)
    return A, A.app.test_client()


class Broker:
    """The Worker's /projects/build, /projects/build/return, /llm/package, /interview/recorded and
    /me/usage, as far as these tests need them."""

    def __init__(self, tier="standard_monthly", builds=3, recorded=20, status=200, trial=True):
        # tier "free": the free trial (its 1 build), or with trial=False pay as you go (not counted)
        if tier == "free" and trial:
            builds = 1
        self.tier, self.builds, self.recorded, self.status, self.trial = tier, builds, recorded, status, trial
        self.total_builds, self.total_recorded = builds, recorded
        self.posts, self.used, self.claims = [], 0, {}

    def paid(self):
        return self.tier != "free"

    def counts_builds(self):
        return self.paid() or self.trial

    def get(self, path):
        left = self.recorded if self.paid() or self.tier == "free" else None
        return 200, {"tier": self.tier, "recorded_left": left, "recorded_total": self.total_recorded,
                     "month_reset": "2027-01-01"}

    def post(self, path, body):
        self.posts.append(path)
        if self.status != 200:
            return self.status, None
        if path == "/projects/build":
            if not self.counts_builds():
                return 200, {"counted": False, "builds_left": None, "tier": self.tier}
            if self.used >= self.total_builds and not self.paid():
                return 402, {"error": "the free trial's project build is used", "reason": "build_limit",
                             "tier": self.tier, "access": "trial", "builds_left": 0, "builds_total": 1}
            if self.used >= self.total_builds:
                return 402, {"error": "this month's project builds are used", "reason": "build_limit",
                             "tier": self.tier, "builds_left": 0, "builds_total": self.total_builds,
                             "month_reset": "2027-01-01"}
            self.used += 1
            claim = f"c{len(self.claims) + 1}"
            self.claims[claim] = False
            return 200, {"counted": True, "claim": claim, "builds_left": self.total_builds - self.used,
                         "builds_total": self.total_builds, "month_reset": "2027-01-01", "tier": self.tier}
        if path == "/projects/build/return":
            c = body.get("claim")
            if c in self.claims and not self.claims[c]:
                self.claims[c] = True
                self.used -= 1
                return 200, {"returned": True, "builds_left": self.total_builds - self.used}
            return 200, {"returned": False, "builds_left": self.total_builds - self.used}
        if path == "/llm/package":
            return 200, {"packages_left": 2, "tier": self.tier, "access": "trial"}
        if path == "/interview/recorded":
            if self.recorded <= 0:
                return 402, {"reason": "recorded_limit", "tier": self.tier, "recorded_left": 0,
                             "recorded_total": self.total_recorded, "month_reset": "2027-01-01"}
            self.recorded -= 1
            return 200, {"recorded_left": self.recorded, "tier": self.tier}
        return 200, {}


def _wire(A, monkeypatch, broker):
    monkeypatch.setattr(A, "_broker_get", broker.get)
    monkeypatch.setattr(A, "_broker_post", broker.post)
    monkeypatch.setattr(A, "_on_bundled_ai", lambda: True)
    return broker


def _start(c):
    return c.post("/api/projects/start", json={"idea": IDEA, "local": True})


def _project(A, pid):
    return next(x for x in A._load_projects() if x["id"] == pid)


# ---- project builds ------------------------------------------------------------------------------
def test_a_plan_build_counts_one_of_the_months_builds_not_a_resume(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker())
    r = _start(c)
    assert r.status_code == 200, r.get_json()
    pid = r.get_json()["project"]["id"]
    assert b.posts == ["/projects/build"]                 # no /llm/package: resumes are untouched
    p = _project(A, pid)
    assert p["package"]["claim"] == "c1" and p["build"]["state"] == "ready"
    assert b.used == 1


def test_out_of_builds_says_what_ran_out_and_when_it_resets_and_builds_nothing(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker())
    for _ in range(3):
        assert _start(c).status_code == 200
    r = _start(c)
    assert r.status_code == 402
    assert r.get_json() == {"error": BUILDS_LINE, "error_code": "build_limit", "total": 3, "resets": "2027-01-01"}
    assert "upgrade" not in r.get_json() and "reason" not in r.get_json()   # no plans, no outage screen
    assert len(A._load_projects()) == 3


def test_pro_says_its_own_six(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(tier="pro_monthly", builds=6))
    b.used = 6
    r = _start(c)
    assert r.status_code == 402
    assert r.get_json()["error"] == "You've used this month's project builds. More on Jan 1."


def test_a_plan_build_that_fails_before_making_files_is_given_back_and_a_retry_counts_again(client, monkeypatch):
    A, c = client
    from llm.base import FakeLLM
    b = _wire(A, monkeypatch, Broker())
    monkeypatch.setattr(FakeLLM, "plan_project_files", lambda self, *a, **k: {"files": []})
    pid = _start(c).get_json()["project"]["id"]
    p = _project(A, pid)
    assert p["build"]["state"] == "failed"
    assert b.posts == ["/projects/build", "/projects/build/return"]
    assert b.used == 0 and p["package"]["returned"] is True
    # Trying again counts one again, with a new claim.
    r = c.post(f"/api/projects/{pid}/build")
    assert r.status_code == 200, r.get_json()
    assert b.posts[2] == "/projects/build"
    # it failed again (the stub still plans no files): given back again, never below what was used
    assert b.posts[3] == "/projects/build/return" and b.used == 0


def test_a_retry_when_the_months_builds_are_used_is_the_plain_line(client, monkeypatch):
    A, c = client
    from llm.base import FakeLLM
    b = _wire(A, monkeypatch, Broker())
    monkeypatch.setattr(FakeLLM, "plan_project_files", lambda self, *a, **k: {"files": []})
    pid = _start(c).get_json()["project"]["id"]
    b.used = 3                                             # meanwhile, the month's builds went
    r = c.post(f"/api/projects/{pid}/build")
    assert r.status_code == 402 and r.get_json()["error"] == BUILDS_LINE


def test_a_build_with_files_is_never_given_back(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker())
    _start(c)
    assert "/projects/build/return" not in b.posts and b.used == 1


def test_pay_as_you_go_builds_are_still_one_tailored_resume(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(tier="free", trial=False))
    assert _start(c).status_code == 200
    assert b.posts == ["/projects/build", "/llm/package"]


def test_the_trial_build_is_its_own_one_not_a_resume(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(tier="free"))
    r = _start(c)
    assert r.status_code == 200, r.get_json()
    assert b.posts == ["/projects/build"]                 # no /llm/package: the 3 resumes are untouched
    assert _project(A, r.get_json()["project"]["id"])["package"]["claim"] == "c1"
    assert b.used == 1


def test_the_trials_second_build_gets_the_trial_line_and_the_plans(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(tier="free"))
    assert _start(c).status_code == 200
    r = _start(c)
    assert r.status_code == 402
    assert r.get_json() == {"error": TRIAL_BUILD_LINE, "error_code": "build_limit", "upgrade": "plans"}
    assert A.TRIAL_BUILD_USED_LINE == TRIAL_BUILD_LINE
    assert "/llm/package" not in b.posts and len(A._load_projects()) == 1


def test_a_failed_trial_build_is_given_back_and_can_be_tried_again(client, monkeypatch):
    A, c = client
    from llm.base import FakeLLM
    b = _wire(A, monkeypatch, Broker(tier="free"))
    monkeypatch.setattr(FakeLLM, "plan_project_files", lambda self, *a, **k: {"files": []})
    pid = _start(c).get_json()["project"]["id"]
    assert b.posts == ["/projects/build", "/projects/build/return"] and b.used == 0
    assert _project(A, pid)["package"]["returned"] is True
    assert c.post(f"/api/projects/{pid}/build").status_code == 200
    assert b.posts[2] == "/projects/build" and "/llm/package" not in b.posts


def test_a_broker_too_old_to_know_builds_counts_a_resume_as_before(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker())
    real = b.post

    def old(path, body):
        if path.startswith("/projects/"):
            b.posts.append(path)
            return 404, {"error": "not found"}
        return real(path, body)
    monkeypatch.setattr(A, "_broker_post", old)
    assert _start(c).status_code == 200
    assert b.posts == ["/projects/build", "/llm/package"]


def test_an_unreachable_broker_never_blocks_a_build(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(status=0))
    assert _start(c).status_code == 200
    assert b.posts == ["/projects/build"]


# ---- recorded practice interviews on a plan ----------------------------------------------------
def _prep(c):
    return c.post("/api/preps", json={"role": "Data Analyst", "company": "Acme",
                                      "jd": "SQL, Tableau dashboards, stakeholder reporting."}).get_json()["prep"]


def test_a_plan_out_of_recorded_interviews_gets_the_plain_line_and_no_plans(client, monkeypatch):
    A, c = client
    _wire(A, monkeypatch, Broker(recorded=0))
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 402
    assert r.get_json() == {"error": RECORDED_LINE, "error_code": "recorded_limit", "total": 20,
                            "resets": "2027-01-01"}


def test_pro_out_of_recorded_interviews_says_40(client, monkeypatch):
    A, c = client
    b = _wire(A, monkeypatch, Broker(tier="pro_monthly", recorded=0))
    b.total_recorded = 40
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.get_json()["error"] == "You've used this month's 40 practice interviews. They reset on Jan 1."


def test_the_trial_keeps_its_line_and_the_plans(client, monkeypatch):
    A, c = client
    _wire(A, monkeypatch, Broker(tier="free", recorded=0))
    r = c.post("/api/screens", json={"prep_id": _prep(c)["id"]})
    assert r.status_code == 402
    assert r.get_json() == {"error": A.FREE_RECORDED_USED_LINE, "error_code": "recorded_limit", "upgrade": "plans"}
    assert "unlimited" not in A.FREE_RECORDED_USED_LINE.lower()


def test_the_page_says_it_in_the_persons_language_without_plans_on_a_plan():
    from pathlib import Path
    js = (Path(__file__).resolve().parent.parent / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    rl = js[js.index("window.__recordedLimit = "):js.index("window.__r1FreeUpsell = ")]
    assert 'T("upg.recordedUsedPlan"' in rl and "if (plan) { if (swapBtn) swapBtn.hidden = true; return; }" in rl
    assert 'T("upg.buildsUsedPlan"' in rl and 'T("upg.buildsUsedTrial"' in rl
    # the trial's line carries "See plans", like its other run-out lines; a plan's does not
    assert 'if (err.data.upgrade) toast(text, { label: T("outage.upgrade.btn", "See plans"), run: openUpgrade }, 12000);' in rl
    # (2026-12-24) a plan refusal (trial_chat_used, trial_ended) is the plan card's toast instead
    assert js.count('if (!window.__buildLimitToast?.(err) && !planToast("build", err)) toast(') == 2
    import json
    en = json.loads((Path(__file__).resolve().parent.parent / "ui/static/locales/en.json").read_text(encoding="utf-8"))
    assert en["upg.buildsUsedTrial"] == TRIAL_BUILD_LINE
