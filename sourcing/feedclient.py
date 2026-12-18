"""The desktop app's reader for the static job feed (see sourcing/feedfile.py for the format).

No server is involved: `jobs.json.gz` is downloaded into the app's data dir AT MOST ONCE AN HOUR,
at a per-install random minute (persisted, so a fleet of installs spreads its downloads across the
hour instead of stampeding on the hour), and conditionally (ETag / If-None-Match, so an unchanged
file costs one 304). Filtering + pagination then run locally over the cached list. Job
descriptions are fetched per shard when a role is opened and cached for a day.

Every network failure degrades, never raises, as long as a cached copy exists; with no cache at
all `FeedUnavailable` tells the caller to fall back to the local crawl. A data dir with no cache
yet starts the download at once; `FeedLoading` (a FeedUnavailable) tells the caller the first
download is still running, with the bytes so far in `status()`, so the board says "downloading".

The list is NEVER downloaded inside a request (2026-10-14: on a ~60 KB/s link the ~10 MB list took
minutes, the request held the lock the whole time, a 10 s read timeout then killed it, and the
board fell back to an empty local list after 332 s). `jobs()` serves the cached copy and starts a
BACKGROUND download when one is due (one at a time); it waits at most `wait` seconds (under a
second) for it, so a fast link still gets the fresh list on the same request. The download streams
to a temp file in chunks, gives up after STALL_TIMEOUT seconds with no bytes or DOWNLOAD_CAP in
total, retries a couple of times, and lands by atomic rename; the old list keeps serving meanwhile.
Every request asks for `Accept-Encoding: gzip`: the CDN otherwise inflates the stored gzip on the
fly and sends ~18x the bytes (~180 MB) with no Content-Length. A failed download is
remembered and not retried for a short, growing back-off (5 min doubling up to the hourly slot), so
an unreachable host costs one short timeout per window instead of one per request. Flask serves
requests from several threads: refresh/load run under a per-instance lock, every file lands via a
uniquely named temp file + os.replace, and a corrupt cached list is deleted and re-downloaded
rather than failing until the next hourly slot.

PARTS (2026-10-14). The CDN ignores Range, and a flaky link that drops every 1-3 MB restarted the
~10 MB list from zero every time, so it never landed. When manifest.json lists `parts`, the list is
downloaded as ~1 MB parts instead (two at a time), each checked against its sha256 and kept under
`parts/<version>/` in the cache; a dropped connection costs only the part in flight, and the next
try (or the next attempt, or the next app start) fetches just the parts still missing. When every
part is present they are joined into jobs.json.gz and swapped in atomically, exactly as a single
download would land. A new version discards the old version's parts. A manifest with no parts (an
older feed) or none at all falls back to the single file.

STABLE PARTS (2026-10-23). The "parts" above are renamed by every rebuild, so an open app fetched
the whole ~15 MB list every 3 hours. When the manifest has a "stable" block, its parts are named by
their own content and grouped by the week a role was first seen (sourcing/feedfile.write_stable);
the client keeps them in parts/store/ after joining, fetches only the parts it lacks plus a small
file naming removed rows, joins them minus those rows, sorts by recency, and deletes the parts the
manifest no longer names.

THE SLICE (2026-10-23). With server search on (JOBS_SEARCH=server, sourcing/remotesearch.py) the app
is built with `slice_only=True` over its own cache dir and downloads ONLY the manifest's "slice"
block: roles first seen in the last 7 days, in the same stable layout, fetched, verified, cached and
reported exactly as above. The header then carries "board_count", the whole list's size. A feed
with no slice yet is read whole, as before. Rows the search API returned are remembered (a bounded
map, `remember`), so opening one resolves through `get` like a cached row.

THE LOCKED ROUTE (2026-11-25). The official app reads the feed from the broker's
`/v1/feed/<file>` (worker/src/feed.ts), which answers only installs holding a valid broker account
token, so a copycat app cannot read our crawl. `token()` (ui/app.py `_account_token`, which
registers the anonymous account on first need) is sent as `Authorization: Bearer`; a 401 asks
`on_unauthorized()` (ui/app.py `_recover_from_401`) to replace a token the broker no longer knows,
then retries once. No token to be had (offline, the network's sign-up limit) or a 401 that stays is
a failed download like any other: the cache keeps serving and the back-off applies. The header is
sent only on the request it was given to, never on a redirect to another host. Everything else
(ETag, gzip, parts, sha256 checks, resume) is unchanged.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import marshal
import shutil
import os
import sys
import random
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from urllib.parse import urlsplit

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor

from .feedfile import (FEED_VERSION, JD_DIR, JOBS_FILE, MANIFEST_FILE, PARTS_DIR, RowCompactor,
                       load_feed_file, loads_maybe_gz, read_removed, recency_key, shard_for,
                       stable_block_ok, companies_block_ok)

CHECK_EVERY = 3600          # a new list is looked for at most once an hour
RETRY_AFTER = 300           # a failed download is not retried for 5 min, doubling per failure...
RETRY_MAX = CHECK_EVERY     # ...up to the hourly slot
JD_TTL = 86400              # a cached JD shard is trusted for a day (matches its Cache-Control)
DEFAULT_TIMEOUT = 10        # a JD shard fetch (small, opened by a click) gives up after this
STALL_TIMEOUT = 30          # the list download: this long with no bytes at all = a stalled link
DOWNLOAD_CAP = 45 * 60      # ...and the whole download is abandoned after this long (the origin ignores
                            # Range, so a cut-off download restarts from zero: the cap must admit a
                            # ~10 MB list on a few KB/s, and the stall timeout catches a dead link)
DOWNLOAD_TRIES = 3          # attempts per background download before it counts as one failure
RETRY_PAUSE = 5             # seconds between those attempts (doubling)
REQUEST_WAIT = 0.8          # how long a request waits on a download it just started
CHUNK = 64 * 1024
STORE_DIR = "store"         # feed_cache/parts/store/: stable parts, kept across rebuilds
PART_WORKERS = 2            # list parts downloaded at once
PART_TRIES = 4              # tries per part within one attempt (finished parts are never refetched)
PART_PAUSE = 2              # seconds between a part's tries (doubling)
STATE_FILE = "feed_state.json"
COMPANIES_FILE = "companies.json.gz"   # the company -> website map (feedfile.write_companies)
# The parsed list, kept beside jobs.json.gz so a launch loads it in well under a second instead of
# re-reading the JSON (8.5 s for 351k rows on the owner's Mac, 2026-12-17, with the GIL held the
# whole time, so every other request of the first seconds waited too). marshal keeps shared values
# shared; zlib's checksum refuses a torn or truncated file before marshal sees it. The header names
# the exact jobs.json.gz it was made from (size + mtime) and this Python, so a new download, an
# app update or any mismatch simply falls back to the JSON, which then writes a fresh one.
SNAPSHOT_FILE = "jobs.snapshot"
_SNAP_MAGIC = b"SJFEEDSNAP1\n"
REMEMBER_MAX = 3000         # search-API rows kept for get() in slice mode
_UA = "resume-agent/1.0 (static feed client)"


class FeedUnavailable(RuntimeError):
    """No cached feed and the download failed: the caller should use the local crawl."""


class FeedLoading(FeedUnavailable):
    """No cached feed yet, and the first download is running in the background right now."""


class FeedPreviewOnly(FeedUnavailable):
    """The broker answered 403 "preview_only": this account is on the preview (no trial or plan
    yet, or a trial that ended). Not a failure to show: the board switches to its 10-job preview
    and any full list cached from before stays hidden until access comes back."""


PREVIEW_FILE = "preview.json.gz"   # the broker's small open list for preview accounts
PREVIEW_TTL = 600                  # seconds a fetched preview list is reused
PREVIEW_RETRY = 20                 # seconds after a failed preview read before the next try
TOTAL_TTL = CHECK_EVERY            # seconds the manifest's board size is reused


def _plain_body(body) -> bytes:
    """An error body as plain bytes. The app asks for gzip (_request), and the broker's edge
    compresses its JSON refusals too, so a 403 preview_only arrives gzipped: read as it came, the
    word was never found, a preview account's refused list looked like a "part gone" failure and
    the board waited on a download that could not succeed (2026-12-18)."""
    raw = bytes(body) if isinstance(body, (bytes, bytearray)) else str(body or "").encode()
    if raw[:2] == b"\x1f\x8b":
        try:
            return gzip.decompress(raw)
        except Exception:                                 # noqa: BLE001 - a broken body: as it came
            return raw
    return raw


def is_preview_refusal(body) -> bool:
    """True when a 403 body (plain or gzipped) is the broker's {"reason": "preview_only"} answer."""
    if not body:
        return False
    raw = _plain_body(body)
    try:
        data = json.loads(raw.decode("utf-8", "replace") or "{}")
    except Exception:                                     # noqa: BLE001 - not JSON: look for the word
        return b"preview_only" in raw
    return isinstance(data, dict) and (data.get("reason") == "preview_only"
                                       or data.get("error") == "preview_only")


def _is_preview_limit(exc) -> bool:
    """A 429 (raised, or its body) that is the broker's {"reason": "preview_limit"}."""
    if isinstance(exc, (bytes, bytearray)):
        body = bytes(exc)
    else:
        try:
            body = exc.read() or b""
        except Exception:                                 # noqa: BLE001 - no body: not ours
            return False
    body = _plain_body(body)
    try:
        data = json.loads(body.decode("utf-8", "replace") or "{}")
    except Exception:                                     # noqa: BLE001
        return b"preview_limit" in body
    return isinstance(data, dict) and (data.get("reason") == "preview_limit"
                                       or data.get("error") == "preview_limit")


def is_placeholder(url: str) -> bool:
    """True for the unbought-domain placeholder (`https://tailor.example/feed`): `.example` is an
    RFC 2606 reserved TLD that can never resolve, so treating it as "no feed configured" keeps a
    fresh install on the local crawl instead of waiting on a lookup that cannot succeed."""
    host = (urlsplit(url or "").hostname or "").lower()
    return not host or host == "example" or host.endswith(".example")


def _request(url: str, headers: dict) -> urllib.request.Request:
    """The request, asking for gzip (the stored bytes; loads_maybe_gz reads either form). An
    Authorization header is added UNREDIRECTED: urllib sends it on this request only, so a redirect
    can never carry the account token to another host."""
    auth = {k: v for k, v in headers.items() if k.lower() == "authorization"}
    rest = {k: v for k, v in headers.items() if k.lower() != "authorization"}
    req = urllib.request.Request(url, headers={"User-Agent": _UA, "Accept-Encoding": "gzip", **rest})
    for v in auth.values():
        req.add_unredirected_header("Authorization", v)
    return req


def _http_fetch(url: str, headers: dict, timeout: float = DEFAULT_TIMEOUT) -> tuple[int, dict, bytes]:
    """(status, response headers, body). A 304 is returned as a status, not raised."""
    req = _request(url, headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            hdrs = getattr(resp, "headers", None)
            return int(getattr(resp, "status", 200) or 200), dict(hdrs.items()) if hdrs else {}, body
    except urllib.error.HTTPError as exc:
        if exc.code == 304:
            return 304, {}, b""
        raise


def _http_download(url: str, headers: dict, dest, on_progress=None,
                   stall: float | None = None, cap: float | None = None) -> tuple[int, dict]:
    """Stream `url` into the open binary file `dest` in chunks. (status, headers); a 304 is a
    status. `stall` is the socket timeout, so a link that sends nothing for that long raises
    TimeoutError; a slow link that keeps sending never trips it. `cap` bounds the whole transfer.
    `on_progress(bytes_so_far, total_or_None)` is called after each chunk."""
    stall = STALL_TIMEOUT if stall is None else stall
    cap = DOWNLOAD_CAP if cap is None else cap
    req = _request(url, headers)
    start = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=stall) as resp:
            status = int(getattr(resp, "status", 200) or 200)
            hdrs = getattr(resp, "headers", None)
            hdrs = dict(hdrs.items()) if hdrs else {}
            total = next((v for k, v in hdrs.items() if k.lower() == "content-length"), None)
            total = int(total) if total and str(total).isdigit() else None
            got = 0
            # read1 returns whatever has arrived (up to CHUNK), so progress moves on a slow link;
            # read(CHUNK) would sit until a full 64 KB had trickled in.
            read = getattr(resp, "read1", None) or resp.read
            while True:
                chunk = read(CHUNK)
                if not chunk:
                    break
                dest.write(chunk)
                got += len(chunk)
                if on_progress:
                    on_progress(got, total)
                if time.monotonic() - start > cap:
                    raise TimeoutError(f"feed download passed {int(cap)} s")
            if total is not None and got < total:
                raise OSError(f"feed download ended early ({got} of {total} bytes)")
            return status, hdrs
    except urllib.error.HTTPError as exc:
        if exc.code == 304:
            return 304, {}
        raise


class StaticFeed:
    """One install's view of the static feed, cached under `cache_dir`.

    `fetch(url, headers) -> (status, headers, body)` and `clock() -> epoch seconds` are injectable
    so the hourly schedule, ETag handling and failure modes are unit-testable offline. With no
    `base_url` (feed not configured) nothing is ever downloaded: the reader only serves whatever
    cache it already holds."""

    def __init__(self, base_url: str, cache_dir, fetch=None, clock=time.time,
                 timeout: float = DEFAULT_TIMEOUT, download=None, wait: float | None = None,
                 tries: int | None = None, retry_pause: float | None = None,
                 parts: bool | None = None, manifest_fetch=None, legacy_parts: bool = False,
                 slice_only: bool = False, token=None, on_unauthorized=None, device=None):
        self.base_url = (base_url or "").rstrip("/")
        # `device() -> str`: the install's hashed device id (llm/device.py), sent as X-SJ-Device
        # on the locked route only, next to the token. None: no header.
        self._device = device
        # The broker said this account is on the preview (403 preview_only), or the app told us so
        # from /me/usage: the cached full list is kept on disk but never served (jobs() raises).
        self._preview_only = False
        self._preview: tuple[float, list, dict] | None = None   # (fetched_at, rows, header)
        self._preview_href: str | None = None    # the manifest's "preview": {"url"} when it lists one
        self._preview_jd: dict = {}              # source_id -> jd_text carried by the preview rows
        self.preview_failed = False               # the last preview read failed (not: read, and empty)
        self._preview_down_until = 0.0            # after a failed read, the next try waits until then
        self._total: tuple[float, int | None] | None = None      # (fetched_at, manifest count)
        # The locked route (module docstring): `token() -> str | None` makes every request carry
        # the account's bearer token; `on_unauthorized() -> bool` repairs a token the broker
        # rejected (True = worth one retry). Neither: an open feed, no header at all.
        self._token = token
        self._on_unauthorized = on_unauthorized
        self._auth_lock = threading.Lock()
        self._no_token_until = 0.0              # no token could be had: not asked again until then
        self._repair_after = 0.0                # on_unauthorized runs at most once per RETRY_AFTER
        self.cache_dir = Path(cache_dir)
        self._fetch = fetch or (lambda u, h: _http_fetch(u, h, timeout))
        # The list streams to disk. An injected `fetch` (tests) serves the list too, as one body.
        if download is not None:
            self._stream = download
        elif fetch is not None:
            self._stream = self._stream_via_fetch
        else:
            self._stream = _http_download
        # Defaults are read from the module at construction (so a test can monkeypatch them). An
        # injected one-shot `fetch` is a unit test's fake origin: one try, no pause, so its call
        # counts and back-off assertions see exactly one attempt per refresh.
        fake = fetch is not None and download is None
        # The parted download reads manifest.json first. A unit test's one-shot fake origin only
        # serves the single file, so it skips the manifest unless the test opts in.
        self._manifest_fetch = manifest_fetch or self._fetch
        self._parts = (not fake or manifest_fetch is not None) if parts is None else bool(parts)
        self._legacy_parts = bool(legacy_parts)     # tests: ignore the "stable" block
        self._slice_only = bool(slice_only)          # server search on: the "slice" block only
        self._remembered: OrderedDict = OrderedDict()
        self._part_tries = PART_TRIES
        self._part_pause = 0 if fake else PART_PAUSE
        self._wait = REQUEST_WAIT if wait is None else wait
        self._tries = max(1, int(tries if tries is not None else (1 if fake else DOWNLOAD_TRIES)))
        self._retry_pause = (retry_pause if retry_pause is not None
                             else (0 if fake else RETRY_PAUSE))
        self._clock = clock
        # The background download: one at a time, never under self._lock while bytes flow.
        self._dl_lock = threading.Lock()
        self._dl_thread: threading.Thread | None = None
        self._dl_done = threading.Event()
        self._dl_done.set()
        self._progress: dict = {"running": False, "bytes": 0, "total": None, "started": None,
                                "attempt": 0, "error": "", "parts_done": 0, "parts_total": 0}
        # Flask is threaded: /api/jobs and /api/jobs/detail can both find the list due at the same
        # moment. One downloads; the other waits, sees it is no longer due, and serves the cache.
        self._lock = threading.RLock()
        self._state = self._load_state()
        self._jobs: list[dict] | None = None
        self._header: dict = {}
        self._loaded_mtime: float | None = None
        self._by_id: tuple[float | None, dict] | None = None
        self._companies: tuple[str, dict] | None = None    # (sha256, {company key: domain})

    # -- persisted state ---------------------------------------------------------------- #

    @property
    def jobs_path(self) -> Path:
        return self.cache_dir / JOBS_FILE

    def _load_state(self) -> dict:
        try:
            return json.loads((self.cache_dir / STATE_FILE).read_text(encoding="utf-8"))
        except Exception:                                 # noqa: BLE001 - missing/corrupt = fresh
            return {}

    def _save_state(self) -> None:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        _atomic_write(self.cache_dir / STATE_FILE,
                      json.dumps(self._state, indent=1).encode("utf-8"))

    def offset_minute(self) -> int:
        """This install's minute-of-the-hour for feed checks; drawn once and kept forever."""
        m = self._state.get("offset_minute")
        if not isinstance(m, int) or not (0 <= m < 60):
            m = random.randrange(60)
            self._state["offset_minute"] = m
            self._save_state()
        return m

    def retry_after(self) -> float:
        """Seconds a download is held off after the last failure: 5 min, doubling per consecutive
        failure, capped at the hourly slot. 0 when the last attempt succeeded."""
        fails = int(self._state.get("fail_count") or 0)
        return min(RETRY_AFTER * 2 ** (fails - 1), RETRY_MAX) if fails > 0 else 0.0

    def failing_for(self, now: float | None = None) -> float:
        """Seconds the feed has been failing WITHOUT a successful download in between: the age of
        the current failure streak (0 when the last attempt succeeded or none was made). The app's
        first-open crawl only starts once this passes a threshold, so one failed download never
        sends a fresh install off to crawl the boards itself."""
        if not int(self._state.get("fail_count") or 0):
            return 0.0
        now = self._clock() if now is None else now
        first = float(self._state.get("first_fail") or self._state.get("last_fail") or now)
        return max(0.0, now - first)

    def due(self, now: float | None = None) -> bool:
        """True when this hour's check slot (hour boundary + offset minute) has passed since the
        last check, or when there is no cached list yet (first run downloads immediately) -- unless
        the last download failed and its back-off window hasn't elapsed (the cache, or the local
        fallback, is served instantly rather than paying the timeout on every request). Never
        with no base URL: an unconfigured feed has nothing to download."""
        if not self.base_url:
            return False
        if self._preview_only:
            # The broker refuses the whole list to a preview account (403 preview_only), so a
            # download would only fail and mark the feed as failing. The 10-job preview has its
            # own small file (preview_rows). set_preview(False) clears this when a trial starts.
            return False
        now = self._clock() if now is None else now
        if now < float(self._state.get("last_fail") or 0) + self.retry_after():
            return False
        if not self.jobs_path.exists():
            return True
        slot = (now // CHECK_EVERY) * CHECK_EVERY + self.offset_minute() * 60
        if slot > now:
            slot -= CHECK_EVERY
        return float(self._state.get("last_check") or 0) < slot

    # -- the list -------------------------------------------------------------------------- #

    def refresh(self, force: bool = False) -> bool:
        """Download jobs.json.gz now if due (or forced), on THIS thread. Returns True when a NEW
        file landed. Raises on network/format errors; callers decide whether a cached copy covers
        for it. A failure is recorded so the next attempt waits out `retry_after()`. One download
        at a time: a second caller waits for the first, then finds the list no longer due."""
        with self._dl_lock:
            with self._lock:
                if not force and not self.due():
                    return False
            return self._run_download()

    def start_refresh(self, force: bool = False) -> bool:
        """Start a BACKGROUND download when one is due (or forced) and none is running. Returns
        True when a download is running after the call. Never blocks on the network."""
        with self._lock:
            if self._dl_thread is not None and self._dl_thread.is_alive():
                return True
            if not force and not self.due():
                return False
            self._dl_done.clear()
            self._progress.update({"running": True, "bytes": 0, "total": None,
                                   "started": time.time(), "attempt": 0, "error": "",
                                   "parts_done": 0, "parts_total": 0})

            def run():
                try:
                    with self._dl_lock:
                        with self._lock:
                            still = force or self.due()
                        if still and self._run_download():
                            # Parse the new list HERE, on the download thread, so the next request
                            # finds it in memory. Left to the request, a 190k-row list cost the
                            # first search after every refresh about 1.3 s (measured 2026-10-24).
                            self._load_cached()
                except FeedPreviewOnly:
                    pass                              # the preview: not an error, said nowhere
                except Exception:                     # noqa: BLE001 - recorded in state + status
                    traceback.print_exc()
                finally:
                    with self._lock:
                        self._progress["running"] = False
                    self._dl_done.set()

            t = threading.Thread(target=run, name="feed-download", daemon=True)
            self._dl_thread = t
            t.start()
            return True

    def warm(self) -> threading.Thread | None:
        """Parse the cached list into memory on a background thread, so the first request after
        launch answers at once instead of paying the parse (1.3 to 3.8 s for 190k rows). Nothing
        cached: nothing to do (the download thread parses what it lands). Never raises."""
        if not self.jobs_path.exists():
            return None

        def run():
            try:
                self._load_cached()
            except Exception:                         # noqa: BLE001 - the request path reloads
                traceback.print_exc()

        t = threading.Thread(target=run, name="feed-warm", daemon=True)
        t.start()
        return t

    def downloading(self) -> bool:
        t = self._dl_thread
        return bool(t is not None and t.is_alive())

    def wait_download(self, timeout: float | None = None) -> bool:
        """Block until the background download (if any) finishes. True when none is running."""
        return self._dl_done.wait(timeout)

    def status(self) -> dict:
        """What the board shows while there is no list yet: is a download running, how far along,
        and the last failure. Cheap; never touches the network."""
        with self._lock:
            p = dict(self._progress)
            has = self.jobs_path.exists()
        return {"configured": bool(self.base_url), "has_cache": has,
                "downloading": self.downloading(), "bytes": p.get("bytes") or 0,
                "total": p.get("total"), "attempt": p.get("attempt") or 0,
                "parts_done": p.get("parts_done") or 0, "parts_total": p.get("parts_total") or 0,
                "error": "" if (self.downloading() or self._preview_only) else (p.get("error") or ""),
                "preview_only": self._preview_only,
                "failing": bool(int(self._state.get("fail_count") or 0)),
                "retry_in": max(0, int(float(self._state.get("last_fail") or 0)
                                       + self.retry_after() - self._clock()))
                            if int(self._state.get("fail_count") or 0) else 0}

    def _run_download(self) -> bool:
        """Up to `tries` attempts with a short growing pause; a final failure is recorded."""
        last: Exception | None = None
        for attempt in range(1, self._tries + 1):
            with self._lock:
                self._progress.update({"attempt": attempt, "bytes": 0, "total": None})
            try:
                landed = self._download()
                with self._lock:
                    self._progress["error"] = ""
                return landed
            except FeedPreviewOnly as exc:
                # Not an error: the account is on the preview. Backed off like a failure (so the
                # list is asked for again at the next slot, in case access came back), said nowhere.
                last = exc
                with self._lock:
                    self._progress["error"] = ""
                break
            except Exception as exc:                      # noqa: BLE001 - retried, then raised
                last = exc
                with self._lock:
                    self._progress["error"] = f"{type(exc).__name__}: {exc}"[:200]
                    got = self._progress.get("bytes") or 0
                print(f"[feed] download attempt {attempt}/{self._tries} failed after {got} bytes: "
                      f"{self._progress['error']}", flush=True)
                if isinstance(exc, FeedUnavailable) and "HTTP 4" in str(exc):
                    break                                 # a 404 / 403 will not fix itself in seconds
                if attempt < self._tries and self._retry_pause:
                    time.sleep(self._retry_pause * 2 ** (attempt - 1))
        with self._lock:
            self._record_failure()
        raise last  # type: ignore[misc]

    def _stream_via_fetch(self, url, headers, dest, on_progress=None):
        """Adapter: an injected one-shot `fetch` (the unit tests' fake origin) as a stream."""
        status, hdrs, body = self._fetch(url, headers)
        if body:
            dest.write(body)
            if on_progress:
                on_progress(len(body), len(body))
        return status, hdrs

    def _on_progress(self, got: int, total) -> None:
        self._progress["bytes"] = got
        self._progress["total"] = total

    def _record_failure(self) -> None:
        now = self._clock()
        self._state["last_fail"] = now
        self._state.setdefault("first_fail", now)
        self._state["fail_count"] = int(self._state.get("fail_count") or 0) + 1
        try:
            self._save_state()
        except Exception:                                 # noqa: BLE001 - never mask the real error
            traceback.print_exc()

    def _clear_failures(self) -> None:
        self._state.pop("last_fail", None)
        self._state.pop("first_fail", None)
        self._state.pop("fail_count", None)

    # -- the locked route ------------------------------------------------------------------ #

    def _auth_headers(self) -> dict | None:
        """{} for an open feed; the bearer header for a locked one; None when locked and no token
        can be had right now (asked again after RETRY_AFTER, not on every file)."""
        if self._token is None:
            return {}
        with self._auth_lock:
            now = self._clock()
            if now < self._no_token_until:
                return None
            try:
                tok = self._token()
            except Exception:                             # noqa: BLE001 - no token = no feed for now
                tok = None
            if not tok:
                self._no_token_until = now + RETRY_AFTER
                return None
            out = {"Authorization": f"Bearer {tok}"}
            if self._device is not None:
                try:
                    dev = self._device()
                except Exception:                         # noqa: BLE001 - the header is optional
                    dev = ""
                if dev:
                    out["X-SJ-Device"] = dev
            return out

    def _repair(self) -> bool:
        """A 401: let the app replace a token the broker no longer knows. True = retry once."""
        if self._on_unauthorized is None:
            return False
        with self._auth_lock:
            now = self._clock()
            if now < self._repair_after:
                return False
            self._repair_after = now + RETRY_AFTER
            try:
                ok = bool(self._on_unauthorized())
            except Exception:                             # noqa: BLE001 - treated as not repaired
                ok = False
            if ok:
                self._no_token_until = 0.0
            return ok

    def _authed(self, call):
        """Run one request, `call(extra_headers)` -> (status, ...), with the account's token when
        the feed is locked. A 401 (raised or returned) gets one retry after `_repair`; one that
        stays, or no token at all, raises FeedUnavailable ("HTTP 401": not retried in seconds)."""
        auth = self._auth_headers()
        if auth is None:
            raise FeedUnavailable("the job list needs a SponsorJobs account and none could be set "
                                  "up right now (HTTP 401)")
        for attempt in range(2):
            try:
                res = call(auth)
                status = int(res[0])
            except urllib.error.HTTPError as exc:
                if exc.code == 403:
                    try:
                        body = exc.read()
                    except Exception:                     # noqa: BLE001 - no body to read
                        body = b""
                    if is_preview_refusal(body):
                        self._mark_preview()
                        raise FeedPreviewOnly("this account sees the job preview (HTTP 403 "
                                              "preview_only)") from exc
                    raise
                if exc.code != 401 or self._token is None:
                    raise
                status = 401
            if status == 403 and len(res) > 2 and is_preview_refusal(res[2]):
                self._mark_preview()
                raise FeedPreviewOnly("this account sees the job preview (HTTP 403 preview_only)")
            if status != 401 or self._token is None:
                return res
            if attempt == 0 and self._repair():
                auth = self._auth_headers()
                if auth is not None:
                    continue
            break
        raise FeedUnavailable("the job list refused this install's account (HTTP 401)")

    # -- the preview (2026-12-08: the free trial) ------------------------------------------ #

    def _mark_preview(self) -> None:
        self._preview_only = True

    @property
    def preview_only(self) -> bool:
        """Is this account on the 10-job preview (said by a 403 preview_only, or by the app)?"""
        return self._preview_only

    def set_preview(self, on: bool) -> None:
        """The app read the account's access from the broker (/me/usage). On: the cached list is
        hidden. Off (a trial started or a plan was bought): the list is served again, and the
        back-off a preview refusal left behind is cleared so the next request downloads at once."""
        with self._lock:
            was = self._preview_only
            self._preview_only = bool(on)
            if was and not on:
                self._clear_failures()
                self._state.pop("last_check", None)
                try:
                    self._save_state()
                except Exception:                         # noqa: BLE001 - only the schedule
                    traceback.print_exc()

    def retry_preview(self) -> None:
        """The person pressed Retry on the preview: the next read goes to the broker at once,
        past the short back-off after a failure (and the one after a missing token)."""
        with self._auth_lock:
            self._no_token_until = 0.0
        self._preview_down_until = 0.0
        self._total = None

    def board_total(self) -> int | None:
        """How many jobs the whole board holds, from the manifest's "count" (the number the
        preview's "Showing 10 of N" line reads). Reused for an hour; None when it cannot be read.
        Never raises."""
        now = self._clock()
        if self._total is not None and now - self._total[0] < TOTAL_TTL and self._total[1]:
            return self._total[1]
        n = None
        if self.base_url:
            try:
                status, _, body = self._authed(lambda auth: self._manifest_fetch(
                    f"{self.base_url}/{MANIFEST_FILE}",
                    {"Accept": "application/json", "Cache-Control": "no-cache", **auth}))
                if status == 200 and body:
                    man = loads_maybe_gz(body)
                    if isinstance(man, dict) and man.get("count") is not None:
                        n = int(man["count"])
                    pv = man.get("preview") if isinstance(man, dict) else None
                    if isinstance(pv, dict) and isinstance(pv.get("url"), str) and pv["url"].strip():
                        self._preview_href = pv["url"].strip()
            except Exception:                             # noqa: BLE001 - the line falls back
                n = None
        if n is None:
            n = _int_or_none((self._header or {}).get("board_count")) \
                or _int_or_none((self._header or {}).get("count"))
        if n is not None:
            self._total = (now, n)
            if self._state.get("board_count") != n:
                # kept, so the preview's "Showing 10 of N" still has its N when the manifest
                # cannot be read for a while (the broker busy, the app offline)
                self._state["board_count"] = n
                try:
                    self._save_state()
                except Exception:                         # noqa: BLE001 - only a remembered number
                    traceback.print_exc()
        else:
            n = _int_or_none(self._state.get("board_count"))
        return n

    @property
    def preview_path(self) -> Path:
        return self.cache_dir / PREVIEW_FILE

    def preview_rows(self) -> tuple[list[dict], dict]:
        """The broker's open preview list (/v1/feed/preview.json.gz): the fallback rows for a
        preview account when search is unavailable. (rows, header), reused for PREVIEW_TTL
        seconds. When it cannot be read, the last copy that was read (in memory, else the one
        kept on disk) is served instead, its header marked "stale": the preview never empties
        because the broker was busy for a moment. ([], {}) only when no copy was ever read; then
        `preview_failed` says whether that was a failure. Never raises."""
        now = self._clock()
        if self._preview is not None and now - self._preview[0] < PREVIEW_TTL:
            return self._preview[1], self._preview[2]
        if now < self._preview_down_until:              # failed a moment ago: no wait per request
            return self._last_preview()
        rows: list[dict] = []
        header: dict = {}
        jds: dict = {}
        read_ok = False
        if self.base_url:
            if self._preview_href is None:
                self.board_total()                        # reads the manifest's "preview" block
            url = self._preview_url()
            try:
                status, _, body = self._authed(lambda auth: self._fetch(
                    url, {"Accept": "application/json", **auth}))
                if status == 200 and body:
                    data = loads_maybe_gz(body)
                    if isinstance(data, list):
                        data = {"jobs": data}
                    if isinstance(data, dict) and isinstance(data.get("jobs"), list):
                        read_ok = True
                        # {feed_version, generated_at, count, attribution, jobs}: each row carries
                        # its jd_text, kept apart so the list stays light and jd() needs no shard
                        for r in data["jobs"]:
                            if not (isinstance(r, dict) and r.get("source_id")):
                                continue
                            r = dict(r)
                            jd = r.pop("jd_text", None)
                            if isinstance(jd, str) and jd.strip():
                                jds[r["source_id"]] = jd
                            rows.append(r)
                        header = {k: v for k, v in data.items() if k != "jobs"}
            except Exception:                             # noqa: BLE001 - the last copy serves
                rows, header, jds, read_ok = [], {}, {}, False
        if rows:
            self._preview = (now, rows, header)
            self._preview_jd = jds
            self.preview_failed = False
            self.remember(rows)
            try:
                self.cache_dir.mkdir(parents=True, exist_ok=True)
                _atomic_write(self.preview_path, gzip.compress(json.dumps(
                    {**header, "jobs": [{**r, "jd_text": jds.get(r["source_id"], "")} for r in rows]}
                ).encode("utf-8"), mtime=0))
            except Exception:                             # noqa: BLE001 - only the offline copy
                traceback.print_exc()
            return rows, header
        if read_ok:                                     # read fine, and the broker's list is empty
            self.preview_failed = False
            return [], header
        self.preview_failed = bool(self.base_url)
        if self.preview_failed:
            self._preview_down_until = now + PREVIEW_RETRY
        return self._last_preview()

    def _last_preview(self) -> tuple[list[dict], dict]:
        """The last preview list read: the one in memory, else the copy kept on disk. Its header
        says "stale". ([], {}) when there is none."""
        if self._preview is not None:
            return self._preview[1], {**self._preview[2], "stale": True}
        try:
            data = loads_maybe_gz(self.preview_path.read_bytes())
        except Exception:                                 # noqa: BLE001 - none kept, or corrupt
            return [], {}
        if not (isinstance(data, dict) and isinstance(data.get("jobs"), list)):
            return [], {}
        rows, jds = [], {}
        for r in data["jobs"]:
            if isinstance(r, dict) and r.get("source_id"):
                r = dict(r)
                jd = r.pop("jd_text", None)
                if isinstance(jd, str) and jd.strip():
                    jds[r["source_id"]] = jd
                rows.append(r)
        if not rows:
            return [], {}
        header = {k: v for k, v in data.items() if k != "jobs"}
        self._preview_jd = {**jds, **self._preview_jd}
        self.remember(rows)
        return rows, {**header, "stale": True}

    def _preview_url(self) -> str:
        """Where the open preview list is: the manifest's "preview" url (absolute, or relative to
        the feed), else /v1/feed/preview.json.gz."""
        href = self._preview_href
        if href:
            if href.startswith(("http://", "https://")):
                return href
            from urllib.parse import urljoin
            return urljoin(self.base_url.rstrip("/") + "/", href)
        return f"{self.base_url}/{PREVIEW_FILE}"

    def _download(self) -> bool:
        """One attempt: the parted download when the manifest lists parts, else the single file."""
        if self._parts:
            man = self._read_manifest()
            if man is not None:
                landed = self._download_parts(man)
                self._sync_companies(man.get("companies"))
                return landed
        return self._download_single()

    def _read_manifest(self) -> dict | None:
        """What the manifest offers, or None when the feed has no parts (no manifest, a 404, an
        older builder). The "stable" block (2026-10-23) wins over the per-version "parts" block;
        the result carries "kind" ("stable" or "parts"). A network error raises: the attempt
        failed."""
        try:
            status, _, body = self._authed(lambda auth: self._manifest_fetch(
                f"{self.base_url}/{MANIFEST_FILE}",
                {"Accept": "application/json", "Cache-Control": "no-cache", **auth}))
        except urllib.error.HTTPError as exc:
            if 400 <= exc.code < 500:
                return None
            raise
        if status != 200 or not body:
            return None
        try:
            man = loads_maybe_gz(body)
        except Exception:                                 # noqa: BLE001 - not a manifest
            return None
        if not isinstance(man, dict):
            return None
        top = {"generated_at": man.get("generated_at"),
               "feed_version": man.get("feed_version", FEED_VERSION),
               "companies": man.get("companies")}
        if self._slice_only and stable_block_ok(man.get("slice")):
            return {**man["slice"], **top, "kind": "stable", "board_count": man.get("count")}
        stable = man.get("stable")
        if stable_block_ok(stable) and not self._legacy_parts:
            return {**stable, **top, "kind": "stable"}
        parts = man.get("parts")
        if not (isinstance(parts, dict) and parts.get("version") and isinstance(parts.get("files"), list)
                and parts["files"] and all(isinstance(f, dict) and f.get("url") and f.get("sha256")
                                           for f in parts["files"])):
            return None
        return {**parts, **top, "kind": "parts"}

    # -- the company -> website map (2026-12-18, sourcing/company_sites.py) ---------------- #

    @property
    def companies_path(self) -> Path:
        return self.cache_dir / COMPANIES_FILE

    def _sync_companies(self, block) -> bool:
        """Fetch the manifest's company -> website map when it changed (its sha256 names it), into
        feed_cache/companies.json.gz. Only for logos, so it never fails the list's download: any
        error leaves the copy already held (or none). Returns True when a new map landed."""
        if not companies_block_ok(block):
            return False
        with self._lock:
            if (self._state.get("companies_sha") == block["sha256"]
                    and self.companies_path.exists()):
                return False
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=str(self.cache_dir), prefix=COMPANIES_FILE + ".", suffix=".part")
        try:
            with os.fdopen(fd, "wb") as out:
                def get(auth, out=out):
                    out.seek(0)
                    out.truncate()
                    return self._stream(f"{self.base_url}/{block['url']}", dict(auth), out, None)
                status, _ = self._authed(get)
            if status != 200 or not _part_ok(Path(tmp), block):
                return False
            os.replace(tmp, self.companies_path)
            with self._lock:
                self._state["companies_sha"] = block["sha256"]
                self._companies = None
                self._save_state()
            return True
        except Exception as exc:                          # noqa: BLE001 - logos only: never fatal
            print(f"[feed] company websites not updated: {type(exc).__name__}: {exc}"[:240], flush=True)
            return False
        finally:
            _unlink(tmp)

    def company_domains(self) -> dict:
        """{company key: domain} from the cached map ({} when there is none). Read from disk once
        per map version; no network."""
        sha = str(self._state.get("companies_sha") or "")
        cached = self._companies
        if cached is not None and cached[0] == sha:
            return cached[1]
        domains: dict = {}
        if sha:
            try:
                data = loads_maybe_gz(self.companies_path.read_bytes())
                d = data.get("domains") if isinstance(data, dict) else None
                if isinstance(d, dict):
                    domains = {str(k): str(v) for k, v in d.items() if isinstance(v, str)}
            except Exception:                             # noqa: BLE001 - missing / unreadable: none
                domains = {}
        self._companies = (sha, domains)
        return domains

    def company_domain(self, *names) -> str:
        """The website domain the feed holds for the first of these company names that has one
        (the name as shown, then its legal name), or ""."""
        from .employer_domain import company_key
        domains = self.company_domains()
        if not domains:
            return ""
        for n in names:
            k = company_key(str(n or ""))
            if k and domains.get(k):
                return domains[k]
        return ""

    @property
    def parts_root(self) -> Path:
        return self.cache_dir / PARTS_DIR

    @property
    def store_dir(self) -> Path:
        """Stable parts, kept across rebuilds by their content-addressed names."""
        return self.parts_root / STORE_DIR

    def _part_path(self, version: str, url: str) -> Path:
        return self.parts_root / _safe(version) / _safe(Path(url).name)

    def _download_parts(self, man: dict) -> bool:
        """Fetch the parts still missing (two at a time), each verified by sha256, then join them
        into jobs.json.gz and swap it in. Returns True when a new list landed.

        "stable" layout: parts live in feed_cache/parts/store/ under their own content-addressed
        names and are KEPT after joining, so the next rebuild fetches only the parts it does not
        have (plus the small removed-rows file). "parts" layout (older feeds): parts live under
        parts/<version>/ and are deleted once joined."""
        stable = man.get("kind") == "stable"
        version = str(man["version"])
        vkey = "stable_version" if stable else "parts_version"
        files = list(man["files"]) + ([man["removed"]] if stable and man.get("removed") else [])
        now = self._clock()
        with self._lock:
            if self._state.get(vkey) == version and self.jobs_path.exists():
                # The same rows as the cached list: nothing to download. A rebuild with unchanged
                # rows still moves generated_at, which the board shows as "updated".
                self._state["last_check"] = now
                if man.get("generated_at"):
                    self._state["generated_at"] = man["generated_at"]
                    if self._header:
                        self._header["generated_at"] = man["generated_at"]
                self._clear_failures()
                self._save_state()
                return False
        vdir = self.store_dir if stable else self.parts_root / _safe(version)
        vdir.mkdir(parents=True, exist_ok=True)
        for old in self.parts_root.iterdir():             # another version's parts are dead weight
            if old.is_dir() and old.name != vdir.name:
                shutil.rmtree(old, ignore_errors=True)

        def path_of(f: dict) -> Path:
            return vdir / _safe(Path(f["url"]).name)

        sizes = [int(f.get("bytes") or 0) for f in files]
        done = {i for i, f in enumerate(files) if _part_ok(path_of(f), f)}
        inflight: dict[int, int] = {}
        total = sum(sizes) or None

        def report(i: int | None = None, got: int | None = None, finished: bool = False):
            # Two part threads report at once: every change to `done` / `inflight` is under the lock.
            with self._lock:
                if i is not None:
                    if finished:
                        done.add(i)
                    if got is None or finished:
                        inflight.pop(i, None)
                    else:
                        inflight[i] = got
                self._progress.update({
                    "parts_done": len(done), "parts_total": len(files), "total": total,
                    "bytes": sum(sizes[k] for k in done) + sum(inflight.values())})

        report()
        todo = [i for i in range(len(files)) if i not in done]

        def fetch_one(i: int) -> None:
            f = files[i]
            dest = path_of(f)
            last: Exception | None = None
            if self._preview_only:
                # another part was just refused with preview_only: the rest would be refused too
                raise FeedPreviewOnly("this account sees the job preview (HTTP 403 preview_only)")
            for t in range(self._part_tries):
                fd, tmp = tempfile.mkstemp(dir=str(vdir), prefix=dest.name + ".", suffix=".part")
                try:
                    with os.fdopen(fd, "wb") as out:
                        def prog(got, _total, i=i):
                            report(i, got)

                        def get(auth, out=out, f=f, prog=prog):
                            out.seek(0)                   # a retried request starts the file over
                            out.truncate()
                            return self._stream(f"{self.base_url}/{f['url']}", dict(auth), out, prog)
                        status, _ = self._authed(get)
                    if status != 200:
                        raise OSError(f"feed part {f['url']} returned status {status}")
                    if not _part_ok(Path(tmp), f):
                        raise OSError(f"feed part {f['url']} failed its sha256 check")
                    os.replace(tmp, dest)
                    report(i, finished=True)
                    return
                except Exception as exc:                  # noqa: BLE001 - this part is retried
                    last = exc
                    report(i)
                    if isinstance(exc, (FeedUnavailable, FeedPreviewOnly)):
                        raise                             # no account / preview: retrying won't fix it
                    if isinstance(exc, urllib.error.HTTPError) and exc.code == 403:
                        try:
                            body = exc.read()
                        except Exception:                 # noqa: BLE001 - no body to read
                            body = b""
                        if is_preview_refusal(body):
                            self._mark_preview()
                            raise FeedPreviewOnly("this account sees the job preview (HTTP 403 "
                                                  "preview_only)") from exc
                    if isinstance(exc, urllib.error.HTTPError) and exc.code < 500:
                        # A 404 means the manifest moved on (a new build replaced these parts):
                        # stop this attempt, so the next one re-reads the manifest.
                        raise OSError(f"feed part {f['url']} is gone (status {exc.code}); the "
                                      "feed was rebuilt, so the next try re-reads the manifest") from exc
                    print(f"[feed] part {i + 1}/{len(files)} try {t + 1}/{self._part_tries} failed: "
                          f"{type(exc).__name__}: {exc}"[:240], flush=True)
                    if t + 1 < self._part_tries and self._part_pause:
                        time.sleep(self._part_pause * 2 ** t)
                finally:
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass
            raise last  # type: ignore[misc]

        if todo:
            with ThreadPoolExecutor(max_workers=PART_WORKERS, thread_name_prefix="feed-part") as pool:
                errors = []
                for fut in [pool.submit(fetch_one, i) for i in todo]:
                    try:
                        fut.result()
                    except Exception as exc:              # noqa: BLE001 - raised below
                        errors.append(exc)
            if errors:
                # Kept: every part that did arrive. The next try fetches only the rest.
                raise errors[0]
        if stable:
            return self._assemble_stable(man, version, now, path_of)
        return self._assemble(man, version, now)

    def _assemble_stable(self, man: dict, version: str, now: float, path_of) -> bool:
        """Join the stable parts minus the removed rows, in recency order, and swap the list in.
        The parts stay in the store for the next rebuild; files this manifest no longer names are
        deleted."""
        removed: dict[str, set[int]] = {}
        if man.get("removed"):
            try:
                removed = read_removed(path_of(man["removed"]).read_bytes())
            except Exception as exc:                      # noqa: BLE001 - refetched next try
                _unlink(path_of(man["removed"]))
                raise FeedUnavailable(f"feed removed-rows file is not valid: {exc}") from exc
        jobs: list = []
        compact = RowCompactor()          # one shared object per repeated value (feedfile.py)
        for f in man["files"]:
            try:
                part = loads_maybe_gz(path_of(f).read_bytes())
                ok = isinstance(part, dict) and isinstance(part.get("jobs"), list)
            except Exception:                             # noqa: BLE001 - treated as bad shape
                ok = False
            if not ok:
                _unlink(path_of(f))
                raise FeedUnavailable(f"feed part {f['url']} has an unexpected shape")
            drop = removed.get(f["url"]) or ()
            jobs.extend(compact.row(r) for i, r in enumerate(part["jobs"])
                        if i not in drop and isinstance(r, dict))
            del part
        del compact
        if man.get("count") is not None and int(man["count"]) != len(jobs):
            raise FeedUnavailable(f"feed parts hold {len(jobs)} rows, the manifest says {man['count']}")
        jobs.sort(key=recency_key, reverse=True)         # the board's order (jobs.json.gz's)
        ok = self._land(man, jobs, now, "stable_version", version)
        keep = {path_of(f).name for f in list(man["files"]) + ([man["removed"]] if man.get("removed") else [])}
        for p in self.store_dir.iterdir():
            if p.name not in keep:
                _unlink(p)
        return ok

    def _assemble(self, man: dict, version: str, now: float) -> bool:
        """Join the verified parts in order and swap the list in (under the lock)."""
        jobs: list = []
        compact = RowCompactor()          # one shared object per repeated value (feedfile.py)
        for f in man["files"]:
            part = loads_maybe_gz(self._part_path(version, f["url"]).read_bytes())
            if not isinstance(part, dict) or not isinstance(part.get("jobs"), list) \
                    or str(part.get("version")) != version:
                shutil.rmtree(self.parts_root / _safe(version), ignore_errors=True)
                raise FeedUnavailable(f"feed part {f['url']} has an unexpected shape")
            jobs.extend(compact.rows(part["jobs"]))
            del part
        del compact
        if man.get("count") is not None and int(man["count"]) != len(jobs):
            shutil.rmtree(self.parts_root / _safe(version), ignore_errors=True)
            raise FeedUnavailable(f"feed parts hold {len(jobs)} rows, the manifest says {man['count']}")
        ok = self._land(man, jobs, now, "parts_version", version)
        shutil.rmtree(self.parts_root, ignore_errors=True)  # joined: the parts are no longer needed
        return ok

    def _land(self, man: dict, jobs: list, now: float, vkey: str, version: str) -> bool:
        """Write the joined rows as jobs.json.gz and swap them in (under the lock)."""
        data = {"feed_version": man.get("feed_version", FEED_VERSION),
                "generated_at": man.get("generated_at"), "count": len(jobs),
                "attribution": man.get("attribution") or {}, "jobs": jobs}
        if man.get("board_count") is not None:          # the slice: the whole list's size
            data = {**{k: v for k, v in data.items() if k != "jobs"},
                    "board_count": man["board_count"], "jobs": jobs}
        other = "parts_version" if vkey == "stable_version" else "stable_version"
        # Serialized OUTSIDE the lock (a few seconds for ~96k rows): requests keep being served.
        # Streamed row by row into a temp file: the whole document as one string was ~280 MB.
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = _write_feed_gz(self.cache_dir, data)
        with self._lock:
            if not jobs and self._cached_rows_exist():    # same guard as the single file
                _unlink(tmp)
                self._state.update({"last_check": now, vkey: version})
                self._state.pop(other, None)
                self._clear_failures()
                self._save_state()
                return False
            os.replace(tmp, self.jobs_path)
            self._preview_only = False                    # the whole list came: not a preview account
            self._state.update({"last_check": now, "generated_at": data.get("generated_at"),
                                vkey: version})
            self._state.pop(other, None)
            self._state.pop("etag", None)                 # the single file's ETag no longer describes the cache
            self._clear_failures()
            self._save_state()
            st = self.jobs_path.stat()
            self._set(data, st.st_mtime)
            self._snapshot_later(data, st)
        return True

    def _download_single(self) -> bool:
        """One attempt: stream to a uniquely named temp file (no lock held while bytes flow), then
        validate and publish under the lock by atomic rename."""
        headers = {"Accept": "application/json"}
        with self._lock:
            if self._state.get("etag") and self.jobs_path.exists():
                headers["If-None-Match"] = self._state["etag"]
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=str(self.cache_dir), prefix=JOBS_FILE + ".", suffix=".part")
        try:
            with os.fdopen(fd, "wb") as f:
                def get(auth, f=f):
                    f.seek(0)                             # a retried request starts the file over
                    f.truncate()
                    return self._stream(f"{self.base_url}/{JOBS_FILE}", {**headers, **auth}, f,
                                        self._on_progress)
                status, hdrs = self._authed(get)
            with self._lock:
                return self._publish(status, hdrs or {}, Path(tmp))
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass

    def _publish(self, status: int, hdrs: dict, tmp: Path) -> bool:
        now = self._clock()
        if status == 304:
            self._state["last_check"] = now
            self._clear_failures()
            self._save_state()
            return False
        if status != 200:
            raise FeedUnavailable(f"feed returned HTTP {status}")
        try:
            data = load_feed_file(tmp)        # streamed + compacted, never the whole text at once
        except (ValueError, UnicodeDecodeError, OSError, EOFError) as exc:
            raise FeedUnavailable(f"feed file is not valid: {exc}") from exc
        if not isinstance(data, dict) or not isinstance(data.get("jobs"), list):
            raise FeedUnavailable("feed file has an unexpected shape")
        if not data.get("jobs") and self._cached_rows_exist():
            # A crawl that errored on every board still publishes a valid, empty list. Keep the
            # rows we have, note the check so this is not retried every request, and let the
            # caller decide (ui/app.py treats a persistently empty feed as absent).
            self._state.update({"last_check": now})
            self._clear_failures()
            self._save_state()
            return False
        with open(tmp, "rb") as fh:
            is_gz = fh.read(2) == b"\x1f\x8b"
        if is_gz:
            os.replace(tmp, self.jobs_path)               # already the stored gzip: just rename
        else:
            _atomic_write_gz_from(self.jobs_path, tmp)
        etag = next((v for k, v in (hdrs or {}).items() if k.lower() == "etag"), None)
        self._state.update({"last_check": now, "etag": etag,
                            "generated_at": data.get("generated_at")})
        self._preview_only = False                        # the whole list came: not a preview account
        self._clear_failures()
        self._save_state()
        st = self.jobs_path.stat()
        self._set(data, st.st_mtime)
        self._snapshot_later(data, st)
        return True

    @property
    def snapshot_path(self) -> Path:
        return self.cache_dir / SNAPSHOT_FILE

    def _snapshot_later(self, data: dict, st: os.stat_result) -> None:
        """Write the snapshot of `data` (made from the file `st` describes) on its own thread, so
        no request waits on it. The rows are never changed after loading, so sharing is safe."""
        key = _snapshot_key(st)
        path = self.snapshot_path
        threading.Thread(target=write_snapshot, args=(path, key, data),
                         name="feed-snapshot", daemon=True).start()

    def _set(self, data: dict, mtime: float) -> None:
        # A feed built before the job-board rule (quality.is_job_board_link) may still carry
        # job-board copies: they are left out here, so the board never shows one.
        from .quality import is_job_board_link
        self._jobs = [j for j in (data.get("jobs") or [])
                      if not (isinstance(j, dict) and is_job_board_link(j.get("url")))]
        self._header = {k: v for k, v in data.items() if k != "jobs"}
        self._loaded_mtime = mtime
        self._by_id = None

    def _cached_rows_exist(self) -> bool:
        """Does the in-memory list or the on-disk cache hold at least one row?"""
        if self._jobs:
            return True
        try:
            if self.jobs_path.exists():
                d = load_feed_file(self.jobs_path)
                return bool(isinstance(d, dict) and d.get("jobs"))
        except Exception:                             # noqa: BLE001 - unreadable = no rows
            return False
        return False

    def has_cache(self) -> bool:
        """Is there a downloaded list to serve without the network?"""
        with self._lock:
            return self.jobs_path.exists()

    def _load_cached(self) -> None:
        """Load the cached list into memory if the file changed. A corrupt file (a half-written or
        truncated download) is DELETED and treated as no cache, so the next refresh is due at once
        instead of every request failing until the hourly slot; an older copy already in memory
        keeps serving meanwhile."""
        with self._lock:
            if not self.jobs_path.exists():
                return
            st = self.jobs_path.stat()
            mtime = st.st_mtime
            if self._jobs is not None and self._loaded_mtime == mtime:
                return
            data = read_snapshot(self.snapshot_path, _snapshot_key(st))
            if data is not None:                          # the same list, parsed at the last launch
                self._set(data, mtime)
                return
            try:
                data = load_feed_file(self.jobs_path)     # streamed + compacted (feedfile.py)
                ok = isinstance(data, dict) and isinstance(data.get("jobs"), list)
            except Exception:                             # noqa: BLE001 - not even parseable
                ok = False
            if not ok:
                self._discard_cached()
                return
            self._set(data, mtime)
            self._snapshot_later(data, st)

    def _discard_cached(self) -> None:
        try:
            self.jobs_path.unlink()
        except FileNotFoundError:
            pass
        except Exception:                                 # noqa: BLE001 - best effort
            traceback.print_exc()
        _unlink(self.snapshot_path)
        self._state.pop("etag", None)                     # a conditional GET would 304 against garbage
        self._state.pop("parts_version", None)            # ...and the parted path would skip it
        self._state.pop("stable_version", None)
        self._state.pop("last_check", None)
        try:
            self._save_state()
        except Exception:                                 # noqa: BLE001
            traceback.print_exc()

    def jobs(self) -> tuple[list[dict], dict]:
        """(rows, header). Never downloads on the caller's thread: when a refresh is due it starts
        one in the background and waits at most `wait` seconds for it (a fast link gets the new
        list now; a slow one gets the cached copy, or FeedLoading when there is none yet). A
        failed refresh falls back to the cached copy; no copy and no download raises
        FeedUnavailable."""
        with self._lock:
            self._load_cached()      # drops a corrupt file first, so the refresh below is due now
            running = self.start_refresh()
            started = float(self._progress.get("started") or 0)
        # Wait at most `wait` seconds from the download's START: a fast link lands it for every
        # request in that window, while the polls of a long download answer at once.
        left = (started + self._wait - time.time()) if running else 0
        if left > 0:
            self._dl_done.wait(left)
        with self._lock:
            if self._preview_only:
                raise FeedPreviewOnly("this account sees the job preview")
            self._load_cached()
            if self._jobs is None:
                if self.downloading():
                    raise FeedLoading("the job list is still downloading")
                raise FeedUnavailable("feed download failed and nothing is cached"
                                      if self._state.get("fail_count") else "no cached feed")
            return self._jobs, self._header

    def refreshed_at(self) -> str | None:
        return (self._header or {}).get("generated_at") or self._state.get("generated_at")

    def get(self, source_id: str) -> dict | None:
        """One cached slim row by source_id, or None (also None when the feed is unavailable).
        The index is built UNDER the lock, from the list currently loaded and keyed to its mtime:
        built outside it from the list jobs() returned, a reload on another thread in between
        (which nulls the index) left an index of the superseded list in place for an hour, and
        the detail view said "no longer in the feed" for roles the board was showing."""
        try:
            self.jobs()                     # outside the lock: it may wait briefly on a download
        except FeedUnavailable:
            with self._lock:
                return self._remembered.get(source_id)
        with self._lock:
            if self._jobs is None:
                return self._remembered.get(source_id)
            if self._by_id is None or self._by_id[0] != self._loaded_mtime:
                self._by_id = (self._loaded_mtime, {j.get("source_id"): j for j in self._jobs})
            row = self._by_id[1].get(source_id)
            return row if row is not None else self._remembered.get(source_id)

    def remember(self, rows) -> None:
        """Keep rows the search API returned (slice mode), newest last, so a role opened from a
        server page resolves through get(). Bounded: the oldest are forgotten first."""
        with self._lock:
            for r in rows or []:
                sid = r.get("source_id") if isinstance(r, dict) else None
                if sid:
                    self._remembered[sid] = r
                    self._remembered.move_to_end(sid)
            while len(self._remembered) > REMEMBER_MAX:
                self._remembered.popitem(last=False)

    # -- the descriptions ------------------------------------------------------------------ #

    def jd(self, source_id: str) -> str | None:
        """The JD text for one role from its shard (cached a day), or None when the shard lacks it
        or can't be fetched. Never raises."""
        return self.jd_or_limit(source_id)[0]

    def jd_or_limit(self, source_id: str) -> tuple[str | None, bool]:
        """(the JD text or None, limited). ``limited`` is True when the broker refused the shard
        with 429 preview_limit (a preview account has read its share of descriptions): the job is
        shown without one and a quiet line, never an error. Never raises."""
        jd = self._preview_jd.get(source_id)
        if jd:
            return jd, False
        shard = shard_for(source_id)
        path = self.cache_dir / JD_DIR / f"{shard}.json.gz"
        fresh = path.exists() and (self._clock() - path.stat().st_mtime) < JD_TTL
        limited = False
        if not fresh and self.base_url:               # no feed configured: nowhere to fetch a shard from
            try:
                status, _, body = self._authed(
                    lambda auth: self._fetch(f"{self.base_url}/{JD_DIR}/{shard}.json.gz", dict(auth)))
                if status == 429 and _is_preview_limit(body or b""):
                    limited = True
                elif status == 200:
                    data = loads_maybe_gz(body)
                    if isinstance(data, dict):
                        path.parent.mkdir(parents=True, exist_ok=True)
                        _atomic_write(path, body if body[:2] == b"\x1f\x8b"
                                      else gzip.compress(body, mtime=0))
                        os.utime(path, None)
                        return data.get(source_id) or None, False
            except urllib.error.HTTPError as exc:
                if exc.code == 429 and _is_preview_limit(exc):
                    limited = True                        # quiet: a stale shard may still answer
                else:
                    traceback.print_exc()
            except FeedPreviewOnly:                       # the account is on the preview: no shard
                pass
            except Exception:                             # noqa: BLE001 - fall back to a stale shard
                traceback.print_exc()
        if path.exists():
            try:
                got = (loads_maybe_gz(path.read_bytes()) or {}).get(source_id) or None
            except Exception:                             # noqa: BLE001 - corrupt shard = no JD
                got = None
            if got:
                return got, False
        return None, limited


def fetch_board_jd(job: dict, fetch=None) -> str:
    """Last resort when a shard lacks a description: ask the company's OWN public board endpoint
    for this one posting (the same GREEN-lane APIs the crawl uses, CLAUDE.md §6). An aggregator
    row has no board of its own and gets '': the app never asks an aggregator for text at
    runtime, the feed carries what it has. Returns plain text, or '' on any failure."""
    from .ats import ats_disabled, fetch_json, html_to_text, smartrecruiters_detail, valid_board_id
    fetch = fetch or fetch_json
    sid = str(job.get("source_id") or "")
    parts = sid.split(":", 2)
    if len(parts) != 3:
        return ""
    source, board, jid = parts
    if ats_disabled(source):
        return ""                 # e.g. SmartRecruiters: its robots.txt disallows us (DISABLED_ATS)
    try:
        if source in ("greenhouse", "lever", "ashby", "workable", "recruitee", "smartrecruiters"):
            if not (valid_board_id(board) and valid_board_id(jid)):
                return ""
        if source == "greenhouse":
            d = fetch(f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{jid}") or {}
            return html_to_text(d.get("content", ""))
        if source == "lever":
            d = fetch(f"https://api.lever.co/v0/postings/{board}/{jid}") or {}
            jd = d.get("descriptionPlain") or html_to_text(d.get("description", ""))
            extra = d.get("additionalPlain") or ""
            return (jd + ("\n\n" + extra if extra else "")).strip()
        if source == "ashby":                       # no per-posting endpoint: scan the board
            d = fetch(f"https://api.ashbyhq.com/posting-api/job-board/{board}") or {}
            for j in d.get("jobs", []):
                if str(j.get("id")) == jid:
                    return j.get("descriptionPlain") or html_to_text(j.get("descriptionHtml", ""))
            return ""
        if source == "workable":
            d = fetch(f"https://apply.workable.com/api/v1/widget/accounts/{board}/jobs/{jid}") or {}
            return html_to_text(d.get("description", "") or d.get("full_description", ""))
        if source == "recruitee":
            d = fetch(f"https://{board}.recruitee.com/api/offers/{jid}") or {}
            return html_to_text((d.get("offer") or d).get("description", ""))
        if source == "smartrecruiters":
            _, jd = smartrecruiters_detail(board, jid, fetch)
            return jd
        if source == "workday":                     # the cxs detail URL is derived from the row's url
            from .workday import jd_for_job
            return jd_for_job(job, fetch)
        return ""                                 # an aggregator row: no board to ask
    except Exception:                                     # noqa: BLE001 - best-effort only
        return ""


def fill_list_only_detail(job: dict, fetch=None) -> dict:
    """The description (and, when the detail carries one, the posting's real public page) of a
    list-only row (Workday, SmartRecruiters) stored WITHOUT a JD -- a row saved before the refresh
    started checking every kept row's description, or a bookmarked snapshot. The detail views
    call this on open, run the accessibility check the row has not had yet, and dismiss a barred
    role rather than show it. Returns the fields read ({"jd_text": ..., "url": ...}; "url" only
    when the detail names one); {} when the posting is gone or the row is not list-only."""
    from .ats import ats_disabled, fetch_json, smartrecruiters_fill
    from .quality import is_list_only
    if not is_list_only(job) or ats_disabled(job.get("source") or ""):
        return {}                 # a disabled ATS (DISABLED_ATS) gets no request
    fetch = fetch or fetch_json
    out: dict = {}
    try:
        if job.get("source") == "smartrecruiters":
            probe = {"source_id": job.get("source_id"), "url": job.get("url")}
            smartrecruiters_fill(probe, fetch)
            if probe.get("jd_text"):
                out["jd_text"] = probe["jd_text"]
            if probe.get("url") and probe["url"] != job.get("url"):
                out["url"] = probe["url"]
        else:                                 # workday: the cxs detail URL derives from the row's url
            from .workday import jd_for_job
            jd = jd_for_job(job, fetch)
            if jd:
                out["jd_text"] = jd
    except Exception:                                     # noqa: BLE001 - best-effort only
        return {}
    return out


def _int_or_none(v) -> int | None:
    try:
        n = int(v)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def _safe(name: str) -> str:
    """A manifest-supplied name as one plain path component (never a path out of the cache)."""
    keep = "".join(c for c in str(name) if c.isalnum() or c in "-_.")
    return keep.strip(".") or "x"


def _sha_ok(path: Path, sha256: str) -> bool:
    """Does the file at `path` exist with exactly this sha256?"""
    try:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                h.update(block)
        return h.hexdigest() == str(sha256).lower()
    except OSError:
        return False


def _part_ok(path: Path, f: dict) -> bool:
    """Is the file at `path` this part, byte for byte (sha256 of the stored gzip), or, when a CDN
    re-encoded or inflated it in transit, the same JSON inside (raw_sha256)?"""
    if _sha_ok(path, f.get("sha256") or ""):
        return True
    raw_sha = f.get("raw_sha256")
    if not raw_sha:
        return False
    try:
        body = path.read_bytes()
        if body[:2] == b"\x1f\x8b":
            body = gzip.decompress(body)
        return hashlib.sha256(body).hexdigest() == str(raw_sha).lower()
    except Exception:                                     # noqa: BLE001 - unreadable = not this part
        return False


def _unlink(path) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


def _snapshot_key(st: os.stat_result) -> bytes:
    """What a snapshot must match: the jobs.json.gz it was made from (size, mtime in ns) and the
    Python that wrote it (marshal's format is per version)."""
    return (f"{st.st_size}:{st.st_mtime_ns}:{sys.version_info[0]}.{sys.version_info[1]}:"
            f"{marshal.version}").encode("ascii")


def write_snapshot(path: Path, key: bytes, data: dict) -> bool:
    """Save the parsed list as a snapshot (atomic: temp file, then rename). Never raises."""
    tmp = None
    try:
        blob = zlib.compress(marshal.dumps(data), 1)
        fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name + ".", suffix=".tmp")
        with os.fdopen(fd, "wb") as fh:
            fh.write(_SNAP_MAGIC + key + b"\n" + blob)
        os.replace(tmp, path)
        return True
    except Exception:                                     # noqa: BLE001 - only a speed-up
        if tmp:
            _unlink(tmp)
        return False


def read_snapshot(path: Path, key: bytes) -> dict | None:
    """The snapshot's list when it was made from exactly this jobs.json.gz, else None."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(len(_SNAP_MAGIC) + len(key) + 1)
            if head != _SNAP_MAGIC + key + b"\n":
                return None
            data = marshal.loads(zlib.decompress(fh.read()))
    except Exception:                                     # noqa: BLE001 - missing, torn, foreign
        return None
    if isinstance(data, dict) and isinstance(data.get("jobs"), list):
        return data
    return None


def _write_feed_gz(directory: Path, data: dict) -> str:
    """Write a feed object as gzip to a unique temp file in ``directory`` (returned), one row at a
    time, so the document never exists as one string. Same JSON as json.dumps(data)."""
    fd, tmp = tempfile.mkstemp(dir=str(directory), prefix=JOBS_FILE + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as raw, \
                gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=5, mtime=0) as gz:
            enc = json.JSONEncoder(ensure_ascii=False, separators=(",", ":"))
            items = list(data.items())
            gz.write(b"{")
            for n, (k, v) in enumerate(items):
                gz.write(b"," if n else b"")
                gz.write((enc.encode(k) + ":").encode("utf-8"))
                if k == "jobs" and isinstance(v, list):
                    gz.write(b"[")
                    buf: list[str] = []
                    for i, row in enumerate(v):
                        buf.append(("," if i else "") + enc.encode(row))
                        if len(buf) >= 2000:
                            gz.write("".join(buf).encode("utf-8"))
                            buf = []
                    if buf:
                        gz.write("".join(buf).encode("utf-8"))
                    gz.write(b"]")
                else:
                    gz.write(enc.encode(v).encode("utf-8"))
            gz.write(b"}")
        return tmp
    except BaseException:
        _unlink(tmp)
        raise


def _atomic_write_gz_from(path: Path, src) -> None:
    """Gzip the file ``src`` into ``path`` atomically, streaming (never the whole body in memory)."""
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as raw, open(src, "rb") as inp, \
                gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as gz:
            shutil.copyfileobj(inp, gz, 1 << 20)
        os.replace(tmp, path)
    except BaseException:
        _unlink(tmp)
        raise


def _atomic_write(path: Path, data: bytes) -> None:
    """Write via a UNIQUELY named temp file in the same directory, then os.replace. Two threads (or
    two processes) writing the same path each get their own temp file, so one can never publish
    the other's half-written bytes; readers see the old file or the new one, never a mix."""
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=path.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
