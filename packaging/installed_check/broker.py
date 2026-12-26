"""The stand-in company server for packaging/installed_check/run.cjs: the one of tests/test_two_accounts.py
plus canned AI answers and one plain application form. Nothing leaves the computer and no AI is used.

Prints one JSON line when it is up: {url, form, routes, mark}. Run from the repository root."""

from __future__ import annotations

import json
import sys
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
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if not self._who():
                return self._out(401, {})
            return self._out(200, {"text": ANSWER, "content": [{"type": "text", "text": ANSWER}],
                                   "stop_reason": "end_turn", "model": "stand-in",
                                   "usage": {"input_tokens": 1, "output_tokens": 1}})
        return post(self)

    h.do_GET, h.do_POST = do_get, do_post
    print(json.dumps({"url": b.url, "form": b.url + "/apply", "answer": ANSWER, "routes": T._get_routes(),
                      "mark": T.MARK, "anna": T.ANNA, "ben": T.BEN}), flush=True)
    while True:
        time.sleep(60)


if __name__ == "__main__":
    main()
