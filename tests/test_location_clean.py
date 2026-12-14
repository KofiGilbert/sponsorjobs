"""Map coordinates an employer typed into a job's location never reach the board."""

from sourcing.ats import _job
from sourcing.feedfile import slim_row
from sourcing.location import clean_location

BAYADA = "Reading, PA 19602 | 40.330960933 | -75.918752301"


def test_pipe_coordinates_are_dropped():
    assert clean_location(BAYADA) == "Reading, PA 19602"


def test_bracketed_pair_at_the_end_is_dropped():
    assert clean_location("Austin, TX (30.2672, -97.7431)") == "Austin, TX"


def test_real_locations_are_untouched():
    for s in ("United States | Remote", "Building 5 | New York, NY 10001",
              "Remote - US", "San Francisco, CA; New York, NY", ""):
        assert clean_location(s) == s


def test_adapter_rows_and_published_rows_are_clean():
    row = _job("greenhouse", "bayada", "1", "Bayada", "LPN", BAYADA, "", "u", "", "")
    assert row["location"] == "Reading, PA 19602"
    assert slim_row({"source_id": "x", "location": BAYADA})["location"] == "Reading, PA 19602"


def test_saved_rows_are_clean(tmp_path):
    from sourcing.watchlist import Watchlist
    wl = Watchlist(tmp_path / "w.db")
    job = {"source_id": "greenhouse:b:1", "source": "greenhouse", "company": "Bayada", "title": "LPN",
           "location": BAYADA, "remote": "", "url": "u", "jd_text": "jd", "posted_at": ""}
    wl.upsert_jobs([job])
    got = wl._conn.execute("SELECT location FROM sourced_job").fetchone()[0]
    assert got == "Reading, PA 19602"
    assert job["location"] == BAYADA  # the caller's dict is not changed


def test_app_display_cleans_cached_rows():
    from pathlib import Path
    src = Path("ui/static/app.js").read_text()
    assert "function cleanLoc(" in src and "const s = cleanLoc(loc);" in src
