/* End-to-end test in the REAL Electron app: Tailor & apply keeps the person on the job board while
 * Maud writes the resume (2026-12-07, the owner: "why not stay on the job board where I clicked
 * tailor, till the resume is tailored, and just use the bubble updates on top of her head").
 *
 *   NC_PORT=57143 NC_CDP=9255 node e2e-maud-bg.mjs      (SHOTS=1 SHOT_DIR=... for screenshots)
 *
 * The engine runs on the test model (RESUME_AGENT_FAKE_LLM=1) in a throwaway data folder, on its
 * own engine and CDP ports (never the dev app's 57010 / 9233 or the installed app's 57000 / 9223),
 * with its own Electron profile. It opens a second app window for about a minute.
 * Walks: (1) Jobs, Saved, a job, Tailor & apply: the page stays on Jobs, the job's button and Maud's
 * bubble say the step, then the question with Answer; Answer opens the small chat at it; the answer
 * pressed there builds the resume while the person is still on Jobs; the resume page opens when it is
 * done. (2) A second job: Tailor, answer, then go to the Tracker: when it is done the person is NOT
 * pulled away; the bubble says it is ready with Open, which opens the page. (3) The small chat's upload
 * button reads a file through the same route as the old chat screen.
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
for sid, co, title in (("mock:acme-da", "Acme Corp", "Data Analyst"), ("mock:globex-bi", "Globex", "BI Analyst")):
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
    const r = id ? spawnSync("screencapture", ["-x", "-o", "-l" + id, out]) : { status: 1 };
    if (r.status !== 0 || !fs.existsSync(out)) await win.screenshot({ path: out }).catch(() => {});
  };
  await win.evaluate(() => {
    window.__seen = [];
    const note = () => { const v = document.querySelector(".view.is-active"); if (v && window.__seen[window.__seen.length - 1] !== v.id) window.__seen.push(v.id); };
    setInterval(note, 100); note();
  });
  let orbOn = false;
  for (let i = 0; i < 40 && !orbOn; i++) { orbOn = await win.evaluate(() => !!(window.SJWsBridge.buildInfo().mini)); if (!orbOn) await sleep(500); }
  check("Maud is on", orbOn);

  // ---- 1. stay on the job board ----------------------------------------------------------------
  await win.click('.nav-item[data-nav="jobs"]');
  await win.waitForSelector("#jfSaved", { timeout: 20000 });
  await win.click("#jfSaved");
  const card = win.locator('#view-jobs .feed-row[data-sid="mock:acme-da"]').first();
  await card.waitFor({ timeout: 30000 });
  await card.click();
  await win.waitForSelector('#feedDetail [data-fd-tailor="mock:acme-da"]:visible', { timeout: 20000 });
  await win.evaluate(() => { window.__seen = []; });
  await win.click('#feedDetail [data-fd-tailor="mock:acme-da"]:visible');
  await sleep(250);
  const b0 = await win.evaluate(() => ({ view: document.querySelector(".view.is-active").id,
    btn: document.querySelector('#feedDetail [data-fd-tailor="mock:acme-da"]').textContent.trim() }));
  check("Tailor & apply keeps the job board on screen", b0.view === "view-jobs", JSON.stringify(b0));
  const busy = await waitBubble((b) => b.vis && /reading|matching|writing|job/i.test(b.text), 8000);
  check("Maud's bubble says the step", busy.vis && !busy.btns.length, JSON.stringify(busy));
  await shot("1-writing");
  const asked = await waitBubble((b) => b.vis && b.btns.includes("Answer"), 60000);
  const jobBtn = await win.evaluate(() => document.querySelector('#feedDetail [data-fd-tailor="mock:acme-da"]').textContent.trim());
  check("a question: the bubble shows it with Answer, and the job's own button says it too",
        asked.btns.includes("Answer") && /Answer Maud/.test(jobBtn) && !asked.chat, JSON.stringify({ asked, jobBtn }));
  check("the bubble shows the question itself, not the greeting before it", /\?$/.test(asked.text) && !/^Welcome/.test(asked.text), asked.text);
  check("still on the job board, the chat not opened by itself", (await win.evaluate(() => document.querySelector(".view.is-active").id)) === "view-jobs");
  await shot("2-question");
  await orbEval(`[...document.querySelectorAll("#orbBubble button")].find((b) => b.textContent.trim() === "Answer").click()`);
  let o = {};
  for (let i = 0; i < 20; i++) { await sleep(250); o = JSON.parse((await orbEval(ORB_STATE)) || "{}"); if (o.open) break; }
  check("Answer opens Maud's chat at the question", o.open && (o.btns || []).some((b) => /build it for me/i.test(b)), JSON.stringify(o).slice(0, 300));
  const b1 = await bubble();
  check("the bubble steps aside while the chat is open", !b1.vis, JSON.stringify(b1));
  await shot("3-chat-open");
  // the upload button in Maud's chat: a small text file through the same route
  const att = await orbEval(`(() => { const a = document.querySelector("#ocAttach"), i = document.querySelector("#ocIn");
    return !!a && a.getBoundingClientRect().right <= i.getBoundingClientRect().left + 1 && a.getAttribute("aria-label"); })()`);
  check("Maud's chat has the upload button at the left of the box", /Upload a resume, transcript or certificate/.test(att || ""), String(att));
  await orbEval(`[...document.querySelectorAll("#ocList .oc-btn")].find((b) => /build it for me/i.test(b.textContent)).click()`);
  await sleep(400);
  await orbEval(`document.querySelector("#ocClose").click()`);
  const writing = await waitBubble((b) => b.vis && !b.btns.length, 15000);
  check("closed again, the bubble carries the writing steps", writing.vis, JSON.stringify(writing));
  await win.waitForFunction(() => document.querySelector("#view-resume.is-active")?.dataset.mode === "edit" && document.querySelector("#rwImg")?.naturalWidth > 0, null, { timeout: 150000 });
  await sleep(600);
  const seen1 = await win.evaluate(() => window.__seen.slice());
  check("the resume page opened when the resume was done, straight from the job board",
        seen1.join(",") === "view-jobs,view-resume", seen1.join(" > "));
  const b2 = await bubble();
  check("no bubble over the finished page", !b2.vis, JSON.stringify(b2));
  await shot("4-landed");

  // ---- 2. moved on: the bubble says it is ready, nobody is pulled away ----------------------------
  await win.click("#rwBack");
  await win.waitForSelector("#view-jobs.is-active", { timeout: 10000 });
  const card2 = win.locator('#view-jobs .feed-row[data-sid="mock:globex-bi"]').first();
  await card2.waitFor({ timeout: 30000 });
  await card2.click();
  await win.waitForSelector('#feedDetail [data-fd-tailor="mock:globex-bi"]:visible', { timeout: 20000 });
  await win.click('#feedDetail [data-fd-tailor="mock:globex-bi"]:visible');
  await waitBubble((b) => b.vis && b.btns.includes("Answer"), 60000);
  // the job's own button answers too
  await win.click('#feedDetail [data-fd-tailor="mock:globex-bi"]:visible');
  for (let i = 0; i < 20; i++) { await sleep(250); o = JSON.parse((await orbEval(ORB_STATE)) || "{}"); if (o.open) break; }
  check("the job's button 'Answer Maud's question' opens the chat too", o.open, "");
  await orbEval(`[...document.querySelectorAll("#ocList .oc-btn")].find((b) => /build it for me/i.test(b.textContent)).click()`);
  await sleep(300);
  await orbEval(`document.querySelector("#ocClose").click()`);
  await win.evaluate(() => { window.__seen = []; });
  await win.click('.nav-item[data-nav="tracker"]');
  const ready = await waitBubble((b) => b.vis && /is ready/.test(b.text), 150000);
  await sleep(800);
  const seen2 = await win.evaluate(() => window.__seen.slice());
  check("moved on to the Tracker: not pulled away when it is done", !seen2.includes("view-resume"), seen2.join(" > "));
  check("the bubble says it is ready, with Open and Not now", /Globex/.test(ready.text) && ready.btns.includes("Open") && ready.btns.includes("Not now"), JSON.stringify(ready));
  await shot("5-ready-elsewhere");
  await orbEval(`[...document.querySelectorAll("#orbBubble button")].find((b) => b.textContent.trim() === "Open").click()`);
  await win.waitForFunction(() => document.querySelector("#view-resume.is-active")?.dataset.mode === "edit" && document.querySelector("#rwImg")?.naturalWidth > 0, null, { timeout: 60000 });
  const role = await win.evaluate(() => document.querySelector("#rwCo").textContent.trim());
  check("Open opens that resume's page", /Globex/.test(role), role);
  await shot("6-opened");
  const seenAll = await win.evaluate(() => window.__seen.slice());
  check("the chat screen was never on show", !seen1.concat(seenAll).includes("view-builder"));
} catch (e) {
  check("the run finished", false, String(e && e.stack || e).slice(0, 600));
}
await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (SHOTS) console.log("screenshots in " + SHOT_DIR);
process.exit(failed.length ? 1 : 0);
