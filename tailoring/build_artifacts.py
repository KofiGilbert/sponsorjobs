from __future__ import annotations

import json
import re
from pathlib import Path

_INTERMEDIATE = re.compile(
    r"^(?P<session>.+)-(?:fit\d+\w*|plan\d*|polish|check|live|fill|full|restore|tidy|dedupe|"
    r"kwbase|install-[0-9a-f]+)\.(?:aux|log|out|pdf|tex)$"
)
_BASE_SIDE = re.compile(r"^(?P<session>cv[0-9a-f]{8})\.(?:aux|log|out)$")
_PATH_KEYS = {"pdf", "pdf_path", "cv_path", "cv_pdf_path", "resume_path", "path", "file", "file_path"}


def _remember(value, workdir: Path, kept: set[Path]) -> None:
    if not isinstance(value, (str, Path)) or not str(value).strip():
        return
    raw = Path(value)
    path = raw if raw.is_absolute() else workdir / raw.name
    try:
        if path.parent.resolve() == workdir.resolve():
            kept.add(path)
    except OSError:
        pass


def _record_paths(value, workdir: Path, kept: set[Path]) -> None:
    if isinstance(value, dict):
        for key, item in value.items():
            if key in _PATH_KEYS:
                _remember(item, workdir, kept)
            else:
                _record_paths(item, workdir, kept)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _record_paths(item, workdir, kept)


def _protected(workdir: Path, records, live) -> set[Path]:
    kept: set[Path] = set()
    for record in records:
        rid = record.get("id")
        if rid is not None:
            for name in (f"cv-{rid}.pdf", f"cover-{rid}.pdf", f"cv-{rid}-pending.pdf"):
                kept.add(workdir / name)
        _remember(record.get("pdf_path"), workdir, kept)
        data = record.get("data") or {}
        if isinstance(data, str):
            try:
                data = json.loads(data or "{}")
            except ValueError:
                data = {}
        _record_paths(data, workdir, kept)
    if live is not None:
        jobname = str(getattr(live, "jobname", "") or "")
        if jobname:
            kept.update((workdir / f"{jobname}.pdf", workdir / f"{jobname}.tex"))
        assembled = getattr(live, "assembled", None)
        for obj in (assembled, getattr(assembled, "compile", None)):
            for attr in ("pdf_path", "tex_path"):
                _remember(getattr(obj, attr, None), workdir, kept)
    return kept


def prune_resume_builds(workdir, records=(), live=None) -> int:
    workdir = Path(workdir)
    try:
        files = [p for p in workdir.iterdir() if p.is_file()]
    except OSError:
        return 0
    kept = _protected(workdir, records, live)
    current = {}
    for path in files:
        if path.suffix == ".pdf":
            try:
                current[path.stem] = path.stat().st_mtime
            except OSError:
                pass
    removed = 0
    for path in files:
        if path in kept:
            continue
        match = _INTERMEDIATE.fullmatch(path.name) or _BASE_SIDE.fullmatch(path.name)
        if match is None:
            continue
        built = current.get(match.group("session"))
        if built is None:
            continue
        try:
            if path.stat().st_mtime < built:
                path.unlink()
                removed += 1
        except OSError:
            pass
    return removed
