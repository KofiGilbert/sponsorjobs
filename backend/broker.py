"""The thin managed-AI broker (docs/bundled-api-backend.md).

In production this small service holds the company API keys (server-side only), meters every
call through ``backend.metering`` so no user can run the company's Anthropic/Tavus account past
their plan, and forwards to a ``Provider``. This skeleton runs FULLY OFFLINE with FakeProvider +
InMemoryStore; the real keys wire in at P2 (avatar) / P3 (LLM) by swapping the provider.

Stubbed for the skeleton, real versions later:
  * IDENTITY: the user id comes from an ``X-Tailor-User`` header. Real auth is a signed license
    token / JWT (P6) so a user cannot spend another user's quota.
  * BILLING: one-time passes and extra-interview packs bought through Stripe Checkout
    (backend/billing.py); ``/billing/plan`` and ``/billing/credits`` are DEV stubs, switched off
    whenever real billing is configured or the broker is hosted.

Privacy: nothing here persists resumes, job descriptions, or interview media. Only the meter
counts (seconds, tokens). Avatar video never flows through the broker (it streams peer-to-peer
between the user and Tavus); the broker only mints the session and counts minutes via heartbeats.
"""

from __future__ import annotations

import os

from flask import Flask, jsonify, redirect, request

from backend.broker_tools import BadRequest, tool_args
from backend.dev_trial import DEV_TRANSCRIPT, DevTrial
from backend.metering import InMemoryStore, Meter, QuotaExceeded
from backend.providers import FakeProvider


def _default_period() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).strftime("%Y-%m")


def _default_identify(req) -> str | None:
    return req.headers.get("X-Tailor-User") or None


def _day() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


# Free-tier abuse limits (the official app gives every new install an anonymous free account with
# no sign-in, so these are what keep a script from running up the company AI bill):
#  * new anonymous accounts per client IP per day (50: a university's students share ONE public
#    address, so 5 locked out a whole campus on day one, found 2026-10-07), and
#  * total tokens the WHOLE free tier may spend per day; past it, free requests get a polite
#    "busy, try later or get a pass" and paid users are untouched.
REGISTER_PER_IP_PER_DAY = int(os.environ.get("REGISTER_PER_IP_PER_DAY", "50"))
FREE_POOL_DAILY_TOKENS = int(os.environ.get("FREE_POOL_DAILY_TOKENS", "5000000"))
FREE_POOL_USER = "__free_pool__"    # the pool's tokens live in the meter under this pseudo-user


def _proxy_hops() -> int:
    """How many proxies in front of this broker append to X-Forwarded-For (TRUSTED_PROXY_HOPS).
    0, the default, trusts no proxy: the caller is the socket's own address."""
    try:
        return max(0, int(os.environ.get("TRUSTED_PROXY_HOPS", "0") or 0))
    except ValueError:
        return 0


def _client_ip(req) -> str:
    """The caller's IP. X-Forwarded-For is read only when TRUSTED_PROXY_HOPS says how many
    proxies append to it (Render: 1), and then only the entry the nearest of those proxies wrote,
    counted from the right: entries on the left are whatever the caller sent."""
    hops = _proxy_hops()
    if hops:
        fwd = [h.strip() for h in (req.headers.get("X-Forwarded-For") or "").split(",") if h.strip()]
        if len(fwd) >= hops:
            return fwd[-hops]
    return req.remote_addr or "unknown"


# The largest request body any route takes: a CV document for Telegram (20 MB) plus its form.
MAX_BODY_BYTES = 21 * 1024 * 1024


def create_app(meter=None, provider=None, period_fn=_default_period, identify=_default_identify,
               billing=None, accounts=None, google=None, app_url="http://127.0.0.1:57000",
               telegram=None, dev_billing=None):
    """Build the broker app. All collaborators are injected so tests wire in fakes and a fixed
    billing period; production passes the real Meter (SQLite-backed), the real Provider, and the
    datetime-based period. ``billing`` (a backend.billing.Billing) enables the Stripe routes; when
    None the checkout/webhook endpoints return 503 so the rest of the broker still runs. ``accounts``
    (a backend.accounts store) enables per-account bearer-token identity + /account/register; when
    None the broker stays on the X-Tailor-User header (dev/tests). ``telegram`` (a
    backend.telegram_relay.TelegramRelay) runs the official bot relay; when None its routes answer
    503 telegram_not_configured. ``dev_billing`` enables the /billing/plan and /billing/credits
    stubs that hand out passes and credits for free; by default only when real billing is off
    and the broker is not hosted (no RENDER env), so production can never be talked into it."""
    app = Flask(__name__)
    # Flask refuses a larger body with 413, also when it arrives chunked with no Content-Length.
    app.config["MAX_CONTENT_LENGTH"] = MAX_BODY_BYTES
    if dev_billing is None:
        dev_billing = billing is None and not os.environ.get("RENDER")
    meter = meter or Meter(InMemoryStore())
    provider = provider or FakeProvider()
    if accounts is not None:
        from backend.accounts import bearer_identify
        identify = bearer_identify(accounts, identify)   # Bearer token -> account_id, header fallback

    def _body() -> dict:
        return request.get_json(silent=True) or {}

    registrations: dict[tuple[str, str], int] = {}     # (ip, day) -> anonymous accounts issued

    def _free(user: str) -> bool:
        return not meter.plan_for(user).is_pass

    # DEV ONLY (backend/dev_trial.py): the free trial's contract, off until POST /dev/trial.
    dev_trial = DevTrial()

    @app.route("/avatar/session/start", methods=["POST"])
    def avatar_start():
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        period = period_fn()
        trial_extra = {}
        if dev_billing and not meter.can_start_avatar(user, period):
            t = dev_trial.avatar_start(not _free(user), meter.tier_for(user))
            if t and t[0] == "refuse":
                return jsonify(**t[1]), 402
            trial_extra = t[1] if t else {}
        if not trial_extra:
            try:
                meter.require_avatar(user, period)
            except QuotaExceeded as exc:
                return jsonify(error=str(exc), reason=exc.reason,
                               remaining=meter.avatar_seconds_left(user, period)), 402
        try:
            session = provider.start_avatar_session(user, _body().get("context"))
        except Exception:   # provider/network failure: fail clean, never leak the exception detail
            return jsonify(error="the interview service is unavailable"), 502
        return jsonify(**{"remaining": meter.avatar_seconds_left(user, period), **trial_extra, **session})

    @app.route("/avatar/heartbeat", methods=["POST"])
    def avatar_heartbeat():
        """The user's client pings this every few seconds with elapsed time; the broker deducts
        per-second and tells it to stop the moment the balance hits zero (hard stop, no overage)."""
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        try:
            seconds = max(0, int(_body().get("seconds", 0)))   # never negative; bad input is a 400, not a 500
        except (TypeError, ValueError):
            return jsonify(error="bad seconds"), 400
        if dev_billing and _free(user):
            t = dev_trial.heartbeat(seconds)       # DEV: the trial call's own meter
            if t is not None:
                return jsonify(**t)
        r = meter.consume_avatar(user, period_fn(), seconds)
        return jsonify(remaining=r["remaining"], stop=r["remaining"] <= 0)

    @app.route("/llm/complete", methods=["POST"])
    def llm_complete():
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        period = period_fn()
        body = _body()
        prompt = str(body.get("prompt", ""))
        # Tool use (backend/broker_tools.py): the app's own tools, a tool_choice and a system
        # prompt as cached text blocks. Checked before anything is metered or sent; a caller that
        # sends none of them gets exactly the old request and the old answer.
        try:
            ta = tool_args(body)
        except BadRequest as exc:
            return jsonify(error=str(exc)), 400
        system = ta["system"]
        # The bundled app calls carry a system prompt and, for the conversational flows, a full
        # message history instead of a single prompt. Accept both; estimate the input size from
        # whatever was sent so the cap is enforced on the real payload (the tools count too).
        messages = body.get("messages") if isinstance(body.get("messages"), list) else None
        est_chars = len(prompt) + ta["chars"]
        if messages:
            est_chars += sum(len(str(m.get("content", ""))) for m in messages if isinstance(m, dict))
        # Estimate input tokens up front so a single oversized prompt can't blow past a capped plan
        # on the company key (the plain check only sees usage AFTER the spend). ~1 token / 4 chars.
        if dev_billing:
            refused = dev_trial.llm_refusal(str(body.get("purpose") or ""), not _free(user),
                                            meter.tier_for(user))
            if refused:
                return jsonify(**refused), 402
        try:
            meter.require_llm(user, period, est_tokens=max(1, est_chars // 4))
        except QuotaExceeded as exc:
            return jsonify(error=str(exc), reason=exc.reason, tier=meter.tier_for(user)), 402
        free = _free(user)
        if free and meter.store.get_llm_tokens(FREE_POOL_USER, _day()) >= FREE_POOL_DAILY_TOKENS:
            return jsonify(error="the free AI is very busy today; try again tomorrow, or get a pass",
                           reason="free_busy", tier=meter.tier_for(user)), 503
        model = meter.llm_model_for(user)
        try:
            max_tokens = int(body.get("max_tokens") or 0) or None
            extra = ({"tools": ta["tools"], "tool_choice": ta["tool_choice"]}
                     if ta["tools"] else {})
            out = provider.complete(model, prompt, system=system, messages=messages,
                                    max_tokens=max_tokens, effort=body.get("effort"), **extra)
        except Exception as exc:
            # Log before flattening. Every upstream failure -- a rejected parameter, an
            # auth problem, a quota -- collapses into the same opaque 502 for the client,
            # and with nothing written down the only way to find the cause is to
            # reconstruct the call by hand. One line here is the difference between a
            # five-minute fix and an afternoon.
            app.logger.exception("llm/complete failed for model %s: %s", model, exc)
            return jsonify(error="the AI service is unavailable"), 502
        spent = out["input_tokens"] + out["output_tokens"]
        used = meter.record_llm(user, period, spent)
        if free:
            meter.store.add_llm_tokens(FREE_POOL_USER, _day(), spent)
        if ta["tools"]:
            # Tool-use callers get the content blocks and the stop reason too (BrokerLLM
            # agent_turn reads tool calls from them). A provider without them (FakeProvider)
            # answers text only, and the client falls back to its JSON protocol.
            extra = {k: out[k] for k in ("content", "stop_reason") if out.get(k) is not None}
            return jsonify(text=out["text"], model=model, tokens=used, **extra)
        return jsonify(text=out["text"], model=model, tokens=used)

    @app.route("/llm/package", methods=["POST"])
    def llm_package():
        """The app calls this ONCE at the start of a tailoring run on the bundled AI: one run is one
        "package" (the tailored resume and whatever it drafts with it). Counts it against the
        pass's balance, or the free plan's 3 a month; 402 package_limit when none is left, so the
        app can offer a pass or the person's own key before any model call is made."""
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        period = period_fn()
        try:
            r = meter.start_package(user, period)
        except QuotaExceeded as exc:
            return jsonify(error=str(exc), reason=exc.reason, tier=meter.tier_for(user),
                           packages_left=0), 402
        return jsonify(model=meter.llm_model_for(user), **r)

    @app.route("/interview/recorded", methods=["POST"])
    def interview_recorded():
        """The app calls this ONCE when a recorded practice interview is scored. The free plan
        includes 1 a calendar month, the renewing plans 20 (402 recorded_limit after); the retired
        passes are unlimited."""
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        try:
            r = meter.start_recorded(user, period_fn())
        except QuotaExceeded as exc:
            return jsonify(error=str(exc), reason=exc.reason, tier=meter.tier_for(user),
                           recorded_left=0), 402
        return jsonify(**r)

    @app.route("/me/usage", methods=["GET"])
    def me_usage():
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        st = meter.status(user, period_fn())
        extra = dev_trial.usage(not _free(user)) if dev_billing else {}
        return jsonify(plan=st["tier"], **st, **extra)

    # -- DEV trial (never in production: see dev_billing and backend/dev_trial.py) --------- #
    @app.route("/dev/trial", methods=["GET", "POST"])
    def dev_trial_route():
        if not dev_billing:
            return jsonify(error="not available"), 403
        if request.method == "GET":
            return jsonify(dev_trial.public())
        try:
            return jsonify(dev_trial.set(_body()))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400

    @app.route("/avatar/session/end", methods=["POST"])
    def avatar_session_end():
        """DEV ONLY: a fake session's dialogue, so a faked call is scored like a real one (the
        Worker ends the real Tavus conversation and hands its transcript back)."""
        if not dev_billing:
            return jsonify(error="not available"), 404
        if not identify(request):
            return jsonify(error="no user"), 401
        cid = str(_body().get("conversation_id") or "")
        dev_trial.session_end()
        return jsonify(transcript=DEV_TRANSCRIPT if cid.startswith("fake-sess-") else [])

    # -- DEV billing stubs (never in production: see dev_billing) -------------------------- #
    @app.route("/billing/plan", methods=["POST"])
    def billing_plan():
        if not dev_billing:
            return jsonify(error="not available"), 403
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        try:
            meter.set_plan(user, _body().get("plan", ""))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        return jsonify(ok=True, plan=meter.tier_for(user))

    @app.route("/billing/credits", methods=["POST"])
    def billing_credits():
        if not dev_billing:
            return jsonify(error="not available"), 403
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        try:
            meter.add_credits(user, int(_body().get("seconds", 0)))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        return jsonify(ok=True)

    # -- real Stripe billing: one-time passes + extra-interview packs ----------------------- #
    @app.route("/billing/offers", methods=["GET"])
    def billing_offers():
        """What is on sale and where the caller stands: {passes:[{id, price_label, days,
        interviews, packages, auto_renew}], packs:[{id, price_label, interviews, seconds}],
        current:{tier, pass_until, interviews_left, packages_left}}. Packs are listed only while
        the caller has an active pass (they are not sold otherwise). Without a user, current is
        null and packs are empty."""
        user = identify(request)
        passes = billing.offered_passes() if billing is not None else []
        current, packs = None, []
        if user:
            st = meter.status(user, period_fn())
            current = {k: st[k] for k in ("tier", "pass_until", "interviews_left", "packages_left")}
            if billing is not None and meter.can_buy_pack(user):
                packs = billing.offered_packs()
        return jsonify(passes=passes, packs=packs, current=current)

    @app.route("/billing/passes/<pass_id>/checkout", methods=["POST"])
    def billing_pass_checkout(pass_id):
        """Mint a one-time Checkout Session for a pass and hand back its URL for the app to open."""
        if billing is None:
            return jsonify(error="billing is not configured"), 503
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        try:
            url = billing.pass_checkout_url(user, str(pass_id))
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except Exception:   # Stripe/network failure: fail clean, never leak the exception detail
            return jsonify(error="could not start checkout"), 502
        return jsonify(url=url)

    @app.route("/billing/packs", methods=["GET"])
    def billing_packs():
        """The extra-interview packs on sale (never expire): [{id, price_label, interviews,
        seconds}]. Empty when billing is off or no pack price is configured. Buying one still
        needs an active pass (the checkout route answers 402 pass_required otherwise)."""
        return jsonify(packs=billing.offered_packs() if billing is not None else [])

    @app.route("/billing/packs/<pack>/checkout", methods=["POST"])
    def billing_pack_checkout(pack):
        """Mint a one-time Checkout Session for an extra-interview pack and hand back its URL.
        402 pass_required when the caller has no active pass."""
        if billing is None:
            return jsonify(error="billing is not configured"), 503
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        from backend.billing import PassRequired
        try:
            url = billing.pack_checkout_url(user, str(pack))
        except PassRequired as exc:
            return jsonify(error=str(exc), reason="pass_required"), 402
        except ValueError as exc:
            return jsonify(error=str(exc)), 400
        except Exception:   # Stripe/network failure: fail clean, never leak the exception detail
            return jsonify(error="could not start checkout"), 502
        return jsonify(url=url)

    @app.route("/billing/webhook", methods=["POST"])
    def billing_webhook():
        """Stripe calls this when a pass or pack payment completes (checkout.session.completed).
        Authenticated by the signature (NOT a
        user header), so it verifies the raw body against the webhook secret before acting."""
        if billing is None:
            return jsonify(error="billing is not configured"), 503
        if not getattr(billing.client, "webhook_secret", ""):
            # No signing secret yet: nothing can be verified, so nothing is acted on.
            return jsonify(error="the billing webhook is not configured"), 503
        if request.content_length is None:
            return jsonify(error="length required"), 411
        try:
            event = billing.client.construct_event(
                request.get_data(), request.headers.get("Stripe-Signature", ""))
        except Exception:   # bad/spoofed signature or unparseable body -> reject, do not act
            return jsonify(error="invalid signature"), 400
        billing.apply_event(event)
        return jsonify(received=True)

    @app.route("/account/register", methods=["POST"])
    def account_register():
        """Issue a fresh account_id + secret bearer token for a new install (an anonymous device
        account, used to try the app before paying). The token is returned ONCE (only its hash is
        stored) and the app keeps it (under App Lock). New accounts start on the free tier (3
        Haiku packages a month, no live interviews), so registration can't run up much AI cost."""
        if accounts is None:
            return jsonify(error="accounts are not enabled"), 503
        key = (_client_ip(request), _day())
        if registrations.get(key, 0) >= REGISTER_PER_IP_PER_DAY:
            return jsonify(error="too many new accounts from this network today; try again tomorrow",
                           reason="register_limit"), 429
        registrations[key] = registrations.get(key, 0) + 1
        if len(registrations) > 50_000:                     # forget earlier days; bounded memory
            today = _day()
            for k in [k for k in registrations if k[1] != today]:
                registrations.pop(k, None)
        account_id, token = accounts.register()
        return jsonify(account_id=account_id, token=token)

    @app.route("/account/revoke", methods=["POST"])
    def account_revoke():
        """Sign-out: revoke the bearer token the call carries, so a copy of it left anywhere stops
        working. Always 200: an unknown or already revoked token is simply not there any more."""
        if accounts is None:
            return jsonify(error="accounts are not enabled"), 503
        auth = request.headers.get("Authorization", "")
        token = auth[len("Bearer "):].strip() if auth.startswith("Bearer ") else ""
        return jsonify(ok=True, revoked=bool(token) and accounts.revoke(token))

    @app.route("/account/signup", methods=["POST"])
    def account_signup():
        """Create an EMAIL account so a paid plan follows the person to a new device. Returns a
        bearer token the app stores. Email + an 8+ char password; the password is never stored raw."""
        if accounts is None:
            return jsonify(error="accounts are not enabled"), 503
        from backend.accounts import EmailTaken
        email = str(_body().get("email", "")).strip().lower()
        password = str(_body().get("password", ""))
        if "@" not in email or "." not in email.split("@")[-1] or len(password) < 8:
            return jsonify(error="enter a valid email and a password of at least 8 characters"), 400
        try:
            account_id, token = accounts.signup(email, password)
        except EmailTaken:
            return jsonify(error="an account with that email already exists; log in instead"), 409
        return jsonify(account_id=account_id, token=token)

    @app.route("/account/login", methods=["POST"])
    def account_login():
        """Log in on a new device: email + password -> a fresh bearer token for that account. The
        error is deliberately identical for a wrong email vs a wrong password (no account probing)."""
        if accounts is None:
            return jsonify(error="accounts are not enabled"), 503
        email = str(_body().get("email", "")).strip().lower()
        result = accounts.login(email, str(_body().get("password", "")))
        if not result:
            return jsonify(error="wrong email or password"), 401
        account_id, token = result
        return jsonify(account_id=account_id, token=token)

    @app.route("/account/claim", methods=["POST"])
    def account_claim():
        """Attach an email + password to the CALLER'S existing anonymous account (try-first: they
        explored anonymously, now they create an account at checkout so the plan follows them). The
        account_id and its token stay the same, so their in-progress state and any pass
        remain tied to it. Authenticated by the caller's own bearer token."""
        if accounts is None:
            return jsonify(error="accounts are not enabled"), 503
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        from backend.accounts import AlreadyClaimed, EmailTaken
        email = str(_body().get("email", "")).strip().lower()
        password = str(_body().get("password", ""))
        if "@" not in email or "." not in email.split("@")[-1] or len(password) < 8:
            return jsonify(error="enter a valid email and a password of at least 8 characters"), 400
        try:
            accounts.claim(user, email, password)
        except AlreadyClaimed:
            return jsonify(error="this account already has an email"), 409
        except EmailTaken:
            return jsonify(error="an account with that email already exists; log in instead"), 409
        except KeyError:
            return jsonify(error="no user"), 401
        return jsonify(ok=True, email=email)

    @app.route("/account/me", methods=["GET"])
    def account_me():
        """The caller's account: id + email (null while still anonymous). Lets the app decide
        whether to show the create-account step at checkout."""
        if accounts is None:
            return jsonify(error="accounts are not enabled"), 503
        user = identify(request)
        if not user:
            return jsonify(error="no user"), 401
        return jsonify(account_id=user, email=accounts.email_of(user))

    # -- Sign in with Google (P6): loopback via the broker's HTTPS domain -------------------- #
    @app.route("/account/google/start", methods=["GET"])
    def google_start():
        """Send the browser to Google's consent screen (with a signed state for CSRF)."""
        if google is None or accounts is None:
            return jsonify(error="google sign-in is not configured"), 503
        return redirect(google.consent_url(google.sign_state()))

    @app.route("/account/google/callback", methods=["GET"])
    def google_callback():
        """Google returns here with a code; exchange it, find-or-create the account, and redirect to
        the LOCAL app carrying the bearer token (the shell intercepts it and stores it)."""
        if google is None or accounts is None:
            return jsonify(error="google sign-in is not configured"), 503
        if not google.valid_state(request.args.get("state", "")):
            return redirect(f"{app_url}/?signin=error")            # stale/forged state
        code = request.args.get("code", "")
        email = google.exchange_code(code) if code else None
        if not email:
            return redirect(f"{app_url}/?signin=error")
        _account_id, token = accounts.upsert_google(email)
        return redirect(f"{app_url}/?account={token}")             # the shell grabs this + stores it

    # -- the official SponsorJobs Telegram bot relay (docs/notify.md) ---------------------- #
    from backend.telegram_relay import register_telegram
    register_telegram(app, telegram, identify)

    @app.route("/health", methods=["GET"])
    def health():
        """Unauthenticated liveness check so a launcher can tell the broker is up.

        Reports whether the LLM is a REAL provider, not just whether the process is
        alive. A broker left running from an older session answers pings perfectly while
        serving FakeProvider placeholder text into people's resumes, and 'is it up?'
        cannot distinguish the two. The launcher reuses a running broker only when this
        says the model is real.
        """
        return jsonify(ok=True, real_providers=bool(app.config.get("BROKER_REAL_PROVIDERS")))

    return app
