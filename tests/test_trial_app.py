"""The free trial in the app (2026-12-08, the owner's pricing change). No monthly free plan: one
trial (3 tailored resumes or 7 days), started by confirming an email, then a plan.

Pinned here, offline, never against the owner's data (a temp data dir per test):
  * no own-key path in the OFFICIAL edition (messages, the Settings row, the silent fallback when a
    plan is used up), and the community edition keeps its own key;
  * every broker request carries X-SJ-Device, a hash, never the raw machine id;
  * the trial's AI refusals are their own reasons, not "free resumes this month";
  * the preview: 10 full jobs of the search, the board's real size, filters still work, a 403
    preview_only switches to it quietly and hides a cached full list;
  * the preview page's pieces (count line, locked saved searches, "Sign up to apply", no View
    posting, no pager), the trial line's words, and the plan prompt on Maud's chat and Autofill.
"""
from __future__ import annotations

import gzip
import importlib
import io
import json
import re
import shutil
import subprocess
import urllib.error
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
INDEX = (ROOT / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
TRIAL_JS = ROOT / "ui" / "static" / "trial_core.js"


@pytest.fixture()
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.delenv("RESUME_AGENT_FAKE_LLM", raising=False)
    monkeypatch.delenv("TAILOR_OWN_KEY", raising=False)
    monkeypatch.delenv("JOBS_SEARCH", raising=False)
    import ui.app as app_mod
    importlib.reload(app_mod)
    return app_mod


# --------------------------------------------------------------------------- no own key (official)
def test_official_never_falls_back_to_a_saved_key_when_the_broker_is_down(A, monkeypatch):
    monkeypatch.setenv("TAILOR_EDITION", "official")
    A._save_cred("ANTHROPIC_API_KEY", "sk-ant-test-key-0000000000")
    monkeypatch.setattr(A, "_broker_reachable", lambda: False)
    with pytest.raises(A.Unavailable) as e:
        A._make_llm()
    assert e.value.reason == "service_down"
    with pytest.raises(A.Unavailable):
        A._make_byo_llm("anthropic")


def test_official_no_account_message_has_no_own_key(A, monkeypatch):
    monkeypatch.setenv("TAILOR_EDITION", "official")
    monkeypatch.setattr(A, "_broker_reachable", lambda: True)
    monkeypatch.setattr(A, "_account_token", lambda: None)
    with pytest.raises(A.Unavailable) as e:
        A._make_llm()
    assert e.value.reason == "no_account" and "key" not in str(e.value).lower()


def test_a_used_up_plan_never_silently_runs_on_a_saved_key_in_official(A, monkeypatch):
    from llm.broker_client import BrokerLLM, BrokerUnavailable
    monkeypatch.setenv("TAILOR_EDITION", "official")
    A._save_cred("ANTHROPIC_API_KEY", "sk-ant-test-key-0000000000")
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (402, {"tier": "standard"}))
    monkeypatch.setattr(A, "_make_byo_llm", lambda p: pytest.fail("own key used in official"))
    with pytest.raises(BrokerUnavailable) as e:
        A._count_package(BrokerLLM(auth_token="t"))
    assert e.value.reason == "upgrade_required"
    assert "own" not in str(e.value).lower() and "key" not in str(e.value).lower()


def test_community_keeps_its_own_key_fallback(A, monkeypatch):
    from llm.broker_client import BrokerLLM
    monkeypatch.delenv("TAILOR_EDITION", raising=False)
    A._save_cred("ANTHROPIC_API_KEY", "sk-ant-test-key-0000000000")
    monkeypatch.setattr(A, "_broker_post", lambda path, body: (402, {"tier": "free"}))
    monkeypatch.setattr(A, "_make_byo_llm", lambda p: ("byo", p))
    assert A._count_package(BrokerLLM(auth_token="t")) == ("byo", "anthropic")


def test_trial_refusals_from_the_package_count_keep_their_reason(A, monkeypatch):
    from llm.broker_client import BrokerLLM, BrokerUnavailable
    monkeypatch.setenv("TAILOR_EDITION", "official")
    for why in ("trial_not_started", "trial_ended"):
        monkeypatch.setattr(A, "_broker_post", lambda path, body, w=why: (402, {"reason": w}))
        with pytest.raises(BrokerUnavailable) as e:
            A._count_package(BrokerLLM(auth_token="t"))
        assert e.value.reason == why
        assert "free resumes" not in str(e.value).lower() and "month" not in str(e.value).lower()
        assert A._classify_outage(e.value) == why


def test_official_apikey_route_hides_and_refuses_the_key(A, monkeypatch):
    monkeypatch.setenv("TAILOR_EDITION", "official")
    monkeypatch.setattr(A, "_broker_reachable", lambda: False)
    c = A.app.test_client()
    s = c.get("/api/apikey").get_json()
    assert s["managed"] is True and s["configured"] is False
    r = c.post("/api/apikey", json={"key": "sk-ant-whatever-000000000000"})
    assert r.status_code == 400
    page = c.get("/").get_data(as_text=True)
    assert 'class="is-managed"' in page and 'data-edition="official"' in page


def test_community_page_keeps_the_own_key_controls(A, monkeypatch):
    monkeypatch.delenv("TAILOR_EDITION", raising=False)
    page = A.app.test_client().get("/").get_data(as_text=True)
    assert 'data-edition="community"' in page and 'class="is-managed"' not in page
    assert 'id="upgOwnKey"' in page and 'data-pane="ai"' in page


def test_no_own_key_words_in_the_official_messages(A):
    import llm.broker_client as bc
    for text in (bc.AI_LIMIT_TEXT, bc.TRIAL_START_TEXT, bc.TRIAL_ENDED_TEXT, bc.PAID_ONLY_TEXT,
                 *A._FAILURE_TEXT.values()):
        assert "own ai key" not in text.lower() and "your own key" not in text.lower(), text
    assert "OUTAGE.upgrade_ai" not in APP_JS and "upgrade_ai:" not in APP_JS
    assert "add your own AI key" not in APP_JS and 'T("ai.ownKey"' not in APP_JS
    for loc in (ROOT / "ui" / "static" / "locales").glob("*.json"):
        d = json.loads(loc.read_text(encoding="utf-8"))
        assert not any(k.startswith("outage.upgradeAi") for k in d), loc.name
        assert "ai.ownKey" not in d
    src = (ROOT / "ui" / "app.py").read_text(encoding="utf-8")
    assert "or add your own AI key" not in src and "add your own AI key under" not in src


# --------------------------------------------------------------------------- the device header
def test_device_id_is_a_salted_hash_never_the_raw_id(monkeypatch):
    import llm.device as dev
    monkeypatch.setattr(dev, "_CACHED", None)
    monkeypatch.delenv("SJ_DEVICE_ID", raising=False)
    monkeypatch.setattr(dev, "raw_machine_id", lambda: "RAW-MACHINE-UUID-1234")
    d = dev.device_id()
    assert re.fullmatch(r"[0-9a-f]{64}", d)
    assert d == dev.hash_id("RAW-MACHINE-UUID-1234") and "RAW" not in d
    assert dev.device_id() == d                              # computed once, cached
    assert dev.device_headers() == {"X-SJ-Device": d}


def test_every_broker_request_carries_the_device_header(monkeypatch):
    import llm.broker_client as bc
    import llm.device as dev
    monkeypatch.setattr(dev, "_CACHED", "a" * 64)
    seen = {}

    class Resp:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self): return b'{"text": "ok"}'

    def fake(req, timeout=None):
        seen.update({k.lower(): v for k, v in req.header_items()})
        return Resp()
    monkeypatch.setattr(bc.urllib.request, "urlopen", fake)
    bc.BrokerLLM(auth_token="tok")._post({"prompt": "p"})
    assert seen.get("x-sj-device") == "a" * 64
    assert bc.broker_headers()["X-SJ-Device"] == "a" * 64


def test_the_app_sends_the_device_header_to_the_broker_and_the_feed(A, monkeypatch):
    import llm.device as dev
    monkeypatch.setattr(dev, "_CACHED", "b" * 64)
    monkeypatch.setattr(A, "_account_token", lambda: "tok")
    assert A._broker_headers()["X-SJ-Device"] == "b" * 64
    wiring = A._broker_auth_for(A.BROKER_URL + "/v1/feed")
    assert wiring["device"]() == "b" * 64
    from sourcing.feedclient import StaticFeed
    sf = StaticFeed("https://b.example/v1/feed", Path(A._DATA) / "fc", token=lambda: "tok",
                    device=wiring["device"])
    assert sf._auth_headers() == {"Authorization": "Bearer tok", "X-SJ-Device": "b" * 64}


def test_broker_refusals_for_the_trial_are_their_own_reasons():
    import llm.broker_client as bc

    def err(code, body):
        return urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(json.dumps(body).encode()))
    assert bc.BrokerLLM._error(err(402, {"reason": "trial_not_started"}))[1] == "trial_not_started"
    assert bc.BrokerLLM._error(err(402, {"reason": "trial_ended"}))[1] == "trial_ended"
    assert bc.BrokerLLM._error(err(402, {"reason": "paid_only"}))[1] == "paid_only"
    assert bc.BrokerLLM._error(err(402, {"reason": "token_cap"}))[1] == "upgrade_required"
    from autoapply.brain import FATAL_REASONS, unavailable_message
    assert "paid_only" in FATAL_REASONS and "plan" in unavailable_message("paid_only")


# --------------------------------------------------------------------------- the preview board
def _rows(n, title="Data Engineer"):
    return [{"source_id": f"greenhouse:acme:{i}", "source": "greenhouse", "company": f"Acme {i}",
             "title": f"{title} {i}" if i % 2 else f"Nurse {i}", "location": "Austin, TX", "us": True,
             "sponsor_relevant": True, "visa": ["H-1B"], "url": f"https://acme.example/{i}",
             "posted_at": "2026-12-01"} for i in range(n)]


class _FakeFeed:
    """The bits of StaticFeed the preview path reads."""

    def __init__(self, preview_rows=(), total=254813, full=()):
        self._preview = list(preview_rows)
        self._full = list(full)
        self.preview_only = False
        self.remembered: list = []
        self.refreshes = 0

    def set_preview(self, on):
        self.preview_only = bool(on)

    def start_refresh(self, force=False):
        self.refreshes += 1
        return False

    def jobs(self):
        from sourcing.feedclient import FeedPreviewOnly
        if self.preview_only:
            raise FeedPreviewOnly("preview")
        return self._full, {"generated_at": None}

    def preview_rows(self):
        return self._preview, {"count": 999}

    def board_total(self):
        return 254813

    def remember(self, rows):
        self.remembered.extend(rows)


def _preview_app(A, monkeypatch, feed, usage, search=None):
    monkeypatch.setenv("TAILOR_EDITION", "official")
    monkeypatch.setattr(A, "_feed_base_url", lambda: A.BROKER_URL + "/v1/feed")
    monkeypatch.setattr(A, "_static_feed", lambda: feed)
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, usage))
    from sourcing.remotesearch import SearchUnavailable

    class _RS:
        def search(self, facets, limit=30):
            if search is None:
                raise SearchUnavailable("down")
            return search(facets, limit)
    monkeypatch.setattr(A, "_remote_search", lambda: _RS())
    A._ACCESS_CACHE.update(at=0.0, val=None, seen=None)
    return A.app.test_client()


PREVIEW = {"access": "preview", "trial": {"state": "none"}, "preview_size": 10}
ENDED = {"access": "preview", "trial": {"state": "ended", "ended_reason": "time"}, "preview_size": 10}


def test_preview_serves_ten_full_jobs_from_the_server_search(A, monkeypatch):
    feed = _FakeFeed(full=_rows(300))
    calls = []

    def search(facets, limit):
        calls.append((facets["q"], limit))
        return {"jobs": _rows(10), "count": 10, "preview": True}
    c = _preview_app(A, monkeypatch, feed, PREVIEW, search)
    r = c.get("/api/jobs?q=data&page=3&per_page=30").get_json()
    assert r["preview"] is True and len(r["jobs"]) == 10
    assert r["total"] == 254813 and r["page"] == 1 and r["preview_size"] == 10
    assert calls == [("data", 10)]                           # the filter went to the search
    assert r["trial"]["state"] == "none" and r["access"] == "preview"
    assert feed.preview_only is True                          # the cached full list is hidden
    assert len(feed.remembered) == 10                         # so a preview job opens in full


def test_preview_falls_back_to_the_preview_file_and_filters_it_here(A, monkeypatch):
    feed = _FakeFeed(preview_rows=_rows(40))
    c = _preview_app(A, monkeypatch, feed, ENDED, search=None)
    r = c.get("/api/jobs").get_json()
    assert r["preview"] is True and len(r["jobs"]) == 10 and r["total"] == 254813
    r = c.get("/api/jobs?q=nurse").get_json()
    assert r["jobs"] and all("Nurse" in j["title"] for j in r["jobs"]) and len(r["jobs"]) <= 10


def test_a_trial_or_a_plan_gets_the_whole_board_back(A, monkeypatch):
    feed = _FakeFeed(full=_rows(60))
    feed.preview_only = True
    trial = {"access": "trial", "trial": {"state": "active", "ends_at": "2026-12-15T12:00:00Z",
                                          "resumes_left": 2, "resumes_total": 3}}
    c = _preview_app(A, monkeypatch, feed, trial)
    r = c.get("/api/jobs").get_json()
    assert not r.get("preview") and r["count"] == 60 and len(r["jobs"]) == 30
    assert feed.preview_only is False and feed.refreshes >= 1


def test_an_old_broker_without_access_behaves_as_before(A, monkeypatch):
    feed = _FakeFeed(full=_rows(45))
    c = _preview_app(A, monkeypatch, feed, {"tier": "free", "packages_left": 3})
    r = c.get("/api/jobs").get_json()
    assert not r.get("preview") and r["count"] == 45
    assert A._paid_access() is True                           # nothing locked


def test_account_status_carries_access_and_the_trial(A, monkeypatch):
    usage = {"tier": "free", "access": "trial", "preview_size": 10,
             "trial": {"state": "active", "ends_at": "2026-12-15T12:00:00Z", "resumes_left": 2,
                       "resumes_total": 3, "ended_reason": None}}
    feed = _FakeFeed(full=_rows(5))
    c = _preview_app(A, monkeypatch, feed, usage)
    monkeypatch.setattr(A, "_broker_get", lambda path: (200, usage if path == "/me/usage" else {"email": "a@b.co"}))
    s = c.get("/api/account/status").get_json()
    assert s["access"] == "trial" and s["trial"]["resumes_left"] == 2 and s["edition"] == "official"
    assert s["preview_size"] == 10


# --------------------------------------------------------------------------- 403 preview_only
def _feed_with_cache(tmp_path, fetch):
    from sourcing.feedclient import StaticFeed
    sf = StaticFeed("https://b.example/v1/feed", tmp_path / "fc", fetch=fetch, token=lambda: "tok")
    sf.cache_dir.mkdir(parents=True, exist_ok=True)
    with gzip.open(sf.jobs_path, "wt", encoding="utf-8") as fh:
        fh.write(json.dumps({"feed_version": 1, "generated_at": None, "jobs": _rows(20)}))
    return sf


def test_a_403_preview_only_switches_quietly_and_hides_the_cached_list(tmp_path):
    from sourcing.feedclient import FeedPreviewOnly
    server = {"preview": True}

    def fetch(url, headers):
        if not server["preview"]:
            return 304, {}, b""                              # a plan now: the cached list is current
        raise urllib.error.HTTPError(url, 403, "Forbidden", {},
                                     io.BytesIO(b'{"error":"preview_only","reason":"preview_only"}'))
    sf = _feed_with_cache(tmp_path, fetch)
    with pytest.raises(FeedPreviewOnly):
        sf.refresh(force=True)
    assert sf.preview_only is True
    st = sf.status()
    assert st["preview_only"] is True and st["error"] == ""   # said nowhere as an error
    with pytest.raises(FeedPreviewOnly):
        sf.jobs()                                             # the cached 20 rows stay hidden
    assert sf.jobs_path.exists()                              # ...but kept for when access returns
    server["preview"] = False
    sf.set_preview(False)
    assert len(sf.jobs()[0]) == 20


def test_another_403_is_not_taken_for_the_preview(tmp_path):
    def fetch(url, headers):
        raise urllib.error.HTTPError(url, 403, "Forbidden", {}, io.BytesIO(b"<html>bot check</html>"))
    sf = _feed_with_cache(tmp_path, fetch)
    with pytest.raises(Exception):
        sf.refresh(force=True)
    assert sf.preview_only is False


def test_the_board_answers_a_quiet_preview_on_a_403(A, monkeypatch):
    feed = _FakeFeed(preview_rows=_rows(12))
    feed.preview_only = True                                  # the 403 already came
    c = _preview_app(A, monkeypatch, feed, {"tier": "free"})  # an old /me/usage: no access field
    r = c.get("/api/jobs")
    assert r.status_code == 200
    d = r.get_json()
    assert d["preview"] is True and len(d["jobs"]) == 10 and "error" not in d and not d.get("degraded")


def test_board_total_and_preview_rows_come_from_the_broker(tmp_path):
    from sourcing.feedclient import StaticFeed

    def fetch(url, headers):
        if url.endswith("manifest.json"):
            return 200, {}, json.dumps({"count": 254813}).encode()
        if url.endswith("preview.json.gz"):
            return 200, {}, gzip.compress(json.dumps({"jobs": _rows(10)}).encode())
        raise AssertionError(url)
    sf = StaticFeed("https://b.example/v1/feed", tmp_path / "fc", fetch=fetch, token=lambda: "tok")
    assert sf.board_total() == 254813
    rows, _ = sf.preview_rows()
    assert len(rows) == 10 and sf.get(rows[0]["source_id"]) is not None


# --------------------------------------------------------------------------- the page itself
def test_the_preview_page_pieces_are_wired():
    # count line + side link, one "Get all N jobs" instead of the pager, the locked saved searches,
    # the main button by state, "Sign up to apply" only without an account (detail AND sticky
    # header), no View posting
    assert "SJTrial.countLine(LAST_JOBS.length, FEED_ALLTOTAL, T)" in APP_JS
    assert "SJTrial.sideLink(st, T)" in APP_JS
    assert re.search(r"function pagerHtml\(\) \{\s+if \(FEED_PREVIEW", APP_JS)
    assert "pv-getall" in APP_JS and "fp-nav" in APP_JS
    assert re.search(r"function fdMainBtn\(j\) \{[^}]*if \(FEED_PREVIEW\) return [^\n]*SJTrial\.applyLabel\(previewAcct\(\), T\)", APP_JS)
    # (2026-12-15, the glance pane) View posting sits on the pane's meta line, never in the preview
    assert "showPosting: !FEED_PREVIEW" in APP_JS
    # (2026-12-09, one upgrade prompt) no locked alerts pill: Save search, pressed in the preview,
    # opens the plan prompt for alerts instead of its menu
    assert 'id="stratLocked"' not in INDEX and "Daily alerts for new sponsor jobs come with a plan" not in INDEX
    assert "preview.alertsLocked" not in APP_JS
    handler = APP_JS.split('$("#jfSavesSummary")?.addEventListener("click"', 1)[1].split("});", 1)[0]
    assert "FEED_PREVIEW" in handler and "__planPrompt(" in handler
    assert '<script src="{{ url_for(\'static\', filename=\'trial_core.js\') }}"></script>' in INDEX


def test_orb_chat_and_autofill_open_the_plan_prompt_when_not_paid():
    # Maud's chat: the click on the Orb, the assistant; Autofill: every entry, and the last net
    # ((2026-12-17) Help's own help mode opens with no plan: tests/test_help_in_app.py)
    assert re.search(r"function miniOpen\(how, at\) \{\s+if \(!ORB\.on\) return;[\s\S]{0,600}if \(chatLocked\(\) && !MINI\.help\) \{[\s\S]{0,120}planGate\(\"chat\"\)", APP_JS)
    assert 'if (!planGate("chat")) return;' in APP_JS                    # orbOpenChat
    for fn in ("bbFillHere", "pkgFill"):
        body = APP_JS.split(f"async function {fn}(", 1)[1][:400]
        assert 'planGate("autofill")' in body, fn
    assert re.search(r"async function aaFill\(id, opts\) \{[\s\S]{0,700}planGate\(", APP_JS)
    assert re.search(r"async function applyInPane\(opts\) \{[\s\S]{0,300}planGate\(\"autofill\"\)", APP_JS)
    # the prompt is a small dialog with one line and one button, never the outage screen
    assert 'id="planPrompt"' in INDEX and "window.__planPrompt = (kind)" in APP_JS
    for reason in ("trial_not_started", "trial_ended", "paid_only"):
        assert f"{reason}: {{ plan: true }}" in APP_JS
    # without a plan the resume chat stays usable, in the resume page's own panel
    assert "mini: orbChatOn()" in APP_JS


# --------------------------------------------------------------------------- the words (node)
NODE = shutil.which("node")


def _node(expr: str):
    code = f"const S = require({json.dumps(str(TRIAL_JS))}); console.log(JSON.stringify({expr}));"
    out = subprocess.run([NODE, "-e", code], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_trial_line_words():
    now = "Date.parse('2026-12-10T12:00:00Z')"
    st = "{access:'trial',trial:{state:'active',ends_at:'2026-12-15T12:00:00Z',resumes_left:%s}}"
    assert _node(f"S.trialLine({st % 2}, {now})") == "Free trial: 2 resumes left, ends Dec 15"
    assert _node(f"S.trialLine({st % 1}, {now})") == "Free trial: 1 resume left, ends Dec 15"
    soon = "{access:'trial',trial:{state:'active',ends_at:'2026-12-11T08:00:00Z',resumes_left:2}}"
    assert _node(f"S.trialLine({soon}, {now})") == "Your free trial ends tomorrow"
    assert _node("S.trialLine({access:'preview',trial:{state:'ended'}}, 0)") == ""
    assert _node("S.trialLine({access:'paid'}, 0)") == ""


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_preview_words_and_locks():
    assert _node("S.countLine(10, 254813)") == "Showing 10 of 254,813 jobs that sponsor visas"
    assert _node("S.getAllLabel(254813)") == "Get all 254,813 jobs"
    assert _node("S.sideLink({access:'preview',trial:{state:'ended'}})") == {
        "text": "Your free trial has ended.", "link": "See plans", "go": "plans"}
    assert _node("S.sideLink({access:'preview',trial:{state:'none'}})")["link"] == "Sign up for your free trial"
    assert _node("S.wants({access:'preview',trial:{state:'none'}})") == "signin"
    assert _node("S.wants({access:'preview',trial:{state:'ended'}})") == "plans"
    # (2026-12-08) Maud's chat and Autofill open during an active trial, locked in the preview (no
    # trial running, no plan); an old broker (no access) locks nothing
    assert _node("[S.paidLocked({access:'trial',trial:{state:'active'}}), S.paidLocked({access:'preview'}), "
                 "S.paidLocked({access:'paid'}), S.paidLocked({tier:'free'}), "
                 "S.paidLocked({access:'preview',trial:{state:'ended'}}), "
                 "S.paidLocked({access:'trial',trial:{state:'ended'}})]") == [False, True, False, False, True, True]
    # the apply agent stays a plan only, the trial included
    assert _node("[S.agentLocked({access:'trial',trial:{state:'active'}}), S.agentLocked({access:'preview'}), "
                 "S.agentLocked({access:'paid'}), S.agentLocked({tier:'free'})]") == [True, True, False, False]


def test_new_words_have_no_dashes_and_say_resume():
    import llm.broker_client as bc
    texts = [bc.TRIAL_START_TEXT, bc.TRIAL_ENDED_TEXT, bc.PAID_ONLY_TEXT, bc.AI_LIMIT_TEXT,
             TRIAL_JS.read_text(encoding="utf-8")]
    en = json.loads((ROOT / "ui" / "static" / "locales" / "en.json").read_text(encoding="utf-8"))
    texts += [v for k, v in en.items() if k.split(".")[0] in ("trial", "preview", "plan")]
    for t in texts:
        assert not re.search("[–—]", t)
        assert not re.search(r"\bCVs?\b", t)


# --------------------------------------------------------------------------- the broker's contract (PR #446)
def test_trial_end_in_unix_seconds_reaches_the_page_as_iso():
    import ui.app as A
    ends = 1765818000                                          # 2025-12-15T17:00:00Z
    got = A._access_from_usage({"access": "trial", "trial": {"state": "active", "ends_at": ends,
                                                              "resumes_left": 2, "resumes_total": 3}})
    assert got["trial"]["ends_at"] == "2025-12-15T17:00:00Z"
    iso = A._access_from_usage({"access": "trial", "trial": {"state": "active",
                                                             "ends_at": "2026-12-15T12:00:00Z"}})
    assert iso["trial"]["ends_at"] == "2026-12-15T12:00:00Z"   # an ISO string still works
    for bad in (None, True, -5, "", [1]):
        assert A._access_from_usage({"access": "trial", "trial": {"state": "active",
                                                                  "ends_at": bad}})["trial"]["ends_at"] is None


@pytest.mark.skipif(not shutil.which("node"), reason="node is not installed")
def test_trial_line_shows_the_end_day_from_unix_seconds():
    import ui.app as A
    ends = 1765818000
    st = A._access_from_usage({"access": "trial", "trial": {"state": "active", "ends_at": ends,
                                                             "resumes_left": 2, "resumes_total": 3}})
    line = _node(f"S.trialLine({json.dumps(st)}, {(ends - 5 * 86400) * 1000}, null, 'en-US')")
    assert line == "Free trial: 2 resumes left, ends Dec 15"


def test_paid_only_parts_send_their_purpose_to_the_broker(monkeypatch):
    import llm.broker_client as bc
    sent = []

    class Resp:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self): return b'{"text": "ok"}'

    def fake(req, timeout=None):
        sent.append(json.loads(req.data.decode()))
        return Resp()
    monkeypatch.setattr(bc.urllib.request, "urlopen", fake)
    llm = bc.BrokerLLM(auth_token="tok")
    llm._post({"prompt": "p"})
    assert "purpose" not in sent[-1]                           # tailoring: untagged
    llm.purpose = "autofill"
    llm._post({"prompt": "p"})
    assert sent[-1]["purpose"] == "autofill"


def test_the_app_tags_maud_autofill_and_the_agent():
    src = (ROOT / "ui" / "app.py").read_text(encoding="utf-8")
    assert src.count('_llm_for("orb")') >= 2                   # Maud's chat and its close summary
    assert '_llm_for("autofill")' in src
    assert src.count('_llm_for("agent")') >= 4                 # step, critic, letter, asks, run


def test_a_paid_only_refusal_is_a_plan_prompt_not_an_outage(A, monkeypatch):
    from llm.broker_client import BrokerUnavailable
    monkeypatch.setattr(A, "_paid_access", lambda: True)       # the broker is the one to refuse

    class _Refuses:
        purpose = None

        def __getattr__(self, name):
            raise BrokerUnavailable("This comes with a plan.", "paid_only")
    monkeypatch.setattr(A, "_make_llm", lambda: _Refuses())
    import agent.home as H
    monkeypatch.setattr(H, "parse_request",
                        lambda llm, text: (_ for _ in ()).throw(BrokerUnavailable("x", "paid_only")))
    with pytest.raises(BrokerUnavailable):
        A._agent_parse("find me data jobs")
    # the guard answers 402 with the reason, which the page turns into the plan prompt
    app = A.app

    @app.get("/api/_test_refusal")
    @A._guard
    def _r():
        raise BrokerUnavailable("This comes with a plan.", "paid_only")
    r = app.test_client().get("/api/_test_refusal")
    assert r.status_code == 402 and r.get_json()["reason"] == "paid_only"


def test_autofill_plan_answers_402_paid_only_in_the_preview_and_opens_in_the_trial(A, monkeypatch):
    # (2026-12-08) the whole app during an active trial: only the preview is refused
    body = {"url": "https://boards.greenhouse.io/x/jobs/1", "fields": [{"ref": "a", "label": "Name"}]}
    for usage in (PREVIEW, ENDED):
        c = _preview_app(A, monkeypatch, _FakeFeed(full=_rows(3)), usage)
        r = c.post("/api/autoapply/plan", json=body, headers={"X-Tailor-Extension": "1"})
        assert r.status_code == 402 and r.get_json()["reason"] == "paid_only"
    trial = {"access": "trial", "trial": {"state": "active", "ends_at": 1765818000}}
    c = _preview_app(A, monkeypatch, _FakeFeed(full=_rows(3)), trial)
    r = c.post("/api/autoapply/plan", json=body, headers={"X-Tailor-Extension": "1"})
    assert r.get_json().get("reason") != "paid_only"
    assert A._paid_access() is True and A._paid_only_refusal() is None


def test_maud_and_autofill_are_open_in_an_active_trial_and_shut_in_the_preview(A, monkeypatch):
    trial = {"access": "trial", "trial": {"state": "active", "ends_at": 1765818000}}
    stale = {"access": "trial", "trial": {"state": "ended"}}
    paid = {"access": "paid", "trial": {"state": "none"}}
    for usage, open_ in ((PREVIEW, False), (ENDED, False), (stale, False), (trial, True), (paid, True)):
        _preview_app(A, monkeypatch, _FakeFeed(full=_rows(3)), usage)
        assert A._paid_access() is open_, usage
        with A.app.app_context():
            refused = A._paid_only_refusal()
        assert (refused is None) is open_
        if refused is not None:
            assert refused[1] == 402 and refused[0].get_json()["reason"] == "paid_only"


def test_google_sign_in_carries_the_hashed_device_on_the_url(A, monkeypatch):
    import llm.device as dev
    monkeypatch.setattr(dev, "_CACHED", "c" * 64)
    with A.app.test_request_context("/", base_url="http://127.0.0.1:57010"):
        url = A._google_start_url("app")
    assert url.startswith(A.BROKER_URL + "/account/google/start?redirect=")
    assert url.endswith("&device=" + "c" * 64)
    from urllib.parse import parse_qs, urlsplit
    q = parse_qs(urlsplit(url).query)
    assert q["device"] == ["c" * 64] and "device" not in q["redirect"][0]


def test_preview_rows_from_the_manifest_url_carry_their_descriptions(tmp_path):
    from sourcing.feedclient import StaticFeed
    seen = []
    rows = [dict(r, jd_text=f"About role {i}") for i, r in enumerate(_rows(10))]

    def fetch(url, headers):
        seen.append(url)
        if url.endswith("manifest.json"):
            return 200, {}, json.dumps({"count": 254813, "preview": {"url": "preview/v2.json.gz",
                                                                     "count": 10}}).encode()
        if url.endswith("preview/v2.json.gz"):
            return 200, {}, gzip.compress(json.dumps({"feed_version": 1, "generated_at": "x", "count": 10,
                                                      "attribution": "a", "jobs": rows}).encode())
        raise AssertionError(url)                             # no JD shard is fetched
    sf = StaticFeed("https://b.example/v1/feed", tmp_path / "fc", fetch=fetch, token=lambda: "tok")
    got, header = sf.preview_rows()
    assert "https://b.example/v1/feed/preview/v2.json.gz" in seen
    assert len(got) == 10 and "jd_text" not in got[0] and header["attribution"] == "a"
    assert sf.jd(got[3]["source_id"]) == "About role 3"


def test_a_429_preview_limit_shows_the_job_without_a_description(A, monkeypatch, tmp_path):
    from sourcing.feedclient import StaticFeed

    def fetch(url, headers):
        if "/jd/" in url:
            raise urllib.error.HTTPError(url, 429, "Too Many", {},
                                         io.BytesIO(b'{"error":"preview_limit","reason":"preview_limit"}'))
        raise AssertionError(url)
    sf = StaticFeed("https://b.example/v1/feed", tmp_path / "fc", fetch=fetch, token=lambda: "tok")
    sid = _rows(1)[0]["source_id"]
    assert sf.jd_or_limit(sid) == (None, True)
    sf.remember(_rows(1))
    monkeypatch.setattr(A, "_static_feed", lambda: sf)
    monkeypatch.setattr(A, "_feed_serving", lambda: True)
    import sourcing.feedclient as FC
    monkeypatch.setattr(FC, "fetch_board_jd", lambda job, fetch=None: (_ for _ in ()).throw(AssertionError("no board")))
    r = A.app.test_client().get("/api/jobs/detail?source_id=" + sid)
    d = r.get_json()
    assert r.status_code == 200 and d["jd"] == "" and d["jd_limited"] is True and "error" not in d
    assert "data.jd_limited" in APP_JS and "preview.jdLimited" in APP_JS


def test_candidates_403_preview_only_does_not_pause_the_search(tmp_path):
    from sourcing.remotesearch import RemoteSearch, SearchPreviewOnly
    calls = []

    def fetch(url, auth, timeout):
        calls.append(url)
        if "/candidates" in url:
            return 403, b'{"error":"preview_only","reason":"preview_only"}'
        return 200, json.dumps({"jobs": _rows(10), "next_cursor": None, "preview": True}).encode()
    rs = RemoteSearch("https://b.example", tmp_path / "rs", token=lambda: "tok", fetch=fetch)
    with pytest.raises(SearchPreviewOnly):
        rs.candidates({}, ["Data Engineer"])
    assert not rs.down()
    assert len(rs.search({"q": "data"}, limit=10)["jobs"]) == 10
