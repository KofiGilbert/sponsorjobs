"""Autofill round 3 (2026-12-24, the eyes builder's live runs on real jobs): a tick step never
presses a box that already holds its answer, and after Autofill the recovery ladder never reloads
the filled page (Mirantis on SmartRecruiters); "United States" never picks the Virgin Islands for a
phone code (PayPal on Eightfold); a filled box with only a stale "required" line is never listed as
the person's. tests/js/test_autofill_round3.js."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def test_autofill_round3_js():
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_autofill_round3.js")],
                         capture_output=True, text=True, timeout=240)
    if out.returncode != 0 and "playwright not found" in out.stderr:
        pytest.skip("needs playwright")
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


def test_phone_code_from_the_profiles_country():
    from autoapply.fields import FormField
    from autoapply.planner import KnownContext, plan_known, phone_code_answer
    a = {"first_name": "Kofi", "last_name": "Gilbert", "city": "Chicago", "state": "IL"}
    opts = ["U. S. Virgin Islands (+1)", "United States Minor Outlying Islands (+1)", "United States of America (+1)", "Uganda (+256)"]
    assert phone_code_answer("Country Phone Code", opts, a) == "United States of America (+1)"
    assert phone_code_answer("Country Phone Code", [], a) == "United States"
    assert phone_code_answer("Phone country code*", opts, {"country": "United Kingdom"}) is None   # not on the list
    for not_code in ("Area code", "Postal Code", "Country", "Phone", "Promo code"):
        assert phone_code_answer(not_code, opts, a) is None, not_code
    ctx = KnownContext(library=None, company="PayPal", applicant=a)
    res = plan_known([FormField("pc", "Country Phone Code", "select", opts, True)], ctx)
    assert {x.ref: x.value for x in res.actions} == {"pc": "United States of America (+1)"}
    # an optional code box is left as the site set it (Mirantis: its own US +1 already showed)
    res = plan_known([FormField("pc", "Country code", "select", opts, False)], ctx)
    assert not res.actions
