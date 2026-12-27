// Accounts and bearer-token identity, ported from backend/accounts.py: the anonymous device
// account, plus the passwordless "sign in with an e-mail" rule (signInWithEmail) shared by the
// e-mail code and Google routes in signin.ts.
//
// Same token scheme as Python, so a token minted by either broker resolves in the other after a
// data move: 32 random bytes as url-safe base64 (secrets.token_urlsafe(32)), stored only as the
// sha256 hex of its UTF-8 bytes. The account id is "acct_" + 16 hex chars (secrets.token_hex(8)).

import type { Env } from "./env";

const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Python's secrets.token_urlsafe: base64url without padding. */
export function tokenUrlsafe(nbytes: number): string {
  let bin = "";
  for (const b of randomBytes(nbytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A sign-in or invite e-mail as stored (trimmed, lowercased), or null unless it is ONE bare
 * address (an RFC 5322 addr-spec in its plain dot-atom form): no display name, angle brackets,
 * quotes, comments, spaces, commas or second @. Anything richer ("a<x@gmail.com>") could reach a
 * different mailbox at the mail provider than the string we store, so one inbox could hold many
 * accounts and trials under different spellings. ASCII only; an IDN domain comes as xn--. */
export function plainEmail(v: unknown): string | null {
  const e = String(v ?? "").trim().toLowerCase();
  if (e.length > 254) return null;
  const m = /^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59}))$/.exec(e);
  if (!m || m[1]!.length > 64) return null;
  return e;
}

/** Unix seconds, for the created_at / email_at columns the admin dashboard reads. */
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

// Token lifetime (migrations/0015_token_expiry.sql). A token is good for 180 days from its last
// use, rolling: every authenticated call inside the window extends it, so an app in regular use
// never signs out, and a token left on a lost or sold machine stops working by itself. The
// extension is written at most once a day per token, not on every call. A row with
// last_used_at = 0 (a token imported from the Python broker) counts as used now.
export const TOKEN_TTL_SECONDS = 180 * 24 * 60 * 60;
export const TOKEN_TOUCH_SECONDS = 24 * 60 * 60;

export function newAccountId(): string {
  return "acct_" + hex(randomBytes(8).buffer as ArrayBuffer);
}

/** Create an anonymous account and its first token. The raw token is returned once and never
 * stored; both rows are written in one batch so an account never exists without its token. */
export async function register(db: D1Database): Promise<{ account_id: string; token: string }> {
  const account_id = newAccountId();
  const token = tokenUrlsafe(32);
  await db.batch([
    db.prepare("INSERT INTO accounts(account_id, created_at) VALUES(?, ?)").bind(account_id, nowSeconds()),
    db.prepare("INSERT INTO tokens(token_hash, account_id, last_used_at) VALUES(?, ?, ?)")
      .bind(await sha256Hex(token), account_id, nowSeconds()),
  ]);
  return { account_id, token };
}

/** Bearer token -> account id, or null. The lookup is by hash; the stored hash is then compared
 * in constant time as well, so nothing about a near-miss token can be learned from timing. A
 * suspended account (admin dashboard) resolves to null, so every route treats it as signed out. */
export async function resolve(db: D1Database, token: string, now: number = nowSeconds()): Promise<string | null> {
  if (!token) return null;
  const h = await sha256Hex(token);
  const row = await db.prepare(
    "SELECT t.token_hash, t.account_id, t.last_used_at, a.suspended_at FROM tokens t " +
    "LEFT JOIN accounts a ON a.account_id = t.account_id WHERE t.token_hash = ?")
    .bind(h).first<{ token_hash: string; account_id: string; last_used_at: number | null; suspended_at: number | null }>();
  if (!row || row.suspended_at) return null;
  const a = enc.encode(row.token_hash);
  const b = enc.encode(h);
  if (!(a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b))) return null;
  const last = row.last_used_at || 0;
  if (last && now - last > TOKEN_TTL_SECONDS) {
    // Expired: gone for good (the app sees 401 and shows signed out).
    await db.prepare("DELETE FROM tokens WHERE token_hash = ?").bind(h).run();
    return null;
  }
  if (!last || now - last >= TOKEN_TOUCH_SECONDS) {
    await db.prepare("UPDATE tokens SET last_used_at = ? WHERE token_hash = ?").bind(now, h).run();
  }
  return row.account_id;
}

/** Revoke one bearer token (sign-out): its row is deleted, so it never resolves again, on this
 * broker or after a data move. True when a token was removed. The account and its other devices'
 * tokens are untouched. */
export async function revokeToken(db: D1Database, token: string): Promise<boolean> {
  if (!token) return false;
  const r = await db.prepare("DELETE FROM tokens WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return (r.meta.changes ?? 0) > 0;
}

/** End every bearer token of an account (sign-out everywhere). Returns how many ended. */
export async function revokeAccountTokens(db: D1Database, accountId: string): Promise<number> {
  const r = await db.prepare("DELETE FROM tokens WHERE account_id = ?").bind(accountId).run();
  return r.meta.changes ?? 0;
}

export async function emailOf(db: D1Database, accountId: string): Promise<string | null> {
  const row = await db.prepare("SELECT email FROM accounts WHERE account_id = ?")
    .bind(accountId).first<{ email: string | null }>();
  return row?.email || null;
}

/** The X-Tailor-User dev fallback, or null. The header stands in for a bearer token ONLY when
 * DEV_HEADER_AUTH=1 AND the request did not arrive on a production host. The deployed Worker answers
 * only on *.sponsorjobs.ai (custom_domain routes, workers_dev:false), so even a stray DEV_HEADER_AUTH=1
 * in production can never turn a client-supplied header into an account — the header is honoured only
 * under local dev (localhost / 127.0.0.1) and the tests (broker.test / api.test). Defence in depth
 * on top of the var being "0" in prod. */
export function devHeaderUser(req: Request, env: Env): string | null {
  if (env.DEV_HEADER_AUTH !== "1") return null;
  const host = new URL(req.url).hostname.toLowerCase();
  if (host === "sponsorjobs.ai" || host.endsWith(".sponsorjobs.ai")) return null;
  return req.headers.get("X-Tailor-User") || null;
}

/** Who is calling: a valid bearer token wins; otherwise the X-Tailor-User dev fallback
 * (devHeaderUser). In production an unknown or missing token is simply no user (401). */
export async function identify(req: Request, env: Env): Promise<string | null> {
  const auth = req.headers.get("Authorization") ?? "";
  if (auth.startsWith("Bearer ")) {
    const id = await resolve(env.DB, auth.slice("Bearer ".length).trim());
    if (id) return id;
  }
  return devHeaderUser(req, env);
}

/** Count one new account for this network today; false once the daily limit is reached. One
 * guarded upsert, so parallel sign-ups from one IP cannot slip past the limit. Older days are
 * dropped in the same batch to keep the table small. */
export async function allowRegistration(db: D1Database, ip: string, day: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false;
  const [, counted] = await db.batch<{ n: number }>([
    db.prepare("DELETE FROM register_limits WHERE day < ?").bind(day),
    db.prepare(
      "INSERT INTO register_limits(ip_hash, day, n) VALUES(?, ?, 1) " +
      "ON CONFLICT(ip_hash, day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n")
      .bind(await sha256Hex(ip), day, limit),
  ]);
  return counted!.results.length > 0;
}

/** A new bearer token for an existing account (the raw value is returned once, never stored). */
export async function issueToken(db: D1Database, accountId: string): Promise<string> {
  const token = tokenUrlsafe(32);
  await db.prepare("INSERT INTO tokens(token_hash, account_id, last_used_at) VALUES(?, ?, ?)")
    .bind(await sha256Hex(token), accountId, nowSeconds()).run();
  return token;
}

export async function accountByEmail(db: D1Database, email: string): Promise<string | null> {
  const row = await db.prepare("SELECT account_id FROM accounts WHERE email = ?")
    .bind(email).first<{ account_id: string }>();
  return row?.account_id ?? null;
}

/** The one rule both sign-in methods use, once the e-mail is PROVEN (a correct code, or Google's
 * verified e-mail):
 *  1. the e-mail already belongs to an account -> log in to it (a fresh token; the device switches
 *     to that account; the caller's anonymous account is left as it was);
 *  2. otherwise, the caller's own account has no e-mail yet -> attach the e-mail to it, so its
 *     pass, credits and usage stay (account id unchanged; a fresh token is returned and the
 *     account's earlier tokens end, so a copy of an old one does not gain the e-mail account);
 *  3. otherwise (no caller, or the caller is already signed in as another e-mail) -> a new account
 *     with this e-mail. An existing e-mail is never silently replaced.
 * The UNIQUE e-mail column settles races: whoever loses a parallel claim falls back to rule 1. */
export async function signInWithEmail(db: D1Database, email: string, callerId: string | null):
    Promise<{ account_id: string; token: string }> {
  const existing = await accountByEmail(db, email);
  if (existing) return { account_id: existing, token: await issueToken(db, existing) };
  if (callerId) {
    try {
      const r = await db.prepare("UPDATE accounts SET email = ?, email_at = ? WHERE account_id = ? AND email IS NULL")
        .bind(email, nowSeconds(), callerId).run();
      if ((r.meta.changes ?? 0) > 0) {
        await revokeAccountTokens(db, callerId);
        return { account_id: callerId, token: await issueToken(db, callerId) };
      }
    } catch {
      return loginExisting(db, email);                 // someone else claimed the e-mail just now
    }
  }
  const account_id = newAccountId();
  const token = tokenUrlsafe(32);
  try {
    await db.batch([
      db.prepare("INSERT INTO accounts(account_id, email, created_at, email_at) VALUES(?, ?, ?, ?)")
        .bind(account_id, email, nowSeconds(), nowSeconds()),
      db.prepare("INSERT INTO tokens(token_hash, account_id, last_used_at) VALUES(?, ?, ?)")
        .bind(await sha256Hex(token), account_id, nowSeconds()),
    ]);
  } catch {
    return loginExisting(db, email);
  }
  return { account_id, token };
}

async function loginExisting(db: D1Database, email: string) {
  const id = await accountByEmail(db, email);
  if (!id) throw new Error("e-mail claim failed without an owner");
  return { account_id: id, token: await issueToken(db, id) };
}
