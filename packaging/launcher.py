"""Entry point for the packaged SponsorJobs.exe.

Separate from `python -m ui.app` because a frozen app has to solve two things the dev run
never does:

1. WHERE ITS FILES LIVE. PyInstaller unpacks bundled data next to the exe (sys._MEIPASS),
   which is NOT the current working directory, and code that reads `config/...` relatively
   would look in whatever folder the person happened to launch from. We pin it here, once.

2. WHERE THE PERSON'S DATA LIVES. It must NOT be next to the exe: that folder sits under
   Program Files (not user-writable), and an uninstall or update would take their profile,
   their CVs and their API key with it. %LOCALAPPDATA%\\SponsorJobs survives both.

Errors get a message box rather than a traceback into a console nobody can see, because
console=False means a crash would otherwise be a silently vanishing app.
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

# The product was "Tailor" until 2026-10; dev installs from before the rename keep their data
# under the old folder name, so the first launch of SponsorJobs adopts it (see _user_data_dir).
DATA_DIR_NAME = "SponsorJobs"
LEGACY_DATA_DIR_NAME = "Tailor"


def _bundle_dir() -> Path:
    """Where our bundled files actually are (exe-adjacent when frozen, repo when not)."""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return Path(__file__).resolve().parent.parent


def _data_base() -> Path:
    """The per-user application-data root for this platform."""
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")


def _migrate_legacy_data_dir(base: Path) -> bool:
    """One-time rename of the pre-rename data folder (``Tailor``) to ``SponsorJobs``.

    Only when the new folder does not exist yet and the old one is a real directory: a
    person who has already run SponsorJobs keeps what they have, and we never merge two
    profiles or follow a symlink. A rename on the same filesystem is atomic; if the OS
    refuses (locked file, cross-device), fall back to a move, and if that fails too, leave
    the old folder untouched and start fresh rather than crash before the window opens.
    Returns True when a migration happened.
    """
    old = base / LEGACY_DATA_DIR_NAME
    new = base / DATA_DIR_NAME
    if new.exists() or not old.is_dir() or old.is_symlink():
        return False
    try:
        old.rename(new)
        return True
    except OSError:
        pass
    try:
        shutil.move(str(old), str(new))
        return True
    except (OSError, shutil.Error):
        return False


def _user_data_dir(base: Path | None = None) -> Path:
    """The person's own data: their profile, CVs, and API key.

    Kept out of the install folder on purpose. Under Program Files it would not be
    writable, and uninstalling or updating the app would delete everything they own.
    """
    base = base if base is not None else _data_base()
    _migrate_legacy_data_dir(base)
    d = base / DATA_DIR_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def _die(title: str, message: str) -> None:
    """Say what went wrong. With console=False a traceback goes nowhere."""
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, message, title, 0x10)
    except Exception:
        print(f"{title}: {message}", file=sys.stderr)
    sys.exit(1)


def _engine_env(data: Path, env=None) -> None:
    """The packaged engine's settings, each only when not already set (a person or a test can
    still override any of them):

    * the person's writable data dir and their credentials file.

    (The old RESUME_AGENT_PALACE_INDEX switch is gone: MemPalace was removed and the chat diary,
    intake/diary.py, has no index to turn off. A leftover value in the environment does nothing.)
    """
    env = os.environ if env is None else env
    env.setdefault("RESUME_AGENT_DATA_DIR", str(data))
    env.setdefault("RESUME_AGENT_CRED_FILE", str(data / "credentials.env"))


def _pin_ca_bundle(env=None) -> None:
    """Point Python's own HTTPS (urllib, ssl) at the bundled certifi CA list. A frozen engine has
    no CA store of its own on macOS: every urllib HTTPS call failed with CERTIFICATE_VERIFY_FAILED
    (2026-12-09: the job list, preview and search never downloaded in rc19, while `requests`,
    which carries certifi, worked). Respects a person's own SSL_CERT_FILE."""
    env = os.environ if env is None else env
    if env.get("SSL_CERT_FILE"):
        return
    try:
        import certifi
        path = certifi.where()
    except Exception:                              # noqa: BLE001 - leave the default
        return
    if path and os.path.exists(path):
        env["SSL_CERT_FILE"] = path


def _https_selftest() -> int:
    """`SponsorJobs --selftest-https`: the release build runs the FROZEN engine with this and fails
    when Python's own HTTPS cannot verify a certificate (the rc19 job list bug). 0 = verified."""
    import ssl
    import urllib.error
    import urllib.request
    try:
        urllib.request.urlopen("https://api.sponsorjobs.ai/health", timeout=20).close()
    except urllib.error.HTTPError:
        return 0                                   # an HTTP answer means TLS verified
    except ssl.SSLError as exc:
        print(f"selftest-https: certificate check failed: {exc}", flush=True)
        return 1
    except urllib.error.URLError as exc:
        print(f"selftest-https: {exc.reason}", flush=True)
        return 1 if isinstance(exc.reason, ssl.SSLError) else 2
    print("selftest-https: ok", flush=True)
    return 0


# Our own packages in the bundle, each of whose modules --selftest-imports loads.
OWN_PACKAGES = ("agent", "applicant", "autoapply", "drafting", "intake", "interview", "llm", "orb",
                "sourcing", "submit", "tailoring", "ui")


def _imports_selftest() -> int:
    """`SponsorJobs --selftest-imports`: the release build runs the FROZEN engine with this and fails
    when any of our own modules cannot load there. PyInstaller only packs what it can see imported:
    v0.1.11 and v0.1.12 shipped without html.parser, so every message to Maud failed, while the
    tests (a full Python) passed. 0 = every module loaded."""
    import importlib
    import pkgutil
    import tempfile
    bundle = _bundle_dir()
    os.chdir(bundle)
    sys.path.insert(0, str(bundle))
    # A throwaway data dir: the build must never read or write a person's data.
    tmp = Path(tempfile.mkdtemp(prefix="sj-imports-"))
    os.environ["RESUME_AGENT_DATA_DIR"] = str(tmp)
    os.environ["RESUME_AGENT_CRED_FILE"] = str(tmp / "credentials.env")
    failed, done = [], set()
    try:
        for top in OWN_PACKAGES:
            names = [top]
            try:
                path = getattr(importlib.import_module(top), "__path__", None)
                names += [m.name for m in pkgutil.walk_packages(path or [], top + ".")
                          if not m.name.endswith("__main__")]
            except Exception:                      # noqa: BLE001 - said below, by name
                pass
            for name in names:
                try:
                    importlib.import_module(name)
                    done.add(name)
                except Exception as exc:           # noqa: BLE001 - any failure is the finding
                    failed.append(f"{name}: {type(exc).__name__}: {exc}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"selftest-imports: {len(done)} modules loaded", flush=True)
    for line in failed:
        print("selftest-imports: FAILED " + line, flush=True)
    # the module the chat broke on must be among them, so an empty walk can never pass
    return 1 if failed or "sourcing.posting_read" not in done else 0


def _prerender_previews(args) -> int:
    """`SponsorJobs --prerender-previews [--check]`: the release build runs the FROZEN engine with
    this after the bundled LaTeX is in place, so every template's preview ships inside the app and
    a new account never sees blank template cards (2026-12-18). It writes into the bundle's own
    dist-data/template-previews, named by the installed engine's own cache key. `--check` renders
    nothing and fails when any template has no shipped preview. 0 = every template is there."""
    import tempfile
    bundle = _bundle_dir()
    os.chdir(bundle)
    sys.path.insert(0, str(bundle))
    # A throwaway data dir: the build must never read or write a person's data.
    tmp = Path(tempfile.mkdtemp(prefix="sj-prerender-"))
    os.environ["RESUME_AGENT_DATA_DIR"] = str(tmp)
    os.environ["RESUME_AGENT_CRED_FILE"] = str(tmp / "credentials.env")
    try:
        from ui.app import _shipped_previews, prerender_template_previews
        failed = prerender_template_previews(check="--check" in args)
        out = _shipped_previews()
        done = len(list(out.glob("preview-*.pdf"))) if out.is_dir() else 0
        print(f"prerender-previews: {done} previews in {out}", flush=True)
        if failed:
            print("prerender-previews: missing " + ", ".join(failed), flush=True)
        return 1 if failed else 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    _pin_ca_bundle()
    # (2026-12-17) A file attached in Maud's chat is read by the app running itself as a child
    # process with this flag (intake/doc_safety.py worker_cmd): text only, capped, and a crash or
    # a hang there never takes the app with it. Nothing else of the app starts in that process.
    if len(sys.argv) >= 2 and sys.argv[1] == "--parse-doc":
        from intake.doc_worker import main as parse_doc
        sys.exit(parse_doc(sys.argv[2:]))
    if "--selftest-https" in sys.argv[1:]:
        sys.exit(_https_selftest())
    if "--selftest-imports" in sys.argv[1:]:
        sys.exit(_imports_selftest())
    if len(sys.argv) >= 2 and sys.argv[1] == "--prerender-previews":
        sys.exit(_prerender_previews(sys.argv[2:]))
    bundle = _bundle_dir()
    data = _user_data_dir()
    # Run from the bundle so every relative `config/...` read resolves, and point the app's
    # own env vars at the person's writable data dir before ui.app imports and reads them.
    os.chdir(bundle)
    sys.path.insert(0, str(bundle))
    _engine_env(data)

    try:
        from ui.app import main as run
    except Exception as exc:                       # noqa: BLE001 - last line of defence
        _die("SponsorJobs could not start", f"{exc}\n\nBundle: {bundle}")
        return
    try:
        run()
    except Exception as exc:                       # noqa: BLE001
        _die("SponsorJobs stopped unexpectedly", str(exc))


if __name__ == "__main__":
    main()
