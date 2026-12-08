"""DEV ONLY: the free trial's contract on the local Python broker, so the dev app can be driven
through a trial without the hosted Worker (which owns the real trial, worker/src).

Never in production: the broker turns this on only with its dev billing stubs (no real billing and
not hosted, see ``create_app``'s ``dev_billing``). It is off until a developer switches it on with
``POST /dev/trial``; until then /me/usage answers exactly as before.

What it mirrors (the server contract of 2026-12-08):
  * /me/usage adds ``access`` ("preview" | "trial" | "paid"), ``trial`` {state, ends_at,
    resumes_left, resumes_total} and ``trial_interview_seconds`` (300 while the trial's one live
    interview is unused in an active trial, else 0);
  * /avatar/session/start during an active trial (no plan): the first start succeeds with
    ``trial: true, max_seconds: 300``; a second one is 402 ``trial_interview_used``;
  * /llm/complete for Maud's chat (purpose "orb" or "chat") once the trial's chat is spent: 402
    ``trial_chat_used``;
  * /avatar/session/end for a fake session hands back a short dialogue (an intro and two answers),
    so a faked call is scored like a real one;
  * /avatar/heartbeat during the trial's call counts its seconds and answers {remaining: 300 - used,
    stop: used >= 360, charged: 0, trial: true};
  * a trial call ended with under ``min_seconds`` (60) counted is given back, at most twice
    (camera trouble, an accidental close): /me/usage shows 300 again.
402 bodies are ``{error, reason, tier, access}``.

    curl -X POST 127.0.0.1:<port>/dev/trial -H 'X-Tailor-User: local' \\
         -H 'Content-Type: application/json' -d '{"state": "active"}'
"""

from __future__ import annotations

import time

TRIAL_INTERVIEW_SECONDS = 300
TRIAL_DAYS = 7
TRIAL_RESUMES = 3

# What the fake interviewer and candidate "said" in a faked 5-minute trial call.
DEV_TRANSCRIPT = [
    {"role": "interviewer", "content": "Hi, thanks for joining. This is a 5-minute practice interview. "
                                       "Could you tell me a little about yourself?",
     "seconds_from_start": 0, "duration": 6},
    {"role": "candidate", "content": "I'm a data analyst with three years at a logistics company. I "
                                     "built the SQL models and Tableau dashboards our operations team "
                                     "uses every morning, and I cut the weekly reporting time from two "
                                     "days to four hours by automating the data pulls.",
     "seconds_from_start": 7, "duration": 55},
    {"role": "interviewer", "content": "Tell me about a time a dashboard you built changed a decision.",
     "seconds_from_start": 70, "duration": 5},
    {"role": "candidate", "content": "Our late deliveries were rising, so I built a dashboard that split "
                                     "them by depot and hour. It showed one depot's evening shift caused "
                                     "most of them. The manager moved two drivers to that shift and late "
                                     "deliveries fell by a third within a month.",
     "seconds_from_start": 76, "duration": 70},
    {"role": "interviewer", "content": "That brings us to the end of your trial interview. Thank you for "
                                       "practising with me today. Full 20-minute interviews come with a "
                                       "SponsorJobs plan. Your feedback is ready for you now.",
     "seconds_from_start": 270, "duration": 12},
]


class DevTrial:
    """One trial for the whole dev broker (it serves one developer). ``state`` None is off."""

    def __init__(self) -> None:
        self.state: str | None = None
        self.started = 0.0
        self.interview_used = False
        self.chat_used = False
        self.resumes_left = TRIAL_RESUMES
        self.min_seconds = 60
        self.given_back = 0
        self.session_started = 0.0
        self.session_seconds = 0

    def set(self, body: dict) -> dict:
        state = str(body.get("state") or "")
        if state == "off":
            self.__init__()
            return self.public()
        if state not in ("none", "active", "ended"):
            raise ValueError("state is one of none, active, ended, off")
        if state == "active" and self.state != "active":
            self.started = time.time()
        self.state = state
        for name in ("interview_used", "chat_used"):
            if name in body:
                setattr(self, name, bool(body[name]))
        if isinstance(body.get("min_seconds"), int):
            self.min_seconds = max(0, int(body["min_seconds"]))
        if isinstance(body.get("resumes_left"), int):
            self.resumes_left = max(0, int(body["resumes_left"]))
        return self.public()

    def public(self) -> dict:
        return {"state": self.state, "interview_used": self.interview_used,
                "chat_used": self.chat_used, "resumes_left": self.resumes_left,
                "min_seconds": self.min_seconds, "given_back": self.given_back}

    @property
    def on(self) -> bool:
        return self.state is not None

    def access(self, paid: bool) -> str:
        if paid:
            return "paid"
        return "trial" if self.state == "active" else "preview"

    def usage(self, paid: bool) -> dict:
        """What /me/usage adds while the dev trial is on."""
        if not self.on:
            return {}
        trial = {"state": self.state}
        if self.state in ("active", "ended"):
            trial.update(ends_at=int(self.started + TRIAL_DAYS * 86400),
                         resumes_left=self.resumes_left, resumes_total=TRIAL_RESUMES)
        unused = self.state == "active" and not paid and not self.interview_used
        return {"access": self.access(paid), "trial": trial, "preview_size": 10,
                "trial_interview_seconds": TRIAL_INTERVIEW_SECONDS if unused else 0}

    def refusal(self, reason: str, error: str, tier: str, paid: bool) -> dict:
        return {"error": error, "reason": reason, "tier": tier, "access": self.access(paid)}

    def avatar_start(self, paid: bool, tier: str):
        """None: not a trial start (the plan's rules apply). Else ("start", extra fields) or
        ("refuse", 402 body)."""
        if not self.on or paid or self.state != "active":
            return None
        if self.interview_used:
            return "refuse", self.refusal("trial_interview_used", "Your trial interview is used.",
                                          tier, paid)
        self.interview_used = True
        self.session_started = time.time()
        self.session_seconds = 0
        return "start", {"trial": True, "max_seconds": TRIAL_INTERVIEW_SECONDS,
                         "remaining": TRIAL_INTERVIEW_SECONDS}

    def heartbeat(self, seconds: int) -> dict | None:
        """The trial call's own meter (no plan seconds are spent): None when no trial call runs."""
        if not self.session_started:
            return None
        self.session_seconds += max(0, int(seconds))
        used = self.session_seconds
        return {"remaining": max(0, TRIAL_INTERVIEW_SECONDS - used), "stop": used >= 360,
                "charged": 0, "trial": True}

    def session_end(self) -> None:
        """A trial call with under ``min_seconds`` counted is given back (at most twice)."""
        if self.session_started and self.interview_used and self.given_back < 2 \
                and self.session_seconds < self.min_seconds:
            self.interview_used = False
            self.given_back += 1
        self.session_started = 0.0
        self.session_seconds = 0

    def llm_refusal(self, purpose: str, paid: bool, tier: str) -> dict | None:
        if self.on and not paid and self.state == "active" and self.chat_used \
                and purpose in ("orb", "chat"):
            return self.refusal("trial_chat_used", "Chat is used up for this trial.", tier, paid)
        return None
