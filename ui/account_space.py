"""One private folder per account on this computer.

(2026-12-25) Where each account's data lives:

    <data root>/
        account.json              which folder is open, and this computer's own notes (State)
        accounts/<random key>/    everything of ONE account: its databases, files, preferences,
                                  its App Lock and its credentials.env
        feed_cache, sponsors.db   the few public, shared files (SHARED)

* **Private by default.** ui/app.py's ``_DATA`` IS the open account's folder, so anything new the
  app saves belongs to that account without anyone having to remember it. Only the names in SHARED
  live in the root, and tests/test_two_accounts.py fails when another name shows up there.
* **A folder belongs to one person.** ``owner.json`` holds the account id and a hash of its email.
  A folder with no owner (a first run, or right after Sign out) is claimed by the first account
  that signs in; an owned folder is never opened for anybody else.
* **Changing account restarts the app** (RESTART_CODE), so nothing the previous person had in
  memory, here or in the desktop shell, survives. The shell keeps its own per-account profile
  (cookies, page storage, saved job site sign-ins, logs) under the same key
  (shell-electron/account_space.js), read from the same account.json.
* **Erasing is deleting the folder**, so nothing can be forgotten by a list.

The keys are random: a folder's name says nothing about whose it is.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import threading
from functools import wraps
from pathlib import Path

from ui.secure_files import write_private

# What stays in the data root for every account: the public job list, employers' logos, the speech
# model (interview/transcribe.py) and the public sponsor records. Nothing here says
# anything about a person. Everything else is private.
SHARED = ("feed_cache", "feed_slice", "logo_cache", "models")
SHARED_PREFIXES = ("sponsors.db",)                 # the file with its -wal and -shm
STATE_NAME = "account.json"
ACCOUNTS = "accounts"
OWNER = "owner.json"
CRED = "credentials.env"
# The engine ends with this code when the account changes; the shell then restarts the whole app.
RESTART_CODE = 75
_KEY_RE = re.compile(r"[0-9a-f]{24}")
# Carried over when a person erases everything but stays signed in: their sign-in and keys, the
# App Lock that guards them, and the browser extension's pairing.
_KEEP_ON_ERASE = (CRED, "lock.json", "lock_attempts.json", "extension_key")


# A checkout's own AI keys, from config/credentials.env: every test account there may use them.
_DEV_KEYS = ("AI_PROVIDER", "ANTHROPIC_API_KEY", "OPENAI_API_KEY")


def email_hash(email) -> str:
    e = str(email or "").strip().lower()
    return hashlib.sha256(("sj-owner:" + e).encode("utf-8")).hexdigest() if e else ""


def is_shared(name: str) -> bool:
    return name in SHARED or name.startswith(SHARED_PREFIXES)


def valid_key(key) -> bool:
    return isinstance(key, str) and bool(_KEY_RE.fullmatch(key))


def _read(path: Path) -> dict:
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _one_at_a_time(fn):
    """Reading who owns a folder and writing the answer is one step, however many sign-ins arrive."""
    @wraps(fn)
    def run(self, *a, **k):
        with self._lock:
            return fn(self, *a, **k)
    return run


class Space:
    """The open account's folder, and the moves between accounts."""

    def __init__(self, root, state_file=None, cred_file=None):
        self.root = Path(root).resolve()
        # where this install kept its credentials before (the installed app: in the root itself; a
        # checkout: config/credentials.env, which also holds the developer's own AI key)
        self.old_cred = Path(cred_file).resolve() if cred_file else self.root / CRED
        self.state_file = Path(state_file).resolve() if state_file else self.root / STATE_NAME
        self.key = ""
        self._lock = threading.RLock()

    # -- where things are ------------------------------------------------------------------- #
    def folder(self, key: str | None = None) -> Path:
        key = self.key if key is None else key
        if not valid_key(key):
            raise ValueError("not an account folder")
        return self.root / ACCOUNTS / key

    @property
    def cred_file(self) -> Path:
        return self.folder() / CRED

    # -- the state file (shared with the shell) --------------------------------------------- #
    def state(self) -> dict:
        return _read(self.state_file)

    def _save_state(self, d: dict) -> None:
        write_private(self.state_file, json.dumps({"v": 1, **d}, indent=1))

    def device(self, name: str, default=""):
        """A note about this computer, not about an account (the sign-in screen's last email)."""
        return (self.state().get("device") or {}).get(name, default)

    @_one_at_a_time
    def set_device(self, name: str, value) -> None:
        d = self.state()
        dev = dict(d.get("device") or {})
        if value in (None, ""):
            dev.pop(name, None)
        else:
            dev[name] = value
        self._save_state({**d, "device": dev})

    # -- opening ---------------------------------------------------------------------------- #
    def open(self) -> "Space":
        """Find (or make) the open account's folder, delete the erased ones, and move an older
        install's single set of data into the folder it belongs to. Call once, at start."""
        d = self.state()
        key = d.get("active")
        if not valid_key(key) or self.folder(key).is_symlink():      # a folder of its own, never a link
            key = secrets.token_hex(12)
            self._save_state({**d, "active": key})
        self.key = key
        try:
            first = not any(p.name != key for p in (self.root / ACCOUNTS).iterdir())
        except OSError:
            first = True
        self._make(key)
        self._drop_erased(d)
        self._adopt_old_layout()
        if self.old_cred.parent != self.root and self.old_cred.is_file() and not self.cred_file.exists():
            # a checkout: the first folder takes the whole file, a later one only the AI keys
            text = self.old_cred.read_text(encoding="utf-8")
            if not first:
                text = "\n".join(l for l in text.splitlines() if l.split("=", 1)[0].strip() in _DEV_KEYS)
            write_private(self.cred_file, text.rstrip("\n") + "\n")
        return self

    def _make(self, key: str) -> Path:
        f = self.folder(key)
        f.mkdir(parents=True, exist_ok=True)
        for p in (f.parent, f):
            try:
                os.chmod(p, 0o700)
            except OSError:
                pass
        return f

    def _drop_erased(self, d: dict) -> None:
        for k in d.get("erased") or []:
            if valid_key(k) and k != self.key:
                shutil.rmtree(self.folder(k), ignore_errors=True)

    def _adopt_old_layout(self) -> None:
        """The layout before 2026-12-25: the person's files straight in the root. They move, once,
        into a folder owned by the last email that signed in on this computer."""
        try:
            old = [p for p in self.root.iterdir()
                   if p.name not in (ACCOUNTS, STATE_NAME) and p != self.state_file
                   and not is_shared(p.name) and not p.name.startswith(".")]
        except OSError:
            return
        if not old:
            return
        target = self.folder()
        if any(p.name != OWNER for p in target.iterdir()):
            # This folder is already in use: the old files get one of their own, opened by the
            # sign-in they belong to, and never mixed into somebody else's.
            target = self._make(secrets.token_hex(12))
        email = _cred_line(self.old_cred, "TAILOR_LAST_EMAIL")
        back = _cred_line(self.old_cred, "TAILOR_SIGNED_IN_HERE")
        for p in old:
            shutil.move(str(p), str(target / p.name))
        # With no email on record the owner is unknown: written down as such, so only the sign-in saved
        # with these files can open them (belongs_elsewhere), never a new one.
        write_private(target / OWNER, json.dumps({"id": "", "email": email_hash(email)}))
        if email:
            self.set_device("last_email", email)
        if back:
            self.set_device("signed_in_here", "1")

    # -- owners ----------------------------------------------------------------------------- #
    def owner(self, key: str | None = None) -> dict:
        d = _read(self.folder(key) / OWNER)
        i, e = d.get("id"), d.get("email")
        return {"id": i if isinstance(i, str) else "",
                "email": e if isinstance(e, str) and re.fullmatch(r"[0-9a-f]{64}", e) else ""}

    def _owns(self, key: str, account_id: str, email: str) -> bool:
        o = self.owner(key)
        return bool((account_id and o["id"] == account_id) or (email and o["email"] == email_hash(email)))

    def owned(self, key: str | None = None) -> bool:
        """Somebody's, known or not: an owner file that names nobody (an older install without an
        email, a damaged file) still means the folder is not free to take."""
        return (self.folder(key) / OWNER).exists()

    @_one_at_a_time
    def belongs_elsewhere(self, account_id: str, email: str, saved: bool = False) -> str:
        """"" when this account may use the open folder (its own, or nobody's yet: claimed here).
        Otherwise the key of the folder to open instead (its own from before, or a new one).
        ``saved``: the account was read with the sign-in kept in the open folder itself, which is
        what shows whose the folder is when its owner file does not say."""
        if not (account_id or email):
            return ""
        if self._owns(self.key, account_id, email):
            self._claim(self.key, account_id, email)
            return ""
        mine = self._find(account_id, email)
        if mine:
            return mine
        o = self.owner()
        if not self.owned() or (saved and email and not (o["id"] or o["email"])):
            self._claim(self.key, account_id, email)
            return ""
        return self.new_folder(account_id, email)

    def _find(self, account_id: str, email: str) -> str:
        gone = set(self.state().get("erased") or [])
        try:
            keys = sorted(p.name for p in (self.root / ACCOUNTS).iterdir()
                          if p.is_dir() and not p.is_symlink())
        except OSError:
            return ""
        for k in keys:
            if valid_key(k) and k != self.key and k not in gone and self._owns(k, account_id, email):
                return k
        return ""

    def _claim(self, key: str, account_id: str, email: str) -> None:
        o = self.owner(key)
        new = {"id": account_id or o["id"], "email": email_hash(email) or o["email"]}
        if new != o:
            write_private(self.folder(key) / OWNER, json.dumps(new))

    def new_folder(self, account_id: str = "", email: str = "") -> str:
        key = secrets.token_hex(12)
        self._make(key)
        if account_id or email:
            self._claim(key, account_id, email)
        return key

    # -- moving ----------------------------------------------------------------------------- #
    @_one_at_a_time
    def switch(self, key: str, erase: bool = False) -> None:
        """Make ``key`` the folder the next start opens. ``erase`` deletes the one open now (on the
        next start, once nothing has its files open). The running process keeps its old folder:
        the caller refuses every further request and restarts. A folder that never belonged to an
        account (the empty one a sign-out opens) goes too: no sign-in could ever open it again."""
        if not valid_key(key):
            raise ValueError("not an account folder")
        d = self.state()
        erased = [k for k in d.get("erased") or [] if valid_key(k) and k != key]
        if (erase or not self.owned()) and self.key != key:
            erased.append(self.key)
        self._save_state({**d, "active": key, "erased": erased[-200:]})

    @_one_at_a_time
    def erase_keep_signin(self) -> str:
        """Erase everything of the open account, staying signed in: a new empty folder with the
        same owner and sign-in; the old one is deleted on the next start. Returns the new key."""
        o = self.owner()
        key = self.new_folder()
        if o["id"] or o["email"]:
            write_private(self.folder(key) / OWNER, json.dumps(o))
        for name in _KEEP_ON_ERASE:
            src = self.folder() / name
            if src.is_file():
                write_private(self.folder(key) / name, src.read_bytes())
        self.switch(key, erase=True)
        return key


def _cred_line(path: Path, name: str) -> str:
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            k, eq, v = line.strip().partition("=")
            if eq and k.strip() == name:
                return v.strip().strip('"').strip("'")
    except OSError:
        pass
    return ""


def enabled(env=None) -> bool:
    """On for every real run. tests/conftest.py turns it off for the tests that hand the engine a
    data folder and look inside it; tests/test_two_accounts.py runs with it on."""
    env = os.environ if env is None else env
    return (env.get("TAILOR_ACCOUNT_SPACES") or "1").strip() != "0"
