/* End-to-end check in the REAL Electron app: sign up first (owner, 2026-12-08). The official app
 * opens on the sign-in screen, titled "Start your free trial", before Home, while the account has no
 * email; confirming the email starts the trial (no card) and lands on Home with the full board.
 *
 *   SU_PORT=57181 SU_BROKER=57182 SU_CDP=9281 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-signup-at-launch.mjs
 *
 * Checks, in one app run (the page is reloaded between states, the engine keeps its data folder):
 *   1. a fresh account: the "Start your free trial" screen from the first frame, one line under the
 *      title, no close button, Esc does nothing; screenshots light and dark
 *   2. the broker unreachable at launch: the screen still shows, and the existing error text says so
 *   3. email + code (the fake broker): Home, the trial running, Jobs shows more than 10 jobs
 *   4. an account with an email: no screen, not even for a frame
 *   5. an ended trial: no screen (Home says it ended, with See plans)
 *   6. an email account this computer did not know yet (an older install): the screen goes away
 *   7. sign out: the screen returns
 *   8. a signed-out account that is not a first launch (no email, the trial already over): the
 *      account menu's Sign in keeps "Sign in to SponsorJobs" and its close button, Esc closes it
 *
 * Everything is local and throwaway: a FAKE broker in this script (never the hosted one), the test
 * model as the official edition, a temp data folder, its own Electron profile and its own ports
 * (never the dev app's 57010 / 9233 or the installed app's 57000 / 9223).
 */
import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
const MAIN_NM = "/Users/kofigilbert/sponsorjobs/shell-electron/node_modules";
const { _electron: electron } = await import("playwright").catch(() => import(process.env.PLAYWRIGHT_MJS || MAIN_NM + "/playwright/index.mjs"));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const PY = process.env.TAILOR_PYTHON || "/Users/kofigilbert/sponsorjobs/.venv/bin/python";
const PORT = Number(process.env.SU_PORT || 57181);
const BPORT = Number(process.env.SU_BROKER || 57182);
const CDP = Number(process.env.SU_CDP || 9281);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), "sj-signup-first-shots");
const W = 1440, H = 900;
const SESSION = crypto.randomBytes(32).toString("hex");
const EMAIL = "new.person@example.com";
const CODE = "123456";
const EMAIL_TOKEN = "fake-email-token";
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OWNER = [9233, 57010, 57000, 9223, 57001];
if ([PORT, BPORT, CDP].some((p) => OWNER.includes(p))) { console.error("those ports belong to the owner's apps"); process.exit(2); }

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-signup-first-"));
const CREDS = path.join(DATA, "credentials.env");
fs.writeFileSync(CREDS, "TAILOR_ACCOUNT_TOKEN=fake-anon-1\n");
const kids = [];
let app = null, fake = null;
const cleanup = async () => {
  try { if (app) await app.close(); } catch {}
  for (const k of kids) { try { k.kill(); } catch {} }
  try { fake && fake.close(); } catch {}
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
};
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });

// ---- 1. the fake broker ---------------------------------------------------------------------------
// An anonymous token has no email and no trial; the email token's trial starts when its code is
// confirmed (worker/src/signin.ts). `down` drops every connection (the broker unreachable);
// `ended` ends the email account's trial; `anonEnded` makes an anonymous account's trial "ended".
const CO = ["Northwind Health", "Globex Data", "Initech Cloud", "Acme Robotics", "Umbrella Bio",
            "Stark Analytics", "Wayne Logistics", "Hooli", "Vandelay Imports", "Soylent Foods"];
const TI = ["Data Analyst", "Software Engineer", "Product Manager", "Machine Learning Engineer", "Research Scientist",
            "Financial Analyst", "Supply Chain Analyst", "Backend Engineer", "Operations Analyst", "Food Scientist"];
const row = (i) => ({
  source_id: `greenhouse:fake-signup:${i}`, source: "greenhouse", company: CO[i % 10], title: TI[(i * 3) % 10],
  location: ["New York, NY", "Austin, TX", "Seattle, WA", "Boston, MA", "Chicago, IL"][i % 5], remote: i % 3 ? "hybrid" : "remote",
  url: `${BROKER}/posting/${i}`, posted_at: "2026-12-08", first_seen: "2026-12-08T09:00:00Z",
  us: true, sponsor_relevant: true, salary: `$${110 + (i % 10) * 5},000 - $${140 + (i % 10) * 5},000`, tags: ["Engineering"],
  visa: [{ code: "H1B", label: "H-1B" }], jd_text: `About the role at ${CO[i % 10]}. We sponsor H-1B visas.`,
});
const previewRows = Array.from({ length: 10 }, (_, i) => row(i));
const allRows = Array.from({ length: 30 }, (_, i) => row(i));
const B = { down: false, ended: false, anonEnded: false, startedAt: null, anonN: 1, log: [] };
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { try { r(JSON.parse(b || "{}")); } catch { r({}); } }); });
const tokenOf = (req) => String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
const usage = (tok) => {
  if (tok === EMAIL_TOKEN && B.startedAt !== null && !B.ended) {
    return { plan: "free", tier: "free", access: "trial", preview_size: 10, packages_left: 3,
             trial: { state: "active", ends_at: B.startedAt + 7 * 86400, resumes_left: 3, resumes_total: 3, ended_reason: null } };
  }
  const ended = tok === EMAIL_TOKEN ? B.ended : B.anonEnded;
  return { plan: "free", tier: "free", access: "preview", preview_size: 10, packages_left: 0,
           trial: ended ? { state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "time" }
                        : { state: "none", ends_at: null, resumes_left: 3, resumes_total: 3, ended_reason: null } };
};
fake = http.createServer(async (req, res) => {
  if (B.down) { req.socket.destroy(); return; }
  const u = new URL(req.url, BROKER);
  const p = u.pathname;
  const tok = tokenOf(req);
  const trial = tok === EMAIL_TOKEN && B.startedAt !== null && !B.ended;
  B.log.push(req.method + " " + p);
  if (p === "/health") return json(res, 200, { ok: true, real_providers: true });
  if (p === "/account/register") { B.anonN += 1; return json(res, 200, { token: `fake-anon-${B.anonN}` }); }
  if (p === "/account/revoke") return json(res, 200, { ok: true });
  if (p === "/account/email/start" && req.method === "POST") { await readBody(req); return json(res, 200, { sent: true }); }
  if (p === "/account/email/verify" && req.method === "POST") {
    const b = await readBody(req);
    if (b.code !== CODE) return json(res, 400, { error: "that code is not right", reason: "bad_code" });
    if (B.startedAt === null) B.startedAt = Math.floor(Date.now() / 1000);   // the confirmed email starts the trial
    return json(res, 200, { token: EMAIL_TOKEN, account_id: "acct-email", email: b.email });
  }
  if (p === "/account/me") return json(res, 200, { account_id: tok === EMAIL_TOKEN ? "acct-email" : "acct-anon", email: tok === EMAIL_TOKEN ? EMAIL : null });
  if (p === "/me/usage") return json(res, 200, usage(tok));
  if (p === "/v1/feed/manifest.json") {
    return json(res, 200, { feed_version: 2, count: 254813, sponsor_count: 120000, generated_at: "2026-12-08T09:00:00Z",
                            preview: { url: "preview.json.gz", count: 10 } });
  }
  if (p === "/v1/feed/preview.json.gz") {
    const b = zlib.gzipSync(JSON.stringify({ feed_version: 2, generated_at: "2026-12-08T09:00:00Z", count: 10, jobs: previewRows }));
    res.writeHead(200, { "content-type": "application/gzip", "content-length": b.length }); res.end(b);
    return;
  }
  if (p === "/v1/feed/jobs.json.gz" || p.startsWith("/v1/feed/parts/")) {
    if (!trial) return json(res, 403, { error: "Start your free trial to see every job.", reason: "preview_only" });
    if (p !== "/v1/feed/jobs.json.gz") return json(res, 404, { error: "not found" });
    const b = zlib.gzipSync(JSON.stringify({ feed_version: 2, generated_at: "2026-12-08T09:00:00Z", count: allRows.length, jobs: allRows }));
    res.writeHead(200, { "content-type": "application/gzip", "content-length": b.length }); res.end(b);
    return;
  }
  if (p.startsWith("/v1/feed/jd/")) return json(res, trial ? 404 : 429, { error: "not here", reason: "preview_limit" });
  if (p === "/v1/jobs/search") {
    const jobs = (trial ? allRows : previewRows).map(({ jd_text, ...r }) => r);
    return json(res, 200, { jobs, count: 254813, count_capped: true, next_cursor: null, index_version: "v1", preview: !trial });
  }
  if (p === "/v1/jobs/candidates") return trial ? json(res, 200, { jobs: [] }) : json(res, 403, { reason: "preview_only" });
  if (p.startsWith("/posting/")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Posting</title><h1>Open</h1>"); return; }
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");

// ---- 2. the engine, the official edition on the fake broker ---------------------------------------
const env = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
              RESUME_AGENT_CRED_FILE: CREDS, RESUME_AGENT_DISABLE_STT: "1",
              TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, JOBS_FEED_URL: BROKER + "/v1/feed",
              NOTIFY_OFFICIAL: "0", JOBS_FIRST_CRAWL: "0", TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
delete env.JOBS_SEARCH;
delete env.TAILOR_ACCOUNT_TOKEN;
delete env.TAILOR_ACCOUNT_EMAIL_LINKED;
const engine = spawn(PY, ["-m", "ui.app"], { cwd: REPO, env: { ...env, TAILOR_SERVER_ONLY: "1" }, stdio: ["ignore", "ignore", "pipe"] });
kids.push(engine);
let engineErr = "";
engine.stderr.on("data", (d) => { engineErr = (engineErr + d.toString()).slice(-6000); });
const hdr = { "X-Tailor-Session": SESSION, "Content-Type": "application/json" };
let up = false;
for (let i = 0; i < 90 && !up; i++) {
  up = !!((await fetch(BASE + "/api/health", { headers: hdr }).catch(() => null))?.ok);
  if (!up) await sleep(1000);
}
check("engine up on the test model, on its own port", up, up ? String(PORT) : engineErr.slice(-400));
if (!up) { await cleanup(); process.exit(1); }

const exe = fs.existsSync(path.join(HERE, "node_modules", "electron")) ? undefined
  : MAIN_NM + "/electron/dist/Electron.app/Contents/MacOS/Electron";
app = await electron.launch({
  executablePath: exe,
  args: [HERE, "--user-data-dir=" + path.join(DATA, "electron")],
  cwd: HERE,
  env: { ...env, ELECTRON_RUN_AS_NODE: undefined, PATH: "/opt/homebrew/bin:" + process.env.PATH,
         TAILOR_PYTHON: PY, TAILOR_CDP_PORT: String(CDP), TAILOR_KEEP_BROKER: "1" },
});

try {
  const win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  // the very first frame the page can show: before any script has read the account
  const firstFrame = await win.evaluate(() => {
    const s = document.querySelector("#signinScreen");
    return { up: !!s && !s.hidden, first: !!s && s.classList.contains("is-first") };
  });
  await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 90000 });
  const size = await app.evaluate(({ BrowserWindow, screen }, s) => {
    const w = BrowserWindow.getAllWindows()[0];
    const area = screen.getPrimaryDisplay().workAreaSize;
    const k = Math.min(1, area.width / s.W, (area.height - 28) / s.H);
    w.setContentSize(Math.round(s.W * k), Math.round(s.H * k)); w.center();
    const [cw, ch] = w.getContentSize();
    w.webContents.setZoomFactor(cw / s.W);
    return { cw, ch, k };
  }, { W, H });
  await sleep(800);
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const out = path.join(SHOT_DIR, `${name}.png`);
    const png = await app.evaluate(async ({ BrowserWindow }, s) => {
      const img = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
      return img.resize({ width: s.W, height: s.H, quality: "best" }).toPNG().toString("base64");
    }, { W, H });
    fs.writeFileSync(out, Buffer.from(png, "base64"));
    console.log("shot " + out);
  };
  const theme = (t) => win.evaluate((t) => document.documentElement.setAttribute("data-theme", t), t);
  const nav = async (dest) => { await win.click(`.nav-item[data-nav="${dest}"]`); };
  const screen = () => win.evaluate(() => {
    const s = document.querySelector("#signinScreen");
    const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== "none";
    const h = document.querySelector("#signinH");
    const sub = document.querySelector(".signin-first-sub");
    return { up: !!s && !s.hidden, first: !!s && s.classList.contains("is-first"),
             title: h ? h.innerText.trim() : "", sub: vis(sub) ? sub.innerText.trim() : "",
             close: vis(document.querySelector("#signinClose")),
             google: vis(document.querySelector("#signinGoogle")), email: vis(document.querySelector("#signinEmail")),
             fine: (document.querySelector(".signin-fine")?.innerText || "").trim(),
             terms: vis(document.querySelector("#signinTerms")),
             err: (() => { const e = document.querySelector("#signinErr"); return e && !e.hidden ? e.textContent.trim() : ""; })() };
  });
  const status = () => win.evaluate(() => fetch("/api/account/status").then((r) => r.json()));
  // a reload is a fresh open of the page: judge the first frame, then the state once the page has
  // read the account (/api/account/status, a fast local fake broker)
  const reload = async () => {
    await win.reload();
    await win.waitForLoadState("domcontentloaded");
    const at = await win.evaluate(() => {
      const s = document.querySelector("#signinScreen");
      return { up: !!s && !s.hidden, first: !!s && s.classList.contains("is-first") };
    });
    await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 30000 });
    await sleep(2500);
    return at;
  };

  // ---- 1. a fresh account ------------------------------------------------------------------------
  check("fresh: the first frame is the first-launch screen, not Home", firstFrame.up && firstFrame.first, JSON.stringify(firstFrame));
  await sleep(2500);
  let sc = await screen();
  check("fresh: Start your free trial, one line under it, no close button",
    sc.up && sc.first && sc.title === "Start your free trial" && sc.sub === "7 days free. No card." && !sc.close, JSON.stringify(sc));
  check("fresh: everything else on the screen as before",
    sc.google && sc.email && sc.terms && sc.fine === "We'll email you a 6-digit code. No password needed.", JSON.stringify(sc));
  await win.keyboard.press("Escape");
  await sleep(400);
  sc = await screen();
  check("fresh: Esc does nothing", sc.up && sc.first, JSON.stringify(sc));
  const st0 = await status();
  check("fresh: the engine says sign up first", st0.signup_first === true && !st0.email, JSON.stringify({ s: st0.signup_first, a: st0.access }));
  check("window", true, JSON.stringify(size));
  await theme("light"); await sleep(300); await shot("first-launch-light");
  await theme("dark"); await sleep(300); await shot("first-launch-dark");
  await theme("light");

  // ---- 2. the broker unreachable at launch ----------------------------------------------------------
  B.down = true;
  let at = await reload();
  sc = await screen();
  check("unreachable: the screen still shows", at.up && at.first && sc.up && sc.first, JSON.stringify({ at, sc }));
  await win.fill("#signinEmail", EMAIL);
  await win.click("#signinEmailGo");
  await win.waitForFunction(() => !document.querySelector("#signinErr")?.hidden, null, { timeout: 30000 }).catch(() => {});
  sc = await screen();
  check("unreachable: the existing error line says so", /isn't reachable/.test(sc.err) && sc.up && sc.first, sc.err);
  await shot("first-launch-unreachable");
  B.down = false;

  // ---- 3. email + code -> Home, the trial running, the full board --------------------------------------
  at = await reload();
  sc = await screen();
  check("back online: the screen is up", sc.up && sc.first, JSON.stringify(sc));
  await win.fill("#signinEmail", EMAIL);
  await win.click("#signinEmailGo");
  await win.waitForFunction(() => { const s = document.querySelector("#signinCode"); return s && !s.hidden; }, null, { timeout: 15000 }).catch(() => {});
  sc = await screen();
  check("the code step: no close button there either", !sc.close && sc.up, JSON.stringify(sc));
  await win.click("#signinOtp input");
  await win.keyboard.type(CODE, { delay: 40 });
  await win.waitForFunction(() => { const s = document.querySelector("#signinScreen"); return s && s.hidden; }, null, { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  const home = await win.evaluate(() => ({
    screen: !document.querySelector("#signinScreen")?.hidden,
    view: document.querySelector(".view.is-active")?.id || "",
    line: (document.querySelector("#homeTrialLine")?.textContent || "").trim(),
    plan: (document.querySelector("#acctPlan")?.textContent || "").trim(),
  }));
  check("signed in: Home, with the trial running", !home.screen && home.view === "view-dashboard"
    && /^Free trial: 3 resumes left, ends /.test(home.line) && home.plan === "Free trial", JSON.stringify(home));
  await win.waitForFunction(() => document.querySelectorAll("#homeToday .today-card").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(1200);
  await shot("home-after-signin");
  await nav("jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 10, null, { timeout: 60000 }).catch(() => {});
  await sleep(1200);
  const jobs = await win.evaluate(() => ({ rows: document.querySelectorAll("#feedList .feed-row").length,
    preview: !!document.querySelector("#feed")?.classList.contains("is-preview"),
    line: (document.querySelector("#jobsTrialLine")?.textContent || "").trim() }));
  check("signed in: Jobs shows the full board, more than 10 jobs", jobs.rows > 10 && !jobs.preview && /Free trial/.test(jobs.line), JSON.stringify(jobs));
  await shot("jobs-after-signin");
  const credsNow = fs.readFileSync(CREDS, "utf-8");
  check("this computer remembers the email account", /TAILOR_ACCOUNT_EMAIL_LINKED=1/.test(credsNow) && credsNow.includes(EMAIL_TOKEN));

  // ---- 4. an account with an email: no screen, not even for a frame -------------------------------------
  at = await reload();
  sc = await screen();
  check("with an email: no screen on open, not even the first frame", !at.up && !sc.up, JSON.stringify({ at, sc }));

  // ---- 5. an ended trial: no screen ------------------------------------------------------------------------
  B.ended = true;
  at = await reload();
  sc = await screen();
  const endedLine = await win.evaluate(() => (document.querySelector("#homeTrialLine")?.textContent || "").trim());
  check("ended trial: no screen, Home says it ended", !at.up && !sc.up && /Your free trial has ended/.test(endedLine), JSON.stringify({ at, sc, endedLine }));
  B.ended = false;

  // ---- 6. an email account this computer did not know yet (an older install) ------------------------------
  fs.writeFileSync(CREDS, fs.readFileSync(CREDS, "utf-8").replace(/^TAILOR_ACCOUNT_EMAIL_LINKED=.*\n?/m, ""));
  at = await reload();
  sc = await screen();
  check("an older install signed in: the screen goes away once the account is read", !sc.up, JSON.stringify({ at, sc }));

  // ---- 7. sign out: the screen returns ---------------------------------------------------------------------
  await win.click("#acctBtn");
  await win.waitForFunction(() => !document.querySelector("#acctMenu")?.hidden, null, { timeout: 5000 }).catch(() => {});
  await win.click("#menuSignout");
  await win.waitForFunction(() => !document.querySelector("#signinScreen")?.hidden, null, { timeout: 20000 }).catch(() => {});
  await sleep(600);
  sc = await screen();
  check("signed out: the first-launch screen returns", sc.up && sc.first && sc.title === "Start your free trial" && !sc.close, JSON.stringify(sc));
  await win.keyboard.press("Escape");
  await sleep(300);
  check("signed out: Esc still does nothing", (await screen()).up);

  // ---- 8. signed out, not a first launch: the account menu keeps the old screen -----------------------------
  B.anonEnded = true;
  at = await reload();
  sc = await screen();
  check("no email, trial over: no first-launch screen", !sc.up, JSON.stringify({ at, sc }));
  await win.click("#acctBtn");
  await win.waitForFunction(() => !document.querySelector("#acctMenu")?.hidden, null, { timeout: 5000 }).catch(() => {});
  await win.click("#menuSignin");
  await sleep(500);
  sc = await screen();
  check("account menu Sign in: the old title and the close button", sc.up && !sc.first && sc.title === "Sign in to SponsorJobs" && sc.close && !sc.sub, JSON.stringify(sc));
  await shot("menu-signin-not-first");
  await win.keyboard.press("Escape");
  await sleep(300);
  check("account menu Sign in: Esc closes it", !(await screen()).up);
  B.anonEnded = false;
} catch (err) {
  check("the run finished", false, String(err && err.stack || err).slice(0, 600));
} finally {
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log("engine stderr tail:\n" + engineErr.slice(-1500));
  await cleanup();
  process.exit(failed.length ? 1 : 0);
}
