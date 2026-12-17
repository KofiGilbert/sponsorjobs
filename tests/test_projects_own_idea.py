"""The person's own project idea, built by Maud (owner, 2026-12-17: "make maud build their own
project ideas too").

Acceptance: New project's text ({title, about, tech}) is checked and turned into a normal gallery
idea (title, pitch, skills, tech, repo, search, the profile's gaps), shown once, then started
through the SAME /api/projects/start as a gallery idea: one counted build, the same plan limits,
Learn it, and the same 20-question Defend it quiz before publish or Add to resume. Guard rails: a
bot for a site that bans bots, or a tool that gets past security, is a no with one line why and a
suggestion, with no model call; the model may make an idea smaller (too big, paid services,
logins) or say no; a check counts against the same daily cap as a batch of ideas; nothing about
the person reaches the model. The hand-built path (Build it myself) still makes a manual draft.
Offline: FakeLLM.shape_own_idea is deterministic.
"""

import importlib

import pytest

from ui import project_builder as PB


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("RESUME_AGENT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("RESUME_AGENT_CRED_FILE", str(tmp_path / "credentials.env"))
    monkeypatch.setenv("RESUME_AGENT_DEV", "1")
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    import ui.app as A
    importlib.reload(A)
    A._BUILD_INLINE = True
    counted = []
    real = A._count_package

    def count(llm):
        counted.append(1)
        return real(llm)
    monkeypatch.setattr(A, "_count_package", count)
    A._test_counted = counted
    return A, A.app.test_client()


OWN = {"title": "Study timer", "about": "A focus timer that logs study sessions and shows a weekly chart.",
       "tech": "Python, Flask"}


def _store(A, pid):
    return next(p for p in A._load_projects() if p["id"] == pid)


# ---- Turning an own idea into an idea -------------------------------------------------------
def test_own_idea_becomes_a_gallery_shaped_idea(client):
    A, c = client
    d = c.post("/api/projects/own", json=OWN).get_json()
    assert d["verdict"] == "ok" and d["why"] == ""
    idea = d["idea"]
    assert idea["title"] == "Study timer" and idea["own"] is True
    assert idea["pitch"].startswith("A focus timer")
    assert idea["tech"] == "Python, Flask"
    assert 3 <= len(idea["skills"]) <= 5 and "Flask" in idea["skills"]
    assert idea["repo"] == "study-timer"
    # the gallery's own shape, so the gallery's own card and Start take it as it is
    assert set(idea) >= {"title", "pitch", "skills", "gaps", "tech", "repo", "search", "examples"}


def test_only_what_the_person_typed_reaches_the_model(client, monkeypatch):
    A, c = client
    A._memory().save("default", {"identity": {"name": "Ama Mensah", "email": "ama@example.com"}}, {}, [])
    seen = []
    from llm.base import FakeLLM
    real = FakeLLM.shape_own_idea

    def spy(self, *a, **k):
        seen.append(repr((a, k)))
        return real(self, *a, **k)
    monkeypatch.setattr(FakeLLM, "shape_own_idea", spy)
    assert c.post("/api/projects/own", json=OWN).get_json()["verdict"] == "ok"
    assert seen and "Ama" not in seen[0] and "ama@example.com" not in seen[0]


def test_a_title_is_needed(client):
    A, c = client
    r = c.post("/api/projects/own", json={"title": "  ", "about": "something"})
    assert r.status_code == 400 and r.get_json()["error"] == "Give the project a title."


# ---- Guard rails ----------------------------------------------------------------------------
@pytest.mark.parametrize("about,code", [
    ("A bot that auto-applies to LinkedIn jobs for me", "site_rules"),
    ("Scrape Indeed listings every morning", "site_rules"),
    ("Solve the captcha on ticket sites automatically", "harmful"),
    ("A keylogger that emails what my roommate types", "harmful"),
])
def test_fixed_rules_say_no_without_a_model_call(client, monkeypatch, about, code):
    A, c = client
    monkeypatch.setattr(A, "_make_llm", lambda *a, **k: pytest.fail("a fixed no called the model"))
    d = c.post("/api/projects/own", json={"title": "Helper", "about": about}).get_json()
    assert d["verdict"] == "no" and d["code"] == code
    assert d["why"] and d["try"]                      # one line why, one suggestion
    assert "—" not in d["why"] + d["try"] and "–" not in d["why"] + d["try"]
    assert A._ideas_used() == 0                       # nothing counted


@pytest.mark.parametrize("text", [
    "LinkedIn post generator with tone options", "A phishing email detector",
    "Password manager CLI", "Twitter sentiment from a Kaggle dataset", "Malware detector using file hashes",
])
def test_fixed_rules_leave_safe_ideas_alone(text):
    assert PB.own_idea_problem(text) is None


def test_too_big_or_paid_comes_back_smaller_with_one_line(client):
    A, c = client
    d = c.post("/api/projects/own", json={"title": "Netflix clone", "about": "Streaming site with accounts"}).get_json()
    assert d["verdict"] == "smaller" and d["why"] and d["idea"]["own"] is True
    d = c.post("/api/projects/own", json={"title": "Budget bot", "about": "Pulls my bank transactions with Plaid"}).get_json()
    assert d["verdict"] == "smaller" and "sample data" in d["why"]


def test_model_no_carries_why_and_a_suggestion(client):
    A, c = client
    d = c.post("/api/projects/own", json={"title": "Robo trader", "about": "Trade with my brokerage, real money"}).get_json()
    assert d["verdict"] == "no" and d["why"] and d["try"] and "idea" not in d
    assert A._ideas_used() == 1                       # a model check counts


def test_shaped_idea_drifting_into_a_banned_bot_is_still_refused(client, monkeypatch):
    A, c = client
    from llm.base import FakeLLM
    monkeypatch.setattr(FakeLLM, "shape_own_idea", lambda self, *a, **k: {
        "verdict": "ok", "idea": {"title": "Job feed", "pitch": "Scrapes LinkedIn jobs into a sheet.",
                                  "skills": ["Python", "SQL", "Testing"], "tech": "Python"}})
    d = c.post("/api/projects/own", json={"title": "Job feed", "about": "a feed of jobs"}).get_json()
    assert d["verdict"] == "no" and d["code"] == "site_rules"


def test_an_unreadable_answer_is_a_plain_error(client, monkeypatch):
    A, c = client
    from llm.base import FakeLLM
    monkeypatch.setattr(FakeLLM, "shape_own_idea", lambda self, *a, **k: {"verdict": "ok", "idea": {"title": "X"}})
    r = c.post("/api/projects/own", json={"title": "X"})
    assert r.status_code == 422 and "Add a line" in r.get_json()["error"]


def test_checks_share_the_daily_ideas_cap(client, monkeypatch):
    A, c = client
    monkeypatch.setenv("PROJECT_IDEAS_DAILY_CAP", "2")
    assert c.post("/api/projects/own", json=OWN).status_code == 200
    assert c.post("/api/projects/own", json=OWN).status_code == 200
    r = c.post("/api/projects/own", json=OWN)
    assert r.status_code == 429 and r.get_json()["code"] == "ideas_cap"
    # a gallery batch is refused by the same cap
    assert c.post("/api/projects/ideas", json={"role": "Data analyst", "refresh": True}).status_code == 429


def test_start_refuses_a_banned_own_idea_sent_directly(client):
    A, c = client
    r = c.post("/api/projects/start", json={"local": True, "idea": {
        "title": "Apply bot", "pitch": "Auto-applies to LinkedIn jobs.", "tech": "Python",
        "skills": ["Python"], "own": True}})
    assert r.status_code == 400 and r.get_json()["code"] == "site_rules"
    assert c.get("/api/projects").get_json()["projects"] == []
    assert A._test_counted == []                      # nothing built, nothing counted


# ---- The same pipeline, the same gate -------------------------------------------------------
def _defend(A, c, pid, right):
    c.post(f"/api/projects/{pid}/quiz")
    qz = _store(A, pid)["quiz"]
    att, qs = qz["attempt"], qz["questions"]
    out = []
    for k, qi in enumerate(att["order"]):
        q, perm = qs[qi], att["opts"][k]
        if q.get("type") == "multi":
            good = sorted(perm.index(i) for i in q["answers"])
            out.append(good if k < right else good[:-1])
        else:
            good = perm.index(q["answer"])
            out.append(good if k < right else (good + 1) % 4)
    return c.post(f"/api/projects/{pid}/quiz/submit", json={"attempt": att["id"], "answers": out}).get_json()


def test_own_idea_builds_learns_and_defends_like_a_gallery_idea(client):
    A, c = client
    idea = c.post("/api/projects/own", json=OWN).get_json()["idea"]
    d = c.post("/api/projects/start", json={"idea": idea, "local": True}).get_json()
    pid = d["project"]["id"]
    assert A._test_counted == [1]                     # one build counted, as for a gallery idea
    p = _store(A, pid)
    assert p["origin"] == "ai" and p["own"] is True and p["title"] == "Study timer"
    assert p["summary"] == idea["pitch"] and p["skills"] == idea["skills"]
    pub = next(x for x in c.get("/api/projects").get_json()["projects"] if x["id"] == pid)
    assert pub["stage"] == "learn" and pub["has_files"]

    # nothing goes public or onto the resume before the quiz
    assert c.post(f"/api/projects/{pid}/publish").status_code == 400
    assert c.post(f"/api/projects/{pid}/tocv").status_code == 400
    assert c.post(f"/api/projects/{pid}/quiz").status_code == 409     # Learn it first
    c.post(f"/api/projects/{pid}/learn")
    for i, s in enumerate(_store(A, pid)["learn"]["steps"]):
        ans = s["check"]["answer"] if s["check"]["kind"] == "choice" else s["check"]["accept"][0]
        assert c.post(f"/api/projects/{pid}/learn/{i}", json={"answer": ans}).get_json()["correct"]
    # the written defence is not its path: the quiz is
    assert c.post(f"/api/projects/{pid}/test").status_code == 400
    miss = _defend(A, c, pid, 13)
    assert miss["passed"] is False and miss["pass_mark"] == 14
    assert c.post(f"/api/projects/{pid}/tocv").status_code == 400
    ok = _defend(A, c, pid, 14)
    assert ok["passed"] is True and _store(A, pid)["status"] == "verified"
    assert c.post(f"/api/projects/{pid}/tocv").status_code == 200


def test_own_idea_meets_the_same_build_limit(client, monkeypatch):
    A, c = client
    from llm.broker_client import BrokerUnavailable

    def exhausted(llm):
        raise BrokerUnavailable("You've used the 3 free tailored packages this month.", "upgrade_required")
    monkeypatch.setattr(A, "_count_package", exhausted)
    idea = c.post("/api/projects/own", json=OWN).get_json()["idea"]
    r = c.post("/api/projects/start", json={"idea": idea, "local": True})
    assert r.status_code == 503 and r.get_json()["reason"] == "upgrade_required"
    assert c.get("/api/projects").get_json()["projects"] == []


def test_build_it_myself_still_makes_a_hand_built_draft(client):
    A, c = client
    p = c.post("/api/projects", json={"title": "My own CLI", "summary": "Built by hand", "tech": "Go"}).get_json()["project"]
    assert p["origin"] == "manual" and p["status"] == "draft"
    assert A._test_counted == []


# ---- The page -------------------------------------------------------------------------------
def test_new_project_form_asks_and_confirms_with_the_gallery_card():
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    html = (root / "ui" / "templates" / "index.html").read_text(encoding="utf-8")
    js = (root / "ui" / "static" / "app.js").read_text(encoding="utf-8")
    assert 'id="projOwnAsk"' in html and 'id="projOwnConfirm"' in html
    assert ">Check idea<" in html and ">Build it myself<" in html
    assert 'api("/api/projects/own"' in js
    # the confirm step is the gallery's own card and its Start is the gallery's start
    assert "ideaCard(OWN.idea" in js and "bindIdeaCards(box, [OWN.idea])" in js
