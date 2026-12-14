"""This computer's device id for the broker (the free trial: one trial per computer, 2026-12-08).

Every broker request carries ``X-SJ-Device: <64 hex>``, the sha256 of this machine's own id plus a
constant app salt. The raw machine id is read once, hashed at once, and never sent, logged or
stored; only the hash leaves. Where the id comes from:

  * macOS: ``ioreg -rd1 -c IOPlatformExpertDevice``, the IOPlatformUUID line;
  * Windows: the registry value HKLM\\SOFTWARE\\Microsoft\\Cryptography\\MachineGuid;
  * Linux: /etc/machine-id (or /var/lib/dbus/machine-id).

When none can be read (a locked-down machine, a sandbox), the network card's address stands in,
hashed the same way, so the header is always a 64 hex string.
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
import threading
import uuid

DEVICE_HEADER = "X-SJ-Device"
APP_SALT = "sponsorjobs-device-v1:7c1f3e0a"   # constant: the same machine always gives the same hash

_LOCK = threading.Lock()
_CACHED: str | None = None


def _mac_id() -> str:
    out = subprocess.run(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], capture_output=True,
                         text=True, timeout=5).stdout
    m = re.search(r'"IOPlatformUUID"\s*=\s*"([^"]+)"', out or "")
    return m.group(1).strip() if m else ""


def _windows_id() -> str:
    import winreg  # type: ignore[import-not-found]
    flags = winreg.KEY_READ | getattr(winreg, "KEY_WOW64_64KEY", 0)
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography", 0, flags) as k:
        val, _ = winreg.QueryValueEx(k, "MachineGuid")
    return str(val or "").strip()


def _linux_id() -> str:
    for path in ("/etc/machine-id", "/var/lib/dbus/machine-id"):
        try:
            with open(path, encoding="utf-8") as fh:
                val = fh.read().strip()
            if val:
                return val
        except OSError:
            continue
    return ""


def raw_machine_id() -> str:
    """This machine's own id, or "" when it cannot be read. Never logged, never sent."""
    try:
        if sys.platform == "darwin":
            return _mac_id()
        if sys.platform.startswith("win"):
            return _windows_id()
        return _linux_id()
    except Exception:   # noqa: BLE001 - no id: the fallback below
        return ""


def hash_id(raw: str) -> str:
    """sha256(raw machine id + the app salt), 64 lowercase hex."""
    return hashlib.sha256((str(raw) + APP_SALT).encode("utf-8")).hexdigest()


def device_id() -> str:
    """The hashed device id, computed once per process. SJ_DEVICE_ID (64 hex) overrides it, for
    tests and support only."""
    global _CACHED
    if _CACHED:
        return _CACHED
    with _LOCK:
        if _CACHED:
            return _CACHED
        forced = (os.environ.get("SJ_DEVICE_ID") or "").strip().lower()
        if re.fullmatch(r"[0-9a-f]{64}", forced):
            _CACHED = forced
            return _CACHED
        raw = raw_machine_id() or f"mac:{uuid.getnode():012x}"
        _CACHED = hash_id(raw)
        return _CACHED


def device_headers() -> dict:
    """{X-SJ-Device: ...} for a broker request; {} if hashing somehow failed."""
    try:
        return {DEVICE_HEADER: device_id()}
    except Exception:   # noqa: BLE001 - a request without the header still goes
        return {}
