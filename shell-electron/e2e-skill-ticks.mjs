/* End-to-end test in the REAL Electron app: the job's skills as a tick list (2026-12-21, Kofi: "these
 * are some of the skills the JD is asking for, select the ones you have used ... they just select and
 * we apply").
 *
 *   NC_PORT=57143 NC_CDP=9255 node e2e-skill-ticks.mjs      (SHOTS=1 SHOT_DIR=... for screenshots)
 *
 * The engine runs on the test model in a throwaway data folder, on its own ports, with its own Electron
 * profile; it opens a second app window for about a minute. Walks: Tailor & apply on a job that asks for
 * skills the profile lacks; the chat ends with a tick list (nothing ticked, "None of these"); Maud's small
 * chat shows the same boxes; two ticks there tick them in the app's chat and show "Add 2 skills"; Add
 * puts both on the resume in one rebuild and the list becomes one line saying so, in both chats.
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
const SHOT_DIR = process.env.SHOT_DIR || path.join(REPO, "docs", "design", "skill-ticks");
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

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-ticks-"));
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
      "Requirements: SQL, Python, Tableau, dbt, Snowflake, Looker, Kubernetes, Docker, ETL, Airflow, A/B testing, BigQuery, KPIs, data quality.")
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
                    TAILOR_CHAT_AGENT: "1", RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), TAILOR_SERVER_ONLY: "1",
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

  // ---- 1. Tailor & apply; wait for the resume page ----------------------------------------------
  await win.click('.nav-item[data-nav="jobs"]');
  await win.waitForSelector("#jfSaved", { timeout: 20000 });
  await win.click("#jfSaved");
  const card = win.locator('#view-jobs .feed-row[data-sid="mock:acme-da"]').first();
  await card.waitFor({ timeout: 30000 });
  await card.click();
  await win.waitForSelector('#feedDetail [data-fd-tailor="mock:acme-da"]:visible', { timeout: 20000 });
  await win.click('#feedDetail [data-fd-tailor="mock:acme-da"]:visible');
  let on = false;
  for (let t = 0; t < 180000 && !on; t += 500) {
    on = await win.evaluate(() => !!document.querySelector("#view-resume.is-active") && document.querySelector("#rwImg")?.naturalWidth > 0);
    if (!on) await sleep(500);
  }
  check("the resume page opens with the resume", on);

  // ---- 2. the tick list in the app's chat --------------------------------------------------------
  const TICKS = `(() => { const w = [...document.querySelectorAll("#chatScroll .kw-ticks")].pop(); if (!w) return null;
    const vis = (e) => !!e && !e.hidden && !(e.closest("[hidden]"));
    return { picks: [...w.querySelectorAll(".kw-pick")].map((b) => ({ t: b.dataset.term, on: b.getAttribute("aria-pressed") === "true", dis: b.disabled })),
      add: vis(w.querySelector(".kw-tick-add")) ? w.querySelector(".kw-tick-add").textContent : "",
      none: vis(w.querySelector(".kw-tick-none")), note: (w.querySelector(".kw-tick-note") || {}).textContent || "",
      lead: (w.previousElementSibling && w.previousElementSibling.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200) }; })()`;
  let tk = null;
  for (let t = 0; t < 30000 && !(tk && tk.picks.length); t += 500) { tk = await win.evaluate(TICKS); if (!(tk && tk.picks.length)) await sleep(500); }
  check("the chat ends with the job's skills as a tick list", !!tk && tk.picks.length >= 2 && tk.picks.length <= 10, JSON.stringify(tk));
  check("nothing is ticked to start; no Add yet; None of these is there",
        !!tk && tk.picks.every((p) => !p.on) && !tk.add && tk.none, JSON.stringify(tk));
  check("the line above says to tick and press Add", !!tk && /Tick any you've used, then press Add/.test(tk.lead), tk && tk.lead);

  // ---- 2b. the panel beside the page asks the same way: tick boxes, no one-tap "+ X" ------------
  const PANEL = `(() => { const a = document.querySelector('#view-resume .rw-ask[data-ask="skills"]'); if (!a) return null;
    return { line: (a.querySelector(".rw-kw-d") || {}).textContent || "", ticks: a.querySelectorAll("[data-ask-tick]").length,
      plus: a.querySelectorAll("[data-ask-add]").length, act: (a.querySelector(".rw-kw-a button") || {}).textContent || "" }; })()`;
  const pn = await win.evaluate(PANEL);
  check("the panel beside the page has the same tick boxes and None of these",
        !!pn && pn.ticks === (tk ? tk.picks.length : -1) && pn.plus === 0 && /Tick the ones you have/.test(pn.line) && /None of these/.test(pn.act), JSON.stringify(pn));
  // a tick in the panel shows Add 1 skill there; untick it again (the chat's list is the one this run answers)
  await win.click('#view-resume .rw-ask [data-ask-tick]');
  await sleep(300);
  const pn2 = await win.evaluate(PANEL);
  check("a tick in the panel shows Add 1 skill", !!pn2 && pn2.act.trim() === "Add 1 skill", JSON.stringify(pn2));
  await shot("0-panel-ticked");
  await win.click('#view-resume .rw-ask [data-ask-tick]');
  await sleep(300);

  // ---- 3. the same boxes in Maud's chat; tick two there ------------------------------------------
  if (!(await orbState()).open) { await orbEval(`document.querySelector("#orb").click()`); await sleep(900); }
  const OT = `JSON.stringify([...document.querySelectorAll("#ocList .oc-btn.is-tick")].map((b) => ({ t: b.textContent.trim(), on: b.classList.contains("is-on") })))`;
  let ot = [];
  for (let t = 0; t < 8000 && !ot.length; t += 300) { ot = JSON.parse((await orbEval(OT)) || "[]"); if (!ot.length) await sleep(300); }
  check("Maud's chat shows the same tick boxes", ot.length === (tk ? tk.picks.length : -1) && ot.every((b) => !b.on), JSON.stringify(ot));
  await shot("1-tick-list");
  const pick = (tk ? tk.picks : []).filter((p) => !p.dis).slice(0, 2).map((p) => p.t);
  const ADD = pick.length === 1 ? "Add 1 skill" : `Add ${pick.length} skills`;
  for (const term of pick) {
    await orbEval(`(() => { const b = [...document.querySelectorAll("#ocList .oc-btn.is-tick")].find((x) => x.textContent.trim() === ${JSON.stringify(term)}); if (b) b.click(); })()`);
    await sleep(700);
  }
  const tk2 = await win.evaluate(TICKS);
  check("a tick in Maud's chat ticks it in the app's chat", !!tk2 && pick.every((t) => tk2.picks.find((p) => p.t === t)?.on) && tk2.add === ADD && !tk2.none, JSON.stringify(tk2));
  await sleep(500);
  const ot2 = JSON.parse((await orbEval(OT)) || "[]");
  const addBtn = await orbEval(`[...document.querySelectorAll("#ocList .oc-btn")].map((b) => b.textContent.trim()).find((t) => /^Add \\d skills?$/.test(t)) || ""`);
  check("Maud's chat shows the two ticked and Add 2 skills", pick.length === 2 && ot2.filter((b) => b.on).length === 2 && addBtn === ADD, JSON.stringify({ ot2, addBtn }));
  await shot("2-two-ticked");

  // ---- 4. Add: both go on, in one rebuild; the list becomes one line -------------------------------
  const v0 = await fetch(BASE + "/api/session/state", { headers: SH }).then((r) => r.json()).catch(() => ({}));
  await orbEval(`(() => { const b = [...document.querySelectorAll("#ocList .oc-btn")].find((x) => x.textContent.trim() === ${JSON.stringify(ADD)}); if (b) b.click(); })()`);
  let tk3 = null;
  for (let t = 0; t < 120000; t += 500) { tk3 = await win.evaluate(TICKS); if (tk3 && tk3.note) break; await sleep(500); }
  check("after Add the list says what went on", !!tk3 && /^Added to your Skills: /.test(tk3.note) && pick.every((t) => tk3.note.includes(t)), JSON.stringify(tk3));
  const st = await fetch(BASE + "/api/session/state", { headers: SH }).then((r) => r.json()).catch(() => ({}));
  const present = ((st.coverage || {}).present || []).map((x) => String(x).toLowerCase());
  check("both skills are on the resume", pick.length === 2 && pick.every((t) => present.includes(t.toLowerCase())), JSON.stringify({ pick, present }));
  const acts = (st.keyword_actions || []).map((a) => a.term);
  check("both are kept as the person's own (each can be undone)", pick.length === 2 && pick.every((t) => acts.includes(t)), JSON.stringify(acts));
  await sleep(1200);
  const om = await orbState("3-added");
  check("Maud's chat shows the same line, and no boxes left", (om.msgs || []).some((m) => /Added to your Skills/.test(m))
        && JSON.parse((await orbEval(OT)) || "[]").length === 0, JSON.stringify(om.msgs || []).slice(-400));
  const img = await win.evaluate(() => document.querySelector("#rwImg")?.naturalWidth || 0);
  check("the resume page still shows the page", img > 0, String(img));
  await shot("3-added");
} catch (e) {
  check("the run finished", false, String(e && e.stack || e).slice(0, 600));
}
await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (SHOTS) console.log("screenshots in " + SHOT_DIR);
process.exit(failed.length ? 1 : 0);
