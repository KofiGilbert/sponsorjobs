"""Two people, one computer: nobody ever sees the other's data (ui/account_space.py).

Each account's data is its own (2026-12-25). This test runs the REAL engine
as its own process, against a stand-in broker, and restarts it when it asks to be (as the desktop shell does):

  * Anna fills the app: every kind of data it keeps carries her marker word;
  * she signs out and Ben signs in. EVERY page the engine can answer is read as Ben, and every file
    in his folder and in the shared folder: her marker may appear nowhere;
  * Anna signs in again and finds everything; deleting her account leaves no trace of her.

A new kind of saved data is covered without touching this file: it lands in the account's folder by
default, and a new name in the shared folder fails test_only_public_files_are_shared.
"""

from __future__ import annotations

import base64
import http.server
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from ui import account_space as S

ROOT = Path(__file__).resolve().parents[1]
ANNA, BEN = "anna@example.com", "ben@example.com"
MARK = "Zyxanna"                      # one word that exists nowhere but in Anna's data
TOKEN = "s" * 64
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")


def _port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Broker:
    """The company's server, in memory: accounts by email, tokens, sign-in with any 6 digits."""

    def __init__(self):
        self.accounts: dict = {}      # account id -> email or None
        self.tokens: dict = {}        # token -> account id
        me = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _out(self, code, body):
                raw = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _who(self):
                return me.tokens.get((self.headers.get("Authorization") or "").removeprefix("Bearer "))

            def do_GET(self):
                acct = self._who()
                if self.path == "/account/me":
                    return self._out(200, {"account_id": acct, "email": me.accounts[acct]}) if acct else self._out(401, {})
                if self.path == "/me/usage":
                    if not acct:
                        return self._out(401, {})
                    paid = me.accounts[acct] is not None       # no email yet: the sign-in screen first
                    return self._out(200, {"tier": "pro" if paid else "free", "access": "paid" if paid else "preview",
                                           "trial": {"state": "none"}})
                return self._out(404, {})

            def do_POST(self):
                b = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                acct = self._who()
                if self.path == "/account/register":
                    a = me.account(None)
                    return self._out(200, {"account_id": a, "token": me.token(a)})
                if self.path == "/account/email/start":
                    return self._out(200, {"sent": True})
                if self.path == "/account/email/verify":
                    a = next((k for k, e in me.accounts.items() if e == b["email"]), None)
                    if a is None and acct and me.accounts[acct] is None:
                        me.accounts[acct] = b["email"]
                        a = acct
                    a = a or me.account(b["email"])
                    return self._out(200, {"token": me.token(a), "account_id": a, "email": b["email"]})
                if self.path == "/account/revoke":
                    me.tokens.pop((self.headers.get("Authorization") or "").removeprefix("Bearer "), None)
                    return self._out(200, {})
                if self.path == "/account/delete" and acct:
                    me.accounts.pop(acct)
                    me.tokens = {t: a for t, a in me.tokens.items() if a != acct}
                    return self._out(200, {})
                return self._out(404, {})

        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def account(self, email):
        a = "acct_" + secrets.token_hex(6)
        self.accounts[a] = email
        return a

    def token(self, a):
        t = "tok_" + secrets.token_hex(12)
        self.tokens[t] = a
        return t


class Computer:
    """One computer: a data folder, and the engine, started again whenever it asks (exit 75)."""

    def __init__(self, tmp: Path, broker: Broker):
        self.data = tmp / "data"
        self.data.mkdir(parents=True, exist_ok=True)
        self.broker, self.port, self.proc = broker, _port(), None
        self.log = open(tmp / "engine.log", "ab")

    def start(self):
        env = {k: v for k, v in os.environ.items()
               if not k.startswith(("TAILOR_", "RESUME_AGENT_", "JOBS_", "ANTHROPIC", "OPENAI"))}
        env.update({"RESUME_AGENT_DATA_DIR": str(self.data), "RESUME_AGENT_CRED_FILE": str(self.data / "credentials.env"),
                    "TAILOR_SERVER_ONLY": "1", "TAILOR_PORT": str(self.port), "TAILOR_BROKER_URL": self.broker.url,
                    "TAILOR_EDITION": "official", "TAILOR_SESSION_TOKEN": TOKEN, "TAILOR_SHELL_RESTARTS": "1",
                    "JOBS_FEED_URL": self.broker.url + "/feed", "JOBS_FIRST_CRAWL": "0", "TAILOR_NO_WARMUP": "1",
                    "PYTHONUNBUFFERED": "1"})
        self.proc = subprocess.Popen([sys.executable, "-m", "ui.app"], cwd=ROOT, env=env,
                                     stdout=self.log, stderr=self.log)
        for _ in range(240):
            if self.proc.poll() is not None:
                raise AssertionError(f"the engine ended while starting ({self.proc.returncode})")
            try:
                if self.call("/api/lock/status")[0] == 200:
                    return self
            except OSError:
                pass
            time.sleep(0.25)
        raise AssertionError("the engine did not start")

    def call(self, path, body=None, method=None, raw=None, ctype="application/json"):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data,
                                     method=method or ("POST" if data is not None else "GET"),
                                     headers={"X-Tailor-Session": TOKEN, "Content-Type": ctype})
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def ok(self, path, body=None, **kw):
        st, raw = self.call(path, body, **kw)
        assert st == 200, (path, st, raw[:300])
        return json.loads(raw)

    def restarted(self):
        """The engine must end by itself with the restart code; then it starts again."""
        assert self.proc.wait(20) == S.RESTART_CODE
        return self.start()

    def sign_in(self, email):
        r = self.ok("/api/account/email/verify", {"email": email, "code": "123456"})
        if r.get("restart"):
            self.restarted()
        assert self.ok("/api/account/status")["email"] == email

    def sign_out(self):
        assert self.ok("/api/account/signout", {})["restart"] is True
        self.restarted()

    def folder(self) -> Path:
        return self.data / S.ACCOUNTS / json.loads((self.data / S.STATE_NAME).read_text())["active"]

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait(20)


def _fill(c: Computer):
    """Anna uses the app: one of everything it can keep without an AI."""
    m = MARK
    c.ok("/api/profile/identity", {"name": f"Anna {m}", "email": ANNA, "phone": "312 555 0142", "location": f"{m} City"})
    c.ok("/api/profile/answers", {"work_auth_us": "Yes", "needs_sponsorship": "Yes"})
    c.ok("/api/answers", {"question": "What is your notice period?", "answer": f"Two weeks {m}"})
    job = {"source_id": "greenhouse:x:1", "source": "greenhouse", "company": f"{m} Robotics", "title": "Data Analyst",
           "location": "Chicago", "url": "https://boards.greenhouse.io/x/jobs/1"}
    c.ok("/api/jobs/save", {"source_id": job["source_id"], "saved": True, "job": job})
    c.ok("/api/strategies", {"name": f"{m} search", "filters": {"q": m}})
    c.ok("/api/folders", {"add": f"{m} folder"})
    c.ok("/api/projects/ideas/saved", {"idea": {"title": f"{m} idea", "pitch": m, "repo": m.lower()}})
    c.call("/api/projects/start", {"idea": {"title": f"{m} project", "skills": ["SQL"]}, "build": False})
    c.ok("/api/watchlist", {"ats": "greenhouse", "board_id": m.lower(), "company": f"{m} Watch"})
    boundary = "xx77"
    c.ok("/api/profile/photo", raw=(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n'
                                    f"Content-Type: image/png\r\n\r\n").encode() + PNG + f"\r\n--{boundary}--\r\n".encode(),
         ctype=f"multipart/form-data; boundary={boundary}")
    # the rest, straight into her folder: a kept resume, its files, the sign-ins and keys
    f = c.folder()
    sys.path.insert(0, str(ROOT))
    from ui.records import CVRecords
    recs = CVRecords(str(f / "resume_agent.db"))
    recs.add(role=f"{m} Analyst", company=f"{m} Bank", coverage=0.9, pdf_path=str(f / "cv_build" / "a.pdf"),
             jd_label=m, data={"jd_text": f"{m} posting"}) if hasattr(recs, "add") else None
    recs.close()
    for rel in ("cv_build/a.tex", "uploads/resume.txt", "palace/transcripts/default.jsonl", "preps.json.note", "brand_new_store.json"):
        (f / rel).parent.mkdir(parents=True, exist_ok=True)
        (f / rel).write_text(f"{m} {rel}", encoding="utf-8")
    with open(f / "credentials.env", "a", encoding="utf-8") as fh:
        fh.write(f"GITHUB_TOKEN=ghp_{m}\nGITHUB_LOGIN={m}\nPORTAL_EXAMPLE_COM={m}-password\n")


def _get_routes() -> list[str]:
    """Every address the engine answers without a value in it, read from the engine itself."""
    src = (ROOT / "ui" / "app.py").read_text(encoding="utf-8")
    routes = re.findall(r'^@app\.(?:get|route)\("([^"<]+)"', src, re.M)
    # not reads: they open something, or belong to a sign-in in the person's browser
    skip = {"/api/open", "/api/whereami", "/session/start", "/account/google/done", "/github/app/done"}
    return sorted(set(routes) - skip)


def _read_everything(c: Computer) -> dict:
    out = {}
    # The public job list starts downloading when the engine starts, and until that settles the Jobs
    # page says "loading" and holds no rows for anybody: wait, so two reads can be compared.
    for _ in range(120):
        if not c.ok("/api/jobs").get("loading"):
            break
        time.sleep(0.25)
    else:
        raise AssertionError("the job list never settled")
    for r in [*_get_routes(), "/api/jobs?saved=1"]:
        try:
            out[r] = c.call(r)
        except OSError as e:
            out[r] = (0, str(e).encode())
    assert c.proc.poll() is None, "the engine stopped while it was being read"
    return out


def _files_with_mark(folder: Path, skip: Path | None = None) -> list[str]:
    out = []
    for p in folder.rglob("*"):
        if not p.is_file() or (skip and skip in p.parents):
            continue
        blob = p.read_bytes()
        if MARK.encode() in blob or MARK.lower().encode() in blob or MARK.lower() in str(p.relative_to(folder)).lower() \
                or ANNA.encode() in blob:
            out.append(str(p.relative_to(folder)))
    return out


def _hits(pages: dict) -> list[str]:
    return [r for r, (_st, b) in pages.items() if MARK.lower().encode() in b.lower() or ANNA.encode() in b]


@pytest.fixture(scope="module")
def story(tmp_path_factory):
    """The whole evening on one computer, once; the tests below read what was seen."""
    tmp = tmp_path_factory.mktemp("computer")
    c = Computer(tmp, Broker()).start()
    s = {"c": c}
    try:
        c.sign_in(ANNA)
        _fill(c)
        s["anna_dir"] = c.folder()
        s["anna_sees"] = _read_everything(c)
        s["anna_files"] = _files_with_mark(c.folder())
        c.sign_out()
        s["out_sees"] = _read_everything(c)          # nobody signed in: the next person is at the keyboard
        s["out_status"] = c.ok("/api/account/status")
        c.sign_in(BEN)
        s["ben_dir"] = c.folder()
        s["ben_sees"] = _read_everything(c)
        s["ben_files"] = _files_with_mark(c.data, skip=s["anna_dir"])
        s["root_names"] = sorted(p.name for p in c.data.iterdir())
        c.ok("/api/profile/identity", {"name": "Ben Quist", "email": BEN})
        c.sign_out()
        c.sign_in(ANNA)
        s["anna_back_dir"] = c.folder()
        s["anna_back"] = _read_everything(c)
        yield s
    finally:
        c.stop()


def test_the_check_has_teeth(story):
    """Anna's own data IS found in many of the pages and files read, so an empty result for Ben
    means something."""
    assert len(_hits(story["anna_sees"])) >= 10, _hits(story["anna_sees"])
    assert len(story["anna_files"]) >= 8, story["anna_files"]
    assert len(_get_routes()) > 90


def test_after_sign_out_nothing_of_hers_is_left_on_screen(story):
    assert story["out_status"]["email"] is None
    hits = _hits(story["out_sees"])
    # the one thing kept on purpose: the last email, filled in on "Welcome back" (like Slack)
    assert [h for h in hits if h not in ("/", "/api/account/status")] == []
    assert MARK.lower().encode() not in b"".join(b for _s, b in story["out_sees"].values()).lower()


def test_the_next_person_sees_nothing_of_hers(story):
    assert story["ben_dir"] != story["anna_dir"]
    assert _hits(story["ben_sees"]) == []
    # what "/" and the status say about the last email is Ben's by now
    assert ANNA.encode() not in b"".join(b for _s, b in story["ben_sees"].values())


def test_no_file_outside_her_folder_mentions_her(story):
    assert story["ben_files"] == []


def test_only_public_files_are_shared(story):
    """A new name in the shared folder must be added to account_space.SHARED on purpose, and only
    when it says nothing about a person. Personal data goes under _DATA."""
    extra = [n for n in story["root_names"] if n not in (S.ACCOUNTS, S.STATE_NAME) and not S.is_shared(n)]
    assert extra == []


@pytest.mark.skipif(os.name != "posix", reason="Windows keeps the folder private to the user itself")
def test_other_users_of_the_computer_cannot_read_her_files(story):
    loose = [str(p) for p in story["anna_dir"].rglob("*") if p.stat().st_mode & 0o077
             and p.name not in ("brand_new_store.json", "resume.txt", "a.tex", "default.jsonl", "preps.json.note")
             and p.name not in ("uploads", "cv_build", "palace", "transcripts")]      # written by this test
    assert loose == [] and story["anna_dir"].stat().st_mode & 0o077 == 0


def test_she_finds_everything_when_she_signs_in_again(story):
    assert story["anna_back_dir"] == story["anna_dir"]
    lost = set(_hits(story["anna_sees"])) - set(_hits(story["anna_back"]))
    assert lost == set()
    assert "/api/jobs?saved=1" in _hits(story["anna_back"])      # the job she saved
    assert b"Ben Quist" not in b"".join(b for _s, b in story["anna_back"].values())


def test_deleting_the_account_leaves_no_trace(story):
    c = story["c"]
    r = c.ok("/api/account/delete", {"email": ANNA, "erase_local": True})
    assert r["deleted"] and r["restart"]
    c.restarted()
    assert not story["anna_dir"].exists()
    assert _files_with_mark(c.data) == []
    # the empty folders each sign-out opened did not pile up: Ben's and the open one
    assert len(list((c.data / S.ACCOUNTS).iterdir())) == 2


# ------------------------------------------------------------------ the folders themselves
def _space(tmp_path, **kw):
    return S.Space(tmp_path / "d", **kw).open()


def test_an_owned_folder_is_never_opened_for_somebody_else(tmp_path):
    s = _space(tmp_path)
    a = s.key
    assert s.belongs_elsewhere("acct_a", ANNA) == ""         # nobody's yet: hers now
    b = s.belongs_elsewhere("acct_b", BEN)                   # signed in over her
    assert b and b != a and s.owner(a)["id"] == "acct_a"
    s.switch(b)
    s = _space(tmp_path)
    assert s.key == b and s.belongs_elsewhere("acct_b", BEN) == ""
    assert s.belongs_elsewhere("acct_a", ANNA) == a


def test_sign_ins_at_the_same_moment_never_share_a_folder(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    for i in range(20):
        s = _space(tmp_path / str(i))
        gate = threading.Barrier(8)

        def sign_in(n, s=s, gate=gate):
            gate.wait()
            return s.belongs_elsewhere(f"acct_{n}", f"p{n}@example.com") or s.key

        with ThreadPoolExecutor(8) as ex:
            keys = list(ex.map(sign_in, range(8)))
        assert len(set(keys)) == 8
        for n, k in enumerate(keys):
            assert s.owner(k) == {"id": f"acct_{n}", "email": S.email_hash(f"p{n}@example.com")}


def test_the_same_email_finds_its_folder_after_the_account_was_made_again(tmp_path):
    s = _space(tmp_path)
    s.belongs_elsewhere("acct_a", ANNA)
    a = s.key
    s.switch(s.new_folder())
    s = _space(tmp_path)
    assert s.belongs_elsewhere("acct_new", " Anna@Example.com ") == a


def test_an_older_install_moves_into_the_last_persons_folder(tmp_path):
    d = tmp_path / "d"
    (d / "uploads").mkdir(parents=True)
    (d / "uploads" / "r.txt").write_text(MARK)
    (d / "resume_agent.db").write_text(MARK)
    (d / "sponsors.db").write_text("public")
    (d / "credentials.env").write_text(f"TAILOR_ACCOUNT_TOKEN=t\nTAILOR_LAST_EMAIL={ANNA}\nTAILOR_SIGNED_IN_HERE=1\n")
    s = _space(tmp_path)
    assert (s.folder() / "uploads" / "r.txt").read_text() == MARK and (d / "sponsors.db").exists()
    assert sorted(p.name for p in d.iterdir()) == ["account.json", "accounts", "sponsors.db"]
    assert s.device("last_email") == ANNA
    assert s.belongs_elsewhere("acct_b", BEN) != ""          # hers, whoever signs in first
    assert s.belongs_elsewhere("acct_a", ANNA) == ""


def test_an_older_install_with_no_email_opens_only_for_the_sign_in_saved_in_it(tmp_path):
    for saved in (False, True):
        d = tmp_path / str(saved) / "d"
        d.mkdir(parents=True)
        (d / "resume_agent.db").write_text(MARK)
        (d / "credentials.env").write_text("TAILOR_ACCOUNT_TOKEN=t\n")
        s = _space(tmp_path / str(saved))
        assert (s.folder() / "resume_agent.db").exists() and s.owned()
        other = s.belongs_elsewhere("acct_b", BEN, saved=saved)
        assert (other == "") is saved                        # a new sign-in never gets the old files
        assert (s.folder() / "resume_agent.db").exists()     # and they are kept


def test_a_damaged_owner_file_does_not_free_the_folder(tmp_path):
    for text in ("", "not json", "[]", '{"id": 5, "email": ["x"]}', '{"id": "", "email": "short"}'):
        s = _space(tmp_path)
        s.belongs_elsewhere("acct_a", ANNA)
        (s.folder() / S.OWNER).write_text(text)
        assert s.belongs_elsewhere("acct_b", BEN) not in ("", s.key), text
        assert s.belongs_elsewhere("acct_a", ANNA, saved=True) == ""      # her own sign-in is there
        s.switch(s.new_folder(), erase=True)


@pytest.mark.skipif(os.name != "posix", reason="links need extra rights on Windows")
def test_a_link_is_never_an_account_folder(tmp_path):
    s = _space(tmp_path)
    s.belongs_elsewhere("acct_a", ANNA)
    a, link = s.key, "f" * 24
    (s.root / S.ACCOUNTS / link).symlink_to(s.folder(a))
    (s.root / S.STATE_NAME).write_text(json.dumps({"active": link}))
    s = _space(tmp_path)
    assert s.key not in (a, link) and s.belongs_elsewhere("acct_a", ANNA) == a


def test_a_lost_state_file_shows_an_empty_app_not_somebody_elses(tmp_path):
    s = _space(tmp_path)
    s.belongs_elsewhere("acct_a", ANNA)
    a = s.key
    (tmp_path / "d" / S.STATE_NAME).write_text("not json")
    s = _space(tmp_path)
    assert s.key != a and not s.owned()
    assert s.belongs_elsewhere("acct_a", ANNA) == a


def test_erase_everything_keeps_only_the_sign_in(tmp_path):
    s = _space(tmp_path)
    s.belongs_elsewhere("acct_a", ANNA)
    old = s.folder()
    (old / "credentials.env").write_text("TAILOR_ACCOUNT_TOKEN=t\n")
    (old / "saved_ideas.json").write_text(MARK)
    new = s.erase_keep_signin()
    s = _space(tmp_path)
    assert s.key == new and not old.exists()
    assert sorted(p.name for p in s.folder().iterdir()) == ["credentials.env", "owner.json"]
    assert s.belongs_elsewhere("acct_a", ANNA) == ""


def test_the_autofill_log_reader_opens_the_open_accounts_log(tmp_path, monkeypatch):
    from scripts import autofill_runs
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "d"))
    assert autofill_runs.default_log() == tmp_path / "d" / "stoplog.jsonl"      # an older install
    s = _space(tmp_path)
    assert autofill_runs.default_log() == s.folder() / "stoplog.jsonl"


def test_folder_names_and_modes_say_nothing_and_stay_private(tmp_path):
    s = _space(tmp_path)
    s.belongs_elsewhere("acct_a", ANNA)
    assert ANNA not in (s.folder() / "owner.json").read_text() and S.valid_key(s.key)
    if os.name == "posix":
        assert s.folder().stat().st_mode & 0o077 == 0
    for bad in ("../x", "", None, "a" * 23, s.root.name):
        with pytest.raises((ValueError, TypeError)):
            s.switch(bad)


def test_the_shell_keeps_one_profile_per_account():
    """Cookies, saved job site sign-ins, page storage and logs (shell-electron/account_space.js)."""
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_account_space.js")],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stderr[-2000:]
    js = (ROOT / "shell-electron" / "account_space.js").read_text(encoding="utf-8")
    assert f"RESTART_CODE = {S.RESTART_CODE};" in js
