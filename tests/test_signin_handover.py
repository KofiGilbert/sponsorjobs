"""The person's turn on a sign-in wall (2026-12-01, NVIDIA and U.S. Bank on Workday).

Pins: the engine tells the shell when the person already applied on a site (another application in
their tracker on the same host, past "saved"), so the agent hands the sign-in to them instead of
creating an account; and the shell's handovers (tests/js/test_agent_signin_handover.js) run below.
Made-up values only, no network.
"""
from __future__ import annotations

import importlib
import subprocess
from pathlib import Path

import pytest

# The apply agent is off by default (assisted apply only); these tests use its routes, so it is on here.
pytestmark = pytest.mark.usefixtures("apply_agent_on")

ROOT = Path(__file__).resolve().parents[1]
HOST = "acme.wd5.myworkdayjobs.com"
URL = "/api/autoapply/agent/portal-account"


@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as mod
    importlib.reload(mod)
    return mod, mod.app.test_client()


def _add(mod, url, **data):
    recs = mod._records()
    try:
        return recs.add("Analyst", "Acme", 0.5, "", data=dict({"url": url}, **data))
    finally:
        recs.close()


def test_known_account_from_an_earlier_application(A):
    mod, c = A
    job = f"https://{HOST}/en-US/Careers/job/Remote/Analyst_R2/apply"
    now = _add(mod, job)                                            # this application, not sent yet
    assert c.get(URL, query_string={"host": HOST, "record_id": now}).get_json()["known_account"] is False
    _add(mod, f"https://{HOST}/en-US/Careers/job/Austin/Engineer_R1", status="ready")   # saved only
    assert c.get(URL, query_string={"host": HOST, "record_id": now}).get_json()["known_account"] is False
    _add(mod, f"https://{HOST}/en-US/Careers/job/Austin/Engineer_R3", stage="applied", status="applied")
    d = c.get(URL, query_string={"host": HOST, "record_id": now}).get_json()
    assert d["known_account"] is True
    assert "password" not in d
    # another tenant of the same hiring system is another site
    assert c.get(URL, query_string={"host": "other.wd5.myworkdayjobs.com"}).get_json()["known_account"] is False


def test_the_record_itself_does_not_count(A):
    mod, c = A
    rid = _add(mod, f"https://{HOST}/en-US/Careers/job/Remote/Analyst_R2", status="applied")
    assert c.get(URL, query_string={"host": HOST, "record_id": rid}).get_json()["known_account"] is False
    assert c.get(URL, query_string={"host": HOST}).get_json()["known_account"] is True


def test_the_handovers_in_the_shell():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_agent_signin_handover.js")],
                         capture_output=True, text=True, timeout=180)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout[-2000:] + out.stderr[-2000:]


class _Box:
    def __init__(self, method="", name="", alias=""):
        self.method, self.name, self.alias = method, name, alias


def test_mail_readable_only_for_an_inbox_that_gets_the_accounts_own_mail(A, monkeypatch):
    """(2026-12-01, U.S. Bank) The alias was connected while the portal account was the person's
    Gmail: the agent sent a reset there and waited for a mail it could never read."""
    mod, c = A
    mod._memory().save("default", {"identity": {"name": "Test Person", "email": "person@gmail.com"}}, {}, [])
    reads = mod._mail_reads
    monkeypatch.setattr(mod, "_current_mailbox", lambda: None)
    assert reads("person@gmail.com") is False                         # nothing connected
    monkeypatch.setattr(mod, "_current_mailbox", lambda: _Box(name="alias", alias="Test.Person@sponsorjobs.ai"))
    assert reads("person@gmail.com") is False                         # the alias does not get the Gmail's mail
    assert reads("test.person@SponsorJobs.ai") is True                # its own address, any case
    monkeypatch.setattr(mod, "_current_mailbox", lambda: _Box(method="imap"))
    monkeypatch.setenv("IMAP_EMAIL", "Person@Example.com")
    assert reads("person@example.com") is True and reads("person@gmail.com") is False
    monkeypatch.setattr(mod, "_current_mailbox", lambda: _Box(method="gmail"))
    assert reads("person@gmail.com") is True                          # the person's own Gmail
    assert reads("someone.else@gmail.com") is False and reads("person@example.com") is False
    assert reads("") is False and reads("not-an-address") is False


def test_the_route_says_whether_the_inbox_reads_the_account(A, monkeypatch):
    mod, c = A
    mod._memory().save("default", {"identity": {"name": "Test Person", "email": "person@gmail.com"}}, {}, [])
    monkeypatch.setattr(mod, "_portal_account", lambda h: {"host": h, "email": "person@gmail.com", "password": "x"})
    monkeypatch.setattr(mod, "_current_mailbox", lambda: _Box(name="alias", alias="test.person@sponsorjobs.ai"))
    d = c.get(URL, query_string={"host": HOST}).get_json()
    assert d["mail_readable"] is False and "password" not in d
    monkeypatch.setattr(mod, "_portal_account", lambda h: {"host": h, "email": "Test.Person@sponsorjobs.ai", "password": "x"})
    assert c.get(URL, query_string={"host": HOST}).get_json()["mail_readable"] is True


def _alias_mode(mod, monkeypatch, alias="test.person@sponsorjobs.ai"):
    """The agent on (the file's fixture), applying under the alias, and the alias read."""
    mod._set_prefs({"mail_alias": alias, "apply_with_alias": True})
    monkeypatch.setattr(mod, "_current_mailbox", lambda: _Box(name="alias", alias=alias))


def test_own_email_means_the_person_signs_in_and_creates_accounts(A, monkeypatch):
    """(2026-12-01, the owner) Autofill with the person's own email created a portal account
    with a password they never saw, then sent a reset to their Gmail. With their own email the
    agent manages no account: the route says so and refuses to create one."""
    mod, c = A
    mod._memory().save("default", {"identity": {"name": "Test Person", "email": "person@gmail.com"}}, {}, [])
    c.post("/api/autoapply/consent", json={"accounts": True})
    # 1. the agent off (assisted apply, the default): the person's own email
    monkeypatch.delenv("SJ_APPLY_AGENT", raising=False)
    monkeypatch.setattr(mod, "_finish_active", lambda: True)     # Autofill handed the page to the agent
    _alias_mode(mod, monkeypatch)
    assert mod._application_email() == "person@gmail.com" and mod._portal_ladder_on(HOST) is False
    d = c.get(URL, query_string={"host": HOST}).get_json()
    assert d["person_accounts"] is True and d["apply_email"] == "person@gmail.com" and d["agent_on"] is False
    r = c.post(URL, json={"host": HOST, "create": True}).get_json()
    assert r["ok"] is False and r["reason"] == "person-accounts"
    assert mod._portal_account(HOST) is None, "no generated password saved"
    # 2. the agent on, the alias taken but its mail not read: still the person's
    monkeypatch.setenv("SJ_APPLY_AGENT", "1")
    monkeypatch.setattr(mod, "_current_mailbox", lambda: None)
    assert mod._portal_ladder_on(HOST) is False
    # 3. the agent on and no alias: the person's own email, theirs
    mod._set_prefs({"mail_alias": ""})
    assert mod._application_email() == "person@gmail.com" and mod._portal_ladder_on(HOST) is False
    # 4. the agent on, applying under the alias it reads: the ladder as before
    _alias_mode(mod, monkeypatch)
    assert mod._application_email() == "test.person@sponsorjobs.ai" and mod._portal_ladder_on(HOST) is True
    on = c.get(URL, query_string={"host": HOST}).get_json()
    assert on["person_accounts"] is False and on["agent_on"] is True
    r = c.post(URL, json={"host": HOST, "create": True}).get_json()
    assert r["ok"] is True and r["created"] is True and r["email"] == "test.person@sponsorjobs.ai"
    # 5. ... except on a host where the person signed in themselves
    c.post(URL, json={"host": HOST, "person": True})
    assert mod._portal_ladder_on(HOST) is False
    assert c.get(URL, query_string={"host": HOST}).get_json()["person_accounts"] is True


def test_the_step_route_offers_no_portal_password_with_the_persons_own_email(A, monkeypatch):
    mod, c = A
    mod._memory().save("default", {"identity": {"name": "Test Person", "email": "person@gmail.com"}}, {}, [])
    monkeypatch.setattr(mod, "_portal_account", lambda h: {"host": h, "email": "person@gmail.com", "password": "Stale-Pass-1!"})
    seen = {}
    real = mod._agent_placeholders

    def spy(applicant, prof, portal):
        seen["portal"] = portal
        return real(applicant, prof, portal)
    monkeypatch.setattr(mod, "_agent_placeholders", spy)
    recs = mod._records()
    try:
        rid = recs.add("Analyst", "Acme", 0.5, "", data={"jd_text": "SQL."})
    finally:
        recs.close()
    view = "URL: https://" + HOST + "/x\nTitle: Sign In\n[1]<input type=text label=\"Email Address\" value=\"\">\n" \
           "[2]<input type=password label=\"Password\" value=\"\">\n[3]<button>Sign In</button>"
    c.post("/api/autoapply/agent/step", json={"record_id": rid, "step": 1, "url": "https://" + HOST + "/x", "view": view, "shell_signin": True})
    assert "portal" in seen and seen["portal"] is None, "the stale saved password is never offered"


def test_a_sign_in_by_the_person_marks_the_saved_password_stale(A):
    mod, c = A
    assert c.get(URL, query_string={"host": HOST}).get_json()["person_signin"] is False
    r = c.post(URL, json={"host": HOST, "person": True}).get_json()
    assert r == {"ok": True, "host": HOST, "person_signin": True}
    assert c.get(URL, query_string={"host": HOST}).get_json()["person_signin"] is True
    assert c.get(URL, query_string={"host": "other.wd5.myworkdayjobs.com"}).get_json()["person_signin"] is False
    # only a flag: no password, no address
    assert mod._cred(mod._portal_person_name(HOST)) == "1"


def test_the_sign_in_stop_is_said_whole():
    """(2026-12-01, the owner's U.S. Bank check) the Orb's bubble showed only "I can't sign in for
    you." (the rest under Details). The stop line is never cut."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    app = (root / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert "if (line.length > 80 && !m.whole)" in app and "line: head, whole: !!personSaid || !!stoppedWhy" in app
    assert 'm.whole ? "is-whole" : "is-one"' in app
    assert ".bb-fill-text.is-whole" in (root / "ui" / "static" / "orb.css").read_text(encoding="utf-8")
    assert ".bb-fill-text.is-whole" in (root / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
