/* End-to-end test in the REAL Electron app: a resume build runs with no full-page chat, and the
 * conversation is the Orb's small chat (2026-12-07, the owner).
 *
 *   NC_PORT=57142 NC_CDP=9254 node e2e-no-chat-orb.mjs      (SHOTS=1 SHOT_DIR=... for screenshots)
 *
 * The engine runs on the test model (RESUME_AGENT_FAKE_LLM=1) in a throwaway data folder, on its
 * own engine and CDP ports (never the dev app's 57010 / 9233 or the installed app's 57000 / 9223),
 * with its own Electron profile. It opens a second app window for about a minute.
 * Walks: paste a job on Home, Start tailoring; the resume page shows its building state with no
 * chat panel; the Orb's small chat is open with the question and its button; the button pressed
 * IN the small chat builds the resume; the page lands in the editor. #view-builder is never shown.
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
const PORT = Number(process.env.NC_PORT || 57142);
const CDP = Number(process.env.NC_CDP || 9254);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(REPO, "docs", "design", "no-chat");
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
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-nochat-"));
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
ConversationMemory(str(Path(${JSON.stringify(DATA)}) / "resume_agent.db")).save("default", prof, {"identity": prof["identity"]}, [])
print("ok")
`], { encoding: "utf8" });
if (seed.status !== 0) { console.error(seed.stderr); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(1); }
check("seeded a throwaway profile", /ok/.test(seed.stdout));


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
    full: document.querySelectorAll("#ocFull, #ocLineFull").length, size: (document.querySelector("#ocBig") || {}).textContent || "" }); })()`;
const orbState = async (shotName) => JSON.parse((await orbEval(ORB_STATE, shotName)) || "{}");

try {
  const win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  await win.waitForFunction(() => !!document.querySelector(".sidebar") && !!window.SJWorkspace, null, { timeout: 90000 });
  check("the app window opens", true, await win.title());
  const shot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOT_DIR, { recursive: true }); await win.screenshot({ path: path.join(SHOT_DIR, name + ".png") }).catch(() => {}); } };
  await win.evaluate(() => {
    window.__seen = new Set();
    const note = () => { const v = document.querySelector(".view.is-active"); if (v) window.__seen.add(v.id); };
    setInterval(note, 100); note();
  });
  // the Orb is on (its page is up and the app says the small chat is there)
  let orbOn = false;
  for (let i = 0; i < 40 && !orbOn; i++) { orbOn = await win.evaluate(() => !!(window.SJWsBridge.buildInfo().mini)); if (!orbOn) await sleep(500); }
  check("the Orb is on, so the small chat is the conversation", orbOn);

  await win.fill("#homePrompt", JD);
  await win.click("#homeGo");
  await win.waitForFunction(() => document.querySelectorAll("#chatScroll .msg.agent:not(.is-working)").length > 0
    && !document.querySelector("#chatScroll .msg.is-working"), null, { timeout: 60000 });
  await sleep(900);
  const s1 = await win.evaluate(() => ({ view: (document.querySelector(".view.is-active") || {}).id, mode: document.querySelector("#view-resume").dataset.mode,
    panel: document.querySelector("#view-resume").dataset.panel || "", right: !document.querySelector("#rwRight").hidden,
    line: document.querySelector("#rwBuildLine").textContent.trim(), upload: !document.querySelector("#rwBuildUpload").hidden,
    answer: !document.querySelector("#rwBuildAnswer").hidden, chatShown: !!document.querySelector("#chatScroll")?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) }));
  check("Start tailoring shows the resume page building, with NO chat column or panel on the page",
        s1.view === "view-resume" && s1.mode === "build" && !s1.right && s1.panel === "" && !s1.chatShown, JSON.stringify(s1));
  check("the sheet has one line and Upload a file", /question/i.test(s1.line) && s1.upload, s1.line);
  await shot("orb-build-page");
  let o1 = {}, waited = 0;
  for (; waited < 40; waited++) { o1 = await orbState(); if ((o1.btns || []).length) break; await sleep(250); }
  console.log("     (the question reached the small chat after " + waited * 250 + "ms)");
  o1 = await orbState("orb-chat-question");
  check("the Orb's small chat opened for the start, with the question and its button", o1.open && o1.msgs.some((m) => /Welcome back|tailor/i.test(m))
        && o1.btns.some((b) => /build it for me/i.test(b)), JSON.stringify(o1).slice(0, 400));
  check("it has no Open full chat, and a Bigger button", o1.full === 0 && o1.size === "Bigger", JSON.stringify({ full: o1.full, size: o1.size }));
  await orbEval(`document.querySelector("#ocBig").click()`);
  await sleep(500);
  const o2 = await orbState("orb-chat-bigger");
  console.log("     bigger: " + JSON.stringify({ big: o2.big, w: o2.w, size: o2.size }) + " " + await orbEval(`JSON.stringify({ cls: document.querySelector("#orbChat").className, vw: innerWidth, cssw: getComputedStyle(document.querySelector("#orbChat")).width, maxw: getComputedStyle(document.querySelector("#orbChat")).maxWidth })`));
  check("Bigger makes it a wider panel beside the page", o2.big && o2.w > o1.w + 80 && o2.size === "Smaller", `${o1.w} -> ${o2.w}`);
  // closed, the page offers Answer (a question waits); it opens the small chat again
  await orbEval(`document.querySelector("#ocClose").click()`);
  await sleep(600);
  const ans = await win.evaluate(() => !document.querySelector("#rwBuildAnswer").hidden);
  await shot("orb-answer-button");
  if (ans) await win.click("#rwBuildAnswer");
  await sleep(700);
  const o3 = await orbState();
  check("with the small chat closed the sheet offers Answer, which opens it again", ans && o3.open, JSON.stringify({ ans, open: o3.open }));
  // the answer, pressed IN the small chat
  await orbEval(`[...document.querySelectorAll("#ocList .oc-btn")].find((b) => /build it for me/i.test(b.textContent)).click()`);
  let busyLine = "";
  for (let i = 0; i < 30 && !busyLine; i++) { await sleep(200); busyLine = await win.evaluate(() => { const l = document.querySelector("#rwBuildLine"); return l.classList.contains("is-busy") ? l.textContent.trim() : ""; }); }
  if (busyLine) { await shot("orb-build-writing"); await orbState("orb-chat-writing"); }
  await win.waitForFunction(() => document.querySelector("#view-resume.is-active")?.dataset.mode === "edit" && document.querySelector("#rwImg")?.naturalWidth > 0, null, { timeout: 120000 });
  await sleep(800);
  check("the button pressed in the small chat built the resume; its steps showed on the sheet", !!busyLine, busyLine);
  const s2 = await win.evaluate(() => ({ view: (document.querySelector(".view.is-active") || {}).id, mode: document.querySelector("#view-resume").dataset.mode,
    back: document.querySelector("#rwBack").textContent.trim(), seen: [...window.__seen] }));
  check("the page lands in the editor", s2.view === "view-resume" && s2.mode === "edit" && s2.back === "Back", JSON.stringify(s2));
  check("the chat screen was never on show", !s2.seen.includes("view-builder"), s2.seen.join(", "));
  await shot("orb-landed");
} catch (e) {
  check("the run finished", false, String(e && e.stack || e).slice(0, 500));
}
await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (SHOTS) console.log("screenshots in " + SHOT_DIR);
process.exit(failed.length ? 1 : 0);
