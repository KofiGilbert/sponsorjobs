r"""Exact line fit while the person types: ask TeX itself, not an estimate.

The resume workspace stops an edit that would push a bullet onto another line BEFORE it lands
(report "Resume editor guardrails and free mode", 2026-12-07). Character-width tables
(tailoring/textwidth.py) are about 2.5% off, and TeX's line breaker (Knuth-Plass plus
microtype's expansion and protrusion) has a fuzzy edge between 101.5% and 103.9% of a line,
so only the typesetter can say exactly whether a bullet still sets in N lines.

Three layers, best first:

* ``warm``: a long-lived pdflatex (``-draftmode -interaction=scrollmode -no-shell-escape``)
  that has loaded the CURRENT resume's own preamble once and then reads one query per line on
  its standard input. Each query sets the text in a throwaway box exactly as the page does (a
  bullet inside ``itemize``, a paragraph with ``\noindent``) and writes back the line count
  (``\prevgraf``) and the natural width of the last line. TeX flushes its terminal output
  before every terminal read, so plain pipes work: no pty, which keeps Windows possible.
  A watchdog restarts it on a hang or a crash, every query has a timeout, and idle processes
  are reaped. TeX's memory is its fixed-size pools, so it cannot grow without bound; on Linux
  an address-space limit is set as well.
* ``oneshot``: a tiny document with the same preamble compiled once per batch of queries. Slower
  (a fraction of a second) but just as exact. Used when the warm process cannot run.
* ``pdf``: the line counts read off the real compiled PDF (tailoring/linefit.py's measurement).
  Exact for what is on the page, but it cannot judge new text before a compile.

Never textwidth.py: an estimate must not decide whether a key is refused.

The same module holds the fast preview compile (a precompiled preamble format, ~0.3 s instead
of a full build), the page map (every bullet's line boxes from PDFium's character boxes) and
the template's section rules.
"""

from __future__ import annotations

import atexit
import hashlib
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path

from .compiler import (CompileResult, PdfInstallError, compile_error, compile_tex, find_pdflatex,
                       install_pdf, installing_jobname, no_window_kwargs, tex_env, valid_pdf)

# --------------------------------------------------------------------------- #
# Text: normalised and escaped exactly as the page renders it
# --------------------------------------------------------------------------- #

_ZERO_WIDTH = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff\u00ad"), None)
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def clean_text(text) -> str:
    """A bullet as it is stored and rendered: one line, no zero-width or control characters,
    single spaces. (A pasted line break is a space; a blank line would split the bullet in two
    on the page.)"""
    t = str(text or "").translate(_ZERO_WIDTH)
    t = _CONTROL.sub(" ", t)
    return re.sub(r"\s+", " ", t).strip()


def render_text(text) -> str:
    """The words the page prints for a stored bullet: cleaned, then the renderer's own
    conformance (normalize_profile -> conform_profile drops AI-tell dashes)."""
    from .conform import strip_ai_dashes
    return strip_ai_dashes(clean_text(text)) or ""


def bullet_tex(text: str, bold: bool = False) -> str:
    """The bullet's TeX, escaped by the assembler's own function (the same bytes the page gets)."""
    from .assembler import _esc_bold
    return _esc_bold(render_text(text), bold)


def para_tex(text: str, bold: bool = False) -> str:
    """A full-width paragraph (the summary) as the page renders it."""
    return bullet_tex(text, bold)


# --------------------------------------------------------------------------- #
# The TeX side of the checker
# --------------------------------------------------------------------------- #

# Written after the template's preamble (which ends with \begin{document}), so the queries run
# in the document body with the template's own fonts, list settings and microtype. Each query
# is one line: \LFB{id}{tex} (a bullet), \LFP{id}{tex} (a \noindent paragraph at \textwidth) or
# \LFH{id}{tex} (the height of a block, for section estimates).
_DRIVER = r"""
\makeatletter
\newcount\lf@n \newdimen\lf@w \newdimen\lf@last
\setbox\z@\vbox{\begin{itemize}\item\global\lf@w=\linewidth\end{itemize}}
\immediate\write16{LFREADY \the\lf@w\space\the\textwidth\space\the\baselineskip\space\the\textheight}
\def\lf@lastline{\setbox\tw@\lastbox\setbox\tw@\hbox{\unhbox\tw@}\global\lf@last=\wd\tw@}
\long\def\LFB#1#2{\setbox\z@\vbox{\begin{itemize}\item #2\par\global\lf@n=\prevgraf
  \lf@lastline\end{itemize}}\immediate\write16{LFRES #1 \the\lf@n\space\the\lf@last}}
\long\def\LFP#1#2{\setbox\z@\vbox{\noindent #2\par\global\lf@n=\prevgraf
  \lf@lastline}\immediate\write16{LFRES #1 \the\lf@n\space\the\lf@last}}
\long\def\LFH#1#2{\setbox\z@\vbox{#2}\lf@last=\ht\z@\advance\lf@last\dp\z@
  \immediate\write16{LFRES #1 0 \the\lf@last}}
\endlinechar=-1
\def\lf@stop{LFSTOP}
"""
_LOOP = r"""
\def\lf@loop{\read-1 to \lf@x\ifx\lf@x\lf@stop\expandafter\lf@done\else\expandafter\lf@do\fi}
\def\lf@do{\lf@x\lf@loop}
\def\lf@done{}
\lf@loop
\end{document}
"""

_READY = re.compile(r"LFREADY ([\d.]+)pt ([\d.]+)pt ([\d.]+)pt ([\d.]+)pt")
_RES = re.compile(r"LFRES (\d+) (\d+) (-?[\d.]+)pt")

MODES = {"bullet": "LFB", "para": "LFP", "height": "LFH"}


@dataclass
class Fit:
    """One measured text: how many lines it sets in and the natural width of its last line."""
    lines: int
    last_pt: float           # natural width of the last line's content (points)
    width_pt: float          # the line width for this mode (points)
    error: str = ""
    overfull: bool = False   # a line runs past the margin (TeX reported an overfull box)

    @property
    def room_pt(self) -> float:
        return max(0.0, self.width_pt - self.last_pt)


@dataclass
class Geometry:
    item_width: float        # the bullet (itemize) line width, pt
    text_width: float        # \textwidth, pt
    baselineskip: float      # the body's baseline skip, pt
    text_height: float = 0.0  # \textheight, pt


def _hash(*parts: str) -> str:
    h = hashlib.sha1()
    for p in parts:
        h.update(p.encode("utf-8", "replace"))
        h.update(b"\0")
    return h.hexdigest()[:16]


def _exe_id(exe: str) -> str:
    try:
        st = os.stat(exe)
        return f"{exe}:{st.st_size}:{int(st.st_mtime)}"
    except OSError:
        return exe


def _env(exe: str) -> dict:
    env = dict(tex_env(exe) or os.environ)
    # TeX wraps terminal and log lines at 79 characters; a result line must arrive whole.
    env["max_print_line"] = "100000"
    env["error_line"] = "254"
    env["half_error_line"] = "238"
    return env


def _limit_memory():                      # pragma: no cover - runs in the child
    """Cap the checker's address space where the OS enforces it (Linux). TeX's own pools are
    fixed-size already; this only guards against a runaway in a broken TeX install."""
    try:
        import resource
        cap = 768 * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (cap, cap))
    except Exception:
        pass


class CheckerError(RuntimeError):
    pass


class WarmChecker:
    """A pdflatex kept running with the resume's preamble loaded, answering line-fit queries."""

    kind = "warm"
    STARTUP_TIMEOUT = 60.0       # a first run may have to build font metrics
    QUERY_TIMEOUT = 2.0
    MAX_QUERIES = 50000          # restarted after this many, as housekeeping

    def __init__(self, preamble: str, root: Path, exe: str | None = None):
        self.preamble = preamble
        self.exe = exe or find_pdflatex()
        self.dir = Path(root) / f"chk-{_hash(preamble, self.exe)}"
        self.proc: subprocess.Popen | None = None
        self.geometry: Geometry | None = None
        self._lines: queue.Queue = queue.Queue()
        self._lock = threading.RLock()
        self._seq = 0
        self._served = 0
        self.last_used = time.monotonic()
        self.restarts = 0

    # -- lifecycle ------------------------------------------------------------------- #
    def start(self) -> None:
        with self._lock:
            if self.alive():
                return
            self.dir.mkdir(parents=True, exist_ok=True)
            (self.dir / "lfcheck.tex").write_text(self.preamble + _DRIVER + _LOOP, encoding="utf-8")
            kw = dict(no_window_kwargs())
            if sys.platform.startswith("linux"):
                kw["preexec_fn"] = _limit_memory
            self._lines = queue.Queue()
            self.proc = subprocess.Popen(
                [self.exe, "-draftmode", "-interaction=scrollmode", "-no-shell-escape",
                 "-jobname=lfcheck", "lfcheck.tex"],
                cwd=str(self.dir), env=_env(self.exe), stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0, **kw)
            threading.Thread(target=self._pump, args=(self.proc, self._lines),
                             name="livefit-reader", daemon=True).start()
            deadline = time.monotonic() + self.STARTUP_TIMEOUT
            tail: list[str] = []
            while True:
                line = self._next(deadline)
                if line is None:
                    self.close()
                    raise CheckerError("the line checker did not start: " + " | ".join(tail[-5:]))
                m = _READY.search(line)
                if m:
                    self.geometry = Geometry(*(float(m.group(k)) for k in (1, 2, 3, 4)))
                    self._served = 0
                    _register(self)
                    return
                tail.append(line.strip())

    @staticmethod
    def _pump(proc, out: queue.Queue) -> None:
        try:
            for raw in iter(proc.stdout.readline, b""):
                out.put(raw.decode("utf-8", "replace"))
        except Exception:      # noqa: BLE001 - the process went away
            pass
        out.put(None)

    def _next(self, deadline: float) -> str | None:
        left = deadline - time.monotonic()
        if left <= 0:
            return None
        try:
            return self._lines.get(timeout=left)
        except queue.Empty:
            return None

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def close(self) -> None:
        with self._lock:
            p, self.proc = self.proc, None
            if p is None:
                return
            try:
                if p.poll() is None and p.stdin:
                    p.stdin.write(b"LFSTOP\n")
                    p.stdin.flush()
                    p.wait(timeout=1.0)
            except Exception:  # noqa: BLE001
                pass
            if p.poll() is None:
                try:
                    p.kill()
                    p.wait(timeout=2.0)
                except Exception:  # noqa: BLE001
                    pass
            for s in (p.stdin, p.stdout):
                try:
                    s and s.close()
                except Exception:  # noqa: BLE001
                    pass
            _unregister(self)

    # -- queries --------------------------------------------------------------------- #
    def query(self, items: list[tuple[str, str]]) -> list[Fit]:
        """Measure ``items`` ([(mode, tex)], mode in MODES), pipelined in one round trip."""
        if not items:
            return []
        with self._lock:
            for attempt in (1, 2):
                if not self.alive() or self._served >= self.MAX_QUERIES:
                    if self.proc is not None:
                        self.close()
                        self.restarts += 1
                    self.start()
                try:
                    return self._query(items)
                except CheckerError:
                    self.close()          # hung or crashed: a fresh process, once
                    self.restarts += 1
                    if attempt == 2:
                        raise
        raise CheckerError("unreachable")

    def _query(self, items: list[tuple[str, str]]) -> list[Fit]:
        geo = self.geometry
        ids, payload = [], []
        for mode, tex in items:
            self._seq += 1
            ids.append(self._seq)
            if "\n" in tex or "\r" in tex:
                raise ValueError("a query is one line")
            payload.append(f"\\{MODES[mode]}{{{self._seq}}}{{{tex}}}\n")
        try:
            self.proc.stdin.write("".join(payload).encode("utf-8"))
            self.proc.stdin.flush()
        except Exception as exc:  # noqa: BLE001
            raise CheckerError(f"the line checker went away: {exc}") from exc
        want = {i: n for n, i in enumerate(ids)}
        out: list[Fit | None] = [None] * len(items)
        deadline = time.monotonic() + self.QUERY_TIMEOUT + 0.002 * len(items)
        errors: list[str] = []
        over = False
        got = 0
        while got < len(items):
            line = self._next(deadline)
            if line is None:
                raise CheckerError("the line checker did not answer in time")
            if line.startswith("!"):
                errors.append(line.strip())
                continue
            if line.startswith("Overfull \\hbox"):
                over = True
            m = _RES.match(line)
            if not m:
                continue
            k = int(m.group(1))
            if k not in want:
                continue          # a late answer to a query that already timed out
            n = want[k]
            mode = items[n][0]
            width = geo.item_width if mode == "bullet" else geo.text_width
            out[n] = Fit(lines=int(m.group(2)), last_pt=float(m.group(3)), width_pt=width,
                         error=" ".join(errors)[:300], overfull=over)
            errors, over = [], False
            got += 1
        self._served += len(items)
        self.last_used = time.monotonic()
        return out  # type: ignore[return-value]


class OneShotChecker:
    """The same measurement as WarmChecker, one pdflatex run per batch. Exact, slower."""

    kind = "oneshot"
    TIMEOUT = 60

    def __init__(self, preamble: str, root: Path, exe: str | None = None):
        self.preamble = preamble
        self.exe = exe or find_pdflatex()
        self.dir = Path(root) / f"one-{_hash(preamble, self.exe)}"
        self.geometry: Geometry | None = None
        self.last_used = time.monotonic()
        self._lock = threading.Lock()

    def start(self) -> None:
        if self.geometry is None:
            self.query([])

    def alive(self) -> bool:
        return True

    def close(self) -> None:
        pass

    def query(self, items: list[tuple[str, str]]) -> list[Fit]:
        with self._lock:
            self.dir.mkdir(parents=True, exist_ok=True)
            body = "".join(f"\\{MODES[m]}{{{i + 1}}}{{{t}}}\n" for i, (m, t) in enumerate(items))
            src = self.preamble + _DRIVER.replace("\\endlinechar=-1", "") + body + "\\end{document}\n"
            (self.dir / "lfone.tex").write_text(src, encoding="utf-8")
            try:
                proc = subprocess.run(
                    [self.exe, "-draftmode", "-interaction=nonstopmode", "-no-shell-escape",
                     "-jobname=lfone", "lfone.tex"],
                    cwd=str(self.dir), env=_env(self.exe), capture_output=True,
                    timeout=self.TIMEOUT, **no_window_kwargs())
                text = (proc.stdout or b"").decode("utf-8", "replace")
            except subprocess.TimeoutExpired as exc:
                raise CheckerError("the one-shot line check timed out") from exc
            m = _READY.search(text)
            if not m:
                raise CheckerError("the one-shot line check did not run")
            self.geometry = Geometry(*(float(m.group(k)) for k in (1, 2, 3, 4)))
            out: list[Fit | None] = [None] * len(items)
            errors: list[str] = []
            over = False
            for line in text.splitlines():
                if line.startswith("!"):
                    errors.append(line.strip())
                    continue
                if line.startswith("Overfull \\hbox"):
                    over = True
                r = _RES.match(line)
                if r:
                    n = int(r.group(1)) - 1
                    if 0 <= n < len(items):
                        mode = items[n][0]
                        width = self.geometry.item_width if mode == "bullet" else self.geometry.text_width
                        out[n] = Fit(int(r.group(2)), float(r.group(3)), width,
                                     " ".join(errors)[:300], over)
                    errors, over = [], False
            if any(f is None for f in out):
                raise CheckerError("the one-shot line check stopped early")
            self.last_used = time.monotonic()
            return out  # type: ignore[return-value]


# --------------------------------------------------------------------------- #
# The registry: one checker per (preamble, pdflatex), few alive, reaped when idle
# --------------------------------------------------------------------------- #

MAX_WARM = 2                 # the Mac this ships on has 8 GB; a checker is ~40 MB resident
IDLE_SECONDS = 15 * 60

_REG_LOCK = threading.RLock()
_CHECKERS: "OrderedDict[str, WarmChecker | OneShotChecker]" = OrderedDict()
_WARM_FAILED: set[str] = set()
_LIVE: set = set()
_REAPER: threading.Thread | None = None


def _register(chk) -> None:
    with _REG_LOCK:
        _LIVE.add(chk)
    _start_reaper()


def _unregister(chk) -> None:
    with _REG_LOCK:
        _LIVE.discard(chk)


def _start_reaper() -> None:
    global _REAPER
    with _REG_LOCK:
        if _REAPER is not None and _REAPER.is_alive():
            return
        _REAPER = threading.Thread(target=_reap_loop, name="livefit-reaper", daemon=True)
        _REAPER.start()


def _reap_loop() -> None:
    while True:
        time.sleep(30)
        reap_idle()


def reap_idle(max_idle: float = IDLE_SECONDS) -> int:
    """Stop warm checkers nobody has asked anything for ``max_idle`` seconds."""
    now = time.monotonic()
    n = 0
    with _REG_LOCK:
        live = list(_LIVE)
    for chk in live:
        if now - chk.last_used > max_idle:
            chk.close()
            n += 1
    return n


def shutdown_all() -> None:
    """Stop every checker process (session end, app exit)."""
    with _REG_LOCK:
        checkers = list(_CHECKERS.values()) + list(_LIVE)
        _CHECKERS.clear()
    for chk in checkers:
        try:
            chk.close()
        except Exception:      # noqa: BLE001
            pass


atexit.register(shutdown_all)


def _mode_override() -> str:
    """LIVEFIT_MODE=oneshot|pdf forces a fallback layer (tests, and a field escape hatch)."""
    return str(os.environ.get("LIVEFIT_MODE") or "").strip().lower()


def get_checker(preamble: str, root) -> "WarmChecker | OneShotChecker | None":
    """The checker for this preamble: warm when it can run, else one-shot, else None (the PDF
    measurement is then the only exact source)."""
    mode = _mode_override()
    if mode == "pdf":
        return None
    try:
        exe = find_pdflatex()
    except FileNotFoundError:
        return None
    key = _hash(preamble, _exe_id(exe), mode)
    root = Path(root)
    with _REG_LOCK:
        chk = _CHECKERS.get(key)
        if chk is not None:
            _CHECKERS.move_to_end(key)
            return chk
        want_warm = mode != "oneshot" and key not in _WARM_FAILED
    chk = None
    if want_warm:
        try:
            chk = WarmChecker(preamble, root / ".livefit", exe)
            chk.start()
        except Exception:      # noqa: BLE001 - no warm process here: the one-shot is still exact
            with _REG_LOCK:
                _WARM_FAILED.add(key)
            chk = None
    if chk is None:
        chk = OneShotChecker(preamble, root / ".livefit", exe)
        try:
            chk.start()
        except Exception:      # noqa: BLE001
            return None
    with _REG_LOCK:
        _CHECKERS[key] = chk
        while sum(1 for c in _CHECKERS.values() if c.kind == "warm") > MAX_WARM:
            old_key = next(k for k, c in _CHECKERS.items() if c.kind == "warm")
            _CHECKERS.pop(old_key).close()
    return chk


# --------------------------------------------------------------------------- #
# Measuring, with a cache
# --------------------------------------------------------------------------- #

_CACHE: "OrderedDict[tuple, Fit]" = OrderedDict()
_CACHE_MAX = 8192
_CACHE_LOCK = threading.Lock()


def measure_many(chk, items: list[tuple[str, str]]) -> list[Fit]:
    """Measure [(mode, tex)] with ``chk``, answering repeats from the cache."""
    key0 = _hash(chk.preamble)
    out: list[Fit | None] = [None] * len(items)
    todo = []
    with _CACHE_LOCK:
        for i, (mode, tex) in enumerate(items):
            f = _CACHE.get((key0, mode, tex))
            if f is not None:
                _CACHE.move_to_end((key0, mode, tex))
                out[i] = f
            else:
                todo.append(i)
    if todo:
        got = chk.query([items[i] for i in todo])
        with _CACHE_LOCK:
            for i, f in zip(todo, got):
                out[i] = f
                if not f.error:
                    _CACHE[(key0,) + items[i]] = f
            while len(_CACHE) > _CACHE_MAX:
                _CACHE.popitem(last=False)
    return out  # type: ignore[return-value]


def _word_ends(text: str) -> list[int]:
    """Prefix lengths that end on a word boundary, shortest first (the whole text last)."""
    ends = [m.end() for m in re.finditer(r"\S+", text)]
    return ends or [0]


def fit_check(chk, text: str, max_lines: int, bold: bool = False, mode: str = "bullet") -> dict:
    """Does ``text`` set in at most ``max_lines`` lines, with no line running past the margin?
    Returns {lines, max_lines, fits, overfull, room_pt, fit_chars, error}: ``room_pt`` is the
    width left on the last line (line width minus the last line's natural width), ``fit_chars``
    the longest word-boundary prefix of ``text`` that fits (len(text) when it all fits).

    TeX, not this function, decides the line count, so the answer is exact at the fuzzy edge
    where a squeezed line and a comfortable break compete. ``room_pt`` is a guide for a meter,
    not a promise: whether one more character fits is only ever answered by asking again."""
    text = clean_text(text)
    esc = bullet_tex if mode == "bullet" else para_tex
    base = measure_many(chk, [(mode, esc(text, bold))])[0]
    out = {"lines": base.lines, "max_lines": int(max_lines),
           "fits": base.lines <= max_lines and not base.error and not base.overfull,
           "overfull": base.overfull, "room_pt": 0.0, "fit_chars": len(text), "error": base.error}
    if base.error:
        out["fit_chars"] = 0
        return out
    if out["fits"]:
        out["room_pt"] = round(base.room_pt, 2)
        return out
    ends = _word_ends(text)
    lo, hi, best = 0, len(ends) - 1, 0
    while lo <= hi:
        mid = (lo + hi) // 2
        f = measure_many(chk, [(mode, esc(text[:ends[mid]], bold))])[0]
        if f.lines <= max_lines and not f.error and not f.overfull:
            best, lo = ends[mid], mid + 1
        else:
            hi = mid - 1
    out["fit_chars"] = best
    return out


def orig_prefix_len(original: str, clean_len: int) -> int:
    """Map a prefix length of clean_text(original) back to a length of ``original``: the same
    number of words, ending where that word ends in what the person typed or pasted."""
    s = str(original or "")
    clean = clean_text(s)
    if clean_len >= len(clean):
        return len(s)
    words = len(clean[:clean_len].split())
    if words == 0:
        return 0
    count, real, last_end = 0, False, 0
    for idx, ch in enumerate(s + " "):
        if ch.isspace() or _CONTROL.match(ch):
            if real:
                count += 1
                if count == words:
                    return last_end
            real = False
        elif ord(ch) not in _ZERO_WIDTH:
            real, last_end = True, idx + 1
    return len(s)


# --------------------------------------------------------------------------- #
# Fast preview compile: the preamble precompiled into a format
# --------------------------------------------------------------------------- #

_FMT_LOCK = threading.Lock()
_FMT_FAILED: set[str] = set()
FORMATS_KEPT = 2             # each is ~5 MB; the disk this runs on can be nearly full


def _fmt_dir(workdir) -> Path:
    return Path(workdir) / ".livefit" / "fmt"


def format_for(preamble: str, workdir, exe: str | None = None) -> Path | None:
    """The precompiled preamble (mylatexformat) for ``preamble``, built once per (preamble,
    pdflatex) and cached under the work dir. None when it cannot be built here."""
    try:
        exe = exe or find_pdflatex()
    except FileNotFoundError:
        return None
    key = _hash(preamble, _exe_id(exe))
    d = _fmt_dir(workdir)
    fmt = d / f"lf{key}.fmt"
    if fmt.exists():
        return fmt
    if key in _FMT_FAILED:
        return None
    with _FMT_LOCK:
        if fmt.exists():
            return fmt
        d.mkdir(parents=True, exist_ok=True)
        src = d / f"lf{key}.tex"
        src.write_text(preamble + "\n\\end{document}\n", encoding="utf-8")
        try:
            proc = subprocess.run(
                [exe, "-ini", "-interaction=nonstopmode", "-no-shell-escape",
                 f"-jobname=lf{key}", "&pdflatex", "mylatexformat.ltx", src.name],
                cwd=str(d), env=tex_env(exe), capture_output=True, timeout=120,
                **no_window_kwargs())
            ok = proc.returncode == 0 and fmt.exists()
        except Exception:      # noqa: BLE001
            ok = False
        for ext in (".log", ".tex", ".aux", ".out", ".pdf"):
            try:
                (d / f"lf{key}{ext}").unlink()
            except OSError:
                pass
        if not ok:
            _FMT_FAILED.add(key)
            try:
                fmt.unlink()
            except OSError:
                pass
            return None
        # Keep only the newest few formats.
        old = sorted(d.glob("lf*.fmt"), key=lambda p: p.stat().st_mtime, reverse=True)
        for p in old[FORMATS_KEPT:]:
            try:
                p.unlink()
            except OSError:
                pass
        return fmt


def prewarm_format(preamble: str, workdir) -> None:
    """Build the format in the background (the first edit then takes the fast path too)."""
    try:
        exe = find_pdflatex()
    except FileNotFoundError:
        return
    key = _hash(preamble, _exe_id(exe))
    if key in _FMT_FAILED or (_fmt_dir(workdir) / f"lf{key}.fmt").exists():
        return
    threading.Thread(target=format_for, args=(preamble, workdir, exe), name="livefit-format",
                     daemon=True).start()


def fast_compile(tex_source: str, preamble: str, workdir, jobname: str = "resume",
                 timeout: int = 60) -> CompileResult:
    """Compile like compiler.compile_tex, with the preamble loaded from its precompiled format
    (~0.3 s instead of ~0.5 s and up). Falls back to the normal compile when the format cannot
    be built or used. ``result.fast`` says which ran."""
    workdir = Path(workdir)
    fmt = format_for(preamble, workdir) if tex_source.startswith(preamble) else None
    if fmt is None:
        res = compile_tex(tex_source, workdir, jobname=jobname, timeout=timeout)
        res.fast = False
        return res
    exe = find_pdflatex()
    workdir.mkdir(parents=True, exist_ok=True)
    tex_path = workdir / f"{jobname}.tex"
    try:
        tex_path.write_text(tex_source, encoding="utf-8")
    except OSError:
        res = compile_tex(tex_source, workdir, jobname=jobname, timeout=timeout)
        res.fast = False
        return res
    candidate = installing_jobname(jobname)
    cmd = [exe, f"-fmt={fmt.with_suffix('')}", "-interaction=nonstopmode", "-halt-on-error",
           "-no-shell-escape", f"-jobname={candidate}", tex_path.name]
    os_error = None
    try:
        proc = subprocess.run(cmd, cwd=str(workdir), env=tex_env(exe), capture_output=True,
                              text=True, timeout=timeout, **no_window_kwargs())
        rc, stdout = proc.returncode, proc.stdout or ""
    except subprocess.TimeoutExpired:
        rc, stdout = -1, ""
    except OSError as exc:
        rc, os_error, stdout = exc.errno or -1, exc, str(exc)
    from .compiler import parse_fill, parse_log
    log_path = workdir / f"{candidate}.log"
    log = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else stdout
    if rc != 0:
        # A failure is confirmed by the normal compile, so a format problem never reads as the
        # person's text breaking the page.
        res = compile_tex(tex_source, workdir, jobname=jobname, timeout=timeout)
        res.fast = False
        return res
    pages, overfulls, total = parse_log(log)
    candidate_pdf = workdir / f"{candidate}.pdf"
    final_pdf = workdir / f"{jobname}.pdf"
    produced = valid_pdf(candidate_pdf)
    error = compile_error(log, os_error, invalid=not produced)
    installed = None
    if produced:
        try:
            installed = install_pdf(candidate_pdf, final_pdf)
        except PdfInstallError as exc:
            error = str(exc)
    if log_path.exists():
        try:
            log_path.replace(workdir / f"{jobname}.log")
        except OSError:
            pass
    res = CompileResult(ok=installed is not None, returncode=rc, pages=pages, overfulls=overfulls,
                        overfull_count=total, log=log, pdf_path=installed,
                        tex_path=tex_path, fill_ratio=parse_fill(log), error=error)
    res.fast = True
    return res


def clear_formats(workdir) -> None:
    shutil.rmtree(_fmt_dir(workdir), ignore_errors=True)


# --------------------------------------------------------------------------- #
# The page map: every item's line boxes on the compiled page
# --------------------------------------------------------------------------- #

@dataclass
class PageLine:
    text: str
    key: str
    x0: float               # left of the first visible glyph (pt, from the page's left)
    x1: float               # right of the last visible glyph
    text_left: float        # left of the first letter or digit (after a bullet glyph)
    top: float              # top of the line (pt, from the page's TOP)
    bottom: float
    baseline: float         # baseline (pt, from the page's top)


@dataclass
class PageMap:
    width: float
    height: float
    lines: list[PageLine] = field(default_factory=list)


def page_lines(pdf_path) -> PageMap:
    """Every text line on page 1, top to bottom, with its box (top-left origin, points).

    The grouping follows tailoring/linefit.pdf_lines (a new line starts on a line break or a
    baseline drop), with each line's vertical extent from PDFium's loose (font ascent/descent)
    character boxes so every line of a bullet gets the same height."""
    import pypdfium2 as pdfium

    from .linefit import _key
    from .preview import PDFIUM_LOCK

    with PDFIUM_LOCK:
        doc = pdfium.PdfDocument(str(pdf_path))
        try:
            page = doc[0]
            w, h = page.get_size()
            pm = PageMap(width=float(w), height=float(h))
            tp = page.get_textpage()
            n = tp.count_chars()
            cur: list[tuple[str, tuple, tuple]] = []

            def flush():
                vis = [(c, b, lb) for c, b, lb in cur if b[2] > b[0] + 0.05 and not c.isspace()]
                if vis:
                    alnum = [b for c, b, _lb in vis if c.isalnum()]
                    text = "".join(c for c, _b, _lb in cur)
                    base = (alnum or [vis[0][1]])[0][1]
                    tops = [lb[3] for c, _b, lb in vis if c.isalnum()] or [lb[3] for _c, _b, lb in vis]
                    bots = [lb[1] for c, _b, lb in vis if c.isalnum()] or [lb[1] for _c, _b, lb in vis]
                    pm.lines.append(PageLine(
                        text=text.strip(), key=_key(text), x0=vis[0][1][0], x1=vis[-1][1][2],
                        text_left=(alnum[0][0] if alnum else vis[0][1][0]),
                        top=h - max(tops), bottom=h - min(bots), baseline=h - base))
                cur.clear()

            last_y = None
            for i in range(n):
                ch = tp.get_text_range(i, 1)
                box = tp.get_charbox(i)
                if ch in ("\r", "\n"):
                    flush()
                    last_y = None
                    continue
                if last_y is not None and box[2] > box[0] and ch.isalnum() \
                        and (last_y - box[1] > 4.0 or box[1] - last_y > 8.0):
                    flush()
                if box[2] > box[0] and ch.isalnum():
                    last_y = box[1]
                cur.append((ch, box, tp.get_charbox(i, loose=True)))
            flush()
        finally:
            doc.close()
    return pm


def _norm_key(text: str) -> str:
    """The page-matching key for a profile text: letters and digits, with the characters TeX
    turns into something else (T1 quotes, dashes, ligatures) folded away by linefit._key."""
    from .linefit import _key
    return _key(unicodedata.normalize("NFKC", render_text(text)))


def locate(lines: list[PageLine], texts: list[str], prefix: str = "") -> list[tuple[int, int] | None]:
    """For each text, the (first, last) page line it occupies, or None when it is not on the
    page. Lines are claimed once, in order, so a repeated phrase maps to its own lines."""
    used: set[int] = set()
    out: list[tuple[int, int] | None] = []
    for text in texts:
        k = _norm_key(prefix + text if prefix else text)
        hit = None
        if k:
            for i, ln in enumerate(lines):
                if i in used or not ln.key or not k.startswith(ln.key):
                    continue
                if len(ln.key) < min(8, len(k)):
                    continue
                acc, j = ln.key, i
                while len(acc) < len(k) and j + 1 < len(lines) and (j + 1) not in used \
                        and k.startswith(acc + lines[j + 1].key):
                    j += 1
                    acc += lines[j].key
                if acc == k:
                    used.update(range(i, j + 1))
                    hit = (i, j)
                    break
        out.append(hit)
    return out


def line_boxes(pm: PageMap, span: tuple[int, int] | None, bullet: bool = True) -> list[list[float]]:
    """[[x, y, w, h], ...] for the lines of ``span``, top-left origin, points. A bullet's first
    line starts at its text (after the bullet glyph); later lines at their own left edge."""
    if span is None:
        return []
    i, j = span
    out = []
    for n in range(i, j + 1):
        ln = pm.lines[n]
        x = ln.text_left if (bullet and n == i) else ln.x0
        out.append([round(x, 2), round(ln.top, 2), round(max(0.0, ln.x1 - x), 2),
                    round(max(0.0, ln.bottom - ln.top), 2)])
    return out


def field_boxes(pdf_path, groups: list[list[tuple[str, str]]],
                large: set | frozenset = frozenset(),
                sizes_out: dict | None = None) -> dict[str, list[list[float]]]:
    """Where each short field (a name, an employer, a title, a place, a date) sits on page 1.

    ``groups`` is a list of groups; a group is ``[(ref, text), ...]`` whose FIRST item is the
    anchor (an entry's employer, a school). The anchor is the first unclaimed place its words
    appear; the rest of the group are the nearest unclaimed matches after it, so a title or a
    place that repeats down the page ("Creator", "Accra, GH") goes to its own entry. Matching
    is on letters and digits only (linefit._key), as for bullets. Returns ref -> [[x, y, w, h],
    ...] (top-left origin, points), one box per line the field sits on; a field that is not on
    the page is left out.

    A ref in ``large`` (a section heading) only matches type clearly larger than the body's, so
    "Experience" goes to its heading, never to the word inside a bullet above it. ``sizes_out``,
    when given, receives each found ref's font size in points (its first character's)."""
    import pypdfium2 as pdfium

    from .linefit import _key
    from .preview import PDFIUM_LOCK

    chars: list[tuple[float, float, float, float]] = []   # loose box per key character
    sizes: list[float] = []                               # its font size
    key = []
    with PDFIUM_LOCK:
        doc = pdfium.PdfDocument(str(pdf_path))
        try:
            page = doc[0]
            _w, h = page.get_size()
            tp = page.get_textpage()
            for i in range(tp.count_chars()):
                k = _key(tp.get_text_range(i, 1))
                if not k:
                    continue
                b = tp.get_charbox(i)
                if b[2] <= b[0] + 0.05:
                    continue
                lb = tp.get_charbox(i, loose=True)
                box = (b[0], h - lb[3], b[2], h - lb[1])     # x0, top, x1, bottom
                try:
                    size = float(pdfium.raw.FPDFText_GetFontSize(tp, i))
                except Exception:  # noqa: BLE001 - no size: never counts as large
                    size = 0.0
                for c in k:
                    key.append(c)
                    chars.append(box)
                    sizes.append(size)
        finally:
            doc.close()
    text = "".join(key)
    claimed = [False] * len(text)

    body = sorted(sizes)[len(sizes) // 2] if sizes else 0.0

    def find(want: str, start: int, big: bool = False) -> int:
        at = text.find(want, start)
        while at >= 0 and (any(claimed[at:at + len(want)])
                           or (big and min(sizes[at:at + len(want)]) < body * 1.15)):
            at = text.find(want, at + 1)
        return at

    def boxes(at: int, n: int) -> list[list[float]]:
        rows: list[list[float]] = []
        for x0, top, x1, bot in chars[at:at + n]:
            if rows and abs(rows[-1][1] - top) < 3.0 and x0 >= rows[-1][0] - 1.0:
                r = rows[-1]
                r[2] = max(r[2], x1); r[1] = min(r[1], top); r[3] = max(r[3], bot)
            else:
                rows.append([x0, top, x1, bot])
        return [[round(x0, 2), round(top, 2), round(max(0.0, x1 - x0), 2), round(max(0.0, bot - top), 2)]
                for x0, top, x1, bot in rows]

    out: dict[str, list[list[float]]] = {}
    for group in groups:
        base = 0
        for gi, (ref, value) in enumerate(group):
            want = _norm_key(value)
            if len(want) < 2:
                continue
            big = ref in large
            at = find(want, base if gi else 0, big)
            if at < 0 and gi:
                at = find(want, 0, big)
            if at < 0:
                if gi == 0:
                    base = 0
                continue
            for j in range(at, at + len(want)):
                claimed[j] = True
            out[ref] = boxes(at, len(want))
            if sizes_out is not None:
                sizes_out[ref] = round(sizes[at], 2)
            if gi == 0:
                base = at
    return out


def baseline_from_page(pm: PageMap, default: float = 12.0) -> float:
    """The body's baseline skip read off the page (the most common gap between baselines), for
    when no TeX check runs."""
    from collections import Counter
    gaps = Counter(round(b.baseline - a.baseline, 1) for a, b in zip(pm.lines, pm.lines[1:])
                   if 6.0 < b.baseline - a.baseline < 20.0)
    return float(gaps.most_common(1)[0][0]) if gaps else default


def right_edge(pm: PageMap) -> float:
    from .linefit import _edge
    return _edge([ln.x1 for ln in pm.lines], "right") if pm.lines else 0.0


# --------------------------------------------------------------------------- #
# Page fill and section rules
# --------------------------------------------------------------------------- #

_FILL = re.compile(r"TAILORFILL=([\d.]+)pt:([\d.]+)pt")


# A bullet never becomes a paragraph: typing may grow it to this many lines at most, however much
# free room the page has. A bullet already longer (the person's own text) keeps its lines.
BULLET_MAX_LINES = 2


def allowed_lines(budget_lines: int, free_lines: int = 0) -> int:
    """The most lines a bullet may take: what it has now, plus the page's free lines, but never
    grown past BULLET_MAX_LINES (and never less than it has now)."""
    budget, free = int(budget_lines), max(0, int(free_lines))
    return max(budget, min(budget + free, BULLET_MAX_LINES))


def fill_from_log(log: str, baselineskip: float, fill_ratio: float | None = None,
                  text_height: float = 0.0) -> dict:
    """{used_pt, total_pt, free_lines} from the compile's TAILORFILL probe. A page restored from
    storage keeps its fill ratio but not its log: then ``fill_ratio`` x ``text_height`` stands in.
    Unknown reads as no free line (the safe side)."""
    found = _FILL.findall(log or "")
    if found:
        used, total = float(found[-1][0]), float(found[-1][1])
    elif fill_ratio is not None and text_height > 0:
        used, total = float(fill_ratio) * text_height, text_height
    else:
        return {"used_pt": None, "total_pt": None, "free_lines": 0}
    free = int(max(0.0, total - used) // baselineskip) if baselineskip > 0 else 0
    return {"used_pt": round(used, 2), "total_pt": round(total, 2), "free_lines": free}


SECTION_KEYS = ("summary", "education", "skills", "projects", "experience", "extracurricular",
                "certifications", "interests")
_DEFAULT_LABELS = {"summary": "Summary", "education": "Education", "skills": "Skills",
                   "projects": "Projects", "experience": "Experience",
                   "extracurricular": "Extracurricular",
                   "certifications": "Licenses & Certifications",
                   "interests": "Additional Information"}

# The smallest real block each section prints, for "how many lines would adding it need".
_SAMPLE = {
    "summary": {"summary": "Analyst with five years of reporting and forecasting work for "
                           "finance and operations teams, building dashboards and models."},
    "education": {"education": [{"school": "State University", "location": "City, ST",
                                 "degree": "Bachelor of Science", "date": "May 2020"}]},
    "skills": {"skills": {"Tools": "SQL, Python, Excel"}},
    "projects": {"projects": [{"org": "Project", "bullets": ["Built a small tool for a team."]}]},
    "experience": {"experience": [{"org": "Company", "location": "City, ST", "roles": [
        {"title": "Analyst", "dates": "2020 - 2022", "bullets": ["Did one thing well."]}]}]},
    "extracurricular": {"extracurricular": [{"title": "Club Member", "date": "2021",
                                             "bullets": ["Organised events."]}]},
    "certifications": {"certifications": ["Certified Professional"]},
    "interests": {"interests": "Chess, hiking"},
}
# Used when no TeX check can run: heading (large) + rule + one entry line + one bullet + space.
_EST_FALLBACK = {"summary": 5, "education": 5, "skills": 4, "projects": 5, "experience": 6,
                 "extracurricular": 5, "certifications": 4, "interests": 3}


def _unlatex(label: str) -> str:
    return str(label or "").replace("\\&", "&").replace("\\%", "%").strip()


def section_label(key: str, headings: dict | None) -> str:
    h = (headings or {}).get(key)
    if key == "interests" and not h:
        h = (headings or {}).get("additional")
    return _unlatex(h) if h else _DEFAULT_LABELS.get(key, key.title())


def section_present(key: str, used: dict, sections) -> bool:
    """Does the page print ``key`` (a non-empty block)?"""
    from .assembler import _SECTION_RENDERERS, normalize_profile
    order = list(sections or ())
    if key not in order:
        return False
    if key == "interests":
        from .assembler import interests_line
        return bool(interests_line(normalize_profile(used), "extracurricular" not in order))
    r = _SECTION_RENDERERS.get(key)
    try:
        return bool(r and r(normalize_profile(used)).strip())
    except Exception:      # noqa: BLE001
        return False


def estimate_section_lines(chk, key: str, headings: dict | None, baselineskip: float) -> int:
    """Lines an absent section would need at its smallest (heading, rule, one entry), measured
    by TeX when a checker runs, else a fixed estimate."""
    if chk is None or baselineskip <= 0:
        return _EST_FALLBACK.get(key, 5)
    from .assembler import _HEADINGS, _SECTION_RENDERERS, _additional, normalize_profile
    token = _HEADINGS.set(dict(headings or {}))
    try:
        prof = normalize_profile(dict(_SAMPLE.get(key) or {}))
        r = _additional if key == "interests" else _SECTION_RENDERERS.get(key)
        tex = r(prof) if r else ""
    finally:
        _HEADINGS.reset(token)
    tex = " ".join(tex.replace("\n\n", " \\par ").split())
    if not tex:
        return _EST_FALLBACK.get(key, 5)
    try:
        f = measure_many(chk, [("height", tex)])[0]
    except Exception:      # noqa: BLE001
        return _EST_FALLBACK.get(key, 5)
    if f.error or f.last_pt <= 0:
        return _EST_FALLBACK.get(key, 5)
    import math
    return max(1, math.ceil(f.last_pt / baselineskip - 0.05))


def section_rules(manifest: dict | None, used: dict, *, sections=None, headings=None, chk=None,
                  baselineskip: float = 12.0, free_lines: int = 0) -> list[dict]:
    """Which sections the template allows and requires, which the page prints, and how many lines
    each absent allowed section would need: [{key, label, present, allowed, required, est_lines,
    reason}]."""
    m = manifest or {}
    order = list(sections or m.get("sections") or ())
    required = set(m.get("required_sections") or ())
    heads = headings if headings is not None else (m.get("headings") or {})
    keys = order + [k for k in SECTION_KEYS if k not in order]
    out = []
    for key in keys:
        allowed = key in order
        present = allowed and section_present(key, used, order)
        label = section_label(key, heads)
        est = 0 if present else estimate_section_lines(chk if allowed else None, key, heads,
                                                       baselineskip)
        if not allowed:
            reason = f"This template doesn't have a {label} section."
        elif present and key in required:
            reason = f"{label} is required on this template."
        elif present:
            reason = ""
        elif est > free_lines:
            reason = (f"{label} needs about {est} lines; the page has "
                      f"{free_lines if free_lines else 'no'} free line{'' if free_lines == 1 else 's'}.")
        else:
            reason = f"{label} fits: it needs about {est} lines."
        out.append({"key": key, "label": label, "present": bool(present), "allowed": allowed,
                    "required": key in required, "est_lines": int(est), "reason": reason})
    return out


# --------------------------------------------------------------------------- #
# Bullets on the page, in page order
# --------------------------------------------------------------------------- #

def item_key(*parts) -> str:
    """A matching key for a bullet: its section, its entry and its words (letters and digits
    only), so the stored text, the rendered text and the PDF's text compare equal."""
    from .linefit import _key
    return "|".join(_key(render_text(p)) for p in parts)


def page_bullets(used: dict, sections=None) -> list[dict]:
    """Every bullet the page prints, in page order, as the renderer sees it (after
    normalize_profile): {section, org, title, index, text, key}. ``index`` is the bullet's
    position in its role (0-based), ``text`` the words printed, ``key`` an item_key."""
    import copy as _copy

    from .assembler import _real_entry, normalize_profile
    prof = normalize_profile(_copy.deepcopy(used or {}))
    order = list(sections) if sections else ["projects", "experience", "extracurricular"]
    out = []
    for sec in order:
        if sec in ("projects", "experience"):
            for e in prof.get(sec) or []:
                if not isinstance(e, dict):
                    continue
                org = str(e.get("org") or e.get("name") or e.get("title") or "").strip()
                roles = e.get("roles") if isinstance(e.get("roles"), list) and e.get("roles") else [e]
                for r in roles:
                    bl = r.get("bullets") if isinstance(r, dict) else None
                    for i, b in enumerate(bl or []):
                        if str(b).strip():
                            out.append({"section": sec, "org": org,
                                        "title": str(r.get("title") or "").strip(),
                                        "index": i, "text": str(b),
                                        "key": item_key(sec, org, b)})
        elif sec == "extracurricular":
            for it in prof.get(sec) or []:
                if not isinstance(it, dict) or not _real_entry(it):
                    continue
                org = str(it.get("title") or "").strip()
                for i, b in enumerate(it.get("bullets") or []):
                    if str(b).strip():
                        out.append({"section": sec, "org": org, "title": "", "index": i,
                                    "text": str(b), "key": item_key(sec, org, b)})
    return out
