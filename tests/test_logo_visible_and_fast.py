"""Company logos: never an invisible one, never a slow page (2026-12-17).

1. AHU Technologies' favicon is white on transparent: on the white logo tile it showed as an empty
   white square, and Home (which lists only employers with a real logo) kept the card. A logo that
   cannot be seen on white now counts as no logo, decided in /api/logo, so the page gets the same
   404 it gets for any company without one: Home leaves the job out, the Jobs page keeps its
   no-logo look. A normal logo, and a dark logo on transparent, stay logos.
2. Right after a restart logo requests took 4 to 15 s (three network calls of up to 6 s each, on
   the page's own request, with the memory cache empty after every launch), and the window's six
   connections to the engine queued behind them. Answers are now kept on disk, each domain is looked
   up once at a time on a small pool, a page waits at most _LOGO_WAIT, and an offline moment is
   never written down as "no logo".
"""
from __future__ import annotations

import importlib
import io
import threading
import time
import urllib.error

import pytest
from PIL import Image, ImageDraw


def _png(size=32, bg=(0, 0, 0, 0), ink=None, box=None) -> bytes:
    im = Image.new("RGBA", (size, size), bg)
    if ink is not None:
        ImageDraw.Draw(im).rectangle(box or (6, 6, size - 7, size - 7), fill=ink)
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


def _ico(size=32, ink=(252, 252, 252, 255)) -> bytes:
    """A favicon like AHU Technologies': near-white shapes on a transparent background."""
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rectangle((4, 10, 27, 21), fill=ink)
    d.ellipse((10, 2, 21, 9), fill=(250, 250, 250, 200))
    out = io.BytesIO()
    im.save(out, "ICO", sizes=[(size, size)])
    return out.getvalue()


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    mod._merge_prefs({"needs_sponsorship": "No"})
    yield mod
    for f in (mod._LEARN_FILE, mod._PREFS_PATH):
        f.unlink(missing_ok=True)


# ------------------------------------------------------------------------------ what "visible" is
def test_white_on_transparent_icon_is_not_a_logo(A):
    assert A._logo_visible(_ico()) is False


def test_blank_or_fully_transparent_images_are_not_logos(A):
    assert A._logo_visible(_png()) is False                                   # transparent
    assert A._logo_visible(_png(bg=(255, 255, 255, 255))) is False           # plain white
    assert A._logo_visible(_png(ink=(240, 240, 240, 255))) is False          # near-white shape


def test_a_normal_logo_stays_a_logo(A):
    # dark letters on an opaque white background, and a coloured mark on white
    assert A._logo_visible(_png(bg=(255, 255, 255, 255), ink=(20, 30, 40, 255), box=(4, 12, 27, 18)))
    assert A._logo_visible(_png(bg=(255, 255, 255, 255), ink=(0, 102, 204, 255)))


def test_a_dark_logo_on_transparent_stays_a_logo(A):
    assert A._logo_visible(_png(ink=(10, 10, 10, 255)))
    assert A._logo_visible(_ico(ink=(30, 30, 30, 255)))


def test_a_bright_coloured_logo_on_transparent_stays_a_logo(A):
    assert A._logo_visible(_png(ink=(255, 140, 0, 255)))                     # orange
    assert A._logo_visible(_png(ink=(0, 160, 80, 255)))                      # green


def test_a_pale_yellow_mark_reads_as_faint(A):
    # 2026-12-18 visible rule: a pixel shows only when its luminance is more than 0.25 below
    # white; gold (#FFD700) on white is not, so it gets the plain company tile.
    assert A._logo_visible(_png(ink=(255, 215, 0, 255))) is False


def test_an_unreadable_image_is_kept_as_before(A):
    assert A._logo_visible(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>") is True


# --------------------------------------------------------------------------- the /api/logo answer
class _Resp:
    def __init__(self, body: bytes):
        self.body = body

    def read(self, n=-1):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _sources(monkeypatch, A, *, ddg: bytes | None, apistemic_down=False, ddg_down=False, calls=None):
    """apistemic answers 404 (or is unreachable); DuckDuckGo serves `ddg` (or is unreachable)."""
    import urllib.request

    def urlopen(req, timeout=None):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if calls is not None:
            calls.append(url)
        if "apistemic" in url:
            if apistemic_down:
                raise urllib.error.URLError("offline")
            raise urllib.error.HTTPError(url, 404, "nf", {}, None)
        if "duckduckgo" in url:
            if ddg_down:
                raise urllib.error.URLError("offline")
            if ddg is None:
                raise urllib.error.HTTPError(url, 404, "nf", {}, None)
            return _Resp(ddg)
        raise AssertionError(url)
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(A, "_domain_is_its_own_site", lambda d: True)


AHU = "/api/logo?v=2&company=AHU%20Technologies&host=ahu-technologies-inc.careerplug.com"


def test_an_invisible_favicon_is_answered_like_no_logo_and_kept(A, monkeypatch):
    _sources(monkeypatch, A, ddg=_ico())
    r = A.app.test_client().get(AHU)
    assert r.status_code == 404                      # the same signal as a company with no logo
    assert A._logo_disk_get("ahutechnologies.com") == (None, None)     # remembered on disk
    assert A._logo_known_missing({"company": "AHU Technologies",
                                  "url": "https://ahu-technologies-inc.careerplug.com/jobs/1"})


def test_a_visible_favicon_is_served(A, monkeypatch):
    icon = _ico(ink=(20, 60, 140, 255))
    _sources(monkeypatch, A, ddg=icon)
    r = A.app.test_client().get("/api/logo?company=Globex%20Labs")
    assert r.status_code == 200 and r.data == icon and r.mimetype == "image/x-icon"


def test_an_answer_survives_a_restart_without_asking_again(A, monkeypatch):
    icon = _ico(ink=(20, 60, 140, 255))
    calls: list = []
    _sources(monkeypatch, A, ddg=icon, calls=calls)
    c = A.app.test_client()
    assert c.get("/api/logo?company=Globex%20Labs").status_code == 200
    n = len(calls)
    A._LOGO_CACHE.clear()                             # what a restart does to the memory cache
    r = c.get("/api/logo?company=Globex%20Labs")
    assert r.status_code == 200 and r.data == icon
    assert len(calls) == n                            # read from disk, no network


def test_offline_is_never_remembered_as_no_logo(A, monkeypatch):
    _sources(monkeypatch, A, ddg=None, apistemic_down=True, ddg_down=True)
    r = A.app.test_client().get("/api/logo?company=Globex%20Labs")
    assert r.status_code == 404
    assert A._logo_disk_get("globexlabs.com") is None
    assert not A._logo_known_missing({"company": "Globex Labs", "url": "https://x.example/1"})


def test_a_slow_lookup_never_holds_the_page_and_finishes_in_the_background(A, monkeypatch):
    gate = threading.Event()
    icon = _png(ink=(10, 10, 10, 255))

    def slow(domain):
        gate.wait(5)
        return icon, "image/png"
    monkeypatch.setattr(A, "_fetch_logo", slow)
    monkeypatch.setattr(A, "_LOGO_WAIT", 0.2)
    c = A.app.test_client()
    t = time.time()
    r = c.get("/api/logo?company=Initech")
    assert r.status_code == 404
    assert time.time() - t < 2
    gate.set()
    for _ in range(100):
        if A._logo_known("initech.com"):
            break
        time.sleep(0.05)
    assert c.get("/api/logo?company=Initech").data == icon


def test_one_lookup_per_domain_at_a_time(A, monkeypatch):
    calls = []
    gate = threading.Event()

    def fetch(domain):
        calls.append(domain)
        gate.wait(5)
        return _png(ink=(10, 10, 10, 255)), "image/png"
    monkeypatch.setattr(A, "_fetch_logo", fetch)
    c = A.app.test_client()
    codes = []
    ts = [threading.Thread(target=lambda: codes.append(c.get("/api/logo?company=Hooli").status_code))
          for _ in range(5)]
    for t in ts:
        t.start()
    time.sleep(0.3)
    gate.set()
    for t in ts:
        t.join(10)
    assert codes == [200] * 5 and calls == ["hooli.com"]


# --------------------------------------------------------------------------------------- Home
def _board(A, monkeypatch, rows):
    class _Feed:
        def jobs(self):
            return rows, {"generated_at": None}
    monkeypatch.setattr(A, "_feed_base_url", lambda: "https://feed.example")
    monkeypatch.setattr(A, "_static_feed", lambda: _Feed())
    c = A.app.test_client()
    return lambda q: [j["company"] for j in c.get("/api/jobs" + q).get_json()["jobs"]]


def _row(i, company, url):
    return {"source_id": f"gh:{i}", "title": "Data Analyst", "company": company,
            "location": "Chicago, IL", "url": url}


def test_home_leaves_out_a_company_whose_logo_is_invisible(A, monkeypatch):
    rows = [_row(1, "AHU Technologies", "https://ahu-technologies-inc.careerplug.com/jobs/1"),
            _row(2, "Globex Labs", "https://boards.greenhouse.io/globex/jobs/2"),
            _row(3, "Initech", "https://boards.greenhouse.io/initech/jobs/3")]
    get = _board(A, monkeypatch, rows)
    _sources(monkeypatch, A, ddg=_ico())             # AHU's white-on-transparent favicon
    assert A.app.test_client().get(AHU).status_code == 404
    home = get("?home=1&per_page=60")
    assert "AHU Technologies" not in home
    assert home == ["Globex Labs", "Initech"]        # the rest, in their order
    # The Jobs page is unchanged: it still lists the role (with its no-logo look).
    assert "AHU Technologies" in get("?per_page=30")


def test_home_keeps_its_length_from_the_next_roles(A, monkeypatch):
    rows = [_row(1, "AHU Technologies", "https://ahu-technologies-inc.careerplug.com/jobs/1")] \
        + [_row(i, f"Company{i}", f"https://boards.greenhouse.io/c{i}/jobs/{i}") for i in range(2, 7)]
    get = _board(A, monkeypatch, rows)
    A._logo_disk_put("ahutechnologies.com", (None, None))
    home = get("?home=1&per_page=4")
    assert len(home) == 4 and "AHU Technologies" not in home


def test_a_logo_not_looked_up_yet_is_not_left_out(A, monkeypatch):
    get = _board(A, monkeypatch, [_row(1, "Globex Labs", "https://boards.greenhouse.io/g/jobs/1")])
    monkeypatch.setattr(A, "_fetch_logo", lambda d: pytest.fail("Home must not look logos up"))
    assert get("?home=1") == ["Globex Labs"]

