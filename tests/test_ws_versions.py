"""Versions of one resume for one job, and the Saved tab's better project (the resume workspace).

  GET  /api/session/versions          this job's versions, newest first
  POST /api/session/version_restore   put one back (normal compile, one page, undoable)
  GET  /api/session/version_compare   the lines that differ from the page now
  POST /api/session/better_keep       "Keep mine" on the better-project card

A made-up person (tests/livefit_people.py) in a throwaway data folder, never the real one.
"""
from __future__ import annotations

import copy
import importlib

import pytest

from conftest import requires_latex
from intake.memory import ConversationMemory
from livefit_people import person
from tailoring import livefit as L
from ui import versions as V
from ui.records import CVRecords
from ui.session import WebIntake

JD = "Data Analyst. Required skills: SQL, Python, dashboards, statistics, Tableau, Excel."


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


def _built(A, template_source, fake_llm, base=None):
    """A built page, noted as the Orb's build (the draft path's _builds hook does the same)."""
    s = WebIntake(JD, template_source, fake_llm, ConversationMemory(":memory:"),
                  CVRecords(A.DB_PATH), A.WORKDIR, jobname="cvver", palace_dir=A.WORKDIR / "p",
                  template_name="software")
    s.profile = person()
    s._assemble()
    s.stage = "review"
    s._change_base = base
    s._note_version("orb")
    A._SESSION["s"] = s
    return s


def _editable(c, n=2):
    lay = c.get("/api/session/layout").get_json()
    return [b for b in lay["bullets"] if b["editable"]][:n]


def _shorter(text: str) -> str:
    words = text.split()
    return " ".join(words[: max(4, len(words) - 3)])


def _page_texts(s) -> list[str]:
    return [b["text"] for b in L.page_bullets(s.assembled.profile_used, s.sections)]


# ------------------------------------------------------------------ the list's rules (no TeX)
def _snap(texts, org="Acme"):
    used = {"experience": [{"org": org, "roles": [{"title": "Analyst", "bullets": list(texts)}]}]}
    return V.snapshot(used, used, {}, "software")


def test_edits_collapse_into_one_entry_and_the_orb_build_adds_the_main_resume():
    base = {"experience": [{"org": "Acme", "roles": [{"title": "Analyst", "bullets": ["a b c", "d e f"]}]}]}
    log, cur = V.note([], "", "orb", _snap(["a b c x", "d e f"]), base=base, now=100)
    assert [v["kind"] for v in log] == ["base", "orb"] and cur == log[-1]["id"]
    log, cur = V.note(log, cur, "edit", _snap(["a b c y", "d e f"]), now=200)
    log, cur = V.note(log, cur, "edit", _snap(["a b c y", "d e f z"]), now=300)
    kinds = [v["kind"] for v in log]
    assert kinds == ["base", "orb", "edit"], "two edits in a row are one Your edits"
    assert log[-1]["lines_changed"] == 2 and log[-1]["at"] == 300
    # the same page again changes nothing
    log2, cur2 = V.note(copy.deepcopy(log), cur, "edit", _snap(["a b c y", "d e f z"]), now=400)
    assert len(log2) == 3 and log2[-1]["at"] == 300
    pub = V.public(log, cur)
    assert [p["kind"] for p in pub] == ["edit", "orb", "base"] and pub[0]["current"] is True
    assert "snap" not in pub[0]


def test_the_list_is_capped_and_keeps_the_main_resume_and_the_current_one():
    log, cur = V.note([], "", "orb", _snap(["one"]), base={"experience": []}, now=1)
    for i in range(20):
        log, cur = V.note(log, cur, "template" if i % 2 else "orb", _snap([f"line {i}"]), now=10 + i)
    assert len(log) == V.CAP
    assert log[0]["kind"] == "base"
    assert V.find(log, cur) is log[-1]


def test_after_a_restore_an_edit_starts_a_new_entry():
    log, cur = V.note([], "", "orb", _snap(["a"]), now=1)
    orb = cur
    log, cur = V.note(log, cur, "edit", _snap(["b"]), now=2)
    edits = cur
    cur = orb                                   # restored the Orb's version
    log, cur = V.note(log, cur, "edit", _snap(["c"]), now=3)
    assert cur not in (orb, edits) and V.find(log, edits)["snap"]["used"]["experience"][0]["roles"][0]["bullets"] == ["b"]


def test_diff_lines_pairs_lines_within_their_entry():
    old = [{"section": "experience", "org": "Acme", "index": i, "text": t} for i, t in enumerate(["x one", "y two", "z three"])]
    new = [{"section": "experience", "org": "Acme", "index": i, "text": t} for i, t in enumerate(["y two", "x ONE changed", "w four"])]
    d = V.diff_lines(old, new)
    assert [(x["old"]["text"] if x["old"] else None, x["new"]["text"] if x["new"] else None) for x in d] == \
        [("x one", "x ONE changed"), ("z three", "w four")]


# ------------------------------------------------------------------ the routes (real TeX)
@requires_latex
def test_a_build_and_edits_make_two_versions(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    b1, b2 = _editable(c)
    for b in (b1, b2):
        st = c.post("/api/session/bullet", json={"ref": b["ref"], "text": _shorter(b["text"])}).get_json()
        assert st["edit_ok"] is True, st.get("edit_error")
    vs = c.get("/api/session/versions").get_json()
    assert vs["ok"] is True
    assert [v["kind"] for v in vs["versions"]] == ["edit", "orb"]
    assert vs["versions"][0]["current"] is True and vs["versions"][0]["lines_changed"] == 2
    assert vs["versions"][1]["label"] == "Tailored by the Orb"
    assert s._version_cur == vs["versions"][0]["id"]


@requires_latex
def test_restore_keeps_one_page_and_can_be_undone(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    orb_texts = _page_texts(s)
    c = A.app.test_client()
    b1, = _editable(c, 1)
    edited = _shorter(b1["text"])
    assert c.post("/api/session/bullet", json={"ref": b1["ref"], "text": edited}).get_json()["edit_ok"]
    edit_texts = _page_texts(s)
    vs = c.get("/api/session/versions").get_json()["versions"]
    edits_id, orb_id = vs[0]["id"], vs[1]["id"]

    st = c.post("/api/session/version_restore", json={"id": orb_id}).get_json()
    assert st["restore_ok"] is True and st["one_page"] is True
    assert st["layout"]["ok"] is True
    assert _page_texts(s) == orb_texts
    assert s.assembled.compile.pages == 1 and not s.assembled.fast_build
    vs = c.get("/api/session/versions").get_json()["versions"]
    assert {v["id"] for v in vs} == {edits_id, orb_id}, "the version you left is kept"
    assert next(v for v in vs if v["current"])["id"] == orb_id

    st = c.post("/api/session/version_restore", json={"id": edits_id}).get_json()
    assert st["restore_ok"] is True
    assert _page_texts(s) == edit_texts
    # the durable profile follows the page: the edited words are editable again
    assert edited in [bl[i] for bl, i in s._bullet_slots().values()]


@requires_latex
def test_compare_lists_the_lines_that_differ(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    b1, b2 = _editable(c)
    for b in (b1, b2):
        assert c.post("/api/session/bullet", json={"ref": b["ref"], "text": _shorter(b["text"])}).get_json()["edit_ok"]
    orb_id = c.get("/api/session/versions").get_json()["versions"][1]["id"]
    cmp = c.get(f"/api/session/version_compare?id={orb_id}").get_json()
    assert cmp["ok"] is True and cmp["kind"] == "orb"
    assert {ln["ref"] for ln in cmp["lines"]} == {b1["ref"], b2["ref"]}
    for ln in cmp["lines"]:
        want = b1 if ln["ref"] == b1["ref"] else b2
        assert ln["before"] == want["text"] and ln["after"] == _shorter(want["text"])
        assert ln["label"]
    assert c.get("/api/session/version_compare?id=nope").get_json()["ok"] is False


@requires_latex
def test_the_main_resume_is_a_version_and_restores_in_the_saved_words(A, template_source, fake_llm):
    base = person()
    org_bullets = base["experience"][0]["roles"][0]["bullets"] if base["experience"][0].get("roles") \
        else base["experience"][0]["bullets"]
    base_words = "Ran the weekly sales report for the regional managers"
    org_bullets[0] = base_words
    # more saved lines than one page holds, so the main resume's printed page is a cut of it
    org_bullets.extend(f"Reconciled the store {k} stock count against the warehouse ledger every "
                       f"week and flagged gaps above two percent to the area manager" for k in range(14))
    s = _built(A, template_source, fake_llm, base=base)
    c = A.app.test_client()
    vs = c.get("/api/session/versions").get_json()["versions"]
    assert [v["kind"] for v in vs] == ["orb", "base"]
    assert vs[1]["label"] == "Your main resume"
    cmp = c.get(f"/api/session/version_compare?id={vs[1]['id']}").get_json()
    assert any(ln["before"] == base_words for ln in cmp["lines"])
    st = c.post("/api/session/version_restore", json={"id": vs[1]["id"]}).get_json()
    assert st["restore_ok"] is True and st["one_page"] is True
    assert base_words in _page_texts(s)
    vs2 = c.get("/api/session/versions").get_json()["versions"]
    assert next(v for v in vs2 if v["current"])["kind"] == "base"
    assert any(v["kind"] == "orb" for v in vs2), "the Orb's version is still there to go back to"
    # going back to the Orb's version from the main resume adds no extra "Your edits" entry
    orb = next(v for v in vs2 if v["kind"] == "orb")
    st = c.post("/api/session/version_restore", json={"id": orb["id"]}).get_json()
    assert st["restore_ok"] is True
    vs3 = c.get("/api/session/versions").get_json()["versions"]
    assert [v["kind"] for v in vs3] == ["orb", "base"], vs3
    assert next(v for v in vs3 if v["current"])["kind"] == "orb"


@requires_latex
def test_versions_survive_a_restart(A, template_source, fake_llm):
    from ui import builder_sessions as BS
    s = _built(A, template_source, fake_llm)
    c = A.app.test_client()
    b1, = _editable(c, 1)
    c.post("/api/session/bullet", json={"ref": b1["ref"], "text": _shorter(b1["text"])})
    data = BS.dump(s)
    back = BS.restore(data, template_source=template_source, llm=fake_llm,
                      memory=ConversationMemory(":memory:"), records=CVRecords(A.DB_PATH),
                      workdir=A.WORKDIR, palace_dir=A.WORKDIR / "p")
    assert [v["kind"] for v in back.versions_list()["versions"]] == ["edit", "orb"]
    assert back._version_cur == s._version_cur


@requires_latex
def test_a_template_switch_is_a_version(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    s.set_template("software", template_source)
    kinds = [v["kind"] for v in s.versions_list()["versions"]]
    # the same page in the same template is not a new version; a different page would be
    assert kinds[-1] == "orb"
    assert all(k in ("orb", "template") for k in kinds)


@requires_latex
def test_the_better_project_card_and_keep_mine(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    s.action_tokens["tok1"] = {"kind": "swap_project", "used": False, "drop": "p:old", "drop_name": "Old Study",
                               "entry": {"org": "Churn Dashboard", "bullets": ["Built a churn dashboard."]},
                               "name": "Churn Dashboard", "terms": ["Looker", "A/B testing"]}
    c = A.app.test_client()
    st = s._state()
    bp = st["better_project"]
    assert bp == {"token": "tok1", "name": "Churn Dashboard", "terms": ["Looker", "A/B testing"],
                  "replaces": "Old Study", "action": "swap"}
    r = c.post("/api/session/better_keep", json={"token": "tok1"}).get_json()
    assert r["ok"] is True and r["better_project"] is None
    assert s._state()["better_project"] is None
    # a used suggestion is never offered either
    s._better_kept = []
    s.action_tokens["tok1"]["used"] = True
    assert s.better_project() is None


@requires_latex
def test_hide_and_move_update_your_edits_and_restore_brings_the_line_back(A, template_source, fake_llm):
    s = _built(A, template_source, fake_llm)
    orb_texts = _page_texts(s)
    c = A.app.test_client()
    lay = c.get("/api/session/layout").get_json()
    # a role with at least three lines on the page: hide one, then move another
    by_org: dict = {}
    for b in lay["bullets"]:
        if b["editable"]:
            by_org.setdefault((b["section"], b["org"]), []).append(b)
    group = next(g for g in by_org.values() if len(g) >= 3)
    gone = group[0]
    r = c.post("/api/session/line_hide", json={"ref": gone["ref"], "hidden": True}).get_json()
    assert r["edit_ok"] is True, r.get("edit_error")
    assert gone["text"] not in _page_texts(s)
    vs = c.get("/api/session/versions").get_json()["versions"]
    assert [v["kind"] for v in vs] == ["edit", "orb"] and vs[0]["current"]
    first_at, edits_id = vs[0]["at"], vs[0]["id"]

    lay = c.get("/api/session/layout").get_json()
    mover = next(b for b in lay["bullets"] if b["editable"] and (b["section"], b["org"]) == (gone["section"], gone["org"]))
    r = c.post("/api/session/line_move", json={"ref": mover["ref"], "dir": "down"}).get_json()
    assert r["edit_ok"] is True, r.get("edit_error")
    vs = c.get("/api/session/versions").get_json()["versions"]
    assert [v["kind"] for v in vs] == ["edit", "orb"], "hide then move is one Your edits"
    assert vs[0]["id"] == edits_id and vs[0]["at"] >= first_at and vs[0]["lines_changed"] >= 1
    edited_texts = _page_texts(s)

    st = c.post("/api/session/version_restore", json={"id": vs[1]["id"]}).get_json()
    assert st["restore_ok"] is True and st["one_page"] is True
    assert _page_texts(s) == orb_texts, "the Orb's version brings the hidden line back, in its place"
    assert s.hidden_lines == [] and st["layout"]["hidden"] == []
    # and back again: the line is hidden once more and listed as hidden
    st = c.post("/api/session/version_restore", json={"id": edits_id}).get_json()
    assert st["restore_ok"] is True
    assert _page_texts(s) == edited_texts
    assert [h["text"] for h in st["layout"]["hidden"]] == [gone["text"]]
