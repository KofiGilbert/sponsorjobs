"""rc19 (2026-12-09): the installed app's job list never downloaded. The frozen engine's own
Python had no CA store on macOS, so every urllib HTTPS call failed CERTIFICATE_VERIFY_FAILED, and
a preview account also kept downloading the whole list the broker refuses, marking it failing."""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packaging"))


def test_launcher_pins_certifi_ca_bundle():
    import certifi
    import launcher
    env: dict = {}
    launcher._pin_ca_bundle(env)
    assert env["SSL_CERT_FILE"] == certifi.where()
    assert os.path.exists(env["SSL_CERT_FILE"])


def test_launcher_keeps_a_persons_own_ca_file():
    import launcher
    env = {"SSL_CERT_FILE": "/etc/my-corp-ca.pem"}
    launcher._pin_ca_bundle(env)
    assert env["SSL_CERT_FILE"] == "/etc/my-corp-ca.pem"


def test_main_pins_before_anything_else_and_has_selftest():
    src = (ROOT / "packaging" / "launcher.py").read_text(encoding="utf-8")
    body = src.split("def main() -> None:", 1)[1]
    assert body.lstrip().startswith("_pin_ca_bundle()")
    assert "--selftest-https" in body


def test_release_runs_the_https_selftest_on_the_frozen_engine():
    wf = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    build = wf.index("pyinstaller packaging/tailor.spec")
    check = wf.index("--selftest-https")
    assert check > build and check < wf.index("npx electron-builder")


def test_preview_account_never_downloads_the_whole_list(tmp_path):
    from sourcing.feedclient import StaticFeed
    calls: list[str] = []

    def fetch(url, headers):
        calls.append(url)
        raise AssertionError("no download for a preview account")

    sf = StaticFeed("https://b.example/v1/feed", tmp_path / "fc", fetch=fetch)
    assert sf.due() is True
    sf.set_preview(True)
    assert sf.due() is False
    assert sf.start_refresh() is False or not calls
    sf.set_preview(False)
    assert sf.due() is True
