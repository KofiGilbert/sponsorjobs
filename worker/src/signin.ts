// Passwordless sign-in: an e-mailed one-time code, or "Continue with Google". No passwords.
//
// Both end in accounts.signInWithEmail (log in to the account that owns the e-mail, or attach the
// e-mail to the caller's device account so its pass and usage stay, or create one).
//
// E-mail codes: 6 random digits, valid 10 minutes, stored only as a salted sha256. Each verify call
// spends one of the code's 5 attempts BEFORE the code is compared, in one guarded UPDATE, so even
// parallel guesses get at most 5 tries per code. At most 5 code e-mails per address and per client
// network per hour. A code belongs to the network that asked for it: a request from another network
// adds its own code and never replaces (or spends the tries of) a code someone else is about to
// type. A day, at most 12 code e-mails per network and 20 per address, of which the last 5 are only
// for a network or device that signed in to the address before, or a caller signed in as it (known,
// signedInBefore); any other network gets at most 5 a day for one address. Every code e-mail takes a
// slot of the shared daily mail budget (src/mail_budget.ts; an address with no account yet also takes
// one of the day's new-address slots), all-or-nothing in one batch.
//
// Guesses (security batch 1, 2026-12-22) are counted BEFORE the compare, in guarded upserts, so
// parallel guesses cannot pass a limit: at most 10 a day per address and network (past it, that
// network is locked out of that address for the day; no other network is), and 15 a day per address
// from all networks. Past the address-wide 15, nobody is locked out: each code then gets one guess
// (a wrong one burns it), so the owner can still ask for a fresh code and sign in, while guessing
// stays bounded by how many codes the address can be sent a day (15 + 20: 35 compares at most).
//
// Google: the authorization-code flow with PKCE (S256) and a one-time random `state` kept in D1,
// bound to the browser that started it by a short-lived cookie (so a sign-in link started by
// someone else cannot be finished in your browser). The client secret stays here; the app never
// sees it. The final redirect goes only to the app's own loopback address (127.0.0.1 / localhost),
// carrying the bearer token in the URL FRAGMENT (#token=...), which browsers never send to a server.
//
// Invite-only (src/testers.ts, 2026-12-17): while INVITE_ONLY is "1", an e-mail that no account has
// yet, and that is not on the invite list, is refused with reason "invite_required" (403 for the
// code, #error=invite_required for Google) and no account is made or changed. Since 2026-12-25 that
// answer comes when the code is asked for, and no e-mail goes out; the check at the code stays, for
// an invite taken away in between. An invited address and one with an account answer the same.

import { accountByEmail, emailOf, identify, plainEmail, resolve, sha256Hex, signInWithEmail, TOKEN_TTL_SECONDS, tokenUrlsafe } from "./accounts";
import { emailHtml } from "./email_layout";
import type { Env } from "./env";
import { countToday, dayKey, giveBack, networkKey, type Slot, takeAll, takeDaily, takeHourly } from "./limits";
import { giveMailBack, mailDailyLimit, mailSlots } from "./mail_budget";
import { countSend, mailerFrom, type SendUsage } from "./mailer";
import { INVITE_MESSAGE, INVITE_REQUIRED, maySignIn } from "./testers";
import { deviceFrom, deviceFromQuery, startTrialAfterSignIn } from "./trial";

const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const CODE_TTL_SECONDS = 10 * 60;
export const MAX_CODE_ATTEMPTS = 5;
export const SENDS_PER_HOUR = 5;          // per e-mail address from one network, and per network
export const SENDS_PER_ADDRESS_PER_HOUR = 15;   // per e-mail address from all networks together
export const SENDS_PER_ADDRESS_PER_DAY = 15;    // per e-mail address a UTC day, from all networks
// The same two for a caller the address already signed in from (signedInBefore): these are ceilings
// for all of an address's mail, so the difference is always left for such a caller.
export const SENDS_PER_ADDRESS_PER_HOUR_KNOWN = 20;
export const SENDS_PER_ADDRESS_PER_DAY_KNOWN = 20;
export const SENDS_PER_ADDRESS_AND_NETWORK_PER_DAY = 5;   // one other network, for one address
export const REPEAT_SENDS_PER_ADDRESS_PER_DAY = 10;       // second and later codes to other networks, together
export const SENDS_PER_NETWORK_PER_DAY = 12;    // per client network a UTC day, whatever the address
// Guesses per e-mail address a UTC day from all networks; past it each code gets one guess. With
// SENDS_PER_ADDRESS_PER_DAY_KNOWN it sets how many codes can be compared a day: raise neither alone.
export const CODE_FAILS_PER_DAY = 15;
export const CODE_FAILS_PER_NETWORK_PER_DAY = 10;   // guesses per address from one client network a day; then that network waits
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

/** Trimmed and lowercased, or null unless it is one bare address (accounts.ts plainEmail: no
 * display name, brackets, quotes or comments, so the stored string is the mailbox the code goes to). */
export const normaliseEmail = (v: unknown): string | null => plainEmail(v);

/** A uniform 6-digit code (rejection sampling, so no digit pattern is likelier than another). */
export function newCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return String(buf[0]! % 1_000_000).padStart(6, "0");
  }
}

const codeHash = (salt: string, email: string, code: string) => sha256Hex(`${salt}:${email}:${code}`);

function sameHex(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}

const clientIp = (req: Request) => networkKey(req.headers.get("CF-Connecting-IP") || "unknown");

// ---- e-mail code ------------------------------------------------------------------------------ //

const emailOff = () => json({ error: "email sign-in is not configured" }, 503);

const tooManyCodes = () =>
  json({ error: "too many codes requested; wait a while and try again", reason: "rate_limited" }, 429);

/** One network's own requests, this hour and today, whatever the address. */
async function networkSlots(ip: string): Promise<Slot[]> {
  const i = await sha256Hex(ip);
  return [{ key: `i:${i}`, cap: SENDS_PER_HOUR, per: "send_hour" }, { key: `codesendnet:${i}`, cap: SENDS_PER_NETWORK_PER_DAY }];
}

/** Rows that say this address was signed in to from this network, or on this device. Kept in
 * limit_counts under the day they end (the sign-in token's own lifetime away), so they need no table
 * and are dropped with the other old counters. The network is hashed together with the address. */
async function signedFromKeys(email: string, net: string | null, device: string | null): Promise<string[]> {
  const e = await sha256Hex(email);
  const keys: string[] = [];
  if (net) keys.push(`signedfrom:${e}:n:${await sha256Hex(`${email}:${net}`)}`);
  if (device) keys.push(`signedfrom:${e}:d:${await sha256Hex(`${email}:${device}`)}`);
  return keys;
}

/** Remember where a completed sign-in came from. Never stops the sign-in. */
async function noteSignedFrom(db: D1Database, email: string, net: string | null, device: string | null, now: number): Promise<void> {
  try {
    const until = dayKey(now + TOKEN_TTL_SECONDS);
    await db.batch((await signedFromKeys(email, net, device)).flatMap((k) => [
      db.prepare("DELETE FROM limit_counts WHERE key = ?").bind(k),
      db.prepare("INSERT INTO limit_counts(key, day, n) VALUES(?, ?, 1) ON CONFLICT(key, day) DO NOTHING").bind(k, until),
    ]));
  } catch (err) {
    console.error("sign-in place not recorded:", err instanceof Error ? err.message : err);
  }
}

/** Does this request come from a network or device that signed in to this address before, or carry
 * the address's own sign-in token? */
async function signedInBefore(req: Request, env: Env, email: string, net: string, now: number): Promise<boolean> {
  const keys = await signedFromKeys(email, net, deviceFrom(req));
  const row = await env.DB.prepare(`SELECT 1 AS ok FROM limit_counts WHERE key IN (${keys.map(() => "?").join(", ")}) AND day >= ? LIMIT 1`)
    .bind(...keys, dayKey(now)).first();
  if (row) return true;
  const caller = await identify(req, env);
  return Boolean(caller) && (await emailOf(env.DB, caller!)) === email;
}

/** Count one code e-mail for this address from this network, for this address in all, and for this
 * network (this hour, and today), and take its slot of the shared mail budget; false when any is at
 * its limit, and then nothing is counted. One batch (one transaction, limits.ts takeAll): the checks
 * and the counts cannot be split by a parallel request.
 *
 * `known` (signedInBefore) may use the address's whole day; anyone else stops earlier, so the rest
 * stays for the person. Among the others a network's first code of the day needs only the
 * address's total, and its further ones also come out of a smaller part they share. */
async function allowSend(db: D1Database, email: string, ip: string, now: number,
                         o: { known: boolean; newAddress: boolean; mailLimit: number }): Promise<boolean> {
  const e = await sha256Hex(email), i = await sha256Hex(ip);
  const slots: Slot[] = [
    { key: `ei:${e}:${i}`, cap: SENDS_PER_HOUR, per: "send_hour" },
    { key: `e:${e}`, cap: o.known ? SENDS_PER_ADDRESS_PER_HOUR_KNOWN : SENDS_PER_ADDRESS_PER_HOUR, per: "send_hour" },
    ...await networkSlots(ip),
    { key: `codesend:${e}`, cap: o.known ? SENDS_PER_ADDRESS_PER_DAY_KNOWN : SENDS_PER_ADDRESS_PER_DAY },
    ...mailSlots("signin", o.mailLimit, { newAddress: o.newAddress }),
  ];
  if (o.known) return takeAll(db, slots, now);
  const from = (cap: number): Slot => ({ key: `codesendfrom:${e}:${i}`, cap });
  return (await takeAll(db, [...slots, from(1)], now)) ||
    takeAll(db, [...slots, from(SENDS_PER_ADDRESS_AND_NETWORK_PER_DAY), { key: `codesendmore:${e}`, cap: REPEAT_SENDS_PER_ADDRESS_PER_DAY }], now);
}

/** The day's guess budgets: kept apart from the codes, so a new code does not give more guesses.
 * Per address and network (a lockout for that network only), and per address in all. */
const failKey = async (email: string) => `codefail:${await sha256Hex(email)}`;
const netFailKey = async (email: string, net: string) => `codefailnet:${await sha256Hex(email)}:${await sha256Hex(net)}`;
/** Only this network's own guesses lock it out: wrong codes sent from other networks never stop the
 * owner from asking for a code or typing it. */
async function netLocked(db: D1Database, email: string, net: string, now: number): Promise<boolean> {
  return (await countToday(db, await netFailKey(email, net), now)) >= CODE_FAILS_PER_NETWORK_PER_DAY;
}
const tooManyFails = () =>
  json({ error: "too many wrong codes today; try again tomorrow or continue with Google", reason: "locked" }, 429);

export async function emailStart(req: Request, env: Env, now: number): Promise<Response> {
  const mailer = mailerFrom(env);
  if (!mailer) return emailOff();
  const email = normaliseEmail((await body(req)).email);
  if (!email) return json({ error: "enter a valid email address", reason: "bad_email" }, 400);
  const net = clientIp(req);
  if (await netLocked(env.DB, email, net, now)) return tooManyFails();
  const newAddress = !(await accountByEmail(env.DB, email));
  if (newAddress && !(await maySignIn(env, email))) {
    // Told now, without an e-mail. Counted for the network like a code, but not for the address or
    // the mail budget: nothing is sent.
    if (!(await takeAll(env.DB, await networkSlots(net), now))) return tooManyCodes();
    return json({ error: INVITE_MESSAGE, reason: INVITE_REQUIRED }, 403);
  }
  const known = !newAddress && await signedInBefore(req, env, email, net, now);
  if (!(await allowSend(env.DB, email, net, now, { known, newAddress, mailLimit: await mailDailyLimit(env) }))) {
    return tooManyCodes();
  }
  const code = newCode();
  const salt = tokenUrlsafe(16);
  // A new code replaces only this network's earlier code for the address; another network's live
  // code stays as it is. Ended codes are swept here.
  const netHash = await sha256Hex(net);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM signin_codes WHERE expires <= ?").bind(now),
    env.DB.prepare(
      "INSERT INTO signin_codes(email, net, code_hash, salt, expires, attempts, created) VALUES(?, ?, ?, ?, ?, 0, ?) " +
      "ON CONFLICT(email, net) DO UPDATE SET code_hash = excluded.code_hash, salt = excluded.salt, " +
      "expires = excluded.expires, attempts = 0, created = excluded.created")
      .bind(email, netHash, await codeHash(salt, email, code), salt, now + CODE_TTL_SECONDS, now),
  ]);
  let usage: SendUsage | void;
  try {
    usage = await mailer.send({
      to: email,
      subject: `Your SponsorJobs code is ${code}`,
      text: `Your SponsorJobs code is ${code}. It expires in 10 minutes.\n\n` +
            "If you did not ask for it, you can ignore this email.\n",
      html: emailHtml({ preheader: `${code} is your code. It expires in 10 minutes.`,
                        heading: "Your sign-in code", code, lines: ["It expires in 10 minutes."],
                        footnote: "If you did not ask for it, you can ignore this email." }),
    });
  } catch (err) {
    console.error(`sign-in code e-mail failed (${mailer.name}):`, err instanceof Error ? err.message : err);
    await giveMailBack(env.DB, "signin", now, { newAddress });
    return json({ error: "could not send the code; try again in a moment" }, 502);
  }
  await countSend(env, now, usage);     // the admin dashboard's Resend quota line and 80-a-day alert
  return json({ sent: true });
}

export async function emailVerify(req: Request, env: Env, now: number): Promise<Response> {
  if (!mailerFrom(env)) return emailOff();
  const b = await body(req);
  const email = normaliseEmail(b.email);
  const code = String(b.code ?? "").replace(/\s+/g, "");
  if (!email || !/^\d{6}$/.test(code)) return json({ error: "that code is not right", reason: "bad_code" }, 400);
  const db = env.DB;
  const net = clientIp(req);
  // Only the code this network asked for: a guess never reaches a code someone else asked for.
  // (A sign-in that moved networks between asking and typing asks again.)
  const target = { net: await sha256Hex(net) };
  // Take this guess from the day's budgets FIRST, atomically. This network's budget is a hard stop
  // (for this network only). Past the address-wide budget the guess still goes ahead, but it is the
  // code's last one, so nobody can lock the owner out by guessing from elsewhere.
  const netSlot: Slot = { key: await netFailKey(email, net), cap: CODE_FAILS_PER_NETWORK_PER_DAY };
  const addrSlot: Slot = { key: await failKey(email), cap: CODE_FAILS_PER_DAY };
  if (!(await takeDaily(db, netSlot.key, now, netSlot.cap))) return tooManyFails();
  const withinAddress = await takeDaily(db, addrSlot.key, now, addrSlot.cap);
  const taken = withinAddress ? [netSlot, addrSlot] : [netSlot];
  // Spend one attempt (atomically, only while the code is live and has attempts left); past the
  // address-wide budget, all of them, so parallel guesses still get one compare per code.
  const row = await db.prepare(
    "UPDATE signin_codes SET attempts = CASE WHEN ? THEN ? ELSE attempts + 1 END " +
    "WHERE email = ? AND net = ? AND attempts < ? AND expires > ? RETURNING code_hash, salt, attempts")
    .bind(withinAddress ? 0 : 1, MAX_CODE_ATTEMPTS, email, target.net, MAX_CODE_ATTEMPTS, now)
    .first<{ code_hash: string; salt: string; attempts: number }>();
  if (!row) {
    await giveBack(db, taken, now);                   // no code was guessed
    await db.prepare("DELETE FROM signin_codes WHERE email = ? AND (expires <= ? OR attempts >= ?)")
      .bind(email, now, MAX_CODE_ATTEMPTS).run();
    return json({ error: "this code has expired; ask for a new one", reason: "expired" }, 400);
  }
  if (!sameHex(row.code_hash, await codeHash(row.salt, email, code))) {
    if (row.attempts >= MAX_CODE_ATTEMPTS) {          // that was the last try: burn the code
      await db.prepare("DELETE FROM signin_codes WHERE email = ? AND net = ? AND code_hash = ?")
        .bind(email, target.net, row.code_hash).run();
    }
    return json({ error: "that code is not right", reason: "bad_code" }, 400);
  }
  await giveBack(db, taken, now);                     // a right code is not a wrong guess
  // Consume it: only one request can, even if the same right code arrives twice at once. The
  // address's other codes go with it.
  const used = await db.prepare("DELETE FROM signin_codes WHERE email = ? AND net = ? AND code_hash = ? RETURNING email")
    .bind(email, target.net, row.code_hash).first();
  if (!used) return json({ error: "this code has expired; ask for a new one", reason: "expired" }, 400);
  await db.prepare("DELETE FROM signin_codes WHERE email = ?").bind(email).run();
  if (!(await maySignIn(env, email))) return json({ error: INVITE_MESSAGE, reason: INVITE_REQUIRED }, 403);
  const { account_id, token } = await signInWithEmail(db, email, await identify(req, env));
  // The confirmed e-mail starts the free trial (src/trial.ts), once per e-mail and per computer.
  await startTrialAfterSignIn(db, account_id, now, deviceFrom(req));
  await noteSignedFrom(db, email, net, deviceFrom(req), now);
  return json({ token, account_id, email });
}

// ---- Continue with Google --------------------------------------------------------------------- //

export const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
export const STATE_COOKIE = "sj_gstate";
export const GOOGLE_DONE_PATH = "/account/google/done";
const DEFAULT_APP_CALLBACK = `http://127.0.0.1:57000${GOOGLE_DONE_PATH}`;
/** The engine's loopback ports: the installed app (57000), the dev app (57010, dev-start.sh) and
 * the test engine's browser mode (57100, dev-test.sh). APP_CALLBACK_PORTS replaces the list. */
export const DEFAULT_APP_PORTS = ["57000", "57010", "57100"];
export const REDIRECT_MAX_CHARS = 512;
export const GOOGLE_START_PER_HOUR = 30;          // per network

const googleOff = () => json({ error: "google sign-in is not configured" }, 503);
const googleOn = (env: Env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

export function appPorts(env?: Pick<Env, "APP_CALLBACK_PORTS">): string[] {
  const own = (env?.APP_CALLBACK_PORTS ?? "").split(",").map((x) => x.trim()).filter((x) => /^\d{1,5}$/.test(x));
  return own.length ? own : DEFAULT_APP_PORTS;
}

/** The app's callback page, only when it is the person's own machine: http://127.0.0.1 or
 * http://localhost on one of the engine's ports, at exactly `path`, no credentials in it.
 * Anything else is refused (no open redirect, and a token can never be sent to another page or
 * another listener). The fragment is dropped; the query (the app's own nonce) is kept. */
export function allowedRedirect(raw: string, path: string, ports: string[] = DEFAULT_APP_PORTS): string | null {
  if (!raw || raw.length > REDIRECT_MAX_CHARS) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname)) return null;
  if (u.username || u.password) return null;
  if (!ports.includes(u.port) || u.pathname !== path) return null;
  u.hash = "";
  return u.toString();
}

const b64url = (bytes: Uint8Array) => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const callbackUri = (req: Request, env: Env) =>
  env.GOOGLE_REDIRECT_URI || `${new URL(req.url).origin}/account/google/callback`;

const cookie = (value: string, maxAge: number) =>
  `${STATE_COOKIE}=${value}; Path=/account/google; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: {
    Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...extra } });
}

export async function googleStart(req: Request, env: Env, now: number): Promise<Response> {
  if (!googleOn(env)) return googleOff();
  const raw = new URL(req.url).searchParams.get("redirect") || DEFAULT_APP_CALLBACK;
  const target = allowedRedirect(raw, GOOGLE_DONE_PATH, appPorts(env));
  if (!target) return json({ error: "redirect must be the app's own sign-in page on this machine" }, 400);
  if (!(await takeHourly(env.DB, `gstart:${await sha256Hex(clientIp(req))}`,
                         now, GOOGLE_START_PER_HOUR))) {
    return json({ error: "too many tries; wait a while and try again", reason: "rate_limited" }, 429);
  }
  // A device token on the start request (e.g. the desktop shell's loadURL extraHeaders) means
  // "attach to this account" if the Google e-mail is new; a plain browser visit just signs in.
  const caller = await identify(req, env);
  // Which token started it, so the callback can check that token is still live (a sign-out
  // everywhere, a suspension or a deletion in between ends the attach). NULL without a token.
  const auth = req.headers.get("Authorization") ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const tokenHash = caller && bearer && (await resolve(env.DB, bearer, now)) === caller ? await sha256Hex(bearer) : null;
  const state = tokenUrlsafe(24);
  const verifier = tokenUrlsafe(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_states WHERE expires <= ?").bind(now),
    // The app's device hash (src/trial.ts) rides along to the callback, which is a browser redirect
    // and cannot carry the header itself. The header when the app loads this page itself; the
    // `device` query parameter when it opens the system browser (which cannot send a header).
    env.DB.prepare("INSERT INTO oauth_states(state_hash, redirect, account_id, verifier, expires, device_hash, token_hash) " +
                   "VALUES(?, ?, ?, ?, ?, ?, ?)")
      .bind(await sha256Hex(state), target, caller, verifier, now + OAUTH_STATE_TTL_SECONDS, deviceFrom(req) ?? deviceFromQuery(req),
            tokenHash),
  ]);
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: callbackUri(req, env),
    response_type: "code",
    scope: "openid email",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    access_type: "online",
    prompt: "select_account",
  });
  return redirect(`${GOOGLE_AUTH}?${q}`, { "Set-Cookie": cookie(state, OAUTH_STATE_TTL_SECONDS) });
}

function readCookie(req: Request, name: string): string {
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

/** The verified e-mail inside Google's id_token. Its signature is not re-checked: the token came
 * straight from Google's token endpoint over TLS in our own server-side exchange (as in
 * backend/google_oauth.py). The audience must still be our client, and the e-mail verified. */
export function emailFromIdToken(idToken: string, clientId: string): string | null {
  try {
    const part = idToken.split(".")[1] ?? "";
    const pad = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (part.length % 4)) % 4);
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(pad), (c) => c.charCodeAt(0))));
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(clientId)) return null;
    if (!["accounts.google.com", "https://accounts.google.com"].includes(claims.iss)) return null;
    if (claims.email_verified !== true && claims.email_verified !== "true") return null;
    return normaliseEmail(claims.email);
  } catch {
    return null;
  }
}

const expiredPage = () => new Response(
  "<!doctype html><meta charset=utf-8><title>SponsorJobs</title>" +
  "<p style=\"font:16px system-ui;margin:3em auto;max-width:32em\">This sign-in link has expired or was " +
  "already used. Go back to SponsorJobs and choose Continue with Google again.</p>",
  { status: 400, headers: { "content-type": "text/html; charset=utf-8", "Cache-Control": "no-store",
                            "Set-Cookie": cookie("", 0) } });

/** Is the account that started a Google sign-in still the starter's? With a token hash: that token
 * still exists, is inside its lifetime, and its account exists and is not suspended. Without one
 * (only the DEV_HEADER_AUTH fallback stores an account with no token): the account exists and is
 * not suspended, and the dev fallback is still on. */
async function starterLive(env: Env, accountId: string, tokenHash: string | null, now: number): Promise<boolean> {
  if (!tokenHash) {
    if (env.DEV_HEADER_AUTH !== "1") return false;
    return Boolean(await env.DB.prepare("SELECT 1 AS ok FROM accounts WHERE account_id = ? AND suspended_at IS NULL")
      .bind(accountId).first());
  }
  return Boolean(await env.DB.prepare(
    "SELECT 1 AS ok FROM tokens t JOIN accounts a ON a.account_id = t.account_id " +
    "WHERE t.token_hash = ? AND t.account_id = ? AND a.suspended_at IS NULL " +
    "AND (t.last_used_at IS NULL OR t.last_used_at = 0 OR ? - t.last_used_at <= ?)")
    .bind(tokenHash, accountId, now, TOKEN_TTL_SECONDS).first());
}

export async function googleCallback(req: Request, env: Env, now: number): Promise<Response> {
  if (!googleOn(env)) return googleOff();
  const p = new URL(req.url).searchParams;
  const state = p.get("state") ?? "";
  if (!state) return expiredPage();
  // One-time: the row is consumed by this lookup, whatever happens next.
  const row = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE state_hash = ? RETURNING redirect, account_id, verifier, expires, device_hash, token_hash")
    .bind(await sha256Hex(state)).first<{ redirect: string; account_id: string | null; verifier: string; expires: number;
                                          device_hash: string | null; token_hash: string | null }>();
  if (!row || row.expires <= now) return expiredPage();
  const clear = { "Set-Cookie": cookie("", 0) };
  const fail = (why: string) => redirect(`${row.redirect}#error=${why}`, clear);
  // The browser finishing must be the one that started (login-CSRF guard).
  if (!sameHex(readCookie(req, STATE_COOKIE), state)) return fail("signin_failed");
  if (p.get("error")) return fail("cancelled");          // e.g. the person pressed Cancel at Google
  const code = p.get("code");
  if (!code) return fail("signin_failed");
  let email: string | null = null;
  try {
    const res = await fetch(GOOGLE_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: callbackUri(req, env), grant_type: "authorization_code", code_verifier: row.verifier,
      }),
    });
    if (!res.ok) throw new Error(`google token ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const idToken = ((await res.json()) as { id_token?: string }).id_token;
    email = idToken ? emailFromIdToken(idToken, env.GOOGLE_CLIENT_ID!) : null;
  } catch (err) {
    console.error("google code exchange failed:", err instanceof Error ? err.message : err);
  }
  if (!email) return fail("signin_failed");
  if (!(await maySignIn(env, email))) return fail(INVITE_REQUIRED);
  // A flow started with a token attaches to that account only while the token still is what it
  // was at the start: not signed out (one device or everywhere), not expired, its account not
  // suspended or deleted. Otherwise the flow fails; nothing is attached and no token is given.
  if (row.account_id && !(await starterLive(env, row.account_id, row.token_hash, now))) return fail("signin_failed");
  const { account_id, token } = await signInWithEmail(env.DB, email, row.account_id);
  await startTrialAfterSignIn(env.DB, account_id, now, row.device_hash);
  await noteSignedFrom(env.DB, email, clientIp(req), row.device_hash, now);
  return redirect(`${row.redirect}#token=${encodeURIComponent(token)}`, clear);
}
