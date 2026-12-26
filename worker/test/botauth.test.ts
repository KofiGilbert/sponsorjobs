// Web Bot Auth for the apply agent: the key directory and POST /agent/sign. Every signature is
// checked the way a site would check it: the public key is taken from the directory, the keyid is
// recomputed from it, the RFC 9421 signature base is rebuilt from the headers alone, and WebCrypto
// verifies. Nothing in here uses the module's private helpers for that. No network.
//
// Against Cloudflare itself: a signed request from the shell to
// https://crawltest.com/cdn-cgi/web-bot-auth answers 200 once the key is registered (401 for an
// unknown key, 400 for a malformed signature). That is a manual step in docs/signed-agent.md, not
// a test here.
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/accounts";
import { ATS_HOSTS, CAREER_SITE_HOSTS, isAtsHost, isCareerSite, onSite } from "../src/applysites";
import {
  DIRECTORY_CONTENT_TYPE, DIRECTORY_PATH, DIRECTORY_TTL_SECONDS, REQUEST_TTL_SECONDS, RUN_TTL_SECONDS, RUNS_PER_ACCOUNT_PER_DAY,
  SIGN_SITES_PER_DAY, SIGNATURE_AGENT, SIGNS_PER_ACCOUNT_PER_DAY, SIGNS_PER_MINUTE,
  normaliseAuthority, signatureBase, signatureParams,
} from "../src/botauth";
import { call, env as testEnv, freshIp, givePass, newAccount, signedInAccount } from "./helpers";

/** Signing is for the apply agent, which is paid only (2026-12-08): an account on a running plan. */
async function paidAccount() {
  const a = await signedInAccount();
  await givePass(a.id);
  return a;
}

// A fixed seed (32 bytes, base64url), so the public key and the keyid are the same on every run.
const SEED = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA";
const KEYED: Partial<Env> = { AGENT_SIGNING_KEY: SEED };

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Call the Worker and keep the raw headers too (helpers.call drops them). */
async function raw(path: string, o: { method?: string; body?: unknown; token?: string; env?: Partial<Env>; ip?: string } = {}) {
  const { default: worker } = await import("../src/index");
  const { env } = await import("./helpers");
  const headers: Record<string, string> = {};
  if (o.ip) headers["CF-Connecting-IP"] = o.ip;
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const res = await worker.fetch(
    new Request(`https://broker.test${path}`, { method: o.method ?? (o.body !== undefined ? "POST" : "GET"),
      headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }),
    { ...env, ...(o.env ?? {}) } as Env,
  );
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, data, text };
}

/** The public key as a site would get it: from the directory. */
async function publicKey(): Promise<{ key: CryptoKey; x: string; kid: string }> {
  const r = await raw(DIRECTORY_PATH, { env: KEYED });
  const jwk = r.data.keys[0];
  const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: jwk.x }, { name: "Ed25519" }, false, ["verify"]);
  return { key, x: jwk.x, kid: jwk.kid };
}

/** Split "label=(...)...;tag=..." and "label=:base64:" into their parts. */
function parse(signatureInput: string, signature: string) {
  const m = /^([a-z0-9]+)=(\(.*)$/.exec(signatureInput);
  if (!m) throw new Error(`bad Signature-Input: ${signatureInput}`);
  const [, label, params] = m;
  const s = new RegExp(`^${label}=:([A-Za-z0-9+/=]+):$`).exec(signature);
  if (!s) throw new Error(`bad Signature: ${signature}`);
  // Each identifier as serialized, e.g. "@authority" or "@authority";req.
  const components = /^\(([^)]*)\)/.exec(params!)![1]!.split(" ");
  const param = (name: string) => {
    const q = new RegExp(`;${name}="([^"]*)"`).exec(params!);
    if (q) return q[1]!;
    const n = new RegExp(`;${name}=(\\d+)`).exec(params!);
    return n ? Number(n[1]) : undefined;
  };
  return { label: label!, params: params!, components, bytes: fromB64(s[1]!), param };
}

/** Rebuild the base from the covered components and verify, as RFC 9421 section 3.2 says. */
async function verifies(key: CryptoKey, values: Record<string, string>, signatureInput: string, signature: string) {
  const p = parse(signatureInput, signature);
  const name = (c: string) => c.replace(/^"([^"]*)".*$/, "$1");
  const base = p.components.map((c) => `${c}: ${values[name(c)] ?? ""}`).concat(`"@signature-params": ${p.params}`).join("\n");
  return crypto.subtle.verify({ name: "Ed25519" }, key, p.bytes, enc.encode(base));
}

/** Sign for `authority`; by default as part of a run on that very site (the app sends the run's
 * apply host as `site`). */
const sign = async (token: string | undefined, authority: unknown, env: Partial<Env> = KEYED,
                    o: { site?: unknown; ip?: string; run?: unknown } = { site: authority }) => {
  // The run the app opens for the site first (POST /agent/run), unless the test names one.
  const run = "run" in o ? o.run : (await raw("/agent/run", { body: { site: o.site }, token, env, ip: o.ip })).data?.run;
  return raw("/agent/sign", { body: { method: "GET", authority, path: "/jobs/1", site: o.site, run }, token, env, ip: o.ip });
};

describe("the key directory", () => {
  it("is a JWKS with one Ed25519 key whose kid is the RFC 8037 thumbprint of the key", async () => {
    const r = await raw(DIRECTORY_PATH, { env: KEYED });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe(DIRECTORY_CONTENT_TYPE);
    expect(r.headers.get("cache-control")).toBe(`max-age=${DIRECTORY_TTL_SECONDS}`);
    expect(r.data.keys).toHaveLength(1);
    const k = r.data.keys[0];
    expect(Object.keys(k).sort()).toEqual(["crv", "kid", "kty", "x"]);   // no private member
    expect(k).toMatchObject({ kty: "OKP", crv: "Ed25519" });
    expect(k.x).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const canonical = `{"crv":"Ed25519","kty":"OKP","x":"${k.x}"}`;
    const expected = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(canonical))));
    expect(k.kid).toBe(expected);
    expect(r.text).toMatch(/^[\x20-\x7e]*$/);
  });

  it("is the same key every time for the same seed", async () => {
    const a = await publicKey();
    const b = await publicKey();
    expect(a.x).toBe(b.x);
    expect(a.kid).toBe(b.kid);
  });

  it("is signed over the requested @authority with the req flag and the directory tag, and verifies", async () => {
    const { key, kid } = await publicKey();
    const r = await raw(DIRECTORY_PATH, { env: KEYED });
    const input = r.headers.get("signature-input")!;
    const signature = r.headers.get("signature")!;
    expect(input).toMatch(/^sig1=\("@authority";req\);alg="ed25519";keyid="[^"]+";nonce="[^"]+";created=\d+;expires=\d+;tag="http-message-signatures-directory"$/);
    expect(signature).toMatch(/^sig1=:[A-Za-z0-9+/]+=*:$/);
    const p = parse(input, signature);
    expect(p.components).toEqual(['"@authority";req']);
    expect(p.param("keyid")).toBe(kid);
    expect(p.param("alg")).toBe("ed25519");
    const now = Math.floor(Date.now() / 1000);
    expect(Math.abs((p.param("created") as number) - now)).toBeLessThanOrEqual(2);
    expect((p.param("expires") as number) - (p.param("created") as number)).toBe(DIRECTORY_TTL_SECONDS);
    expect(await verifies(key, { "@authority": "broker.test" }, input, signature)).toBe(true);
    expect(await verifies(key, { "@authority": "sponsorjobs.ai" }, input, signature)).toBe(false);  // another host
  });

  it("answers HEAD like GET and 503 not_configured without the secret", async () => {
    expect((await raw(DIRECTORY_PATH, { method: "HEAD", env: KEYED })).status).toBe(200);
    const r = await raw(DIRECTORY_PATH, { env: { AGENT_SIGNING_KEY: "" } });
    expect(r.status).toBe(503);
    expect(r.data).toEqual({ error: "not_configured" });
  });

  it("refuses a seed that is not 32 bytes rather than publishing a wrong key", async () => {
    const r = await raw(DIRECTORY_PATH, { env: { AGENT_SIGNING_KEY: "dG9vLXNob3J0" } });
    expect(r.status).toBe(500);
  });
});

describe("POST /agent/sign", () => {
  it("answers the three headers in Cloudflare's shape, and the signature verifies for that host", async () => {
    const { key, kid } = await publicKey();
    const { token } = await paidAccount();
    const r = await sign(token, "Jobs.NVIDIA.COM");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(Object.keys(r.data).sort()).toEqual(["expires", "signature", "signature_agent", "signature_input"]);
    expect(r.data.signature_agent).toBe(`"${SIGNATURE_AGENT}"`);
    expect(r.data.signature_agent).toBe('"https://sponsorjobs.ai"');
    expect(r.data.signature_input).toMatch(
      /^sig2=\("@authority" "signature-agent"\);created=\d+;keyid="[^"]+";alg="ed25519";expires=\d+;nonce="[A-Za-z0-9+/]+=*";tag="web-bot-auth"$/);
    expect(r.data.signature).toMatch(/^sig2=:[A-Za-z0-9+/]+=*:$/);
    expect(r.text).toMatch(/^[\x20-\x7e]*$/);
    const p = parse(r.data.signature_input, r.data.signature);
    expect(p.param("keyid")).toBe(kid);
    expect(p.param("tag")).toBe("web-bot-auth");
    expect(fromB64(p.param("nonce") as string)).toHaveLength(16);
    const now = Math.floor(Date.now() / 1000);
    expect(Math.abs((p.param("created") as number) - now)).toBeLessThanOrEqual(2);
    expect(p.param("expires")).toBe((p.param("created") as number) + REQUEST_TTL_SECONDS);
    expect(r.data.expires).toBe(p.param("expires"));
    // The authority was lowercased: the signature is over "jobs.nvidia.com", not what was sent.
    const values = { "@authority": "jobs.nvidia.com", "signature-agent": r.data.signature_agent };
    expect(await verifies(key, values, r.data.signature_input, r.data.signature)).toBe(true);
    expect(await verifies(key, { ...values, "@authority": "other.example.com" }, r.data.signature_input, r.data.signature)).toBe(false);
    expect(await verifies(key, { ...values, "signature-agent": '"https://evil.test"' }, r.data.signature_input, r.data.signature)).toBe(false);
  });

  it("every signature is fresh (a new nonce), and a host with a port is fine", async () => {
    const { token } = await paidAccount();
    const a = await sign(token, "jobs.nvidia.com:8443");
    const b = await sign(token, "jobs.nvidia.com:8443");
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.data.signature).not.toBe(b.data.signature);
    expect(a.data.signature_input).not.toBe(b.data.signature_input);
  });

  it("401 without a token, 503 not_configured without the key (before any auth)", async () => {
    expect((await sign(undefined, "jobs.nvidia.com")).status).toBe(401);
    expect((await sign("not-a-token", "jobs.nvidia.com")).status).toBe(401);
    const r = await sign(undefined, "jobs.nvidia.com", { AGENT_SIGNING_KEY: "" });
    expect(r.status).toBe(503);
    expect(r.data).toEqual({ error: "not_configured" });
  });

  it("400 bad_authority for anything that is not a bare host", async () => {
    const { token } = await paidAccount();
    for (const bad of ["", "https://jobs.nvidia.com", "jobs.nvidia.com/apply", "user@jobs.nvidia.com",
                       "jobs example.com", "-jobs.nvidia.com", "jobs.nvidia.com:", "x".repeat(254), 42, null]) {
      const r = await sign(token, bad);
      expect(r.status, String(bad)).toBe(400);
      expect(r.data.reason).toBe("bad_authority");
    }
  });

  it(`429 rate_limited after ${SIGNS_PER_MINUTE} signatures in a minute, per account`, async () => {
    const { token } = await paidAccount();
    for (let i = 0; i < SIGNS_PER_MINUTE; i++) expect((await sign(token, "jobs.nvidia.com")).status, `call ${i}`).toBe(200);
    const r = await sign(token, "jobs.nvidia.com");
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("rate_limited");
    const other = await paidAccount();
    expect((await sign(other.token, "jobs.nvidia.com")).status).toBe(200);   // another account is fine
  });
});

describe("POST /agent/sign: who may ask, and for what", () => {
  it("402 paid_only without a paid plan: anonymous, signed in, or on the free trial; a paid plan may sign", async () => {
    for (const a of [await newAccount({ trial: false }), await newAccount(), await signedInAccount()]) {
      const r = await sign(a.token, "jobs.nvidia.com");
      expect(r.status).toBe(402);
      expect(r.data.reason).toBe("paid_only");
    }
    const paid = await newAccount();
    await givePass(paid.id);
    expect((await sign(paid.token, "jobs.nvidia.com")).status).toBe(200);
  });

  it("an expired paid plan may not sign any more", async () => {
    const a = await signedInAccount();
    const { env } = await import("./helpers");
    await env.DB.prepare("INSERT INTO users(user, plan, pass_until) VALUES(?, 'pass30', ?)")
      .bind(a.id, Math.floor(Date.now() / 1000) - 60).run();
    expect((await sign(a.token, "jobs.nvidia.com")).data.reason).toBe("paid_only");
  });

  it("a hiring system's host is signed in any run; anything else must be on the run's site", async () => {
    const { token } = await paidAccount();
    expect((await sign(token, "acme.wd5.myworkdayjobs.com")).status).toBe(200);
    expect((await sign(token, "boards.greenhouse.io", KEYED, { site: "careers.walmart.com" })).status).toBe(200);
    expect((await sign(token, "ecqa.fa.us2.oraclecloud.com")).status).toBe(200);
    expect((await sign(token, "acme.wd5.myworkdayjobs.com", KEYED, {})).data.reason).toBe("no_run");   // no run at all
    const none = await sign(token, "careers.walmart.com", KEYED, {});
    expect(none.status).toBe(403);
    expect(none.data.reason).toBe("not_apply_site");
    expect((await sign(token, "careers.walmart.com", KEYED, { site: "other.example" })).data.reason).toBe("not_apply_site");
    // The application host itself, with a port or not; no other host of the employer's.
    for (const a of ["careers.walmart.com", "careers.walmart.com:443"]) {
      expect((await sign(token, a, KEYED, { site: "careers.walmart.com" })).status, a).toBe(200);
    }
    for (const a of ["login.walmart.com", "walmart.com", "www.walmart.com", "x.careers.walmart.com"]) {
      expect((await sign(token, a, KEYED, { site: "careers.walmart.com" })).data.reason, a).toBe("not_apply_site");
    }
    // An Oracle-looking host outside the recruiting shape is not a hiring system.
    expect((await sign(token, "app.oraclecloud.com", KEYED, {})).status).toBe(403);
  });

  it("a public suffix or a shared-hosting root is not a site", async () => {
    const { token } = await paidAccount();
    for (const [a, site] of [["anything.com", "com"], ["shop.example.co.uk", "co.uk"], ["x.herokuapp.com", "herokuapp.com"],
                             ["foo.github.io", "github.io"], ["a.b.com.au", "com.au"]]) {
      const r = await sign(token, a, KEYED, { site });
      expect(r.status, site).toBe(403);
      expect(r.data.reason, site).toBe("not_apply_site");
    }
  });

  it("never signs for a job board that forbids automation", async () => {
    const { token } = await paidAccount();
    for (const [a, site] of [["www.linkedin.com", "www.linkedin.com"], ["uk.indeed.com", "uk.indeed.com"],
                             ["careers.walmart.com", "www.linkedin.com"]]) {
      const r = await sign(token, a, KEYED, { site });
      expect(r.status, `${a} ${site}`).toBe(403);
      expect(["prohibited_site", "not_apply_site"]).toContain(r.data.reason);
    }
    expect((await sign(token, "www.linkedin.com", KEYED, {})).data.reason).toBe("prohibited_site");
  });

  it("429 daily_limit past the per-account cap a day", async () => {
    const { token } = await paidAccount();
    const env = { ...KEYED, SIGNS_PER_ACCOUNT_PER_DAY: "3" };
    for (let i = 0; i < 3; i++) expect((await sign(token, "jobs.nvidia.com", env)).status).toBe(200);
    const r = await sign(token, "jobs.nvidia.com", env);
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("daily_limit");
    expect((await sign((await paidAccount()).token, "jobs.nvidia.com", env)).status).toBe(200);
  });

  it("429 daily_limit past the per-network cap a day, across accounts", async () => {
    const ip = freshIp();
    const env = { ...KEYED, SIGNS_PER_IP_PER_DAY: "2" };
    const a = await paidAccount();
    const b = await paidAccount();
    expect((await sign(a.token, "jobs.nvidia.com", env, { site: "jobs.nvidia.com", ip })).status).toBe(200);
    expect((await sign(b.token, "jobs.nvidia.com", env, { site: "jobs.nvidia.com", ip })).status).toBe(200);
    expect((await sign(b.token, "jobs.nvidia.com", env, { site: "jobs.nvidia.com", ip })).data.reason).toBe("daily_limit");
    expect((await sign(b.token, "jobs.nvidia.com", env, { site: "jobs.nvidia.com", ip: freshIp() })).status).toBe(200);
  });

  it("429 site_limit past the number of distinct application sites a day; hiring systems are not counted", async () => {
    const { token } = await paidAccount();
    const env = { ...KEYED, SIGN_SITES_PER_DAY: "2" };
    expect((await sign(token, "careers.cisco.com", env)).status).toBe(200);
    expect((await sign(token, "jobs.boeing.com", env)).status).toBe(200);
    expect((await sign(token, "careers.cisco.com", env)).status).toBe(200);  // same site
    const r = await raw("/agent/run", { body: { site: "careers.nike.com" }, token, env });
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("site_limit");
    expect((await sign(token, "careers.nike.com", env)).data.reason).toBe("no_run");
    expect((await sign(token, "acme.greenhouse.io", env)).status).toBe(200);
    expect((await sign(token, "jobs.boeing.com", env)).status).toBe(200);
  });

  it("logs counts and reasons only, never the site", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { lines.push(a.join(" ")); });
    try {
      const { token } = await paidAccount();
      await sign(token, "secret-employer.example", KEYED, {});
      await sign((await newAccount()).token, "secret-employer.example");
    } finally {
      spy.mockRestore();
    }
    expect(lines.some((l) => l.includes("not_apply_site"))).toBe(true);
    expect(lines.some((l) => l.includes("paid_only"))).toBe(true);
    expect(lines.join("\n")).not.toContain("secret-employer");
  });
});

describe("only the job list's employer career sites are signed (security batch 3)", () => {
  it("an apply run on a site that is neither a hiring system nor a known career site is refused, and so is signing there", async () => {
    const { token } = await paidAccount();
    for (const site of ["victim-shop.com", "api.victim-shop.com", "careers.acme.com", "shop.example.co.uk", "acme.herokuapp.com"]) {
      const r = await raw("/agent/run", { body: { site }, token, env: KEYED });
      expect(r.status, site).toBe(403);
      expect(r.data.reason, site).toBe("not_apply_site");
      expect((await sign(token, site, KEYED, { site })).status, site).toBe(403);
    }
    // A known employer's career site, Amazon's, and a hiring system still sign.
    expect((await sign(token, "careers.walmart.com")).status).toBe(200);
    expect((await sign(token, "www.amazon.jobs")).status).toBe(200);
    expect((await sign(token, "acme.wd5.myworkdayjobs.com")).status).toBe(200);
  });

  it("the list is the career-site lane's allowlist (config/careersites.json) plus amazon.jobs", () => {
    expect([...CAREER_SITE_HOSTS].filter((h) => h !== "www.amazon.jobs").sort()).toEqual([...testEnv.TEST_CAREER_SITES].sort());
    expect(isCareerSite("careers.walmart.com")).toBe(true);
    expect(isCareerSite("careers.walmart.com:443")).toBe(true);
    expect(isCareerSite("walmart.com:443")).toBe(false);
    expect(isCareerSite("login.walmart.com")).toBe(false);
    expect(isCareerSite("walmart.example")).toBe(false);
    expect(isCareerSite("com")).toBe(false);
  });

  it("a company's main site and a sign-in service are not application sites: no run, no signature", async () => {
    const { token } = await paidAccount();
    const { env: testBindings } = await import("./helpers");
    const now = Math.floor(Date.now() / 1000);
    for (const site of ["walmart.com", "www.walmart.com", "login.walmart.com", "www.accenture.com", "www.gapinc.com", "www.gdit.com",
                        "www.novartis.com", "corporate.target.com", "greenhouse.io", "www.greenhouse.io", "www.icims.com",
                        "www.adp.com", "login.icims.com", "signin.adp.com", "auth.greenhouse.io", "sso.us.icims.com"]) {
      const r = await raw("/agent/run", { body: { site }, token, env: KEYED });
      expect(r.status, site).toBe(403);
      expect(r.data.reason, site).toBe("not_apply_site");
      // nor inside a run on an application site
      expect((await sign(token, site, KEYED, { site: "careers.walmart.com" })).data.reason, site).toBe("not_apply_site");
    }
    // nor with a run that was opened on such a site earlier
    const me = (await call("/account/me", { token })).data.account_id;
    await testBindings.DB.prepare("INSERT INTO agent_runs(run_hash, user, site, created, expires) VALUES(?, ?, 'walmart.com', ?, ?)")
      .bind(await sha256Hex("run:earlier"), me, now, now + 600).run();
    expect((await sign(token, "walmart.com", KEYED, { site: "walmart.com", run: "earlier" })).data.reason).toBe("not_apply_site");
  });

  it("application hosts of every hiring system still count, the two whose own domain is the application site included", () => {
    for (const d of ATS_HOSTS) expect(isAtsHost(`acme.${d}`), d).toBe(true);
    for (const h of ["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com", "apply.workable.com",
                     "jobs.smartrecruiters.com", "career4.successfactors.com", "careers-acme.icims.com", "recruiting.paylocity.com",
                     "recruiting2.ultipro.com", "workforcenow.adp.com", "jobs.dayforcehcm.com", "id-logistics.recruitee.com",
                     "www.governmentjobs.com", "www.paycomonline.net", "ecqa.fa.us2.oraclecloud.com"]) {
      expect(isAtsHost(h), h).toBe(true);
    }
  });

  it("the daily caps fit one person applying", () => {
    expect(SIGNS_PER_ACCOUNT_PER_DAY).toBe(1500);
    expect(SIGN_SITES_PER_DAY).toBe(25);
  });
});

describe("the pieces", () => {
  it("onSite: the run site's very host", () => {
    expect(onSite("careers.acme.co.uk:443", "Careers.acme.co.uk")).toBe(true);
    expect(onSite("jobs.acme.co.uk", "careers.acme.co.uk")).toBe(false);
    expect(onSite("acme.co.uk", "careers.acme.co.uk")).toBe(false);
    expect(onSite("jobs.other.co.uk", "careers.acme.co.uk")).toBe(false);
    expect(onSite("acme.herokuapp.com", "acme.herokuapp.com")).toBe(true);
    expect(onSite("evil.herokuapp.com", "acme.herokuapp.com")).toBe(false);
  });

  it("normaliseAuthority lowercases a bare host and refuses the rest", () => {
    expect(normaliseAuthority(" Boards.Greenhouse.IO ")).toBe("boards.greenhouse.io");
    expect(normaliseAuthority("localhost:8080")).toBe("localhost:8080");
    expect(normaliseAuthority("xn--bcher-kva.example")).toBe("xn--bcher-kva.example");
    expect(normaliseAuthority("jobs.nvidia.com.")).toBeNull();
    expect(normaliseAuthority("[::1]")).toBeNull();
    expect(normaliseAuthority(undefined)).toBeNull();
  });

  it("the signature base is one line per component, then @signature-params, LF-joined, no trailing newline", () => {
    const params = signatureParams(["@authority", "signature-agent"], [["created", 1], ["keyid", "k"], ["tag", "web-bot-auth"]]);
    expect(params).toBe('("@authority" "signature-agent");created=1;keyid="k";tag="web-bot-auth"');
    expect(signatureBase([["@authority", "a.test"], ["signature-agent", '"https://sponsorjobs.ai"']], params)).toBe(
      '"@authority": a.test\n"signature-agent": "https://sponsorjobs.ai"\n"@signature-params": ' + params);
    // A flagged component keeps its flag in both places (RFC 9421 section 2.4).
    const flagged = signatureParams(["@authority;req"], [["tag", "http-message-signatures-directory"]]);
    expect(flagged).toBe('("@authority";req);tag="http-message-signatures-directory"');
    expect(signatureBase([["@authority;req", "sponsorjobs.ai"]], flagged)).toBe(
      '"@authority";req: sponsorjobs.ai\n"@signature-params": ' + flagged);
  });

  it("helpers.call sees the same routes (plain JSON, no headers needed)", async () => {
    const r = await call(DIRECTORY_PATH, { env: KEYED });
    expect(r.status).toBe(200);
    expect(r.data.keys[0].kty).toBe("OKP");
  });
});

describe("POST /agent/run: signing needs a run the server opened", () => {
  const openRun = (token: string | undefined, site: unknown, env: Partial<Env> = KEYED) =>
    raw("/agent/run", { body: { site }, token, env });

  it("gives a random run id that lives 4 hours, only to a paid account, only for an application site", async () => {
    const { token } = await paidAccount();
    const now = Math.floor(Date.now() / 1000);
    const r = await openRun(token, "careers.walmart.com");
    expect(r.status).toBe(200);
    expect(r.data.run).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(Math.abs(r.data.expires_at - (now + RUN_TTL_SECONDS))).toBeLessThanOrEqual(2);
    expect((await openRun(token, "careers.walmart.com")).data.run).not.toBe(r.data.run);
    expect((await openRun((await newAccount()).token, "careers.walmart.com")).status).toBe(402);
    expect((await openRun(undefined, "careers.walmart.com")).status).toBe(401);
    expect((await openRun(token, "www.linkedin.com")).data.reason).toBe("prohibited_site");
    expect((await openRun(token, "co.uk")).data.reason).toBe("not_apply_site");
    expect((await openRun(token, "herokuapp.com")).data.reason).toBe("not_apply_site");
    expect((await openRun(token, "https://x/y")).data.reason).toBe("bad_site");
    expect((await openRun(token, "careers.walmart.com", {})).status).toBe(503);     // no signing key
  });

  it("refuses to sign (no-run) without a run, with another account's run, another site's run, or an ended one", async () => {
    const a = await paidAccount();
    const b = await paidAccount();
    const mine = (await openRun(a.token, "careers.walmart.com")).data.run as string;
    const other = (await openRun(a.token, "jobs.intuit.com")).data.run as string;
    const theirs = (await openRun(b.token, "careers.walmart.com")).data.run as string;
    const site = { site: "careers.walmart.com" };
    expect((await sign(a.token, "careers.walmart.com", KEYED, { ...site, run: mine })).status).toBe(200);
    for (const run of [undefined, "", "x".repeat(32), theirs, other, 7]) {
      const r = await sign(a.token, "careers.walmart.com", KEYED, { ...site, run });
      expect(r.status).toBe(403);
      expect(r.data).toEqual({ error: "no-run", reason: "no_run" });
    }
    // A run's site is the one it was opened for, whatever the request claims.
    expect((await sign(a.token, "jobs.intuit.com", KEYED, { site: "jobs.intuit.com", run: mine })).data.reason).toBe("no_run");
    const { env } = await import("./helpers");
    await env.DB.prepare("UPDATE agent_runs SET expires = ? WHERE user = ?").bind(Math.floor(Date.now() / 1000) - 1, a.id).run();
    expect((await sign(a.token, "careers.walmart.com", KEYED, { ...site, run: mine })).data.reason).toBe("no_run");
  });

  it("counts runs a day per account", async () => {
    const { token } = await paidAccount();
    const { env } = await import("./helpers");
    const day = new Date().toISOString().slice(0, 10);
    const me = (await raw("/account/me", { token })).data.account_id as string;
    await env.DB.prepare("INSERT INTO sign_daily(key, day, n) VALUES(?, ?, ?)").bind(`r:${me}`, day, RUNS_PER_ACCOUNT_PER_DAY).run();
    const r = await openRun(token, "careers.walmart.com");
    expect(r.status).toBe(429);
    expect(r.data.reason).toBe("run_limit");
  });
});
