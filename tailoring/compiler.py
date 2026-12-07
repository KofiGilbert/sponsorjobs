r"""Compile a .tex to PDF and extract the three success signals (CLAUDE.md §8/§9).

Exit code 0 is NOT proof of success. After every compile we read the log for:

1. exit code,
2. page count (must stay 1),
3. Overfull \hbox warnings (no *new* ones versus the baseline).

The self-heal loop consumes these. This module only compiles and reports; it
makes no accept/reject decision itself.
"""

from __future__ import annotations

import errno
import os
import re
import shutil
import subprocess
import sys
import uuid
from dataclasses import dataclass, field
from pathlib import Path

# "Output written on resume.pdf (1 page, 12345 bytes)."
_PAGES = re.compile(r"Output written on .*?\((\d+)\s+pages?", re.IGNORECASE | re.DOTALL)
# "Overfull \hbox (12.3pt too wide) in paragraph at lines 84--86"
_OVERFULL = re.compile(
    r"Overfull \\hbox \(([\d.]+)pt too wide\).*?at lines (\d+)--(\d+)",
    re.DOTALL,
)
# Some overfull lines omit the line range (e.g. in \hbox alignment); catch them
# too so counts stay honest.
_OVERFULL_ANY = re.compile(r"Overfull \\hbox")
# "TAILORFILL=760.60461pt:775.05315pt" — the document reporting how much of the text
# block its content actually occupies (emitted from the body; see assembler._FILL_PROBE).
_FILL = re.compile(r"TAILORFILL=([\d.]+)pt:([\d.]+)pt")


def no_window_kwargs() -> dict:
    """subprocess kwargs that keep Windows from flashing a console window.

    pdflatex, pdftoppm and ghostscript are all CONSOLE programs. When the parent has a
    console of its own (a dev run in a terminal) they quietly borrow it. Once the app is
    packaged with console=False it has none, so Windows gives each child its OWN window:
    opening Templates renders four previews and four black boxes flash across the screen
    and vanish. Nothing is broken, and it looks completely broken, which for a commercial
    app is the same thing.

    CREATE_NO_WINDOW is Windows-only and must never be passed elsewhere, so this returns
    an empty dict off Windows rather than making every call site remember that.
    """
    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    return {}


# The LaTeX that ships inside the installers (packaging/install_tinytex.py): a TinyTeX, i.e.
# TeX Live's own pdflatex with only the packages the templates use. The release workflow puts
# it in a folder called this, next to the frozen engine executable:
#   macOS:   SponsorJobs.app/Contents/Resources/engine/tinytex/bin/universal-darwin/pdflatex
#   Windows: <install dir>\resources\engine\tinytex\bin\windows\pdflatex.exe
BUNDLED_TEX_DIRNAME = "tinytex"

# Variables that point kpathsea at ANOTHER TeX tree. A bundled pdflatex finds its own tree from
# its own location; one of these left over from a person's TeX install would mix the two.
_TEX_TREE_VARS = ("TEXMFCNF", "TEXMFROOT", "TEXMFDIST", "TEXMFMAIN", "TEXMFLOCAL",
                  "TEXMFSYSVAR", "TEXMFSYSCONFIG", "TEXMFVAR", "TEXMFCONFIG", "TEXMFHOME",
                  "TEXINPUTS", "TFMFONTS", "T1FONTS", "ENCFONTS", "TEXFONTMAPS")


def bundled_tex_roots() -> list[Path]:
    """Where a bundled TinyTeX can be: beside the frozen engine, and in its data folder.

    Only a frozen (installed) engine has one. sys.executable is resources/engine/SponsorJobs
    (.exe) on both OSes; PyInstaller's data folder (_MEIPASS, engine/_internal) is checked too.
    """
    if not getattr(sys, "frozen", False):
        return []
    roots = [Path(sys.executable).parent / BUNDLED_TEX_DIRNAME]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        roots.append(Path(meipass) / BUNDLED_TEX_DIRNAME)
    return roots


def bundled_pdflatex(roots: list[Path] | None = None) -> str | None:
    """The bundled pdflatex, or None. TinyTeX keeps it in bin/<platform>/ (universal-darwin,
    windows, x86_64-linux, ...), one platform folder per install."""
    name = "pdflatex.exe" if sys.platform == "win32" else "pdflatex"
    for root in bundled_tex_roots() if roots is None else roots:
        bindir = root / "bin"
        if not bindir.is_dir():
            continue
        for plat in sorted(bindir.iterdir()):
            exe = plat / name
            if exe.is_file():
                return str(exe)
    return None


def is_bundled(exe: str) -> bool:
    """True when ``exe`` lives inside a bundled TinyTeX."""
    try:
        p = Path(exe).absolute()
    except OSError:
        return False
    for root in bundled_tex_roots():
        try:
            p.relative_to(root.absolute())
            return True
        except ValueError:
            continue
    return False


def find_pdflatex() -> str:
    """Locate a pdflatex executable.

    Order: the PDFLATEX env var (an explicit override, for development and tests), then the
    LaTeX bundled inside the installed app, then the system's (PATH and the standard install
    folders). An installed app therefore always renders with the TeX it shipped with, the
    same on every machine, and a dev checkout keeps using the developer's own TeX.
    """
    env = os.environ.get("PDFLATEX")
    if env and Path(env).exists():
        return env
    bundled = bundled_pdflatex()
    if bundled:
        return bundled
    found = shutil.which("pdflatex")
    if found:
        return found
    # Standard install locations that are often NOT on PATH. An app opened from the macOS
    # Finder/Dock inherits launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin), so a
    # perfectly good MacTeX or Homebrew TeX is invisible to shutil.which there.
    candidates = [
        # MiKTeX per-user install on Windows.
        Path(os.environ.get("LOCALAPPDATA", ""))
        / "Programs" / "MiKTeX" / "miktex" / "bin" / "x64" / "pdflatex.exe",
        # MacTeX / BasicTeX (the texbin symlink always points at the active TeX year).
        Path("/Library/TeX/texbin/pdflatex"),
        # Homebrew TeX Live: Apple Silicon, then Intel.
        Path("/opt/homebrew/bin/pdflatex"),
        Path("/usr/local/bin/pdflatex"),
        # Linux distro packages.
        Path("/usr/bin/pdflatex"),
    ]
    for c in candidates:
        if c.exists():
            return str(c)
    raise FileNotFoundError(
        "pdflatex not found. Install MiKTeX (Windows), MacTeX (macOS), or TeX Live, "
        "or set the PDFLATEX env var."
    )


def tex_env(exe: str) -> dict | None:
    """The environment to run ``exe`` in, or None to inherit ours unchanged.

    pdflatex spawns helpers (kpsewhich, mktextfm, ...) by name, so its own bin dir goes first
    on PATH whenever it is not already the pdflatex PATH finds: a Finder-launched macOS app
    has no TeX on PATH at all, and a bundled TeX must never pick up the system's helpers.
    A bundled TeX also drops the variables that would point it at another TeX tree.
    """
    exe_dir = os.path.dirname(exe)
    on_path = shutil.which("pdflatex")
    bundled = is_bundled(exe)
    own_path = bool(exe_dir) and (on_path is None or os.path.dirname(on_path) != exe_dir)
    if not bundled and not own_path:
        return None
    env = dict(os.environ)
    if bundled:
        for var in _TEX_TREE_VARS:
            env.pop(var, None)
    if own_path:
        env["PATH"] = exe_dir + os.pathsep + env.get("PATH", "")
    return env


@dataclass
class Overfull:
    points: float
    line_start: int
    line_end: int

    def key(self) -> tuple[int, int]:
        return (self.line_start, self.line_end)


@dataclass
class CompileResult:
    ok: bool                       # exit code 0 AND a valid PDF was installed
    returncode: int
    pages: int | None
    overfulls: list[Overfull] = field(default_factory=list)
    overfull_count: int = 0        # includes any that lacked a line range
    log: str = ""
    pdf_path: Path | None = None
    tex_path: Path | None = None
    fill_ratio: float | None = None  # ONLY meaningful when pages == 1; see parse_fill
    error: str = ""

    @property
    def overfull_keys(self) -> set[tuple[int, int]]:
        return {o.key() for o in self.overfulls}


def parse_log(log: str) -> tuple[int | None, list[Overfull], int]:
    """Return (pages, overfulls-with-line-ranges, total-overfull-count)."""
    pages_matches = _PAGES.findall(log)
    pages = int(pages_matches[-1]) if pages_matches else None
    overfulls = [
        Overfull(points=float(pt), line_start=int(a), line_end=int(b))
        for pt, a, b in _OVERFULL.findall(log)
    ]
    total = len(_OVERFULL_ANY.findall(log))
    return pages, overfulls, total


def parse_fill(log: str) -> float | None:
    """Return the fraction of the text block the content occupies, or None if unprobed.

    This is what separates "fits on one page" from "fills one page". Exit code 0, one
    page, and no overfull are all still true of a half-empty CV, which is how half pages
    shipped (CLAUDE.md §8, memory complete-cv-fills-page).

    CAUTION: \\pagetotal reports the height of the LAST page only, so on a multi-page
    run this returns that final page's fill, not the document's. Callers MUST check
    ``pages == 1`` before trusting it.
    """
    found = _FILL.findall(log)
    if not found:
        return None
    used, available = float(found[-1][0]), float(found[-1][1])
    if available <= 0:
        return None
    return used / available


DISK_FULL_ERROR = "Your disk is full. Free some space and try again."
PDF_BUILD_ERROR = "The PDF could not be built. Your previous PDF was kept."
_DISK_FULL_LOG = re.compile(
    r"no space left on device|disk (?:is )?full|(?:could not|can['’]?t|cannot|unable to|failed to) write",
    re.IGNORECASE,
)


class PdfInstallError(RuntimeError):
    pass


def valid_pdf(path: str | os.PathLike) -> bool:
    path = Path(path)
    try:
        size = path.stat().st_size
        if size < 8:
            return False
        with path.open("rb") as f:
            if f.read(4) != b"%PDF":
                return False
            f.seek(max(0, size - 2048))
            return b"%%EOF" in f.read()
    except OSError:
        return False


def compile_error(log: str = "", exc: BaseException | None = None, invalid: bool = False) -> str:
    if (isinstance(exc, OSError) and exc.errno == errno.ENOSPC) or _DISK_FULL_LOG.search(log or ""):
        return DISK_FULL_ERROR
    return PDF_BUILD_ERROR if invalid else ""


def installing_jobname(jobname: str) -> str:
    return f"{jobname}-install-{uuid.uuid4().hex[:12]}"


def install_pdf(src: str | os.PathLike, dst: str | os.PathLike) -> Path:
    src, dst = Path(src), Path(dst)
    if not valid_pdf(src):
        raise PdfInstallError(PDF_BUILD_ERROR)
    if src == dst:
        return dst
    try:
        os.replace(src, dst)
    except OSError as exc:
        raise PdfInstallError(compile_error(exc=exc, invalid=True)) from exc
    return dst


def copy_pdf(src: str | os.PathLike, dst: str | os.PathLike) -> Path:
    src, dst = Path(src), Path(dst)
    tmp = dst.with_name(f"{dst.stem}.install-{uuid.uuid4().hex}{dst.suffix}")
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, tmp)
        return install_pdf(tmp, dst)
    except PdfInstallError:
        raise
    except OSError as exc:
        raise PdfInstallError(compile_error(exc=exc, invalid=True)) from exc
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass


def compile_tex(
    tex_source: str,
    workdir: str | os.PathLike,
    jobname: str = "resume",
    timeout: int = 120,
    pdflatex: str | None = None,
) -> CompileResult:
    """Write ``tex_source`` into ``workdir`` and run pdflatex once.

    A single pass is enough for this single-page template (no TOC / refs). The
    caller (self-heal loop) may recompile with adjusted content.
    """
    workdir = Path(workdir)
    tex_path = workdir / f"{jobname}.tex"
    try:
        workdir.mkdir(parents=True, exist_ok=True)
        tex_path.write_text(tex_source, encoding="utf-8")
    except OSError as exc:
        return CompileResult(ok=False, returncode=exc.errno or -1, pages=None,
                             log=str(exc), pdf_path=None, tex_path=tex_path,
                             error=compile_error(exc=exc, invalid=True))

    exe = pdflatex or find_pdflatex()
    candidate = installing_jobname(jobname)
    cmd = [
        exe,
        "-interaction=nonstopmode",
        "-halt-on-error",
        f"-jobname={candidate}",
        # MiKTeX: install missing packages automatically, no prompt.
        "--enable-installer",
        str(tex_path.name),
    ]
    env = tex_env(exe)   # its own bin dir first on PATH; see the helper
    os_error = None
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(workdir),
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
            **no_window_kwargs(),   # no black box flashing on screen; see the helper
        )
        returncode = proc.returncode
        stdout = proc.stdout or ""
    except subprocess.TimeoutExpired as exc:
        returncode = -1
        stdout = (exc.stdout or b"").decode("utf-8", "replace") if isinstance(
            exc.stdout, bytes
        ) else (exc.stdout or "")
    except OSError as exc:
        returncode, os_error, stdout = exc.errno or -1, exc, str(exc)

    # pdflatex writes the authoritative log beside the intermediate PDF; prefer it.
    candidate_log = workdir / f"{candidate}.log"
    log = ""
    try:
        if candidate_log.exists():
            log = candidate_log.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        os_error = os_error or exc
    if not log:
        log = stdout

    pages, overfulls, total = parse_log(log)
    candidate_pdf = workdir / f"{candidate}.pdf"
    final_pdf = workdir / f"{jobname}.pdf"
    produced = valid_pdf(candidate_pdf)
    ok = returncode == 0 and produced
    error = compile_error(log, os_error, invalid=returncode == 0 and not produced)
    if ok:
        try:
            install_pdf(candidate_pdf, final_pdf)
        except PdfInstallError as exc:
            ok, error = False, str(exc)
    for ext in (".log", ".aux", ".out"):
        side = workdir / f"{candidate}{ext}"
        if side.exists():
            try:
                os.replace(side, workdir / f"{jobname}{ext}")
            except OSError:
                pass
    try:
        candidate_pdf.unlink(missing_ok=True)
    except OSError:
        pass

    return CompileResult(
        ok=ok,
        returncode=returncode,
        pages=pages,
        overfulls=overfulls,
        overfull_count=total,
        log=log,
        pdf_path=final_pdf if ok else None,
        tex_path=tex_path,
        fill_ratio=parse_fill(log),
        error=error,
    )
