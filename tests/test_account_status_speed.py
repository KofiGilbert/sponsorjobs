"""/api/account/status in one broker round trip, never a stale answer (2026-12-17).

It read /account/me and then /me/usage, one after the other, on every page that shows the plan
(9 s in the owner's window right after a restart, queued behind slow logo requests). The two reads
now run side by side, and reads of the same address that overlap share one round trip (at launch
the job list's access check asks /me/usage at the same moment). A read made after another one has
finished always asks the broker again, so a new plan, trial or sign-in shows at once.
"""
from __future__ import annotations

import importlib
import threading
import time

import pytest


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setenv("TAILOR_ACCOUNT_TOKEN", "t-1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    return mod


DELAY = 0.6     # each broker read, stubbed (the real one is a network round trip)


def _slow_broker(A, monkeypatch, calls, plan=None):
    plan = plan if plan is not None else ["standard"]

    def once(path):
        calls.append(path)
        time.sleep(DELAY)
        if path == "/account/me":
            return 200, {"email": "a@example.com", "account_id": "acc1"}
        if path == "/me/usage":
            return 200, {"tier": plan[0], "packages_left": 5}
        return 404, None
    monkeypatch.setattr(A, "_broker_get_once", once)


def test_the_two_reads_run_side_by_side(A, monkeypatch):
    calls: list = []
    _slow_broker(A, monkeypatch, calls)
    t = time.time()
    body = A.app.test_client().get("/api/account/status").get_json()
    took = time.time() - t
    assert body["email"] == "a@example.com" and body["packages_left"] == 5
    assert sorted(calls) == ["/account/me", "/me/usage"]
    assert took < 2 * DELAY * 0.9, f"took {took:.2f}s: the reads still ran one after the other"


def test_overlapping_reads_share_one_round_trip(A, monkeypatch):
    calls: list = []
    _slow_broker(A, monkeypatch, calls)
    out = []
    ts = [threading.Thread(target=lambda: out.append(A._broker_get("/me/usage"))) for _ in range(4)]
    for th in ts:
        th.start()
    for th in ts:
        th.join(5)
    assert calls == ["/me/usage"] and len(out) == 4 and all(o[0] == 200 for o in out)


def test_a_later_read_always_asks_again(A, monkeypatch):
    calls: list = []
    plan = ["standard"]
    _slow_broker(A, monkeypatch, calls, plan=plan)
    c = A.app.test_client()
    assert c.get("/api/account/status").get_json()["plan"] == "standard"
    plan[0] = "pro"                                  # bought a plan meanwhile
    assert c.get("/api/account/status").get_json()["plan"] == "pro"
    assert calls.count("/me/usage") == 2


def test_another_account_never_joins_a_read(A, monkeypatch):
    seen = []
    gate = threading.Event()

    def once(path):
        seen.append(A._cred("TAILOR_ACCOUNT_TOKEN"))
        gate.wait(2)
        return 200, {"tier": "standard"}
    monkeypatch.setattr(A, "_broker_get_once", once)
    t1 = threading.Thread(target=lambda: A._broker_get("/me/usage"))
    t1.start()
    time.sleep(0.1)
    monkeypatch.setenv("TAILOR_ACCOUNT_TOKEN", "t-2")   # signed in as someone else
    t2 = threading.Thread(target=lambda: A._broker_get("/me/usage"))
    t2.start()
    time.sleep(0.1)
    gate.set()
    t1.join(5)
    t2.join(5)
    assert seen == ["t-1", "t-2"]


def test_an_error_reaches_every_joined_reader(A, monkeypatch):
    gate = threading.Event()

    def once(path):
        gate.wait(2)
        raise RuntimeError("boom")
    monkeypatch.setattr(A, "_broker_get_once", once)
    errs = []

    def call():
        try:
            A._broker_get("/me/usage")
        except RuntimeError as e:
            errs.append(str(e))
    ts = [threading.Thread(target=call) for _ in range(3)]
    for th in ts:
        th.start()
    time.sleep(0.2)
    gate.set()
    for th in ts:
        th.join(5)
    assert errs == ["boom"] * 3 and not A._BROKER_INFLIGHT
