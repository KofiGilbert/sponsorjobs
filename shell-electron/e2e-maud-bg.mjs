/* End-to-end test in the REAL Electron app: Tailor & apply keeps the person on the job board while
 * Maud writes the resume (2026-12-07, the owner: "why not stay on the job board where I clicked
 * tailor, till the resume is tailored, and just use the bubble updates on top of her head").
 *
 *   NC_PORT=57143 NC_CDP=9255 node e2e-maud-bg.mjs      (SHOTS=1 SHOT_DIR=... for screenshots)
 *
 * The engine runs on the test model (RESUME_AGENT_FAKE_LLM=1) in a throwaway data folder, on its
 * own engine and CDP ports (never the dev app's 57010 / 9233 or the installed app's 57000 / 9223),
 * with its own Electron profile. It opens a second app window for about a minute.
 * Walks: (1) Jobs, Saved, a job, Tailor & apply with a saved profile: the page stays on Jobs, the job's
 * button says Tailoring..., Maud's bubble says each step and NEVER asks anything; the resume page opens
 * when it is done. (2) A second job, then the Tracker: when it is done the person is NOT pulled away; the
 * bubble says it is ready with Open, which opens the page. (3) A profile with no Interests: the one real
 * question shows IN the bubble with a box; the answer typed there builds it. (4) Maud's chat has the
 * upload button.
 */
import { spawn, spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const MAIN_NM = "/Users/kofigilbert/sponsorjobs/shell-electron/node_modules";
const { _electron: electron } = await import("playwright").catch(() => import(process.env.PLAYWRIGHT_MJS || MAIN_NM + "/playwright/index.mjs"));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const PY = process.env.TAILOR_PYTHON || "/Users/kofigilbert/code/resume-agent/.venv/bin/python";
const PORT = Number(process.env.NC_PORT || 57143);
const CDP = Number(process.env.NC_CDP || 9255);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(REPO, "docs", "design", "maud-bg");
const SESSION = crypto.randomBytes(32).toString("hex");
const SH = { "X-Tailor-Session": SESSION };
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if ([9233, 57010, 57000, 9223].includes(PORT) || [9233, 57010, 57000, 9223].includes(CDP)) { console.error("those ports belong to the dev app"); process.exit(2); }

// ---- 1. a throwaway data folder with a saved profile ------------------------------------------
// A signed-in account (2026-12-20): Maud waits for one (orbGated), and this run's fresh data had
// none, so "Maud is on" failed. A tiny fake broker answers the account and usage calls (an active
// trial); the engine's credentials file carries a fake token. Nothing reaches the real broker.
const BPORT = Number(process.env.NC_BROKER || 57145);
const BROKER = `http://127.0.0.1:${BPORT}`;
if ([9233, 57010, 57000, 9223].includes(BPORT)) { console.error("that port belongs to the dev app"); process.exit(2); }
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const broker = http.createServer((req, res) => {
  const p = new URL(req.url, BROKER).pathname;
  const now = Math.floor(Date.now() / 1000);
  if (p === "/health") return json(res, 200, { ok: true, real_providers: true });
  if (p === "/account/register") return json(res, 200, { token: "fake-anon" });
  if (p === "/account/me") return json(res, 200, { account_id: "acct-maudbg", email: "ama.mensah@example.com" });
  if (p === "/me/usage") return json(res, 200, { plan: "free", tier: "free", access: "trial", preview_size: 10, packages_left: 3,
    trial: { state: "active", ends_at: now + 5 * 86400, resumes_left: 3, resumes_total: 3, ended_reason: null } });
  if (p === "/plans" || p === "/offers" || p.startsWith("/billing")) return json(res, 200, { plans: [], offers: [] });
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-maudbg-"));
fs.writeFileSync(path.join(DATA, "credentials.env"), "TAILOR_ACCOUNT_TOKEN=fake-maudbg-token\nTAILOR_ACCOUNT_EMAIL_LINKED=1\n");
const seed = spawnSync(PY, ["-c", `
import os, sys
sys.path.insert(0, ${JSON.stringify(REPO)})
os.environ["RESUME_AGENT_DATA_DIR"] = ${JSON.stringify(DATA)}
from pathlib import Path
from intake.memory import ConversationMemory
prof = {"identity": {"name": "Ama Mensah", "email": "ama.mensah@example.com", "phone": "(312) 555-0142", "location": "Chicago, IL",
                     "linkedin": "https://linkedin.com/in/ama-mensah-example", "github": "https://github.com/ama-mensah-example"},
  "summary": "Data analyst with banking and telecom experience.",
  "experience": [
    {"org": "Stanbic Bank", "location": "Accra, Ghana", "roles": [{"title": "Senior Data Analyst", "dates": "Jan 2022 - Present", "bullets": [
      "Built 14 SQL and Python data pipelines feeding the credit-risk dashboard, cutting the monthly risk report from 3 days to 4 hours for the credit committee.",
      "Led a KYC data-quality review across 1.2 million customer records and removed 38,000 duplicate profiles before the central bank's annual audit.",
      "Partnered with risk and finance leads to define 20 KPIs and built the Tableau dashboards leadership reviews weekly.",
      "Automated the weekly loan-book reconciliation in Python, saving the analyst team about 10 hours every week.",
      "Trained 6 analysts on SQL, version control and dashboard design, and wrote the team's query style guide."]}]},
    {"org": "Blackstar Telecom", "location": "Accra, Ghana", "roles": [{"title": "Data Analyst", "dates": "Jun 2019 - Dec 2021", "bullets": [
      "Modelled customer churn with logistic regression and flagged at-risk accounts three weeks earlier, which the retention team used for targeted offers.",
      "Wrote ETL jobs in Airflow moving 40 GB a day from Postgres to BigQuery with automated data-quality checks and alerts on late or missing loads.",
      "Ran A/B tests on pricing pages that lifted plan upgrades by 6 percent across two quarters.",
      "Built a self-serve library of 60 vetted SQL queries that the marketing team uses for weekly reporting."]}]},
    {"org": "Hubtel", "location": "Accra, Ghana", "roles": [{"title": "Junior Data Analyst", "dates": "Jul 2018 - May 2019", "bullets": [
      "Cleaned and joined mobile-payment logs for 2 million monthly transactions to support the fraud team's daily alerts.",
      "Built Excel and Power BI reports on merchant growth that the sales leads used in quarterly planning reviews.",
      "Documented 25 core tables and their owners, cutting new-analyst onboarding from three weeks to one and reducing repeat questions to the data team."]}]}],
  "projects": [
    {"org": "KYC UBO Analyzer", "title": "Creator", "dates": "Jan 2024 - Mar 2024", "bullets": ["Traced company ownership chains from public filings to find ultimate beneficial owners across 9,000 entities, and published the graph code and a short write-up on GitHub."]},
    {"org": "Loan Default Forecast", "title": "Creator", "dates": "Jan 2023 - Apr 2023", "bullets": ["Trained a gradient-boosted model on 250,000 loans that ranked default risk with 0.81 AUC on held-out data, with a short report on which features drove the risk."]}],
  "education": [{"school": "University of Ghana", "degree": "BSc Statistics, First Class Honours", "date": "May 2019", "location": "Accra, Ghana",
                 "courses": "Probability, Regression Analysis, Time Series, Databases, Survey Sampling, Econometrics"}],
  "skills": {"Languages": "SQL, Python (pandas, NumPy), R", "BI and data tools": "Tableau, Power BI, Excel, Airflow, BigQuery, Postgres, Git",
             "Methods": "A/B testing, regression, forecasting, data quality, KPI design, stakeholder reporting"},
  "extracurricular": [{"title": "Volunteer Analyst, Accra Transit Ridership Study", "date": "Jan 2022 - Jun 2022", "bullets": ["Analysed 18 months of fare-card data to find the five busiest corridors and presented the results to city planners."]}],
  "interests": "Chess, running"}
db = str(Path(${JSON.stringify(DATA)}) / "resume_agent.db")
ConversationMemory(db).save("default", prof, {"identity": prof["identity"]}, [])
from sourcing.watchlist import Watchlist
w = Watchlist(db)
JD = ("Acme Corp is hiring a Data Analyst to build data pipelines and dashboards for the finance team. You will own ETL in "
      "Airflow, write SQL and Python, build Tableau dashboards, run A/B testing, and report KPIs to stakeholders. "
      "Requirements: SQL, Python, Tableau, dbt, Snowflake, ETL, Airflow, A/B testing, BigQuery, KPIs, data quality.")
for sid, co, title in (("mock:acme-da", "Acme Corp", "Data Analyst"), ("mock:globex-bi", "Globex", "BI Analyst"),
                       ("mock:initech-da", "Initech", "Reporting Analyst")):
    w.set_saved(sid, True, job={"source_id": sid, "source": "greenhouse", "company": co, "title": title,
                "location": "Chicago, IL", "url": "", "jd_text": JD.replace("Acme Corp", co), "posted_at": "2026-12-05"})
w.close()
print("ok")
`], { encoding: "utf8" });
if (seed.status !== 0) { console.error(seed.stderr); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(1); }
check("seeded a throwaway profile and two saved jobs", /ok/.test(seed.stdout));


// ---- 2. the engine on the test model (the shell reuses it), then the real app -----------------
const engineEnv = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
                    TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, JOBS_FEED_URL: BROKER + "/v1/feed", JOBS_FIRST_CRAWL: "0",
                    RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), TAILOR_SERVER_ONLY: "1",
                    TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
const engine = spawn(PY, ["-m", "ui.app"], { cwd: REPO, env: engineEnv, stdio: ["ignore", "ignore", "pipe"] });
let engineErr = "";
engine.stderr.on("data", (d) => { engineErr += d.toString(); });
let app = null;
const cleanup = async () => {
  try { if (app) await app.close(); } catch {}
  try { engine.kill(); } catch {}
  try { broker.close(); } catch {}
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
};
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  up = !!((await fetch(BASE + "/api/health", { headers: SH }).catch(() => null))?.ok);
  if (!up) await sleep(1000);
}
check("engine up on the test model, on its own port", up, up ? String(PORT) : engineErr.slice(-400));
if (!up) { await cleanup(); process.exit(1); }

const exe = fs.existsSync(path.join(HERE, "node_modules", "electron")) ? undefined
  : MAIN_NM + "/electron/dist/Electron.app/Contents/MacOS/Electron";
// A returning person: onboarding and the Apply setup were done long ago (they cover the window).
for (const [u, b] of [["/api/onboarding/state", { seen: true, done: true }], ["/api/apply-setup/state", { seen: true }]]) {
  await fetch(BASE + u, { method: "POST", headers: { ...SH, "Content-Type": "application/json" }, body: JSON.stringify(b) }).catch(() => null);
}
app = await electron.launch({
  executablePath: exe,
  args: [HERE, "--user-data-dir=" + path.join(DATA, "electron")],
  cwd: HERE,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, PATH: "/opt/homebrew/bin:" + process.env.PATH,
         TAILOR_PYTHON: PY, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
         RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), TAILOR_SESSION_TOKEN: SESSION,
         TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, JOBS_FEED_URL: BROKER + "/v1/feed", JOBS_FIRST_CRAWL: "0",
         TAILOR_KEEP_BROKER: "1", TAILOR_PORT: String(PORT), TAILOR_CDP_PORT: String(CDP) },
});
const JD = "Acme Corp\nData Analyst\nChicago, IL\n\nAcme Corp is hiring a Data Analyst to build data pipelines and dashboards for the "
  + "finance team. You will own ETL in Airflow, write SQL and Python, build Tableau and Looker dashboards, run A/B testing, and "
  + "report KPIs to stakeholders.\n\nRequirements: SQL, Python, Tableau, Looker, dbt, Snowflake, ETL, Airflow, A/B testing, BigQuery, "
  + "KPIs, data quality, forecasting, stakeholder reporting. Bachelor's degree in Statistics or a related field.";

// the Orb's page is its own CDP target on the shell's CDP port
async function orbEval(expr, shotName) {
  const list = await fetch("http://127.0.0.1:" + CDP + "/json/list").then((r) => r.json()).catch(() => []);
  const p = list.find((t) => /\/orb(\?|$)/.test(t.url));
  if (!p) return null;
  const ws = new WebSocket(p.webSocketDebuggerUrl);
  const call = (id, method, params) => new Promise((resolve) => {
    const on = (m) => { const d = JSON.parse(m.data); if (d.id === id) { ws.removeEventListener("message", on); resolve(d.result); } };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await new Promise((r) => { ws.onopen = r; });
  const res = await call(1, "Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (shotName && SHOTS) {
    const png = await Promise.race([call(2, "Page.captureScreenshot", { format: "png" }), sleep(4000).then(() => null)]);
    if (png && png.data) { fs.mkdirSync(SHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(SHOT_DIR, shotName + ".png"), Buffer.from(png.data, "base64")); }
  }
  ws.close();
  return res && res.result ? res.result.value : null;
}
// A real (trusted) click on Maud's "Upload your resume" with the file picker caught over CDP, so no
// file window opens on screen: the picker must open in that click, and the file goes in it.
async function orbPick(file) {
  const list = await fetch("http://127.0.0.1:" + CDP + "/json/list").then((r) => r.json()).catch(() => []);
  const p = list.find((t) => /\/orb(\?|$)/.test(t.url));
  if (!p) return "no Maud page";
  const ws = new WebSocket(p.webSocketDebuggerUrl);
  let n = 0, chooser = null;
  const call = (method, params) => new Promise((resolve) => {
    const id = ++n;
    const on = (m) => { const d = JSON.parse(m.data); if (d.id === id) { ws.removeEventListener("message", on); resolve(d.result || d.error); } };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.addEventListener("message", (m) => { const d = JSON.parse(m.data); if (d.method === "Page.fileChooserOpened") chooser = d.params; });
  await new Promise((r) => { ws.onopen = r; });
  await call("Page.enable", {});
  await call("Page.setInterceptFileChooserDialog", { enabled: true });
  const r = await call("Runtime.evaluate", { returnByValue: true, expression: `(() => { const b = document.querySelector('#orbBubble button[data-pick="file"]');
    if (!b) return null; const q = b.getBoundingClientRect(); return { x: q.x + q.width / 2, y: q.y + q.height / 2 }; })()` });
  const at = r && r.result && r.result.value;
  if (!at) { ws.close(); return "no Upload button"; }
  for (const type of ["mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
  for (let t = 0; t < 5000 && !chooser; t += 100) await sleep(100);
  if (!chooser) { ws.close(); return "no picker"; }
  await sleep(900);   // the app opens the chat at the question meanwhile
  await call("DOM.setFileInputFiles", { files: [file], backendNodeId: chooser.backendNodeId });
  await call("Page.setInterceptFileChooserDialog", { enabled: false });
  ws.close();
  return "ok";
}
const ORB_STATE = `(() => { const p = document.querySelector("#orbChat"); const vis = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
  return JSON.stringify({ open: vis(p), big: !!p && p.classList.contains("is-big"), w: p ? Math.round(p.getBoundingClientRect().width) : 0,
    msgs: [...document.querySelectorAll("#ocList .oc-msg")].map((m) => m.className.replace("oc-msg ", "") + ": " + (m.querySelector(".oc-text")?.textContent || "").slice(0, 70)),
    btns: [...document.querySelectorAll("#ocList .oc-btn")].map((b) => b.textContent.trim()),
    full: document.querySelectorAll("#ocFull, #ocLineFull").length, size: document.querySelectorAll("#ocBig, .oc-size").length, h: p ? Math.round(p.getBoundingClientRect().height) : 0, vh: innerHeight, fit: p ? p.dataset.fit : "", top: p ? Math.round(p.getBoundingClientRect().top) : 0, dpr: devicePixelRatio }); })()`;
const orbState = async (shotName) => JSON.parse((await orbEval(ORB_STATE, shotName)) || "{}");

const BUBBLE = `(() => { const b = document.querySelector("#orbBubble"); const vis = !!b && !b.hidden && b.getClientRects().length > 0;
  return JSON.stringify({ vis, text: vis ? (b.querySelector(".bb-fill-text")?.textContent || "").trim() : "",
    btns: vis ? [...b.querySelectorAll("button")].map((x) => x.textContent.trim()) : [], chat: !document.querySelector("#orbChat").hidden }); })()`;
const bubble = async (shotName) => JSON.parse((await orbEval(BUBBLE, shotName)) || "{}");
const waitBubble = async (pred, ms = 30000) => {
  let b = {};
  for (let t = 0; t < ms; t += 250) { b = await bubble(); if (pred(b)) return b; await sleep(250); }
  return b;
};

try {
  const win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  await win.waitForFunction(() => !!document.querySelector(".sidebar") && !!window.SJWorkspace, null, { timeout: 90000 });
  // ...and Maud's welcome and tour were seen: then the page loads again as on a later start.
  await win.evaluate(() => { try { localStorage.setItem("sj_orb_welcome", "1"); localStorage.removeItem("sj_orb_tour_due"); } catch {} });
  await win.reload();
  await win.waitForFunction(() => !!document.querySelector(".sidebar") && !!window.SJWorkspace, null, { timeout: 90000 });
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1440, 860); w.center(); });
  check("the app window opens", true, await win.title());
  // the whole window as the person sees it (the app page and Maud's own view over it)
  const winId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMediaSourceId());
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const id = String(winId || "").split(":")[1];
    const out = path.join(SHOT_DIR, name + ".png");
    // every view of the window (the app page, Maud's own view over it), stacked in order: works with
    // the screen asleep, where screencapture gives a black frame
    const parts = await app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      const views = [{ wc: w.webContents, b: { x: 0, y: 0, ...(() => { const [cw, ch] = w.getContentSize(); return { width: cw, height: ch }; })() } }]
        .concat((w.contentView.children || []).filter((v) => v.webContents && (!v.getVisible || v.getVisible())).map((v) => ({ wc: v.webContents, b: v.getBounds() })));
      const out = [];
      for (const v of views) { try { const img = await v.wc.capturePage(); if (!img.isEmpty()) out.push({ png: img.toPNG().toString("base64"), b: v.b }); } catch {} }
      return out;
    });
    const tmp = path.join(SHOT_DIR, "." + name + ".json");
    fs.writeFileSync(tmp, JSON.stringify(parts));
    const r = spawnSync(PY, ["-c", `
import sys, json, base64, io
from PIL import Image
parts = json.load(open(sys.argv[1]))
base = None
for p in parts:
    im = Image.open(io.BytesIO(base64.b64decode(p["png"]))).convert("RGBA")
    if base is None:
        sc = im.width / max(1, p["b"]["width"]); base = Image.new("RGBA", im.size, (0, 0, 0, 255))
    im = im.resize((round(p["b"]["width"] * sc), round(p["b"]["height"] * sc)))
    base.alpha_composite(im, (round(p["b"]["x"] * sc), round(p["b"]["y"] * sc)))
base.convert("RGB").save(sys.argv[2])`, tmp, out], { encoding: "utf8" });
    fs.rmSync(tmp, { force: true });
    if (r.status !== 0 || !fs.existsSync(out)) { console.log("shot failed: " + (r.stderr || "").slice(-300)); await win.screenshot({ path: out }).catch(() => {}); }
  };
  await win.evaluate(() => {
    window.__seen = [];
    const note = () => { const v = document.querySelector(".view.is-active"); if (v && window.__seen[window.__seen.length - 1] !== v.id) window.__seen.push(v.id); };
    setInterval(note, 100); note();
  });
  let orbOn = false;
  for (let i = 0; i < 40 && !orbOn; i++) { orbOn = await win.evaluate(() => !!(window.SJWsBridge.buildInfo().mini)); if (!orbOn) await sleep(500); }
  check("Maud is on", orbOn);

  // ---- 1. stay on the job board; a saved profile builds without a question ------------------------
  await win.click('.nav-item[data-nav="jobs"]');
  await win.waitForSelector("#jfSaved", { timeout: 20000 });
  await win.click("#jfSaved");
  const card = win.locator('#view-jobs .feed-row[data-sid="mock:acme-da"]').first();
  await card.waitFor({ timeout: 30000 });
  await card.click();
  await win.waitForSelector('#feedDetail [data-fd-tailor="mock:acme-da"]:visible', { timeout: 20000 });
  await win.evaluate(() => { window.__seen = []; });
  // (2026-12-11, the owner's Walmart case) an earlier Autofill left its "You left the form" bar on
  // the Browser pane, which is not on screen here: it must not put Maud at rest while she writes.
  await win.evaluate(() => { const bar = document.querySelector("#bbFill");
    bar.innerHTML = '<span class="bb-fill-text">You left the form. Press Back to return to it</span> <button class="btn btn-primary" type="button">Back to the form</button>';
    bar.hidden = false; window.__staleBar = Math.round(bar.getBoundingClientRect().width); });
  await win.click('#feedDetail [data-fd-tailor="mock:acme-da"]:visible');
  await sleep(250);
  const b0 = await win.evaluate(() => ({ view: document.querySelector(".view.is-active").id,
    btn: document.querySelector('#feedDetail [data-fd-tailor="mock:acme-da"]').textContent.trim() }));
  check("Tailor & apply keeps the job board on screen; the button says Tailoring...", b0.view === "view-jobs" && b0.btn === "Tailoring...", JSON.stringify(b0));
  const busy = await waitBubble((b) => b.vis && /reading|matching|writing|job/i.test(b.text), 8000);
  check("Maud's bubble says the step", busy.vis && !busy.btns.length, JSON.stringify(busy));
  // (2026-12-20, the owner: "why has Maud's animation stopped tailoring when the resume is not
  // ready") she writes from the press of Tailor, while the job is still being read
  const pose0 = await orbEval(`document.querySelector("#orbRoot")?.dataset.state || ""`);
  check("Maud writes from the press, while the job is read", pose0 === "writing", JSON.stringify({ pose0, bubble: busy.text }));
  await shot("1-tailoring");
  // watch every bubble until the page opens: never a question, never an answer box
  const said = new Set(); let asked = false, btnLabels = new Set(), orbStates = new Set(), redrawn = 0, openEarly = false;
  for (let t = 0; t < 150000; t += 300) {
    // the job list redrawn mid-build (a feed refresh): the job now has a session, yet it is still
    // being written, so its button must stay Tailoring..., never an early "Open your resume"
    if (t > 0 && t % 3900 === 0 && redrawn < 6) {
      redrawn++;
      // the list fetched again (skipped once the resume page has opened over the board)
      for (const sel of ["#jfSaved", "#jfSaved", '#view-jobs .feed-row[data-sid="mock:acme-da"]']) {
        await win.click(sel, { timeout: 1500 }).catch(() => {}); await sleep(500);
      }
    }
    if (await win.evaluate(() => !document.querySelector("#view-resume.is-active") && !!document.querySelector('#feedDetail [data-fd-open="mock:acme-da"]'))) openEarly = true;
    const orbS = await orbEval(`document.querySelector("#orbRoot")?.dataset.state || ""`);
    if (orbS) orbStates.add(orbS);
    const v = await win.evaluate(() => ({ on: !!document.querySelector("#view-resume.is-active[data-mode=edit]") && document.querySelector("#rwImg")?.naturalWidth > 0,
      jobs: !!document.querySelector("#view-jobs.is-active"),
      btn: (document.querySelector('#feedDetail [data-fd-tailor="mock:acme-da"]') || {}).textContent || "" }));
    // while the person is still on the board (once the page opens, the button is behind it)
    if (v.btn && v.jobs && !v.on) btnLabels.add(v.btn.trim());
    if (v.on) break;
    const b = JSON.parse((await orbEval(`(() => { const b = document.querySelector("#orbBubble"); return JSON.stringify({ t: b && !b.hidden ? b.textContent.trim().slice(0, 80) : "", inp: !!document.querySelector("#orbBubble input") }); })()`)) || "{}");
    if (b.t) said.add(b.t);
    if (b.inp) asked = true;
    await sleep(300);
  }
  await sleep(500);
  const seen1 = await win.evaluate(() => window.__seen.slice());
  check("no question while tailoring from the saved profile", !asked && ![...said].some((x) => /\?/.test(x)), [...said].join(" | "));
  check("the job's button only ever said Tailoring...", [...btnLabels].every((x) => x === "Tailoring..."), [...btnLabels].join(" | "));
  check("the resume page opened when the resume was done, straight from the job board", seen1.join(",") === "view-jobs,view-resume", seen1.join(" > "));
  check("(setup) the leftover Autofill bar is off screen", (await win.evaluate(() => window.__staleBar)) === 0, String(await win.evaluate(() => window.__staleBar)));
  check("a leftover Autofill bar never rested Maud while she wrote", orbStates.has("writing") && !orbStates.has("needs"), [...orbStates].join(" | "));
  check("the job list redrawn mid-build never offered Open your resume early", redrawn > 0 && !openEarly, "redrawn " + redrawn + " times");
  await win.evaluate(() => { const bar = document.querySelector("#bbFill"); bar.hidden = true; bar.textContent = ""; });
  const b2 = await bubble();
  check("no bubble over the finished page", !b2.vis, JSON.stringify(b2));
  await shot("2-landed");

  // ---- 2. moved on: the bubble says it is ready, nobody is pulled away ----------------------------
  await win.click("#rwBack");
  await win.waitForSelector("#view-jobs.is-active", { timeout: 10000 });
  const card2 = win.locator('#view-jobs .feed-row[data-sid="mock:globex-bi"]').first();
  await card2.waitFor({ timeout: 30000 });
  await card2.click();
  await win.waitForSelector('#feedDetail [data-fd-tailor="mock:globex-bi"]:visible', { timeout: 20000 });
  await win.click('#feedDetail [data-fd-tailor="mock:globex-bi"]:visible');
  await sleep(400);
  await win.evaluate(() => { window.__seen = []; });
  await win.click('.nav-item[data-nav="tracker"]');
  const ready = await waitBubble((b) => b.vis && /is ready/.test(b.text), 150000);
  await sleep(800);
  const seen2 = await win.evaluate(() => window.__seen.slice());
  check("moved on to the Tracker: not pulled away when it is done", !seen2.includes("view-resume"), seen2.join(" > "));
  check("the bubble says it is ready, with Open and Not now", /Globex/.test(ready.text) && ready.btns.includes("Open") && ready.btns.includes("Not now"), JSON.stringify(ready));
  await shot("3-ready-elsewhere");
  await orbEval(`[...document.querySelectorAll("#orbBubble button")].find((b) => b.textContent.trim() === "Open").click()`);
  await win.waitForFunction(() => document.querySelector("#view-resume.is-active")?.dataset.mode === "edit" && document.querySelector("#rwImg")?.naturalWidth > 0, null, { timeout: 60000 });
  const role = await win.evaluate(() => document.querySelector("#rwCo").textContent.trim());
  check("Open opens that resume's page", /Globex/.test(role), role);
  await sleep(1200);
  check("opening a finished resume does not open Maud's chat", !(await bubble()).chat);

  // ---- 2b. the Tracker: a resume that is built (not saved yet) says Resume ready, not Tailoring ----
  await win.click('.nav-item[data-nav="tracker"]');
  await win.waitForSelector('.trk-card[data-sid="mock:acme-da"]', { timeout: 20000 });
  await sleep(600);
  const loz = await win.evaluate(() => (document.querySelector('.trk-card[data-sid="mock:acme-da"] .trk-loz') || {}).textContent || "");
  check("Tracker: the built resume's card says Resume ready", loz.trim() === "Resume ready", loz);
  await win.click('.trk-card[data-sid="mock:acme-da"]');
  const main = await win.waitForSelector(".trk-p-main:visible", { timeout: 10000 }).then((b) => b.textContent()).catch(() => "");
  check("Tracker: its button says Open resume", (main || "").trim() === "Open resume", main);
  await win.keyboard.press("Escape");

  // ---- 2c. a job pasted on Home: the same background build, Home stays on screen -----------------
  await win.click('.nav-item[data-nav="dashboard"]').catch(async () => { await win.click('.nav-item[data-nav="home"]'); });
  await win.waitForSelector("#homePrompt:visible", { timeout: 10000 });
  await win.evaluate(() => { window.__seen = []; });
  await win.fill("#homePrompt", "Hooli is hiring a Data Analyst.\nResponsibilities: build SQL and Python data pipelines, Tableau dashboards, A/B testing.\nRequirements: SQL, Python, Tableau, Airflow, ETL, data quality.\nLocation: Chicago, IL.");
  await win.click("#homeGo");
  const hb = await waitBubble((b) => b.vis && b.text.length > 0, 10000);
  check("Home paste: Home stays on screen and Maud's bubble says the step",
        (await win.evaluate(() => document.querySelector(".view.is-active").id)) === "view-dashboard" && hb.vis && !hb.chat, JSON.stringify(hb));
  await shot("2c-home-tailoring");
  await win.waitForFunction(() => document.querySelector("#view-resume.is-active")?.dataset.mode === "edit" && document.querySelector("#rwImg")?.naturalWidth > 0, null, { timeout: 150000 });
  await sleep(500);   // the view recorder notes every 100 ms: let it see the page that just opened
  const seenH = await win.evaluate(() => window.__seen.slice());
  check("Home paste: the resume page opened when it was done", seenH.join(",") === "view-dashboard,view-resume", seenH.join(" > "));
  check("Home paste: no chat opened", !(await bubble()).chat);

  // ---- 3. a real question (someone new, nothing saved): asked IN the bubble, answered there --------
  const strip = spawnSync(PY, ["-c", `
import sys; sys.path.insert(0, ${JSON.stringify(REPO)})
from intake.memory import ConversationMemory
m = ConversationMemory(${JSON.stringify(path.join(DATA, "resume_agent.db"))})
m.delete("default")
print("ok" if m.load("default") is None else "still there")`], { encoding: "utf8" });
  check("(test setup) nothing saved: a new person", /ok/.test(strip.stdout), (strip.stderr || "").slice(-300));
  await win.click("#rwBack");
  await win.click('.nav-item[data-nav="jobs"]');
  const card3 = win.locator('#view-jobs .feed-row[data-sid="mock:initech-da"]').first();
  await card3.waitFor({ timeout: 30000 });
  await card3.click();
  await win.waitForSelector('#feedDetail [data-fd-tailor="mock:initech-da"]:visible', { timeout: 20000 });
  await win.evaluate(() => { window.__seen = []; });
  await win.click('#feedDetail [data-fd-tailor="mock:initech-da"]:visible');
  const q = await waitBubble((b) => b.vis && b.btns.length > 0, 60000);
  const qx = JSON.parse((await orbEval(`(() => { const i = document.querySelector("#orbBubble input"); return JSON.stringify({ inp: !!i }); })()`)) || "{}");
  const jb = await win.evaluate(() => document.querySelector('#feedDetail [data-fd-tailor="mock:initech-da"]').textContent.trim());
  // (2026-12-21, Kofi) Maud asked for the resume: one Upload button, no box, no Send
  check("Maud asks a new person for the resume, with one Upload your resume button and no box",
        /Upload your resume/.test(q.text) && JSON.stringify(q.btns) === JSON.stringify(["Upload your resume"]) && !qx.inp, JSON.stringify({ q, qx }));
  check("the job's button still says Tailoring...", jb === "Tailoring...", jb);
  check("still on the job board; Maud's chat not opened", (await win.evaluate(() => document.querySelector(".view.is-active").id)) === "view-jobs" && !q.chat);
  await shot("4-question");
  // press it as the person would: the file picker opens in that click and the resume goes in
  const resumeFile = path.join(DATA, "Jordan Lee resume.txt");
  fs.writeFileSync(resumeFile, ["Jordan Avery Lee", "jordan.lee@example.com | (312) 555-0147", "EXPERIENCE",
    "Northwind Analytics, Chicago, IL", "Data Analyst, 2022 to 2025",
    "Built weekly sales dashboards in Tableau used by 40 store managers.",
    "EDUCATION", "Lakeshore State University, B.S. in Statistics, 2022", "SKILLS", "Python, SQL, Tableau"].join("\n"));
  const picked = await orbPick(resumeFile);
  check("one click on Upload your resume opens the file picker", picked === "ok", picked);
  let up = {};
  for (let t = 0; t < 30000; t += 500) {
    up = await orbState();
    if (up.msgs && up.msgs.some((m) => /Jordan Lee resume/.test(m)) && up.msgs.length && /^agent/.test(up.msgs[up.msgs.length - 1]) && !/Reading/.test(up.msgs[up.msgs.length - 1])) break;
    await sleep(500);
  }
  await orbState("5-uploaded");
  check("the resume lands in Maud's chat, open at the question", up.open && (up.msgs || []).some((m) => /Jordan Lee resume/.test(m)), JSON.stringify(up.msgs || []).slice(-400));
  check("no 'What would you like me to do with it?' after the resume Maud asked for",
        !(up.msgs || []).some((m) => /what would you like me to do/i.test(m)) && !(up.btns || []).some((b) => /my profile|ask me/i.test(b)), JSON.stringify({ msgs: (up.msgs || []).slice(-3), btns: up.btns }));
  // Save on the review, as the person would (Kofi pressed it, 2026-12-21): the job board stays,
  // the review and the file line stay in the chat, and Maud asks what is still missing
  await orbEval(`(() => { const b = [...document.querySelectorAll("#ocList .oc-btn")].find((x) => x.textContent.trim() === "Save"); if (b) b.click(); return !!b; })()`);
  let sv = {};
  for (let t = 0; t < 30000; t += 500) {
    sv = await orbState();
    const last = (sv.msgs || [])[(sv.msgs || []).length - 1] || "";
    if (/^is-agent/.test(last) && /\?|added|ready/i.test(last) && !/Here is exactly/.test(last)) break;
    await sleep(500);
  }
  await sleep(1500);
  sv = await orbState("5b-saved");
  check("after Save the file line and the review stay in Maud's chat",
        (sv.msgs || []).some((m) => /Jordan Lee resume/.test(m)) && (sv.msgs || []).some((m) => /Here is exactly/.test(m)), JSON.stringify(sv.msgs || []).slice(-500));
  const lastFull = await win.evaluate(() => { const m = [...document.querySelectorAll("#chatScroll .msg")].pop(); return m ? m.className + ": " + m.textContent.replace(/\s+/g, " ").trim() : ""; });
  check("after Save Maud asks what is missing, and never says it is ready",
        !(sv.msgs || []).some((m) => /is ready/i.test(m)) && /agent/.test(lastFull) && /\?/.test(lastFull) && !/is ready/i.test(lastFull), lastFull.slice(0, 300));
  const seen3 = await win.evaluate(() => window.__seen.slice());
  check("still on the job board after the upload", (await win.evaluate(() => document.querySelector(".view.is-active").id)) === "view-jobs", seen3.join(" > "));

  // ---- 4. Maud's chat has the upload button ----------------------------------------------------
  if (!(await orbState()).open) { await orbEval(`document.querySelector("#orb").click()`); await sleep(700); }
  const att = await orbEval(`(() => { const a = document.querySelector("#ocAttach"), i = document.querySelector("#ocIn");
    return !!a && a.getClientRects().length > 0 && a.getBoundingClientRect().right <= i.getBoundingClientRect().left + 1 && a.getAttribute("aria-label"); })()`);
  const sub = await orbEval(`(() => { const e = document.querySelector("#ocSub"); return e && !e.hidden ? e.textContent : ""; })()`);
  check("the chat header never names an earlier resume while this one is written", !/Globex|Acme/.test(sub || ""), JSON.stringify(sub));
  check("Maud's chat has the upload button at the left of the box", /attach a file|upload/i.test(att || ""), String(att));
  await shot("6-chat-upload");
  const seenAll = await win.evaluate(() => window.__seen.slice());
  check("the chat screen was never on show", !seen1.concat(seen2, seen3, seenAll).includes("view-builder"));
} catch (e) {
  check("the run finished", false, String(e && e.stack || e).slice(0, 600));
}
await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (SHOTS) console.log("screenshots in " + SHOT_DIR);
process.exit(failed.length ? 1 : 0);
