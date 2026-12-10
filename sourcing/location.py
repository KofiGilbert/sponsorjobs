"""Location text cleanup shared by every job source.

Some employers type map coordinates into their ATS location field, so a board row reads
"Reading, PA 19602 | 40.330960933 | -75.918752301". People never want to see latitude and
longitude, so they are dropped wherever a job is saved or published.
"""

from __future__ import annotations

import re

# A bare coordinate: a signed number with 3 or more decimals (street numbers and zip codes
# never carry decimals, so this cannot eat a real address part).
_COORD = re.compile(r"^[+-]?\d{1,3}\.\d{3,}$")
# A lat/lon pair at the end, with or without brackets: "Reading, PA (40.3309, -75.9187)".
_TAIL_PAIR = re.compile(r"[\s,;|(\[]*[+-]?\d{1,2}\.\d{3,}\s*[,;/ ]\s*[+-]?\d{1,3}\.\d{3,}\s*[)\]]?\s*$")


def clean_location(loc) -> str:
    """The location with any map coordinates removed; other text is kept as it was."""
    s = str(loc or "").strip()
    if not s:
        return ""
    if "|" in s:
        parts = [p.strip() for p in s.split("|")]
        kept = [p for p in parts if p and not _COORD.match(p)]
        if len(kept) != len([p for p in parts if p]):
            s = " | ".join(kept)
    s = _TAIL_PAIR.sub("", s).strip()
    return s.strip(" |,;")
