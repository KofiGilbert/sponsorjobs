"""The county a US ZIP code lies in, for a form's County box (2026-12-24).

AutoZone's Oracle form got County "DuPage" for a Chicago 60615 address (Cook County). A county is
never guessed: it comes from the person's own ZIP code through the US Census Bureau's 2020 ZCTA to
County Relationship File (public domain, NOTICES.md), kept in seed/zip_county.tsv.gz as
``zip<TAB>state<TAB>county`` for each ZIP whose land lies at least 90% in one county. A ZIP split
more evenly, a ZIP outside the table, or a state that does not match gives "" and the box is the
person's to answer.
"""
from __future__ import annotations

import gzip
import re
from functools import lru_cache
from pathlib import Path

TABLE = Path(__file__).resolve().parents[1] / "seed" / "zip_county.tsv.gz"


@lru_cache(maxsize=1)
def _table() -> dict[str, tuple[str, str]]:
    out: dict[str, tuple[str, str]] = {}
    try:
        with gzip.open(TABLE, "rt", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("#"):
                    continue
                parts = line.rstrip("\n").split("\t")
                if len(parts) == 3:
                    out[parts[0]] = (parts[1], parts[2])
    except OSError:
        return {}
    return out


def county_for(zip_code: str, state: str = "") -> str:
    """The county name ("Cook") for a US ZIP code, else "". A two-letter ``state``, when given,
    must match the table's (a full state name is not checked)."""
    m = re.match(r"^\s*(\d{5})(?:-\d{4})?\s*$", str(zip_code or ""))
    if not m:
        return ""
    hit = _table().get(m.group(1))
    if not hit:
        return ""
    st = str(state or "").strip().upper()
    if len(st) == 2 and st != hit[0]:
        return ""
    return hit[1]
