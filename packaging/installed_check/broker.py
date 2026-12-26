"""The stand-in company server for packaging/installed_check/run.cjs: the one of tests/test_two_accounts.py
plus canned AI answers and one plain application form. Nothing leaves the computer and no AI is used.

Prints one JSON line when it is up: {url, form, routes, mark, resume, ...}. Run from the repository root."""

from __future__ import annotations

import json
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

try:
    import pytest  # noqa: F401
except ImportError:                       # the release build has no pytest; only its decorators are used
    from unittest.mock import MagicMock
    sys.modules["pytest"] = MagicMock()

from tests import test_two_accounts as T  # noqa: E402

ANSWER = "Hello from the installed app check."
FORM = """<!doctype html><title>Apply: Data Analyst at Acme</title><body style="font:15px system-ui;max-width:640px;margin:40px auto">
<h1>Data Analyst</h1><p>Acme Corp</p><form onsubmit="document.title='SENT';return false">
<p><label>First name <input name="first_name" required></label></p><p><label>Last name <input name="last_name" required></label></p>
<p><label>Email <input name="email" type="email" required></label></p><p><label>Phone <input name="phone" type="tel"></label></p>
<p><button type="submit">Submit application</button></p></form></body>"""

# Ben's resume, and what a real model would read out of it. Only a request that carries the resume's own
# words gets this answer, so an app that never sent the file's text fails the check.
EMPLOYER = "Northwind Analytics"
RESUME = ["Ben Example", "ben@example.com  312 555 0177", "Experience", f"{EMPLOYER}, Chicago, IL",
          "Data Analyst, 2022 to 2025", "Built weekly sales dashboards in Tableau used by 40 store managers.",
          "Education", "Lakeshore State University, B.S. in Statistics, 2022", "Skills", "Python, SQL, Tableau"]
KIND = {"kind": "resume", "what": "a resume", "line": "This looks like a resume."}
PROFILE = {"identity": {"name": "Ben Example", "email": "ben@example.com", "phone": "312 555 0177"},
           "experience": [{"org": EMPLOYER, "location": "Chicago, IL", "roles": [
               {"title": "Data Analyst", "dates": "2022 to 2025",
                "bullets": ["Built weekly sales dashboards in Tableau used by 40 store managers."]}]}],
           "education": [{"school": "Lakeshore State University", "degree": "B.S. in Statistics", "date": "2022"}],
           "projects": [], "skills": {"Tools": "Python, SQL, Tableau"}}


def _resume_file() -> str:
    from docx import Document
    d = Document()
    for line in RESUME:
        d.add_paragraph(line)
    out = Path(tempfile.mkdtemp(prefix="sj-check-resume-")) / "My resume.docx"
    d.save(str(out))
    return str(out)


def main() -> None:
    b = T.Broker()
    h = b.srv.RequestHandlerClass
    get, post = h.do_GET, h.do_POST

    def do_get(self):
        if self.path.startswith("/apply"):
            raw = FORM.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return None
        if self.path == "/health":
            return self._out(200, {"ok": True, "real_providers": True})
        if self.path == "/account/student" and self._who():
            return self._out(200, {"verified": False, "eligible": False})
        return get(self)

    def do_post(self):
        if self.path == "/llm/complete":
            raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if not self._who():
                return self._out(401, {})
            text = ANSWER
            # a resume being read: slow enough to see the bar. One word, because the app marks the
            # spaces of an added file before the AI sees it (intake/doc_safety.py).
            if EMPLOYER.split()[0].encode() in raw:
                small = (json.loads(raw).get("max_tokens") or 0) <= 400
                time.sleep(1 if small else 4)
                text = json.dumps(KIND if small else PROFILE)
            return self._out(200, {"text": text, "content": [{"type": "text", "text": text}],
                                   "stop_reason": "end_turn", "model": "stand-in",
                                   "usage": {"input_tokens": 1, "output_tokens": 1}})
        return post(self)

    h.do_GET, h.do_POST = do_get, do_post
    print(json.dumps({"url": b.url, "form": b.url + "/apply", "answer": ANSWER, "routes": T._get_routes(),
                      "mark": T.MARK, "anna": T.ANNA, "ben": T.BEN, "resume": _resume_file(), "employer": EMPLOYER}), flush=True)
    while True:
        time.sleep(60)


if __name__ == "__main__":
    main()
