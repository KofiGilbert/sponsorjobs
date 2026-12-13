"""(2026-12-12, Walmart) A page that asks "Leave site?" before it unloads kept the pane on it with no
word (Electron cancels the move unless someone allows it). The app's own fill or agent leaves; any
other move asks the person, as Chrome does (shell-electron/main.js, the pane's will-prevent-unload)."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_the_pane_asks_before_leaving_a_page_that_holds_it():
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    i = main.index('wc.on("will-prevent-unload"')
    body = main[i:i + 600]
    assert "if (appDriving()) { e.preventDefault(); return; }" in body
    assert "dialog.showMessageBoxSync(win" in body and '"Leave this page?"' in body
    assert "if (pick === 0) e.preventDefault();" in body
    assert not re.search("[–—]", body)                     # no dashes in what the person reads
