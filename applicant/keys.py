"""The key registry of the applicant brain (docs/applicant-brain.md, section 5.2).

A list in code, not a table. Each key says what kind of value it holds, how sensitive it is
(``normal``, ``legal`` or ``eeo``), whether a person has one value or several, the allowed
choices, how long a value stays fresh, how it is asked, and the older names it maps from.

Sensitivity is decided HERE, never by a caller: ``applicant/store.py`` sets the column from
``sensitivity()`` and ignores anything a caller passes. Canonical keys reuse the answer
library's names (``@salary``, ``@gender``), so a library row and a brain fact share one key.
"""
from __future__ import annotations

from dataclasses import dataclass, field

NORMAL, LEGAL, EEO = "normal", "legal", "eeo"
SENSITIVITIES = (NORMAL, LEGAL, EEO)

# Where a fact came from (docs section 5.1). ``you`` and ``drafted`` are the answer library's
# own two sources, kept as they are.
SOURCES = ("you", "card", "onboarding", "ask_bar", "extension",
           "resume", "chat", "drafted", "derived", "migration", "github",
           # a project the AI built that the person learned and defended (passed its quiz)
           "built")
# A self-identification value only ever comes from the person's own direct choice (section 9).
EEO_REFUSED_SOURCES = frozenset({"chat", "resume", "drafted", "derived", "model"})
# A legal value proposed by these waits as needs_check (unconfirmed_legal) and never fills a form.
LEGAL_PROPOSAL_SOURCES = frozenset({"resume", "chat"})

# Confidence by source (section 5.1): said or chosen by the person 1.0, read from their resume
# 0.9, drafted from the profile 0.8, extracted from chat 0.7.
# A project read from the person's own GitHub repository (added with their click) is 0.9, like
# their resume: real, but not yet seen and kept on the profile page.
CONFIDENCE = {"resume": 0.9, "github": 0.9, "drafted": 0.8, "chat": 0.7}
# Sources whose facts the person has not seen and kept yet (``confirmed = 0``).
UNCONFIRMED_SOURCES = frozenset({"drafted", "resume", "chat", "derived", "github"})


def confidence_for(source: str) -> float:
    return CONFIDENCE.get(str(source or ""), 1.0)


@dataclass(frozen=True)
class Key:
    name: str
    type: str = "text"            # text, money, date, yes_no, choice, country, country_list, json
    sensitivity: str = NORMAL
    multi: bool = False           # several active values at once (citizenships, skills)
    choices: tuple = ()
    reconfirm_days: int = 0       # 0: never goes stale on its own
    ask: str = ""                 # how the question is put to the person
    legacy: tuple = field(default_factory=tuple)   # older names it maps from ("app_prefs.json:desired_salary")


def _k(name, type="text", sensitivity=NORMAL, *, multi=False, choices=(), reconfirm_days=0, ask="", legacy=()):
    return Key(name, type, sensitivity, multi, tuple(choices), reconfirm_days, ask, tuple(legacy))


_YES_NO = ("Yes", "No")

REGISTRY: dict[str, Key] = {k.name: k for k in (
    # ---- contact
    _k("name", ask="Your full name"),
    _k("email", ask="Your email address"),
    _k("phone", ask="Your phone number"),
    # The whole address line as the profile holds it; its parts are filled from Phase 3.
    _k("address", ask="Your address"),
    _k("location", ask="Where you live (city, state)"),
    _k("address.street"), _k("address.city"), _k("address.state"), _k("address.postal_code"),
    _k("address.country", "country"),
    _k("@linkedin", ask="Your LinkedIn profile"),
    _k("@portfolio", ask="Your website or portfolio"),
    _k("github", ask="Your GitHub profile"),
    _k("@preferred_name", ask="Your preferred name"),
    # ---- work and legal
    _k("workauth", "json", LEGAL, ask="Your work authorization", legacy=("app_prefs.json:work_auth",)),
    _k("@citizenship", "country", LEGAL, multi=True, ask="Country of citizenship"),
    # (2026-11-20) The sign-up question's "Not sure" (autoapply/workauth.py): it only sets which
    # jobs the board shows first and never fills a form, so it is not a legal answer and has no ask.
    _k("signup_sponsor", "choice", choices=("unsure",),
       legacy=("app_prefs.json:work_auth.signup_sponsor",)),
    # The answer library keeps a second citizenship under its own key; it folds into the
    # multi-valued @citizenship in Phase 3.
    _k("@citizenship2", "country", LEGAL, ask="Second country of citizenship"),
    _k("citizenship.complete", "yes_no", LEGAL, choices=_YES_NO),
    _k("permanent_resident", "yes_no", LEGAL, choices=_YES_NO),
    _k("@over_18", "yes_no", LEGAL, choices=_YES_NO, ask="Are you at least 18 years of age?",
       legacy=("app_prefs.json:over_18",)),
    _k("@previously_worked", "yes_no", LEGAL, ask="Have you worked for this company before?"),
    # (2026-11-17) A non-compete, non-solicitation or confidentiality covenant with an employer:
    # a fact asked once ever, then reused on every wording that asks it.
    _k("@restrictive_covenants", "yes_no", LEGAL, choices=_YES_NO,
       ask="Do you have a non-compete or other restrictive covenant with a current or past employer?"),
    # (2026-11-19, Auto's checklist) A conviction or pending charge, and a dismissal or forced
    # resignation: facts asked once in Apply setup, so Auto never has to guess them.
    _k("@criminal_record", "yes_no", LEGAL, choices=_YES_NO,
       ask="Have you ever been convicted of a crime, or do you have a pending charge?"),
    _k("@excluded_programs", "yes_no", LEGAL, choices=_YES_NO,
       ask="Have you ever been excluded, suspended or sanctioned from a health care or government program?"),
    _k("@dismissed", "yes_no", LEGAL, choices=_YES_NO,
       ask="Have you ever been dismissed or asked to resign from a job?"),
    # (2026-11-17, Apply setup) "No", or "Yes, Secret": a clearance the person holds.
    _k("@security_clearance", sensitivity=LEGAL, ask="Do you have an active security clearance?"),
    _k("@drivers_license", "yes_no", choices=_YES_NO, ask="Do you have a valid driver's license?"),
    _k("@gpa", ask="What is your GPA?"),
    # A degree "in X, Y or a related field": the person's own standing call, saved only when set.
    _k("@related_degree", "yes_no", choices=_YES_NO, ask="Do you have a degree in a related field?"),
    # ---- preferences
    _k("@salary", "money", reconfirm_days=183, ask="Desired annual salary",
       legacy=("app_prefs.json:desired_salary",)),
    _k("@start_date", "date", ask="When can you start?", legacy=("app_prefs.json:earliest_start",)),
    _k("@notice_period", ask="Your notice period"),
    _k("relocate", "yes_no", choices=_YES_NO, ask="Are you willing to relocate?",
       legacy=("app_prefs.json:willing_to_relocate", "app_prefs.json:work_auth.relocate")),
    _k("remote", "yes_no", choices=_YES_NO),
    # (2026-11-26, the owner) Remote, hybrid or in the office: asked once on a form, kept in Memory
    # (Edit / Forget), reused on later forms by meaning (autoapply/answers.py "work_location").
    _k("@work_location", ask="Where do you want to work: remote, hybrid or in the office?"),
    _k("@heard_about", ask="How did you hear about us?", legacy=("app_prefs.json:hear_about_us",)),
    _k("@years_experience", ask="How many years of experience do you have?",
       legacy=("app_prefs.json:years_experience",)),
    # Terms a site requires to apply (a privacy notice, an E-Verify acknowledgement): "always"
    # (the default, never stored) accepts them for every application, "ask" (stored only when the
    # person turns it off) asks per site.
    _k("accept_required_terms", "choice", choices=("ask", "always"),
       ask="Accept the terms a site requires to apply?", legacy=("app_prefs.json:accept_required_terms",)),
    # Marketing texts, emails and job alerts a form offers (autoapply/consents.py): declined unless
    # this says Yes. Never set from an answer to one form's question.
    _k("@marketing_optin", "yes_no", choices=_YES_NO, ask="May job sites send you marketing texts and emails?"),
    # A REQUIRED consent whose only choice is yes (autoapply/consents.py): asked unless this says Yes.
    _k("@forced_consent", "yes_no", choices=_YES_NO, ask="Accept a required consent whose only choice is yes?"),
    # (2026-11-17) Relatives employed by a company the person applies to (autoapply/commonsense.py):
    # No answers No on every form; Yes asks each time. Never set from one form's answer.
    _k("@relatives_at_employer", "yes_no", LEGAL, choices=_YES_NO,
       ask="Do any of your relatives work at companies you apply to?"),
    # (2026-11-18) Aliases, a maiden or former name (autoapply/commonsense.py): "None" when there
    # are none. Asked once in Apply setup; never guessed.
    _k("@other_names", ask="What other names have you used?"),
    # (2026-12-17, the first-run onboarding's quick answers) A relative who is a public official, and
    # being a military spouse: asked once. A relative's No answers No on every form; "Ask me on
    # each form" saves nothing. Never set from one form's answer.
    _k("@gov_official_relative", "yes_no", LEGAL, choices=_YES_NO, ask="Is a relative of yours a public official?"),
    _k("@military_spouse", "yes_no", LEGAL, choices=_YES_NO, ask="Are you a military spouse?"),
    # What the person is paid now: filled only when a form asks it.
    _k("@current_salary", "money", ask="What is your current annual salary?"),
    _k("@current_bonus", "money", ask="What is your current annual bonus?"),
    _k("@current_equity", ask="What is your current equity?"),
    # ---- voluntary self-identification (EEO)
    _k("@gender", "choice", EEO, ask="Gender"),
    _k("@sex", "choice", EEO, ask="Sex"),
    _k("@pronouns", "choice", EEO, ask="Pronouns"),
    _k("@hispanic_latino", "choice", EEO, ask="Are you Hispanic or Latino?"),
    _k("@race", "choice", EEO, ask="Race"),
    _k("@ethnicity", "choice", EEO, ask="Ethnicity"),
    _k("@veteran", "choice", EEO, ask="Veteran status"),
    _k("@disability", "choice", EEO, ask="Disability status"),
    # asked by a few forms only (Greenhouse); saved on the memory page's Self-identification card
    _k("@transgender", "choice", EEO, ask="Transgender"),
    _k("@sexual_orientation", "choice", EEO, ask="Sexual orientation"),
    _k("@first_gen", "choice", EEO, ask="First-generation professional"),
    _k("@eeo_decline", "yes_no", EEO, legacy=("app_prefs.json:eeo_decline",)),
    # ---- career (open facts; subject = item id)
    _k("role", "json", multi=True), _k("school", "json", multi=True), _k("project", "json", multi=True),
    _k("skill", multi=True), _k("certification", multi=True), _k("language", multi=True),
    # ---- chat notes from memory_facts (subject = the key distill_memory gave)
    _k("preference", multi=True), _k("constraint", multi=True), _k("fact", multi=True),
)}

# Open facts: one row per item, the item id in ``subject``.
ITEM_KEYS = frozenset({"role", "school", "project", "skill", "certification", "language"})
QUESTION_PREFIX = "q:"


def get(key: str) -> Key | None:
    return REGISTRY.get(str(key or ""))


def is_multi(key: str) -> bool:
    k = get(key)
    return bool(k and k.multi)


def sensitivity(key: str, question: str = "") -> str:
    """How sensitive a key's value is. Fixed here for every registered key. A one-question key
    (``q:<wording>``) or an unregistered key is normal, unless its wording classifies as a
    self-identification question (EEO) or a work-authorization one (legal)."""
    k = get(key)
    if k is not None:
        return k.sensitivity
    words = str(question or "")
    if not words and str(key or "").startswith(QUESTION_PREFIX):
        words = str(key)[len(QUESTION_PREFIX):]
    if words:
        from autoapply import asks, workauth
        if asks.is_eeo(words):
            return EEO
        if workauth.classify(words):
            return LEGAL
    return NORMAL


def fact_key(library_key: str) -> str:
    """The brain key of an answer-library row: a canonical key as it is (``@salary``), a
    wording key under ``q:`` (``q:annual requirement salary``)."""
    k = str(library_key or "")
    return k if k.startswith("@") else QUESTION_PREFIX + k


def library_key(fact_key_: str) -> str:
    """The answer-library key of a brain fact key (the inverse of fact_key)."""
    k = str(fact_key_ or "")
    return k[len(QUESTION_PREFIX):] if k.startswith(QUESTION_PREFIX) else k


# Keys the chat distiller gives (snake case, its own words) that name a canonical key.
# (Phase 3) Read by the migration and by applicant/facts.py sync_chat.
CHAT_ALIASES = {
    "salary": "@salary", "desired_salary": "@salary", "expected_salary": "@salary", "target_salary": "@salary",
    "salary_expectation": "@salary", "salary_expectations": "@salary", "salary_requirement": "@salary",
    "compensation": "@salary", "desired_compensation": "@salary",
    "start_date": "@start_date", "earliest_start": "@start_date", "earliest_start_date": "@start_date",
    "availability": "@start_date", "notice_period": "@notice_period",
    "years_experience": "@years_experience", "years_of_experience": "@years_experience",
    "citizenship": "@citizenship", "nationality": "@citizenship",
}


# The flat answers of app_prefs.json and the keys they become (section 11).
PREFS_FIELDS = (("desired_salary", "@salary"), ("earliest_start", "@start_date"),
                ("hear_about_us", "@heard_about"), ("years_experience", "@years_experience"),
                ("over_18", "@over_18"))
