"""The application bench (tests/bench): every site the app has met, offline, scored, with a pass bar.

Kofi, 2026-12-03: "we can't keep fixing bugs for all applications we try to submit". Each site in
tests/bench/sites/ is a sequence of pages modelled on the real site's DOM (tests/bench/pages/), an
answer key (what each field must hold for the bench's test person, tests/bench/profile/) and a
recorded plan (what the planner answers there). tests/bench/run_bench.js runs the app's own
Autofill on each page (the shell's main.js, the page engine, the walk and its routines) and scores it.

The bar, for every site: no wrong answer, at least 90% of the fillable fields right, no list searched
twice for the same words, no run over its time budget, and every key's field found on its page.
A site that does not meet it yet is listed in tests/bench/known_failures.json with why. The list
only shrinks: a listed site that now passes fails this test until it is taken off the list, and a
site that is not listed must pass. The whole report is written to the test's temp folder
(report.html) and its failures are printed.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BENCH = ROOT / "tests" / "bench"
SITES = sorted(BENCH.glob("sites/*.json"))
READERS = ("state:", "css:", "radio:", "js:")


def _playwright() -> bool:
    for c in (ROOT / "shell-electron" / "node_modules" / "playwright",
              Path.home() / "sponsorjobs" / "shell-electron" / "node_modules" / "playwright"):
        if (c / "package.json").exists():
            return True
    return False


needs_browser = pytest.mark.skipif(not shutil.which("node") or not _playwright(),
                                   reason="needs node and playwright (shell-electron devDependency)")


def test_every_site_is_complete_and_offline():
    assert len(SITES) >= 9
    for f in SITES:
        site = json.loads(f.read_text(encoding="utf-8"))
        assert site.get("name") and site.get("pages"), f.name
        text = f.read_text(encoding="utf-8")
        assert "TODO" not in text, f"{f.name} still has TODO answers (tests/bench/new_site.js)"
        for p in site["pages"]:
            assert p["url"].startswith("https://"), p["url"]          # the site's real address, served locally
            assert (BENCH / "pages" / p["file"]).exists(), p["file"]
            assert isinstance(p.get("plan"), dict) and p.get("key"), (f.name, p["file"])
            for k in p["key"]:
                assert k["read"].startswith(READERS) and "want" in k and k["id"], (f.name, k)


def test_the_test_person_payload_is_the_engines_own():
    from autoapply.history import form_history
    prof = json.loads((BENCH / "profile" / "profile.json").read_text(encoding="utf-8"))
    payload = json.loads((BENCH / "profile" / "payload.json").read_text(encoding="utf-8"))
    hist = form_history(prof)
    assert payload["history"] == hist["history"] and payload["education"] == hist["education"], \
        "payload.json is stale: run python tests/bench/make_payload.py"


@needs_browser
def test_the_capture_keeps_structure_and_drops_every_value():
    out = subprocess.run(["node", str(ROOT / "tests" / "js" / "test_bench_capture.js")], capture_output=True,
                         text=True, timeout=120)
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stdout + out.stderr
    main = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
    assert "if (benchCapture.enabled())" in main                 # off unless SJ_BENCH_CAPTURE=1
    cap = (ROOT / "shell-electron" / "bench_capture.js").read_text(encoding="utf-8")
    assert 'process.env.SJ_BENCH_CAPTURE === "1"' in cap


@needs_browser
def test_every_site_meets_the_bar(tmp_path):
    out = subprocess.run(["node", str(BENCH / "run_bench.js"), "--quiet", "--out", str(tmp_path)],
                         capture_output=True, text=True, timeout=1500, cwd=ROOT)
    assert out.returncode == 0, out.stderr[-3000:]
    res = json.loads(out.stdout.strip().splitlines()[-1])
    known = json.loads((BENCH / "known_failures.json").read_text(encoding="utf-8"))
    problems = []
    for s in res["sites"]:
        why = (f"{s['site']}: {s['correct']}/{s['fillable']} right ({s['score']}%), {s['wrong']} wrong, "
               f"{s['missed']} missed, {s['wrongly_handed']} wrongly handed, {s['repeated_searches']} repeated searches"
               + (", timed out" if s["timed_out"] else ""))
        if s["missing_field"]:
            problems.append(f"{why}: {s['missing_field']} key fields are not on the page (fix the key or the fixture)")
        if s["pass"] and s["id"] in known:
            problems.append(f"{s['id']} now passes: take it off tests/bench/known_failures.json ({why})")
        if not s["pass"] and s["id"] not in known:
            bad = [f"    {r['result']}: {r['id']} (wanted {r['want']}, got {r['got']!r})"
                   for p in s["pages"] for r in p["rows"] if r["result"] not in ("correct", "handed-ok")]
            problems.append(why + "\n" + "\n".join(bad[:12]))
    assert not problems, "\n".join(problems) + f"\n(report: {tmp_path / 'report.html'})"
