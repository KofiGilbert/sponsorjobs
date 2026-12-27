// Crash reports from the desktop app (2026-12-23, owner decision "use our own server for the crash
// reports"). Migration 0044. The app side is shell-electron/crash_watch.js; the dashboard page is
// src/admin_crashes.ts.
//
// Industry pattern: VS Code, Slack and Discord keep a Crashpad minidump and a small local log, and
// send them to their own collector. Here the app asks at the next launch ("Send a report so we can
// fix it?") and only "Send report" calls:
//
//   POST /crash  {kind, reason, app_version, os, os_version, arch, crashed_at, log, dump_b64?, dump_encoding?, dump_bytes?}
//
// With the account's bearer token when the app has one; a report with no token (or one the broker
// does not know) is taken too, so an install that never got an account can still report. Limits:
// CRASH_ACCOUNT_DAILY reports an account a UTC day, CRASH_NETWORK_DAILY a network a day without an
// account; past either the answer is 429 crash_limit and nothing is kept. A body over MAX_BODY_BYTES
// is refused (413). The app sends the minidump gzipped (dump_encoding "gzip"); one over MAX_DUMP_BYTES as sent is dropped; one under it is kept in CRASH_BUCKET
// (a PRIVATE R2 bucket, never the public feed bucket) when that is bound, else dropped. The log is
// cut to MAX_LOG_CHARS and e-mail addresses in it are blanked again here (the app already does).
// Rows older than KEEP_DAYS go, with their dumps, whenever a new report is kept.

import { identify } from "./accounts";
import type { Env } from "./env";
import { networkKey, takeDaily } from "./limits";

export const KINDS = ["main", "renderer", "engine", "other"] as const;
export type CrashKind = (typeof KINDS)[number];
export const OSES = ["windows", "macos", "linux", "other"] as const;
export const MAX_BODY_BYTES = 1_600_000;          // a 1 MB dump in base64 (1.34 MB) and the log
export const MAX_DUMP_BYTES = 1024 * 1024;
export const MAX_LOG_CHARS = 64_000;
export const CRASH_ACCOUNT_DAILY = 10;
export const CRASH_NETWORK_DAILY = 20;
export const KEEP_DAYS = 90;

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

/** One line of plain text: control characters out, spaces folded, capped. */
const line = (v: unknown, max: number): string => {
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max) : s;
};
/** The log: lines kept, other control characters out, e-mails blanked, the newest MAX_LOG_CHARS. */
export function cleanLog(v: unknown): string {
  // Cut to the newest characters first, and bound the address parts, so a
  // long run of letters cannot make the address pattern backtrack for seconds.
  let s = String(v ?? "");
  if (s.length > MAX_LOG_CHARS) s = s.slice(s.length - MAX_LOG_CHARS);
  s = s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
    .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g, "[email]");
  if (s.length > MAX_LOG_CHARS) s = s.slice(s.length - MAX_LOG_CHARS);
  return s;
}

function decodeDump(b64: unknown): Uint8Array | null {
  if (typeof b64 !== "string" || !b64 || b64.length > Math.ceil(MAX_DUMP_BYTES / 3) * 4 + 4) return null;
  try {
    const bin = atob(b64);
    if (bin.length > MAX_DUMP_BYTES) return null;
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export interface CrashInput {
  kind: CrashKind; reason: string; app_version: string; os: string; os_version: string; arch: string; crashed_at: number; log: string;
}

/** The report's fields, checked and trimmed. Unknown values become "other" or "". */
export function cleanReport(b: Record<string, unknown>, now: number): CrashInput {
  const kind = (KINDS as readonly string[]).includes(String(b.kind)) ? (b.kind as CrashKind) : "other";
  const os = (OSES as readonly string[]).includes(String(b.os)) ? String(b.os) : "other";
  const ver = line(b.app_version, 40);
  const at = Math.floor(Number(b.crashed_at));
  return {
    kind, os,
    reason: line(b.reason, 120),
    app_version: /^[0-9A-Za-z.+_-]{1,40}$/.test(ver) ? ver : "",
    os_version: line(b.os_version, 60),
    arch: /^[a-z0-9_]{1,16}$/.test(String(b.arch)) ? String(b.arch) : "",
    crashed_at: Number.isFinite(at) && at > now - KEEP_DAYS * 86_400 && at <= now + 86_400 ? at : now,
    log: cleanLog(b.log),
  };
}

export async function crashReport(req: Request, env: Env, nowMs: number): Promise<Response> {
  const now = Math.floor(nowMs / 1000);
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json({ error: "report too large", reason: "too_large" }, 413);
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return json({ error: "report too large", reason: "too_large" }, 413);
  let b: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    b = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "send the report as JSON" }, 400);
  }
  // the app always names its version: a body without one is not a crash report (an empty POST
  // stored a blank row in the admin list, 2026-12-23)
  if (!cleanReport(b, now).app_version) return json({ error: "not a crash report", reason: "no_version" }, 400);
  const user = await identify(req, env);
  // One atomic daily counter, per account when signed in, else per network. The guarded counter (one
  // INSERT .. ON CONFLICT .. WHERE n < cap) is what holds the cap: a read-then-count check let a burst
  // of concurrent reports from one account slip past CRASH_ACCOUNT_DAILY and write extra rows + dumps.
  const key = user ? `crash:acct:${user}` : `crash:${networkKey(req.headers.get("CF-Connecting-IP") || "unknown")}`;
  if (!(await takeDaily(env.DB, key, now, user ? CRASH_ACCOUNT_DAILY : CRASH_NETWORK_DAILY))) {
    return json({ error: "too many reports today", reason: "crash_limit" }, 429);
  }
  const r = cleanReport(b, now);
  const dump = env.CRASH_BUCKET ? decodeDump(b.dump_b64) : null;
  let dumpKey: string | null = null;
  if (dump && env.CRASH_BUCKET) {
    const gz = b.dump_encoding === "gzip";
    dumpKey = `crash/${new Date(now * 1000).toISOString().slice(0, 10)}/${crypto.randomUUID()}.dmp${gz ? ".gz" : ""}`;
    try {
      await env.CRASH_BUCKET.put(dumpKey, dump, { httpMetadata: { contentType: "application/octet-stream" } });
    } catch (err) {
      console.error("crash dump not stored:", err instanceof Error ? err.message : err);
      dumpKey = null;
    }
  }
  const row = await env.DB.prepare(
    "INSERT INTO crash_reports(created_at, crashed_at, account_id, kind, reason, app_version, os, os_version, arch, log, dump_key, dump_bytes) " +
    "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .bind(now, r.crashed_at, user, r.kind, r.reason, r.app_version, r.os, r.os_version, r.arch, r.log, dumpKey,
          dumpKey ? Math.max(dump!.length, Math.min(Math.floor(Number(b.dump_bytes) || 0), 256 * 1024 * 1024)) : 0)
    .first<{ id: number }>();
  await prune(env, now);
  return json({ ok: true, id: row?.id ?? null, dump_kept: !!dumpKey });
}

/** Rows older than KEEP_DAYS, and their dumps. */
async function prune(env: Env, now: number): Promise<void> {
  const cut = now - KEEP_DAYS * 86_400;
  try {
    if (env.CRASH_BUCKET) {
      const old = (await env.DB.prepare("SELECT dump_key FROM crash_reports WHERE created_at < ? AND dump_key IS NOT NULL LIMIT 100")
        .bind(cut).all<{ dump_key: string }>()).results.map((x) => x.dump_key);
      if (old.length) await env.CRASH_BUCKET.delete(old);
    }
    await env.DB.prepare("DELETE FROM crash_reports WHERE created_at < ?").bind(cut).run();
  } catch (err) {
    console.error("crash prune failed:", err instanceof Error ? err.message : err);
  }
}

// ---- for the dashboard (src/admin_crashes.ts) -------------------------------------------------- //

export interface CrashRow {
  id: number; created_at: number; crashed_at: number; account_id: string | null; email: string | null; kind: CrashKind; reason: string;
  app_version: string; os: string; os_version: string; arch: string; dump_key: string | null; dump_bytes: number;
}
export interface CrashDetail extends CrashRow { log: string }
export interface VersionCount { app_version: string; n: number; last: number }

const ROW_COLS = "c.id, c.created_at, c.crashed_at, c.account_id, a.email, c.kind, c.reason, c.app_version, c.os, c.os_version, c.arch, " +
  "c.dump_key, c.dump_bytes";

/** The newest reports first (no log text), at most `limit`, optionally of one app version. */
export async function listCrashes(db: D1Database, o: { limit?: number; version?: string } = {}): Promise<CrashRow[]> {
  const where = o.version !== undefined ? "WHERE c.app_version = ?" : "";
  const stmt = db.prepare(`SELECT ${ROW_COLS} FROM crash_reports c LEFT JOIN accounts a ON a.account_id = c.account_id ${where} ` +
    "ORDER BY c.id DESC LIMIT ?");
  const args: Array<string | number> = o.version !== undefined ? [o.version, o.limit ?? 100] : [o.limit ?? 100];
  return (await stmt.bind(...args).all<CrashRow>()).results;
}

export async function crashById(db: D1Database, id: number): Promise<CrashDetail | null> {
  return await db.prepare(`SELECT ${ROW_COLS}, c.log FROM crash_reports c LEFT JOIN accounts a ON a.account_id = c.account_id WHERE c.id = ?`)
    .bind(id).first<CrashDetail>();
}

/** Reports per app version over the last `days`, the most first. */
export async function countsByVersion(db: D1Database, now: number, days = 30): Promise<VersionCount[]> {
  return (await db.prepare("SELECT app_version, COUNT(*) AS n, MAX(created_at) AS last FROM crash_reports WHERE created_at >= ? " +
    "GROUP BY app_version ORDER BY n DESC, last DESC LIMIT 20").bind(now - days * 86_400).all<VersionCount>()).results;
}

export async function crashTotals(db: D1Database, now: number): Promise<{ day: number; week: number; month: number; people: number }> {
  const r = await db.prepare(
    "SELECT COALESCE(SUM(created_at >= ?), 0) AS day, COALESCE(SUM(created_at >= ?), 0) AS week, COUNT(*) AS month, " +
    "COUNT(DISTINCT account_id) AS people FROM crash_reports WHERE created_at >= ?")
    .bind(now - 86_400, now - 7 * 86_400, now - 30 * 86_400).first<{ day: number; week: number; month: number; people: number }>();
  return { day: Number(r?.day) || 0, week: Number(r?.week) || 0, month: Number(r?.month) || 0, people: Number(r?.people) || 0 };
}

/** The newest report this admin has seen on the Crashes page (0 = none yet). */
export async function lastSeen(db: D1Database, admin: string): Promise<number> {
  const r = await db.prepare("SELECT last_id FROM crash_seen WHERE admin = ?").bind(admin.toLowerCase()).first<{ last_id: number }>();
  return Number(r?.last_id) || 0;
}

/** How many reports came in since this admin last opened the Crashes page (the sidebar's number). */
export async function newCrashCount(db: D1Database, admin: string): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM crash_reports WHERE id > COALESCE((SELECT last_id FROM crash_seen WHERE admin = ?), 0)")
    .bind(admin.toLowerCase()).first<{ n: number }>();
  return Number(r?.n) || 0;
}

/** Opening the Crashes page: every report up to the newest counts as seen for this admin. */
export async function markSeen(db: D1Database, admin: string, now: number): Promise<void> {
  await db.prepare("INSERT INTO crash_seen(admin, last_id, seen_at) VALUES(?1, COALESCE((SELECT MAX(id) FROM crash_reports), 0), ?2) " +
    "ON CONFLICT(admin) DO UPDATE SET last_id = MAX(crash_seen.last_id, excluded.last_id), seen_at = excluded.seen_at")
    .bind(admin.toLowerCase(), now).run();
}
