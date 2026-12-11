"""The Tracker's "Draft an email" (drafting/emails.py, POST /api/tracker/<sid>/draft-email):
per-stage drafts for the PERSON to send (CLAUDE.md §5). Drafts come from the FakeLLM; the app
gives a Gmail compose link and never sends anything. No mailbox, no network.
"""

from __future__ import annotations

import importlib
import re
from urllib.parse import parse_qs, urlparse

import pytest

from drafting.emails import DRAFT_TYPES, draft_email, gmail_compose_url
from llm.base import FakeLLM


# --- Gmail compose URL ------------------------------------------------------------------------

def test_gmail_compose_url_encodes_every_field():
    url = gmail_compose_url("dana@acme.com", "Re: Offer & next steps #2", "Hi Dana,\n\nLine two + more.\n")
    u = urlparse(url)
    assert u.scheme == "https" and u.netloc == "mail.google.com" and u.path == "/mail/"
    q = parse_qs(u.query, keep_blank_values=True)
    assert q["view"] == ["cm"] and q["to"] == ["dana@acme.com"]
    assert q["su"] == ["Re: Offer & next steps #2"]
    assert q["body"] == ["Hi Dana,\n\nLine two + more.\n"]
    assert "&to=" not in gmail_compose_url("", "s", "b")           # no recipient: no empty to=
    assert " " not in url and "\n" not in url


# --- drafts (FakeLLM) --------------------------------------------------------------------------

PROFILE = {"identity": {"name": "Sam Rivera"}, "skills": ["Python", "SQL"], "experience": []}
JOB = {"source_id": "freehire::acme", "company": "Acme Robotics", "title": "Data Analyst", "stage": "applied"}


@pytest.mark.parametrize("kind", DRAFT_TYPES)
def test_fake_draft_for_every_type_is_grounded_and_dash_free(kind):
    contact = {"id": 1, "name": "Dana Lopez", "email": "dana@acme.com"} if kind == "referral" else None
    out = draft_email(FakeLLM(), kind, JOB, PROFILE, contact=contact)
    assert out["type"] == kind and out["subject"] and out["body"]
    assert "Sam Rivera" in out["body"] and "Acme Robotics" in out["body"]
    assert not re.search(r"[–—]", out["subject"] + out["body"])
    assert out["to"] == ("dana@acme.com" if contact else "")
    if contact:
        assert out["body"].startswith("Hi Dana,")


def test_referral_needs_a_named_contact_and_type_is_validated():
    with pytest.raises(ValueError):
        draft_email(FakeLLM(), "referral", JOB, PROFILE, contact=None)
    with pytest.raises(ValueError):
        draft_email(FakeLLM(), "poem", JOB, PROFILE)


def test_draft_strips_model_dashes():
    class Dashy:
        def draft_stage_email(self, *a, **k):
            return {"subject": "Hello — there", "body": "One – two — three"}
    out = draft_email(Dashy(), "follow_up", JOB, PROFILE)
    assert "—" not in out["subject"] and "–" not in out["body"] and "—" not in out["body"]



# --- endpoints --------------------------------------------------------------------------------

BOARD_JOB = {"source_id": "freehire::acme", "source": "freehire", "company": "Acme Robotics, Inc.",
             "title": "Data Analyst", "location": "NYC", "remote": "", "url": "http://x",
             "posted_at": "2026-10-01", "salary": "", "jd_text": ""}


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as A
    importlib.reload(A)
    monkeypatch.setattr(A, "_saved_full_profile", lambda: PROFILE)
    return A


def _board(c, stage="applied"):
    r = c.post("/api/jobs/save", json={"source_id": BOARD_JOB["source_id"], "saved": True, "job": BOARD_JOB})
    assert r.status_code == 200
    if stage != "saved":
        assert c.post("/api/tracker/move", json={"source_id": BOARD_JOB["source_id"], "stage": stage}).status_code == 200


def test_draft_email_endpoint_for_the_person_to_send(app):
    c = app.app.test_client()
    _board(c)
    sid = BOARD_JOB["source_id"]
    r = c.post(f"/api/tracker/{sid}/draft-email", json={"type": "follow_up"})
    assert r.status_code == 200
    d = r.get_json()
    assert d["type"] == "follow_up" and "Sam Rivera" in d["body"] and "Data Analyst" in d["subject"]
    assert d["to"] == "" and d["gmail_url"].startswith("https://mail.google.com/mail/?view=cm&su=")
    assert parse_qs(urlparse(d["gmail_url"]).query)["body"] == [d["body"]]
    assert r.headers.get("Cache-Control") == "no-store"

    # A referral goes to a named contact from the card.
    cid = c.post("/api/tracker/contact", json={"source_id": sid, "name": "Dana Lopez", "email": "dana@acme.com"}).get_json()["id"]
    d = c.post(f"/api/tracker/{sid}/draft-email", json={"type": "referral", "contact_id": cid}).get_json()
    assert d["to"] == "dana@acme.com" and d["body"].startswith("Hi Dana,")
    assert parse_qs(urlparse(d["gmail_url"]).query)["to"] == ["dana@acme.com"]

    assert c.post(f"/api/tracker/{sid}/draft-email", json={"type": "referral"}).status_code == 400
    assert c.post(f"/api/tracker/{sid}/draft-email", json={"type": "referral", "contact_id": 999}).status_code == 404
    assert c.post(f"/api/tracker/{sid}/draft-email", json={"type": "poem"}).status_code == 400
    assert c.post("/api/tracker/freehire::nope/draft-email", json={"type": "follow_up"}).status_code == 404



def test_no_route_sends_mail(app):
    """The feature's one hard rule: it drafts, it never sends."""
    import inspect
    body = inspect.getsource(app.tracker_draft_email)
    assert "create_draft" not in body and ".send(" not in body and "users().messages" not in body
