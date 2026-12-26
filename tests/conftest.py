"""Shared fixtures for the Phase-1 acceptance tests.

Everything here is offline: a sample TEMPLATE (the repo's config file), a saved
PROFILE, sample JDs, and the deterministic FakeLLM. No job board, browser, or
network is involved (CLAUDE.md §12).
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

import pytest

# Make the project packages importable when pytest runs from the repo root.
ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# One data folder, straight where the test says: most tests hand the engine a folder and look inside
# it. The real per-account folders are on in tests/test_two_accounts.py (ui/account_space.py).
os.environ.setdefault("TAILOR_ACCOUNT_SPACES", "0")

from llm.base import FakeLLM  # noqa: E402
from tailoring.compiler import find_pdflatex  # noqa: E402

TEMPLATE_PATH = ROOT / "config" / "resume_shetty.tex"


def _ocr_available() -> bool:
    try:
        from intake.cv_import import ocr_available
        return ocr_available()
    except Exception:
        return False


# OCR tests are skipped (not failed) where RapidOCR isn't importable.
requires_ocr = pytest.mark.skipif(
    not _ocr_available(),
    reason="rapidocr-onnxruntime not available (OCR layer)",
)


def _pdflatex_available() -> bool:
    try:
        find_pdflatex()
        return True
    except FileNotFoundError:
        return False


# Tests that actually compile LaTeX are skipped (not failed) if no engine exists,
# so the pure-logic acceptance tests still run anywhere.
requires_latex = pytest.mark.skipif(
    not _pdflatex_available(),
    reason="no pdflatex/MiKTeX toolchain available",
)


@pytest.fixture(autouse=True)
def _no_posting_checks_over_the_network(monkeypatch):
    """The free open-or-closed check (sourcing/liveness.py) runs before tailoring and applying.
    In tests it never reaches the network: every posting reads "unknown" (never closed) unless a
    test hands the check its own answers (tests/test_liveness.py)."""
    from sourcing import liveness
    liveness.clear_cache()
    monkeypatch.setattr(liveness, "http_get", lambda url, *a, **k: liveness.Resp(0, "", url))
    yield
    liveness.clear_cache()


@pytest.fixture
def template_source() -> str:
    return TEMPLATE_PATH.read_text(encoding="utf-8")


@pytest.fixture
def fake_llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
def workdir(tmp_path) -> Path:
    d = tmp_path / "build"
    d.mkdir()
    return d


@pytest.fixture
def sample_profile() -> dict:
    """A saved PROFILE. Content mirrors the kind of material a person supplies;
    it deliberately supports some JD terms (Python, SQL, risk management,
    machine learning) and not others (Kubernetes, Kafka)."""
    return {
        "name": "Jonathan Dobson",
        "contact": {
            "email": "jonathandobson@example.com",
            "phone": "(312) 555-0187",
            "location": "Chicago, IL",
        },
        "experience": [
            {
                "company": "Torbeck Capital",
                "role": "Quantitative Risk Associate",
                "dates": "Feb 2023 - Present",
                "highlights": [
                    "Built portfolio risk and stress-testing models in Python.",
                    "Backtested model performance on historical market moves.",
                    "Led validation of model changes and risk-framework rollout.",
                ],
            },
            {
                "company": "Zenith",
                "role": "Senior Software Developer",
                "dates": "July 2018 - July 2021",
                "highlights": [
                    "Built an NLP engine using machine learning in Python.",
                    "Built REST API integrations and cloud infrastructure on AWS.",
                    "Used SQL and data pipelines for reporting.",
                ],
            },
        ],
        "skills": [
            "Python", "C++", "SQL", "AWS", "risk management",
            "machine learning", "statistical modeling", "REST API",
        ],
    }


@pytest.fixture
def jd_quant() -> str:
    """A quant-risk JD whose terms are mostly supported by the profile."""
    return (
        "Quantitative Risk Analyst. We are looking for a candidate strong in "
        "Python and SQL to build risk management models. Experience with "
        "machine learning, statistical modeling, and backtesting is required. "
        "Familiarity with AWS and REST API design is a plus. You will work on "
        "market risk and portfolio theory for derivatives."
    )


@pytest.fixture
def jd_swe() -> str:
    """A distinct software-engineering JD, some terms unsupported by the profile
    (Kubernetes, Kafka) so the coverage report has real gaps."""
    return (
        "Senior Software Engineer. Build scalable REST API services in Python. "
        "Must have experience with AWS, Kubernetes, and Kafka. Strong SQL and "
        "cloud infrastructure skills required. Machine learning exposure a plus."
    )


@pytest.fixture(autouse=True)
def _no_first_open_crawl(monkeypatch):
    """The Jobs route starts a real background crawl of 1,100 boards when the local store is
    empty (ui.app._kick_local_crawl). Under test that would hit the network from every test
    that touches /api/jobs. An env switch is used rather than a monkeypatched function because
    several fixtures reload ui.app, which would discard a patched attribute. The bundled H-1B
    seed loads SYNCHRONOUSLY here (JOBS_SYNC_SEED=1): the app merges it on a background thread,
    but tests that open a fresh sponsor DB and read its counts straight away need it in place;
    the one test of the background path unsets this itself (tests/test_h1b_data.py)."""
    monkeypatch.setenv("JOBS_FIRST_CRAWL", "0")
    monkeypatch.setenv("JOBS_SYNC_SEED", "1")
    # A dev checkout may hold prerendered template previews (dist-data/template-previews, what the
    # installer ships); tests compile their own unless they point here themselves.
    monkeypatch.setenv("TAILOR_SHIPPED_PREVIEWS", str(Path(__file__).parent / "_no_shipped_previews"))
    # Project dates from GitHub (ui/github_dates.py) stay off the network; the tests of that
    # path set it back and replace its FETCH seam.
    monkeypatch.setenv("GITHUB_DATES_FETCH", "0")
    # Connect GitHub's "is the Worker set up" probe (ui/github_app.py) stays off the network too;
    # tests/test_github_app_connect.py sets it back and replaces its BROKER_FETCH seam.
    monkeypatch.setenv("GITHUB_APP_PROBE", "0")
    # A build's project-link lookup (ui/session.py _link_projects) stays off the network too;
    # tests/test_page_fill_links.py sets it back and replaces the FETCH seam.
    monkeypatch.setenv("GITHUB_LINK_FETCH", "0")
    # The static feed downloads in the background (sourcing/feedclient.py). Fake origins answer at
    # once, so a request may wait longer for that thread here and stay deterministic, and a
    # download is one attempt (the app tests count network calls per back-off window). The retry
    # and slow-link behaviour is tested on its own in tests/test_feed_slow.py.
    from sourcing import feedclient
    monkeypatch.setattr(feedclient, "RETRY_PAUSE", 0)
    monkeypatch.setattr(feedclient, "DOWNLOAD_TRIES", 1)
    monkeypatch.setattr(feedclient, "REQUEST_WAIT", 5.0)


@pytest.fixture
def apply_agent_on(monkeypatch):
    """The multi-step apply agent is OFF by default (assisted apply only, 2026-11-24;
    ui/app.py ``_apply_agent_enabled``). A test of the agent itself, Auto or Hybrid mode, the
    Autopilot, or auto-submit on the verified allowlist turns it on here, the same way an
    engineer does (``SJ_APPLY_AGENT=1``). Use it per file with
    ``pytestmark = pytest.mark.usefixtures("apply_agent_on")``; never by changing the default."""
    monkeypatch.setenv("SJ_APPLY_AGENT", "1")
    yield


@pytest.fixture
def hear(monkeypatch):
    """The recorded interview's answers, heard the way the app hears them, with no model.

    ``hear(client, sid, i, text, seconds=None, upload=True)`` uploads a small recording for answer
    ``i`` (unless ``upload=False``, for an answer already uploaded) and transcribes it through the
    real ``/transcribe`` endpoint, with the on-device engine swapped for one that "hears" ``text``.
    An empty ``text`` is an answer the engine could not hear. There is no typed-transcript path in
    the app any more, so this is how a test gives an answer its words. Returns the endpoint's JSON."""
    import io as _io
    import interview.transcribe as T

    words: dict = {}

    def detail(path):
        p = Path(path)
        t = words.get(f"{p.parent.name}/{p.stem}", "")
        return {"text": t, "status": "ok" if t else "silent", "error": "", "seconds": None, "language": "en"}

    monkeypatch.setattr(T, "available", lambda: True)
    monkeypatch.setattr(T, "transcribe_detail", detail)

    def say(c, sid, i, text, seconds=None, upload=True):
        if upload:
            data = {"file": (_io.BytesIO(b"\x1aE\xdf\xa3 recorded answer"), "answer.webm", "video/webm")}
            if seconds:
                data["seconds"] = str(seconds)
            r = c.post(f"/api/screens/{sid}/answers/{i}", data=data, content_type="multipart/form-data")
            assert r.status_code == 200, r.get_json()
        words[f"{sid}/answer_{i}"] = text
        r = c.post(f"/api/screens/{sid}/answers/{i}/transcribe")
        assert r.status_code == 200, r.get_json()
        return r.get_json()

    return say
