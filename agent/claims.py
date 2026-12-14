"""Two checks the resume chat and the applicant brain share, moved here from the Telegram
assistant (notify/assistant.py) on 2026-12-11, unchanged, when Telegram was removed:

* ``carries_eeo``: does a message state a self-identification answer? Such a message never
  reaches the model (docs/applicant-brain.md, section 9).
* ``_CLAIM`` / ``_NEG``: a sentence that claims the chat saved or changed something, and the
  negations that make it not a claim (agent/resume_chat.py ``honest``).
"""

from __future__ import annotations

import re

from autoapply import eeo as EEO

_SPLIT = re.compile(r"[\n,;/]|\b\d{1,2}\s*[.):]|\.\s+")


def carries_eeo(text: str) -> bool:
    """Does this text state a self-identification answer ("Male", "Black or African American",
    "No disability", "Not a veteran")? Such a message never goes to the model."""
    t = str(text or "")
    if not t.strip():
        return False
    for seg in _SPLIT.split(t):
        seg = seg.strip(" .:-")
        if not seg or len(seg) > 80:
            continue
        if (EEO.gender_class(seg) not in (None, "decline") or EEO.race_class(seg)
                or (re.search(r"disab", seg, re.I)
                    and EEO.value_class("@disability", seg) not in (None, "decline"))
                or (re.search(r"veteran", seg, re.I)
                    and EEO.value_class("@veteran", seg) not in (None, "decline"))
                or EEO.orientation_class(seg) not in (None, "decline")
                or (re.search(r"\b(trans|cis) ?gender\b", seg, re.I)
                    and EEO.yes_no_class("@transgender", seg) not in (None, "decline"))
                or (re.search(r"first[- ]?gen(eration)? professional", seg, re.I)
                    and EEO.yes_no_class("@first_gen", seg) not in (None, "decline"))):
            return True
    return False


_NEG = re.compile(r"\b(can['’]?t|cannot|can not|don['’]?t|do not|won['’]?t|will not|unable|not able|"
                  r"isn['’]?t|aren['’]?t|wasn['’]?t|weren['’]?t|haven['’]?t|have not|hasn['’]?t|nothing|"
                  r"never|no way|not)\b", re.I)
_PAST = (r"saved|noted|remembered|stored|recorded|logged|uploaded|updated|changed|added|filed|kept|"
         r"captured|registered|written down|jotted")
_BASE = r"save|note|remember|store|record|log|upload|update|change|add|keep|file|capture|register|jot"
_ING = r"saving|noting|remembering|storing|recording|logging|uploading|updating|changing|adding|keeping|filing"
_GAP = r"(?:(?!(?:help|show|tell|let|walk|guide|explain|can|could|would|need)\b)\w+\s+){0,2}?"
_CLAIM = re.compile(
    rf"\b(?:i['’]?ve|i have|we['’]?ve|we have|i|we)\s+(?:just\s+|already\s+|also\s+|now\s+)?(?:{_PAST})\b"
    rf"|\b(?:i['’]?ll|i will|i['’]?m going to|i am going to|we['’]?ll|we will|let me)\s+{_GAP}(?:{_BASE})\b"
    rf"|\b(?:i['’]?m|i am|we['’]?re|we are)\s+(?:now\s+|also\s+|just\s+)?(?:{_ING})\b"
    r"|\bon (?:file|record)\b|\b(?:been|is|are|now|all|got)\s+(?:saved|noted|stored|recorded|added|updated|uploaded)\b"
    r"|\bgot (?:it|them|that|those|this|these) (?:down|noted|saved)\b|\bnoted\b|\bsaved\b",
    re.I)
