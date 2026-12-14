"""The job is the unit (2026-11-10): Home, Jobs, Resumes and Tracker open the same job workspace
(the builder with that job's resume session restored). Static checks on the UI code; the API side
is tests/test_builder_sessions.py and the screens are verified in a browser."""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
HTML = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
LOCALES = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (ROOT / "ui" / "static" / "locales").glob("*.json")}


def _fn(name: str) -> str:
    return JS.split(f"function {name}(", 1)[1].split("\n  }\n", 1)[0]


def test_tracker_keeps_in_progress_jobs_in_to_apply_between_saved_and_resume_ready():
    # (2026-11-25, five states) "In progress" is no longer a column of its own: it is a state
    # inside To apply, shown as the "Tailoring" lozenge. The stage key is unchanged.
    cols = JS.split("const TRK_COLS = [", 1)[1].split("];", 1)[0]
    assert re.findall(r'key: "(\w+)"', cols) == ["todo", "applied", "interviewing", "offer", "closed"]
    line = next(l for l in cols.splitlines() if 'key: "todo"' in l)
    assert 'stages: ["saved", "in_progress", "approved"]' in line and "optional" not in cols
    assert '"in_progress"' in JS.split("const TRK_STAGES", 1)[1].split(";", 1)[0]
    st = _fn("trkState")
    # in progress: "Tailoring", or "Resume ready" once its resume is built but not saved (2026-12-08)
    assert 'if (c.stage === "in_progress") return trkBuilt(c) ? loz("built", "success", "tracker.loz.ready", "Resume ready")' in st
    assert ': loz("tailoring", "info", "tracker.loz.tailoring", "Tailoring");' in st


def test_a_tracker_job_in_progress_continues_its_resume_chat_from_the_panel():
    # The card says "Tailoring"; the panel's primary button is "Continue tailoring", which opens
    # the job's workspace. A job with a chat that is not being tailored keeps a quiet Chat link.
    assert 'if (c.stage === "in_progress" || c.has_session) return "continue";' in _fn("trkAction")
    acts = _fn("trkPanelActions")
    assert "tracker.continueTailoring" in acts and 'data-trk-act="continue"' in acts and "tracker.chat" in acts
    assert "openJobWorkspace(sid)" in _fn("trkContinue")
    assert "tracker.jobClosedOn" in _fn("trkCardDate")


def test_jobs_detail_offers_open_your_resume_and_says_when_you_tailored():
    assert "jobs.openResume" in _fn("fdMainBtn") and "data-fd-open" in _fn("fdMainBtn")
    # (2026-12-09) "Tailored 2 days ago", plus "Open" when the main button does not open it; no
    # keyword % and no "not sent yet" on the card
    mine = _fn("fdMineLine")
    assert "jobs.tailoredAgo" in mine and "data-fd-open" in mine and "keywords" not in mine
    assert "jobs.mineChip" in JS                                           # the list card's marker


def test_a_resume_row_opens_its_workspace_and_download_is_a_hover_action():
    assert "openSessionWorkspace(rec.session_id)" in _fn("openCvRow")
    assert "openCvRow(card.dataset.id)" in _fn("wireCvManager")
    row = _fn("cvCardHTML")
    assert 'data-act="download"' in row and "cv-chat-ic" in row and "cvs.appliedOn" in row


def test_home_continue_link_sits_beside_see_examples_and_lists_like_it():
    foot = HTML.split('class="home-foot-links"', 1)[1].split("</span>", 1)[0]
    assert 'id="homeExamples"' in foot and 'id="homeContinue"' in foot
    assert 'id="homeContinueList"' in HTML and 'class="home-suggest home-continue"' in HTML
    load = _fn("loadHomeContinue")
    assert "btn.hidden = !n" in load                                     # hidden at 0
    for key in ("home.continue", "home.cInProgress", "home.cRecent", "home.cAll"):
        assert key in load
    assert "home-suggest-l" in load and "home-suggest-row" in load       # the examples list's own style
    keys = _fn("wireHomeContinue")
    for k in ("ArrowDown", "ArrowUp", "Escape", "Enter"):
        assert k in keys
    # The Today strip is not moved: it is still right after the prompt block.
    assert HTML.index('id="homeContinueList"') < HTML.index('id="homeTodayLbl"')


def test_a_closed_jobs_chat_shows_the_note_and_hides_apply():
    note = _fn("renderClosedNote")
    assert "chat.closedTitle" in note and "chat.reuse" in note and "chat.download" in note
    assert "n.closed_at" in note                                         # the date from the job's record
    assert "if (st.expired) renderClosedNote(st)" in JS
    assert '$("#acceptBtn").hidden = Boolean(st.expired)' in JS


def test_every_new_label_is_in_all_five_languages_and_never_uses_resume_as_a_verb():
    keys = ["home.continue", "home.cInProgress", "home.cRecent", "home.cAll", "home.todayNew",
            "tracker.stage.in_progress", "tracker.hintInProgress", "tracker.jobClosedOn",
            "jobs.openResume", "jobs.tailoredAgo", "jobs.mineChip", "cvs.download", "chat.closedTitle",
            "chat.closedBody", "chat.reuse", "chat.download", "sess.resumePct", "sess.pagePct"]
    assert set(LOCALES) >= {"en", "de", "es", "fr", "pt"}
    for lang in ("en", "de", "es", "fr", "pt"):
        missing = [k for k in keys if k not in LOCALES[lang]]
        assert not missing, (lang, missing)
    en = LOCALES["en"]
    assert en["home.continue"] == "Continue tailoring · {n}"
    assert en["home.cInProgress"] == en["tracker.stage.in_progress"] == "In progress"
    for k in keys:
        assert not re.search(r"\bResume (your|this|the|where|tailoring|editing)\b", en[k]), k
        assert "—" not in en[k] and "–" not in en[k]


def test_a_closed_applied_jobs_note_says_the_application_stands():
    note = _fn("renderClosedNote")
    assert "n.applied" in note and "chat.closedApplied" in note and "chat.closedAppliedTitle" in note


def test_a_tracker_card_opens_the_side_panel_and_carries_no_links():
    card = _fn("trkCardHtml")
    assert "trkDetailsLink" not in JS and "data-trk-details" not in JS
    assert "<a " not in card and "sessScore" not in card
    board = _fn("renderTrackerBoard")
    assert "openTrackerPanel(sid)" in board and "openJobWorkspace" not in board


def test_the_new_labels_are_in_all_five_languages():
    import json
    from pathlib import Path
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads(Path(f"ui/static/locales/{lang}.json").read_text())
        for k in ("tracker.details", "chat.closedApplied", "chat.closedAppliedNoDate",
                  "chat.closedAppliedTitle"):
            assert d.get(k), (lang, k)
            assert "—" not in d[k] and "–" not in d[k]
