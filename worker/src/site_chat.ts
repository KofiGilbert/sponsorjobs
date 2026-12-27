// Maud on the website (2026-12-21): an AI help chat for visitors of sponsorjobs.ai, who have no
// app and no account. Migration 0037. The prompt is held here (src/site_kb.generated.ts, built by
// scripts/build_site_kb.py from the app's help prompt and articles, plus a WEBSITE section).
//
// Routes, on the broker's host, for the website only (CORS: https://sponsorjobs.ai,
// https://www.sponsorjobs.ai, and http://localhost / http://127.0.0.1 on any port for testing):
//
//   POST /site/chat     {session, message, turnstile?, lang?, page?, device?} -> {reply, actions, mode}
//                       device: "mac" | "windows" | "linux" | "mobile" | "unknown" (anything else is
//                       unknown); it rides in the user turn, so the cached system prompt stays the same
//                       mode "ai": Maud answered. mode "human": the message went to the team.
//                       actions: [{type: "trial"}] and/or [{type: "handoff"}] (ask for an e-mail)
//   POST /site/handoff  {session, email, message, turnstile?} -> {ok, ref}: makes the session's
//                       support case (or adds to it while it is open)
//   GET  /site/case?session=...  -> {ref, status, messages: [{sender, text, at, by?}]}, at most every 15 s;
//                       a team message has by: {id, name, photo} or null (src/team_profiles.ts)
//   GET  /site/team-photo/<id>  a team member's chat photo (cached a year; the URL has ?v=)
//   POST /site/event    {session, type: "open" | "trial_click"} -> {ok}
//
// Maud always tries first (owner, 2026-12-21): the website has no "talk to a person" link; the only
// way to a person is the `handoff` action. On a session's first answer the server drops a hand-off
// the model asked for unless it is billing, account or frustrated (FIRST_TURN_HANDOFF).
//
// Copy rule (owner, 2026-12-21): a visitor is never told about counts, limits, the site-wide
// ceiling, how busy the chat is, or how escalation works. Every switch to a person uses the same
// plain support words, and `reason` codes sent to the browser are neutral ("bot_check", "wait",
// "bad_request", "origin", "not_configured"). The admin pages show the real reason to the team.
//
// Limits, all on the Chicago day:
//   * Cloudflare Turnstile on a session's first message (again after 2 hours, or when the session
//     comes from another network than the one that passed it), and on a hand-off.
//   * 15 AI questions a visitor network (SHA-256 of the network + SITE_CHAT_SALT, where the network
//     is the sign-in code's networkKey: an IPv4 address, or an IPv6 /64; no raw IP is stored).
//     Past it, or past the admin's site-wide ceiling (admin_settings "site_chat_ceiling", default
//     5000 questions a day), or when the model fails, messages go to a PERSON, at no AI cost: the
//     first one asks for an e-mail, the rest are kept and join the case when it is made.
//   * 40 messages to the team and 3 new cases a network a day, 30 messages onto one case a day; 60
//     events. Alert e-mails to the team take the shared daily mail budget (src/mail_budget.ts).
// A question is counted before the model call and given back if the call fails. The conversation
// is kept here (the last 4 messages go with a question) and pruned after 30 days (pruneSiteChat).

import { complete, classifyUpstream } from "./anthropic";
import { addSpend } from "./ai_credit";
import type { Env } from "./env";
import { networkKey } from "./limits";
import { chicagoDayOf, HELP_MAX_OUTPUT_TOKENS, helpModel } from "./metering";
import { recordOk, recordOutage } from "./outage";
import { SITE_KB_IDS, SITE_SYSTEM_PROMPT } from "./site_kb.generated";
import {
  alertTeam, claimAlert, cleanText, MAX_CONTEXT_CHARS, MAX_CONTEXT_LINES, randomRef, REASONS, SITE_PREFIX, type SupportCase,
  takeCaseMessage,
} from "./support";
import { type AuthorCols, byOf, PHOTO_PATH, teamPhoto } from "./team_profiles";

export const SITE_ORIGINS = ["https://sponsorjobs.ai", "https://www.sponsorjobs.ai"];
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const IP_DAILY_QUESTIONS = 15;
export const SITE_CEILING_DEFAULT = 5000;
export const SITE_CEILING_KEY = "site_chat_ceiling";
export const MAX_SITE_CEILING = 1_000_000;
export const HUMAN_PER_IP = 40;
export const HANDOFFS_PER_IP = 3;
export const EVENTS_PER_IP = 60;
export const VERIFY_SECONDS = 2 * 3600;
export const POLL_GAP_SECONDS = 15;
export const HISTORY_MESSAGES = 4;          // as orb/help.py HISTORY_TURNS
export const MAX_QUESTION = 1000;
export const MAX_HANDOFF = 2000;
export const KEEP_SECONDS = 30 * 86_400;
const DEV_SALT = "sponsorjobs-site-chat-dev-salt";
const SESSION = /^[A-Za-z0-9_-]{16,64}$/;
const EMAIL = /^[^\s@<>"',;]{1,64}@[^\s@<>"',;]+\.[A-Za-z]{2,}$/;

// What the visitor reads. Plain support words only (see the copy rule above).
export const HANDOFF_TEXT = "Let me bring in someone from our team so you get the right answer. What's the best email to reach you?";
export const NOTED_TEXT = "Got it. Our team will reply here and by email.";
export const ASK_EMAIL_TEXT = "Got it. Leave your email below and our team will reply.";
export const SLOW_TEXT = "Thanks, our team has your messages and will reply soon.";
export const FALLBACK_TEXT = "I couldn't answer that just now. Try asking again in a moment.";
export const OFF_TOPIC_TEXT = "I'm here to help with SponsorJobs. What would you like to know?";
export const TRY_FIRST_TEXT = "I can help with that. What do you need help with?";
/** On a session's first answer, only these hand-offs go through: money, the account, an upset visitor.
 * Anything else (a bare "talk to a person") gets Maud's answer first (owner, 2026-12-21). */
export const FIRST_TURN_HANDOFF = ["billing", "account", "frustrated"];

/** Why messages went to a person, as the case's reason (the admin's Support page labels these). */
export const HUMAN_REASONS = { ip: "site_limit", ceiling: "site_busy", outage: "site_ai_down" } as const;

type Action = { type: "trial" } | { type: "handoff" };
interface Session {
  session: string; created_at: number; last_at: number; verified_at: number | null; case_id: number | null;
  escalate_reason: string | null; human_reason: string | null; opened_at: number | null; trial_at: number | null; polled_at: number | null;
  verified_net: string | null;
}

// ---- CORS ---------------------------------------------------------------------------------------- //

/** The Origin header when it is the website (or a local test page), else null. */
export function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  return SITE_ORIGINS.includes(origin) || LOCAL_ORIGIN.test(origin) ? origin : null;
}

function withCors(res: Response, origin: string | null): Response {
  const h = new Headers(res.headers);
  h.set("Vary", "Origin");
  if (origin) h.set("Access-Control-Allow-Origin", origin);
  return new Response(res.body, { status: res.status, headers: h });
}

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ---- small pieces --------------------------------------------------------------------------------- //

/** The visitor's network, never stored raw: hex SHA-256 of the salt and the network (limits.ts
 * networkKey, so every address of one IPv6 /64 is one network, as for sign-in codes). */
export async function ipKeyOf(env: Env, ip: string): Promise<string> {
  const salt = env.SITE_CHAT_SALT || DEV_SALT;
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}|${networkKey(ip)}`));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

type IpCol = "questions" | "human" | "handoffs" | "events";
type DayCol = "opens" | "questions" | "human" | "handoffs" | "trial_clicks";

/** One more on a network's day counter, if it is under `limit`; the new count, or null at the limit. */
async function ipTake(db: D1Database, key: string, day: string, col: IpCol, limit: number): Promise<number | null> {
  if (limit <= 0) return null;
  const r = await db.prepare(`INSERT INTO site_chat_ip_days(ip_key, day, ${col}) VALUES(?, ?, 1) ` +
    `ON CONFLICT(ip_key, day) DO UPDATE SET ${col} = ${col} + 1 WHERE ${col} < ? RETURNING ${col} AS n`)
    .bind(key, day, limit).first<{ n: number }>();
  return r ? Number(r.n) : null;
}
const ipGiveBack = (db: D1Database, key: string, day: string, col: IpCol) =>
  db.prepare(`UPDATE site_chat_ip_days SET ${col} = MAX(${col} - 1, 0) WHERE ip_key = ? AND day = ?`).bind(key, day).run();
const dayAdd = (db: D1Database, day: string, col: DayCol) =>
  db.prepare(`INSERT INTO site_chat_days(day, ${col}) VALUES(?, 1) ON CONFLICT(day) DO UPDATE SET ${col} = ${col} + 1`).bind(day).run();

/** One more AI question on the whole website today, if under the ceiling; null at the ceiling. */
async function siteTake(db: D1Database, day: string, ceiling: number): Promise<number | null> {
  if (ceiling <= 0) return null;
  const r = await db.prepare("INSERT INTO site_chat_days(day, questions) VALUES(?, 1) " +
    "ON CONFLICT(day) DO UPDATE SET questions = questions + 1 WHERE questions < ? RETURNING questions AS n")
    .bind(day, ceiling).first<{ n: number }>();
  return r ? Number(r.n) : null;
}
const siteGiveBack = (db: D1Database, day: string) =>
  db.prepare("UPDATE site_chat_days SET questions = MAX(questions - 1, 0) WHERE day = ?").bind(day).run();

/** The site-wide daily ceiling on AI questions: the admin's setting, else SITE_CEILING_DEFAULT. */
export async function siteCeiling(db: D1Database): Promise<number> {
  const v = (await db.prepare("SELECT value FROM admin_settings WHERE key = ?").bind(SITE_CEILING_KEY).first<{ value: string }>())?.value;
  const n = Number.parseInt(v ?? "", 10);
  return Number.isInteger(n) && n >= 0 ? n : SITE_CEILING_DEFAULT;
}

/** The ceiling is reached: one admin_actions row a day (by "system"), claimed with a guarded UPDATE. */
async function logCeiling(db: D1Database, day: string, ceiling: number, now: number): Promise<void> {
  await db.prepare("INSERT INTO site_chat_days(day) VALUES(?) ON CONFLICT(day) DO NOTHING").bind(day).run();
  const claim = await db.prepare("UPDATE site_chat_days SET ceiling_logged = 1 WHERE day = ? AND ceiling_logged = 0").bind(day).run();
  if (!(claim.meta.changes ?? 0)) return;
  await db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, 'system', 'site_chat_ceiling', '', ?, '')")
    .bind(now, `Website chat reached its daily ceiling (${ceiling} questions); new questions go to the team`).run();
}

async function session(db: D1Database, id: string, now: number): Promise<Session> {
  return (await db.prepare("INSERT INTO site_chat_sessions(session, created_at, last_at) VALUES(?, ?, ?) " +
    "ON CONFLICT(session) DO UPDATE SET last_at = excluded.last_at RETURNING *").bind(id, now, now).first<Session>())!;
}

// The widget (site/maud-chat.js) renders on these hosts with this action. siteverify echoes back the
// host the challenge was solved on and the widget's action; a token solved on another site or for
// another action is a replay from elsewhere and is refused, so one solved challenge cannot be spent
// against our endpoints. An empty/absent hostname or action counts as a mismatch, not a pass.
export const TURNSTILE_HOSTS = ["sponsorjobs.ai", "www.sponsorjobs.ai", "localhost", "127.0.0.1"];
export const TURNSTILE_ACTION = "site_chat";

/** Cloudflare Turnstile's server-side check of the widget's token, bound to our host and action. */
async function turnstileOk(secret: string, token: string, ip: string): Promise<boolean> {
  try {
    const form = new URLSearchParams({ secret, response: token });
    if (ip) form.set("remoteip", ip);
    const r = await fetch(SITEVERIFY_URL, { method: "POST", body: form });
    const j = (await r.json()) as { success?: unknown; hostname?: unknown; action?: unknown };
    if (j?.success !== true) return false;
    if (typeof j.hostname !== "string" || !TURNSTILE_HOSTS.includes(j.hostname)) return false;
    if (j.action !== TURNSTILE_ACTION) return false;
    return true;
  } catch (err) {
    console.error("turnstile check failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** The verified session for a chat/handoff request, or null when the bot check fails.
 *
 * A returning session that passed the bot check in the last 2 hours FROM THIS NETWORK (`ipKey`,
 * ipKeyOf) is returned as-is (a check passed on one network does not carry to another, so one solved
 * check cannot be spread over many networks' per-network limits). Otherwise a fresh Turnstile solve
 * is required, and ONLY on a passing solve is the session row created/updated. Unauthenticated
 * traffic therefore cannot create site_chat_sessions rows: the row is written after the bot check,
 * never before it. */
async function verifiedSession(env: Env, id: string, token: unknown, ip: string, ipKey: string, now: number): Promise<Session | null> {
  const db = env.DB;
  const existing = await db.prepare("SELECT * FROM site_chat_sessions WHERE session = ?").bind(id).first<Session>();
  if (existing && existing.verified_at !== null && now - existing.verified_at < VERIFY_SECONDS && existing.verified_net === ipKey) {
    await db.prepare("UPDATE site_chat_sessions SET last_at = ? WHERE session = ?").bind(now, id).run();
    existing.last_at = now;
    return existing;
  }
  if (typeof token !== "string" || !token || token.length > 4096) return null;
  if (!(await turnstileOk(env.TURNSTILE_SECRET!, token, ip))) return null;
  return (await db.prepare(
    "INSERT INTO site_chat_sessions(session, created_at, last_at, verified_at, verified_net) VALUES(?, ?, ?, ?, ?) " +
    "ON CONFLICT(session) DO UPDATE SET last_at = excluded.last_at, verified_at = excluded.verified_at, verified_net = excluded.verified_net " +
    "RETURNING *").bind(id, now, now, now, ipKey).first<Session>())!;
}

async function openCaseOf(db: D1Database, s: Session): Promise<SupportCase | null> {
  if (!s.case_id) return null;
  const c = await db.prepare("SELECT * FROM support_cases WHERE id = ?").bind(s.case_id).first<SupportCase>();
  return c && c.status !== "closed" ? c : null;
}

const LANGS: Record<string, string> = { en: "English", es: "Spanish", fr: "French", de: "German", pt: "Portuguese", zh: "Chinese",
  hi: "Hindi", ar: "Arabic", ko: "Korean", ja: "Japanese", vi: "Vietnamese", ru: "Russian", it: "Italian", tr: "Turkish" };

/** The visitor's computer as the website read it (site/maud-chat.js deviceKind): a fixed word, never
 *  the browser's own text. The website prompt words its download steps for each. */
const DEVICES: Record<string, string> = { mac: "Mac", windows: "Windows PC", linux: "Linux computer",
  mobile: "phone or tablet", unknown: "unknown" };
export function deviceOf(device: unknown): string {
  const d = typeof device === "string" ? device : "";
  return Object.prototype.hasOwnProperty.call(DEVICES, d) ? DEVICES[d]! : DEVICES.unknown!;
}

/** What rides in the user turn (the cached system prompt never changes): the page, the browser's
 *  language and the visitor's device. */
export function personContext(page: unknown, lang: unknown, device?: unknown): string {
  const bits = ["Website visitor."];
  const p = String(page ?? "").replace(/[^A-Za-z0-9 /._-]/g, "").slice(0, 60).trim();
  if (p) bits.push(`Page open: ${p}.`);
  const l = String(lang ?? "").trim().toLowerCase().slice(0, 2);
  if (/^[a-z]{2}$/.test(l)) bits.push(`Browser language: ${LANGS[l] ?? l}.`);
  bits.push(`Device: ${deviceOf(device)}.`);
  return bits.join(" ");
}

// ---- the model's answer (orb/help.py parse_answer, ported) -------------------------------------- //

const DASHES = /\s*[–—]\s*|\s+--\s+/g;

/** No em or en dashes ever; in English "resume", never "CV" or the accented spelling. */
export function cleanAnswer(text: string, language: string | null): string {
  let t = String(text ?? "").replace(DASHES, ", ");
  if ((language ?? "en") === "en") {
    t = t.replace(/\bCVs\b/g, "resumes").replace(/\bCV\b/g, "resume").replace(/résumé/gi, "resume");
  }
  return t.trim();
}

function jsonObject(raw: string): Record<string, unknown> | null {
  let text = (raw ?? "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^`+|`+$/g, "");
    const nl = text.indexOf("\n");
    text = nl !== -1 ? text.slice(nl + 1) : text;
  }
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const d = JSON.parse(text.slice(start, end + 1));
    return d && typeof d === "object" && !Array.isArray(d) ? d : null;
  } catch {
    return null;
  }
}

/** The fields of a reply whose JSON does not parse (quotes left unescaped inside "message"). */
function lenient(raw: string): Record<string, unknown> | null {
  const m = /"message"\s*:\s*"([\s\S]*?)"\s*,\s*"escalate"\s*:/.exec(raw ?? "");
  if (!m) return null;
  const rest = raw.slice(m.index + m[0].length);
  const msg = m[1]!.replace(/\\n/g, "\n").replace(/\\"/g, '"');
  return {
    message: msg, escalate: /^\s*true/.test(rest),
    escalate_reason: /"escalate_reason"\s*:\s*"([a-z_]+)"/.exec(rest)?.[1] ?? null,
    language: /"language"\s*:\s*"([A-Za-z]{2})"/.exec(rest)?.[1] ?? null,
    trial: /"trial"\s*:\s*true/.test(rest),
  };
}

export interface SiteAnswer { message: string; escalate: boolean; reason: string | null; trial: boolean; parsed: boolean; sources: string[] }

/** {message, escalate, reason, trial} from what the model wrote. Never trusts it: a reply that is not
 * the JSON object becomes its words when it is plain prose (no braces), else the safe fallback line. */
export function parseSiteAnswer(raw: string): SiteAnswer {
  const d = jsonObject(raw) ?? lenient(raw);
  if (!d || !String(d.message ?? "").trim()) {
    const text = String(raw ?? "").trim();
    const plain = text && !text.includes("{") && !text.includes("}") && text.split(/\s+/).length <= 200;
    return { message: plain ? cleanAnswer(text, "en") : FALLBACK_TEXT, escalate: false, reason: null, trial: false, parsed: false, sources: [] };
  }
  const escalate = d.escalate === true || String(d.escalate).toLowerCase() === "true";
  let reason = escalate ? String(d.escalate_reason ?? "").trim().toLowerCase() : "";
  if (escalate && !(REASONS as readonly string[]).includes(reason)) reason = "no_answer";
  const lang = typeof d.language === "string" && /^[a-z]{2}$/i.test(d.language) ? d.language.toLowerCase() : null;
  const sources = (Array.isArray(d.sources) ? d.sources : []).map((s) => String(s).trim()).filter((s) => SITE_KB_IDS.includes(s));
  return { message: cleanAnswer(String(d.message), lang), escalate, reason: reason || null,
           trial: !escalate && (d.trial === true || String(d.trial).toLowerCase() === "true"), parsed: true, sources: [...new Set(sources)] };
}

// ---- POST /site/chat ---------------------------------------------------------------------------- //

async function history(db: D1Database, sid: string): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
  const rows = (await db.prepare("SELECT role, text FROM site_chat_messages WHERE session = ? AND to_team = 0 ORDER BY id DESC LIMIT ?")
    .bind(sid, HISTORY_MESSAGES).all<{ role: string; text: string }>()).results.reverse();
  const out = rows.map((r) => ({ role: r.role === "maud" ? "assistant" as const : "user" as const, content: r.text }));
  while (out.length && out[0]!.role !== "user") out.shift();
  return out;
}

/** The message goes to a person: onto the open case, or kept until the visitor gives an e-mail. */
async function toPerson(env: Env, s: Session, open: SupportCase | null, text: string, ipKey: string, day: string, now: number,
                        why: string | null): Promise<Response> {
  const db = env.DB;
  if (open && !(await takeCaseMessage(db, open.id, now))) {
    return json({ reason: "wait", reply: SLOW_TEXT, actions: [], mode: "human" }, 429);
  }
  if ((await ipTake(db, ipKey, day, "human", HUMAN_PER_IP)) === null) {
    return json({ reason: "wait", reply: SLOW_TEXT, actions: open ? [] : [{ type: "handoff" }], mode: "human" }, 429);
  }
  await dayAdd(db, day, "human");
  if (open) {
    const wasAnswered = open.status === "answered";
    await db.batch([
      db.prepare("INSERT INTO support_messages(case_id, sender, text, created_at) VALUES(?, 'user', ?, ?)").bind(open.id, text, now),
      db.prepare("UPDATE support_cases SET status = 'waiting', updated_at = ? WHERE id = ?").bind(now, open.id),
    ]);
    if (await claimAlert(db, open.id, now, wasAnswered)) await alertTeam(env, now, open, "message", text);
    return json({ reply: NOTED_TEXT, actions: [], mode: "human" });
  }
  const before = await db.prepare("SELECT COUNT(*) AS n FROM site_chat_messages WHERE session = ? AND to_team = 1 AND case_id IS NULL")
    .bind(s.session).first<{ n: number }>();
  await db.batch([
    db.prepare("INSERT INTO site_chat_messages(session, role, text, at, to_team) VALUES(?, 'user', ?, ?, 1)").bind(s.session, text, now),
    ...(why ? [db.prepare("UPDATE site_chat_sessions SET human_reason = ? WHERE session = ?").bind(why, s.session)] : []),
  ]);
  return json({ reply: Number(before?.n ?? 0) ? ASK_EMAIL_TEXT : HANDOFF_TEXT, actions: [{ type: "handoff" }], mode: "human" });
}

async function siteChat(req: Request, env: Env, nowMs: number): Promise<Response> {
  const now = Math.floor(nowMs / 1000);
  const b = await body(req);
  const sid = String(b.session ?? "");
  const raw = String(b.message ?? "").trim();
  if (!SESSION.test(sid) || !raw || raw.length > MAX_QUESTION) return json({ reason: "bad_request" }, 400);
  if (!env.TURNSTILE_SECRET) return json({ reason: "not_configured" }, 503);
  const text = cleanText(raw, MAX_QUESTION);
  const db = env.DB;
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const ipKey = await ipKeyOf(env, ip);
  const s = await verifiedSession(env, sid, b.turnstile, ip, ipKey, now);
  if (!s) return json({ reason: "bot_check" }, 403);
  const day = chicagoDayOf(nowMs);
  const open = await openCaseOf(db, s);
  if (open) return toPerson(env, s, open, text, ipKey, day, now, null);
  if (!env.ANTHROPIC_API_KEY) return json({ reason: "not_configured" }, 503);

  // Counted before the call, given back if it fails.
  if ((await ipTake(db, ipKey, day, "questions", IP_DAILY_QUESTIONS)) === null) {
    return toPerson(env, s, null, text, ipKey, day, now, HUMAN_REASONS.ip);
  }
  const ceiling = await siteCeiling(db);
  if ((await siteTake(db, day, ceiling)) === null) {
    await ipGiveBack(db, ipKey, day, "questions");
    await logCeiling(db, day, ceiling, now);
    return toPerson(env, s, null, text, ipKey, day, now, HUMAN_REASONS.ceiling);
  }
  const model = helpModel(env);
  const past = await history(db, sid);
  const messages = [...past, { role: "user", content: `PERSON CONTEXT: ${personContext(b.page, b.lang, b.device)}\n\nQUESTION: ${text}` }];
  let out;
  try {
    out = await complete(env.ANTHROPIC_API_KEY, {
      model, prompt: "", maxTokens: HELP_MAX_OUTPUT_TOKENS, effort: "low", messages,
      system: [{ type: "text", text: SITE_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    });
  } catch (err) {
    console.error(`site chat model call failed (${model}):`, err instanceof Error ? err.message : err);
    await ipGiveBack(db, ipKey, day, "questions");
    await siteGiveBack(db, day);
    const outage = classifyUpstream(err);
    if (outage) await recordOutage(env, outage, now);
    return toPerson(env, s, null, text, ipKey, day, now, HUMAN_REASONS.outage);
  }
  await recordOk(env, now);
  await addSpend(env, out.cost_micro, now);
  let a: SiteAnswer;
  if (out.stop_reason === "refusal") {
    a = { message: OFF_TOPIC_TEXT, escalate: false, reason: null, trial: false, parsed: true, sources: [] };
  } else {
    a = parseSiteAnswer(out.text);
    if (!a.parsed) {
      console.log(`[site chat] unreadable answer, stop_reason=${out.stop_reason}: ${out.text.slice(0, 500)}`);
      if (out.stop_reason === "max_tokens") a.message = FALLBACK_TEXT;
    }
  }
  // Maud always tries first: no hand-off on the first answer unless it is money, the account or an upset visitor.
  if (a.escalate && !past.some((m) => m.role === "assistant") && !FIRST_TURN_HANDOFF.includes(a.reason ?? "")) {
    if (a.reason === "human_requested") a.message = TRY_FIRST_TEXT;
    a.escalate = false;
    a.reason = null;
  }
  await db.batch([
    db.prepare("INSERT INTO site_chat_messages(session, role, text, at) VALUES(?, 'user', ?, ?)").bind(sid, text, now),
    db.prepare("INSERT INTO site_chat_messages(session, role, text, at) VALUES(?, 'maud', ?, ?)").bind(sid, a.message, now),
    ...(a.escalate ? [db.prepare("UPDATE site_chat_sessions SET escalate_reason = ? WHERE session = ?").bind(a.reason, sid)] : []),
  ]);
  const actions: Action[] = [];
  if (a.trial) actions.push({ type: "trial" });
  if (a.escalate) actions.push({ type: "handoff" });
  return json({ reply: a.message, actions, mode: "ai" });
}

// ---- POST /site/handoff -------------------------------------------------------------------------- //

async function siteHandoff(req: Request, env: Env, nowMs: number): Promise<Response> {
  const now = Math.floor(nowMs / 1000);
  const b = await body(req);
  const sid = String(b.session ?? "");
  const email = String(b.email ?? "").trim();
  const raw = String(b.message ?? "").trim();
  if (!SESSION.test(sid)) return json({ reason: "bad_request" }, 400);
  if (email.length > 254 || !EMAIL.test(email)) return json({ reason: "bad_email" }, 400);
  if (!raw || raw.length > MAX_HANDOFF) return json({ reason: "bad_request" }, 400);
  if (!env.TURNSTILE_SECRET) return json({ reason: "not_configured" }, 503);
  const db = env.DB;
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const ipKey = await ipKeyOf(env, ip);
  const s = await verifiedSession(env, sid, b.turnstile, ip, ipKey, now);
  if (!s) return json({ reason: "bot_check" }, 403);
  const day = chicagoDayOf(nowMs);
  const text = cleanText(raw, MAX_HANDOFF);
  const open = await openCaseOf(db, s);
  if (open) {
    const r = await toPerson(env, s, open, text, ipKey, day, now, null);
    return r.status === 200 ? json({ ok: true, ref: open.ref }) : r;
  }
  if ((await ipTake(db, ipKey, day, "handoffs", HANDOFFS_PER_IP)) === null) {
    return json({ reason: "wait", reply: SLOW_TEXT }, 429);
  }
  const pending = (await db.prepare("SELECT id, text, at FROM site_chat_messages WHERE session = ? AND to_team = 1 AND case_id IS NULL ORDER BY id")
    .bind(sid).all<{ id: number; text: string; at: number }>()).results;
  const reason = pending.length ? (s.human_reason ?? "human_requested") : (s.escalate_reason ?? "human_requested");
  let made: SupportCase | null = null;
  for (let i = 0; i < 12 && !made; i++) {
    try {
      made = await db.prepare(
        "INSERT INTO support_cases(ref, account_id, email, status, reason, summary, app_version, os, created_at, updated_at, alerted_at) " +
        "VALUES(?, ?, ?, 'waiting', ?, ?, 'website', '', ?, ?, ?) RETURNING *")
        .bind(randomRef(i < 8 ? 4 : 6), SITE_PREFIX + sid, email, reason, text, now, now, now).first<SupportCase>();
    } catch (err) {
      if (!String(err instanceof Error ? err.message : err).includes("UNIQUE")) throw err;
    }
  }
  if (!made) return json({ reason: "wait", reply: SLOW_TEXT }, 503);
  // The chat with Maud before it (muted on the admin page), then what the visitor sent for the team.
  const ctx = (await db.prepare("SELECT role, text FROM site_chat_messages WHERE session = ? AND to_team = 0 ORDER BY id DESC LIMIT ?")
    .bind(sid, MAX_CONTEXT_LINES).all<{ role: string; text: string }>()).results.reverse();
  await db.batch([
    ...ctx.map((m) => db.prepare("INSERT INTO support_messages(case_id, sender, text, created_at, context) VALUES(?, ?, ?, ?, 1)")
      .bind(made!.id, m.role === "maud" ? "maud" : "user", cleanText(m.text, MAX_CONTEXT_CHARS), now)),
    ...pending.filter((p) => p.text !== text).map((p) => db.prepare("INSERT INTO support_messages(case_id, sender, text, created_at) VALUES(?, 'user', ?, ?)")
      .bind(made!.id, p.text, p.at)),
    db.prepare("UPDATE site_chat_messages SET case_id = ? WHERE session = ? AND to_team = 1 AND case_id IS NULL").bind(made.id, sid),
    db.prepare("UPDATE site_chat_sessions SET case_id = ?, escalate_reason = NULL, human_reason = NULL WHERE session = ?").bind(made.id, sid),
  ]);
  await dayAdd(db, day, "handoffs");
  await alertTeam(env, now, made, "new", text);
  return json({ ok: true, ref: made.ref });
}

// ---- GET /site/case ----------------------------------------------------------------------------- //

async function siteCase(req: Request, env: Env, nowMs: number): Promise<Response> {
  const now = Math.floor(nowMs / 1000);
  const sid = new URL(req.url).searchParams.get("session") ?? "";
  if (!SESSION.test(sid)) return json({ reason: "bad_request" }, 400);
  const db = env.DB;
  const s = await db.prepare("SELECT * FROM site_chat_sessions WHERE session = ?").bind(sid).first<Session>();
  const none = { ref: null, status: null, messages: [] };
  if (!s) return json(none);
  const ok = await db.prepare("UPDATE site_chat_sessions SET polled_at = ? WHERE session = ? AND (polled_at IS NULL OR polled_at <= ?)")
    .bind(now, sid, now - POLL_GAP_SECONDS).run();
  if (!(ok.meta.changes ?? 0)) {
    const r = json({ reason: "wait", retry_after: POLL_GAP_SECONDS }, 429);
    r.headers.set("Retry-After", String(POLL_GAP_SECONDS));
    return r;
  }
  if (!s.case_id) return json(none);
  const c = await db.prepare("SELECT * FROM support_cases WHERE id = ?").bind(s.case_id).first<SupportCase>();
  if (!c) return json(none);
  // A team message says who wrote it: `by` {id, name, photo} (src/team_profiles.ts), or null when the
  // writer has no chat name yet or the reply is older than names. Never the admin's e-mail.
  const msgs = (await db.prepare("SELECT m.sender, m.text, m.created_at, p.id AS author_id, p.display_name AS author_name, " +
    "p.updated_at AS author_v, (p.photo IS NOT NULL) AS author_photo FROM support_messages m LEFT JOIN team_profiles p ON p.id = m.author " +
    "WHERE m.case_id = ? AND m.context = 0 ORDER BY m.id LIMIT 200")
    .bind(c.id).all<{ sender: string; text: string; created_at: number } & AuthorCols>()).results;
  const origin = new URL(req.url).origin;
  return json({ ref: c.ref, status: c.status,
                messages: [{ sender: "user", text: c.summary, at: c.created_at },
                           ...msgs.map((m) => m.sender === "team"
                             ? { sender: "team", text: m.text, at: m.created_at, by: byOf(origin, m) }
                             : { sender: "user", text: m.text, at: m.created_at })] });
}

// ---- POST /site/event --------------------------------------------------------------------------- //

export const EVENT_TYPES = { open: ["opened_at", "opens"], trial_click: ["trial_at", "trial_clicks"] } as const;

async function siteEvent(req: Request, env: Env, nowMs: number): Promise<Response> {
  const now = Math.floor(nowMs / 1000);
  const b = await body(req);
  const sid = String(b.session ?? "");
  const type = String(b.type ?? "");
  if (!SESSION.test(sid) || !(type in EVENT_TYPES)) return json({ reason: "bad_request" }, 400);
  const db = env.DB;
  const day = chicagoDayOf(nowMs);
  const ipKey = await ipKeyOf(env, req.headers.get("CF-Connecting-IP") || "unknown");
  if ((await ipTake(db, ipKey, day, "events", EVENTS_PER_IP)) === null) return json({ reason: "wait" }, 429);
  await session(db, sid, now);
  const [col, dayCol] = EVENT_TYPES[type as keyof typeof EVENT_TYPES];
  const r = await db.prepare(`UPDATE site_chat_sessions SET ${col} = ? WHERE session = ? AND ${col} IS NULL`).bind(now, sid).run();
  if (r.meta.changes ?? 0) await dayAdd(db, day, dayCol);   // once a session
  return json({ ok: true });
}

// ---- the router (src/index.ts sends every /site/* path here) ------------------------------------- //

export const SITE_PATH = /^\/site\//;

export async function handleSite(req: Request, env: Env, nowMs: number): Promise<Response> {
  const path = new URL(req.url).pathname;
  const origin = req.headers.get("Origin");
  const allowed = allowedOrigin(origin);
  if (origin && !allowed) return withCors(json({ reason: "origin" }, 403), null);
  if (req.method === "OPTIONS") {
    return withCors(new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "86400" } }), allowed);
  }
  const photo = PHOTO_PATH.exec(path);
  if (photo) {
    if (req.method !== "GET" && req.method !== "HEAD") return withCors(json({ reason: "method" }, 405), allowed);
    return withCors(await teamPhoto(env.DB, photo[1]!), allowed);
  }
  const routes: Record<string, [string, (r: Request, e: Env, n: number) => Promise<Response>]> = {
    "/site/chat": ["POST", siteChat], "/site/handoff": ["POST", siteHandoff], "/site/case": ["GET", siteCase], "/site/event": ["POST", siteEvent],
  };
  const route = routes[path];
  if (!route) return withCors(json({ reason: "not_found" }, 404), allowed);
  const method = req.method === "HEAD" ? "GET" : req.method;
  if (method !== route[0]) return withCors(json({ reason: "method" }, 405), allowed);
  return withCors(await route[1](req, env, nowMs), allowed);
}

// ---- the hourly cron and the admin ------------------------------------------------------------- //

/** Chat messages and sessions older than 30 days, and the per-network counters after 3 days. */
export async function pruneSiteChat(db: D1Database, now: number): Promise<void> {
  const old = now - KEEP_SECONDS;
  await db.batch([
    db.prepare("DELETE FROM site_chat_messages WHERE at < ?").bind(old),
    db.prepare("DELETE FROM site_chat_sessions WHERE last_at < ?").bind(old),
    db.prepare("DELETE FROM site_chat_ip_days WHERE day < ?").bind(chicagoDayOf((now - 3 * 86_400) * 1000)),
  ]);
}

export interface SiteChatCounts { opens: number; questions: number; human: number; handoffs: number; trial_clicks: number }
export interface SiteChatStats { today: SiteChatCounts; week: SiteChatCounts; ceiling: number; atCeiling: boolean }

/** Today and the last 7 Chicago days (today included), and the ceiling, for the admin. */
export async function siteChatStats(db: D1Database, nowMs: number): Promise<SiteChatStats> {
  const today = chicagoDayOf(nowMs);
  const from = chicagoDayOf(nowMs - 6 * 86_400_000);
  const cols = "COALESCE(SUM(opens), 0) AS opens, COALESCE(SUM(questions), 0) AS questions, COALESCE(SUM(human), 0) AS human, " +
    "COALESCE(SUM(handoffs), 0) AS handoffs, COALESCE(SUM(trial_clicks), 0) AS trial_clicks";
  const [t, w, ceiling] = await Promise.all([
    db.prepare(`SELECT ${cols} FROM site_chat_days WHERE day = ?`).bind(today).first<SiteChatCounts>(),
    db.prepare(`SELECT ${cols} FROM site_chat_days WHERE day >= ? AND day <= ?`).bind(from, today).first<SiteChatCounts>(),
    siteCeiling(db)]);
  const n = (c: SiteChatCounts | null): SiteChatCounts => ({ opens: Number(c?.opens ?? 0), questions: Number(c?.questions ?? 0),
    human: Number(c?.human ?? 0), handoffs: Number(c?.handoffs ?? 0), trial_clicks: Number(c?.trial_clicks ?? 0) });
  const today_ = n(t);
  return { today: today_, week: n(w), ceiling, atCeiling: today_.questions >= ceiling };
}

export class SiteChatError extends Error {}

/** The admin's ceiling form: a whole number of AI questions a day for the whole website (0 sends
 * every question to the team). Written with an audit row. */
export async function setSiteCeiling(env: Env, admin: string, f: URLSearchParams, now: number): Promise<string> {
  const v = Number.parseInt((f.get("ceiling") ?? "").replace(/[,_\s]/g, ""), 10);
  if (!Number.isInteger(v) || v < 0 || v > MAX_SITE_CEILING || !/^\s*[\d,_\s]+\s*$/.test(f.get("ceiling") ?? "")) {
    throw new SiteChatError(`Enter a daily ceiling from 0 to ${MAX_SITE_CEILING.toLocaleString("en-US")} questions.`);
  }
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?) " +
               "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
      .bind(SITE_CEILING_KEY, String(v), now, admin),
    db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, 'set_site_chat_ceiling', '', ?, '')")
      .bind(now, admin, `${v} questions a day`),
  ]);
  return v === 0 ? "Saved. Website questions now all go to the team." : "Saved. The website chat ceiling is changed.";
}
