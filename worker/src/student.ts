// The student price check (owner decision 2026-11-20): free and self-built, no paid service.
//
// A signed-in person gives a school e-mail (owner decision 2026-12-09: the school e-mail only, no
// graduation month, like Notion and GitHub Education); a 6-digit code goes to the school address
// through the existing mailer and they type it back. The student price then holds for 12 months
// after the check (the month of the check plus 12), and the person confirms a school e-mail again
// to keep it (Spotify Student and GitHub style). Everyone else sees the Standard price.
//
// Checks made before 2026-12-09 stored a graduation month and earned graduation month + 24 months;
// such a row keeps whichever rule gives the later date. A new check stores "" for the month (the
// column is NOT NULL) and ignores any grad_month the app still sends (the app sends this month so
// an older broker, which required one, accepts the check too).
//
// What is stored (migrations/0014): the school DOMAIN, a sha256 of the school address (one school
// e-mail verifies one account), the old graduation month if any, and the date. Never the address.
// Codes follow the sign-in code rules (src/signin.ts): 10 minutes, 5 attempts spent before the
// compare, at most 5 code e-mails an hour per school address, per account and per network (the
// sign-in code's networkKey: an IPv4 address, or an IPv6 /64), and 5 a day per account, all counted
// only when every one is under its limit, plus a slot of the shared daily mail budget
// (src/mail_budget.ts). Guesses are counted before the compare: at most 10 a day per account and 20
// per network, across all codes.

import { identify, sha256Hex, tokenUrlsafe } from "./accounts";
import type { Env } from "./env";
import { giveBack, networkKey, type Slot, takeAll } from "./limits";
import { giveMailBack, mailDailyLimit, mailSlots } from "./mail_budget";
import { countSend, mailerFrom, type SendUsage } from "./mailer";
import { newCode, normaliseEmail } from "./signin";

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The academic e-mail endings that count as a school address, in ONE place. A school address is
 * one whose domain IS one of these or ends with "." + one of these (so mail.example.edu counts).
 * Add a country here when someone asks; nothing else needs to change. */
export const ACADEMIC_SUFFIXES: readonly string[] = [
  "edu",                                                   // United States
  "ac.uk", "edu.au", "ac.nz", "ac.in", "edu.in",           // UK, Australia, New Zealand, India
  "edu.gh", "edu.ng", "ac.ke", "ac.za", "ac.ug", "ac.tz",  // Ghana, Nigeria, Kenya, South Africa, Uganda, Tanzania
  "ac.rw", "edu.et", "edu.eg", "ac.zm", "ac.zw", "ac.bw",  // Rwanda, Ethiopia, Egypt, Zambia, Zimbabwe, Botswana
  "edu.cm", "edu.sn",                                      // Cameroon, Senegal
  "edu.sg", "edu.my", "edu.ph", "edu.pk", "ac.bd", "edu.bd", "ac.lk", "edu.np",
  "edu.cn", "edu.hk", "edu.tw", "ac.jp", "ac.kr", "ac.th", "ac.id", "edu.vn",
  "ac.il", "edu.tr", "edu.sa", "ac.ae", "ac.ir",
  "edu.br", "edu.mx", "edu.ar", "edu.co", "edu.pe", "edu.ec", "edu.uy",
  "ac.at", "ac.cy",
];

export const VERIFIED_MONTHS = 12;          // the student price holds this long after a check
export const STUDENT_WINDOW_MONTHS = 24;     // an older check with a graduation month: grad + 24
export const CODE_TTL_SECONDS = 10 * 60;
export const MAX_CODE_ATTEMPTS = 5;
export const SENDS_PER_HOUR = 5;
export const SENDS_PER_ACCOUNT_PER_DAY = 5;
export const GUESSES_PER_DAY = 10;            // per account, across all its codes
export const GUESSES_PER_NETWORK_PER_DAY = 20;

/** The academic domain of an address ("a@mail.example.ac.uk" -> "mail.example.ac.uk"), or null
 * when it is not a school address. */
export function schoolDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1).toLowerCase();
  for (const s of ACADEMIC_SUFFIXES) {
    // The bare suffix ("edu") is not a school; there must be a name in front of it.
    if (domain.endsWith(`.${s}`) && domain.length > s.length + 1) return domain;
  }
  return null;
}

/** "YYYY-MM" -> a month index (year * 12 + month - 1), or null when it is not a real month. */
export function monthIndex(m: string): number | null {
  const x = /^(\d{4})-(\d{2})$/.exec(String(m ?? "").trim());
  if (!x) return null;
  const y = Number(x[1]), mo = Number(x[2]);
  if (y < 1990 || y > 2200 || mo < 1 || mo > 12) return null;
  return y * 12 + mo - 1;
}

const monthIndexAt = (nowSec: number) => {
  const d = new Date(nowSec * 1000);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};

const monthLabel = (idx: number) => `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;

export interface StudentRow { school_domain: string; grad_month: string | null; verified_at: number }
type Checked = Pick<StudentRow, "grad_month" | "verified_at">;

/** The last month index the student price is offered for a stored check: the month of the check +
 * 12, or (an older check with a graduation month) graduation month + 24 if that is later. */
function throughIndex(v: Checked): number {
  const byCheck = monthIndexAt(v.verified_at) + VERIFIED_MONTHS;
  const g = monthIndex(v.grad_month ?? "");
  return g === null ? byCheck : Math.max(byCheck, g + STUDENT_WINDOW_MONTHS);
}

/** The last month ("YYYY-MM") the student price is offered for a stored check. */
export const eligibleThrough = (v: Checked): string => monthLabel(throughIndex(v));

/** Whether a stored check still earns the student price at `now`: the current month is no later
 * than eligibleThrough. After that the person confirms a school e-mail again. */
export function studentEligible(v: Checked | null | undefined, now: number): boolean {
  return !!v && monthIndexAt(now) <= throughIndex(v);
}

export async function studentRow(db: D1Database, user: string): Promise<StudentRow | null> {
  return db.prepare("SELECT school_domain, grad_month, verified_at FROM student_verifications WHERE user = ?")
    .bind(user).first<StudentRow>();
}

/** What the app shows about the student check. */
export function studentStatus(v: StudentRow | null, now: number) {
  return {
    verified: Boolean(v),
    eligible: studentEligible(v, now),
    school_domain: v?.school_domain ?? null,
    grad_month: v?.grad_month || null,
    eligible_through: v ? eligibleThrough(v) : null,
    verified_at: v?.verified_at ?? null,
  };
}

const codeHash = (salt: string, user: string, code: string) => sha256Hex(`${salt}:student:${user}:${code}`);

function sameHex(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}

/** Count one code e-mail for this school address, this account and this network this hour, this
 * account today, and its slot of the shared mail budget; false when any of them is at the limit, and
 * then NOTHING is counted (limits.ts takeAll, one batch), so a caller whose own account or network
 * is used up cannot use up a school address's hour. */
async function allowSend(db: D1Database, emailHash: string, user: string, net: string, now: number, mailLimit: number): Promise<boolean> {
  const uh = await sha256Hex(user);
  const slots: Slot[] = [
    { key: `se:${emailHash}`, cap: SENDS_PER_HOUR, per: "send_hour" },
    { key: `su:${uh}`, cap: SENDS_PER_HOUR, per: "send_hour" },
    { key: `si:${await sha256Hex(net)}`, cap: SENDS_PER_HOUR, per: "send_hour" },
    { key: `stusend:${uh}`, cap: SENDS_PER_ACCOUNT_PER_DAY },
    ...mailSlots("student", mailLimit),
  ];
  return takeAll(db, slots, now);
}

/** The day's guess budgets for a student code, per account and per network. */
async function guessSlots(user: string, net: string): Promise<Slot[]> {
  return [{ key: `stufail:${await sha256Hex(user)}`, cap: GUESSES_PER_DAY },
          { key: `stufailnet:${await sha256Hex(net)}`, cap: GUESSES_PER_NETWORK_PER_DAY }];
}

const netOf = (req: Request) => networkKey(req.headers.get("CF-Connecting-IP") || "unknown");

/** The signed-in caller, or the Response to answer instead. The check belongs to an account with
 * an e-mail, like buying, so it follows the person to any device. */
async function caller(req: Request, env: Env): Promise<string | Response> {
  const user = await identify(req, env);
  if (!user) return json({ error: "no user" }, 401);
  const e = await env.DB.prepare("SELECT email FROM accounts WHERE account_id = ?").bind(user)
    .first<{ email: string | null }>();
  if (!e?.email) return json({ error: "sign in first", reason: "sign_in_required" }, 401);
  return user;
}

/** GET /account/student: where the caller stands. */
export async function studentGet(req: Request, env: Env, now: number): Promise<Response> {
  const user = await identify(req, env);
  if (!user) return json({ error: "no user" }, 401);
  return json(studentStatus(await studentRow(env.DB, user), now));
}

/** POST /account/student/start {email}: send a code to the school address. A grad_month in the body
 * (the app sends one so an older broker accepts the check) is ignored. Allowed again once an older
 * check no longer earns the student price. */
/** The school's own domain: the one name in front of its academic suffix ("mail.cs.uni.ac.uk" ->
 * "uni.ac.uk", "alumni.uni.edu" -> "uni.edu"), or the domain as it is when it is not a school's. */
export function schoolBaseDomain(domain: string): string {
  const d = domain.toLowerCase();
  let best = "";
  for (const s of ACADEMIC_SUFFIXES) if (d.endsWith(`.${s}`) && s.length > best.length) best = s;
  if (!best) return d;
  const name = d.slice(0, -(best.length + 1)).split(".").filter(Boolean).at(-1);
  return name ? `${name}.${best}` : d;
}

/** The school address as one mailbox, for the one-school-e-mail-one-account rule: lowercased, the
 * local part's +tag removed (as the trial's canonical e-mail does, src/trial.ts), and the host read
 * as the school's own domain, so "a@uni.edu", "a@mail.uni.edu" and "a+2@cs.uni.edu" are one. A
 * school that delivers one mailbox at several hosts is then counted once; the price of that is that
 * two people with the same local part on two of one school's sub-domains count as one address too
 * (rare: schools give one address space). Dots stay: only Gmail is known to ignore them, and the
 * trial's rule drops them for gmail.com alone. */
export function canonicalSchoolEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 0) return e;
  const local = e.slice(0, at), plus = local.indexOf("+");
  return `${plus > 0 ? local.slice(0, plus) : local}@${schoolBaseDomain(e.slice(at + 1))}`;
}

export async function studentStart(req: Request, env: Env, now: number): Promise<Response> {
  const mailer = mailerFrom(env);
  if (!mailer) return json({ error: "email is not configured" }, 503);
  const user = await caller(req, env);
  if (user instanceof Response) return user;
  const b = await body(req);
  const email = normaliseEmail(b.email);
  const domain = email ? schoolDomain(email) : null;
  if (!email || !domain) {
    return json({ error: "use your school email (for example one ending in .edu or .ac.uk)", reason: "not_school" }, 400);
  }
  if (studentEligible(await studentRow(env.DB, user), now)) {
    return json({ error: "you are already verified", reason: "already_verified" }, 409);
  }
  // One mailbox, one account: the hash is of the address without a +tag and on the school's own
  // domain ("a+2@mail.x.edu" is "a@x.edu"), so tagged or sub-domain forms of one school address
  // cannot each verify another account.
  const emailHash = await sha256Hex(canonicalSchoolEmail(email));
  const owner = await env.DB.prepare("SELECT user FROM student_verifications WHERE email_hash = ?").bind(emailHash)
    .first<{ user: string }>();
  if (owner && owner.user !== user) {
    return json({ error: "this school email is already verified on another account", reason: "email_used" }, 409);
  }
  if (!(await allowSend(env.DB, emailHash, user, netOf(req), now, await mailDailyLimit(env)))) {
    return json({ error: "too many codes requested; wait a while and try again", reason: "rate_limited" }, 429);
  }
  const code = newCode();
  const salt = tokenUrlsafe(16);
  await env.DB.prepare(
    "INSERT INTO student_codes(user, email_hash, school_domain, grad_month, code_hash, salt, expires, attempts) " +
    "VALUES(?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT(user) DO UPDATE SET email_hash = excluded.email_hash, " +
    "school_domain = excluded.school_domain, grad_month = excluded.grad_month, code_hash = excluded.code_hash, " +
    "salt = excluded.salt, expires = excluded.expires, attempts = 0")
    .bind(user, emailHash, domain, "", await codeHash(salt, user, code), salt, now + CODE_TTL_SECONDS).run();
  let usage: SendUsage | void;
  try {
    usage = await mailer.send({
      to: email,
      subject: `Your SponsorJobs student code is ${code}`,
      text: `Your SponsorJobs student code is ${code}. It expires in 10 minutes.\n\n` +
            "Type it into the app to get the student price. If you did not ask for it, you can ignore this email.\n",
    });
  } catch (err) {
    console.error(`student code e-mail failed (${mailer.name}):`, err instanceof Error ? err.message : err);
    await giveMailBack(env.DB, "student", now);
    return json({ error: "could not send the code; try again in a moment" }, 502);
  }
  await countSend(env, now, usage);
  return json({ sent: true, school_domain: domain });
}

/** POST /account/student/verify {code}: confirm the code. A check is stored per account; confirming
 * again (after the student price ran out) replaces the old one and starts a fresh 12 months. */
export async function studentVerify(req: Request, env: Env, now: number): Promise<Response> {
  const user = await caller(req, env);
  if (user instanceof Response) return user;
  const code = String((await body(req)).code ?? "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) return json({ error: "that code is not right", reason: "bad_code" }, 400);
  const db = env.DB;
  // Take this guess from the day's budgets FIRST (all-or-nothing), so new codes do not give more
  // guesses and parallel guesses cannot pass the limit.
  const guesses = await guessSlots(user, netOf(req));
  if (!(await takeAll(db, guesses, now))) {
    return json({ error: "too many wrong codes today; try again tomorrow", reason: "locked" }, 429);
  }
  // Spend one attempt (atomically, only while the code is live and has attempts left).
  const row = await db.prepare(
    "UPDATE student_codes SET attempts = attempts + 1 WHERE user = ? AND attempts < ? AND expires > ? " +
    "RETURNING email_hash, school_domain, code_hash, salt, attempts")
    .bind(user, MAX_CODE_ATTEMPTS, now)
    .first<{ email_hash: string; school_domain: string; code_hash: string; salt: string; attempts: number }>();
  if (!row) {
    await giveBack(db, guesses, now);                 // no code was guessed
    await db.prepare("DELETE FROM student_codes WHERE user = ? AND (expires <= ? OR attempts >= ?)")
      .bind(user, now, MAX_CODE_ATTEMPTS).run();
    return json({ error: "this code has expired; ask for a new one", reason: "expired" }, 400);
  }
  if (!sameHex(row.code_hash, await codeHash(row.salt, user, code))) {
    if (row.attempts >= MAX_CODE_ATTEMPTS) {
      await db.prepare("DELETE FROM student_codes WHERE user = ? AND code_hash = ?").bind(user, row.code_hash).run();
    }
    return json({ error: "that code is not right", reason: "bad_code" }, 400);
  }
  await giveBack(db, guesses, now);                   // a right code is not a wrong guess
  const used = await db.prepare("DELETE FROM student_codes WHERE user = ? AND code_hash = ? RETURNING user")
    .bind(user, row.code_hash).first();
  if (!used) return json({ error: "this code has expired; ask for a new one", reason: "expired" }, 400);
  try {
    await db.prepare(
      "INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) VALUES(?, ?, ?, '', ?) " +
      "ON CONFLICT(user) DO UPDATE SET school_domain = excluded.school_domain, email_hash = excluded.email_hash, " +
      "grad_month = '', verified_at = excluded.verified_at")
      .bind(user, row.school_domain, row.email_hash, now).run();
  } catch {
    // The UNIQUE email_hash: another account verified this school address in the meantime.
    return json({ error: "this school email is already verified on another account", reason: "email_used" }, 409);
  }
  return json(studentStatus(await studentRow(db, user), now));
}
