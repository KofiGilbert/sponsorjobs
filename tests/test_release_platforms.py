"""The installers release.yml builds: macOS Apple Silicon, macOS Intel, Windows x64 and Linux x64.

PyInstaller builds the engine only for the machine it runs on, so each Mac dmg must be built on a
runner of its own architecture and electron-builder must be told that same architecture (the dmg
target in package.json leaves it open: an arch listed there would be built on EVERY Mac runner,
wrapping one architecture's engine in the other's app). The existing download names must not
change, and a dry run must never reach the publish job. All offline."""

from __future__ import annotations

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
RELEASE = yaml.safe_load((ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))
LATEX = yaml.safe_load((ROOT / ".github" / "workflows" / "latex-bundle.yml").read_text(encoding="utf-8"))
BUILD = json.loads((ROOT / "shell-electron" / "package.json").read_text(encoding="utf-8"))["build"]


def _matrix(doc, job):
    return {e["label"]: e for e in doc["jobs"][job]["strategy"]["matrix"]["include"]}


def test_every_shipped_platform_is_built():
    m = _matrix(RELEASE, "build")
    assert set(m) == {"windows-x64", "macos-arm64", "macos-x64", "linux-x64"}
    assert m["macos-arm64"]["os"] == "macos-latest" and m["macos-arm64"]["eb_args"] == "--mac --arm64"
    assert m["macos-x64"]["os"] == "macos-15-intel" and m["macos-x64"]["eb_args"] == "--mac --x64"
    assert m["linux-x64"]["os"].startswith("ubuntu-") and m["linux-x64"]["eb_args"] == "--linux --x64"
    assert "*.AppImage" in m["linux-x64"]["asset_glob"] and "*.deb" in m["linux-x64"]["asset_glob"]


def test_the_bundled_latex_is_checked_on_the_same_runners():
    rel = {k: v["os"] for k, v in _matrix(RELEASE, "build").items()}
    lat = {k: v["os"] for k, v in _matrix(LATEX, "check").items()}
    assert lat == rel


def test_the_dmg_arch_comes_from_the_runner_not_the_config():
    for t in BUILD["mac"]["target"]:
        assert isinstance(t, str) or "arch" not in t, "a fixed dmg arch builds on every Mac runner"


def test_download_names_stay_the_same():
    assert BUILD["nsis"]["artifactName"] == "SponsorJobs-Setup-${version}.${ext}"
    assert BUILD["dmg"]["artifactName"] == "SponsorJobs-${version}-${arch}.${ext}"
    assert BUILD["appImage"]["artifactName"] == "SponsorJobs-${version}-${arch}.${ext}"
    assert BUILD["deb"]["artifactName"] == "SponsorJobs-${version}-${arch}.${ext}"


def test_linux_build_config():
    linux = BUILD["linux"]
    assert set(linux["target"]) == {"AppImage", "deb"}
    assert linux["category"] == "Office"
    assert linux["desktop"]["entry"]["Name"] == "SponsorJobs"
    assert linux["maintainer"]                         # the .deb refuses to build without one
    assert (ROOT / "shell-electron" / linux["icon"]).is_file()


def test_a_dry_run_publishes_nothing():
    on = RELEASE.get("on") or RELEASE.get(True)        # PyYAML reads the bare key `on` as True
    inputs = on["workflow_dispatch"]["inputs"]
    assert inputs["dry_run"]["type"] == "boolean" and inputs["dry_run"]["default"] is False
    assert inputs["tag"]["required"] is False
    publish = RELEASE["jobs"]["publish"]
    assert publish["if"].replace(" ", "") == "${{!inputs.dry_run}}"
    # Only the publish job may write; the build job never can.
    assert RELEASE["jobs"]["build"].get("permissions") is None
    files = next(s for s in publish["steps"] if "softprops/action-gh-release" in s.get("uses", ""))["with"]["files"]
    for pat in ("assets/*.exe", "assets/*.dmg", "assets/*.AppImage", "assets/*.deb"):
        assert pat in files


def test_a_real_release_must_name_its_tag():
    steps = RELEASE["jobs"]["build"]["steps"]
    guard = steps[0]
    assert "dry_run=true" in guard["run"] and "exit 1" in guard["run"]


def test_the_engine_is_started_headless_and_the_linux_app_is_opened():
    runs = "\n".join(s.get("run", "") for s in RELEASE["jobs"]["build"]["steps"])
    assert "/api/health" in runs and "/api/session/proof" in runs
    assert "xvfb-run" in runs and "apt-get install -y -qq ./shell-electron/release/*.deb" in runs
