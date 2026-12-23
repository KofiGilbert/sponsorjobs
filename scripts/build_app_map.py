"""Build orb/app_map.generated.md: Maud's map of the app, read from the app's own code (2026-12-23).

Maud's how-to answers named buttons that do not exist ("click the job card"). This map lists every
page, how to get there and its main controls with the EXACT labels the app shows, so her prompt
(orb/help_prompt.md, {app_map}) can copy them. The hand-written articles in orb/kb/ stay for
policies and explanations.

Where each label comes from:
  - the left bar: ui/templates/index.html, each nav item's label (and its narrow-bar name);
  - "k:<key>": the English string for that key in ui/static/locales/en.json, and the key must be
    used by a UI file (index.html or a script in ui/static/), so a renamed or dropped button fails
    the build instead of leaving a wrong label in Maud's prompt;
  - "t:<text>": a label written into the code itself (no key yet), which must appear word for word
    in a UI file;
  - "Also here": every other button and link written into that page's section of index.html,
    with its label (its en.json string when it has a data-i18n key).

The SPEC below says which controls matter on each page and the click paths between them; the labels
themselves always come from the code. Run after changing a page's buttons or their words:

    python3 scripts/build_app_map.py

tests/test_app_map_generated.py fails when the generated file is stale, and orb/kb_eval holds the
how-to questions that check Maud's answers against it (scripts/maud_eval.py). Standard library only.
"""

from __future__ import annotations

import html
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "orb" / "app_map.generated.md"
INDEX = ROOT / "ui" / "templates" / "index.html"
EN = ROOT / "ui" / "static" / "locales" / "en.json"
STATIC = ROOT / "ui" / "static"

# Every label placeholder is {k:<en.json key>} or {t:<label written in the code>}; {nav:<view>} is
# that page's name in the left bar.
SPEC = [
    {"view": "dashboard", "name": "Home",
     "how": "Click {nav:dashboard} in the left bar.",
     "controls": [
         "The box asks what you are applying for: paste a job description or a link, then {k:home.start}.",
         "{k:home.seeExamples}: example requests for the box.",
         "{k:tracker.continueTailoring}: shows under the box when a resume is not sent yet; pick the job to go back to its resume and chat.",
         "{k:home.seeall}: the full Jobs page.",
         "{t:New Resume} (top right, on a paid plan): start a resume from a template.",
     ]},
    {"view": "cvs", "name": "Resumes",
     "how": "Click {nav:cvs} in the left bar.",
     "controls": [
         "Every resume you made is in the list. Click a resume to open it on its own page, with its chat.",
         "{k:cvs.download} on a resume's row (when you point at the row): the PDF without opening it.",
         "Templates row, or {k:cvs.moreTemplates}: pick a template, then {t:Use this template}.",
         "{t:New folder}: sort resumes into folders.",
     ]},
    {"view": "jobs", "name": "Jobs",
     "how": "Click {nav:jobs} in the left bar.",
     "controls": [
         "Click a job in the list: it opens on the right, with its buttons at the top.",
         "On an open job with no resume yet: {t:Tailor & apply} (writes a resume for this job).",
         "On an open job you already tailored for: {k:jobs.openResume} (opens that resume and its chat).",
         "On a closed posting: {k:jobs.closedBtn} (cannot be pressed).",
         "On an open job: Save (the bookmark icon), and More (three dots) with {t:Not interested}.",
         "Search bar at the top: job title or company, Location, Sponsorship, Date posted, {k:jobs.filters}.",
         "{k:jobs.tabAll} and {k:jobs.tabSaved}: every job, or only the jobs you saved. {k:jobs.saveSearch} keeps your filters.",
     ]},
    {"view": "resume", "name": "A resume's own page",
     "how": "Open a resume: Resumes > click it; Jobs > the job > {k:jobs.openResume}; Tracker > the card > {k:tracker.openResume}; or Home > {k:tracker.continueTailoring}.",
     "controls": [
         "Click a line on the page to edit it with the tools above the page.",
         "{k:ws.versions}: older wordings, and Restore this version.",
         "{k:ws.downloadPdf}: the PDF, exactly as it will be sent.",
         "{k:ws.more} (three dots) > {k:ws.changeTemplate}.",
         "{k:ws.apply}: opens the job's application to fill it with Autofill. You press Submit yourself.",
         "{k:ws.jobWords} and {k:ws.jobsProjects}: the panels beside the page.",
         "Back (top left): the page you came from.",
     ]},
    {"view": "tracker", "name": "Tracker",
     "how": "Click {nav:tracker} in the left bar.",
     "controls": [
         "Columns: {k:tracker.col.todo}, {k:tracker.stage.applied}, {k:tracker.stage.interviewing}, {k:tracker.stage.offer}, {k:tracker.closed}. Drag a card to move it.",
         "Click a card: its side panel opens, with {k:tracker.openResume}, {k:tracker.statusCol}, {k:tracker.emailDraft} and {k:tracker.removeFromTracker}.",
         "{k:tracker.board} and {k:tracker.table} at the top switch the view; {k:tracker.readyChip} shows only jobs you can apply to now.",
         "More (three dots) at the top > {k:tracker.export}.",
         "On an offer: {k:tracker.markAccepted}.",
     ]},
    {"view": "projects", "name": "Projects",
     "how": "Click {nav:projects} in the left bar.",
     "controls": [
         "{t:Suggest a project}: ideas picked for your target jobs; {k:projects.moreIdeas} for others.",
         "{t:New project}: add your own idea.",
         "{k:projects.mine}: the projects you started.",
     ]},
    {"view": "prep", "name": "Interview prep",
     "how": "Click {nav:prep} in the left bar.",
     "controls": [
         "Three choices: {k:prep.fullMock}, {k:prep.tile1Status} (Round 1, recorded on camera) and {k:prep.tile2Status} (Round 2, a live interviewer).",
         "Pick one: its setup page opens with the Role, Job description and Resume filled in from your latest job. Check them, then {k:prep.startInterview}.",
         "{k:prep.past}: your earlier interviews and their reports.",
     ]},
    {"view": "profile", "name": "My profile",
     "how": "Open the account menu (your name or picture at the bottom of the left bar) > {k:acct.myProfile}.",
     "controls": [
         "{k:mem.upload} and {k:mem.addResume}: read a resume into your profile.",
         "{k:mem.remember}: a win or a project to keep.",
         "{k:setup.title}: the answers Autofill uses on applications.",
     ]},
    {"view": None, "name": "The account menu",
     "how": "Click your name or picture at the bottom of the left bar.",
     "controls": [
         "{k:acct.upgradePlan}, {k:acct.myProfile}, {k:acct.settings}, {k:acct.language}, {k:acct.helpItem}, {k:acct.signout}.",
     ]},
]

# The questions people ask most, as click paths (the owner, 2026-12-23: "Jobs > the job > Open
# resume, or Resumes > the resume, or Tracker > the card > Open resume").
TASKS = [
    ("Go back to a resume you tailored",
     ["{nav:jobs} > click the job > {k:jobs.openResume}",
      "{nav:cvs} > click the resume",
      "{nav:tracker} > click the job's card > {k:tracker.openResume}",
      "{nav:dashboard} > {k:tracker.continueTailoring} > the job (while it is not sent)"]),
    ("Make a resume for a job",
     ["{nav:jobs} > click the job > {t:Tailor & apply}",
      "{nav:dashboard} > paste the job or its link in the box > {k:home.start}"]),
    ("Download a resume as a PDF",
     ["open the resume > {k:ws.downloadPdf}",
      "{nav:cvs} > {k:cvs.download} on the resume's row"]),
    ("Change a resume's template",
     ["open the resume > {k:ws.more} (three dots) > {k:ws.changeTemplate}"]),
    ("Apply to the job",
     ["open the resume > {k:ws.apply} > Autofill fills the form > you press Submit"]),
    ("Practice an interview",
     ["{nav:prep} > {k:prep.tile1Status}, {k:prep.tile2Status} or {k:prep.fullMock} > check the fields > {k:prep.startInterview}"]),
    ("Move a job on the Tracker",
     ["{nav:tracker} > drag the card, or click it and pick under {k:tracker.statusCol}"]),
    ("Export your applications",
     ["{nav:tracker} > More (three dots) > {k:tracker.export}"]),
    ("Add your resume to your profile",
     ["account menu > {k:acct.myProfile} > {k:mem.upload}"]),
]

# "Also here" leaves out words that say nothing on their own.
GENERIC = {"yes", "no", "not sure", "not now", "ok", "save", "cancel", "back", "close", "copy", "delete",
           "show", "hide", "open", "change", "clear", "rename", "done", "next", "edit", "remove", "add"}
ALSO_MAX = 12


class _Page(HTMLParser):
    """The nav items, and each view section's static buttons and links with their labels."""
    VOID = {"br", "img", "input", "meta", "link", "path", "rect", "circle", "source", "hr", "line",
            "polyline", "polygon", "ellipse", "use", "stop", "col", "wbr"}

    def __init__(self, en: dict):
        super().__init__(convert_charrefs=True)
        self.en = en
        self.stack: list[str] = []
        self.view: str | None = None
        self.vdepth = 0
        self.cur: dict | None = None
        self.nav: dict[str, dict] = {}
        self.navcur: dict | None = None
        self.buttons: dict[str, list[dict]] = {}

    def handle_starttag(self, tag, attrs):
        if tag in self.VOID:
            return
        a = dict(attrs)
        self.stack.append(tag)
        cls = (a.get("class") or "").split()
        if tag == "section" and "view" in cls and (a.get("id") or "").startswith("view-"):
            self.view, self.vdepth = a["id"][5:], len(self.stack)
        if tag == "button" and a.get("data-nav"):
            self.navcur = {"view": a["data-nav"], "label": "", "rail": "", "depth": len(self.stack)}
        if self.navcur and tag == "span" and "nav-label" in cls:
            key = a.get("data-i18n")
            self.navcur["key"] = key
            self.navcur["rail"] = a.get("data-rail") or ""
        if self.view and tag in ("button", "a") and not self.cur:
            self.cur = {"key": a.get("data-i18n"), "text": "", "hidden": "hidden" in a,
                        "depth": len(self.stack)}

    def handle_endtag(self, tag):
        if not self.stack or self.stack[-1] != tag:
            return
        depth = len(self.stack)
        if self.cur and depth == self.cur["depth"]:
            self.buttons.setdefault(self.view, []).append(self.cur)
            self.cur = None
        if self.navcur and depth == self.navcur["depth"]:
            n = self.navcur
            label = self.en.get(n.get("key") or "") or n["label"]
            self.nav[n["view"]] = {"label": " ".join(str(label).split()), "rail": n["rail"]}
            self.navcur = None
        if self.view and tag == "section" and depth == self.vdepth:
            self.view = None
        self.stack.pop()

    def handle_data(self, data):
        if self.cur:
            self.cur["text"] += data
        if self.navcur:
            self.navcur["label"] += data


def _ui_text() -> str:
    parts = [INDEX.read_text(encoding="utf-8")]
    for p in sorted(STATIC.glob("*.js")):
        parts.append(p.read_text(encoding="utf-8"))
    return "\n".join(parts)


def _plain(label: str) -> str:
    """A label as the person reads it, without a trailing arrow."""
    t = " ".join(html.unescape(str(label or "")).split())
    return re.sub(r"\s*[→↗]$", "", t).strip()


class Missing(ValueError):
    pass


def _labels(en: dict, ui: str, nav: dict):
    def nav_name(view: str) -> str:
        n = nav.get(view)
        if not n:
            raise Missing(f"no left-bar item for {view!r} in {INDEX.name}")
        if n["rail"] and n["rail"] != n["label"]:
            return f'"{n["rail"]}"'
        return f'"{n["label"]}"'

    def sub(m: re.Match) -> str:
        kind, val = m.group(1), m.group(2)
        if kind == "nav":
            return nav_name(val)
        if kind == "k":
            if not isinstance(en.get(val), str):
                raise Missing(f"en.json has no key {val!r}")
            if f'"{val}"' not in ui:
                raise Missing(f"no UI file uses the key {val!r}")
            return f'"{_plain(en[val])}"'
        if val not in ui and html.escape(val, quote=False) not in ui:
            raise Missing(f"the label {val!r} is not in the UI code any more")
        return f'"{_plain(val)}"'

    return lambda s: re.sub(r"\{(nav|k|t):([^}]+)\}", sub, s)


def render() -> str:
    en = json.loads(EN.read_text(encoding="utf-8"))
    page = _Page(en)
    page.feed(INDEX.read_text(encoding="utf-8"))
    fill = _labels(en, _ui_text(), page.nav)
    out = ["<!-- GENERATED by scripts/build_app_map.py from ui/templates/index.html, ui/static/*.js and",
           "     ui/static/locales/en.json. Do not edit; run `python3 scripts/build_app_map.py` after changing",
           "     a page's buttons. tests/test_app_map_generated.py fails when this file is stale. -->"]
    bar = []
    for view, n in page.nav.items():
        if view == "autoapply":
            continue                         # the apply agent's page, off in this edition
        name = n["rail"] if n["rail"] and n["rail"] != n["label"] else n["label"]
        bar.append(f'"{name}"' + (f' (when the left bar is wide: "{n["label"]}")' if name != n["label"] else ""))
    out.append("Left bar, top to bottom: " + ", ".join(bar) + ". At its bottom: your name or picture, which opens the account menu.")
    for spec in SPEC:
        out.append("")
        out.append(f"[{spec['name']}] {fill(spec['how'])}")
        for c in spec["controls"]:
            out.append("- " + fill(c))
        if spec["view"]:
            named = {m.lower() for m in re.findall(r'"([^"]+)"', "\n".join(out[-len(spec['controls']) - 1:]))}
            also, seen = [], set()
            for b in page.buttons.get(spec["view"], []):
                lab = _plain(en.get(b["key"] or "") or b["text"])
                low = lab.lower()
                if (not lab or b["hidden"] or low in GENERIC or low in named or low in seen
                        or len(lab.split()) > 6 or not re.search(r"[A-Za-z]", lab)):
                    continue
                seen.add(low)
                also.append(f'"{lab}"')
            if also:
                out.append("- Also here: " + ", ".join(also[:ALSO_MAX]) + ".")
    out.append("")
    out.append("HOW TO (click paths, each line one way)")
    for title, ways in TASKS:
        out.append(f"{title}:")
        for w in ways:
            out.append("- " + fill(w))
    return "\n".join(out) + "\n"


def main() -> int:
    try:
        text = render()
    except Missing as exc:
        print(f"build_app_map: {exc}. Update SPEC or TASKS in scripts/build_app_map.py.", file=sys.stderr)
        return 1
    OUT.write_text(text, encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)} ({len(text):,} characters)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
