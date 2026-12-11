"""A typed reply to the agent's open question, as the bar sends it, for the ask tests.

The newest open question that is not parked takes the reply; else the one parked question, and
only when the text answers it. Returns the reply line the bar shows, or None when no question
took the text. The reading itself is ui/app.py ``_ask_take_reply``, the same as the bar's.
"""
from __future__ import annotations


def reply(mod, text: str):
    with mod._ASKS_LOCK:
        open_ = [a for a in mod._ASKS.values() if a.get("open", True) and not mod._ask_done(a)]
        live = [a for a in open_ if not a.get("parked")]
        parked = [a for a in open_ if a.get("parked")]
        aid = live[-1]["id"] if live else (parked[0]["id"] if len(parked) == 1 else None)
        is_parked = not live and aid is not None
    if aid is None:
        return None
    msg, done = mod._ask_take_reply(aid, str(text or "").strip(), parked=is_parked)
    if is_parked and done and msg is not None:
        return mod._parked_reply(aid, msg)
    return msg
