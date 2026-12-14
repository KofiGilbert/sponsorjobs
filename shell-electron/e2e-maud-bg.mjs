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
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-maudbg-"));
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
                    RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), TAILOR_SERVER_ONLY: "1",
                    TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
const engine = spawn(PY, ["-m", "ui.app"], { cwd: REPO, env: engineEnv, stdio: ["ignore", "ignore", "pipe"] });
let engineErr = "";
engine.stderr.on("data", (d) => { engineErr += d.toString(); });
let app = null;
const cleanup = async () => {
  try { if (app) await app.close(); } catch {}
  try { engine.kill(); } catch {}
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
app = await electron.launch({
  executablePath: exe,
  args: [HERE, "--user-data-dir=" + path.join(DATA, "electron")],
  cwd: HERE,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, PATH: "/opt/homebrew/bin:" + process.env.PATH,
         TAILOR_PYTHON: PY, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
         RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), TAILOR_SESSION_TOKEN: SESSION,
         TAILOR_PORT: String(PORT), TAILOR_CDP_PORT: String(CDP) },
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
  const q = await waitBubble((b) => b.vis && /\?/.test(b.text), 60000);
  const qx = JSON.parse((await orbEval(`(() => { const i = document.querySelector("#orbBubble input"); return JSON.stringify({ inp: !!i, ph: i && i.placeholder }); })()`)) || "{}");
  const jb = await win.evaluate(() => document.querySelector('#feedDetail [data-fd-tailor="mock:initech-da"]').textContent.trim());
  check("a real question: the updates stop and the bubble asks it, with a box, Send and Upload",
        qx.inp && qx.ph === "Type your answer" && q.btns.includes("Send") && q.btns.includes("Upload a resume"), JSON.stringify({ q, qx }));
  check("the job's button still says Tailoring...", jb === "Tailoring...", jb);
  check("still on the job board; Maud's chat not opened", (await win.evaluate(() => document.querySelector(".view.is-active").id)) === "view-jobs" && !q.chat);
  await shot("4-question");
  // type the answer in the bubble's box, as the person would
  await orbEval(`(() => { const i = document.querySelector("#orbBubble input"); i.focus(); return true; })()`);
  const orbPage = (await app.windows()).find((w) => /\/orb(\?|$)/.test(w.url()));
  if (orbPage) { await orbPage.type("#orbBubble input", "Chess, running"); await orbPage.press("#orbBubble input", "Enter"); }
  else {
    await orbEval(`(() => { const i = document.querySelector("#orbBubble input"); i.value = "Chess, running"; i.dispatchEvent(new Event("input", { bubbles: true }));
      i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); return true; })()`);
  }
  await sleep(600);
  const said3 = await win.evaluate(() => [...document.querySelectorAll("#chatScroll .msg.user")].map((m) => m.textContent.trim()).pop() || "");
  check("the answer typed in the bubble went to Maud", /Chess, running/.test(said3), said3);
  const seen3 = await win.evaluate(() => window.__seen.slice());
  check("still on the job board after answering", (await win.evaluate(() => document.querySelector(".view.is-active").id)) === "view-jobs", seen3.join(" > "));
  const after = await waitBubble((b) => b.vis, 8000);
  const orbVis = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const v = (w.contentView.children || []).find((c) => /\/orb/.test(c.webContents.getURL())); return v ? JSON.stringify({ vis: v.getVisible ? v.getVisible() : null, b: v.getBounds() }) : "none"; });
  check("after the answer Maud is still there and the bubble says what is next", after.vis, JSON.stringify(after) + " " + orbVis);
  await shot("5-answered");

  // ---- 4. Maud's chat has the upload button ----------------------------------------------------
  await orbEval(`document.querySelector("#orb").click()`);
  await sleep(700);
  const att = await orbEval(`(() => { const a = document.querySelector("#ocAttach"), i = document.querySelector("#ocIn");
    return !!a && a.getClientRects().length > 0 && a.getBoundingClientRect().right <= i.getBoundingClientRect().left + 1 && a.getAttribute("aria-label"); })()`);
  check("Maud's chat has the upload button at the left of the box", /Upload a resume, transcript or certificate/.test(att || ""), String(att));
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
