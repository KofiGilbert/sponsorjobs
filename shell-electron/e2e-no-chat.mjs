/* End-to-end test: there is no full-page chat (2026-12-07, the owner).
 *
 *   node e2e-no-chat.mjs            (SHOTS=1 SHOT_DIR=... for screenshots)
 *
 * Part 1 drives the app page in a plain browser against the engine on the test model
 * (RESUME_AGENT_FAKE_LLM=1), a throwaway data folder and its own port. A plain browser has no Orb,
 * so the conversation is the chat panel of the resume page (the same chat node the Orb's small
 * chat mirrors). It walks: paste a job on Home, Start tailoring, answer in the chat, the page
 * lands in the editor; New Resume (the paste gate); Continue tailoring; an upload. At every step
 * the old chat screen (#view-builder) is never the page on show.
 * Part 2 (the Orb's small chat carrying a build) is tests/js/test_orb_chat.js.
 */
import { spawn, spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
// playwright from this folder's node_modules, else the main checkout's (worktrees have none)
const { chromium } = await import("playwright").catch(() =>
  import(process.env.PLAYWRIGHT_MJS || "/Users/kofigilbert/sponsorjobs/shell-electron/node_modules/playwright/index.mjs"));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const PY = process.env.TAILOR_PYTHON || "/Users/kofigilbert/code/resume-agent/.venv/bin/python";
const PORT = Number(process.env.NC_PORT || 57140);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(REPO, "docs", "design", "no-chat");
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if ([9233, 57010, 57000, 9223].includes(PORT)) { console.error("that port belongs to the dev app"); process.exit(2); }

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

// ---- 2. the engine, server only ---------------------------------------------------------------
const engineEnv = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
                    RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), TAILOR_SERVER_ONLY: "1", TAILOR_PORT: String(PORT) };
const engine = spawn(PY, ["-c", `
import sys; sys.path.insert(0, ${JSON.stringify(REPO)})
import ui.app as A
A.app.run(host="127.0.0.1", port=${PORT}, debug=False, use_reloader=False)
`], { cwd: REPO, env: engineEnv, stdio: ["ignore", "pipe", "pipe"] });
let engineOut = "";
engine.stdout.on("data", (d) => { engineOut += d.toString(); });
engine.stderr.on("data", (d) => { engineOut += d.toString(); });
let browser = null;
const cleanup = async () => {
  try { if (browser) await browser.close(); } catch {}
  try { engine.kill(); } catch {}
  fs.rmSync(DATA, { recursive: true, force: true });
};
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });

let up = false;
for (let i = 0; i < 60 && !up; i++) {
  up = !!(await fetch(BASE + "/api/health").catch(() => null))?.ok;
  if (!up) await sleep(1000);
}
check("engine up on the test model, server only", up, up ? "" : engineOut.slice(-400));
if (!up) { await cleanup(); process.exit(1); }

const post = (u, b) => fetch(BASE + u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })
  .then((r) => r.json());


const JD = "Acme Corp\nData Analyst\nChicago, IL\n\nAcme Corp is hiring a Data Analyst to build data pipelines and dashboards for the "
  + "finance team. You will own ETL in Airflow, write SQL and Python, build Tableau and Looker dashboards, run A/B testing, and "
  + "report KPIs to stakeholders.\n\nRequirements: SQL, Python, Tableau, Looker, dbt, Snowflake, ETL, Airflow, A/B testing, BigQuery, "
  + "KPIs, data quality, forecasting, stakeholder reporting. Bachelor's degree in Statistics or a related field.";

browser = await chromium.launch();
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(SHOT_DIR, name + ".png") }); } };
const state = (page) => page.evaluate(() => ({
  view: (document.querySelector(".view.is-active") || {}).id || "",
  mode: document.querySelector("#view-resume").dataset.mode,
  panel: document.querySelector("#view-resume").dataset.panel || "",
  line: (document.querySelector("#rwBuildLine")?.textContent || "").trim(),
  role: (document.querySelector("#rwRole")?.textContent || "").trim(),
  co: (document.querySelector("#rwCo")?.textContent || "").trim(),
  docked: !!document.querySelector("#rwRight .chat-panel"),
  gate: !document.querySelector("#jdGate").hidden,
  msgs: document.querySelectorAll("#chatScroll .msg").length,
}));
const untilEdit = (page) => page.waitForFunction(() => document.querySelector("#view-resume.is-active")?.dataset.mode === "edit"
  && document.querySelector("#rwImg")?.naturalWidth > 0, null, { timeout: 120000 });

async function run(tag, w, h, full) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message || e)));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!document.querySelector(".sidebar") && !!window.SJWorkspace && !!window.SJWsBridge, null, { timeout: 60000 });
  // every page that is ever on show, noted for the whole run
  await page.evaluate(() => {
    window.__seen = new Set();
    const note = () => { const v = document.querySelector(".view.is-active"); if (v) window.__seen.add(v.id); };
    new MutationObserver(note).observe(document.querySelector("main"), { attributes: true, subtree: true, attributeFilter: ["class"] });
    setInterval(note, 100); note();
  });

  // ---- 1. Home: paste a job, Start tailoring ------------------------------------------------
  await page.fill("#homePrompt", JD);
  await page.click("#homeGo");
  await page.waitForFunction(() => document.querySelectorAll("#chatScroll .msg.agent:not(.is-working)").length > 0
    && !document.querySelector("#chatScroll .msg.is-working"), null, { timeout: 60000 });
  await sleep(300);
  let s = await state(page);
  check(`[${tag}] Start tailoring opens the resume page in its building state, not a chat screen`, s.view === "view-resume" && s.mode === "build", JSON.stringify(s));
  check(`[${tag}] it names the job, and its one line says a question waits`, s.role === "Data Analyst" && s.co === "Acme Corp" && /question/i.test(s.line), `${s.role} / ${s.co} / ${s.line}`);
  check(`[${tag}] without the Orb the chat is the page's right panel (the same chat, with its box)`, s.docked && s.panel === "chat"
    && await page.isVisible("#composerInput") && await page.isVisible("#chatScroll .msg.agent"));
  const tools = await page.$$eval("#rwRibbon .rw-rt", (els) => els.map((b) => ({ off: b.getAttribute("aria-disabled") === "true", why: b.dataset.why || "" })));
  check(`[${tag}] the tools are grey while it is written, and say why`, tools.length >= 10 && tools.every((t) => t.off && /being written/.test(t.why)), JSON.stringify(tools[0]));
  const geo = await page.evaluate(() => { const b = (q) => document.querySelector(q).getBoundingClientRect();
    return { sheet: b(".rw-sheet").width, composerBottom: b("#composer").bottom, win: innerHeight, over: document.documentElement.scrollWidth - innerWidth }; });
  check(`[${tag}] the sheet and the chat's box fit the window`, geo.sheet > 300 && geo.composerBottom <= geo.win + 1 && geo.over <= 0, JSON.stringify(geo));
  await shot(page, `build-question-${tag}`);

  // ---- 2. answer in the chat: the build's steps show as ONE line, then the page lands --------
  const lines = new Set();
  const watch = setInterval(async () => { try { const l = await page.$eval("#rwBuildLine", (e) => e.textContent.trim()); if (l) lines.add(l); } catch {} }, 150);
  await page.fill("#composerInput", "Nothing new. Everything is in my saved profile. Build it.");
  await page.press("#composerInput", "Enter");
  let busyShot = false;
  for (let i = 0; i < 40 && !busyShot; i++) {
    await sleep(250);
    if (await page.$eval("#rwBuildLine", (e) => e.classList.contains("is-busy")).catch(() => false)) { await shot(page, `build-writing-${tag}`); busyShot = true; }
  }
  await untilEdit(page);
  clearInterval(watch);
  await sleep(600);
  s = await state(page);
  check(`[${tag}] the build's steps showed on the sheet, one line at a time`, [...lines].some((l) => !/question|appear here/i.test(l)), [...lines].join(" | ").slice(0, 200));
  check(`[${tag}] the finished resume lands in the editor, the chat panel closed`, s.view === "view-resume" && s.mode === "edit" && !s.docked && s.panel === "", JSON.stringify(s));
  await shot(page, `landed-${tag}`);
  if (!full) { const seen = await page.evaluate(() => [...window.__seen]); check(`[${tag}] the chat screen was never on show`, !seen.includes("view-builder"), seen.join(", ")); await ctx.close(); return errs; }

  // ---- 3. the editor: an upload from the ... menu, the chat on request ------------------------
  await page.click("#rwMore");
  const more = await page.$eval("#rwMoreMenu", (e) => e.textContent);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 8000 }).catch(() => null), page.click('#rwMoreMenu [data-more="upload"]')]);
  check(`[${tag}] the editor's menu has Upload a file, and it opens the file window`, /Upload a file/.test(more) && !!chooser, more);
  const note = path.join(DATA, "certificate.png");
  fs.writeFileSync(note, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const before = (await state(page)).msgs;
  if (chooser) await chooser.setFiles(note);
  await page.waitForFunction((n) => document.querySelectorAll("#chatScroll .msg").length > n, before, { timeout: 30000 }).catch(() => {});
  await sleep(1500);
  const up = await page.evaluate(() => [...document.querySelectorAll("#chatScroll .msg")].map((m) => m.textContent.trim().slice(0, 80)));
  check(`[${tag}] the file goes to the same chat, which answers`, up.some((t) => /certificate\.png/.test(t)), up.slice(-3).join(" | "));
  await page.click('#rwRibbon [data-act="addline"]');
  await page.click('#rwSecMenu [data-addline="orb"]');
  await sleep(400);
  s = await state(page);
  check(`[${tag}] Write a new line opens the chat beside the page, never a chat screen`, s.view === "view-resume" && s.mode === "edit" && s.docked && s.panel === "chat"
    && await page.evaluate(() => document.activeElement === document.querySelector("#composerInput")), JSON.stringify(s));
  await shot(page, `editor-chat-${tag}`);
  await page.click("#rwRight [data-panel-close]");
  await sleep(200);
  s = await state(page);
  check(`[${tag}] its x closes it, and the chat is kept (not thrown away with the panel)`, !s.docked && s.panel === "" && s.msgs >= before
    && await page.evaluate(() => !!document.querySelector("#view-builder .chat-panel #chatScroll")), JSON.stringify(s));
  await page.click('#rwRibbon [data-act="sections"]');
  await sleep(200);
  check(`[${tag}] another panel after the chat still opens (the chat went home first)`, (await state(page)).panel === "sections"
    && await page.evaluate(() => !!document.querySelector("#view-builder .chat-panel #chatScroll")));
  await page.click("#rwRight [data-panel-close]");

  // ---- 3b. Change template from the editor switches THIS resume and comes back to its page ---
  const tpl0 = await page.evaluate(() => (window.SJWsBridge.state() || {}).template || "");
  await page.click("#rwMore");
  await page.click('#rwMoreMenu [data-more="template"]');
  await page.waitForSelector("#view-templates.is-active [data-use]", { timeout: 20000 });
  const other = await page.$$eval("#view-templates [data-use]", (els, cur) => (els.map((e) => e.dataset.use).find((n) => n && n !== cur)) || "", tpl0);
  await page.click(`#view-templates [data-use="${other}"]`);
  await page.waitForSelector("#tplModalUse", { state: "visible", timeout: 10000 });
  await page.click("#tplModalUse");
  await untilEdit(page).catch(() => {});
  await page.waitForFunction((o) => (window.SJWsBridge.state() || {}).template === o, other, { timeout: 60000 }).catch(() => {});
  await sleep(600);
  s = await state(page);
  const tpl1 = await page.evaluate(() => (window.SJWsBridge.state() || {}).template || "");
  check(`[${tag}] Change template switches this resume and returns to its page (no new resume, no paste gate)`,
        s.view === "view-resume" && s.mode === "edit" && !s.gate && tpl1 === other && tpl1 !== tpl0 && s.role === "Data Analyst", JSON.stringify({ tpl0, tpl1, other, s }));

  // ---- 4. Back, then New Resume: the template, then the paste gate over the page -------------
  await page.click("#rwBack");
  await page.waitForFunction(() => document.querySelector("#view-dashboard").classList.contains("is-active"), null, { timeout: 10000 }).catch(() => {});
  check(`[${tag}] Back returns Home`, (await state(page)).view === "view-dashboard");
  await page.click("#newCvBtn");
  await page.waitForSelector("#view-templates.is-active [data-use]", { timeout: 20000 }).catch(async () => {
    console.log("DEBUG templates", JSON.stringify(await page.evaluate(() => ({ v: (document.querySelector(".view.is-active") || {}).id,
      n: document.querySelectorAll("#view-templates [data-use]").length, html: document.querySelector("#view-templates").innerText.slice(0, 300) })))); });
  await page.click("#view-templates [data-use]");
  await page.waitForSelector("#tplModalUse", { state: "visible", timeout: 10000 });
  await page.click("#tplModalUse");
  await page.waitForFunction(() => !document.querySelector("#jdGate").hidden, null, { timeout: 15000 }).catch(() => {});
  await sleep(400);
  s = await state(page);
  const gateBox = await page.evaluate(() => { const g = document.querySelector("#jdGate"), r = g.getBoundingClientRect(), v = document.querySelector("#view-resume").getBoundingClientRect();
    return { in: g.closest(".view")?.id, covers: Math.abs(r.width - v.width) < 2 && Math.abs(r.height - v.height) < 2, card: document.querySelector("#jdGate .jd-card").getBoundingClientRect().width }; });
  check(`[${tag}] New Resume asks for the job over the resume page (the paste gate moved with it)`, s.view === "view-resume" && s.gate && gateBox.in === "view-resume" && gateBox.covers && gateBox.card > 300, JSON.stringify({ s, gateBox }));
  await shot(page, `paste-gate-${tag}`);
  const JD2 = JD.replace("Acme Corp", "Globex").replace("Acme Corp", "Globex").replace("Data Analyst", "Reporting Analyst").replace("Data Analyst", "Reporting Analyst");
  await page.fill("#jdInput", JD2);
  await page.click("#jdStart");
  await page.waitForFunction(() => document.querySelector("#jdGate").hidden && document.querySelectorAll("#chatScroll .msg.agent:not(.is-working)").length > 0
    && !document.querySelector("#chatScroll .msg.is-working"), null, { timeout: 60000 });
  await sleep(300);
  s = await state(page);
  check(`[${tag}] the pasted job starts in the building state, with its question in the chat`, s.view === "view-resume" && s.mode === "build" && !s.gate && s.docked && /Globex/.test(s.co + s.role), JSON.stringify(s));

  // ---- 5. leave it unfinished; Home's Continue tailoring brings its building page back --------
  await page.click("[data-nav=dashboard]");
  await page.waitForFunction(() => { const b = document.querySelector("#homeContinue"); return b && !b.hidden; }, null, { timeout: 20000 }).catch(() => {});
  await page.click("#homeContinue");
  await page.waitForSelector("#homeContinueList [data-hc-sid]", { state: "visible", timeout: 10000 });
  const rows = await page.$$eval("#homeContinueList [data-hc-sid]", (els) => els.map((e) => e.textContent.trim().slice(0, 60)));
  await page.click("#homeContinueList [data-hc-sid]");
  await page.waitForFunction(() => document.querySelector("#view-resume").classList.contains("is-active")
    && document.querySelectorAll("#chatScroll .msg").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  s = await state(page);
  check(`[${tag}] Continue tailoring reopens the unfinished one on its building page, its chat restored`, s.view === "view-resume" && s.mode === "build" && s.docked && s.msgs > 0, JSON.stringify({ rows, s }));
  await shot(page, `continue-${tag}`);
  // an upload while building: the chat's own upload button, in the page's panel
  const [ch2] = await Promise.all([page.waitForEvent("filechooser", { timeout: 8000 }).catch(() => null), page.click("#uploadBtn")]);
  const n2 = (await state(page)).msgs;
  if (ch2) await ch2.setFiles(note);
  await page.waitForFunction((n) => document.querySelectorAll("#chatScroll .msg").length > n, n2, { timeout: 30000 }).catch(() => {});
  check(`[${tag}] an upload while building goes through the chat's own button`, !!ch2 && (await state(page)).msgs > n2);
  await sleep(2500);

  // ---- 6. a line typed on Home that is not a job: the assistant, still no chat screen --------
  await page.click("[data-nav=dashboard]");
  await page.waitForSelector("#view-dashboard.is-active", { timeout: 10000 });
  await page.fill("#homePrompt", "what is waiting on me?");
  await page.click("#homeGo");
  await sleep(2500);
  s = await state(page);
  check(`[${tag}] the assistant opens as the page's chat panel too`, s.view === "view-resume" && s.mode === "build" && s.docked && s.role === "Assistant", JSON.stringify(s));
  await shot(page, `assistant-${tag}`);

  const seen = await page.evaluate(() => [...window.__seen]);
  check(`[${tag}] the chat screen was never on show, at any step`, !seen.includes("view-builder") && seen.includes("view-resume"), seen.join(", "));
  await ctx.close();
  return errs;
}

let errs = [];
try {
  errs = errs.concat(await run("1440", 1440, 806, true));
  errs = errs.concat(await run("1893", 1893, 1183, false));
  check("no page errors", errs.length === 0, errs.slice(0, 3).join(" | "));
} catch (e) {
  check("the run finished", false, String(e && e.stack || e).slice(0, 500));
}
await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (SHOTS) console.log("screenshots in " + SHOT_DIR);
process.exit(failed.length ? 1 : 0);
