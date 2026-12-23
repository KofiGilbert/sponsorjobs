// The student price check: a 6-digit code to a school e-mail, no graduation month (2026-12-09); the
// student price then holds for 12 months after the check, and the person confirms again after that.
// An older check that stored a graduation month keeps graduation month + 24 if that is later. Resend is stubbed (no network)
// and the code is read back out of the stubbed e-mail, as the person would.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { RESEND_API } from "../src/mailer";
import {
  ACADEMIC_SUFFIXES, canonicalSchoolEmail, eligibleThrough, GUESSES_PER_DAY, MAX_CODE_ATTEMPTS, monthIndex, schoolBaseDomain, schoolDomain, SENDS_PER_HOUR, studentEligible,
  studentStatus,
} from "../src/student";
import { call, env, freshIp, newAccount, signedInAccount, resetMailBudget } from "./helpers";
import { DEFAULT_MAIL_DAILY_LIMIT, mailBudgets } from "../src/mail_budget";
const BUDGET = mailBudgets(DEFAULT_MAIL_DAILY_LIMIT);

afterEach(() => vi.restoreAllMocks());
beforeEach(resetMailBudget);

const MAIL: Partial<Env> = { RESEND_API_KEY: "re_test_not_real" };

interface Mail { to: string[]; subject: string; text: string }

function stubResend(status = 200) {
  const mails: Mail[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url !== RESEND_API) throw new Error(`unexpected fetch ${req.url}`);
    mails.push(await req.json());
    return new Response(JSON.stringify({ id: "email_1" }), { status });
  });
  return mails;
}

const codeIn = (m: Mail) => /\b(\d{6})\b/.exec(m.text)![1]!;

/** "YYYY-MM" `delta` months from this month (UTC). */
function monthFromNow(delta: number, nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const idx = d.getUTCFullYear() * 12 + d.getUTCMonth() + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

let seq = 0;
const school = (domain = "example.edu") => `student${++seq}.${Date.now()}@${domain}`;

/** What the app sends: the email, plus this month as grad_month (for an older broker), which is ignored. */
const start = (token: string, email: string, grad_month: string | undefined = monthFromNow(0), ip = freshIp()) =>
  call("/account/student/start", { token, body: grad_month === undefined ? { email } : { email, grad_month },
                                   headers: { "CF-Connecting-IP": ip }, env: MAIL });
const verify = (token: string, code: string) => call("/account/student/verify", { token, body: { code }, env: MAIL });
const status = async (token: string) => (await call("/account/student", { token })).data;

describe("school e-mail domains", () => {
  it("accepts .edu and the academic endings, subdomains included; refuses the rest", () => {
    expect(schoolDomain("a@stanford.edu")).toBe("stanford.edu");
    expect(schoolDomain("a@mail.example.ac.uk")).toBe("mail.example.ac.uk");
    for (const d of ["uni.edu.au", "iit.ac.in", "ug.edu.gh", "unilag.edu.ng"]) expect(schoolDomain(`a@${d}`)).toBe(d);
    for (const e of ["a@gmail.com", "a@edu", "a@ac.uk", "a@notedu.com", "a@example.education", "a@example.edu.com"]) {
      expect(schoolDomain(e), e).toBeNull();
    }
    // The required endings are on the one list.
    for (const s of ["edu", "ac.uk", "edu.au", "ac.in", "edu.gh", "edu.ng"]) expect(ACADEMIC_SUFFIXES).toContain(s);
  });
});

describe("how long the student price holds", () => {
  const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  it("a new check (no graduation month): through the month of the check + 12, then confirm again", () => {
    const v = { grad_month: "", verified_at: at("2026-12-09T10:00:00Z") };
    expect(studentEligible(v, at("2026-12-09T10:00:00Z"))).toBe(true);
    expect(studentEligible(v, at("2027-12-31T23:59:59Z"))).toBe(true);     // the 12th month after
    expect(studentEligible(v, at("2028-01-01T00:00:00Z"))).toBe(false);    // the 13th: confirm again
    expect(eligibleThrough(v)).toBe("2027-12");
    expect(studentStatus({ school_domain: "x.edu", ...v }, at("2027-01-01T00:00:00Z")))
      .toMatchObject({ verified: true, eligible: true, grad_month: null, eligible_through: "2027-12" });
    expect(studentStatus({ school_domain: "x.edu", ...v }, at("2028-01-01T00:00:00Z")))
      .toMatchObject({ verified: true, eligible: false, eligible_through: "2027-12" });
    expect(studentEligible(null, at("2026-01-01T00:00:00Z"))).toBe(false);
  });

  it("an older check with a graduation month keeps whichever date is later", () => {
    // Graduation + 24 is later: 2026-06 + 24 = 2028-06 beats 2025-03 + 12.
    const late = { grad_month: "2026-06", verified_at: at("2025-03-01T00:00:00Z") };
    expect(eligibleThrough(late)).toBe("2028-06");
    expect(studentEligible(late, at("2028-06-30T23:59:59Z"))).toBe(true);
    expect(studentEligible(late, at("2028-07-01T00:00:00Z"))).toBe(false);
    // The check + 12 is later: a graduate who checked in 2026-11 with 2024-06 keeps 2027-11.
    const early = { grad_month: "2024-06", verified_at: at("2026-11-20T00:00:00Z") };
    expect(eligibleThrough(early)).toBe("2027-11");
    expect(studentEligible(early, at("2027-11-30T00:00:00Z"))).toBe(true);
    expect(monthIndex("2026-13")).toBeNull();
    expect(monthIndex("June 2026")).toBeNull();
  });
});

describe("verifying a school e-mail", () => {
  it("needs a signed-in account", async () => {
    stubResend();
    const anon = await newAccount();
    const r = await start(anon.token, school());
    expect(r.status).toBe(401);
    expect(r.data.reason).toBe("sign_in_required");
    expect((await call("/account/student/start", { body: { email: school() }, env: MAIL })).status).toBe(401);
  });

  it("is 503 without a mailer", async () => {
    const a = await signedInAccount();
    const r = await call("/account/student/start", { token: a.token, body: { email: school(), grad_month: monthFromNow(6) } });
    expect(r.status).toBe(503);
  });

  it("refuses a non-school address; needs no graduation month and ignores one", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    expect((await start(a.token, "me@gmail.com")).data.reason).toBe("not_school");
    expect(mails).toHaveLength(0);
    for (const grad of [undefined, "", "2026-13", monthFromNow(-30), monthFromNow(200)]) {
      expect((await start(a.token, school(), grad)).status, String(grad)).toBe(200);
    }
    expect(mails).toHaveLength(5);
  });

  it("a good code verifies and stores the domain and date, never the address nor a graduation month", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const email = school("mail.example.ac.uk");
    const r = await start(a.token, email, monthFromNow(3));
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ sent: true, school_domain: "mail.example.ac.uk" });
    expect(mails[0]!.to).toEqual([email]);
    expect((await status(a.token)).verified).toBe(false);
    const ok = await verify(a.token, codeIn(mails[0]!));
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ verified: true, eligible: true, school_domain: "mail.example.ac.uk", grad_month: null,
                                    eligible_through: monthFromNow(12) });
    expect(await status(a.token)).toMatchObject({ verified: true, eligible: true });
    const row = await env.DB.prepare("SELECT * FROM student_verifications WHERE user = ?").bind(a.id).first<Record<string, unknown>>();
    expect(JSON.stringify(row)).not.toContain(email);
    expect(row!.grad_month).toBe("");
    // While the student price holds, a second check is refused.
    expect((await start(a.token, school())).data.reason).toBe("already_verified");
    // And the code is spent.
    expect((await verify(a.token, codeIn(mails[0]!))).data.reason).toBe("expired");
  });

  it("a wrong code is refused and five wrong tries burn the code", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    await start(a.token, school());
    const good = codeIn(mails[0]!);
    const wrong = good === "000000" ? "111111" : "000000";
    for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) expect((await verify(a.token, wrong)).data.reason).toBe("bad_code");
    expect((await verify(a.token, good)).data.reason).toBe("expired");
    expect((await verify(a.token, "12ab")).data.reason).toBe("bad_code");
    expect((await status(a.token)).verified).toBe(false);
  });

  it("an expired code is refused", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    await start(a.token, school());
    await env.DB.prepare("UPDATE student_codes SET expires = 1 WHERE user = ?").bind(a.id).run();
    const r = await verify(a.token, codeIn(mails[0]!));
    expect(r.status).toBe(400);
    expect(r.data.reason).toBe("expired");
  });

  it("code e-mails are rate limited per school address and per account", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const email = school();
    for (let i = 0; i < SENDS_PER_HOUR; i++) expect((await start(a.token, email)).status).toBe(200);
    const r = await start(a.token, email);
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("rate_limited");
    // A different school address from the same account is still the same account's limit.
    expect((await start(a.token, school())).status).toBe(429);
    expect(mails).toHaveLength(SENDS_PER_HOUR);
  });

  it("a caller at its own limit counts nothing against the school address (finding 19)", async () => {
    const mails = stubResend();
    const attacker = await signedInAccount();
    for (let i = 0; i < SENDS_PER_HOUR; i++) expect((await start(attacker.token, school())).status).toBe(200);
    const victim = school();
    for (let i = 0; i < SENDS_PER_HOUR; i++) expect((await start(attacker.token, victim)).status).toBe(429);
    // The address's own hour is untouched: its owner still gets a code.
    const owner = await signedInAccount();
    expect((await start(owner.token, victim)).status).toBe(200);
    expect(mails).toHaveLength(SENDS_PER_HOUR + 1);
  });

  it("one IPv6 /64 is one network, as for sign-in codes (finding 18)", async () => {
    stubResend();
    const net = "2001:db8:5e:77";
    for (let i = 0; i < SENDS_PER_HOUR; i++) {
      const a = await signedInAccount();
      expect((await start(a.token, school(), undefined, `${net}::${i + 1}`)).status).toBe(200);
    }
    const a = await signedInAccount();
    expect((await start(a.token, school(), undefined, `${net}:0:0:0:abcd`)).status).toBe(429);
  });

  it("a day, at most 10 guesses per account across all its codes (finding 18)", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const ip = freshIp();
    const guess = (code: string) => call("/account/student/verify", { token: a.token, body: { code }, env: MAIL, headers: { "CF-Connecting-IP": ip } });
    for (let round = 0; round < GUESSES_PER_DAY / MAX_CODE_ATTEMPTS; round++) {
      expect((await start(a.token, school())).status).toBe(200);
      const c = codeIn(mails.at(-1)!);
      for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) expect((await guess(c === "000000" ? "111111" : "000000")).data.reason).toBe("bad_code");
    }
    expect((await start(a.token, school())).status).toBe(200);
    const r = await guess(codeIn(mails.at(-1)!));                  // even the right code waits for tomorrow
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("locked");
  });

  it("student codes use only their share of the day's mail (finding 4)", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("INSERT INTO limit_counts(key, day, n) VALUES('mail:student', ?, ?)").bind(day, BUDGET.kind.student).run();
    const r = await start(a.token, school());
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("rate_limited");
    expect(mails).toHaveLength(0);
    // and a refused request takes nothing from the account's hour
    await resetMailBudget();
    for (let i = 0; i < SENDS_PER_HOUR; i++) expect((await start(a.token, school())).status).toBe(200);
  });

  it("one school e-mail verifies only one account", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const b = await signedInAccount();
    const email = school();
    await start(a.token, email);
    expect((await verify(a.token, codeIn(mails[0]!))).status).toBe(200);
    const r = await start(b.token, email);
    expect(r.status).toBe(409);
    expect(r.data.reason).toBe("email_used");
  });

  it("a +tag form of a verified school address counts as the same address", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const b = await signedInAccount();
    const email = school();
    await start(a.token, email);
    expect((await verify(a.token, codeIn(mails[0]!))).status).toBe(200);
    const tagged = email.replace("@", "+2@");
    const r = await start(b.token, tagged);
    expect(r.status).toBe(409);
    expect(r.data.reason).toBe("email_used");
  });

  it("sub-domain and case forms of a verified school address count as the same address (finding 31)", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const email = school("uni.ac.uk");
    await start(a.token, email);
    expect((await verify(a.token, codeIn(mails[0]!))).status).toBe(200);
    const local = email.split("@")[0]!;
    for (const other of [`${local}@mail.uni.ac.uk`, `${local}+x@cs.mail.uni.ac.uk`, `${local.toUpperCase()}@UNI.AC.UK`]) {
      const r = await start((await signedInAccount()).token, other);
      expect(r.status, other).toBe(409);
      expect(r.data.reason, other).toBe("email_used");
    }
    // Another school, or another person at the same school, is a different address.
    expect((await start((await signedInAccount()).token, `${local}@other.ac.uk`)).status).toBe(200);
    expect((await start((await signedInAccount()).token, `x${local}@uni.ac.uk`)).status).toBe(200);
  });

  it("canonicalSchoolEmail reads the host as the school's own domain", () => {
    expect(canonicalSchoolEmail("A.B+tag@Mail.CS.Uni.EDU")).toBe("a.b@uni.edu");
    expect(canonicalSchoolEmail("a@uni.edu")).toBe("a@uni.edu");
    expect(canonicalSchoolEmail("a@alumni.uni.edu.au")).toBe("a@uni.edu.au");
    expect(canonicalSchoolEmail("a@x.y.ox.ac.uk")).toBe("a@ox.ac.uk");
    expect(schoolBaseDomain("example.com")).toBe("example.com");
  });

  it("after the 12 months the person confirms a school email again and gets a fresh 12 months", async () => {
    const mails = stubResend();
    const a = await signedInAccount();
    const old = Math.floor(Date.now() / 1000) - 14 * 31 * 86400;       // a check 14 months ago
    await env.DB.prepare("INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) " +
                         "VALUES(?, 'old.edu', ?, '', ?)").bind(a.id, `h_old_${a.id}`, old).run();
    expect(await status(a.token)).toMatchObject({ verified: true, eligible: false, school_domain: "old.edu" });
    const r = await start(a.token, school("new.ac.uk"), undefined);
    expect(r.status).toBe(200);
    const ok = await verify(a.token, codeIn(mails[0]!));
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ verified: true, eligible: true, school_domain: "new.ac.uk",
                                    eligible_through: monthFromNow(12) });
  });

  it("an older check with a graduation month that still holds is not replaced", async () => {
    stubResend();
    const a = await signedInAccount();
    await env.DB.prepare("INSERT INTO student_verifications(user, school_domain, email_hash, grad_month, verified_at) " +
                         "VALUES(?, 'old.edu', ?, ?, ?)").bind(a.id, `h_g_${a.id}`, monthFromNow(-6), 1).run();
    expect(await status(a.token)).toMatchObject({ eligible: true, eligible_through: monthFromNow(18) });
    expect((await start(a.token, school())).data.reason).toBe("already_verified");
  });
});
