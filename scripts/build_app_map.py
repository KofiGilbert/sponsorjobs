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


# ============================================================================ every control
# (2026-12-25, the owner: "no limit to what she can point at") Maud's pointer may go on ANY control
# in the app, not a short hand list: every button, link, tab, box, filter, menu item, Settings row and
# pop-up control written into ui/templates/index.html gets an entry here, read from the markup itself:
# a stable id (the element's id, else its data-maud, else a data-* value unique in the page), the
# label the person sees (its en.json string when it has a data-i18n key), where it is (a page, the
# account menu, a Settings section, a pop-up) and what opens it when it is tucked away (a Filters
# menu, a pop-up, a page that needs a resume open). The app's own code finds each one by that id
# (ui/static/maud_point.js); the model only ever names an id or a label, never a selector.
#
# Controls the app draws while it runs (a job's buttons, a resume's row, a Tracker card) are not in
# the markup: the few that matter are CURATED below (their finders live in maud_point.js TARGETS), and
# Maud can also point at any control on SCREEN by its exact label (ui/static/maud_point.js findLabel).
#
# A new control in index.html is covered by itself the next time this runs. One with no id and no
# words fails the build: give it an id or a data-maud="..." (and a label), or list it in EXCLUDE
# with the reason. tests/test_maud_controls.py fails while the generated files are stale.

CONTROLS_JSON = ROOT / "orb" / "controls.generated.json"
CONTROLS_JS = STATIC / "maud_controls.generated.js"

# Parts of the page Maud never points into, with the reason (the coverage test reads these).
EXCLUDE_SCOPES = {
    "#view-autoapply": "the apply agent's page, off in this edition",
    "[data-agent-only]": "the apply agent's controls, off in this edition",
    ".byok-only": "the own-key edition's AI key, hidden in the official app",
    "#onboard": "first-run onboarding, a one-time full-screen setup",
    "#onboardDone": "first-run onboarding's last screen",
    "#obWait": "first-run onboarding's wait screen",
    "#signinScreen": "the sign-in screen, before the app opens",
    "#lockScreen": "the passcode screen, before the app opens",
    "#welcomePass": "a one-time welcome pop-up",
    "#askCheck": "a one-time check pop-up",
    "#crashAsk": "the crash report pop-up, shown only after a crash",
    "#downModal": "the 'SponsorJobs is unavailable' screen",
    "#saConfirm": "the apply agent's Send all check, off in this edition",
    "#upgConfirm": "the purchase confirmation, shown only while buying",
    "#delAcct": "the delete-account confirmation, shown only while deleting",
    "#delAsk": "a delete confirmation, shown only while deleting",
    "#planPrompt": "the plan prompt, shown when a locked part is pressed",
    "#titlePop": "a transient job-title check while tailoring",
    "#aiModal": "the own-key edition's AI key window",
    "#orbMsg": "Autofill's own message bubble",
}
# Single controls left out, by their anchor, with the reason.
EXCLUDE = {
    "spResize": "the side panel's drag handle, not a button",
    "rwLegend": "the editor's colour legend, which the editor fills in, not a control people look for",
    "updateNote": "the update note, shown only when a new version is ready",
    "projContinue": "the newest project, a one-line shortcut the page fills in",
    "prepLast": "the newest interview report, a one-line shortcut the page fills in",
    "covInfo": "a small matched-terms note on the resume panel",
}
# Controls whose words the app writes in while it runs: their en.json key.
LABEL_KEYS = {
    "homeContinue": "tracker.continueTailoring",
    "suBack": "setup.back",
    "memBack": "setup.back",
    "acctBtn": "acct.account",
    "tileRound1": "prep.tile1Name",          # the card's name, not its "Round 1 only" tag
    "tileRound2": "prep.tile2Name",
}
# A page that needs something open first: point at what opens it (a CURATED id or a control id).
VIEW_VIA = {"builder": "resumes_open", "resume": "resumes_open", "package": "resumes_open",
            "templates": "cvsMoreTpl", "setup": "setSetupOpen"}
# A part of a page or a pop-up that shows only once something is pressed: what opens it.
CONTAINER_VIA = {
    "projForm": "projNew", "trkMoreMenu": "trkMoreBtn", "setLockForm": "setLockBtn", "ghForm": "ghAdvanced",
    "trkPanel": "tracker_card", "langMenu": "menuLanguage", "upgModal": "settings_plan",
    "topupModal": "settings_plan", "tplModal": "resumes_new", "prepSetup": "interview_choice",
    "homeContinueList": "homeContinue", "stratForm": "jfSavesSummary", "stratActions": "jfSavesSummary",
    "spBodyCv": "railCvBtn", "spBodyBrowser": "railBrowserBtn",
}
# Where a pop-up sits, by its id: what the prompt calls it.
POPUP_NAMES = {"upgModal": "Plans", "topupModal": "Add credit", "langMenu": "Language menu",
               "tplModal": "Template preview", "wizard": "Add your resume",
               "amDrawer": "Your resume (beside a job's application)"}
# An element that a hand-made target below already points at (the same control): listed once, by
# the hand-made id, so the prompt never offers two names for one button.
SAME_AS = {"homePrompt": "home_paste", "homeGo": "home_start", "jfVisaSummary": "jobs_sponsorship",
           "jfSearch": "jobs_search", "prepStart": "interview_start",
           "menuUpgrade": "settings_plan",
           "setSetupOpen": "settings_autofill", "bbFillHere": "browser_autofill"}
# Controls that do the same job from different places (the same PDF): the pointer goes on the one
# the person reaches in the fewest presses from the page open (orb/help.py fewest_clicks).
SAME_JOB = [["resumes_download", "rwDownload", "pkgDownload"]]
# A control that shows only after one of several presses (each card's Start opens the setup page with
# Start interview): when the answer names one of them, the pointer goes on that one (orb/help.py).
OPENED_BY = {"interview_start": ["prepFullMock", "tileRound1", "tileRound2"]}
# One line for the prompt on a control whose own words do not say what it does (its other names
# quoted, so a step that uses them finds it).
WHAT = {
    "prepFullMock": 'a card on Interview prep: its Start begins the full mock (Round 1, then Round 2)',
    "tileRound1": 'the "Round 1 only" card on Interview prep: its Start begins a recorded interview',
    "tileRound2": 'the "Round 2 only" card on Interview prep: its Start begins a live interview',
    "rwDownload": "the same PDF as resumes_download, which is fewer clicks from any other page",
    "pkgDownload": "the same PDF as resumes_download, which is fewer clicks from any other page",
}
# Controls the app draws while it runs, found by maud_point.js TARGETS (the same ids). page: as the
# rest; key/en: the pointer's words; what: one line for the prompt.
CURATED = [
    {"id": "home_paste", "page": "dashboard", "key": "orb.tour.ptr.paste", "en": "Paste a job description or a link", "what": "Home's box for a job description or a link"},
    {"id": "home_start", "page": "dashboard", "key": "home.start", "en": "Start tailoring", "what": '"Start tailoring" under Home\'s box'},
    {"id": "jobs_sponsorship", "page": "jobs", "key": "orb.ptr.sponsor", "en": "Sponsorship filter", "what": "the Sponsorship filter on Jobs"},
    {"id": "jobs_search", "page": "jobs", "key": "orb.ptr.search", "en": "Search job title or company", "what": "the search bar on Jobs (job title or company)"},
    {"id": "jobs_tailor", "page": "jobs", "key": "orb.ptr.tailor", "en": "Tailor & apply", "what": '"Tailor & apply" (or "Open resume") on the job open on Jobs'},
    {"id": "jobs_first", "page": "jobs", "key": "orb.ptr.pickJob", "en": "Click a job", "what": "the first job in the Jobs list, to open it"},
    {"id": "resumes_new", "page": "cvs", "key": "orb.ptr.template", "en": "Start from a template", "what": "the templates on Resumes, to start a new resume"},
    {"id": "resumes_download", "page": "cvs", "key": "cvs.download", "en": "Download", "what": '"Download" on the first resume in the list on Resumes'},
    {"id": "resumes_open", "page": "cvs", "key": "orb.ptr.openResume", "en": "Open a resume", "what": "the first resume on Resumes, to open it on its own page"},
    {"id": "tracker_add", "page": "tracker", "key": "tracker.emptyAdd", "en": "Add a job by hand", "what": '"Add a job by hand" on an empty Tracker (it opens Home\'s box)'},
    {"id": "tracker_card", "page": "tracker", "key": "orb.ptr.pickCard", "en": "Click a job's card", "what": "the first card on the Tracker, to open its side panel"},
    {"id": "tracker_status", "page": "tracker", "key": "tracker.statusCol", "en": "Status", "via": "tracker_card", "what": "the Status list in a card's side panel (moves the job)"},
    {"id": "tracker_draft", "page": "tracker", "key": "tracker.emailDraft", "en": "Draft an email", "via": "tracker_card", "what": '"Draft an email" in a card\'s side panel'},
    {"id": "tracker_remove", "page": "tracker", "key": "tracker.removeFromTracker", "en": "Remove from tracker", "via": "tracker_card", "what": '"Remove from tracker" in a card\'s side panel'},
    {"id": "interview_choice", "page": "prep", "key": "orb.ptr.prepChoice", "en": "Recorded or live", "what": "the choice of a recorded or a live interview on Interview prep"},
    {"id": "interview_start", "page": "prep", "key": "prep.startInterview", "en": "Start interview", "what": '"Start interview", the last press on the setup page that a card\'s Start opens (not on the cards; for one interview, point at its card)'},
    {"id": "projects_ideas", "page": "projects", "key": "projects.ideasPageTitle", "en": "Project ideas", "what": "the project ideas on Projects"},
    {"id": "projects_github", "page": "projects", "key": "projects.ghConnect", "en": "Connect GitHub", "what": '"Connect GitHub" on Projects'},
    {"id": "settings_plan", "page": "menu", "key": "acct.upgradePlan", "en": "Upgrade plan", "what": '"Upgrade plan" ("Manage plan" on a plan) in the account menu'},
    {"id": "settings_autofill", "page": "settings:applying", "key": "setup.title", "en": "Apply setup", "what": '"Apply setup" in Settings, Applying (the answers Autofill uses)'},
    {"id": "settings_signout", "page": "settings:applying", "key": "set.signoutTitle", "en": "Sign out of all job sites", "what": '"Sign out of all job sites" in Settings, Applying'},
    {"id": "browser_autofill", "page": "", "key": "bb.fillHere", "en": "Autofill this page", "what": '"Autofill this page" over a job\'s application in the app\'s browser (only when SCREEN shows it)'},
]
# Data attributes that never name a control (words, looks, tour marks).
_NOT_ANCHOR = re.compile(r"^data-(i18n|rail|base|pass-tag|ph|tip|tour|base-|state|count|on|off)")
_SETTINGS_PANE = re.compile(r"\bset-pane\b")
_INTERACTIVE_ROLES = {"tab", "menuitem", "menuitemradio", "menuitemcheckbox", "button", "switch", "link"}
_INPUT_KIND = {"search": "box", "text": "box", "email": "box", "password": "box", "number": "box", "url": "box",
               "checkbox": "tick box", "radio": "choice", "file": "file picker", "tel": "box"}
PAGE_TITLES = {"dashboard": "Home", "cvs": "Resumes", "jobs": "Jobs", "tracker": "Tracker", "projects": "Projects",
               "prep": "Interview prep", "profile": "My profile", "builder": "The resume chat",
               "resume": "A resume's own page", "package": "A resume's page (older layout)",
               "templates": "More templates", "setup": "Apply setup"}
SETTINGS_PANES = {"general": "Appearance", "lock": "App lock", "connections": "Connections",
                  "applying": "Applying", "data": "Data & privacy", "ai": "AI key"}


def _strip_agent_blocks(src: str) -> str:
    """The template without what only the apply agent's edition renders ({% if apply_agent %} ... {% else %})."""
    def keep(m):
        body = m.group(1)
        parts = re.split(r"\{%\s*else\s*%\}", body, maxsplit=1)
        return parts[1] if len(parts) == 2 else ""
    return re.sub(r"\{%\s*if\s+apply_agent\s*%\}(.*?)\{%\s*endif\s*%\}", keep, src, flags=re.S)


class _Controls(HTMLParser):
    """Every interactive element in index.html, with its ancestors, its words and its leaf lines."""
    VOID = _Page.VOID

    def __init__(self, en: dict):
        super().__init__(convert_charrefs=True)
        self.en = en
        self.stack: list[dict] = []
        self.found: list[dict] = []

    @staticmethod
    def _interactive(tag: str, a: dict) -> bool:
        if tag == "input":
            return (a.get("type") or "text") != "hidden"
        if tag in ("button", "select", "textarea", "summary"):
            return True
        if tag == "a":
            return "href" in a or "id" in a
        return (a.get("role") or "") in _INTERACTIVE_ROLES

    def handle_starttag(self, tag, attrs):
        a = {k: (v if v is not None else "") for k, v in attrs}
        frame = {"tag": tag, "a": a, "cls": (a.get("class") or "").split(), "text": [], "rec": None,
                 "kids": 0, "skip": tag in ("svg", "script", "style", "template")}
        if self.stack:
            self.stack[-1]["kids"] += 1
            if self.stack[-1]["skip"]:
                frame["skip"] = True
        if self._interactive(tag, a) and not any(f["skip"] for f in self.stack):
            rec = {"tag": tag, "a": a, "anc": [(f["tag"], f["a"]) for f in self.stack], "text": [], "leaves": [],
                   "ctx": self._ctx()}
            self.found.append(rec)
            frame["rec"] = rec
            lab = next((f for f in reversed(self.stack) if f["tag"] == "label"), None)
            if lab is not None and tag in ("input", "select", "textarea"):
                lab.setdefault("inputs", []).append(rec)
        # an i18n key: its English string stands for the markup's own words
        key = a.get("data-i18n")
        if key and isinstance(self.en.get(key), str) and not frame["skip"]:
            frame["i18n"] = self.en[key]
        if tag in self.VOID:
            self._close(frame)
            return
        self.stack.append(frame)

    def _ctx(self) -> str:
        """The name of the row or card the control sits in ("Your answers" for its Open)."""
        for f in reversed(self.stack):
            if f.get("name"):
                return f["name"]
        return ""

    def handle_data(self, data):
        if not self.stack or self.stack[-1]["skip"]:
            return
        if any(f.get("i18n") for f in self.stack):
            return                                   # the key's words are added at its end
        for f in self.stack:
            f["text"].append(data)
            if f["rec"]:
                f["rec"]["text"].append(data)

    def _close(self, frame):
        words = frame.get("i18n")
        own = " ".join("".join(frame["text"]).split()) if words is None else " ".join(words.split())
        hidden = "hidden" in frame["a"] or frame["a"].get("aria-hidden") == "true"
        if words is not None and not frame["skip"]:
            for f in self.stack:
                if f is not frame:
                    f["text"].append(" " + words + " ")
                if f["rec"] and f is not frame:
                    f["rec"]["text"].append(" " + words + " ")
            if frame["rec"]:
                frame["rec"]["text"].append(" " + words + " ")
        if frame["tag"] == "label" and frame.get("inputs"):
            words_in = re.sub(r"\s+", " ", "".join(frame["text"])).strip()
            for r in frame["inputs"]:
                # a select's options are not its name: the label's own line (a .jf-field-l) or its words
                r["wrap"] = _plain(frame.get("first_line") or words_in) if r["tag"] == "select" else _plain(words_in)
        if own and not frame["kids"] and frame["tag"] == "span":
            lab = next((f for f in reversed(self.stack) if f["tag"] == "label"), None)
            if lab is not None:
                lab.setdefault("first_line", own)
        # a leaf line inside a control (a tile's title)
        if own and not frame["kids"] and not hidden and not frame["skip"]:
            for f in self.stack:
                if f["rec"] and f is not frame:
                    f["rec"]["leaves"].append(own)
        # a row's name: the first words of its .set-row-n / .conn-name, for the controls after it
        if own and {"set-row-n", "conn-name"} & set(frame["cls"]):
            for f in reversed(self.stack):
                if {"set-row", "conn-row"} & set(f["cls"]):
                    f.setdefault("name", " ".join(frame["text"]).split("  ")[0].strip() if words is None else own)
                    break

    def handle_endtag(self, tag):
        if not self.stack:
            return
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i]["tag"] == tag:
                while len(self.stack) > i:
                    f = self.stack.pop()
                    self._close(f)
                return


def _fits(t: str) -> bool:
    """A label as maud_screen.js keeps one: up to 60 characters and 8 words, with letters."""
    return bool(t) and len(t) <= 60 and len(t.split()) <= 8 and bool(re.search(r"[A-Za-zÀ-ɏ]", t))


def _short(t: str) -> str:
    """A long label (a box's sentence-long placeholder, a switch's whole question) cut to what fits:
    its first clause, else its first 12 words."""
    t = _plain(t)
    if not t or _fits(t):
        return t
    head = re.split(r"[,.;:(]", t, maxsplit=1)[0].strip()
    if _fits(head) and len(head.split()) >= 2:
        return head
    words = t.split()
    return " ".join(words[:12]) if len(words) > 8 and len(" ".join(words[:12])) <= 90 else ""


def _label_of(rec: dict, en: dict, labels_for: dict) -> tuple[str, str]:
    """(the label the person sees, its en.json key or ""), as maud_screen.js labelOf reads it."""
    a = rec["a"]
    key = a.get("data-i18n") or ""
    aria_key, ph_key, title_key = a.get("data-i18n-aria"), a.get("data-i18n-ph"), a.get("data-i18n-title")
    aria = _plain(en.get(aria_key) if isinstance(en.get(aria_key or ""), str) else a.get("aria-label") or "")
    title = _plain(en.get(title_key) if isinstance(en.get(title_key or ""), str) else a.get("title") or "")
    own = _plain(" ".join("".join(rec["text"]).split()))
    if rec["tag"] in ("input", "select", "textarea"):
        ph = _plain(en.get(ph_key) if isinstance(en.get(ph_key or ""), str) else a.get("placeholder") or "")
        lab = labels_for.get(a.get("id") or "") or rec.get("wrap") or ""
        for t, k in ((aria, aria_key), (lab, ""), (ph, ph_key), (title, title_key)):
            if t and _fits(t):
                return t, k or ""
        for t, k in ((aria, aria_key), (lab, ""), (ph, ph_key)):
            if _short(t):
                return _short(t), ""
        return "", ""
    if key and _fits(own):
        return own, key
    t = own or aria or title
    if own and aria and len(own) <= 2:
        t = aria
        key = aria_key or ""
    elif own:
        key = key if own == _plain(en.get(key, "")) else ""
    else:
        key = aria_key if aria else title_key or ""
    if _fits(t):
        return t, key or ""
    if aria and _fits(aria):
        return aria, aria_key or ""
    if title and _fits(title):
        return title, title_key or ""
    best = ""
    for w in rec["leaves"]:
        w = _plain(w)
        if _fits(w) and not re.search(r"[.!?:]$", w) and len(w.split()) > len(best.split()):
            best = w
    k = next((kk for kk, vv in en.items() if isinstance(vv, str) and _plain(vv) == best), "") if best else ""
    return best, k


def _where(rec: dict) -> dict:
    """{page, pane, popup, container, details}: where the control sits, from its ancestors."""
    out = {"page": "", "pane": "", "popup": "", "via": "", "summary": False, "excluded": ""}
    anc = rec["anc"] + [(rec["tag"], rec["a"])]
    for tag, a in anc:
        cls = (a.get("class") or "").split()
        aid = a.get("id") or ""
        for sel, why in EXCLUDE_SCOPES.items():
            if (sel.startswith("#") and aid == sel[1:]) or (sel.startswith(".") and sel[1:] in cls) or \
               (sel.startswith("[") and sel[1:-1] in a):
                out["excluded"] = why
        if tag == "section" and "view" in cls and aid.startswith("view-"):
            out["page"] = aid[5:]
        if tag == "aside" and "sidebar" in cls:
            out["page"] = "rail"
        if aid == "acctMenu":
            out["page"] = "menu"
        if aid == "setModal":
            out["page"] = "settings"
        if _SETTINGS_PANE.search(a.get("class") or "") and a.get("data-pane"):
            out["pane"] = a["data-pane"]
        if aid in POPUP_NAMES or (a.get("role") in ("dialog", "menu") and aid and aid not in ("acctMenu", "setModal")):
            if not out["page"] or out["page"] in ("",):
                out["popup"] = aid
        if aid in CONTAINER_VIA:
            out["via"] = CONTAINER_VIA[aid]
    # inside a <details> (a menu like Filters): its <summary> opens it
    for i, (tag, a) in enumerate(rec["anc"]):
        if tag == "details" and rec["tag"] != "summary":
            out["details"] = a.get("id") or ""
    if rec["tag"] == "summary":
        out["summary"] = True
    return out


def _anchor(rec: dict, counts: dict) -> tuple[str, str]:
    """(stable id, CSS selector) or ("", ""): the element id, data-maud, or a data-* value unique in the page."""
    a = rec["a"]
    if a.get("id"):
        return a["id"], f"#{a['id']}"
    if a.get("data-maud"):
        return a["data-maud"], f'[data-maud="{a["data-maud"]}"]'
    for k, v in a.items():
        if not k.startswith("data-") or _NOT_ANCHOR.match(k) or not v or "{" in v:
            continue
        if counts.get((k, v), 0) == 1:
            return f"{k[5:]}-{v}".replace("_", "-"), f'[{k}="{v}"]'
    return "", ""


def _kind(rec: dict) -> str:
    tag, a = rec["tag"], rec["a"]
    role = a.get("role") or ""
    if tag == "input":
        if (a.get("type") or "") == "checkbox" and any("sw" in (x.get("class") or "").split() for _, x in rec["anc"][-2:]):
            return "switch"
        return _INPUT_KIND.get((a.get("type") or "text").lower(), "box")
    if tag == "textarea":
        return "box"
    if tag == "select":
        return "list"
    if tag == "summary":
        return "menu"
    if role == "tab":
        return "tab"
    if role.startswith("menuitem"):
        return "menu item"
    if tag == "a":
        return "link"
    return "button"


def controls(src: str | None = None) -> tuple[list[dict], list[dict]]:
    """(every control Maud can point at, every interactive element left out with its reason).
    Raises Missing when a control has no id or no words and is not excluded."""
    en = json.loads(EN.read_text(encoding="utf-8"))
    html_src = _strip_agent_blocks(src if src is not None else INDEX.read_text(encoding="utf-8"))
    p = _Controls(en)
    p.feed(html_src)
    pg = _Page(en)
    pg.feed(html_src)
    nav = pg.nav
    counts: dict = {}
    for rec in p.found:
        for k, v in rec["a"].items():
            if k.startswith("data-") and v:
                counts[(k, v)] = counts.get((k, v), 0) + 1
    # every data-* value on ANY element counts, not only controls (a value shared with a card is not unique)
    for m in re.finditer(r'\b(data-[a-z0-9-]+)="([^"]*)"', html_src):
        counts[(m.group(1), m.group(2))] = max(counts.get((m.group(1), m.group(2)), 0),
                                               len(re.findall(re.escape(m.group(0)), html_src)))
    labels_for = {}
    for m in re.finditer(r'<label\b[^>]*\bfor="([^"]+)"[^>]*>(.*?)</label>', html_src, re.S):
        labels_for[m.group(1)] = _plain(re.sub(r"<[^>]+>", " ", m.group(2)))
    out, left, seen, problems = [], [], set(), []
    summaries = {}
    for rec in p.found:
        w = _where(rec)
        rid, sel = _anchor(rec, counts)
        if w["excluded"]:
            left.append({"id": rid, "tag": rec["tag"], "why": w["excluded"]})
            continue
        if rid in EXCLUDE:
            left.append({"id": rid, "tag": rec["tag"], "why": EXCLUDE[rid]})
            continue
        if rec["tag"] == "input" and (rec["a"].get("type") or "") == "file" and "hidden" in rec["a"] and not rec.get("wrap"):
            left.append({"id": rid, "tag": "input", "why": "a hidden file picker that its own button opens"})
            continue
        label, key = _label_of(rec, en, labels_for)
        if rid in LABEL_KEYS:
            key = LABEL_KEYS[rid]
            if not isinstance(en.get(key), str):
                raise Missing(f"en.json has no key {key!r} (LABEL_KEYS {rid})")
            label = _plain(en[key])
        if not rid or not label:
            what = f'<{rec["tag"]} id="{rid}" class="{rec["a"].get("class", "")}">'
            problems.append(f"a control with no {'id' if not rid else 'label'} ({what}) on "
                            f"{w['page'] or w['popup'] or 'the page'}")
            continue
        if rid in seen:
            raise Missing(f"two controls share the id {rid!r}")
        seen.add(rid)
        page = w["page"]
        if page == "settings":
            page = "settings:" + w["pane"] if w["pane"] else "settings"
        elif w["popup"] and page not in ("menu",):
            page = "popup:" + w["popup"]
        via = w["via"]
        if not via and w.get("details") and w["details"] in summaries:
            via = summaries[w["details"]]
        if not via and page in VIEW_VIA:
            via = VIEW_VIA[page]
        if rec["tag"] == "summary":
            det = next((a.get("id") for t, a in reversed(rec["anc"]) if t == "details"), "")
            if det:
                summaries[det] = rid
        if page == "rail" and rec["a"].get("data-nav") in nav:
            n = nav[rec["a"]["data-nav"]]
            label = n["rail"] or n["label"]
            key = next((k for k, v in en.items() if isinstance(v, str) and _plain(v) == label), "")
        e = {"id": rid, "sel": sel, "label": label, "key": key, "page": page, "kind": _kind(rec)}
        if via and via != rid:
            e["via"] = via
        if rec["ctx"] and rec["ctx"] != label:
            e["row"] = rec["ctx"]
        if rec["tag"] == "input" and (rec["a"].get("type") or "") in ("checkbox", "radio", "file"):
            e["box"] = "label"                       # the pointer goes on its label (the box itself is tiny or hidden)
        out.append(e)
    if problems:
        raise Missing("; ".join(problems) + ". Give each an id or data-maud=\"...\" and words (LABEL_KEYS for words "
                      "the app fills in), or list it in EXCLUDE with the reason")
    for c in CURATED:
        if c["id"] in seen:
            raise Missing(f"the curated id {c['id']!r} is also an element id")
        if not isinstance(en.get(c["key"]), str):
            raise Missing(f"en.json has no key {c['key']!r} (CURATED {c['id']})")
        e = {"id": c["id"], "sel": "", "label": c["en"], "key": c["key"], "page": c["page"], "kind": "curated",
             "what": c["what"]}
        if c.get("via"):
            e["via"] = c["via"]
        out.append(e)
    for e in out:
        if e.get("via") in SAME_AS:
            e["via"] = SAME_AS[e["via"]]
    by_id = {e["id"]: e for e in out}
    for cid, what in WHAT.items():
        if cid not in by_id:
            raise Missing(f"WHAT {cid!r}: no such control any more")
        by_id[cid]["what"] = what
    for group in SAME_JOB:
        for cid in group:
            if cid not in by_id:
                raise Missing(f"SAME_JOB {cid!r}: no such control any more")
            by_id[cid]["same"] = [x for x in group if x != cid]
    for cid, openers in OPENED_BY.items():
        for x in [cid, *openers]:
            if x not in by_id:
                raise Missing(f"OPENED_BY {x!r}: no such control any more")
        by_id[cid]["opened_by"] = list(openers)
    for sid, cid in SAME_AS.items():
        if sid not in seen:
            raise Missing(f"SAME_AS {sid!r}: no such control any more")
        left.append({"id": sid, "tag": "", "why": f"the same control as {cid}"})
    out = [e for e in out if e["id"] not in SAME_AS]
    ids = {e["id"] for e in out}
    for e in out:
        if e.get("via") and e["via"] not in ids:
            raise Missing(f"{e['id']}: what opens it ({e['via']!r}) is not a control")
    return out, left


def _group_name(page: str) -> str:
    if page == "rail":
        return "Left bar"
    if page == "menu":
        return "Account menu (your name or picture at the bottom of the left bar)"
    if page.startswith("settings"):
        pane = page.split(":", 1)[1] if ":" in page else ""
        return "Settings" + (f" > {SETTINGS_PANES.get(pane, pane)}" if pane else "") + " (account menu > Settings)"
    if page.startswith("popup:"):
        pid = page.split(":", 1)[1]
        return f"{POPUP_NAMES.get(pid, pid)} pop-up"
    if page == "":
        return "On every page"
    return PAGE_TITLES.get(page, page)


def render_controls_md(items: list[dict]) -> str:
    """The compact list for the prompt: per place, id="label" (kind, row, what opens it)."""
    groups: dict[str, list[str]] = {}
    order: list[str] = []
    for e in items:
        g = _group_name(e["page"])
        if g not in groups:
            groups[g] = []
            order.append(g)
        if e["kind"] == "curated":
            groups[g].append(f"{e['id']}: {e['what']}")
            continue
        bits = []
        if e["kind"] != "button":
            bits.append(e["kind"])
        if e.get("row"):
            bits.append(f'in the "{e["row"]}" row')
        if e.get("via"):
            bits.append(f"after {e['via']}")
        groups[g].append(f'{e["id"]}="{e["label"]}"' + (f" ({', '.join(bits)})" if bits else "")
                         + (f": {e['what']}" if e.get("what") else ""))
    out = ["CONTROLS MAUD CAN POINT AT (id=\"label\" as the app shows it; marked after X: it shows once X is pressed)"]
    for g in order:
        out.append(f"[{g}] " + "; ".join(groups[g]) + ".")
    return "\n".join(out)


def render_controls_json(items: list[dict]) -> str:
    return json.dumps({"_generated": "scripts/build_app_map.py; do not edit", "controls": items},
                      ensure_ascii=False, indent=1) + "\n"


def render_controls_js(items: list[dict]) -> str:
    slim = {e["id"]: {k: e[k] for k in ("sel", "page", "via", "key", "label", "box", "kind") if e.get(k)}
            for e in items}
    return ("/* GENERATED by scripts/build_app_map.py from ui/templates/index.html: every control Maud can point\n"
            " * at, by its stable id (ui/static/maud_point.js). Do not edit; run python3 scripts/build_app_map.py. */\n"
            "(function (root) {\n  \"use strict\";\n  const CONTROLS = "
            + json.dumps(slim, ensure_ascii=False, separators=(",", ":"))
            + ";\n  if (typeof module !== \"undefined\" && module.exports) module.exports = CONTROLS;\n"
            "  if (root) root.MaudControls = CONTROLS;\n})(typeof window !== \"undefined\" ? window : null);\n")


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
    out.append(render_controls_md(controls()[0]))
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
    items = controls()[0]
    OUT.write_text(text, encoding="utf-8")
    CONTROLS_JSON.write_text(render_controls_json(items), encoding="utf-8")
    CONTROLS_JS.write_text(render_controls_js(items), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)} ({len(text):,} characters), {CONTROLS_JSON.relative_to(ROOT)} and "
          f"{CONTROLS_JS.relative_to(ROOT)} ({len(items)} controls)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
