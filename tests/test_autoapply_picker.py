"""Auto-apply picks from the jobs the person sees on Jobs, never queues a role twice, skips
poor fits, and states its real reach (autoapply/picker.py + /api/autoapply/run|preview)."""
from __future__ import annotations

import ui.app as app
from autoapply import picker
from submit.policy import submission_policy
from ui.records import CVRecords


def _job(sid, title, company, url=None, **kw):
    return {"source_id": sid, "source": "freehire", "title": title, "company": company,
            "location": kw.pop("location", "New York, NY"),
            "url": url or f"https://boards.greenhouse.io/{company.lower()}/jobs/{sid}", **kw}


# --------------------------------------------------------------------------- picker units
def test_saved_jobs_come_first_then_board_by_profile_fit():
    board = [_job("b1", "Nurse Practitioner", "Health"), _job("b2", "Backend Engineer", "Acme"),
             _job("s1", "Data Analyst", "Beta")]
    saved = [_job("s1", "Data Analyst", "Beta")]
    targets = {"title_words": {"backend", "engineer"}, "skill_words": set()}
    rows = picker.candidates(board, saved, targets=targets)
    assert [r["source_id"] for r in rows] == ["s1", "b2", "b1"]   # saved once, then best title fit
    assert rows[0]["saved"] is True


def test_candidates_apply_the_saved_search_and_focus():
    board = [_job("1", "Backend Engineer", "Acme", location="Austin, TX"),
             _job("2", "Backend Engineer", "Beta", location="New York, NY", visa=[{"code": "H-1B"}]),
             _job("3", "Designer", "Gamma", location="New York, NY")]
    rows = picker.candidates(board, [], facets={"q": "backend"}, locations=["new york"])
    assert [r["source_id"] for r in rows] == ["2"]
    rows = picker.candidates(board, [], sponsor_only=True)
    assert [r["source_id"] for r in rows] == ["2"]


def test_pick_skips_queued_and_applied_by_id_and_by_cross_feed_keys():
    rows = [_job("a", "Backend Engineer", "Acme"),
            # same opening through a second feed: different id, same apply URL
            _job("other-feed:9", "Backend Engineer (Remote)", "Acme",
                 url="https://boards.greenhouse.io/acme/jobs/a?utm_source=x"),
            _job("c", "Data Engineer", "Beta"),
            _job("d", "ML Engineer", "Gamma")]
    records = [
        {"source_job": {"source_id": "a", "url": rows[0]["url"]}, "company": "Acme",
         "role": "Backend Engineer", "status": "ready"},
        # no source_id, matched on company + role only; already applied
        {"source_job": {}, "company": "Beta", "role": "Data Engineer · B: skills-first",
         "status": "applied"},
    ]
    res = picker.pick(rows, records=records, score_fn=lambda j: 90, count=5, min_fit=60)
    assert [j["source_id"] for j in res["jobs"]] == ["d"]
    assert res["queued"] == 2 and res["applied"] == 1


def test_pick_applies_the_fit_floor_and_counts_why():
    rows = [_job(str(i), f"Role {i}", f"Co{i}") for i in range(6)]
    scores = {"0": 40, "1": 75, "2": None, "3": 59, "4": 60, "5": 95}
    res = picker.pick(rows, records=[], score_fn=lambda j: scores[j["source_id"]],
                      count=2, min_fit=60)
    assert [j["source_id"] for j in res["jobs"]] == ["1", "4"]
    assert res["jobs"][0]["fit"] == 75
    assert res["below"] == 2 and res["unscored"] == 1
    assert picker.skip_summary(res, 60) == ("2 below your fit floor of 60%, "
                                            "1 with no description to score")


def test_pick_takes_one_opening_once_even_if_the_board_lists_it_twice():
    rows = [_job("x1", "Backend Engineer", "Acme", url="https://acme.recruitee.com/o/backend"),
            _job("x2", "Backend Engineer", "Acme", url="https://acme.recruitee.com/o/backend")]
    res = picker.pick(rows, records=[], score_fn=lambda j: 80, count=5, min_fit=60)
    assert len(res["jobs"]) == 1


def test_pick_is_bounded():
    rows = [_job(str(i), f"Role {i}", f"Co{i}") for i in range(100)]
    res = picker.pick(rows, records=[], score_fn=lambda j: 10, count=5, min_fit=60, max_scored=7)
    assert res["scored"] == 7 and res["jobs"] == []


def test_reach_uses_the_apply_url_host_not_the_feed_name():
    rows = [_job("1", "A", "Acme", url="https://acme.recruitee.com/o/eng"),   # source "freehire"
            _job("2", "B", "Beta", url="https://jobs.lever.co/beta/1"),
            {"source_id": "3", "source": "recruitee", "url": "https://www.linkedin.com/jobs/view/3"}]
    assert picker.reach(rows, submission_policy) == {"auto": 1, "total": 3}


def test_clamp_min_fit():
    assert picker.clamp_min_fit("70") == 70
    assert picker.clamp_min_fit(400) == 95
    assert picker.clamp_min_fit(-3) == 0
    assert picker.clamp_min_fit("x") == picker.DEFAULT_MIN_FIT


# --------------------------------------------------------------------------- endpoints
# Complete (dates, location, a contact): the run pre-flights the saved profile and stops on a
# missing critical detail before it ranks anything (tests/test_autoapply_missing.py).
PROFILE = {"identity": {"name": "Sam Rivera", "email": "sam@example.com"},
           "experience": [{"org": "Acme", "location": "Austin, TX",
                           "roles": [{"title": "Backend Engineer", "dates": "2021 - 2024",
                                      "bullets": ["Built Python APIs on AWS with SQL"]}]}],
           "skills": {"Languages": ["Python", "SQL"], "Cloud": ["AWS", "Docker"], "Data": ["PostgreSQL"]}}
# (2026-11-24) An ad must name at least 5 skills to be scored at all (sourcing.fit.MIN_SCORED_SKILLS).
GOOD_JD = "Backend Engineer. Requirements: Python, SQL, AWS, Docker and PostgreSQL. You build REST APIs."
POOR_JD = "Requirements: Java, Kubernetes, Go, Rust, Scala, Terraform and C++."


def _setup(tmp_path, monkeypatch, board):
    monkeypatch.setenv("RESUME_AGENT_FAKE_LLM", "1")
    db = str(tmp_path / "m.db")
    monkeypatch.setattr(app, "DB_PATH", db)
    monkeypatch.setattr(app, "WORKDIR", tmp_path / "cv")
    monkeypatch.setattr(app, "PALACE_DIR", tmp_path / "palace")
    monkeypatch.setattr(app, "_PREFS_FILE", tmp_path / "prefs.json")
    monkeypatch.setattr(app, "_LEARN_FILE", tmp_path / "aa_learn.json")   # skip reasons, lists
    monkeypatch.setattr(app, "_PREFS_PATH", tmp_path / "answers.json")    # the visa answer
    monkeypatch.setattr(app, "_board_rows", lambda: [dict(j) for j in board])
    monkeypatch.setattr(app, "UPNEXT_BUDGET_S", 60.0)   # a slow test machine still scores every row
    tailored = []

    def fake_tailor(job, llm, tex, tname, scratch):
        recs = CVRecords(db)
        try:
            rid = recs.add(job["title"], job["company"], 80, "", data={
                "source_job": {"url": job.get("url"), "source": job.get("source"),
                               "source_id": job.get("source_id")}, "status": "ready"})
        finally:
            recs.close()
        tailored.append(job["source_id"])
        return {"ok": True, "id": rid, "role": job["title"], "company": job["company"], "coverage": 80}

    monkeypatch.setattr(app, "_tailor_job_unattended", fake_tailor)
    monkeypatch.setattr(app, "_load_template", lambda name: ("", "classic"))
    return app.app.test_client(), tailored


def _board():
    return [_job("g1", "Backend Engineer", "Acme", jd_text=GOOD_JD,
                 url="https://acme.recruitee.com/o/backend-engineer"),
            _job("g2", "Senior Backend Engineer", "Beta", jd_text=GOOD_JD),
            _job("p1", "Platform Engineer", "Gamma", jd_text=POOR_JD),
            _job("g3", "Backend Developer", "Delta", jd_text=GOOD_JD)]


def test_run_without_a_profile_offers_the_resume_action(tmp_path, monkeypatch):
    client, _ = _setup(tmp_path, monkeypatch, _board())
    r = client.post("/api/autoapply/run", json={"count": 3})
    assert r.status_code == 400 and r.get_json()["action"] == "add_resume"


def test_run_picks_from_the_feed_skips_poor_fits_and_never_duplicates(tmp_path, monkeypatch):
    client, tailored = _setup(tmp_path, monkeypatch, _board())
    app._memory().save("default", PROFILE, {}, [])

    first = client.post("/api/autoapply/run", json={"count": 2, "min_fit": 60}).get_json()
    assert first["ok"] and first["queued"] == 2
    assert all(t["fit"] >= 60 for t in first["tailored"])
    assert tailored == ["g1", "g2"]

    second = client.post("/api/autoapply/run", json={"count": 2, "min_fit": 60}).get_json()
    assert second["queued"] == 1 and tailored == ["g1", "g2", "g3"]   # only the one left
    assert second["passed"]["queued"] == 2 and second["passed"]["below"] == 1
    assert "1 below your fit floor of 60%" in second["summary"]
    assert "2 already in your queue" in second["summary"]

    third = client.post("/api/autoapply/run", json={"count": 2, "min_fit": 60})
    assert third.status_code == 400 and "fit floor" in third.get_json()["error"]
    assert len(tailored) == 3                                            # still no duplicates


def test_run_remembers_the_fit_floor(tmp_path, monkeypatch):
    client, _ = _setup(tmp_path, monkeypatch, _board())
    app._memory().save("default", PROFILE, {}, [])
    client.post("/api/autoapply/run", json={"count": 1, "min_fit": 80})
    assert client.get("/api/autoapply/preview").get_json()["min_fit"] == 80


def test_saved_job_goes_first(tmp_path, monkeypatch):
    client, tailored = _setup(tmp_path, monkeypatch, _board())
    app._memory().save("default", PROFILE, {}, [])
    w = app._watchlist()
    try:
        w.set_saved("s9", True, _job("s9", "Backend Engineer", "Saved Co", jd_text=GOOD_JD))
    finally:
        w.close()
    monkeypatch.setattr(app, "_aa_fit", lambda j: 90)
    client.post("/api/autoapply/run", json={"count": 1})
    assert tailored == ["s9"]


def test_preview_reports_matches_and_real_reach(tmp_path, monkeypatch):
    client, _ = _setup(tmp_path, monkeypatch, _board())
    app._memory().save("default", PROFILE, {}, [])
    d = client.get("/api/autoapply/preview").get_json()
    assert d["has_profile"] is True and d["matches"] == 4
    assert d["reach"] == {"auto": 1, "total": 4}          # g1's recruitee.com apply URL
    d = client.get("/api/autoapply/preview?titles=developer").get_json()
    assert d["matches"] == 1 and d["reach"]["auto"] == 0


def test_same_title_in_another_city_is_a_different_opening():
    rows = [_job("ny", "Software Engineer", "NetApp", location="New York, NY"),
            _job("sj", "Software Engineer", "NetApp", location="San Jose, CA")]
    records = [{"source_job": {"source_id": "ny", "url": rows[0]["url"], "location": "New York, NY"},
                "company": "NetApp", "role": "Software Engineer", "status": "ready"}]
    res = picker.pick(rows, records=records, score_fn=lambda j: 80, count=5, min_fit=60)
    assert [j["source_id"] for j in res["jobs"]] == ["sj"] and res["queued"] == 1


def test_career_site_and_workday_copies_of_one_opening_are_one_job():
    # Seen on the real feed: Cisco's own site and its Workday board list requisition 2019448
    # under different company and location spellings; the URL and role keys both miss it.
    rec = {"source_job": {"source_id": "careersite:careers.cisco.com:2019448",
                          "url": "https://careers.cisco.com/global/en/job/X2019448/Software-Engineer",
                          "location": "Glendale, California, United States of America"},
           "company": "Cisco", "role": "Software Engineer · Classic", "status": "ready"}
    rows = [_job("workday:cisco.wd5/Cisco_Careers:2019448", "Software Engineer", "Cisco Systems Inc",
                 url="https://cisco.wd5.myworkdayjobs.com/Cisco_Careers/job/x/Software-Engineer_2019448",
                 location="Glendale, California, US"),
            _job("careersite:careers.cisco.com:2024295", "Software Engineer", "Cisco",
                 location="Milpitas, California, United States of America")]
    res = picker.pick(rows, records=[rec], score_fn=lambda j: 80, count=5, min_fit=60)
    assert [j["source_id"] for j in res["jobs"]] == ["careersite:careers.cisco.com:2024295"]
    assert res["queued"] == 1


# --------------------------------------------------------------------------- Up next ranking
# QA, Oct 2026: every Up next row said "Best match", rows were not in fit order (38% under 33%),
# "No sponsorship record" roles showed up, and only ~15 of 96k roles were ever scored.
def test_rank_orders_saved_then_priority_then_fit_and_scores_the_whole_pool():
    fits = {"a": 33, "b": 38, "c": 91, "p": 40, "s": 31, "low": 10}
    rows = [_job("s", "Analyst", "S", saved=True), _job("p", "Analyst", "P", priority=True),
            _job("a", "Analyst", "A"), _job("low", "Analyst", "L"), _job("b", "Analyst", "B"),
            _job("c", "Analyst", "C")]
    res = picker.rank(rows, records=[], score_fn=lambda j: fits[j["source_id"]], count=5, min_fit=30)
    assert [j["source_id"] for j in res["jobs"]] == ["s", "p", "c", "b", "a"]
    assert res["below"] == 1 and res["scored"] == 6 and res["pool"] == 6
    assert "fit" not in rows[2]                          # the caller's rows are left as they were


def test_rank_finds_the_best_fit_deep_in_the_pool_and_stops_at_the_pool():
    rows = [_job(str(i), "Analyst", f"Co{i}") for i in range(500)]
    fit = lambda j: 95 if j["source_id"] == "250" else (99 if j["source_id"] == "400" else 40)
    res = picker.rank(rows, records=[], score_fn=fit, count=3, min_fit=30, pool=300)
    assert res["jobs"][0]["source_id"] == "250"          # the old walk stopped after ~15 roles
    assert res["pool"] == 300 and res["scored"] == 300   # role 400 is past the pool: not scored
    assert all(j["source_id"] != "400" for j in res["jobs"])
    assert picker.POOL >= 300


def test_rank_puts_a_sponsor_ahead_at_an_equal_fit_and_counts_pending():
    rows = [_job("n", "Analyst", "N"), _job("v", "Analyst", "V", visa=[{"code": "H-1B"}]),
            _job("w", "Analyst", "W")]
    score = lambda j: picker.PENDING if j["source_id"] == "w" else 50
    res = picker.rank(rows, records=[], score_fn=score, count=5, min_fit=30)
    assert [j["source_id"] for j in res["jobs"]] == ["v", "n"]
    assert res["pending"] == 1 and res["scored"] == 2


def test_rank_lets_a_readable_duplicate_through_after_a_pending_copy():
    rows = [_job("pending", "Backend Engineer", "Acme", url="https://acme.example/jobs/1"),
            _job("readable", "Backend Engineer", "Acme", url="https://acme.example/jobs/1")]
    scores = {"pending": picker.PENDING, "readable": 90}
    res = picker.rank(rows, records=[], score_fn=lambda j: scores[j["source_id"]],
                      count=1, min_fit=60)
    assert [j["source_id"] for j in res["jobs"]] == ["readable"]
    assert res["pending"] == 1 and res["scored"] == 1


def test_requisition_alias_uses_the_whole_cleaned_company_name():
    airline = picker.req_key("United Airlines", "Engineer", "workday:one:12345")
    healthcare = picker.req_key("United Healthcare", "Engineer", "workday:two:12345")
    assert airline != healthcare
    assert picker.req_key("Cisco", "Engineer", "careersite:cisco:12345") == \
        picker.req_key("Cisco Systems Inc", "Engineer", "workday:cisco:12345")


def test_is_sponsor_matches_the_chip_the_row_shows():
    assert picker.is_sponsor({"visa": [{"code": "H-1B"}]})
    assert picker.is_sponsor({"ad_stance": "offered"})
    # The aggregator's flag alone shows "No sponsorship record" on the row: not a sponsor.
    assert not picker.is_sponsor({"sponsorship_stated": True})
    assert not picker.is_sponsor({"visa": [{"code": "H-1B"}], "ad_stance": "not_offered"})
    assert not picker.is_sponsor({"visa": [{"code": "H-1B"}], "ad_stance": "restricted"})
    assert not picker.is_sponsor({})


def test_sponsor_filter_excludes_no_record_roles_and_off_still_prefers_sponsors():
    board = [_job("n1", "Data Analyst", "NoRec", sponsorship_stated=True),
             _job("n2", "Data Analyst", "NoRec2"),
             _job("v1", "Data Analyst", "Spon", visa=[{"code": "H-1B"}]),
             _job("o1", "Data Analyst", "Ad", ad_stance="offered")]
    on = picker.candidates(board, [], sponsor_only=True)
    assert [r["source_id"] for r in on] == ["v1", "o1"]
    off = picker.candidates(board, [], sponsor_only=False,
                            targets={"title_words": {"data", "analyst"}, "skill_words": set()})
    assert [r["source_id"] for r in off] == ["v1", "o1", "n1", "n2"]
    # A clearly better title still beats a sponsor with a poor title (a preference, not a filter).
    board2 = [_job("t", "Data Analyst", "NoRec"), _job("u", "Nurse", "Spon", visa=[{"code": "H-1B"}])]
    off2 = picker.candidates(board2, [], targets={"title_words": {"data", "analyst"}, "skill_words": set()})
    assert [r["source_id"] for r in off2] == ["t", "u"]


def test_taken_gate_agrees_with_the_full_key_check():
    recs = [{"source_job": {"source_id": "x1", "url": "https://boards.greenhouse.io/acme/jobs/1",
                            "location": "New York, NY"}, "company": "Acme Inc", "role": "Engineer"},
            {"source_job": {}, "company": "The Beta Group", "role": "Analyst", "status": "applied"},
            {"source_job": {"source_id": "careersite:c.com:2019448", "url": "https://c.com/j/2019448"},
             "company": "Cisco", "role": "Software Engineer"}]
    rows = [_job("x1", "Engineer", "Acme Inc"),
            _job("x2", "Engineer", "ACME", url="https://www.boards.greenhouse.io/acme/jobs/1/?utm_source=x"),
            _job("x3", "Analyst", "Beta"), _job("x4", "Analyst", "Beta Group", location="Austin, TX"),
            _job("workday:c:2019448", "Software Engineer", "Cisco Systems Inc"),
            _job("x5", "Engineer", "Gamma"), _job("x6", "Engineer", "The Inc")]
    idx = picker.taken_index(recs)
    plain = dict(idx)                                     # the same keys, no gate
    for r in rows:
        assert picker.taken_status(r, idx) == picker.taken_status(r, plain), r["source_id"]
    assert picker.taken_status(rows[0], idx) == "queued"
    assert picker.taken_status(rows[5], idx) is None


def test_upnext_endpoint_ranks_by_fit_labels_honestly_and_reports_the_pool(tmp_path, monkeypatch):
    board = [_job(f"r{i}", "Backend Engineer", f"Co{i}", visa=[{"code": "H-1B"}],
                  jd_text="Build backend services.") for i in range(120)]
    board.append(_job("nospon", "Backend Engineer", "Plain", sponsorship_stated=True,
                      jd_text="Build backend services."))
    client, _ = _setup(tmp_path, monkeypatch, board)
    app._memory().save("default", PROFILE, {}, [])
    app._AA_FIT_CACHE.clear()
    fits = {f"r{i}": 30 + (i * 7) % 60 for i in range(120)}
    fits["nospon"] = 99
    monkeypatch.setattr(app, "_aa_fit", lambda j: fits[j["source_id"]])
    app._set_prefs({"aa_min_fit": 30})
    d = client.get("/api/autoapply/upnext?count=5").get_json()
    got = [j["fit"] for j in d["jobs"]]
    assert got == sorted(got, reverse=True) and got[0] == 99     # sorted by fit, best first
    assert d["pool"] == 121 and d["scored"] == 121 and d["pending"] == 0
    assert not any(j["saved"] or j["priority"] for j in d["jobs"])
    app._AA_NEXT_CACHE.clear()
    d = client.get("/api/autoapply/upnext?count=5&sponsor_only=1").get_json()
    assert "nospon" not in [j["source_id"] for j in d["jobs"]] and d["matches"] == 120
    assert [j["fit"] for j in d["jobs"]] == sorted(fits[f"r{i}"] for i in range(120))[::-1][:5]


def test_upnext_waits_for_descriptions_it_does_not_have_and_scores_them_later(tmp_path, monkeypatch):
    board = [_job("g1", "Backend Engineer", "Acme"), _job("g2", "Backend Engineer", "Beta")]
    client, _ = _setup(tmp_path, monkeypatch, board)
    app._memory().save("default", PROFILE, {}, [])
    app._AA_FIT_CACHE.clear()
    monkeypatch.setattr(app, "_feed_serving", lambda: True)
    warmed = []
    monkeypatch.setattr(app, "_aa_warm", lambda jobs: warmed.extend(j["source_id"] for j in jobs))
    monkeypatch.setattr(app, "_aa_jd_on_disk",
                        lambda sid: GOOD_JD if sid == "g1" or sid in warmed else None)
    d = client.get("/api/autoapply/upnext?count=5").get_json()
    assert [j["source_id"] for j in d["jobs"]] == ["g1"] and d["pending"] == 1
    assert "g2" in warmed
    # The background scorer (here: by hand) fills the cache; the next request shows both.
    cached_job = {"source_id": "g2", "jd_text": GOOD_JD}
    app._AA_FIT_CACHE[app._aa_fit_cache_key(cached_job, app._aa_profile_sig())] = 95
    app._aa_warm_bump()
    d = client.get("/api/autoapply/upnext?count=5").get_json()
    assert {j["source_id"]: j["fit"] for j in d["jobs"]}["g2"] == 95 and d["pending"] == 0
    got = [j["fit"] for j in d["jobs"]]
    assert len(got) == 2 and got == sorted(got, reverse=True)


def test_fit_cache_recomputes_when_the_description_changes(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB_PATH", str(tmp_path / "fit.db"))
    monkeypatch.setattr(app, "_aa_profile_sig", lambda profile=None: "profile")
    monkeypatch.setattr(app, "_feed_serving", lambda: False)
    calls = []
    scores = {"old description": 70, "new description": 90}

    def score(job):
        calls.append(job["jd_text"])
        return scores[job["jd_text"]]

    monkeypatch.setattr(app, "_aa_fit", score)
    app._AA_FIT_CACHE.clear()
    scorer = app._aa_scorer([])
    job = {"source_id": "job", "jd_text": "old description"}
    assert scorer(dict(job)) == 70
    assert scorer(dict(job)) == 70
    job["jd_text"] = "new description"
    assert scorer(job) == 90
    assert calls == ["old description", "new description"]


def test_up_next_rows_never_say_best_match():
    js = open("ui/static/app.js", encoding="utf-8").read()
    start = js.index("async function aaLoadNext(")
    body = js[start:js.index("$(\"#aaNext\")?.addEventListener", start)]
    assert "Best match" not in body and "aa.best" not in body
    assert "usLocation(j.location)" in body                # the Jobs cards' location formatter
