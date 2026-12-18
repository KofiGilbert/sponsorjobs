"""A fresh install with no trial or plan yet (2026-12-18): the preview refusal arrives gzipped.

Kofi installed v0.1.2 on a clean Mac and Home's "Today" strip sat on grey loading cards. The
broker's edge gzips its JSON refusals, and the app asks for gzip, so the 403 preview_only on the
whole list's parts arrived compressed. Read as it came, the word was never found: a preview
account's refused list looked like a "part gone" failure and was retried three times (every part,
every try) while the board waited, and when the broker's /me/usage did not answer, the 10-job
preview was never switched on from the refusal (the board ended on "Couldn't load jobs").
Offline.
"""
from __future__ import annotations

import gzip
import io
import json
import threading
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from sourcing import feedclient
from sourcing.feedclient import FeedPreviewOnly, StaticFeed, is_preview_refusal
from sourcing.feedfile import MANIFEST_FILE, PARTS_DIR, write_feed

REFUSAL = json.dumps({"error": "Start your free trial to see every job.", "reason": "preview_only"}).encode()


# --------------------------------------------------------------------------- the gzipped refusal
def test_a_gzipped_preview_refusal_is_recognised():
    assert is_preview_refusal(REFUSAL)
    assert is_preview_refusal(gzip.compress(REFUSAL))
    assert not is_preview_refusal(gzip.compress(b'{"error":"not found"}'))
    assert not is_preview_refusal(b"\x1f\x8b broken")                   # never raises


def test_a_gzipped_preview_limit_is_recognised():
    body = gzip.compress(json.dumps({"reason": "preview_limit"}).encode())
    exc = urllib.error.HTTPError("u", 429, "Too Many", {}, io.BytesIO(body))
    assert feedclient._is_preview_limit(exc)
    assert feedclient._is_preview_limit(body)


def _rows(n):
    return [{"source_id": f"greenhouse:acme:{i}", "source": "greenhouse", "company": "Acme",
             "title": f"Data Engineer {i}", "location": "Austin, TX", "us": True, "visa": [],
             "url": f"https://acme.example/{i}/{'x' * 40}{i}", "posted_at": "2026-12-01"}
            for i in range(n)]


class _EdgeOrigin:
    """A built feed served like the broker serves a preview account: the manifest, and every part
    refused with 403 preview_only, gzipped with Content-Encoding (as Cloudflare sends it)."""

    def __init__(self, root: Path):
        self.root = root
        self.parts: list[str] = []
        origin = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                rel = self.path.split("/feed/", 1)[-1]
                if rel.startswith(PARTS_DIR + "/"):
                    origin.parts.append(rel)
                    body = gzip.compress(REFUSAL)
                    self.send_response(403)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Encoding", "gzip")
                else:
                    p = origin.root / rel
                    if not p.is_file():
                        self.send_response(404)
                        self.end_headers()
                        return
                    body = p.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/feed"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def edge(tmp_path, monkeypatch):
    monkeypatch.setattr(feedclient, "PART_PAUSE", 0)
    site = tmp_path / "site"
    man = write_feed(site, _rows(900), {}, jobs_url="", generated_at="2026-12-18T12:00:00+00:00",
                     part_bytes=1000)
    assert len(man["parts"]["files"]) > 6 and (site / MANIFEST_FILE).exists()
    o = _EdgeOrigin(site)
    yield o
    o.close()


def test_a_preview_account_stops_at_the_first_refused_part(tmp_path, edge):
    sf = StaticFeed(edge.url, tmp_path / "cache", retry_pause=0, legacy_parts=True)
    with pytest.raises(FeedPreviewOnly):
        sf.refresh(force=True)
    assert sf.preview_only is True
    # one refusal (per worker) is enough: not every part, not three attempts of every part
    assert 1 <= len(edge.parts) <= feedclient.PART_WORKERS
    st = sf.status()
    assert st["preview_only"] is True and st["error"] == "" and not st["downloading"]
    assert sf.due() is False                                   # no futile download at the next ask
    with pytest.raises(FeedPreviewOnly):
        sf.jobs()                                              # the board turns to the preview
