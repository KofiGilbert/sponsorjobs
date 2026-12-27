// Crash reports (src/crashes.ts, migration 0044, 2026-12-23): the app's POST /crash (signed in or with
// no account, the limits, the size caps, the minidump kept only in the private bucket), deleted with
// the account, and the dashboard's Crashes page (the list, the count by version, one report with its
// log, the dump download, and the sidebar's count of new reports per admin).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/env";
import { resetAccessCertCache } from "../src/access";
import { CRASH_ACCOUNT_DAILY, CRASH_NETWORK_DAILY, KEEP_DAYS, MAX_BODY_BYTES, MAX_LOG_CHARS, cleanReport } from "../src/crashes";
import { call, env, freshIp, newAccount, signedInAccount } from "./helpers";

// ---- Access for the dashboard (as in help_feedback.test.ts) -------------------------------------- //

const TEAM = "sjteam";
const ISS = "https://sjteam.cloudflareaccess.com";
const AUD = "aud-crash-0123456789";
const ADMIN = "kofi@example.com";
const OTHER_ADMIN = "ops@example.com";
const ADMIN_ENV: Partial<Env> = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ADMIN_EMAILS: `${ADMIN},${OTHER_ADMIN}` };
let jwks: unknown;
let key: CryptoKeyPair;
const enc = new TextEncoder();
const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
async function jwt(email: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ aud: [AUD], iss: ISS, email, iat: now, nbf: now - 5, exp: now + 600, sub: "u1" }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}
beforeAll(async () => {
  key = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", key.publicKey)) as JsonWebKey;
  jwks = { keys: [{ kid: "k1", kty: "RSA", alg: "RS256", use: "sig", n: pub.n, e: pub.e }] };
});
beforeEach(async () => {
  resetAccessCertCache();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    if (req.url === `${ISS}/cdn-cgi/access/certs`) return new Response(JSON.stringify(jwks), { status: 200 });
    throw new Error(`unexpected fetch ${req.url}`);
  });
  await env.DB.batch([env.DB.prepare("DELETE FROM crash_reports"), env.DB.prepare("DELETE FROM crash_seen"),
    env.DB.prepare("DELETE FROM limit_counts WHERE substr(key, 1, 6) = 'crash:'")]);
});
afterEach(() => vi.restoreAllMocks());

async function admin(path: string, who = ADMIN) {
  const res = await worker.fetch(new Request(`https://admin.sponsorjobs.ai${path}`, { headers: { "Cf-Access-Jwt-Assertion": await jwt(who) } }),
    { ...env, ...ADMIN_ENV } as Env);
  return { status: res.status, headers: res.headers, text: res.headers.get("content-type")?.includes("html") ? await res.text() : "",
           bytes: res.headers.get("content-type")?.includes("octet-stream") ? new Uint8Array(await res.arrayBuffer()) : null };
}

// ---- helpers --------------------------------------------------------------------------------------- //

const now = () => Math.floor(Date.now() / 1000);
const REPORT = {
  kind: "renderer", reason: "oom", app_version: "0.1.5", os: "windows", os_version: "10.0.22631", arch: "x64",
  crashed_at: now() - 60, log: "--- app ---\n2026-12-23T10:00:00Z [shell] started\n2026-12-23T10:01:00Z [shell] the app page stopped (oom)",
};
const send = (body: unknown, o: { token?: string; ip?: string; env?: Partial<Env> } = {}) =>
  call("/crash", { body, ...(o.token ? { token: o.token } : {}), headers: { "CF-Connecting-IP": o.ip ?? freshIp() }, ...(o.env ? { env: o.env } : {}) });
const rows = () => env.DB.prepare("SELECT * FROM crash_reports ORDER BY id").all<any>().then((r) => r.results);
const dumpB64 = (n: number) => { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(i % 251); return btoa(s); };

// ---- POST /crash ------------------------------------------------------------------------------------ //

describe("POST /crash", () => {
  it("keeps a signed-in report with the account, the fields checked, and no IP address", async () => {
    const a = await signedInAccount();
    const r = await send(REPORT, { token: a.token, ip: "198.51.100.7" });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, dump_kept: false });
    const [row] = await rows();
    expect(row).toMatchObject({ account_id: a.id, kind: "renderer", reason: "oom", app_version: "0.1.5", os: "windows",
                                os_version: "10.0.22631", arch: "x64", crashed_at: REPORT.crashed_at, dump_key: null, dump_bytes: 0 });
    expect(row.log).toContain("the app page stopped (oom)");
    expect(JSON.stringify(row)).not.toContain("198.51.100.7");
  });

  it("takes a report with no account, or with a token the broker does not know, as one with no account", async () => {
    expect((await send(REPORT)).status).toBe(200);
    expect((await send(REPORT, { token: "not-a-real-token" })).status).toBe(200);
    expect((await rows()).map((r) => r.account_id)).toEqual([null, null]);
  });

  it("cleans the fields: unknown kinds and systems, bad versions, far-off times, e-mails and a long log", () => {
    const t = now();
    const c = cleanReport({ kind: "kernel", os: "beos", app_version: "<script>", arch: "X 64!", crashed_at: 1,
                            reason: "a\nb\tc", log: "mail me at a.person@example.com\n" + "x".repeat(MAX_LOG_CHARS + 50) }, t);
    expect(c).toMatchObject({ kind: "other", os: "other", app_version: "", arch: "", crashed_at: t, reason: "a b c" });
    expect(c.log.length).toBe(MAX_LOG_CHARS);
    expect(cleanReport({ log: "write to a.person@example.com" }, t).log).toBe("write to [email]");
  });

  it("refuses a body that is not JSON (400) or too large (413)", async () => {
    expect((await call("/crash", { rawBody: "not json", headers: { "CF-Connecting-IP": freshIp(), "content-type": "application/json" } })).status).toBe(400);
    expect((await send({ ...REPORT, log: "y".repeat(MAX_BODY_BYTES + 10) })).status).toBe(413);
    expect(await rows()).toEqual([]);
  });

  it("refuses a body with no app version (an empty POST is not a crash report)", async () => {
    expect((await send({})).status).toBe(400);
    expect((await send({ ...REPORT, app_version: "" })).status).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it("keeps a minidump of at most 1 MB in the private bucket, and drops a bigger one", async () => {
    const r = await send({ ...REPORT, dump_b64: dumpB64(3000), dump_bytes: 3000 });
    expect(r.data).toMatchObject({ ok: true, dump_kept: true });
    const [row] = await rows();
    expect(row.dump_bytes).toBe(3000);
    expect(row.dump_key).toMatch(/^crash\/\d{4}-\d\d-\d\d\/[0-9a-f-]{36}\.dmp$/);
    const obj = await env.CRASH_BUCKET!.get(row.dump_key);
    expect((await obj!.arrayBuffer()).byteLength).toBe(3000);
    // gzipped, as the app sends it: kept as .dmp.gz, the size before gzip recorded
    const gz = await send({ ...REPORT, dump_b64: dumpB64(500), dump_encoding: "gzip", dump_bytes: 40_000 });
    expect(gz.data.dump_kept).toBe(true);
    const g = (await rows()).at(-1);
    expect(g.dump_key).toMatch(/\.dmp\.gz$/);
    expect(g.dump_bytes).toBe(40_000);
    // over 1 MB: the report is kept, the dump is not
    const big = await send({ ...REPORT, dump_b64: dumpB64(1024 * 1024 + 1) });
    expect(big.status).toBe(200);
    expect(big.data.dump_kept).toBe(false);
  });

  it("drops the dump when no private bucket is bound (never the feed bucket)", async () => {
    const r = await send({ ...REPORT, dump_b64: dumpB64(500) }, { env: { CRASH_BUCKET: undefined } });
    expect(r.data).toMatchObject({ ok: true, dump_kept: false });
    expect((await rows())[0].dump_key).toBeNull();
  });

  it(`takes at most ${CRASH_ACCOUNT_DAILY} reports an account a day, and ${CRASH_NETWORK_DAILY} a network without an account`, async () => {
    const a = await newAccount();
    for (let i = 0; i < CRASH_ACCOUNT_DAILY; i++) expect((await send(REPORT, { token: a.token })).status).toBe(200);
    const over = await send(REPORT, { token: a.token });
    expect(over.status).toBe(429);
    expect(over.data.reason).toBe("crash_limit");
    const ip = "198.51.100.99";
    for (let i = 0; i < CRASH_NETWORK_DAILY; i++) expect((await send(REPORT, { ip })).status).toBe(200);
    expect((await send(REPORT, { ip })).status).toBe(429);
    expect((await send(REPORT, { ip: "198.51.100.100" })).status).toBe(200);     // another network
  });

  it("holds the account cap under a concurrent burst (the counter is atomic)", async () => {
    const a = await newAccount();
    const extra = 8;
    const burst = await Promise.all(
      Array.from({ length: CRASH_ACCOUNT_DAILY + extra }, () => send(REPORT, { token: a.token })));
    // A read-then-count check would let several of the burst slip past; the guarded counter must not.
    expect(burst.filter((r) => r.status === 200).length).toBe(CRASH_ACCOUNT_DAILY);
    expect(burst.filter((r) => r.status === 429 && r.data.reason === "crash_limit").length).toBe(extra);
  });

  it(`deletes reports older than ${KEEP_DAYS} days, with their dumps, when a new one comes in`, async () => {
    await send({ ...REPORT, dump_b64: dumpB64(100) });
    const [old] = await rows();
    await env.DB.prepare("UPDATE crash_reports SET created_at = ? WHERE id = ?").bind(now() - (KEEP_DAYS + 1) * 86_400, old.id).run();
    await send(REPORT);
    expect((await rows()).map((r) => r.id)).not.toContain(old.id);
    expect(await env.CRASH_BUCKET!.get(old.dump_key)).toBeNull();
  });

  it("goes with the account when the account is deleted, dump included", async () => {
    const a = await signedInAccount();
    await send({ ...REPORT, dump_b64: dumpB64(100) }, { token: a.token });
    const [row] = await rows();
    const del = await call("/account/delete", { token: a.token, body: { email: a.email } });
    expect(del.status).toBe(200);
    expect(await rows()).toEqual([]);
    expect(await env.CRASH_BUCKET!.get(row.dump_key)).toBeNull();
  });
});

// ---- the dashboard ------------------------------------------------------------------------------- //

describe("the Crashes page", () => {
  it("lists the reports newest first with the count by version, and the sidebar counts new ones per admin", async () => {
    const a = await signedInAccount("crashy.person@example.com");
    await send({ ...REPORT, app_version: "0.1.4", kind: "main", reason: "crashed" });
    await send({ ...REPORT, app_version: "0.1.5" }, { token: a.token });
    await send({ ...REPORT, app_version: "0.1.5", kind: "engine", reason: "exit 1" });

    // another page first: the sidebar shows 3 beside Crashes
    const home = await admin("/feed");
    expect(home.status).toBe(200);
    expect(home.text).toMatch(/<span>Crashes<\/span><\/span><span class="nbadge">3<\/span>/);

    const page = await admin("/crashes");
    expect(page.status).toBe(200);
    expect(page.text).toContain("By version, 30 days");
    expect(page.text).toContain("crashy.person@example.com");
    expect(page.text).toContain("No account");
    expect(page.text).toContain("App closed");
    expect(page.text).toContain("Engine");
    expect((page.text.match(/<span class="dot ok"><\/span>New/g) ?? []).length).toBe(3);
    // newest first
    const ids = [...page.text.matchAll(/href="\/crashes\/(\d+)"/g)].map((m) => Number(m[1]));
    expect(ids).toEqual([...ids].sort((x, y) => y - x));
    // opened: no number for this admin any more, still 3 for the other admin
    expect(page.text).not.toMatch(/<span>Crashes<\/span><\/span><span class="nbadge">/);
    expect((await admin("/feed")).text).not.toMatch(/<span>Crashes<\/span><\/span><span class="nbadge">/);
    expect((await admin("/feed", OTHER_ADMIN)).text).toMatch(/<span>Crashes<\/span><\/span><span class="nbadge">3<\/span>/);
    // a new report: 1 for this admin, and marked New on the page
    await send({ ...REPORT, app_version: "0.1.5" });
    expect((await admin("/feed")).text).toMatch(/<span>Crashes<\/span><\/span><span class="nbadge">1<\/span>/);
    const again = await admin("/crashes");
    expect((again.text.match(/<span class="dot ok"><\/span>New/g) ?? []).length).toBe(1);
    // one version only
    const v = await admin("/crashes?version=0.1.4");
    expect([...v.text.matchAll(/href="\/crashes\/(\d+)"/g)].length).toBe(1);
  });

  it("shows one report with its log lines, escaped, and the dump as a download", async () => {
    await send({ ...REPORT, log: "line one\n<b>not bold</b>\nTraceback: boom", dump_b64: dumpB64(2048) });
    const [row] = await rows();
    const d = await admin(`/crashes/${row.id}`);
    expect(d.status).toBe(200);
    expect(d.text).toContain(`Crash #${row.id}`);
    expect(d.text).toContain("Traceback: boom");
    expect(d.text).toContain("&lt;b&gt;not bold&lt;/b&gt;");
    expect(d.text).toContain("0.1.5");
    expect(d.text).toContain("Windows 10.0.22631 x64");
    expect(d.text).toContain(`href="/crashes/${row.id}/dump"`);
    const dump = await admin(`/crashes/${row.id}/dump`);
    expect(dump.status).toBe(200);
    expect(dump.headers.get("content-disposition")).toContain(`sponsorjobs-crash-${row.id}.dmp`);
    expect(dump.bytes!.length).toBe(2048);
    expect((await admin("/crashes/999999")).status).toBe(404);
  });

  it("is closed to anyone without the dashboard's Access", async () => {
    const res = await worker.fetch(new Request("https://admin.sponsorjobs.ai/crashes"), { ...env, ...ADMIN_ENV } as Env);
    expect(res.status).toBe(403);
  });
});
