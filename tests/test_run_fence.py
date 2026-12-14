"""An apply run's navigation fence (submit/policy.py, GET /api/autoapply/agent/allowed-hosts, used by
Autofill's finish too) never widens to a whole shared-hosting domain or a registry suffix, and the
shell keeps the same shared-hosting list (shell-electron/agent.js)."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from submit import policy

ROOT = Path(__file__).resolve().parent.parent


def test_the_fence_never_widens_to_a_shared_domain_or_a_registry_suffix():
    hosts = policy.run_allowed_hosts("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1")
    assert "eeho.fa.us2.oraclecloud.com" in hosts and "oraclecloud.com" not in hosts
    assert "herokuapp.com" not in policy.run_allowed_hosts("https://brightwater.herokuapp.com/jobs/1")
    assert policy.registrable_domain("careers.brightwater.com.pl") == "brightwater.com.pl"
    assert "com.pl" not in policy.run_allowed_hosts("https://careers.brightwater.com.pl/job/1")
    assert "brightwater.example" in policy.run_allowed_hosts("https://careers.brightwater.example/job/1")


def test_the_shell_mirrors_the_shared_hosting_list():
    js = (ROOT / "shell-electron" / "agent.js").read_text(encoding="utf-8")
    for h in policy.SHARED_HOSTING:
        assert f'"{h}"' in js, h


def test_the_shell_under_node():
    """The shell's own domain and hiring-system checks (tests/js/test_mail_link_guard.js)."""
    if not shutil.which("node"):
        pytest.skip("needs node")
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_mail_link_guard.js")],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stdout + out.stderr
