"""How did you hear, by where the job was found (2026-12-03, Mass General Brigham on Workday, live):
a job from the employer's OWN career site (the app's Workday, career-site and Amazon feeds) is "Our
Web Site" > the website naming the employer; a board's job is "Job Board" > that board, else a
catch-all, and never another named board the job was not on."""
from __future__ import annotations

from autoapply.planner import heard_answer

TOP = ["Agency Recruitment Support", "Career Fair", "Job Board", "Marketing Campaigns", "Our Web Site",
       "Professional Association", "Publication", "Referral", "Social Network", "Social Share", "Training/Development Programs"]
SITES = ["Mass General Brigham Career Website", "Massachusetts General Hospital Career Website",
         "Brigham and Women's Hospital Career Website"]
BOARDS = ["AcademyHealth", "Glassdoor", "Handshake", "Indeed.com", "LinkedIn", "Monster", "ZipRecruiter"]


def test_a_job_from_the_employers_own_site():
    assert heard_answer(TOP, "workday", "Mass General Brigham") == "Our Web Site"
    paths = ["Our Web Site"] + ["Our Web Site > " + x for x in SITES]
    assert heard_answer(paths, "workday", "Mass General Brigham") == "Our Web Site > Mass General Brigham Career Website"


def test_a_boards_job():
    assert heard_answer(TOP, "linkedin") == "Job Board"
    paths = ["Job Board"] + ["Job Board > " + x for x in BOARDS]
    assert heard_answer(paths, "linkedin") == "Job Board > LinkedIn"
    # not on any listed board and no catch-all: the category alone (the page goes on to another), never Glassdoor
    assert heard_answer(paths, "adzuna") == "Job Board"
