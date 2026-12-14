"""Metering / allowance engine for the bundled managed-AI backend (backend/metering.py).

Pricing decided 2026-10-02: Free (3 Haiku packages a calendar month, no live interviews), the Job
Hunt Pass (pass30: $29, 30 days, 3 interviews, 60 packages) and the Season Pass (pass90: $69,
90 days, 9 interviews, 150 packages). One-time payments, nothing auto-renews; extra interviews are
sold only during a pass and never expire.

Fully offline and deterministic: an in-memory store, an explicit calendar period and an injected
clock, no DB and no network.
"""

from __future__ import annotations

import pytest

from backend.metering import (DAY_SECONDS, DEFAULT_PLAN, INTERVIEW_SECONDS, PLANS, InMemoryStore,
                              Meter, QuotaExceeded)

P = "2026-07"      # a calendar period
Q = "2026-08"      # the next one, for the free monthly reset
T0 = 1_780_000_000


class Clock:
    def __init__(self, t=T0):
        self.t = t

    def __call__(self):
        return self.t

    def advance(self, days=0, seconds=0):
        self.t += days * DAY_SECONDS + seconds


def _meter(clock=None):
    clock = clock or Clock()
    m = Meter(InMemoryStore(), clock=clock)
    m.clock_obj = clock
    return m


# -- tiers and allowances -----------------------------------------------------------------------
def test_the_tiers_as_decided():
    assert INTERVIEW_SECONDS == 1200                                 # 20 minutes (2026-10-10)
    # Renewing plans (2026-11-20) plus the retired one-time passes, kept for their holders.
    shape = {k: (p.days, p.interviews, p.packages, p.llm_model, p.price_label, p.tier, p.months)
             for k, p in PLANS.items()}
    assert shape == {
        "free":   (0, 0, 3, "claude-haiku-4-5", "", "", 0),
        "pass30": (30, 3, 60, "claude-sonnet-5-5", "$29", "", 0),
        "pass90": (90, 9, 150, "claude-sonnet-5-5", "$69", "", 0),
        "student_monthly": (30, 3, 40, "claude-sonnet-5-5", "$29", "student", 1),
        "student_quarterly": (90, 9, 100, "claude-sonnet-5-5", "$69", "student", 3),
        "standard_monthly": (30, 3, 60, "claude-sonnet-5-5", "$49", "standard", 1),
        "standard_quarterly": (90, 9, 150, "claude-sonnet-5-5", "$119", "standard", 3),
    }
    assert PLANS["pass30"].avatar_seconds_included == 3 * INTERVIEW_SECONDS and PLANS["pass90"].avatar_seconds_included == 9 * INTERVIEW_SECONDS


def test_new_user_is_free_with_no_live_interviews_and_the_cheap_model():
    m = _meter()
    assert m.tier_for("u") == DEFAULT_PLAN == "free"
    assert m.can_start_avatar("u", P) is False
    assert m.llm_model_for("u") == "claude-haiku-4-5"
    assert m.packages_left("u", P) == 3
    with pytest.raises(QuotaExceeded) as e:
        m.require_avatar("u", P)
    assert e.value.reason == "pass_required"


def test_a_pass_gives_its_allowances_and_the_better_model():
    m = _meter()
    m.grant_pass("u", "pass30")
    st = m.status("u", P)
    assert st["tier"] == "pass30" and st["pass_until"] == T0 + 30 * DAY_SECONDS
    assert st["interviews_left"] == 3 and st["packages_left"] == 60
    assert m.llm_model_for("u") == "claude-sonnet-5-5"
    m2 = _meter()
    m2.grant_pass("v", "pass90")
    assert m2.status("v", P)["interviews_left"] == 9 and m2.status("v", P)["packages_left"] == 150


def test_model_per_tier_honours_env_overrides(monkeypatch):
    m = _meter()
    monkeypatch.setenv("TAILOR_FREE_MODEL", "claude-haiku-x")
    monkeypatch.setenv("TAILOR_PASS_MODEL", "claude-opus-x")
    assert m.llm_model_for("u") == "claude-haiku-x"
    m.grant_pass("u", "pass30")
    assert m.llm_model_for("u") == "claude-opus-x"


def test_unknown_pass_or_plan_is_rejected():
    m = _meter()
    with pytest.raises(ValueError):
        m.grant_pass("u", "free")
    with pytest.raises(ValueError):
        m.set_plan("u", "student")
    with pytest.raises(ValueError):
        m.set_plan("u", "platinum")


# -- expiry and stacking -----------------------------------------------------------------------
def test_pass_expiry_returns_the_account_to_free():
    m = _meter()
    m.grant_pass("u", "pass30")
    m.clock_obj.advance(days=30, seconds=-1)
    assert m.tier_for("u") == "pass30"
    m.clock_obj.advance(seconds=1)                                   # exactly at pass_until: over
    assert m.tier_for("u") == "free"
    assert m.can_start_avatar("u", P) is False                       # leftover pass interviews are gone
    assert m.packages_left("u", P) == 3                              # back to the free monthly 3
    assert m.llm_model_for("u") == "claude-haiku-4-5"
    assert m.status("u", P)["pass_until"] is None


def test_buying_after_expiry_starts_fresh_and_does_not_revive_leftovers():
    m = _meter()
    m.grant_pass("u", "pass30")
    m.clock_obj.advance(days=31)
    m.grant_pass("u", "pass30")
    st = m.status("u", P)
    assert st["interviews_left"] == 3 and st["packages_left"] == 60   # not 6 / 120
    assert st["pass_until"] == m.clock_obj.t + 30 * DAY_SECONDS


def test_stacking_extends_the_end_date_and_adds_allowances():
    m = _meter()
    m.grant_pass("u", "pass30")
    m.start_package("u", P)                                          # 59 left
    m.consume_avatar("u", P, INTERVIEW_SECONDS)                      # 2 interviews left
    m.clock_obj.advance(days=10)
    m.grant_pass("u", "pass90")
    st = m.status("u", P)
    assert st["pass_until"] == T0 + (30 + 90) * DAY_SECONDS
    assert st["interviews_left"] == 2 + 9 and st["packages_left"] == 59 + 150
    assert st["tier"] == "pass90"                                    # the longer pass names it
    m.grant_pass("u", "pass30")
    assert m.status("u", P)["pass_until"] == T0 + (30 + 90 + 30) * DAY_SECONDS
    assert m.tier_for("u") == "pass90"


# -- live interviews ---------------------------------------------------------------------------
def test_pass_interviews_run_out_then_need_extras():
    m = _meter()
    m.grant_pass("u", "pass30")
    r = m.consume_avatar("u", P, 3 * INTERVIEW_SECONDS)
    assert r == {"consumed": 3 * INTERVIEW_SECONDS, "capped": False, "remaining": 0}
    with pytest.raises(QuotaExceeded) as e:
        m.require_avatar("u", P)
    assert e.value.reason == "no_interviews"


def test_consume_never_goes_negative_and_reports_capped():
    m = _meter()
    m.grant_pass("u", "pass30")
    r = m.consume_avatar("u", P, 3 * INTERVIEW_SECONDS + 300)
    assert r["consumed"] == 3 * INTERVIEW_SECONDS and r["capped"] is True and r["remaining"] == 0
    assert m.consume_avatar("u", P, 60) == {"consumed": 0, "capped": True, "remaining": 0}


def test_never_starts_an_interview_that_cannot_finish():
    m = _meter()
    m.grant_pass("u", "pass30")
    m.consume_avatar("u", P, 3 * INTERVIEW_SECONDS - 600)                # 10 minutes left
    assert m.can_start_avatar("u", P) is False
    m.add_credits("u", INTERVIEW_SECONDS - 601)
    assert m.can_start_avatar("u", P) is False                       # one second short
    m.add_credits("u", 1)
    assert m.can_start_avatar("u", P) is True
    m.require_avatar("u", P)


def test_consume_takes_the_pass_first_then_purchased_extras():
    m = _meter()
    m.grant_pass("u", "pass30")
    m.add_credits("u", 900)
    r = m.consume_avatar("u", P, 3 * INTERVIEW_SECONDS + 100)
    assert r == {"consumed": 3 * INTERVIEW_SECONDS + 100, "capped": False, "remaining": 800}
    assert m.store.get_credit_seconds("u") == 800                    # 100 s came from the extras


def test_extras_never_expire_and_survive_the_pass():
    m = _meter()
    m.grant_pass("u", "pass30")
    m.add_credits("u", INTERVIEW_SECONDS)
    m.clock_obj.advance(days=40)
    assert m.tier_for("u") == "free"
    assert m.avatar_seconds_left("u", P) == INTERVIEW_SECONDS and m.can_start_avatar("u", P) is True


def test_packs_can_only_be_bought_during_a_pass():
    m = _meter()
    assert m.can_buy_pack("u") is False
    m.grant_pass("u", "pass30")
    assert m.can_buy_pack("u") is True
    m.clock_obj.advance(days=30)
    assert m.can_buy_pack("u") is False


def test_negative_consume_and_bad_credits_are_rejected():
    m = _meter()
    with pytest.raises(ValueError):
        m.consume_avatar("u", P, -1)
    with pytest.raises(ValueError):
        m.add_credits("u", 0)


# -- tailored packages -------------------------------------------------------------------------
def test_free_gets_three_packages_a_month_and_resets_next_month():
    m = _meter()
    for left in (2, 1, 0):
        assert m.start_package("u", P)["packages_left"] == left
    with pytest.raises(QuotaExceeded) as e:
        m.start_package("u", P)
    assert e.value.reason == "package_limit"
    assert m.packages_left("u", Q) == 3                              # a new calendar month
    assert m.start_package("u", Q) == {"packages_left": 2, "tier": "free"}


def test_pass_packages_come_from_the_pass_not_the_free_monthly_count():
    m = _meter()
    for _ in range(3):
        m.start_package("u", P)                                      # free 3 used this month
    m.grant_pass("u", "pass30")
    assert m.start_package("u", P)["packages_left"] == 59
    assert m.store.get_packages_used("u", P) == 3                    # the free counter did not move


def test_pass_packages_run_out():
    m = _meter()
    m.grant_pass("u", "pass30")
    m.store.add_pass_balance("u", 0, -59)
    m.start_package("u", P)
    with pytest.raises(QuotaExceeded) as e:
        m.start_package("u", P)
    assert e.value.reason == "package_limit"


# -- llm token cap (a monthly safety net) -----------------------------------------------------
def test_token_cap_is_a_monthly_safety_net_per_tier():
    m = _meter()
    cap = PLANS["free"].llm_token_cap
    assert m.can_use_llm("u", P, est_tokens=cap) is True
    assert m.can_use_llm("u", P, est_tokens=cap + 1) is False
    m.record_llm("u", P, cap)
    with pytest.raises(QuotaExceeded) as e:
        m.require_llm("u", P, est_tokens=1)
    assert e.value.reason == "token_cap"
    m.grant_pass("u", "pass30")                                      # a pass has a much higher cap
    assert m.can_use_llm("u", P, est_tokens=1_000_000) is True
    assert PLANS["pass30"].llm_token_cap > 150 * 35_000              # far above honest use


def test_llm_tokens_are_counted_per_period():
    m = _meter()
    m.record_llm("u", P, 40_000)
    assert m.record_llm("u", P, 10_000)["used"] == 50_000
    assert m.record_llm("u", Q, 1_000)["used"] == 1_000


def test_set_plan_free_ends_a_pass():
    m = _meter()
    m.set_plan("u", "pass90")
    assert m.tier_for("u") == "pass90"
    m.set_plan("u", "free")
    assert m.tier_for("u") == "free" and m.avatar_seconds_left("u", P) == 0


# -- what is sold, and the free recorded practice interview (owner decision 2026-11-25) -----------
def test_only_the_monthly_plans_are_sold_unless_the_switch_is_on():
    from backend.metering import sells_passes, sells_quarterly, sold_plans
    assert sold_plans({}) == ("student_monthly", "standard_monthly")
    assert sold_plans({"SELL_QUARTERLY": "0"}) == ("student_monthly", "standard_monthly")
    assert sold_plans({"SELL_QUARTERLY": "1"}) == (
        "student_monthly", "student_quarterly", "standard_monthly", "standard_quarterly")
    assert sells_quarterly({}) is False and sells_passes({}) is False
    assert sells_passes({"SELL_PASSES": "1"}) is True
    # Each sold plan: 3 live interviews of 20 minutes a period. Student includes 40 tailored
    # applications a month, Standard 60 (owner decision 2026-11-25).
    for name, price, packages in (("student_monthly", "$29", 40), ("standard_monthly", "$49", 60)):
        p = PLANS[name]
        assert (p.price_label, p.packages, p.interviews, p.months) == (price, packages, 3, 1)
    # The unsold every-3-months plans keep the same proportion.
    assert (PLANS["student_quarterly"].packages, PLANS["standard_quarterly"].packages) == (100, 150)
    assert INTERVIEW_SECONDS == 20 * 60


def test_an_account_already_on_a_quarterly_plan_still_reads_correctly():
    m = _meter()
    m.grant_pass("u", "student_quarterly")
    st = m.status("u", P)
    assert st["tier"] == "student_quarterly" and st["interviews_left"] == 9 and st["packages_left"] == 100
    assert st["recorded_left"] == 20


def test_free_gets_one_scored_recorded_interview_a_month_and_it_resets():
    m = _meter()
    assert PLANS["free"].recorded_interviews == 1
    assert all(p.recorded_interviews == 20 for p in PLANS.values() if p.tier)       # 2026-12-10
    assert all(p.recorded_interviews is None for p in PLANS.values() if p.is_pass and not p.tier)
    assert m.recorded_left("u", P) == 1 and m.status("u", P)["recorded_left"] == 1
    assert m.start_recorded("u", P) == {"recorded_left": 0, "tier": "free"}
    with pytest.raises(QuotaExceeded) as e:
        m.start_recorded("u", P)
    assert e.value.reason == "recorded_limit"
    assert m.packages_left("u", P) == 3                    # a separate count from the free resumes
    assert m.recorded_left("u", "2099-01") == 1            # a new calendar month: back to 1
    assert m.start_recorded("u", "2099-01")["recorded_left"] == 0


def test_renewing_plans_have_20_recorded_interviews_a_month_and_the_old_passes_are_unlimited():
    m = _meter()
    m.grant_pass("u", "standard_monthly")
    for left in range(19, -1, -1):
        assert m.start_recorded("u", P) == {"recorded_left": left, "tier": "standard_monthly"}
    with pytest.raises(QuotaExceeded) as e:
        m.start_recorded("u", P)
    assert e.value.reason == "recorded_limit" and "free" not in str(e.value)
    assert m.recorded_left("u", "2099-01") == 20           # a new calendar month: back to 20
    m.grant_pass("v", "pass30")
    for _ in range(5):
        assert m.start_recorded("v", P) == {"recorded_left": None, "tier": "pass30"}
    assert m.store.get_recorded_used("v", P) == 0


def test_the_sqlite_store_counts_recorded_interviews_and_upgrades_an_old_db(tmp_path):
    import sqlite3
    from backend.store_sqlite import SqliteUsageStore
    db = tmp_path / "old.db"
    c = sqlite3.connect(db)                                 # a database from before this column
    c.execute("CREATE TABLE usage (user TEXT NOT NULL, period TEXT NOT NULL, avatar_used INTEGER NOT NULL "
              "DEFAULT 0, llm_tokens INTEGER NOT NULL DEFAULT 0, packages INTEGER NOT NULL DEFAULT 0, "
              "PRIMARY KEY (user, period))")
    c.execute("INSERT INTO usage(user, period, packages) VALUES('u', '2026-11', 2)")
    c.commit(); c.close()
    s = SqliteUsageStore(str(db))
    assert s.get_packages_used("u", "2026-11") == 2 and s.get_recorded_used("u", "2026-11") == 0
    s.add_recorded_used("u", "2026-11", 1)
    assert s.get_recorded_used("u", "2026-11") == 1 and s.get_recorded_used("u", "2026-12") == 0
