"""The resume workspace's line toolbar (ui/app.py + WebIntake.shorten_line / rewrite_line /
hide_line / move_line):

  POST /api/session/shorten    {ref, text?}        fewer words, fits the line's space; saves nothing
  POST /api/session/rewrite    {ref}               reworded toward the job, own material; saves nothing
  POST /api/session/line_hide  {ref, hidden}       take a bullet off the page, or put it back
  POST /api/session/line_move  {ref, dir}          swap a bullet with its neighbour in its entry

Shorten and Rewrite only propose; the person keeps a proposal through /api/session/bullet. Hide
and move change only which bullets print and their order inside one entry: the preamble and
every other line of the .tex stay exactly as they were, and the page stays one page.

A made-up person (tests/livefit_people.py) in a throwaway data folder, never the real one.
"""

from __future__ import annotations

import importlib
import json as _json

import pytest

from conftest import requires_latex
from intake.memory import ConversationMemory
from livefit_people import person
from tailoring import livefit as L
from tailoring.assembler import extract_preamble
from ui.records import CVRecords
from ui.session import WebIntake

JD = "Data Analyst. Required skills: SQL, Python, dashboards, statistics, Tableau, Excel, forecasting."


@pytest.fixture
def A(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    monkeypatch.delenv("JOBS_FEED_URL", raising=False)
    monkeypatch.delenv("LIVEFIT_MODE", raising=False)
    import ui.app as mod
    importlib.reload(mod)
    mod.WORKDIR.mkdir(parents=True, exist_ok=True)
    yield mod
    mod._SESSION.pop("s", None)
    L.shutdown_all()


def _built(A, template_source, llm, profile=None):
    s = WebIntake(JD, template_source, llm, ConversationMemory(":memory:"),
                  CVRecords(A.DB_PATH), A.WORKDIR, jobname="cvline", palace_dir=A.WORKDIR / "p",
                  template_name="software")
    s.profile = profile or person()
    s._assemble()
    s.stage = "review"
    assert s.assembled is not None and s.assembled.ok
    A._SESSION["s"] = s
    return s


def _grow_to(chk, text: str, lines: int) -> str:
    extra = ("and partnered with finance leaders on weekly forecasting reviews for the regional "
             "sales teams across every store ").split()
    t, i = text, 0
    while L.measure_many(chk, [("bullet", L.bullet_tex(t))])[0].lines < lines:
        t += " " + extra[i % len(extra)]
        i += 1
    return t


def _snapshot(s):
    return s._pdf_v, s.assembled.tex_source, _json.dumps(s.profile, sort_keys=True)


def _body(tex: str) -> list[str]:
    """The .tex after the preamble, as lines, with bullet interiors (\\item ...) taken out."""
    body = tex[len(extract_preamble(tex)):] if tex.startswith(extract_preamble(tex)) else tex
    return [ln for ln in body.splitlines() if "\\item" not in ln and "resumeItem" not in ln]


def _entry(lay, ref):
    b = next(x for x in lay["bullets"] if x["ref"] == ref)
    return [x for x in lay["bullets"] if (x["section"], x["org"], x["title"]) == (b["section"], b["org"], b["title"])]


# ------------------------------------------------------------------ Shorten

@requires_latex
def test_shorten_an_overflowing_draft_fits_and_saves_nothing(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    lay = c.get("/api/session/layout").get_json()
    b = lay["bullets"][1]
    draft = _grow_to(s._livefit_checker(), b["text"], b["max_lines"] + 1)
    assert s.fit(b["ref"], draft)["fits"] is False
    before = _snapshot(s)
    r = c.post("/api/session/shorten", json={"ref": b["ref"], "text": draft}).get_json()
    assert r["ok"] is True and r["fits"] is True, r
    assert len(r["text"]) < len(draft) and r["lines"] <= r["max_lines"] == b["max_lines"]
    assert s.fit(b["ref"], r["text"])["fits"] is True
    assert r["before"] == L.clean_text(draft)
    assert _snapshot(s) == before                         # a proposal: nothing saved
    # every number the line had is still there
    from tailoring.fact_gate import figures
    assert figures(draft) <= figures(r["text"])


@requires_latex
def test_shorten_a_line_that_fits_makes_it_shorter(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    lay = s.layout()
    from tailoring.fact_gate import figures
    two = next(b for b in lay["bullets"] if b["budget_lines"] >= 2 and b["ref"] and not figures(b["text"]))
    before = _snapshot(s)
    r = A.app.test_client().post("/api/session/shorten", json={"ref": two["ref"]}).get_json()
    assert r["ok"] is True, r
    assert len(r["text"]) < len(two["text"]) and r["lines"] <= two["max_lines"]
    assert _snapshot(s) == before


@requires_latex
def test_shorten_never_drops_a_number(A, template_source, fake_llm, monkeypatch):
    s = _built(A, template_source, fake_llm)
    lay = s.layout()
    b = next(x for x in lay["bullets"] if "120 stores" in x["text"])
    monkeypatch.setattr(fake_llm, "fit_bullet", lambda t, *_a, **_k: "Built Power BI dashboards.")
    monkeypatch.setattr(fake_llm, "shorten_bullet", lambda t, n: "Built Power BI dashboards.")
    r = s.shorten_line(b["ref"])
    assert r["ok"] is False and "fact" in r["error"]


def test_shorten_refuses_cleanly_without_a_page(A, template_source, fake_llm):
    s = WebIntake(JD, template_source, fake_llm, ConversationMemory(":memory:"),
                  CVRecords(A.DB_PATH), A.WORKDIR, jobname="cvnone", palace_dir=A.WORKDIR / "p")
    A._SESSION["s"] = s
    c = A.app.test_client()
    for route in ("/api/session/shorten", "/api/session/rewrite"):
        r = c.post(route, json={"ref": "g0-r0-b0"}).get_json()
        assert r["ok"] is False and r["error"]


@requires_latex
def test_shorten_an_unknown_line_says_so(A, template_source, fake_llm):
    _built(A, template_source, fake_llm)
    r = A.app.test_client().post("/api/session/shorten", json={"ref": "nope"}).get_json()
    assert r["ok"] is False and "isn't on the page" in r["error"]


# ------------------------------------------------------------------ Rewrite

class _Reworder:
    """A model stand-in that rewords honestly: it puts the bullet's own clauses in a new order."""
    def __init__(self, base, out=None):
        self.base, self.out, self.calls = base, out, []

    def __getattr__(self, name):
        return getattr(self.base, name)

    def reword_bullet(self, text, terms, target, jd):
        self.calls.append((text, list(terms), target))
        if self.out is not None:
            return self.out(text)
        head, _, tail = text.partition(", ")
        return (tail[0].upper() + tail[1:].rstrip(".") + ", " + head[0].lower() + head[1:]) if tail else text


@requires_latex
def test_rewrite_rewords_within_the_lines_and_saves_nothing(A, template_source, fake_llm):
    llm = _Reworder(fake_llm)
    s = _built(A, template_source, llm)
    lay = s.layout()
    b = next(x for x in lay["bullets"] if "120 stores" in x["text"])
    before = _snapshot(s)
    r = A.app.test_client().post("/api/session/rewrite", json={"ref": b["ref"]}).get_json()
    assert r["ok"] is True, r
    assert r["text"] != b["text"] and r["fits"] and r["lines"] <= b["max_lines"]
    assert _snapshot(s) == before
    # the terms offered are ones this line's own entry shows
    _text, terms, _t = llm.calls[0]
    grounding, _k = s._line_material(b["ref"])
    from tailoring.keywords import term_present
    assert all(term_present(t, grounding) for t in terms)
    # kept through the normal save
    st = A.app.test_client().post("/api/session/bullet", json={"ref": b["ref"], "text": r["text"]}).get_json()
    assert st["edit_ok"] is True


@requires_latex
def test_rewrite_that_invents_is_refused(A, template_source, fake_llm):
    llm = _Reworder(fake_llm, out=lambda t: "Built Kubernetes dashboards for 900 stores at Google, used weekly")
    s = _built(A, template_source, llm)
    b = next(x for x in s.layout()["bullets"] if "120 stores" in x["text"])
    r = s.rewrite_line(b["ref"])
    assert r["ok"] is False and "fact" in r["error"]
    assert len(llm.calls) == 3                         # tried three times, then said so


@requires_latex
def test_rewrite_never_brings_in_a_job_domain_the_profile_never_mentions(A, template_source, fake_llm):
    """Live 12-07 on a Walmart sourcing job: a banking line came back as "sourcing
    recommendations ... supplier strategy". The job's unmet terms ("Strategic sourcing",
    "Supplier relationship management") name a domain the person never worked in, so a
    proposal that says "sourcing" or "supplier" is refused, while a word the profile does use
    elsewhere is not blocked by this check."""
    llm = _Reworder(fake_llm, out=lambda t: t.rstrip(".") + ", shaping supplier strategy.")
    s = _built(A, template_source, llm)
    b = next(x for x in s.layout()["bullets"] if "120 stores" in x["text"])
    s.coverage_dict = lambda: {"missing": ["Strategic sourcing", "Supplier relationship management"],
                               "missing_supported": [], "present": []}
    assert s._unbacked_job_words(b["text"], "Cut sourcing costs for 120 stores") == ["sourcing"]
    assert s._unbacked_job_words(b["text"], b["text"]) == []
    r = s.rewrite_line(b["ref"])
    assert r["ok"] is False and "fact" in r["error"]


@requires_latex
def test_rewrite_that_will_not_fit_is_refused(A, template_source, fake_llm):
    s0 = _built(A, template_source, fake_llm)
    chk = s0._livefit_checker()
    b = next(x for x in s0.layout()["bullets"] if "120 stores" in x["text"])
    long = b["text"]
    while L.measure_many(chk, [("bullet", L.bullet_tex(long))])[0].lines <= b["max_lines"]:
        long += " and " + b["text"][0].lower() + b["text"][1:]
    s0.llm = _Reworder(fake_llm, out=lambda t: long)
    r = s0.rewrite_line(b["ref"])
    assert r["ok"] is False and "fit" in r["error"]


# ------------------------------------------------------------------ Hide

@requires_latex
def test_hide_takes_the_line_off_and_add_brings_it_back(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    lay = c.get("/api/session/layout").get_json()
    assert lay["hidden"] == []
    b = lay["bullets"][1]
    tex0 = s.assembled.tex_source
    prof0 = _json.dumps(s.profile, sort_keys=True)
    r = c.post("/api/session/line_hide", json={"ref": b["ref"], "hidden": True}).get_json()
    assert r["edit_ok"] is True, r.get("edit_error")
    lay2 = r["layout"]
    assert b["text"] not in [x["text"] for x in lay2["bullets"]]
    assert len(lay2["bullets"]) == len(lay["bullets"]) - 1
    assert [h["ref"] for h in lay2["hidden"]] == [b["ref"]] and lay2["hidden"][0]["text"] == b["text"]
    assert s.assembled.compile.pages == 1
    assert _json.dumps(s.profile, sort_keys=True) == prof0    # the words stay in the profile
    # only the bullet left: the preamble and every non-bullet line are as they were
    tex1 = s.assembled.tex_source
    assert extract_preamble(tex1) == extract_preamble(tex0)
    assert _body(tex1) == _body(tex0)
    # a full rebuild keeps it off, and keeps it in the profile
    s.dirty = True
    s._assemble()
    assert b["text"] not in s.assembled.tex_source
    assert [h["ref"] for h in s.layout()["hidden"]] == [b["ref"]]
    bl, i = s._bullet_slots()[b["ref"]]
    assert bl[i] == b["text"]                              # in its own place in the profile
    # Add puts it back in its place
    r = c.post("/api/session/line_hide", json={"ref": b["ref"], "hidden": False}).get_json()
    assert r["edit_ok"] is True, r.get("edit_error")
    assert [x["text"] for x in r["layout"]["bullets"]] == [x["text"] for x in lay["bullets"]]
    assert r["layout"]["hidden"] == []


@requires_latex
def test_hide_and_move_on_a_reopened_dirty_session_touch_only_that_line(A, template_source, fake_llm, monkeypatch):
    """Live 12-07: a reopened session carries the saved ``dirty`` flag, and the line actions
    then ran the full rebuild from the profile, which re-picked the lines and dropped a whole
    project. Hide and move now only ever print the page as it is with that one change."""
    s = _built(A, template_source, fake_llm)
    s.dirty = True
    def no_full_rebuild(*a, **k):
        raise AssertionError("a line action ran the full rebuild")
    monkeypatch.setattr(s, "_assemble", no_full_rebuild)
    lay = s.layout()
    texts = [x["text"] for x in lay["bullets"]]
    grp = next(x for x in lay["bullets"] if len(_entry(lay, x["ref"])) >= 2)
    r = s.hide_line(grp["ref"], True)
    assert r["edit_ok"] is True, r.get("edit_error")
    assert [x["text"] for x in r["layout"]["bullets"]] == [t for t in texts if t != grp["text"]]
    r = s.hide_line(grp["ref"], False)
    assert r["edit_ok"] is True, r.get("edit_error")
    assert [x["text"] for x in r["layout"]["bullets"]] == texts
    r = s.move_line(grp["ref"], "down")
    assert r["edit_ok"] is True, r.get("edit_error")
    after = [x["text"] for x in r["layout"]["bullets"]]
    assert sorted(after) == sorted(texts) and after != texts


@requires_latex
def test_hide_refuses_the_only_line_and_unknown_lines(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    lay = s.layout()
    only = next(x for x in lay["bullets"] if len(_entry(lay, x["ref"])) == 1)
    v = s._pdf_v
    r = s.hide_line(only["ref"], True)
    assert r["edit_ok"] is False and "only line" in r["edit_error"] and s._pdf_v == v
    assert s.hide_line("nope", True)["edit_ok"] is False
    assert s.hide_line(lay["bullets"][0]["ref"], False)["edit_ok"] is False   # not hidden


@requires_latex
def test_hidden_lines_survive_a_reopened_session(A, template_source, fake_llm):
    from ui import builder_sessions as BS
    s = _built(A, template_source, fake_llm)
    b = s.layout()["bullets"][1]
    assert s.hide_line(b["ref"], True)["edit_ok"] is True
    data = _json.loads(_json.dumps(BS.dump(s), default=str))
    r = BS.restore(data, template_source=template_source, llm=fake_llm,
                   memory=ConversationMemory(":memory:"), records=CVRecords(A.DB_PATH),
                   workdir=A.WORKDIR, palace_dir=A.WORKDIR / "p")
    assert [h["ref"] for h in r.layout()["hidden"]] == [b["ref"]]


# ------------------------------------------------------------------ Move

@requires_latex
def test_move_swaps_inside_the_entry_and_the_selection_follows(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    lay = c.get("/api/session/layout").get_json()
    group = next(g for g in (_entry(lay, x["ref"]) for x in lay["bullets"]) if len(g) >= 3)
    first, second = group[0], group[1]
    tex0 = s.assembled.tex_source
    r = c.post("/api/session/line_move", json={"ref": first["ref"], "dir": "down"}).get_json()
    assert r["edit_ok"] is True, r.get("edit_error")
    g2 = _entry(r["layout"], r["moved_to"])
    assert [x["text"] for x in g2[:2]] == [second["text"], first["text"]]
    assert next(x for x in r["layout"]["bullets"] if x["ref"] == r["moved_to"])["text"] == first["text"]
    assert s.assembled.compile.pages == 1
    tex1 = s.assembled.tex_source
    assert extract_preamble(tex1) == extract_preamble(tex0) and _body(tex1) == _body(tex0)
    assert sorted(tex1.splitlines()) == sorted(tex0.splitlines())    # same lines, new order
    # the profile's order follows, so a rebuild keeps it
    bl, i = s._bullet_slots()[r["moved_to"]]
    assert bl[i] == first["text"]
    # and back up again
    r2 = c.post("/api/session/line_move", json={"ref": r["moved_to"], "dir": "up"}).get_json()
    assert r2["edit_ok"] is True and s.assembled.tex_source.splitlines() == tex0.splitlines()


@requires_latex
def test_move_refuses_at_the_ends(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    lay = s.layout()
    group = next(g for g in (_entry(lay, x["ref"]) for x in lay["bullets"]) if len(g) >= 2)
    v = s._pdf_v
    r = s.move_line(group[0]["ref"], "up")
    assert r["edit_ok"] is False and "first" in r["edit_error"]
    r = s.move_line(group[-1]["ref"], "down")
    assert r["edit_ok"] is False and "last" in r["edit_error"]
    assert s.move_line(group[0]["ref"], "sideways")["edit_ok"] is False
    assert s._pdf_v == v


# ------------------------------------------------------------------ the toolbar in the workspace

def test_the_workspace_wires_the_toolbar_to_the_routes():
    from pathlib import Path
    js = (Path(__file__).resolve().parents[1] / "ui" / "static" / "resume_workspace.js").read_text(encoding="utf-8")
    for route in ("/api/session/shorten", "/api/session/rewrite", "/api/session/line_hide",
                  "/api/session/line_move"):
        assert route in js, route
    # the tools row: Edit text, Rewrite, Shorten, then Move up, Move down, Hide, in that order
    order = [js.index(f'tool("{a}"') for a in ("edit", "rewrite", "shorten", "up", "down", "hide")]
    assert order == sorted(order)
    assert "rw-rsep" in js
    # a reworded line offers its words from before tailoring, on the line itself
    assert 'data-act="original"' in js and 'T("ws.useOriginal"' in js
    # the fix bar offers Shorten to fit before Cut the marked words, and so does the meter
    assert js.index('data-fix="shorten"') < js.index('data-fix="cut"')
    assert 'data-fix="meter"' in js
    # a draft is kept or dropped, never saved by the proposal itself
    assert 'data-act="keep"' in js and 'data-act="drop"' in js
    # hidden lines come back from Saved
    assert "data-unhide" in js and "W.layout.hidden" in js
