"""(2026-12-08, Microsoft Careers, the owner) Maud sat on "Reading the page..." at a location list
she could not pick, nothing happened, and Stop did nothing. Now:

* a field the walk cannot get past in 45 seconds ends the run as stuck: the field is named on the
  bar and the bubble, the pointer is on it, and Done carries on with the rest of the page (the
  field is left to the person, never refilled over their pick);
* Stop always ends whatever is filling, tracked or not, and the bubble says so at once;
* a page watch armed on an earlier page never starts a fill while another fill runs (it silently
  superseded the person's run, which then had no Stop to answer).

The guard's timing runs under node (tests/js/test_fill_run.js); here, the wiring."""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
MAIN = (ROOT / "shell-electron" / "main.js").read_text(encoding="utf-8")
GUIDED = (ROOT / "shell-electron" / "guided.js").read_text(encoding="utf-8")
RUN = (ROOT / "shell-electron" / "fill_run.js").read_text(encoding="utf-8")
APP = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")


def _fn(src, name):
    m = re.search(r"(?:async\s+)?function\s+" + re.escape(name) + r"\s*\([^)]*\)\s*\{", src)
    assert m, name
    i, depth = m.end(), 1
    while depth:
        depth += {"{": 1, "}": -1}.get(src[i], 0)
        i += 1
    return src[m.start():i]


def test_the_walk_reports_each_field_and_the_gaps_between_rounds():
    assert "if (deps.field) { try { deps.field(name, ref, !!c.top); }" in GUIDED
    assert "deps.field(null)" in GUIDED
    assert "fillRun.field(ref ? { name: String(name || \"\"), ref, top: !!top, pkey } : null)" in MAIN
    assert "fillRun.walkDone()" in MAIN
    assert "const STUCK_MS = 45000;" in RUN and 'r.end("stuck")' in RUN


def test_a_stuck_field_is_handed_to_the_person():
    cut = _fn(MAIN, "cutFill")
    assert 'why === "stuck" && r && r.field && r.field.ref' in cut
    assert "_walkAsked.get(f.pkey)" in cut                    # the next Autofill leaves it to them
    assert "T.markNeeds(" in cut and "T.pointAt(" in cut and '"Needs you: "' in cut


def test_stop_always_ends_the_fill():
    stop = MAIN[MAIN.index('ipcMain.handle("assist:stop"'):]
    stop = stop[:stop.index("});") + 3]
    assert 'if (!was) cutFill("stopped");' in stop and "tracked: was" in stop
    now = _fn(APP, "fillStopNow")
    assert "if (r && r.tracked) return;" in now
    assert "FILL_RUN++" in now and 'fill.stopped' in now and "orbFillStop" in now


def test_the_page_watch_never_supersedes_a_running_fill():
    watch = _fn(MAIN, "armPageWatch")
    assert "if (_fillBusy > 0 || fillRun.active()) return;" in watch


def test_the_bubble_names_the_field_with_done():
    assert 'why === "stuck"' in _fn(APP, "applyMessageFill")
    say = _fn(APP, "guideSay")
    assert 'r.reason === "stuck"' in say and "fill.stuckDone" in say and 'getElementById("bbFillHere")?.click()' in say
    for lang in ("en", "de", "es", "fr", "pt"):
        d = json.loads((ROOT / "ui" / "static" / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
        for k in ("fill.stuckOn", "fill.stuck", "fill.stuckDone"):
            assert d.get(k) and "—" not in d[k] and "–" not in d[k], (lang, k)
        assert "{f}" in d["fill.stuckOn"], lang


def test_late_page_calls_have_an_end():
    assert "fillKeys.capped(wc.executeJavaScript(WALL_JS, true)" in MAIN
    assert "fillKeys.capped(wc.executeJavaScript(submitScript(mayClick), true)" in MAIN
