"""What the release build pulls in is pinned and checked: the GitHub Actions by commit, the
Python packages by hash (packaging/requirements-release.lock), and the TeX Live packages by
TeX Live's own signature (packaging/install_tinytex.py runs tlmgr with --verify-repo=all).
All offline: nothing here downloads anything."""

from __future__ import annotations

import re
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
LOCK = ROOT / "packaging" / "requirements-release.lock"

sys.path.insert(0, str(ROOT / "packaging"))
import install_tinytex as tt  # noqa: E402


# --- GitHub Actions -------------------------------------------------------------------------

def _uses_lines():
    for wf in sorted(WORKFLOWS.glob("*.yml")):
        for n, line in enumerate(wf.read_text(encoding="utf-8").splitlines(), 1):
            m = re.match(r"\s*(?:-\s*)?uses:\s*(\S+)(.*)$", line)
            if m:
                yield wf.name, n, m.group(1), m.group(2)


def test_every_action_is_pinned_to_a_full_commit_with_its_version_noted():
    seen = list(_uses_lines())
    assert seen, "no actions found"
    for name, n, ref, rest in seen:
        if ref.startswith("./"):
            continue                                   # a local action is part of this repository
        assert re.fullmatch(r"[\w.-]+/[\w./-]+@[0-9a-f]{40}", ref), f"{name}:{n} {ref} is not pinned"
        assert re.search(r"#\s*v\d+(\.\d+)*", rest), f"{name}:{n} has no version comment"


def _perms(doc, job=None):
    node = doc["jobs"][job] if job else doc
    return node.get("permissions")


def test_release_writes_only_in_the_publish_job():
    doc = yaml.safe_load((WORKFLOWS / "release.yml").read_text(encoding="utf-8"))
    assert _perms(doc) == {"contents": "read"}
    assert _perms(doc, "build") is None                # inherits read-only
    assert _perms(doc, "publish") == {"contents": "write"}


def test_cla_workflow_is_read_only_outside_its_one_job():
    doc = yaml.safe_load((WORKFLOWS / "cla.yml").read_text(encoding="utf-8"))
    assert _perms(doc) == {"contents": "read"}
    assert set(_perms(doc, "cla")) == {"actions", "contents", "pull-requests", "statuses"}


def test_no_workflow_grants_write_all():
    for wf in WORKFLOWS.glob("*.yml"):
        assert "write-all" not in wf.read_text(encoding="utf-8"), wf.name


# --- Python packages ------------------------------------------------------------------------

def _lock_entries():
    """{name: version} for every requirement in the lock, and the hashes each one carries."""
    text = LOCK.read_text(encoding="utf-8")
    entries = {}
    for block in re.split(r"\n(?=[A-Za-z0-9])", text):
        m = re.match(r"([A-Za-z0-9_.-]+)==(\S+)", block)
        if m:
            entries[m.group(1).lower().replace("_", "-")] = (m.group(2),
                                                             re.findall(r"--hash=sha256:[0-9a-f]{64}", block))
    return entries


def _name(req: str) -> str:
    return re.match(r"[A-Za-z0-9_.-]+", req).group(0).lower().replace("_", "-")


def test_every_locked_package_has_an_exact_version_and_a_hash():
    entries = _lock_entries()
    assert len(entries) > 20
    for name, (version, hashes) in entries.items():
        assert re.match(r"\d", version), name
        assert hashes, f"{name} has no hash"


def test_the_lock_covers_everything_the_release_installs():
    """Adding a dependency to pyproject.toml without re-running the lock command fails here."""
    py = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    wanted = list(py["dependencies"]) + py["optional-dependencies"]["llm"] \
        + py["optional-dependencies"]["interview"]
    tools = [line.split("#", 1)[0].strip()
             for line in (ROOT / "packaging" / "release-tools.in").read_text().splitlines()]
    wanted += [t for t in tools if t]
    entries = _lock_entries()
    missing = sorted({_name(r) for r in wanted} - set(entries))
    assert not missing, f"not in {LOCK.name}: {missing}; re-run the command at its top"


@pytest.mark.parametrize("wf", ["release.yml", "latex-bundle.yml"])
def test_builds_install_from_the_lock_with_hashes_and_wheels_only(wf):
    doc = yaml.safe_load((WORKFLOWS / wf).read_text(encoding="utf-8"))
    runs = [s.get("run", "") for job in doc["jobs"].values() for s in job["steps"]]
    pip = [line.strip() for r in runs for line in r.splitlines() if "pip install" in line]
    assert pip, wf
    lock_line = [p for p in pip if "requirements-release.lock" in p]
    assert lock_line and "--require-hashes" in lock_line[0] and "--only-binary :all:" in lock_line[0]
    for p in pip:
        if p is lock_line[0]:
            continue
        # The app itself: no dependency resolution and no isolated build, so nothing unpinned.
        assert "--no-deps" in p and "--no-build-isolation" in p, p


# --- TeX Live -------------------------------------------------------------------------------

def _root(tmp_path, keyring=True, shipped=False):
    root = tmp_path / "tinytex"
    (root / "bin" / "universal-darwin").mkdir(parents=True)
    (root / "bin" / "universal-darwin" / "tlmgr").write_text("")
    if keyring:
        (root / "tlpkg" / "gpg").mkdir(parents=True)
        (root / "tlpkg" / "gpg" / "pubring.gpg").write_bytes(b"k")
    if shipped:
        (root / "tlpkg" / "installer" / "gpg").mkdir(parents=True)
        (root / "tlpkg" / "installer" / "gpg" / "gpg.exe").write_bytes(b"g")
    return root


def test_every_tlmgr_run_checks_signatures(tmp_path):
    root = _root(tmp_path)
    cmd = tt.tlmgr_cmd(tt.bin_dir(root), "https://example.org/tlnet", "install", "geometry")
    assert "--verify-repo=all" in cmd
    assert cmd.index("--verify-repo=all") < cmd.index("install")      # a global option


def test_install_stops_without_gnupg(tmp_path):
    root = _root(tmp_path)
    with pytest.raises(SystemExit, match="GnuPG"):
        tt.find_gpg(root, env={}, which=lambda n: None, works=lambda p: True)


def test_install_stops_without_the_keyring(tmp_path):
    root = _root(tmp_path, keyring=False)
    gpg = tmp_path / "gpg"
    gpg.write_text("")
    with pytest.raises(SystemExit, match="keyring"):
        tt.find_gpg(root, env={"TL_GNUPG": str(gpg)}, works=lambda p: True)


def test_a_gpg_that_does_not_run_is_not_used(tmp_path):
    root = _root(tmp_path)
    gpg = tmp_path / "gpg"
    gpg.write_text("")
    with pytest.raises(SystemExit):
        tt.find_gpg(root, env={}, which=lambda n: str(gpg) if n == "gpg" else None,
                    works=lambda p: False)


def test_gpg_on_path_is_used_and_named_to_tlmgr(tmp_path):
    root = _root(tmp_path)
    gpg = tmp_path / "gpg"
    gpg.write_text("")
    which = lambda n: str(gpg) if n == "gpg" else None   # noqa: E731
    env = tt.tlmgr_env(root, base={"PATH": "x"}, windows=False, which=which, works=lambda p: True)
    assert env["TL_GNUPG"] == str(gpg) and env["PATH"] == "x"


def test_windows_runner_gpg_comes_from_git(tmp_path):
    git_root = tmp_path / "Git"
    (git_root / "cmd").mkdir(parents=True)
    (git_root / "cmd" / "git.exe").write_text("")
    (git_root / "usr" / "bin").mkdir(parents=True)
    (git_root / "usr" / "bin" / "gpg.exe").write_text("")
    which = lambda n: str(git_root / "cmd" / "git.exe") if n == "git" else None   # noqa: E731
    got = tt.find_gpg(_root(tmp_path), env={}, which=which, works=lambda p: True)
    assert Path(got) == (git_root / "usr" / "bin" / "gpg.exe").resolve()


def test_the_releases_own_gpg_is_left_to_tlmgr(tmp_path):
    root = _root(tmp_path, shipped=True)
    assert tt.find_gpg(root, env={}, which=lambda n: None, works=lambda p: True) is None
    env = tt.tlmgr_env(root, base={}, windows=True, which=lambda n: None, works=lambda p: True)
    assert "TL_GNUPG" not in env


def _write_tlpdb(root, names):
    (root / "tlpkg").mkdir(exist_ok=True)
    (root / "tlpkg" / "texlive.tlpdb").write_text(
        "".join(f"name {n}\nrevision 1\n\n" for n in names), encoding="utf-8")


def test_a_tlmgr_that_stops_but_exits_zero_does_not_count(tmp_path, monkeypatch):
    """tlmgr.bat can exit 0 after tlmgr quit (seen on the Windows runner when it found no GnuPG):
    the packages that are not in the database afterwards make it a failure."""
    root = _root(tmp_path)
    _write_tlpdb(root, ["latex-bin"])                       # what the release already had
    monkeypatch.setattr(tt, "tlmgr_env", lambda r: {})
    monkeypatch.setattr(tt, "REPOSITORIES", ["https://quiet.example/tlnet"])
    monkeypatch.setattr(tt, "tlmgr", lambda *a, **k: None)  # "succeeds", installs nothing
    with pytest.raises(SystemExit):
        tt.install_packages(root, ["latex-bin", "geometry"])
    assert tt.installed_packages(root) == {"latex-bin"}


def test_on_windows_tlmgr_gets_the_gpg_name_and_its_folder_on_path(tmp_path):
    root = _root(tmp_path)
    folder = tmp_path / "Git" / "usr" / "bin"
    folder.mkdir(parents=True)
    (folder / "gpg.exe").write_text("")
    which = lambda n: str(folder / "gpg.exe") if n == "gpg" else None   # noqa: E731
    env = tt.tlmgr_env(root, base={"PATH": r"C:\Windows"}, windows=True, which=which,
                       works=lambda p: True)
    assert env["TL_GNUPG"] == "gpg"
    assert env["PATH"].split(";") == [r"C:\Windows", str(folder)]


def test_a_repository_that_fails_its_check_is_skipped_and_none_left_stops(tmp_path, monkeypatch):
    root = _root(tmp_path)
    monkeypatch.setattr(tt, "tlmgr_env", lambda r: {})
    monkeypatch.setattr(tt, "REPOSITORIES", ["https://bad.example/tlnet", "https://good.example/tlnet"])
    calls = []

    def fake(bindir, repo, *args, env=None):
        calls.append((repo, args[0]))
        if "bad" in repo:
            raise subprocess.CalledProcessError(1, "tlmgr")    # e.g. a signature that does not verify
        if args[0] == "install":
            _write_tlpdb(root, args[1:])
    monkeypatch.setattr(tt, "tlmgr", fake)
    assert tt.install_packages(root, ["geometry"]) == "https://good.example/tlnet"
    assert ("https://good.example/tlnet", "install") in calls

    monkeypatch.setattr(tt, "REPOSITORIES", ["https://bad.example/tlnet"])
    with pytest.raises(SystemExit):
        tt.install_packages(root, ["geometry"])


def test_the_release_download_is_refused_on_a_hash_mismatch(tmp_path, monkeypatch):
    key = "darwin"
    name, _want = tt.PINS[key]
    (tmp_path / name).write_bytes(b"not the pinned release")

    class Resp:
        def __init__(self):
            self.done = False

        def read(self, n=-1):
            if self.done:
                return b""
            self.done = True
            return b"still not the pinned release"

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False
    monkeypatch.setattr(tt.urllib.request, "urlopen", lambda *a, **k: Resp())
    with pytest.raises(SystemExit, match="SHA-256 mismatch"):
        tt.download(key, tmp_path)
