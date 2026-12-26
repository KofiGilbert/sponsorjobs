// The SponsorJobs managed-AI broker on Cloudflare Workers + D1, phase 1.
//
// A parallel implementation of backend/broker.py for the routes the app needs to run on the
// bundled AI: anonymous accounts, metered completions, packages and usage. The Python broker
// stays the reference (dev + tests); where this file differs it says why. Phase-2 routes the app
// may call (password sign-in) answer like the Python broker does when that feature is not
// configured, so the app degrades the same way. Live interviews (Tavus), Stripe billing,
// passwordless sign-in (e-mail code, Google; src/signin.ts) are built, and each stays
// "not configured" until its secrets are set. Request
// signing for the apply agent (src/botauth.ts) is new here: the private key lives only in this Worker.
//
// Privacy, as in the Python broker: nothing here stores prompts, resumes or replies. D1 holds
// only account ids, token hashes and usage counts.

import { allowRegistration, emailOf, identify, register, revokeAccountTokens, revokeToken, sha256Hex } from "./accounts";
import { giveBack, networkKey, type Slot, takeAll } from "./limits";
import { checkDocuments } from "./documents";
import { checkImage, takeImage, type CheckedImage } from "./images";
import { DeleteBlocked, deleteAccount, wasDeleted } from "./account_delete";
import { handleAdmin, isAdminHost } from "./admin";
import { classifyUpstream, complete } from "./anthropic";
import { addSpend } from "./ai_credit";
import { BadRequest, RESUME_CHAT_TOOLS, type ToolArgs, toolArgs } from "./tools";
import { checkMessages, estimateTokens, type Message, messagesChars, messagesTokens } from "./messages";
import { HELP_SYSTEM_PROMPT } from "./help_prompt";
import { aiStatus, describeAi, recordOk, recordOutage } from "./outage";
import {
  returnUrl, type Billing, billingFor, billingFrom, creditCheckoutUrl, creditPrice, grantFor, offeredCreditPacks, offeredPacks,
  offeredPasses, offeredPlans, packCheckoutUrl, packPrice, passCheckoutUrl, reversalFor, stripeCall,
  subscriptionCheckoutUrl, UnknownProduct, verifySignature,
} from "./billing";
import { agentRun, agentSign, directory, DIRECTORY_PATH } from "./botauth";
import { type Env, intVar } from "./env";
import { storeEvents } from "./stoplog";
import {
  type AccountState, accessOf, avatarSecondsLeft, CALL_SAFETY_SECONDS, CHAT_PURPOSES, CREDIT_INTERVIEW_CENTS,
  CREDIT_TOKENS_USED_MESSAGE, DEFAULT_MAX_OUTPUT_TOKENS, type LlmFunding, llmRoom, maxOutputTokens,
  CREDIT_RECORDED_CENTS, CREDIT_RECORDED_TOKENS, CREDIT_RESUME_CENTS, CREDIT_RESUME_TOKENS, creditView, dayOf, type Interval, INTERVALS, INTERVIEW_SECONDS, modelFor,
  packagesLeft, monthResets, PAID_ONLY_MESSAGE, PASS_MODEL, passActive, periodOf, planFor, PLANS, previewRefusal, QuotaExceeded,
  READ_FILE_CALLS_PER_DAY, READ_FILE_MAX_INPUT, READ_FILE_MAX_OUTPUT,
  buildsLeft, recordedLeft, requireLlm, soldIntervals, status, subscriptionPlan, type Tier, TIERS, tierFor, trialActive,
  trialCallSafety, trialCaps, trialInterviewGiveBack, trialInterviewsUsed, trialView, recordedAllowance,
  chicagoDayOf, HELP_DAILY_LIMIT, HELP_DAILY_LIMIT_PAID, HELP_ACCOUNT_SHARE, HELP_LIMIT_MESSAGE, HELP_MAX_INPUT_CHARS, HELP_MAX_OUTPUT_TOKENS, HELP_NETWORK_SHARE, HELP_NO_EMAIL_SHARE, HELP_POOL_DAILY_TOKENS, HELP_PURPOSE, helpModel,
} from "./metering";
import {
  addCreditLotOnce, addCreditOnce, avatarBalance, type AvatarHold, avatarSessionOwner, chargeableSeconds, consumeAvatar,
  holdAvatar, releaseAvatarHold, sessionHold, settleAvatar, sweepAvatarRooms, creditLotByPayment, disputeCreditLot,
  grantPassOnce, hasLotsWithoutPayment, refundCreditLot, sessionTrial, setLotPayment,
  loadState, latestTrialSession, recordAvatarSession, releaseTrialInterview, reserveLlm, settleLlm, retakeTrialInterview,
  returnBuild, spendCredit, takeBuild, takeFinish, takeRecorded, takePassPackage, takeTrialInterview, takeTrialPackage, walletOf,
  addHelpTokens, reserveHelpPool, returnHelp, settleHelpPool, takeHelp,
} from "./store";
import { deviceFrom, sendTrialReminders, startTrialIfEligible } from "./trial";
import { emailStart, emailVerify, googleCallback, googleStart } from "./signin";
import { handleSearch } from "./search";
import { FEED_ROUTE, handleFeed } from "./feed";
import { studentEligible, studentGet, studentRow, studentStart, studentStatus, studentVerify } from "./student";
import { reverseGrant } from "./refunds";
import { applySubscriptionEvent, customerOf, endLapsedStudentPrice, freeSwitchPreview, liveSub, paidAbove, periodPlan, portalUrl, previewSwitch, repriceAfterReversal, setCanceling, subById, subView, SwitchBusy, switchIsUp, switchPlan } from "./subscriptions";
import { githubAvailable, githubCallback, githubClaim, githubConnect, githubRefresh, githubRevoke } from "./github";
import { createConversation, endConversation, transcript } from "./tavus";
import { expireAnswered, supportCreate, supportGet, supportMessage, supportRate } from "./support";
import { helpFeedback } from "./help_feedback";
import { crashReport } from "./crashes";
import { handleSite, pruneSiteChat, SITE_PATH } from "./site_chat";
import { checkFeed } from "./feed_health";

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const noUser = () => json({ error: "no user" }, 401);

/** Flask's get_json(silent=True) or {}: a missing, malformed or non-object body is just empty. */
async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Python's int(x or 0) for the max_tokens field. A value Python's int() would refuse throws, and
 * the caller turns that into the same 502 the Python broker answers with. */
function pyInt(v: unknown): number {
  if (!v) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && /^\s*[+-]?\d+\s*$/.test(v)) return Number.parseInt(v, 10);
  throw new TypeError("max_tokens is not an integer");
}

interface Ctx {
  req: Request; env: Env; now: number /* unix seconds */; nowMs: number;
  exec?: { waitUntil(p: Promise<unknown>): void };
}
type Handler = (c: Ctx) => Promise<Response> | Response;

// ---- phase 1 ---------------------------------------------------------------------------------- //

const health: Handler = async ({ env }) => {
  // Reports whether the LLM is REAL, not just whether the process is alive: the app only uses a
  // broker that says so. Without the key this Worker has no model at all (there is no fake).
  // `ai` says whether model calls are going through right now (src/outage.ts): "ok",
  // "company_outage since <time>" or "transient". The cause stays on the admin page.
  // `features` are the app's remote switches: orb is false when ORB_OFF="1" (the desktop app
  // then hides its assistant within ten minutes; ui/app.py _orb_remote_on).
  const ai = await aiStatus(env.DB);
  return json({ ok: true, real_providers: Boolean(env.ANTHROPIC_API_KEY), ai: describeAi(ai),
                ai_state: ai.state, ai_since: ai.state === "ok" ? null : ai.since,
                features: { orb: env.ORB_OFF !== "1" } });
};

const accountRegister: Handler = async ({ req, env, nowMs }) => {
  // On Cloudflare the edge sets CF-Connecting-IP itself, so a client cannot spoof it.
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const limit = intVar(env.REGISTER_PER_IP_PER_DAY, 50);   // a campus shares one IP; 5 locked out a dorm
  if (!(await allowRegistration(env.DB, networkKey(ip), dayOf(nowMs), limit))) {
    return json({ error: "too many new accounts from this network today; try again tomorrow",
                  reason: "register_limit" }, 429);
  }
  return json(await register(env.DB));
};

const accountMe: Handler = async ({ req, env }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  return json({ account_id: user, email: await emailOf(env.DB, user) });
};

/** Sign-out: revoke the bearer token the call carries. The app calls it before it forgets the
 * token locally. Always 200 (an unknown or already revoked token is simply not there any more),
 * so a retry or a second device's sign-out never shows an error. With {all: true} every token of
 * the caller's account ends (sign out everywhere); `revoked` is then the number that ended. */
const accountRevoke: Handler = async ({ req, env }) => {
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const b = await body(req);
  if (b.all === true) {
    const user = token ? await identify(req, env) : null;
    return json({ ok: true, revoked: user ? await revokeAccountTokens(env.DB, user) : 0 });
  }
  return json({ ok: true, revoked: await revokeToken(env.DB, token) });
};

/** Delete the caller's account (Settings, Data & privacy, "Delete account"): {email} must be the
 * account's e-mail when it has one, the same word the app asks the person to type. Any running plan
 * is cancelled at once, then every row keyed to the account goes and its tokens end
 * (src/account_delete.ts). 502 billing_unavailable, with nothing deleted, when the plan could not
 * be cancelled. */
const accountDelete: Handler = async ({ req, env, now }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const b = await body(req);
  const email = await emailOf(env.DB, user);
  const typed = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (email ? typed !== email.toLowerCase() : b.confirm !== true) {
    return json({ error: "type your account email to confirm", reason: "confirm_mismatch" }, 400);
  }
  try {
    const r = await deleteAccount(env, user, now, { who: "self" });
    if (!r) return noUser();
    return json({ ok: true, deleted: true, ...r });
  } catch (err) {
    if (err instanceof DeleteBlocked) {
      return json({ error: "your plan could not be cancelled just now, so nothing was deleted; try again in a moment",
                    reason: "billing_unavailable" }, 502);
    }
    throw err;
  }
};

const meUsage: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  let [{ state }, sub] = await Promise.all([loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now), liveSub(env.DB, user)]);
  // An account that confirmed its e-mail before the free trial existed (2026-12-08) starts its trial
  // here, so nobody is locked out at once (src/trial.ts; same rules as at sign-in).
  if (state.hasEmail && (state.trialStartedAt ?? null) === null && !state.trialEndedReason && !passActive(state, now)) {
    if ((await startTrialIfEligible(env.DB, user, now, deviceFrom(req))) !== "skipped") {
      ({ state } = await loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now));
    }
  }
  // The trial interview's latest room, only while a claimed interview might be given back.
  const last = (state.trialInterviewAt ?? null) !== null && trialActive(state, now) && !passActive(state, now)
    ? await latestTrialSession(env.DB, user) : null;
  const st = status(state, now, env, last);
  // `subscription`: whether a renewing plan renews and when (null for free and for one-time passes).
  return json({ plan: st.tier, ...st, subscription: subView(sub, passActive(state, now) ? state.plan : null) });
};

const llmComplete: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const period = periodOf(nowMs);
  const day = dayOf(nowMs);
  const b = await body(req);
  // (security batch 2) Only the content blocks the app sends (src/messages.ts): an image or document
  // block, above all one with a URL source, is billed upstream far past what is measured here.
  let messages: Message[] | null;
  try {
    messages = checkMessages(b.messages);
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400);
    throw e;
  }
  // (2026-12-17) A file attached in Maud's chat (src/documents.ts): size per call and per day, never
  // with tools, never on help answers. Checked before anything else is counted or sent.
  const purposeIn = String(b.purpose ?? "").trim().toLowerCase();
  const docRefusal = await checkDocuments(env.DB, env, user, now, b, {
    help: purposeIn === HELP_PURPOSE, tools: Array.isArray(b.tools) && b.tools.length > 0, purpose: purposeIn });
  if (docRefusal) return json(docRefusal.body, docRefusal.status);
  // Maud's help answers: free for every account, counted per Chicago day, never metered here.
  if (purposeIn === HELP_PURPOSE) return helpComplete(req, env, user, b, messages, now, nowMs);
  // (2026-12-24) Autofill's look at one stubborn box: one PNG of that box (src/images.ts), checked
  // and counted before anything is metered or sent
  let image: CheckedImage | null;
  try {
    image = checkImage(b.image, { purpose: purposeIn, messages: !!(messages && messages.length), tools: Array.isArray(b.tools) && b.tools.length > 0 });
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400);
    throw e;
  }
  const prompt = b.prompt == null ? "" : String(b.prompt);
  // Tool use (src/tools.ts): the app's own tools, a tool_choice and a system prompt as cached
  // text blocks. Checked before anything is metered or sent; a caller that sends none of them
  // gets exactly the old request and the old answer.
  let ta: ToolArgs;
  try {
    ta = toolArgs(b);
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400);
    throw e;
  }
  const system = ta.system;
  // Estimate the input up front so one oversized prompt or history cannot blow past a capped plan
  // on the company key; the plain check only sees usage AFTER the spend. The tool definitions are
  // input too, so they count. By the kind of character (src/messages.ts estimateTokens), so digits,
  // symbols, or a Chinese or Japanese prompt are not held at a quarter of what they cost.
  const estTokens = estimateTokens(prompt) + ta.tokens + messagesTokens(messages) + (image ? image.tokens : 0);
  const { state, freePoolTokens, freePoolCap } = await loadState(env.DB, user, period, day, now);
  // The app names what a call is for in `purpose`; anything else is tailoring. The apply agent is
  // paid only. Maud (the Orb chat), Autofill and assisted apply come with a paid plan or a RUNNING
  // trial (owner decision 2026-12-08: the trial is the whole app, with caps); a trial resume that is
  // only finishing in its grace window does not reopen them. Credit (2026-12-09) pays for tailored
  // resumes and their edits, and Maud's chat about them on the tokens each one bought; it never
  // unlocks Autofill, assisted apply or the apply agent.
  const purpose = String(b.purpose ?? "").trim().toLowerCase();
  const paid = passActive(state, now);
  const trialOn = trialActive(state, now);
  const chat = CHAT_PURPOSES.has(purpose);
  const creditChat = chat && (state.creditTokens ?? 0) > 0;
  // `purpose` is the app's own word and may be missing, so the tools decide too: without a paid plan
  // only the resume chat's own tools run.
  const agentTools = (ta.tools ?? []).some((t) => !RESUME_CHAT_TOOLS.has(t.name));
  if (((PAID_ONLY_PURPOSES.has(purpose) || agentTools) && !paid) ||
      (TRIAL_OK_PURPOSES.has(purpose) && !paid && !trialOn && !creditChat)) {
    return json({ error: PAID_ONLY_MESSAGE, reason: "paid_only", tier: tierFor(state, now), access: accessOf(state, now) }, 402);
  }
  // The output the call may produce: what the caller asks, never more than the server's maximum for
  // this purpose. A value Python's int() would refuse is a bad request (it never reaches the model).
  let wantOut: number;
  try {
    wantOut = pyInt(b.max_tokens) || DEFAULT_MAX_OUTPUT_TOKENS;
  } catch {
    return json({ error: "max_tokens must be a whole number" }, 400);
  }
  wantOut = Math.max(1, Math.min(wantOut, maxOutputTokens(purpose)));
  const estIn = Math.max(1, Math.floor(estTokens));
  // A call with no known purpose is tailoring as far as the label goes; the trial's reserve rule
  // then decides from the server's record of a resume being made (requireLlm), so a label cannot
  // move a call off the chat's share of the trial.
  const tailoring = !PAID_ONLY_PURPOSES.has(purpose) && !TRIAL_OK_PURPOSES.has(purpose);
  const opts = { chat, tailoring, noTrial: TRIAL_OK_PURPOSES.has(purpose) && !paid && !trialOn };
  const quota = (e: QuotaExceeded) =>
    json({ error: e.message, reason: e.reason, tier: tierFor(state, now), access: accessOf(state, now) }, 402);
  let funding: LlmFunding;
  try {
    // In the trial, Maud may not spend the AI kept for the resumes left (trial_chat_used). Outside a
    // running trial her chat is never paid by the trial's grace window, only by credit tokens.
    // The check counts the input AND the output the call may produce; when only the input fits,
    // the output is lowered to what is left below.
    try {
      funding = requireLlm(state, now, estIn + wantOut, opts);
    } catch (e) {
      if (!(e instanceof QuotaExceeded)) throw e;
      try {
        funding = requireLlm(state, now, estIn, opts);
      } catch (e2) {
        // Reading the resume a person adds is part of making one, though no resume is being made
        // yet (2026-12-26): a small plain call may use the resumes' share, a few times a day. The
        // trial's whole pool still bounds it (requireLlm with tailoring off checks only that).
        if (!(e2 instanceof QuotaExceeded) || e2.reason !== "trial_chat_used" || !tailoring) throw e2;
        const small = !ta.tools && !messages?.length && !image && wantOut <= READ_FILE_MAX_OUTPUT && estIn <= READ_FILE_MAX_INPUT;
        if (!small) throw e2;
        funding = requireLlm(state, now, estIn + wantOut, { ...opts, tailoring: false });
        if (!(await takeAll(env.DB, [{ key: `readfile:${await sha256Hex(user)}`, cap: READ_FILE_CALLS_PER_DAY }], now))) throw e2;
      }
    }
  } catch (e) {
    if (e instanceof QuotaExceeded) return quota(e);
    throw e;
  }
  const plan = planFor(state, now);
  const trialPays = funding === "trial";
  const room = llmRoom(state, now, funding);
  const maxOut = Math.max(1, Math.min(wantOut, room.left - estIn));
  // The whole free tier shares a daily token budget; past it free requests get a polite "busy"
  // and paid users are untouched. Keeps a script of anonymous accounts from running up the bill.
  // The admin dashboard can lower, raise or pause (0) it without a deploy (admin_settings). Calls
  // paid from credit are paid for, so the pool neither stops nor counts them.
  const poolCap = freePoolCap ?? intVar(env.FREE_POOL_DAILY_TOKENS, 5_000_000);
  const busy = () => json({ error: "the free AI is very busy today; try again tomorrow, or get a plan",
                            reason: "free_busy", tier: tierFor(state, now) }, 503);
  if (trialPays && freePoolTokens >= poolCap) return busy();
  // Credit buys the Standard model, whatever the plan or trial underneath (2026-12-09).
  const model = funding === "credit" ? (env.TAILOR_PASS_MODEL || PASS_MODEL) : modelFor(plan, env);
  if (!env.ANTHROPIC_API_KEY) {
    // The Python broker would fall back to its FakeProvider here; a hosted broker must never
    // serve placeholder text, so say plainly that the model is not configured.
    return json({ error: "the AI service is not configured" }, 503);
  }
  // Hold the most this call can cost against what pays for it, in one guarded statement, so calls
  // running at the same moment cannot together spend past the balance. Settled to the real usage
  // after the call (and given back in full when it fails). A trial's hold is also guarded by the
  // free pool in the same atomic step (the check above only answers early from a value read before).
  if (image) {
    const refusal = await takeImage(env.DB, env as { IMAGE_DAILY?: string }, user, now, image);
    if (refusal) return json(refusal.body, refusal.status);
  }
  const hold = estIn + maxOut;
  const poolDay = trialPays ? day : null;
  const held = await reserveLlm(env.DB, user, funding, period, poolDay, hold, room.cap, trialPays ? poolCap : null);
  if (held === "pool") return busy();
  if (held !== "ok") {
    return quota(funding === "credit" ? new QuotaExceeded(CREDIT_TOKENS_USED_MESSAGE, "credit_tokens_used")
      : new QuotaExceeded(funding === "trial" ? "Your free trial's AI limit is reached. Choose a plan to keep going."
                          : "This month's AI limit is reached. It starts again next month.", "token_cap"));
  }
  let out;
  try {
    out = await complete(env.ANTHROPIC_API_KEY, {
      model, prompt, system, messages,
      maxTokens: maxOut,
      effort: b.effort,
      tools: ta.tools, toolChoice: ta.toolChoice,
      image: image ? { media_type: image.media_type, data: image.data } : null,
    });
  } catch (err) {
    await settleLlm(env.DB, user, funding, period, poolDay, hold, 0);
    return upstreamFailure(env, err, model, now);
  }
  await recordOk(env, now);
  await addSpend(env, out.cost_micro, now);
  const spent = out.input_tokens + out.output_tokens;
  // The trial's tokens count over the whole trial; credit's come off the credit tokens.
  const used = await settleLlm(env.DB, user, funding, period, poolDay, hold, spent);
  const cap = plan.llmTokenCap;
  const tokens = funding === "credit"
    ? { used: spent, cap: null, over_cap: false, credit_tokens_left: used, funded_by: funding }
    : { used, cap, over_cap: cap !== null && used > cap };
  // Tool-use callers get the content blocks and the stop reason too (llm/broker_client.py
  // BrokerLLM.agent_turn reads tool calls from them); everyone else, the same answer as before.
  if (ta.tools) return json({ text: out.text, content: out.content, stop_reason: out.stop_reason, model, tokens });
  // Why the model stopped and what it spent, so a caller can tell an empty answer cut off by
  // the token limit (reasoning used the budget) from a real one, and ask again differently.
  // ``image``: the picture was read (the app believes a look only from a broker that says so)
  return json({ text: out.text, model, tokens, stop_reason: out.stop_reason,
                usage: { input_tokens: out.input_tokens, output_tokens: out.output_tokens },
                blocks: (out.content as any[]).map((b) => String(b?.type ?? "")), ...(image ? { image: true } : {}) });
};

/** The answer to a failed model call. Logs before flattening: the client never gets the upstream
 * text (it can name the key's organization or its balance), and without the log line the only way
 * to find the cause is to rebuild the call by hand. The log never includes the key. */
async function upstreamFailure(env: Env, err: unknown, model: string, now: number): Promise<Response> {
  console.error(`llm/complete failed for model ${model}:`, err instanceof Error ? err.message : err);
  const outage = classifyUpstream(err);
  if (!outage) return json({ error: "the AI service is unavailable" }, 502);   // a bad request, not an outage
  // OUR failure (no credit, a dead key) or a passing one: a distinct, structured answer, so the
  // app never shows an upgrade for a problem that is not the person's, and the owner is told.
  await recordOutage(env, outage, now);
  const headers: Record<string, string> = {};
  const payload: Record<string, unknown> = { error: "ai_unavailable", reason: outage.reason };
  if (outage.retryAfter !== null) {
    payload.retry_after = outage.retryAfter;
    headers["Retry-After"] = String(outage.retryAfter);
  }
  return new Response(JSON.stringify(payload), { status: 503, headers: { "content-type": "application/json", ...headers } });
}

/** The shares of a day's help pool that a call from an account that is not paying counts against
 * (src/metering.ts HELP_*_SHARE). The network and the account are kept only as hashes. */
async function helpShares(req: Request, user: string, day: string, pool: number, hasEmail: boolean): Promise<Slot[]> {
  const cap = (pct: number) => Math.floor((pool * pct) / 100);
  const net = networkKey(req.headers.get("CF-Connecting-IP") || "unknown");
  return [
    { key: `helpnet:${await sha256Hex(`${day}:${net}`)}`, cap: cap(HELP_NETWORK_SHARE) },
    { key: `helpacct:${await sha256Hex(user)}`, cap: cap(HELP_ACCOUNT_SHARE) },
    ...(hasEmail ? [] : [{ key: "helpnoemail", cap: cap(HELP_NO_EMAIL_SHARE) }]),
  ];
}

/** /llm/complete with purpose "help": Maud answers a question about how the app works from the
 * help articles the app sends as its (cached) system prompt (2026-12-16). Any account may ask,
 * whatever its plan or trial state: no paywall, and nothing is taken from the trial's resumes, a
 * plan's AI or credit. HELP_DAILY_LIMIT questions per account per Chicago day, counted here in
 * one guarded statement (429 help_daily_limit past it); a call that fails is given back. Always
 * the help model (TAILOR_HELP_MODEL overrides it), at low effort, at most HELP_MAX_OUTPUT_TOKENS,
 * and never a temperature (Claude Haiku 5.5 and Sonnet 5.5 refuse one). The answer names the model
 * that wrote it, and a refusal comes back as stop_reason "refusal" with no text (Haiku 5.5 has no
 * fallback model) for the app to answer in its own words. */
async function helpComplete(req: Request, env: Env, user: string, b: Record<string, unknown>, messages: Message[] | null,
                            now: number, nowMs: number): Promise<Response> {
  let ta: ToolArgs;
  try {
    ta = toolArgs(b);
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400);
    throw e;
  }
  if (ta.tools) return json({ error: "help answers take no tools" }, 400);
  const unlimited = (env.HELP_UNLIMITED_ACCOUNTS ?? "").split(",").map((x) => x.trim()).includes(user);
  // (security batch 2) The system prompt is the server's copy of the app's help prompt (every help
  // article; src/help_prompt.ts), whatever the client sends, so the free route answers questions
  // about SponsorJobs and is not a general model on the company key. The app's own prompt is built
  // from the same files and is never personal, so current apps get the same answers. Only an
  // account in HELP_UNLIMITED_ACCOUNTS (the owner's eval account) may send its own, to grade a
  // draft prompt before it ships.
  const system = unlimited && (Array.isArray(ta.system) ? ta.system.length : ta.system) ? ta.system
    : [{ type: "text" as const, text: HELP_SYSTEM_PROMPT, cache_control: { type: "ephemeral" as const } }];
  const sysText = typeof system === "string" ? system : system.map((x) => x.text).join("");
  const prompt = b.prompt == null ? "" : String(b.prompt);
  const chars = prompt.length + sysText.length + messagesChars(messages);
  if (!prompt.trim() && !(messages && messages.length)) return json({ error: "ask a question" }, 400);
  if (chars > HELP_MAX_INPUT_CHARS) return json({ error: "the help question is too long" }, 413);
  let wantOut: number;
  try {
    wantOut = pyInt(b.max_tokens) || HELP_MAX_OUTPUT_TOKENS;
  } catch {
    return json({ error: "max_tokens must be a whole number" }, 400);
  }
  wantOut = Math.max(1, Math.min(wantOut, HELP_MAX_OUTPUT_TOKENS));
  if (!env.ANTHROPIC_API_KEY) return json({ error: "the AI service is not configured" }, 503);
  const day = chicagoDayOf(nowMs);
  // (2026-12-21) paying accounts (a plan or pay-as-you-go credit) get HELP_DAILY_LIMIT_PAID a day.
  // HELP_DAILY_LIMIT (an eval run) overrides both.
  let paid = false, hasEmail = true;
  try {
    const { state } = await loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now);
    paid = passActive(state, now) || (state.creditCents ?? 0) > 0;
    hasEmail = Boolean(state.hasEmail);
  } catch { /* the lower limit */ }
  const limit = env.HELP_DAILY_LIMIT ? intVar(env.HELP_DAILY_LIMIT, HELP_DAILY_LIMIT)
    : paid ? HELP_DAILY_LIMIT_PAID : HELP_DAILY_LIMIT;
  const used = await takeHelp(env.DB, user, day, unlimited ? Number.MAX_SAFE_INTEGER : limit);
  if (used === null) {
    return json({ error: HELP_LIMIT_MESSAGE, reason: "help_daily_limit", limit, used: limit,
                  left: 0 }, 429);
  }
  // (security batch 2) Every account's help answers together have a daily ceiling on the company key
  // (HELP_POOL_DAILY_TOKENS): the most this call can use is held first, in one guarded statement,
  // and settled to the real use after. Accounts in HELP_UNLIMITED_ACCOUNTS count too. Past the
  // ceiling the answer is the per-account limit's, word for word.
  const hold = Math.max(1, Math.floor(estimateTokens(prompt) + estimateTokens(sysText) + messagesTokens(messages))) + wantOut;
  const pool = intVar(env.HELP_POOL_DAILY_TOKENS, HELP_POOL_DAILY_TOKENS);
  // An account that is not paying also takes it from its own, its network's and (with no e-mail)
  // the no-e-mail accounts' share of the pool, in one all-or-nothing batch first.
  const shares = paid || unlimited ? [] : await helpShares(req, user, day, pool, hasEmail);
  const noon = Date.parse(`${day}T12:00:00Z`) / 1000;       // so the counters' day is the Chicago day
  const settle = async (spent: number) => {
    await settleHelpPool(env.DB, day, hold, spent);
    await giveBack(env.DB, shares, noon, hold - spent);
  };
  const shared = await takeAll(env.DB, shares, noon, hold);
  if (!shared || !(await reserveHelpPool(env.DB, day, hold, pool))) {
    if (shared) await giveBack(env.DB, shares, noon, hold);
    await returnHelp(env.DB, user, day);
    return json({ error: HELP_LIMIT_MESSAGE, reason: "help_daily_limit", limit, used: limit, left: 0 }, 429);
  }
  const model = helpModel(env);
  let out;
  try {
    out = await complete(env.ANTHROPIC_API_KEY, { model, prompt, system, messages,
                                                   maxTokens: wantOut, effort: "low" });
  } catch (err) {
    await returnHelp(env.DB, user, day);
    await settle(0);
    return upstreamFailure(env, err, model, now);
  }
  await settle(out.input_tokens + out.output_tokens);
  await recordOk(env, now);
  await addSpend(env, out.cost_micro, now);
  await addHelpTokens(env.DB, user, day, out.input_tokens, out.output_tokens);
  return json({ text: out.text, model, stop_reason: out.stop_reason,
                usage: { input_tokens: out.input_tokens, output_tokens: out.output_tokens },
                help: { used, limit, left: Math.max(0, limit - used) } });
}

const llmPackage: Handler = async ({ req, env, now, nowMs }) => {
  // Called ONCE at the start of a tailoring run on the bundled AI; one run is one package. A paid
  // plan takes it from the period's balance; the free trial from its 3 (a resume counts when it
  // starts, finished or not). When neither has one left, credit pays (owner decision 2026-12-09):
  // CREDIT_RESUME_CENTS from the wallet, which buys CREDIT_RESUME_TOKENS of AI on the Standard model
  // for this resume, its edits and chat about it. Otherwise 402 out_of_credit.
  const user = await identify(req, env);
  if (!user) return noUser();
  const period = periodOf(nowMs);
  const { state } = await loadState(env.DB, user, period, dayOf(nowMs), now);
  const access = accessOf(state, now);
  const tier = tierFor(state, now);
  let cause: string;
  if (access === "paid") {
    const taken = await takePassPackage(env.DB, user, now, period);
    if (taken !== null) {
      return json({ model: modelFor(planFor(state, now), env), packages_left: packagesLeft({ ...state, passPackages: taken }, now),
                    tier, access, trial: trialView(state, now), credit: creditView(state) });
    }
    cause = "package_limit";
  } else {
    const used = access === "trial" ? await takeTrialPackage(env.DB, user, now, trialCaps(state)) : null;
    if (used !== null) {
      const after = { ...state, trialResumesUsed: used, trialLastPackage: now };
      return json({ model: modelFor(planFor(state, now), env), packages_left: packagesLeft(after, now), tier,
                    access: accessOf(after, now), trial: trialView(after, now), credit: creditView(state) });
    }
    const after = access === "trial" ? { ...state, trialResumesUsed: Math.max(state.trialResumesUsed ?? 0, trialCaps(state).resumes) } : state;
    cause = previewRefusal(after, now).reason;
  }
  // None left from a plan or the trial: credit pays, if the wallet holds enough.
  const left = await spendCredit(env.DB, user, CREDIT_RESUME_CENTS, now, { tokens: CREDIT_RESUME_TOKENS });
  const after: AccountState = access === "trial" ? { ...state, trialResumesUsed: Math.max(state.trialResumesUsed ?? 0, trialCaps(state).resumes) } : state;
  if (left !== null) {
    const paidState = { ...after, creditCents: left, creditTokens: (state.creditTokens ?? 0) + CREDIT_RESUME_TOKENS };
    return json({ model: env.TAILOR_PASS_MODEL || PASS_MODEL, packages_left: 0, tier, access: accessOf(after, now),
                  trial: trialView(after, now), paid_with: "credit", credit: creditView(paidState) });
  }
  return outOfCredit(env, user, after, now, "resume", cause, { tier, packages_left: 0, trial: trialView(after, now) });
};

/** The 402 when nothing pays (2026-12-09): reason "out_of_credit" with what it was for, the wallet
 * and the price, so the app can offer credit and the plans. `cause` keeps the reason this would have
 * had before credit existed (package_limit, trial_ended, no_interviews, trial_interview_used, ...),
 * so the app can still say which allowance ran out. An account without a confirmed e-mail cannot buy
 * credit (or a plan) before signing in, so it gets that older answer unchanged. */
async function outOfCredit(env: Env, user: string, s: AccountState, now: number, what: "resume" | "interview" | "recorded",
                           cause: string, extra: Record<string, unknown>): Promise<Response> {
  const access = accessOf(s, now);
  if (!s.hasEmail) {
    const message = ({
      package_limit: "this pass's tailored packages are used up",
      no_interviews: "this plan's live interviews are used up",
      pass_required: "live interviews come with a paid plan",
      trial_interview_used: "Your free trial's live interview is used. Choose a plan to keep going.",
      recorded_limit: "this month's recorded practice interviews are used",
      trial_recorded_used: "this month's free recorded practice interview is used",
    } as Record<string, string>)[cause] ?? previewRefusal(s, now).message;
    return json({ error: message, reason: cause, access, ...extra }, 402);
  }
  const wallet = await walletOf(env.DB, user, now);
  const price = what === "resume" ? CREDIT_RESUME_CENTS : what === "recorded" ? CREDIT_RECORDED_CENTS : CREDIT_INTERVIEW_CENTS;
  // An invited tester (src/testers.ts) is never offered credit or a plan. A test that is over (its
  // days or its resumes) is thanked ("Your test is complete"); a running test says what it has used
  // up (reason "tester_limit"). The app offers "Send feedback" for both.
  const tv = trialView(s, now);
  if (tv.tester && !passActive(s, now)) {
    if (tv.state === "ended" && (tv.ended_reason === "time" || tv.ended_reason === "resumes")) {
      const e = previewRefusal(s, now);
      return json({ error: e.message, reason: e.reason, cause, access, tester: true, ...extra }, 402);
    }
    if (tv.state === "active") {
      const used = what === "resume" ? "You've used your tailored resumes for this test."
                 : what === "recorded" ? "You've used your recorded interviews for this test."
                 : "You've used your live interview for this test.";
      return json({ error: used, reason: TESTER_LIMIT, what, cause, access, tester: true, ...extra }, 402);
    }
  }
  const paid = passActive(s, now);
  const ended = trialView(s, now).ended_reason;
  const error = what === "resume"
    ? (paid ? "This month's tailored resumes are used. Add credit to tailor more."
       : ended === "paid_before" ? "Your subscription was cancelled. Renew or add credit to keep going."
       : trialActive(s, now) ? "Add credit or choose a plan to tailor more resumes."
       : "Your free trial has ended. Add credit or choose a plan to keep going.")
    : what === "recorded"
    ? (paid ? "This month's recorded practice interviews are used. Add credit for another one."
       : cause === "trial_recorded_used" ? "Your free trial's recorded practice interview is used. Add credit or choose a plan to keep going."
       : ended === "paid_before" ? "Your subscription was cancelled. Renew or add credit for a recorded practice interview."
       : "Add credit or choose a plan for a recorded practice interview.")
    : (paid ? "This plan's live interviews are used. Add credit for another one."
       : cause === "trial_interview_used" ? "Your free trial's live interview is used. Add credit or choose a plan to keep going."
       : ended === "paid_before" ? "Your subscription was cancelled. Renew or add credit for a live interview."
       : "Add credit or choose a plan for a live interview.");
  return json({ error, reason: "out_of_credit", what, balance_cents: wallet.cents, price_cents: price, cause, access,
                ...extra, credit: creditView({ ...s, creditCents: wallet.cents, creditNextExpiry: wallet.next }) }, 402);
}

/** A running tester's allowance for this is used (outOfCredit): no credit, no plans. */
export const TESTER_LIMIT = "tester_limit";

/** The hourly cron (wrangler.jsonc) that also sends the trial reminders; the other runs only sweep. */
const REMINDER_CRON = "17 * * * *";

/** What /llm/complete's optional `purpose` names that only a paid plan includes: the apply agent. */
const PAID_ONLY_PURPOSES = new Set(["agent"]);
/** Purposes a paid plan or a running free trial includes: Maud (the Orb chat), Autofill, assisted apply. */
const TRIAL_OK_PURPOSES = new Set(["orb", "chat", "autofill", "apply"]);

/** POST /interview/recorded (no body): count ONE scored recorded practice interview (Round 1).
 * What pays, in order:
 *  1. the month's allowance: the free trial's 1 a calendar month, a renewing plan's own number
 *     (Student and Standard 20, Pro 40, owner decision 2026-12-10), counted in one guarded
 *     statement. 200 {recorded_left, tier} (+ recorded_total and month_reset on a plan), as before;
 *  2. none left, or no plan or trial at all (pay as you go, a lapsed plan): credit (owner decision
 *     2026-12-23), CREDIT_RECORDED_CENTS from the wallet, which buys CREDIT_RECORDED_TOKENS of AI
 *     for its questions, scoring and report card. 200 {recorded_left: 0, tier, paid_with: "credit",
 *     credit} (+ recorded_total and month_reset on a plan);
 *  3. not enough credit: 402 out_of_credit with what "recorded" (outOfCredit), cause recorded_limit
 *     (a plan's month), trial_recorded_used (the trial's) or the preview's reason.
 * The app calls it when the interview is scored while an allowance pays, and when it STARTS
 * (before the questions are written) when /me/usage shows none left, so the tokens credit buys
 * are there for the first model call; it never calls it twice for one interview. Only the retired
 * one-time passes are unlimited: nothing is counted and recorded_left is null. */
const interviewRecorded: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const period = periodOf(nowMs);
  const { state } = await loadState(env.DB, user, period, dayOf(nowMs), now);
  const tier = tierFor(state, now);
  if (recordedLeft(state, now) === null) return json({ recorded_left: null, tier });
  const paid = passActive(state, now);
  const allowance = recordedAllowance(state, now) ?? 0;
  const month = paid ? { recorded_total: allowance, month_reset: monthResets(nowMs) } : {};
  let cause: string;
  if (accessOf(state, now) === "preview") {
    cause = previewRefusal(state, now).reason;
  } else {
    const used = await takeRecorded(env.DB, user, period, allowance);
    if (used !== null) return json({ recorded_left: recordedLeft({ ...state, recordedUsed: used }, now), tier, ...month });
    cause = paid ? "recorded_limit" : "trial_recorded_used";
  }
  // None left from a plan or the trial: credit pays, if the wallet holds enough.
  const bal = await spendCredit(env.DB, user, CREDIT_RECORDED_CENTS, now, { tokens: CREDIT_RECORDED_TOKENS });
  if (bal !== null) {
    const after = { ...state, creditCents: bal, creditTokens: (state.creditTokens ?? 0) + CREDIT_RECORDED_TOKENS };
    return json({ recorded_left: 0, tier, ...month, paid_with: "credit", credit: creditView(after) });
  }
  return outOfCredit(env, user, state, now, "recorded", cause, { tier, recorded_left: 0, ...month });
};

/** The app calls this ONCE when a project build STARTS (Projects tab). A paid plan includes that
 * many a calendar month (Plan.projectBuilds: Student and Standard 3, Pro 6, owner decision
 * 2026-12-10), and the free trial 1 of its own (not one of its 3 resumes), counted here in one
 * guarded statement, with a `claim` the app keeps so a build that fails before making any files is
 * given back (/projects/build/return). 402 build_limit when used up, with the total and the day it
 * resets (and `access: "trial"` on the trial, so the app offers the plans). Everywhere else (pay as
 * you go, the preview, the retired passes) nothing is counted here: {counted: false, builds_left:
 * null}, and the app counts the build as one tailored resume (/llm/package), as before. */
const projectBuild: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const period = periodOf(nowMs);
  const { state } = await loadState(env.DB, user, period, dayOf(nowMs), now);
  const tier = tierFor(state, now);
  const left = buildsLeft(state, now);
  if (left === null) return json({ counted: false, builds_left: null, tier });
  const total = planFor(state, now).projectBuilds ?? 0;
  const resets = monthResets(nowMs);
  const took = await takeBuild(env.DB, user, period, total, now);
  if (took === null) {
    if (!passActive(state, now)) {
      return json({ error: "the free trial's project build is used", reason: "build_limit", tier, access: "trial",
                    builds_left: 0, builds_total: total }, 402);
    }
    return json({ error: "this month's project builds are used", reason: "build_limit", tier,
                  builds_left: 0, builds_total: total, month_reset: resets }, 402);
  }
  return json({ counted: true, claim: took.claim, builds_left: Math.max(0, total - took.used), builds_total: total,
                month_reset: resets, tier });
};

/** Give back a counted project build that failed before making any files: once per claim, only
 * the account that started it, within a few hours, into the month it was counted in. */
const projectBuildReturn: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const b = await body(req);
  const claim = typeof b.claim === "string" ? b.claim.slice(0, 64) : "";
  const returned = await returnBuild(env.DB, user, claim, now);
  const { state } = await loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now);
  return json({ returned, builds_left: buildsLeft(state, now) });
};

/** The app calls this ONCE per application when the apply agent steps in after the fast
 * Autofill (required fields still empty, more pages, or a job page instead of the form). Each
 * paid plan includes that many a calendar month (Plan.agentFinishes: Student 40, Standard 60),
 * counted here in one guarded statement. 402 finish_limit when used up: the app then keeps to the
 * fast Autofill and says when it resets. Autofill alone is never counted. Without a paid plan
 * (the free trial too, 2026-12-08): 402 paid_only. */
const applyFinish: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const period = periodOf(nowMs);
  const { state } = await loadState(env.DB, user, period, dayOf(nowMs), now);
  const tier = tierFor(state, now);
  const limit = planFor(state, now).agentFinishes;
  const resets = monthResets(nowMs);
  // Paid only, also in the free trial (2026-12-08).
  if (!passActive(state, now)) {
    return json({ error: "The apply agent comes with a paid plan.", reason: "paid_only", tier,
                  finishes_left: 0, finishes_limit: 0, finishes_reset: resets }, 402);
  }
  const used = await takeFinish(env.DB, user, period, limit);
  if (used === null) {
    return json({ error: "this month's agent finishes are used up", reason: "finish_limit", tier,
                  finishes_left: 0, finishes_limit: limit, finishes_reset: resets }, 402);
  }
  return json({ finishes_left: Math.max(0, limit - used), finishes_limit: limit, finishes_reset: resets, tier });
};

/** Where Autofill and the apply agent stop (src/stoplog.ts): a small batch of events from the app.
 * Account token required. Fields the event does not list are dropped, texts are cut and cleaned,
 * at most 50 an request and 300 rows an account a day; 200 with what was kept. */
const autofillEvents: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const b = await body(req);
  const events = Array.isArray(b.events) ? (b.events as unknown[]) : [];
  const r = await storeEvents(env.DB, user, events, now, dayOf(nowMs));
  return json({ ok: true, ...r });
};

// ---- live interviews on the company Tavus key (ported from backend/broker.py) ---------------- //

const avatarOff = () => json({ error: "live interviews are not configured" }, 503);

/** Mint one private interview room. A paid plan: only an interview that can FINISH starts, so the
 * pass remainder plus purchased credits must cover a full 20 minutes, and Tavus is told to end the
 * call one minute later, a hard stop that does not depend on the app's heartbeats. The free trial
 * (owner decision 2026-12-08): ONE interview of 5 minutes, claimed in one guarded statement, with
 * Tavus's hard stop at 6 minutes; it never touches a balance. */
const avatarStart: Handler = async ({ req, env, now, nowMs }) => {
  if (!env.TAVUS_API_KEY) return avatarOff();
  const user = await identify(req, env);
  if (!user) return noUser();
  const { state } = await loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now);
  let left = avatarSecondsLeft(state, now);
  const who = { tier: tierFor(state, now), access: accessOf(state, now) };
  let trial = false;
  let paidWithCredit = false;
  // What a failed room gives back: the claim before this one (a give-back's, or a new one's).
  let prevClaim: { at: number | null; retries: number; fresh?: boolean } | null = null;
  const caps = trialCaps(state);                  // the free trial's, or a tester's (src/testers.ts)
  if (left < INTERVIEW_SECONDS) {
    const active = passActive(state, now);
    let cause = active ? "no_interviews" : "pass_required";
    if (!active && trialActive(state, now)) {
      // The trial's interview (a tester's: as many as the settings allow). The claim is the check: a
      // second start, even at the same moment, finds it taken. A used one comes back when its call
      // counted under a minute and is over (at most twice): that also covers an app that crashed and
      // never called end. A give-back is used before a new interview.
      const at = state.trialInterviewAt ?? null;
      const retries = state.trialInterviewRetries ?? 0;
      let claimed = false;
      if (at !== null && trialInterviewGiveBack(state, await latestTrialSession(env.DB, user), now)) {
        claimed = await retakeTrialInterview(env.DB, user, now, at, retries, caps);
        if (claimed) prevClaim = { at, retries };
      }
      if (!claimed && trialInterviewsUsed(state) < caps.interviews) {
        claimed = await takeTrialInterview(env.DB, user, now, caps);
        if (claimed) prevClaim = { at, retries, fresh: true };
      }
      if (claimed) trial = true;
      else cause = "trial_interview_used";
    }
    if (!trial) {
      // Neither the plan (with any pack seconds) nor the trial gives a whole interview: credit pays
      // for one (2026-12-09), added to the account's credit seconds. If the room then cannot be
      // made, those seconds simply stay for the next start: nothing paid for is lost.
      const bal = await spendCredit(env.DB, user, CREDIT_INTERVIEW_CENTS, now, { seconds: INTERVIEW_SECONDS });
      if (bal === null) return outOfCredit(env, user, state, now, "interview", cause, { tier: who.tier, remaining: left });
      left += INTERVIEW_SECONDS;
      paidWithCredit = true;
    }
  }
  // A paid interview's whole length is held from the balance now, before the room exists; what the
  // call does not use goes back when it ends (store.settleAvatar). Two starts at once cannot both
  // take the same seconds.
  let hold: AvatarHold | null = null;
  if (!trial) {
    hold = await holdAvatar(env.DB, user, INTERVIEW_SECONDS, now);
    if (!hold) {
      return json({ error: "this plan's live interviews are used up", reason: "no_interviews", ...who, remaining: 0 }, 402);
    }
  }
  const ctx = (await body(req)).context;
  const c = ctx && typeof ctx === "object" ? (ctx as Record<string, unknown>) : {};
  try {
    const conv = await createConversation(env.TAVUS_API_KEY, {
      faceId: env.TAVUS_FACE_ID, palId: env.TAVUS_PAL_ID,
      context: String(c.prompt ?? "").slice(0, 20_000), greeting: String(c.greeting ?? "").slice(0, 600),
      name: `SponsorJobs mock interview (${user})`,
      maxCallSeconds: trial ? trialCallSafety(caps.interviewSeconds) : CALL_SAFETY_SECONDS,
    });
    if (!conv.conversationId || !conv.url) throw new Error("tavus returned no room");
    await recordAvatarSession(env.DB, conv.conversationId, user, now, trial, hold, caps.interviewSeconds);
    const room = { session_url: conv.url, token: conv.token, provider_session_id: conv.conversationId };
    if (trial) return json({ remaining: caps.interviewSeconds, ...room, trial: true, max_seconds: caps.interviewSeconds });
    return json(paidWithCredit ? { remaining: left, ...room, paid_with: "credit" } : { remaining: left, ...room });
  } catch (err) {
    console.error("avatar start failed:", err instanceof Error ? err.message : err);
    // No room was made: the trial's interview is given back, so the person can try again.
    if (trial) await releaseTrialInterview(env.DB, user, now, prevClaim);
    if (hold) await releaseAvatarHold(env.DB, user, hold);
    return json({ error: "the interview service is unavailable" }, 502);
  }
};

/** The app pings with the seconds elapsed since its last ping; the balance is drawn down and the
 * app is told to stop the moment it reaches zero (no overage). */
const avatarHeartbeat: Handler = async ({ req, env, now }) => {
  if (!env.TAVUS_API_KEY) return avatarOff();
  const user = await identify(req, env);
  if (!user) return noUser();
  const b = await body(req);
  let seconds: number;
  try { seconds = Math.max(0, pyInt(b.seconds)); } catch { return json({ error: "bad seconds" }, 400); }
  seconds = Math.min(seconds, INTERVIEW_SECONDS);
  // With the interview named, charge it at most 20 minutes in total: the polite wrap-up after
  // 20:00 is on us, and the person is never told to stop mid-answer because of it.
  const id = String(b.conversation_id ?? "").trim();
  const tr = id ? await sessionTrial(env.DB, id, user) : null;
  if (tr?.trial) {
    // The free trial's (or a tester's) interview: no balance is drawn down. Its seconds are counted
    // on the session only, and the app is told to stop once they pass Tavus's own hard stop (the
    // room's length plus a minute: 6 minutes for the trial's 5).
    const stopAt = trialCallSafety(tr.maxSeconds);
    const used = await chargeableSeconds(env.DB, id, user, seconds, stopAt);
    return json({ remaining: Math.max(0, tr.maxSeconds - used), stop: used >= stopAt, charged: 0, trial: true });
  }
  if (id) {
    const h = await sessionHold(env.DB, id, user);
    if (!h) return json({ error: "not found" }, 404);
    const after = await chargeableSeconds(env.DB, id, user, seconds, INTERVIEW_SECONDS);
    seconds = Math.max(0, after - h.used);
    if (h.held > 0) {
      // Its time was held when the room was made: the heartbeat only counts it (the room is settled
      // when it ends). What is left: the balance, plus what this room has not counted yet. A room
      // the server already ended is told to stop.
      const remaining = (await avatarBalance(env.DB, user, now)) + (h.settled ? 0 : Math.max(0, h.held - after));
      return json({ remaining, stop: h.settled === 1, charged: h.settled ? 0 : seconds });
    }
  }
  const remaining = await consumeAvatar(env.DB, user, seconds, now);
  return json({ remaining, stop: remaining <= 0 && !id, charged: seconds });
};

/** End the conversation and hand its transcript back to the app that started it, for scoring on
 * the person's machine. Nothing is kept here. The transcript can lag the end by a few seconds, so
 * an empty list means "ask again shortly", not "no interview". */
const avatarEnd: Handler = async ({ req, env, now }) => {
  if (!env.TAVUS_API_KEY) return avatarOff();
  const user = await identify(req, env);
  if (!user) return noUser();
  const id = String((await body(req)).conversation_id ?? "").trim();
  if (!id || (await avatarSessionOwner(env.DB, id)) !== user) return json({ error: "not found" }, 404);
  try { await endConversation(env.TAVUS_API_KEY, id); } catch { /* already over: still read it */ }
  // Settle the room from the server's clock: from when it was made to now (store.settleAvatar).
  await settleAvatar(env.DB, id, now, "app");
  try {
    return json({ transcript: await transcript(env.TAVUS_API_KEY, id) });
  } catch (err) {
    console.error("avatar transcript failed:", err instanceof Error ? err.message : err);
    return json({ transcript: [] });
  }
};

// ---- phase 2: answered as the Python broker answers when the feature is not configured -------- //

const off = (error: string, status = 503): Handler => () => json({ error }, status);

// ---- Stripe billing (ported from backend/broker.py; logic in billing.ts) ---------------------- //
//
// Billing is ON only with a Stripe secret key and at least one plan or pass price (backend/server.py
// build_billing). Until then every route answers exactly as before: offers/packs list nothing on
// sale and checkout/webhook say 503 "billing is not configured".

const billingOff = () => json({ error: "billing is not configured" }, 503);

/** Wrap a handler that needs billing configured; otherwise the "not configured" 503. */
const withBilling = (h: (c: Ctx, b: Billing) => Promise<Response>): Handler => (c) => {
  const b = billingFrom(c.env);
  return b ? h(c, b) : billingOff();
};

/** What is on sale and where the caller stands: {plans, price_tier, student, subscription,
 * passes, packs, credit_packs, current}. `plans` lists every tier of the renewing plans on sale
 * (Student, Standard, Pro); `price_tier` is the one this caller would be charged for Student or
 * Standard ("student" only with a valid student check). `credit_packs` (2026-12-09) is shown to every
 * caller, signed in or not, a plan or not; `current.credit` is the caller's wallet. Packs are listed
 * only while the caller has an active plan or pass, and none is sold since 2026-12-09. `passes` lists the
 * retired one-time passes for older app versions while their prices are still set. Without a user,
 * current/student/subscription are null and packs are empty. With billing off nothing is on sale,
 * but current is still filled, so the app's plans panel shows the current tier. */
const billingOffers: Handler = async ({ req, env, now, nowMs }) => {
  const user = await identify(req, env);
  const b = billingFor(env, user);
  let current = null, student = null, subscription = null;
  let packs: ReturnType<typeof offeredPacks> = [];
  if (user) {
    const [{ state }, srow, sub] = await Promise.all([
      loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now), studentRow(env.DB, user), liveSub(env.DB, user)]);
    const st = status(state, now, env);
    current = { tier: st.tier, pass_until: st.pass_until, interviews_left: st.interviews_left,
                packages_left: st.packages_left, credit: st.credit };
    student = studentStatus(srow, now);
    subscription = subView(sub, passActive(state, now) ? state.plan : null);
    if (b && passActive(state, now)) packs = offeredPacks(b);
  }
  return json({ plans: b ? offeredPlans(b) : [], price_tier: student?.eligible ? "student" : "standard",
                student, subscription, passes: b ? offeredPasses(b) : [], packs,
                credit_packs: b ? offeredCreditPacks(b) : [], current });
};

/** The extra-interview packs on sale (never expire). Buying one still needs an active pass. */
const billingPacks: Handler = async ({ req, env }) => {
  const b = billingFor(env, await identify(req, env));
  return json({ packs: b ? offeredPacks(b) : [] });
};

/** Buying needs a signed-in account (an e-mail), so the purchase can be restored on any device and
 * Stripe can prefill the checkout. The e-mail, or the 401 to answer instead. */
async function buyerEmail(env: Env, user: string): Promise<string | Response> {
  return (await emailOf(env.DB, user)) ?? json({ error: "sign in first", reason: "sign_in_required" }, 401);
}

const checkoutFailed = (what: string, err: unknown) => {
  // Stripe/network failure: fail clean and never leak the detail to the client (logged here).
  console.error(`${what} checkout failed:`, err instanceof Error ? err.message : err);
  return json({ error: "could not start checkout" }, 502);
};

/** The product id in /billing/{passes|packs}/<id>/checkout (a malformed escape is left raw; it
 * then simply matches no product and answers 400). */
function productId(req: Request): string {
  const seg = new URL(req.url).pathname.split("/")[3] ?? "";
  try { return decodeURIComponent(seg); } catch { return seg; }
}

const alreadySubscribed = () => json({ error: "you already have a plan; cancel it or let it end first",
                                      reason: "already_subscribed" }, 409);

/** Is the period running now paid for? users.paid_until is the last paid renewal's end (0 on an
 * account last granted before it was kept: then the end of its access). */
async function periodPaid(db: D1Database, user: string, now: number): Promise<boolean> {
  const u = await db.prepare("SELECT paid_until, pass_until FROM users WHERE user = ?").bind(user)
    .first<{ paid_until: number; pass_until: number }>();
  return (u?.paid_until || u?.pass_until || 0) > now;
}

/** Buy a renewing plan: {interval: "monthly" | "quarterly", consent: true, tier?: "pro"}. The client
 * names the interval, and "pro" when it wants Pro (2026-12-09, monthly only, never student-priced);
 * otherwise the price tier (student or standard) is picked HERE from the stored student check.
 * `consent` must be true: the app shows the price, the interval, that it renews until cancelled and
 * how to cancel next to an explicit checkbox, and only a ticked box sends true. One running plan
 * per account. */
const billingSubscribe = withBilling(async ({ req, env, now }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  if (!billingFor(env, user)) return billingOff();       // test mode, not a named tester
  const email = await buyerEmail(env, user);
  if (email instanceof Response) return email;
  const bd = await body(req);
  const interval = String(bd.interval ?? "") as Interval;
  // Only the intervals on sale: every 3 months is refused unless SELL_QUARTERLY=1 (2026-11-25).
  if (!INTERVALS.includes(interval)) return json({ error: "pick a plan first", reason: "bad_interval" }, 400);
  if (!soldIntervals(env).includes(interval)) {
    return json({ error: "that plan is not on sale", reason: "not_on_sale" }, 400);
  }
  if (bd.consent !== true) {
    return json({ error: "agree to the renewal terms first", reason: "consent_required" }, 400);
  }
  if (await liveSub(env.DB, user)) return alreadySubscribed();
  const tier: Tier = bd.tier === "pro" ? "pro" : studentEligible(await studentRow(env.DB, user), now) ? "student" : "standard";
  const plan = subscriptionPlan(tier, interval);
  try {
    return json({ url: await subscriptionCheckoutUrl(b, user, plan, email, now, await customerOf(env.DB, user)), plan });
  } catch (err) {
    if (err instanceof UnknownProduct) return json({ error: "that plan is not on sale", reason: "not_on_sale" }, 400);
    return checkoutFailed("plan", err);
  }
});

const noPlan = () => json({ error: "there is no plan to change", reason: "no_subscription" }, 404);

const stripeFailed = (what: string, err: unknown) => {
  console.error(`${what} failed:`, err instanceof Error ? err.message : err);
  return json({ error: "billing is unavailable right now; try again in a moment" }, 502);
};

/** Cancel renewal in one call: the plan stays until the end of the paid period, then ends. */
const billingCancel = withBilling(async ({ req, env, now }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  const row = await liveSub(env.DB, user);
  if (!row) return noPlan();
  try {
    return json({ subscription: subView(await setCanceling(env, b, row, true, now)) });
  } catch (err) {
    return stripeFailed("cancel", err);
  }
});

/** Undo a cancellation while the paid period is still running: the plan renews again. The renewal
 * it brings back passes the student check like any other: a student price whose school check will
 * have run out by then renews at the Standard price (subscriptions.endLapsedStudentPrice). */
const billingResume = withBilling(async ({ req, env, now }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  if (!billingFor(env, user)) return billingOff();       // test mode, not a named tester
  const row = await liveSub(env.DB, user);
  if (!row) return noPlan();
  try {
    const after = await setCanceling(env, b, row, false, now);
    if (!after) return json({ subscription: null });
    const renews = await endLapsedStudentPrice(env, b, after, user, after.plan, after.current_period_end || now, now);
    return json({ subscription: subView(renews === after.plan ? after : await subById(env.DB, after.id)) });
  } catch (err) {
    return stripeFailed("resume", err);
  }
});

/** Switch a running plan to another tier of the same interval: {tier: "student" | "standard" | "pro"}
 * (Pro since 2026-12-09; monthly only, so a quarterly plan cannot move to it). Up or down is by price
 * (subscriptions.switchIsUp). Student needs a current school email check, as at checkout. Not while the plan is set to end
 * (renew it first). A card declined for the prorated difference leaves the plan as it was. */
const billingSwitch = withBilling(async ({ req, env, now, nowMs }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  if (!billingFor(env, user)) return billingOff();       // test mode, not a named tester
  const row = await liveSub(env.DB, user);
  if (!row) return noPlan();
  const bd = await body(req);
  const tier = String(bd.tier ?? "");
  if (!TIERS.includes(tier as Tier)) return json({ error: "pick a plan first", reason: "bad_tier" }, 400);
  const interval = PLANS[row.plan]?.interval;
  if (!interval) return noPlan();
  const target = subscriptionPlan(tier as Tier, interval);
  if (target === row.plan) return json({ error: "you are on that plan", reason: "same_plan" }, 400);
  if (row.cancel_at_period_end) return json({ error: "renew your plan first", reason: "canceling" }, 409);
  if (!PLANS[target] || !b.planPrices[target]) return json({ error: "that plan is not on sale", reason: "not_on_sale" }, 400);
  // The student price is first charged at the renewal, so the school check must still hold then.
  if (tier === "student" && !studentEligible(await studentRow(env.DB, user), Math.max(now, row.current_period_end || 0))) {
    return json({ error: "confirm a school email first", reason: "student_required" }, 403);
  }
  // The plan this period was paid at: while a change waits for the renewal it is the account's, not
  // the subscription's. Up or down, the charge and what is given are all measured from it.
  const { state } = await loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now);
  const paid = passActive(state, now) ? state.plan : null;
  const base = periodPlan(row, paid);
  // Back to a dearer plan paid for this period is "Keep Pro", free, never a second charge or a
  // second allowance.
  const keep = paidAbove(row, paid) === target;
  const up = !keep && switchIsUp(base, target);
  // A renewal that failed is not paid for: a move up would charge only the difference for a period
  // the plan never paid. Update the card first (the billing portal), then switch.
  if (up && row.status === "past_due") {
    return json({ error: "your last payment failed; update your card first", reason: "payment_failed" }, 409);
  }
  // The same while a renewal is being charged: its payment grants the plan it was billed at, which
  // would replace the upgrade. And without a running paid period there is nothing to upgrade.
  if (up && (!paid || !(await periodPaid(env.DB, user, now)))) {
    return json({ error: "your renewal is still going through; try again in a little while", reason: "renewal_pending" }, 409);
  }
  // {preview: true} on a move to a dearer plan: what it charges today, nothing changes yet.
  // The switch itself may pass back the preview's proration_date (if it is recent) so the charge
  // equals the amount shown.
  const pd = Number(bd.proration_date);
  const prorationDate = Number.isInteger(pd) && pd <= now && pd > now - 3600 ? pd : undefined;
  try {
    if (bd.preview === true) {
      if (!up) return json({ preview: freeSwitchPreview(row, target, now, keep, base) });
      return json({ preview: await previewSwitch(b, row, target, now, base) });
    }
    const after = await switchPlan(env, b, row, target, now, prorationDate, { base, stored: paid ?? base, keep });
    const { state: st2 } = await loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now);
    return json({ subscription: subView(after, passActive(st2, now) ? st2.plan : null) });
  } catch (err) {
    if (err instanceof Error && /^stripe \S+ 402\b/.test(err.message)) {
      console.error("switch declined:", err.message);
      return json({ error: "your card was declined", reason: "payment_failed" }, 402);
    }
    if (err instanceof SwitchBusy) {
      console.log(`switch: ${err.message}`);
      return json({ error: "your plan is being changed; try again in a moment", reason: "busy" }, 409);
    }
    return stripeFailed("switch", err);
  }
});

/** Stripe's billing portal (update the card, download invoices), for an account that has paid
 * for a plan. Its settings live in the Stripe dashboard (docs/stripe-setup.md). */
const billingPortal = withBilling(async ({ req, env }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  if (!billingFor(env, user)) return billingOff();       // test mode, not a named tester
  const customer = await customerOf(env.DB, user);
  if (!customer) return noPlan();
  try {
    return json({ url: await portalUrl(b, customer, `${returnUrl(env)}?checkout=portal`, env.STRIPE_PORTAL_CONFIG) });
  } catch (err) {
    return stripeFailed("portal", err);
  }
});

const billingPassCheckout = withBilling(async ({ req, env }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  if (!billingFor(env, user)) return billingOff();       // test mode, not a named tester
  const email = await buyerEmail(env, user);
  if (email instanceof Response) return email;
  // A retired one-time pass on top of a renewing plan would be refilled away at the next renewal.
  if (await liveSub(env.DB, user)) return alreadySubscribed();
  const passId = productId(req);
  try {
    return json({ url: await passCheckoutUrl(b, user, passId, email) });
  } catch (err) {
    if (err instanceof UnknownProduct) return json({ error: err.message }, 400);
    return checkoutFailed("pass", err);
  }
});

const billingPackCheckout = withBilling(async ({ req, env, now, nowMs }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  if (!billingFor(env, user)) return billingOff();       // test mode, not a named tester
  const email = await buyerEmail(env, user);
  if (email instanceof Response) return email;
  const pack = productId(req);
  try {
    packPrice(b, pack);
  } catch (err) {
    return json({ error: (err as Error).message }, 400);
  }
  const { state } = await loadState(env.DB, user, periodOf(nowMs), dayOf(nowMs), now);
  if (!passActive(state, now)) {
    return json({ error: "extra interviews are sold only while a pass is active", reason: "pass_required" }, 402);
  }
  try {
    return json({ url: await packCheckoutUrl(b, user, pack, email) });
  } catch (err) {
    return checkoutFailed("pack", err);
  }
});

/** Buy credit (pay as you go, 2026-12-09): POST /billing/credits/<credit_15|credit_30|credit_60>/checkout
 * -> {url}. Needs a signed-in account (an e-mail), but NOT a plan: anyone may buy it, and a
 * subscriber tops up with it when the month's allowance is used. */
const billingCreditCheckout = withBilling(async ({ req, env }, b) => {
  const user = await identify(req, env);
  if (!user) return noUser();
  if (!billingFor(env, user)) return billingOff();       // test mode, not a named tester
  const email = await buyerEmail(env, user);
  if (email instanceof Response) return email;
  const id = productId(req);
  try {
    creditPrice(b, id);
  } catch (err) {
    return json({ error: (err as Error).message, reason: "not_on_sale" }, 400);
  }
  try {
    return json({ url: await creditCheckoutUrl(b, user, id, email) });
  } catch (err) {
    return checkoutFailed("credit", err);
  }
});

/** Stripe calls this when a payment completes and as a plan renews, fails or ends. Authenticated
 * by the Stripe-Signature header over the RAW body (not a user token), so it is verified before
 * anything is read. One-time payments are granted here; renewing plans in src/subscriptions.ts. */
const billingWebhook = withBilling(async ({ req, env, now }, b) => {
  const raw = await req.text();
  let event: unknown;
  try {
    if (!(await verifySignature(raw, req.headers.get("Stripe-Signature") ?? "", b.webhookSecret, now))) {
      throw new Error("bad signature");
    }
    event = JSON.parse(raw || "{}");
  } catch {
    return json({ error: "invalid signature" }, 400);   // spoofed, tampered, stale or unparseable
  }
  const g = grantFor(event);
  // A payment that lands after its account was deleted grants nothing here (Stripe still has it).
  if (g && await wasDeleted(env.DB, g.user)) {
    console.log("billing webhook: a grant for a deleted account; ignored");
    return json({ received: true });
  }
  // Test mode: a test-card payment is honoured only for an account that is a named tester now.
  if (g && !billingFor(env, g.user)) {
    console.log("billing webhook: a test-mode payment for an account that is not a named tester; ignored");
    return json({ received: true });
  }
  // Each grant records what it gave under its payment (or its checkout session) in the same batch,
  // so a refund or a dispute of that payment takes back exactly that (src/refunds.ts).
  if (g?.kind === "pass") await grantPassOnce(env.DB, g.key, g.user, g.pass, now, g.paymentIntent || g.key);
  // Paid is paid: a pack is granted even if the pass happened to end between checkout and payment.
  else if (g?.kind === "credit") await addCreditOnce(env.DB, g.key, g.user, g.seconds, now, g.paymentIntent || g.key);
  // Credit for the wallet: one lot per checkout session, expiring in 12 months.
  else if (g?.kind === "wallet") await addCreditLotOnce(env.DB, g.key, g.user, g.cents, now, g.paymentIntent);
  else if (reversalFor(event)) await applyCreditReversal(env, b, event);
  else await applySubscriptionEvent(env, b, event, now);
  return json({ received: true });
});

/** A refund or dispute of a credit purchase takes that purchase's credit back (store.refundCreditLot,
 * store.disputeCreditLot): only from the one lot it granted, never from the person's other lots. A
 * payment that granted no lot (a plan period, a pass, a pack) takes back what it bought, as far as
 * unspent (src/refunds.ts). A failure throws, so the webhook answers 500 and Stripe delivers the
 * event again. */
async function applyCreditReversal(env: Env, b: Billing, event: unknown): Promise<void> {
  const r = reversalFor(event)!;
  let lot = await creditLotByPayment(env.DB, r.paymentIntent);
  if (!lot && await hasLotsWithoutPayment(env.DB)) {
    // A lot granted before payment_intent was recorded (migration 0024): ask Stripe which checkout
    // session this payment came from, and remember the answer on that lot.
    const found = await stripeCall(b, "GET",
      `/checkout/sessions?payment_intent=${encodeURIComponent(r.paymentIntent)}&limit=1`);
    const sid = Array.isArray(found.data) && typeof found.data[0]?.id === "string" ? found.data[0].id : "";
    if (sid) {
      await setLotPayment(env.DB, `checkout:${sid}`, r.paymentIntent);
      lot = await creditLotByPayment(env.DB, r.paymentIntent);
    }
  }
  if (!lot) {
    const back = await reverseGrant(env.DB, b, r, event, Math.floor(Date.now() / 1000));
    if (back) {
      console.log(`${back.grant.kind} of ${back.grant.user}: ${r.kind === "refund" ? "refund" : `dispute ${r.step}`}; ` +
                  `${back.ppm >= 0 ? "took back" : "gave back"} ${Math.abs(back.ppm) / 10_000}%`);
      // An upgrade taken back (a whole refund, a dispute's hold) or given back (a won dispute):
      // the Stripe price follows, so the next renewal is charged and granted at the plan the
      // account is on. The account's reversal above already stands, so a Stripe failure is logged
      // and the event still succeeds (a redelivery would find the step applied and do nothing).
      if (back.grant.kind === "upgrade" && back.setPlan) {
        const from = back.setPlan === back.grant.from_plan ? back.grant.plan : back.grant.from_plan;
        try {
          await repriceAfterReversal(env, b, back.grant.user, from, back.setPlan, Math.floor(Date.now() / 1000));
        } catch (err) {
          console.error(`upgrade ${back.grant.payment_intent}: the Stripe price was not moved to ${back.setPlan}:`,
                        err instanceof Error ? err.message : err);
        }
      }
    }
    return;
  }
  const after = r.kind === "refund"
    ? await refundCreditLot(env.DB, lot.id, lot.cents_granted, r.amount, r.refunded)
    : await disputeCreditLot(env.DB, lot.id, r.step);
  if (!after) return;                                     // a replay, or a late event: nothing changed
  const what = r.kind === "refund" ? `refund (${r.refunded} of ${r.amount} cents refunded)` : `dispute ${r.step}`;
  console.log(`credit lot ${after.id} of ${after.user}: ${what}; left ${after.cents_left}, ` +
              `refunded ${after.refunded_cents}, held ${after.disputed_cents}, shortfall ${after.shortfall_cents}`);
  if (r.kind === "refund" && after.shortfall_cents > lot.shortfall_cents) {
    console.warn(`credit lot ${after.id} of ${after.user}: ${after.shortfall_cents - lot.shortfall_cents} refunded ` +
                 "cents had already been spent (credit_lots.shortfall_cents)");
  }
}

// ---- routing ---------------------------------------------------------------------------------- //

type Route = [method: string, pattern: RegExp, handler: Handler];

const ROUTES: Route[] = [
  ["GET", /^\/health$/, health],
  ["POST", /^\/account\/register$/, accountRegister],
  ["GET", /^\/account\/me$/, accountMe],
  ["POST", /^\/account\/revoke$/, accountRevoke],
  ["POST", /^\/account\/delete$/, accountDelete],
  ["POST", /^\/llm\/complete$/, llmComplete],
  ["POST", /^\/llm\/package$/, llmPackage],
  ["POST", /^\/interview\/recorded$/, interviewRecorded],
  ["POST", /^\/apply\/finish$/, applyFinish],
  ["POST", /^\/projects\/build$/, projectBuild],
  ["POST", /^\/projects\/build\/return$/, projectBuildReturn],
  ["POST", /^\/v1\/autofill\/events$/, autofillEvents],
  ["GET", /^\/me\/usage$/, meUsage],

  ["GET", /^\/billing\/offers$/, billingOffers],
  ["GET", /^\/billing\/packs$/, billingPacks],
  ["POST", /^\/billing\/passes\/[^/]+\/checkout$/, billingPassCheckout],
  ["POST", /^\/billing\/packs\/[^/]+\/checkout$/, billingPackCheckout],
  ["POST", /^\/billing\/credits\/[^/]+\/checkout$/, billingCreditCheckout],
  ["POST", /^\/billing\/subscribe$/, billingSubscribe],
  ["POST", /^\/billing\/subscription\/cancel$/, billingCancel],
  ["POST", /^\/billing\/subscription\/resume$/, billingResume],
  ["POST", /^\/billing\/subscription\/switch$/, billingSwitch],
  ["POST", /^\/billing\/portal$/, billingPortal],
  // The student price check (src/student.ts): a code to a school e-mail, confirmed once.
  ["GET", /^\/account\/student$/, ({ req, env, now }) => studentGet(req, env, now)],
  ["POST", /^\/account\/student\/start$/, ({ req, env, now }) => studentStart(req, env, now)],
  ["POST", /^\/account\/student\/verify$/, ({ req, env, now }) => studentVerify(req, env, now)],
  ["POST", /^\/billing\/webhook$/, billingWebhook],
  // The free-pass dev stubs are off whenever the broker is hosted, as in Python.
  ["POST", /^\/billing\/(plan|credits)$/, off("not available", 403)],
  // Passwords are gone: the Python broker's password routes stay "not configured" here.
  ["POST", /^\/account\/(signup|login|claim)$/, off("email accounts are not configured")],
  ["POST", /^\/account\/email\/start$/, ({ req, env, now }) => emailStart(req, env, now)],
  ["POST", /^\/account\/email\/verify$/, ({ req, env, now }) => emailVerify(req, env, now)],
  ["GET", /^\/account\/google\/start$/, ({ req, env, now }) => googleStart(req, env, now)],
  ["GET", /^\/account\/google\/callback$/, ({ req, env, now }) => googleCallback(req, env, now)],
  // Connect GitHub through the SponsorJobs GitHub App (src/github.ts, docs/github-app.md). Every
  // route answers 503 not_configured until the GITHUB_APP_* settings are set.
  ["GET", /^\/github\/available$/, ({ req, env }) => githubAvailable(req, env)],
  ["GET", /^\/github\/connect$/, ({ req, env, now }) => githubConnect(req, env, now)],
  ["GET", /^\/github\/callback$/, ({ req, env, now }) => githubCallback(req, env, now)],
  ["POST", /^\/github\/claim$/, ({ req, env, now }) => githubClaim(req, env, now)],
  ["POST", /^\/github\/refresh$/, ({ req, env, now }) => githubRefresh(req, env, now)],
  // Disconnect GitHub: revoke the user token on GitHub itself, not only forget it locally.
  ["POST", /^\/github\/revoke$/, ({ req, env, now }) => githubRevoke(req, env, now)],
  ["POST", /^\/avatar\/session\/start$/, avatarStart],
  ["POST", /^\/avatar\/heartbeat$/, avatarHeartbeat],
  ["POST", /^\/avatar\/session\/end$/, avatarEnd],
  // Web Bot Auth for the apply agent (src/botauth.ts, docs/signed-agent.md): sign one page request,
  // and publish the key. The directory is also routed here from sponsorjobs.ai (wrangler.jsonc).
  ["POST", /^\/agent\/run$/, ({ req, env, now }) => agentRun(req, env, now)],
  ["POST", /^\/agent\/sign$/, ({ req, env, now }) => agentSign(req, env, now)],
  ["GET", new RegExp(`^${DIRECTORY_PATH.replace(/[.]/g, "\\.")}$`), ({ req, env, now }) => directory(req, env, now)],
  // Server-side job search (src/search.ts, docs/server-search-plan.md). Public postings, for
  // SponsorJobs accounts only (401 no_account without a valid token). 503 no_index until the search
  // database is bound and loaded.
  ["GET", /^\/v1\/jobs\/search$/, ({ req, env, nowMs, exec }) => handleSearch(req, env, "search", nowMs, exec)],
  ["GET", /^\/v1\/jobs\/candidates$/, ({ req, env, nowMs, exec }) => handleSearch(req, env, "candidates", nowMs, exec)],
  // The locked job list (src/feed.ts, docs/feed.md "The locked route"): 302 to a short-lived
  // presigned R2 URL for SponsorJobs accounts, 401 no_account for anyone else.
  ["GET", FEED_ROUTE, ({ req, env, nowMs }) => handleFeed(req, env, nowMs)],
  // Talk to a person through Maud (src/support.ts, migration 0032): send a case, add a message,
  // read the latest case and its new messages, rate a closed case.
  ["POST", /^\/support\/cases$/, ({ req, env, nowMs }) => supportCreate(req, env, nowMs)],
  ["POST", /^\/support\/cases\/message$/, ({ req, env, nowMs }) => supportMessage(req, env, nowMs)],
  ["GET", /^\/support\/case$/, ({ req, env, nowMs }) => supportGet(req, env, nowMs)],
  ["POST", /^\/support\/rate$/, ({ req, env }) => supportRate(req, env)],
  // Was Maud's help answer helpful? (src/help_feedback.ts, migration 0033): thumbs up / down, and
  // an answer handed off because no article had it.
  ["POST", /^\/help\/feedback$/, ({ req, env, nowMs }) => helpFeedback(req, env, nowMs)],
  // A crash report the person chose to send at the next launch (src/crashes.ts, migration 0044).
  ["POST", /^\/crash$/, ({ req, env, nowMs }) => crashReport(req, env, nowMs)],
];

export default {
  async fetch(req: Request, env: Env, exec?: ExecutionContext): Promise<Response> {
    const path = new URL(req.url).pathname;
    const nowMs = Date.now();
    // The admin host serves ONLY the read-only dashboard, and only behind a verified Cloudflare
    // Access token (src/access.ts); the broker's routes are not reachable there, and the dashboard
    // is not reachable on any other host.
    if (isAdminHost(req, env)) {
      try {
        return await handleAdmin(req, env, nowMs);
      } catch (err) {
        console.error(`admin ${path} failed:`, err instanceof Error ? err.stack ?? err.message : err);
        return new Response("Internal error", { status: 500, headers: { "content-type": "text/plain" } });
      }
    }
    // Maud on the website (src/site_chat.ts): its own CORS and routes, for sponsorjobs.ai only.
    if (SITE_PATH.test(path)) {
      try {
        return await handleSite(req, env, nowMs);
      } catch (err) {
        console.error(`${req.method} ${path} failed:`, err instanceof Error ? err.stack ?? err.message : err);
        return json({ reason: "error" }, 500);
      }
    }
    const matches = ROUTES.filter(([, pattern]) => pattern.test(path));
    if (matches.length === 0) return json({ error: "not found" }, 404);
    const method = req.method === "HEAD" ? "GET" : req.method;
    const route = matches.find(([m]) => m === method);
    if (!route) return json({ error: "method not allowed" }, 405);
    try {
      return await route[2]({ req, env, now: Math.floor(nowMs / 1000), nowMs, exec });
    } catch (err) {
      // A bug or a D1 hiccup: answer JSON the app can read, never a stack trace.
      console.error(`${req.method} ${path} failed:`, err instanceof Error ? err.stack ?? err.message : err);
      return json({ error: "internal error" }, 500);
    }
  },

  /** The cron trigger (wrangler.jsonc "triggers", hourly): e-mail each free trial that ends in the
   * next day its one reminder (src/trial.ts), and check the job feed's runs (src/feed_health.ts). */
  async scheduled(ctrl: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    // Every run: end the live interview rooms whose heartbeats stopped, and settle what they held.
    const key = env.TAVUS_API_KEY;
    ctx.waitUntil(sweepAvatarRooms(env.DB, now, key ? (id) => endConversation(key, id) : null));
    if (ctrl.cron === REMINDER_CRON) {
      ctx.waitUntil(sendTrialReminders(env, now));
      // answered support cases with no reply from the person for 7 days close as "no reply"
      ctx.waitUntil(expireAnswered(env.DB, now).catch((err) => console.error("support expiry failed:", err)));
      // website chat messages and sessions older than 30 days, and old per-network counters
      ctx.waitUntil(pruneSiteChat(env.DB, now).catch((err) => console.error("site chat prune failed:", err)));
      // the job feed's run history: open or close the admin's feed incident, one e-mail when it opens
      ctx.waitUntil(checkFeed(env, now).then((r) => console.log(`feed check: ${r}`))
        .catch((err) => console.error("feed check failed:", err)));
    }
  },
} satisfies ExportedHandler<Env>;
