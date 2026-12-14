"""Autofill any job opened in the Browser (2026-11-26).

A job link the person got elsewhere and opened in the Browser tab had no application behind it
(no record, no resume), so "Autofill this page" ran with nothing to fill with. Now the click reads
the job from the page already open, puts it on the Tracker (To apply; the same card when it is
already there), and offers one choice: tailor a resume for it, or use the latest resume. Either
way the fill runs with a real record, so the site's confirmation moves the card to Applied.
LinkedIn is never read or filled. FakeLLM, saved fixtures, no network.
"""

from __future__ import annotations

from pathlib import Path

import pytest

import ui.app as app
from sourcing import posting_read as P
from sourcing.liveness import Resp

ROOT = Path(__file__).resolve().parents[1]
FX = ROOT / "tests" / "fixtures" / "posting_read"
APP_JS = ROOT / "ui" / "static" / "app.js"
MAIN_JS = ROOT / "shell-electron" / "main.js"
INDEX_HTML = ROOT / "ui" / "templates" / "index.html"
H = {"X-Tailor-Extension": "1"}
LEVER = "https://jobs.lever.co/example-advisory/0a1b2c3d-1111-2222-3333-444455556666"
LEVER_API = "https://api.lever.co/v0/postings/example-advisory/0a1b2c3d-1111-2222-3333-444455556666?mode=json"
BANK = "https://careers.example-bank.com/jobs/98765-financial-analyst"


def _fx(name):
    return (FX / name).read_text(encoding="utf-8")


class Net:
    def __init__(self, table):
        self.table, self.asked = table, []

    def __call__(self, url, accept="", follow=True):
        self.asked.append(url)
        hit = self.table.get(url)
        return Resp(200, hit, url) if hit is not None else Resp(404, "", url)


# ------------------------------------------------------------------------- reading the open page

def test_the_pages_own_html_is_read_with_no_request():
    net = Net({})
    res = P.read_open_page(BANK, html=_fx("careers_jsonld.html"), fetch=net)
    assert res["ok"] and res["title"] == "Financial Analyst" and res["company"] == "Example Bank"
    assert net.asked == []


def test_an_application_form_reads_its_job_from_the_ats():
    net = Net({LEVER_API: _fx("lever_posting.json"), LEVER: _fx("lever_page.html")})
    res = P.read_open_page(LEVER + "/apply", html="<html><form><input name=name></form></html>", fetch=net)
    assert res["ok"] and res["title"] == "Business Intelligence Analyst"
    assert res["source_id"].startswith("lever:example-advisory:")


def test_a_form_page_with_no_description_reads_the_posting_it_sits_under():
    form = "https://careers.example-bank.com/jobs/98765-financial-analyst/apply"
    net = Net({"https://careers.example-bank.com/robots.txt": _fx("robots_allow.txt"),
               BANK: _fx("careers_jsonld.html")})
    res = P.read_open_page(form, html=_fx("js_shell.html"), fetch=net)
    assert res["ok"] and res["title"] == "Financial Analyst"


def test_linkedin_is_never_read():
    net = Net({})
    res = P.read_open_page("https://www.linkedin.com/jobs/view/4012345678/", html="<html>x</html>", fetch=net)
    assert res["ok"] is False and res["reason"] == "paste_site" and net.asked == []


# ------------------------------------------------------------------------- the engine routes

@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "m.db"))
    monkeypatch.setattr(app, "UPLOADS_DIR", tmp_path / "up")
    monkeypatch.setattr(app, "WORKDIR", tmp_path / "cv")
    monkeypatch.setattr(app, "PALACE_DIR", tmp_path / "palace")
    monkeypatch.setattr(app, "_feed_base_url", lambda: "")
    monkeypatch.setattr(app, "_posting_check", lambda url, sid="": {"status": "open", "why": "", "at": 0})
    (tmp_path / "cv").mkdir()
    net = Net({LEVER_API: _fx("lever_posting.json"), LEVER: _fx("lever_page.html")})
    monkeypatch.setattr(P, "http_get", net)
    app._SESSION.pop("s", None)
    c = app.app.test_client()
    c.net, c.tmp = net, tmp_path
    yield c
    app._SESSION.pop("s", None)


def _card(c, sid):
    board = c.get("/api/tracker/board", headers=H).get_json()
    for stage, cards in board["columns"].items():
        for card in cards:
            if card["source_id"] == sid:
                return stage, card
    return None, None


def _old_resume(c):
    """A resume tailored earlier for another job, its PDF on disk."""
    recs = app._records()
    try:
        rid = recs.add("Data Analyst", "Northwind Example", 80, "", data={
            "jd_text": "SQL.", "status": "ready", "render_profile": {"identity": {"name": "Test Person"}}})
    finally:
        recs.close()
    (c.tmp / "cv" / f"cv-{rid}.pdf").write_bytes(b"%PDF-1.4 test")
    return rid


def test_a_job_page_the_app_does_not_know_lands_on_to_apply_once(client):
    body = {"url": BANK, "html": _fx("careers_jsonld.html"), "text": "", "canonical": ""}
    r = client.post("/api/browser/job", headers=H, json=body).get_json()
    assert r["ok"] and r["created"] is True and r["title"] == "Financial Analyst"
    assert r["line"] == "Read the posting: Financial Analyst at Example Bank. Added to To apply."
    assert r["latest"] is None                                 # no resume yet: only Tailor is offered
    stage, card = _card(client, r["source_id"])
    assert stage == "saved"                                    # the To apply column
    w = app._watchlist()
    try:
        assert "PnL reporting" in w.get_job(r["source_id"])["jd_text"]
    finally:
        w.close()
    again = client.post("/api/browser/job", headers=H, json=body).get_json()
    assert again["source_id"] == r["source_id"] and again["created"] is False
    assert again["line"].endswith("It is on your Tracker.")
    assert client.net.asked == []                              # read from the page itself


def test_a_job_already_on_the_board_is_that_card(client):
    sid = "lever:example-advisory:0a1b2c3d-1111-2222-3333-444455556666"
    w = app._watchlist()
    try:
        w.track_job(sid, "saved", note="Saved", job={"source_id": sid, "source": "lever", "company": "Example Advisory",
                                                     "title": "Business Intelligence Analyst", "location": "", "remote": "",
                                                     "url": LEVER, "jd_text": "", "posted_at": "", "salary": ""})
    finally:
        w.close()
    r = client.post("/api/browser/job", headers=H, json={"url": LEVER + "/apply", "html": "<form></form>"}).get_json()
    assert r["ok"] and r["source_id"] == sid and r["created"] is False


def test_linkedin_says_it_is_never_automated_and_offers_the_text(client):
    r = client.post("/api/browser/job", headers=H, json={"url": "https://www.linkedin.com/jobs/view/4012345678/"}).get_json()
    assert r["ok"] is False and r["need_text"] is True
    assert r["error"].startswith("I never automate LinkedIn.") and "tailor a resume" in r["error"]
    assert client.net.asked == []


def test_a_page_with_an_application_already_fills_with_it(client):
    rid = _old_resume(client)
    recs = app._records()
    try:
        recs.merge_data(rid, {"source_job": {"url": BANK, "source": "page", "source_id": ""}})
    finally:
        recs.close()
    r = client.post("/api/browser/job", headers=H, json={"url": BANK + "?utm_source=x"}).get_json()
    assert r["known"] is True and r["record_id"] == rid and r["cv_path"].endswith(".pdf")


def test_use_my_latest_resume_then_the_sites_confirmation_marks_the_card_applied(client):
    old = _old_resume(client)
    r = client.post("/api/browser/job", headers=H,
                    json={"url": BANK, "html": _fx("careers_jsonld.html")}).get_json()
    assert r["latest"]["record_id"] == old and r["latest"]["label"] == "Data Analyst at Northwind Example"
    sid = r["source_id"]
    use = client.post("/api/browser/job/latest", headers=H, json={"source_id": sid}).get_json()
    rid = use["record_id"]
    assert rid != old and use["cv_path"].endswith(".pdf") and Path(use["cv_path"]).exists()
    rec = app._get_record(rid)
    data = app._record_data(rec)
    assert data["job_id"] == sid and data["source_job"]["url"] == BANK and data["reused_from"] == old
    assert "PnL reporting" in data["jd_text"] and rec["role"] == "Financial Analyst"
    assert data["render_profile"] == {"identity": {"name": "Test Person"}}
    # the shell's success watch, after the person pressed Submit on the site
    out = client.post("/api/autofill/applied", headers=H, json={"url": BANK, "record_id": rid}).get_json()
    assert out["matched"] is True and out["record_id"] == rid
    stage, _ = _card(client, sid)
    assert stage == "applied"


def test_tailor_for_a_browser_job_starts_from_its_real_description(client):
    r = client.post("/api/browser/job", headers=H,
                    json={"url": BANK, "html": _fx("careers_jsonld.html")}).get_json()
    st = client.post("/api/session/start_job", headers=H, json={"source_id": r["source_id"]})
    assert st.status_code == 200
    s = app._SESSION["s"]
    assert "PnL reporting" in s.jd and (s.role, s.company) == ("Financial Analyst", "Example Bank")
    assert s.source_job["url"] == BANK


# ------------------------------------------------------------------------- the client wiring

def test_the_button_reads_the_job_when_no_application_is_behind_the_page():
    src = APP_JS.read_text(encoding="utf-8")
    fill = src.split("async function bbFillHere(o)", 1)[1].split("\n  }\n", 1)[0]
    assert "FILL_CTX.id == null && !(o && o.profileOnly) && window.tailorShell.readPage" in fill and "bbFillUnknown(b)" in fill
    unknown = src.split("async function bbFillUnknown(b)", 1)[1].split("\n  }\n", 1)[0]
    assert '"/api/browser/job"' in unknown
    assert '"Tailor a resume for this job (about 1 min)"' in unknown and '"Use my latest resume"' in unknown
    assert 'id: "tailor", primary: true' in unknown                  # Tailor is the default
    # the choice is data the Orb can speak
    assert '"sj:browser-choice"' in src and "window.__sjBrowserChoice" in src
    # built for a Browser job -> saved as its application -> the open page is filled with it
    state = src.split("async function browserJobState(st)", 1)[1].split("\n  }\n", 1)[0]
    assert '"/api/session/apply"' in state and "fillCtx(r.record_id" in state and "bbFillHere()" in state
    assert "if (BROWSER_JOB) browserJobState(st);" in src
    # (2026-12-14) the bar is read-only: it shows the website's name, a click shows the full
    # address selected to copy, and nothing can be typed there to navigate
    box = INDEX_HTML.read_text(encoding="utf-8").split('id="bbUrl"', 1)[1].split("/>", 1)[0]
    assert " readonly" in box and "placeholder" not in box
    assert 'urlBox.addEventListener("keydown"' not in src and "sj:pane-typed" not in src
    assert "urlBox.dataset.full = st.url" in src and "urlBox.value = siteName(st.url" in src
    focus = src.split('urlBox.addEventListener("focus"', 1)[1].split("\n", 1)[0]
    assert "urlBox.dataset.full" in focus and "select()" in focus


def test_the_shell_never_reads_a_linkedin_page():
    src = MAIN_JS.read_text(encoding="utf-8")
    h = src.split('ipcMain.handle("pane:read-job"', 1)[1].split("\n});", 1)[0]
    assert h.index("linkedin") < h.index("executeJavaScript(READ_JOB_JS")


def test_another_posting_on_the_same_path_is_another_job(client):
    """Instacart: the US and the Canada posting of one role share /job and differ by gh_jid. The
    Canada page must not be taken for the US application."""
    rid = _old_resume(client)
    recs = app._records()
    try:
        recs.merge_data(rid, {"source_job": {"url": "https://www.example-grocer.test/job/?gh_jid=111", "source": "page", "source_id": ""}})
    finally:
        recs.close()
    same = client.post("/api/browser/job", headers=H, json={"url": "https://www.example-grocer.test/job/?gh_jid=111"}).get_json()
    assert same.get("known") is True and same["record_id"] == rid
    other = client.post("/api/browser/job", headers=H, json={"url": "https://www.example-grocer.test/job/?gh_jid=222",
                                                              "html": _fx("careers_jsonld.html")}).get_json()
    assert not other.get("known")


# ---- (2026-12-03, Amazon) the job's own application page is the same job ----------------------------
AMAZON_JOB = "https://www.amazon.jobs/en/jobs/10619093/product-and-operations-analyst"
AMAZON_APPLY = "https://account.amazon.jobs/en-US/applicant/jobs/10619093/apply"


def _amazon_record(c, url=AMAZON_JOB, sid="amazonjobs:USA:10619093"):
    rid = _old_resume(c)
    recs = app._records()
    try:
        recs.merge_data(rid, {"source_job": {"url": url, "source": "amazonjobs", "source_id": sid}})
    finally:
        recs.close()
    return rid


def test_amazons_application_page_is_the_tailored_job_and_fills_with_its_resume(client, monkeypatch):
    rid = _amazon_record(client)
    # never a posting read: the page is known by its job number
    monkeypatch.setattr(P, "read_open_page", lambda *a, **k: (_ for _ in ()).throw(AssertionError("read the posting")))
    for url in (AMAZON_APPLY, AMAZON_JOB, "https://www.amazon.jobs/en-gb/jobs/10619093",
                "https://account.amazon.jobs/en-US/applicant/jobs/10619093/apply?step=2"):
        r = client.post("/api/browser/job", headers=H, json={"url": url}).get_json()
        assert r["known"] is True and r["record_id"] == rid and r["cv_path"].endswith(".pdf"), (url, r)
    # the sourced job's own id names it too, when the record's link is some other form of it
    rid2 = _amazon_record(client, url="https://www.amazon.jobs/jobs/10619093?cmpid=x")
    r = client.post("/api/browser/job", headers=H, json={"url": AMAZON_APPLY}).get_json()
    assert r["known"] is True and r["record_id"] in (rid, rid2)


def test_another_amazon_job_is_not_the_tailored_one():
    assert not (app._page_keys("https://account.amazon.jobs/en-US/applicant/jobs/10619094/apply")
                & (app._page_keys(AMAZON_JOB) | app._sid_keys("amazonjobs:USA:10619093")))


def test_the_application_the_pane_was_opened_for_stays_across_the_site(client, monkeypatch):
    rid = _old_resume(client)
    recs = app._records()
    try:
        recs.merge_data(rid, {"source_job": {"url": "https://careers.examplecorp.com/jobs/5550123", "source": "page", "source_id": ""}})
    finally:
        recs.close()
    monkeypatch.setattr(P, "read_open_page", lambda *a, **k: {"ok": False, "reason": "robots"})
    # a page of the same site with no other job in its address: still that application
    r = client.post("/api/browser/job", headers=H, json={"url": "https://apply.examplecorp.com/candidate/step/2", "record_hint": rid}).get_json()
    assert r["known"] is True and r["record_id"] == rid, r
    # another job's page on the same site, a shared hiring system, or another site: never
    for url in ("https://careers.examplecorp.com/jobs/7770999", "https://acme.wd1.myworkdayjobs.com/en-US/ext/job/x_R1",
                "https://jobs.othercorp.com/apply"):
        r = client.post("/api/browser/job", headers=H, json={"url": url, "record_hint": rid}).get_json()
        assert not r.get("known"), (url, r)


def test_the_app_sends_the_panes_application_with_an_unknown_page():
    APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert "if (id != null) PANE_REC = { id };" in APP_JS
    assert "const hint = PANE_REC && !page.linkedin ? { record_hint: PANE_REC.id } : {};" in APP_JS
    # (2026-12-14) nothing is typed in the read-only bar, so no typed address resets PANE_REC


# ---- (2026-12-03, Capital One) the record carries from its job page to the hiring system's form ------
CO_JOB = "https://www.capitalonecareers.com/job/mclean/business-analysis-manager-sbb-deposits-strategy/1732/104090363632"
CO_WD = ("https://capitalone.wd12.myworkdayjobs.com/Capital_One/job/McLean-VA/"
         "Business-Analysis-Manager---SBB-Deposits-Strategy_R1005179-2/apply")
CO_TITLE = "Business Analysis Manager - SBB Deposits Strategy"


def _co_record(c):
    recs = app._records()
    try:
        rid = recs.add(CO_TITLE, "Capital One", 85, "", data={
            "jd_text": "Analysis.", "status": "ready", "render_profile": {"identity": {"name": "Test Person"}},
            "source_job": {"url": CO_JOB, "source": "page", "source_id": ""}})
    finally:
        recs.close()
    (c.tmp / "cv" / f"cv-{rid}.pdf").write_bytes(b"%PDF-1.4 test")
    return rid


def _wd_page(title, company="Capital One"):
    import json as _j
    ld = {"@context": "https://schema.org", "@type": "JobPosting", "title": title,
          "hiringOrganization": {"@type": "Organization", "name": company},
          "description": "<p>Lead analysis for the deposits strategy team. SQL, Python, stakeholder management.</p>" * 3}
    return f'<html><head><script type="application/ld+json">{_j.dumps(ld)}</script></head><body><h1>{title}</h1><button>Start Your Application</button></body></html>'


def test_the_chain_from_the_records_job_page_to_workday_keeps_the_record_and_learns_it(client, monkeypatch):
    rid = _co_record(client)
    monkeypatch.setattr(P, "read_open_page", lambda *a, **k: (_ for _ in ()).throw(AssertionError("read the posting")))
    r = client.post("/api/browser/job", headers=H, json={"url": CO_WD, "record_hint": rid, "chain": True}).get_json()
    assert r["known"] is True and r["record_id"] == rid, r
    # learned: the next visit (no hint, no chain) is known by the page itself, its later steps too
    for url in (CO_WD, CO_WD.replace("/apply", "/apply/applyManually")):
        r = client.post("/api/browser/job", headers=H, json={"url": url}).get_json()
        assert r["known"] is True and r["record_id"] == rid, (url, r)


def test_no_chain_but_the_same_title_and_company_on_the_ats_page(client):
    rid = _co_record(client)
    r = client.post("/api/browser/job", headers=H, json={"url": CO_WD, "record_hint": rid, "html": _wd_page(CO_TITLE)}).get_json()
    assert r["known"] is True and r["record_id"] == rid and r.get("by") == "title", r


def test_a_pane_from_a_record_never_offers_to_tailor(client):
    rid = _co_record(client)
    # another job on the shared hiring system: not filled as this one, but its resume is offered,
    # never "tailor a resume"
    other = CO_WD.replace("Business-Analysis-Manager---SBB-Deposits-Strategy_R1005179-2", "Data-Engineer_R2000001")
    r = client.post("/api/browser/job", headers=H, json={"url": other, "record_hint": rid, "html": _wd_page("Data Engineer")}).get_json()
    assert not r.get("known") and r["pane_record"]["record_id"] == rid and "Capital One" in r["pane_record"]["label"], r
    APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    i = APP_JS.index("if (r && r.pane_record && r.pane_record.record_id != null) {")
    assert i < APP_JS.index('{ id: "tailor", primary: true', i) and "return;\n    }" in APP_JS[i:i + 900]
    # the shell's chain of pages is asked, and a context it still holds is never dropped
    assert "hint.chain = true" in APP_JS and "window.tailorShell.appCtx" in APP_JS
    MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert 'ipcMain.handle("pane:app-ctx"' in MAIN
