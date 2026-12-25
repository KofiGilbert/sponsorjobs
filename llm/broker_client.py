"""BrokerLLM: the bundled-AI path for the app's language model.

Instead of calling Anthropic directly with the user's OWN key (that is what AnthropicLLM does),
this routes every completion through Tailor's managed broker (backend/broker.py) over loopback.
The broker holds the company Anthropic key server-side and meters usage per plan, so the default
experience needs NO key from the user. The community edition (built from GitHub) runs on its own
key through AnthropicLLM instead (ui.app._make_llm); the official app has no own-key path.

Why a subclass: AnthropicLLM already carries ~30 specialised prompt/parse methods
(generate_intake_questions, draft_cover_letter, coach_interview_answer, ...). Every one of them
funnels through exactly two low-level calls -- _complete (a single system+user turn) and
_complete_history (a multi-turn conversation). Overriding just those two reroutes the entire
surface to the broker with zero duplication. This class never imports the anthropic SDK and never
needs a key locally: the broker owns both the key and the per-plan model policy.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request

from llm.anthropic_client import DEFAULT_MODEL, AnthropicLLM

# Say who is calling. The hosted broker sits behind Cloudflare, whose bot protection refuses
# Python's default "Python-urllib" agent with a 403 (found 2026-10-07 on the first live deploy);
# an honest product name gets through, and it is what the requests should say anyway.
BROKER_USER_AGENT = "SponsorJobs/0.1 (+https://github.com/KofiGilbert/sponsorjobs)"


# What the person reads when the failure is OURS (the company key has no credit, is disabled or is
# invalid: the broker answers {error: "ai_unavailable", reason: "company"}). Never an upgrade, never
# a key prompt: nothing they can buy fixes it, and the owner has already been alerted by the broker.
AI_COMPANY_TEXT = "Something went wrong on our side. Try again in a little while."
# A passing failure (rate limit, overload): worth a retry here, then a plain "busy".
AI_TRANSIENT_TEXT = "SponsorJobs is busy. Wait a moment, then try again."
TRANSIENT_TRIES = 3            # attempts on a transient answer, with a short backoff between
TRANSIENT_MAX_WAIT = 8         # seconds: the broker's retry_after is honoured up to this


# Whether the broker at an address passes tools through (True), answered without content blocks
# (False: an older Worker, so the JSON protocol is used), or is not known yet (missing).
_NATIVE_TOOLS: dict[str, bool] = {}


def _no_fake(text: str) -> None:
    """Last line of defence against shipping a test double as product. FakeProvider answers with
    "[fake:<model>] tailored from: ..." -- text that compiles into a perfectly normal-looking
    resume made entirely of placeholder. Whatever misconfiguration produced it (a missing key, a
    broker wired to the fake), the honest outcome is to stop and say so, not to hand the person a
    resume they might send to an employer. CLAUDE.md section 13."""
    if str(text or "").startswith("[fake:"):
        raise BrokerUnavailable(
            "Something went wrong on our side. Try again later.",
            "no_key")


def _log_usage(payload: dict, out: dict) -> None:
    """TAILOR_USAGE_LOG=<file>: one JSON line per broker call, with the calling method, the tokens
    it spent (when the broker says) and the account's running total, to measure what a chat turn
    and a whole resume build cost. Off unless set; never the prompt or the answer."""
    path = os.environ.get("TAILOR_USAGE_LOG")
    if not path:
        return
    try:
        import inspect
        caller = next((f.function for f in inspect.stack()[2:8]
                       if f.function not in ("_send", "_post", "_complete", "_complete_history",
                                             "json_agent_turn")), "?")
        u = out.get("usage") or {}
        row = {"t": round(time.time(), 2), "call": caller, "model": out.get("model"),
               "in": u.get("input_tokens"), "out": u.get("output_tokens"),
               "used": (out.get("tokens") or {}).get("used"),
               "max_tokens": payload.get("max_tokens"), "tools": bool(payload.get("tools"))}
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(row) + "\n")
    except Exception:   # noqa: BLE001 - measuring never breaks a call
        pass


# (2026-12-08) the plan's AI allowance is used up (the broker's 402 "token_cap"): told as AI used,
# not as resumes (the owner hit it on Projects ideas and was told his resumes ran out). No own-key
# talk: the official app has no own key (the free trial decision, 2026-12-08).
AI_LIMIT_TEXT = "Your plan is used up for now. It renews with your next payment."
# The free trial (2026-12-08): no monthly free plan, one trial of 3 tailored resumes or 7 days,
# started by confirming an email. The broker refuses AI with 402 and one of these reasons.
TRIAL_START_TEXT = "Confirm your email to start your free trial."
TRIAL_ENDED_TEXT = "Your free trial has ended. Choose a plan to keep going."
# A plan that was cancelled ("paid_before", 2026-12-09): the same words as its dialog, never the
# trial's. The broker's refusal still says reason "trial_ended"; its text (or the account's
# ended_reason) tells the two apart.
RENEW_TEXT = "Your subscription was cancelled. Renew to keep using SponsorJobs."
_CANCELLED_LINES = ("Your subscription was cancelled", "Your plan has ended")


def is_cancelled_refusal(text: str = "", ended_reason: str = "") -> bool:
    """Does a "trial_ended" refusal belong to a plan that was cancelled? The broker's own words
    (before and after 2026-12-09) or the account's ended_reason say so."""
    return ended_reason == "paid_before" or str(text or "").strip().startswith(_CANCELLED_LINES)
PAID_ONLY_TEXT = "This comes with a plan."
# The trial keeps the AI its 3 resumes need: once its share for the rest is spent the broker
# refuses any other AI call with 402 "trial_chat_used". (2026-12-24) The reason code is what
# matters: the page that asked says it in its own words (app.js planCard, Maud's chatUsedBubble).
# This is only the neutral fallback, never about chat, since most callers are not the chat.
TRIAL_CHAT_USED_TEXT = "This comes with a plan. Your trial covers your resumes."
# Pay as you go (2026-12-09): no allowance left and not enough credit for this. The broker answers
# 402 {reason: "out_of_credit", what: "resume" | "interview", balance_cents, price_cents}; the page
# shows the small top-up pop-up (the three amounts and Buy), never the outage screen.
OUT_OF_CREDIT_TEXT = "Add credit to keep going."
# A credit-only account used the AI that came with its last tailored resume (402
# "credit_tokens_used" on /llm/complete). It still has credit: only starting a new tailored resume
# spends it, so this is one line, and the top-up shows only when the balance is below a resume.
CREDIT_TOKENS_USED_TEXT = "You can't make more changes to this resume. A new tailored resume uses 15 credits."
# Every reason that means "a plan (or the trial) fixes it": never an outage, never a key prompt.
PLAN_REASONS = ("upgrade_required", "trial_not_started", "trial_ended", "paid_only", "trial_chat_used",
                "out_of_credit", "credit_tokens_used")
# The reason an out_of_credit refusal had before credit existed (the broker's "cause"): it words
# the pop-up (a plan's month used up, or no plan at all).
CREDIT_CAUSES = ("package_limit", "trial_ended", "trial_not_started", "no_interviews",
                 "pass_required", "trial_interview_used", "recorded_limit", "trial_recorded_used")


def credit_fields(body) -> dict:
    """What the top-up pop-up needs from an out_of_credit refusal: {what, balance_cents,
    price_cents}, each only when the broker sent it in a usable shape."""
    d = body if isinstance(body, dict) else {}
    out: dict = {}
    if d.get("what") in ("resume", "interview", "recorded"):
        out["what"] = d["what"]
    if d.get("cause") in CREDIT_CAUSES:
        out["cause"] = d["cause"]

    def cents(v):
        return isinstance(v, int) and not isinstance(v, bool) and v >= 0

    for k in ("balance_cents", "price_cents"):
        if cents(d.get(k)):
            out[k] = d[k]
    c = d.get("credit")
    if isinstance(c, dict):
        # The balance as the broker holds it now (the pop-up shows it).
        if "balance_cents" not in out and cents(c.get("balance_cents")):
            out["balance_cents"] = c["balance_cents"]
    return out


def broker_device_headers() -> dict:
    """X-SJ-Device for every broker request (llm/device.py): the hashed id of this computer."""
    from llm.device import device_headers
    return device_headers()


def broker_headers() -> dict:
    """The headers every request to the broker carries besides its auth: who is calling, and the
    hashed device id (one free trial per computer)."""
    return {"User-Agent": BROKER_USER_AGENT, **broker_device_headers()}


class BrokerUnavailable(RuntimeError):
    """The managed broker could not be reached, or refused the call (service down, or quota hit).

    Carries a user-facing message AND a machine-readable ``reason`` the app turns into the right
    screen: ``upgrade_required`` (out of plan allowance -> show the upgrade prompt, NOT the
    'your Anthropic credit ran out' one, which is a different problem with a different fix),
    ``ai_company`` (OUR AI is down: the company key failed; the person is told plainly and never
    asked to buy anything), ``ai_transient`` (the model is busy; retried here first) or
    ``service_down`` (the broker itself is unreachable)."""

    def __init__(self, message: str, reason: str = "", retry_after: float | None = None,
                 limit: str = "", credit: dict | None = None):
        super().__init__(message)
        self.reason = reason
        self.retry_after = retry_after
        self.limit = limit             # "ai": the month's AI allowance, not the resume count
        self.credit = credit or {}     # out_of_credit: {what, balance_cents, price_cents}


EYES_OFF_TEXT = "Autofill could not look at this box."


class NoVision(RuntimeError):
    """The broker answered a picture call without reading the picture (it predates pictures)."""


class BrokerLLM(AnthropicLLM):
    def __init__(self, model: str | None = None, effort: str = "low", *,
                 broker_url: str | None = None, user: str | None = None, timeout: int = 120,
                 auth_token: str | None = None) -> None:
        # Deliberately does NOT call AnthropicLLM.__init__: no anthropic SDK import, no local key.
        # `model` is only a hint here -- the broker picks the real model per the user's plan, so a
        # free user runs on Haiku and a paid user on Sonnet without this side deciding policy.
        self.model = model or os.environ.get("RESUME_AGENT_MODEL") or DEFAULT_MODEL
        self.effort = effort
        base = broker_url or os.environ.get("TAILOR_BROKER_URL", "http://127.0.0.1:57001")
        self.broker_url = base.rstrip("/")
        self.user = user or os.environ.get("TAILOR_BROKER_USER", "local")
        self.auth_token = auth_token   # bearer token -> the app's own account; else the dev header
        self.timeout = timeout
        # What a paid-only part's calls are for ("orb", "chat", "autofill", "agent"); sent as
        # ``purpose`` on /llm/complete so the broker refuses them (402 paid_only) unless paid.
        self.purpose: str | None = None

    # -- the two low-level calls every specialised method funnels through -------------------- #
    def _complete(self, system: str, user: str, max_tokens: int = 1024,
                  effort: str | None = None) -> str:
        # effort="none" sends no effort: the broker then sets none on the model call.
        return self._post({"system": system, "prompt": user, "max_tokens": max_tokens,
                           "effort": None if effort == "none" else (effort or self.effort)})

    def agent_step_blocks(self, blocks: list, user: str) -> str:
        # The apply agent's step with its system prompt as cached text blocks (the broker passes
        # ``cache_control`` through, backend/broker_tools.py and worker/src/tools.ts).
        return self._post({"system": [{"type": "text", "text": str(b), "cache_control": {"type": "ephemeral"}}
                                      for b in blocks if str(b or "").strip()],
                           "prompt": user, "max_tokens": 900, "effort": "low"})

    def agent_step_image(self, system: str, user: str, image_b64: str) -> str:
        # The broker takes the screenshot as one base64 PNG next to the prompt; a broker that
        # does not know the field answers from the text alone, which is still a valid step.
        return self._post({"system": system, "prompt": user, "max_tokens": 1100, "effort": "medium",
                           "image": {"media_type": "image/png", "data": image_b64}})

    def form_look(self, system: str, user: str, image_b64: str) -> str:
        # Maud's eyes: the picture of one box next to the prompt. Only a broker that says it READ
        # the picture (``image: true``) is believed: a broker that predates it answers from the
        # words alone, and a click guessed without seeing is never made (NoVision).
        data = self._send({"system": system, "prompt": user, "max_tokens": 300, "effort": "low",
                           "image": {"media_type": "image/png", "data": image_b64}})
        if data.get("image") is not True:
            raise NoVision("the AI service cannot see pictures yet")
        u = data.get("usage") or {}
        self.last_usage = {"input": int(u.get("input_tokens") or 0), "output": int(u.get("output_tokens") or 0)} if u else None
        self.last_meta = {"stop_reason": data.get("stop_reason"), "usage": u, "model": data.get("model")}
        text = (data.get("text") or "").strip()
        _no_fake(text)
        return text

    def _complete_history(self, system, history, max_tokens: int = 1500,
                          effort: str | None = None) -> str:
        # Map the app's turn history (role 'agent' == the assistant) into the Anthropic message
        # shape, ensuring the first turn is a user turn -- exactly as the local AnthropicLLM does,
        # so the broker sees an identical conversation.
        messages = []
        for h in history:
            role = "assistant" if h.get("role") == "agent" else "user"
            content = h.get("content", "")
            if content:
                messages.append({"role": role, "content": content})
        if not messages or messages[0]["role"] != "user":
            messages.insert(0, {"role": "user", "content": "(start)"})
        return self._post({"system": system, "messages": messages,
                           "max_tokens": max_tokens, "effort": effort or self.effort})

    def agent_turn(self, system: str, messages: list[dict], tools: list[dict],
                   max_tokens: int = 900) -> dict:
        """One turn of the resume chat agent (llm/agent_protocol.py has the shape). Native tool
        use when the broker passes tools through (it answers with ``content`` blocks); an older
        broker answers text only, and then this speaks the JSON protocol instead, remembered per
        broker address so later turns do not pay for the native try again. The system prompt
        and the tools are marked for prompt caching, as AnthropicLLM.agent_turn does."""
        from .agent_protocol import anthropic_messages, from_blocks, json_agent_turn
        if tools and _NATIVE_TOOLS.get(self.broker_url) is not False:
            spec = [dict(t) for t in tools]
            spec[-1]["cache_control"] = {"type": "ephemeral"}
            out = self._send({
                "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
                "messages": anthropic_messages(messages), "tools": spec,
                "max_tokens": max_tokens, "effort": "low"})
            content = out.get("content")
            if isinstance(content, list) and content:
                _NATIVE_TOOLS[self.broker_url] = True
                turn = from_blocks(content, out.get("stop_reason"))
                _no_fake(turn["text"])
                return turn
            _NATIVE_TOOLS[self.broker_url] = False      # an older broker: tools were ignored
        return json_agent_turn(self._complete_history, system, messages, tools, max_tokens)

    def narrate(self, system: str, user: str, max_tokens: int = 400) -> str:
        """The resume chat's one message for a turn (agent/narrate.py). The broker picks the
        model by plan, so this side sets what it can: low effort and a small max_tokens."""
        text = self._post({"system": system, "prompt": user, "max_tokens": max_tokens,
                           "effort": "low"})
        u = (self.last_meta or {}).get("usage") or {}
        self.last_narrate_usage = ({"input": int(u.get("input_tokens") or 0),
                                    "output": int(u.get("output_tokens") or 0),
                                    "model": (self.last_meta or {}).get("model")} if u else None)
        return text

    def help_complete(self, system: str, messages: list[dict], max_tokens: int = 800) -> dict:
        """One of Maud's help answers (orb/help.py) through the broker's purpose "help": free for
        every account, 20 a Chicago day (a 429 help_daily_limit after, raised as BrokerUnavailable
        with that reason). The broker picks the help model and the effort and sends no
        temperature; the system prompt is one block marked for prompt caching.
        {"text", "stop_reason", "model"}, the model being the one that wrote the answer."""
        out = self._send({"purpose": "help", "max_tokens": max_tokens, "messages": messages,
                          "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}]})
        text = str(out.get("text") or "").strip()
        self.last_meta = {"stop_reason": out.get("stop_reason"), "usage": out.get("usage"),
                          "model": out.get("model"), "help": out.get("help")}
        _no_fake(text)
        return {"text": text, "stop_reason": out.get("stop_reason"), "model": out.get("model"),
                "help": out.get("help")}

    # -- transport -------------------------------------------------------------------------- #
    def _post(self, payload: dict) -> str:
        data = self._send(payload)
        text = (data.get("text") or "").strip()
        # Why the model stopped and what it spent (a broker that predates them sends neither).
        self.last_meta = {"stop_reason": data.get("stop_reason"), "usage": data.get("usage"),
                          "blocks": data.get("blocks"), "model": data.get("model")}
        _no_fake(text)
        return text

    def _send(self, payload: dict) -> dict:
        """POST /llm/complete and return the broker's whole JSON answer."""
        purpose = getattr(self, "purpose", None)
        if purpose and "purpose" not in payload:
            payload = {**payload, "purpose": purpose}
        data = json.dumps(payload).encode()
        headers = {"Content-Type": "application/json", "User-Agent": BROKER_USER_AGENT,
                   **broker_device_headers()}
        if self.auth_token:
            headers["Authorization"] = f"Bearer {self.auth_token}"   # the app's own account
        else:
            headers["X-Tailor-User"] = self.user                     # dev/offline fallback
        req = urllib.request.Request(
            f"{self.broker_url}/llm/complete", data=data, method="POST", headers=headers)
        # One retry on a dropped or stalled connection. A slow home connection stalls a long
        # answer (the whole-profile draft) now and then, and without this the person lost a
        # build that had otherwise succeeded (2026-10-08). A quota answer is never re-sent, and
        # neither is a company outage (the key is dead until the owner acts); only the broker's
        # "transient" answer (the model is rate limited or overloaded, after the broker's own
        # retries) is tried again here, a few times with a short backoff, so a passing blip never
        # reaches the person as a failure.
        last_exc = None
        out = None
        attempt = 0
        transient = 0
        while attempt < 2:
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:   # nosec - our broker
                    out = json.loads(resp.read().decode() or "{}")
                break
            except urllib.error.HTTPError as exc:
                message, reason, retry_after = self._error(exc)
                transient += 1
                if reason == "ai_transient" and transient < TRANSIENT_TRIES:
                    wait = retry_after if retry_after is not None else 2 * transient
                    time.sleep(min(max(wait, 0), TRANSIENT_MAX_WAIT))
                    continue
                credit = (credit_fields(getattr(exc, "sj_body", None))
                          if reason in ("out_of_credit", "credit_tokens_used") else None)
                raise BrokerUnavailable(message, reason, retry_after,
                                        limit="ai" if message == AI_LIMIT_TEXT else "",
                                        credit=credit) from exc
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                last_exc = exc
                attempt += 1
                if attempt < 2:
                    time.sleep(2)
                    continue
        if out is None:
            raise BrokerUnavailable(
                "SponsorJobs' AI took too long to answer. Check your connection and try again.",
                "service_down") from last_exc
        out = out if isinstance(out, dict) else {}
        _log_usage(payload, out)
        return out

    @staticmethod
    def _error(exc: "urllib.error.HTTPError") -> "tuple[str, str, float | None]":
        """(message for the person, reason, retry_after seconds or None) for a broker answer."""
        body: dict = {}
        try:
            body = json.loads(exc.read().decode() or "{}") or {}
            if not isinstance(body, dict):
                body = {}
        except Exception:   # noqa: BLE001 - best-effort read of an error body
            body = {}
        try:
            exc.sj_body = body      # the credit fields ride on BrokerUnavailable (complete())
        except Exception:   # noqa: BLE001
            pass
        detail = str(body.get("error") or "")
        if detail == "ai_unavailable":
            # The broker's structured outage answer (worker/src/outage.ts). The person never sees
            # Anthropic's words, and a company failure never reads as something to buy.
            why = str(body.get("reason") or "")
            retry_after = body.get("retry_after")
            retry_after = float(retry_after) if isinstance(retry_after, (int, float)) else None
            if why == "company":
                return AI_COMPANY_TEXT, "ai_company", None
            return AI_TRANSIENT_TEXT, "ai_transient", retry_after
        why = str(body.get("reason") or "")
        if exc.code == 429 and why == "help_daily_limit":
            # Maud's help answers: 20 a day for every account; the line is the broker's own.
            return (detail or "You have asked 20 help questions today. I can answer more tomorrow.",
                    "help_daily_limit", None)
        if exc.code == 429 and why == "image_daily_limit":
            # Maud's eyes past the broker's picture cap: the eyes switch off quietly for the session;
            # never a limit or a count in words the person could see.
            return EYES_OFF_TEXT, "image_daily_limit", None
        if exc.code in (402, 403) and why == "trial_not_started":
            return TRIAL_START_TEXT, "trial_not_started", None
        if exc.code in (402, 403) and why == "trial_ended":
            cancelled = is_cancelled_refusal(detail, str(body.get("ended_reason") or ""))
            return (RENEW_TEXT if cancelled else TRIAL_ENDED_TEXT), "trial_ended", None
        if exc.code in (402, 403) and why == "paid_only":
            return PAID_ONLY_TEXT, "paid_only", None
        if exc.code == 402 and why == "trial_chat_used":
            return TRIAL_CHAT_USED_TEXT, "trial_chat_used", None
        if exc.code == 402 and why == "out_of_credit":
            return OUT_OF_CREDIT_TEXT, "out_of_credit", None
        if exc.code == 402 and why == "credit_tokens_used":
            return CREDIT_TOKENS_USED_TEXT, "credit_tokens_used", None
        if exc.code == 402 and why == "token_cap":
            return AI_LIMIT_TEXT, "upgrade_required", None
        if exc.code == 402:   # out of plan allowance -> a paywall moment, not a hard error
            return (detail or AI_LIMIT_TEXT,
                    "upgrade_required", None)
        return (detail or "SponsorJobs can't connect right now. Try again in a minute.",
                "service_down", None)


def broker_fetch(broker_url: str, token: str, timeout: float = 15.0):
    """A ``fetch(method, path, body=None) -> dict`` over the broker with the app's bearer token.
    An HTTP error comes back as its JSON body with ``error`` and ``status`` set."""
    import urllib.error
    import urllib.request
    base = (broker_url or "").rstrip("/")

    def fetch(method: str, path: str, body: dict | None = None) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        # The same User-Agent the LLM client sends: Cloudflare's edge rules answer 403 to the
        # default Python agent.
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                   **broker_headers()}
        req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:   # nosec - our broker
                return json.loads(resp.read().decode() or "{}")
        except urllib.error.HTTPError as exc:
            try:
                err = json.loads(exc.read().decode() or "{}")
            except ValueError:
                err = {}
            err.setdefault("error", f"http {exc.code}")
            err["status"] = exc.code
            return err
    return fetch
