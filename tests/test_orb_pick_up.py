"""(2026-12-01, the owner) Clicking the Orb from Home opened the assistant's "what waits" list and
an empty resume panel, not the application he had just been working on. The Orb now offers that
resume chat first ("Pick up where you left off", Continue), and the assistant closes the empty
resume panel."""
from pathlib import Path

APP = (Path(__file__).resolve().parents[1] / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def test_the_last_resume_chat_is_remembered_outside_the_assistant():
    i = APP.index("function applyState(st) {")
    assert "st.session_id && !AGENT.on" in APP[i:i + 400] and "LAST_WORK = { id: st.session_id" in APP[i:i + 400]


def test_the_orb_offers_it_first_and_continue_reopens_it():
    i = APP.index("async function orbOpenChat(o)")
    body = APP[i:i + 2400]
    assert body.index('"Pick up where you left off:"') < body.index("if (list.length) {")
    assert "action: { label: OT(\"orb.continue\", \"Continue\"), session: lw.id }" in body
    j = APP.index("async function orbGo(act) {")
    assert "if (act.session) { await openSessionWorkspace(act.session); return; }" in APP[j:j + 300]


def test_the_assistant_closes_the_empty_resume_panel():
    i = APP.index("function openAgent() {")
    assert 'if (window.Panel && Panel.isOpen("cv")) Panel.close();' in APP[i:i + 400]


def test_the_orb_says_a_short_company_name():
    assert "function orbShortCompany(name)" in APP and "national association" in APP


def test_an_open_application_is_where_the_orb_takes_you():
    """(2026-12-01) "why can't i go back to the application page": with a job page still loaded in
    the Browser, the Orb reopens that resume chat and shows the Browser, no list first. (2026-12-02)
    A click on the Orb opens his mini chat now; its "Continue my application" does this, and so does
    the full chat opened from anywhere but the mini chat's own "Open full chat"."""
    i = APP.index("async function orbOpenChat(o)")
    assert APP[i:i + 500].index("if (!(o && o.chat) && await orbBackToApplication()) return;") > 0
    k = APP.index("async function miniContinue()")
    assert "if (await orbBackToApplication()) return;" in APP[k:k + 700]
    j = APP.index("async function orbBackToApplication()")
    body = APP[j:j + 900]
    assert "openSessionWorkspace(LAST_WORK.id)" in body and 'window.Panel.open("browser")' in body
    assert "/^https?:" in body
