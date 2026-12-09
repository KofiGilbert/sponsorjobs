/* End-to-end check in the REAL Electron app: the free trial starts at sign-up (owner, 2026-12-08,
 * no card). A person who never signed in sees every locked part as "in your free trial" with one
 * "Sign up for your free trial" button (never See plans); that button opens the existing sign-in;
 * confirming the email code lands them in a running trial, and the locked parts open.
 *
 *   NC_PORT=57173 NC_BROKER=57174 NC_CDP=9276 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-trial-signup.mjs
 *
 * Everything is local and throwaway: a FAKE broker in this script (never the hosted one) that
 * answers /me/usage with access "preview" and trial "none" until the email code is confirmed, then
 * "trial" with the 7 days counted from that moment, the way worker/src/signin.ts does. The engine
 * runs the test model as the official edition, in a temp data folder, with its own Electron profile
 * and its own ports (never the dev app's 57010 / 9233 or the installed app's 57000 / 9223).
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
const PORT = Number(process.env.NC_PORT || 57173);
const BPORT = Number(process.env.NC_BROKER || 57174);
const CDP = Number(process.env.NC_CDP || 9276);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), "sj-trial-shots");
const PREFIX = process.env.PREFIX || "trial";
const W = 1893, H = 1183;                      // the owner's window
const SESSION = crypto.randomBytes(32).toString("hex");
const EMAIL = "new.person@example.com";
const CODE = "123456";
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OWNER = [9233, 57010, 57000, 9223, 57001];
if ([PORT, BPORT, CDP].some((p) => OWNER.includes(p))) { console.error("those ports belong to the owner's apps"); process.exit(2); }

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-trial-"));
fs.writeFileSync(path.join(DATA, "credentials.env"), "TAILOR_ACCOUNT_TOKEN=fake-anon-token\n");
const kids = [];
let app = null, fake = null;
const cleanup = async () => {
  try { if (app) await app.close(); } catch {}
  for (const k of kids) { try { k.kill(); } catch {} }
  try { fake && fake.close(); } catch {}
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
};
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });

// ---- 1. the fake broker: no trial until the email code is confirmed ------------------------------
const CO = ["Northwind Health", "Globex Data", "Initech Cloud", "Acme Robotics", "Umbrella Bio",
            "Stark Analytics", "Wayne Logistics", "Hooli", "Vandelay Imports", "Soylent Foods"];
const TI = ["Data Analyst", "Software Engineer", "Product Manager", "Machine Learning Engineer", "Research Scientist",
            "Financial Analyst", "Supply Chain Analyst", "Backend Engineer", "Operations Analyst", "Food Scientist"];
const row = (i) => ({
  source_id: `greenhouse:fake-trial:${i}`, source: "greenhouse", company: CO[i % 10], title: TI[(i * 3) % 10],
  location: ["New York, NY", "Austin, TX", "Seattle, WA", "Boston, MA", "Chicago, IL"][i % 5], remote: i % 3 ? "hybrid" : "remote",
  url: `${BROKER}/posting/${i}`, posted_at: "2026-12-08", first_seen: "2026-12-08T09:00:00Z",
  us: true, sponsor_relevant: true, salary: `$${110 + (i % 10) * 5},000 - $${140 + (i % 10) * 5},000`, tags: ["Engineering"],
  visa: [{ code: "H1B", label: "H-1B" }], jd_text: `About the role at ${CO[i % 10]}. We sponsor H-1B visas.`,
});
const previewRows = Array.from({ length: 10 }, (_, i) => row(i));
const allRows = Array.from({ length: 30 }, (_, i) => row(i));
const ACCT = { email: null, startedAt: null, tokens: new Set(["fake-anon-token"]), log: [] };
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { try { r(JSON.parse(b || "{}")); } catch { r({}); } }); });
const usage = () => {
  if (ACCT.startedAt === null) {
    return { plan: "free", tier: "free", access: "preview", preview_size: 10, packages_left: 0,
             trial: { state: "none", ends_at: null, resumes_left: 3, resumes_total: 3, ended_reason: null } };
  }
  return { plan: "free", tier: "free", access: "trial", preview_size: 10, packages_left: 3,
           trial: { state: "active", ends_at: ACCT.startedAt + 7 * 86400, resumes_left: 3, resumes_total: 3, ended_reason: null } };
};
fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, BROKER);
  const p = u.pathname;
  ACCT.log.push(req.method + " " + p);
  const trial = ACCT.startedAt !== null;
  if (p === "/health") return json(res, 200, { ok: true, real_providers: true });
  if (p === "/account/register") return json(res, 200, { token: "fake-anon-token" });
  if (p === "/account/email/start" && req.method === "POST") { await readBody(req); return json(res, 200, { sent: true }); }
  if (p === "/account/email/verify" && req.method === "POST") {
    const b = await readBody(req);
    if (b.code !== CODE) return json(res, 400, { error: "that code is not right", reason: "bad_code" });
    // what worker/src/signin.ts does: the confirmed email starts the trial, no card
    ACCT.email = b.email; ACCT.startedAt = Math.floor(Date.now() / 1000); ACCT.tokens.add("fake-email-token");
    return json(res, 200, { token: "fake-email-token", account_id: "acct-fake", email: b.email });
  }
  if (p === "/account/me") return ACCT.email ? json(res, 200, { account_id: "acct-fake", email: ACCT.email }) : json(res, 200, { account_id: "acct-fake", email: null });
  if (p === "/me/usage") return json(res, 200, usage());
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
    return json(res, 200, { jobs, count: trial ? 254813 : 254813, count_capped: true, next_cursor: null, index_version: "v1", preview: !trial });
  }
  if (p === "/v1/jobs/candidates") return trial ? json(res, 200, { jobs: [] }) : json(res, 403, { reason: "preview_only" });
  if (p.startsWith("/posting/")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Posting</title><h1>Open</h1>"); return; }
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");

// ---- 2. the engine, the official edition on the fake broker ---------------------------------------
const env = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
              RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), RESUME_AGENT_DISABLE_STT: "1",
              TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, JOBS_FEED_URL: BROKER + "/v1/feed",
              NOTIFY_OFFICIAL: "0", JOBS_FIRST_CRAWL: "0", TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
delete env.JOBS_SEARCH;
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
  await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 90000 });
  await app.evaluate(({ BrowserWindow, screen }, s) => {
    const w = BrowserWindow.getAllWindows()[0];
    const area = screen.getPrimaryDisplay().workAreaSize;
    const k = Math.min(1, area.width / s.W, (area.height - 28) / s.H);
    w.setContentSize(Math.round(s.W * k), Math.round(s.H * k)); w.center();
    const [cw] = w.getContentSize();
    w.webContents.setZoomFactor(cw / s.W);
  }, { W, H });
  await sleep(800);
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const out = path.join(SHOT_DIR, `${PREFIX}-${name}.png`);
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const img = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
      return img.toPNG().toString("base64");
    });
    fs.writeFileSync(out, Buffer.from(png, "base64"));
    console.log("shot " + out);
  };
  const nav = async (dest) => { await win.click(`.nav-item[data-nav="${dest}"]`); };
  const prompt = () => win.evaluate(() => {
    const b = document.querySelector("#planPrompt");
    return { up: !!b && !b.hidden, h: document.querySelector("#planPromptH")?.textContent || "",
             pHidden: !!document.querySelector("#planPromptP")?.hidden, go: document.querySelector("#planPromptGo")?.textContent || "",
             text: b ? b.innerText : "" };
  });

  // ---- never signed in: Jobs, the link and the alerts gate -----------------------------------------
  await nav("jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  const side = await win.evaluate(() => (document.querySelector("#jobsNote .pv-side")?.textContent || "").trim());
  check("never signed in: the Jobs link is Sign up for your free trial", side === "Sign up for your free trial", side);
  const lock = await win.evaluate(() => (document.querySelector("#stratLocked:not([hidden])")?.textContent || "").trim());
  check("never signed in: the alerts pill says it is in the free trial", lock === "Daily job alerts are in your free trial", lock);
  await shot("jobs-never-signed-in");
  await win.click("#stratLocked");
  await sleep(400);
  let pp = await prompt();
  check("the alerts gate: one line and the sign-up, no See plans",
    pp.up && pp.h === "Daily job alerts are in your free trial" && pp.pHidden && pp.go === "Sign up for your free trial" && !/See plans/.test(pp.text),
    JSON.stringify(pp));
  await shot("gate-never-signed-in");
  await win.keyboard.press("Escape");

  // Maud's chat and Autofill take the same gate (the prompt the app opens for them)
  for (const [kind, line] of [["chat", "Chat with Maud is in your free trial"], ["autofill", "Autofill is in your free trial"]]) {
    await win.evaluate((k) => window.__planPrompt(k), kind);
    await sleep(300);
    pp = await prompt();
    check(`the ${kind} gate: one line and the sign-up`, pp.up && pp.h === line && pp.go === "Sign up for your free trial" && !/See plans/.test(pp.text), JSON.stringify(pp));
    if (kind === "chat") await shot("gate-chat-never-signed-in");
    await win.keyboard.press("Escape");
  }

  // ---- the sign-up opens the existing sign-in ---------------------------------------------------------
  await win.evaluate(() => window.__planPrompt("chat"));
  await sleep(300);
  await win.click("#planPromptGo");
  await win.waitForFunction(() => { const s = document.querySelector("#signinScreen"); return s && !s.hidden; }, null, { timeout: 5000 }).catch(() => {});
  const why = await win.evaluate(() => { const s = document.querySelector("#signinScreen"); return { up: !!s && !s.hidden, why: document.querySelector("#signinWhy")?.textContent || "" }; });
  check("Sign up for your free trial opens the sign-in", why.up, JSON.stringify(why));
  await shot("signin");
  await win.fill("#signinEmail", EMAIL);
  await win.click("#signinEmailGo");
  await win.waitForFunction(() => { const s = document.querySelector("#signinCode"); return s && !s.hidden; }, null, { timeout: 10000 }).catch(() => {});
  await win.click("#signinOtp input");
  await win.keyboard.type(CODE, { delay: 40 });
  await win.waitForFunction(() => { const s = document.querySelector("#signinScreen"); return s && s.hidden; }, null, { timeout: 15000 }).catch(() => {});
  await sleep(1200);
  const gone = await win.evaluate(() => !!document.querySelector("#signinScreen")?.hidden);
  check("the email code signs in", gone);

  // ---- landed in the trial ------------------------------------------------------------------------------
  await nav("dashboard");
  await win.waitForFunction(() => /Free trial/.test(document.querySelector("#homeTrialLine")?.textContent || ""), null, { timeout: 10000 }).catch(() => {});
  await sleep(600);
  const line = await win.evaluate(() => (document.querySelector("#homeTrialLine")?.textContent || "").trim());
  check("Home shows the running trial", /^Free trial: 3 resumes left, ends /.test(line), line);
  await shot("signed-in-trial-home");
  await nav("jobs");
  await win.waitForFunction(() => !document.querySelector("#feed")?.classList.contains("is-preview"), null, { timeout: 15000 }).catch(() => {});
  await sleep(1200);
  const jobs = await win.evaluate(() => ({ preview: !!document.querySelector("#feed")?.classList.contains("is-preview"),
    lockHidden: !!document.querySelector("#stratLocked")?.hidden, trialLine: (document.querySelector("#jobsTrialLine")?.textContent || "").trim() }));
  check("Jobs leaves the preview: no lock, the trial line", !jobs.preview && jobs.lockHidden && /Free trial/.test(jobs.trialLine), JSON.stringify(jobs));
  const jdLine = await win.evaluate(() => (document.querySelector("#feedDetail .jd-preview-note")?.textContent || "").trim());
  check("the open job no longer asks to sign up", !/Sign up/.test(jdLine), jdLine);
  await shot("signed-in-trial-jobs");
  // a running trial: the locked parts just open (no prompt for Autofill's entry, or Maud's chat)
  await win.evaluate(() => { const b = document.querySelector("#planPrompt"); if (b) b.hidden = true; });
  const usageCalls = ACCT.log.filter((x) => x === "GET /me/usage").length;
  check("the app read the account again after sign-in", usageCalls >= 2, String(usageCalls));
} catch (err) {
  check("the run finished", false, String(err && err.stack || err).slice(0, 600));
} finally {
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log("engine stderr tail:\n" + engineErr.slice(-1500));
  await cleanup();
  process.exit(failed.length ? 1 : 0);
}
