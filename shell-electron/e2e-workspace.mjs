/* End-to-end test of the resume workspace (direction A, "Toolbar on top", approved 2026-12-07):
 * one editing screen with the tools row always in view, the page as the real compiled PDF, one
 * panel on the right, and the guardrails that stop an edit from breaking the page as it happens.
 *
 *   node e2e-workspace.mjs            assert only
 *   SHOTS=1 node e2e-workspace.mjs    also write the design screenshots to docs/design/workspace/
 *
 * Headless Chromium against the engine in server-only mode (TAILOR_SERVER_ONLY=1, no window),
 * on the test model, in a throwaway data folder, on its own port (57120; never the dev app's).
 * Every answer comes from the real live-fit engine (tailoring/livefit.py): the page map, TeX's
 * own "does it fit", the Apply check, the page picture. Only three cases the real page cannot
 * produce on demand are set up in the browser (Playwright page.route), each named in its check:
 * an engine problem on Apply, the engine's "pdf" checker mode (where the save is the gate), and an
 * older engine with no layout route.
 *
 * Runs the whole flow at Kofi's window (1893x1183) at 100% and at his 76% zoom, light, and the
 * main screens dark, and measures the layout over the DOM each time: no sideways scroll, the
 * panel inside the window, the page picture fully visible across.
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
const PORT = Number(process.env.WS_PORT || 57120);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(REPO, "docs", "design", "workspace");
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if ([9233, 57010, 57000, 9223].includes(PORT)) { console.error("that port belongs to the dev app"); process.exit(2); }

// ---- 1. a throwaway data folder with a saved profile ------------------------------------------
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-workspace-"));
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

// ---- 3. one tailored resume, built the way the chat builds it ---------------------------------
const JD = "Acme Corp\nData Analyst\nChicago, IL\n\nAcme Corp is hiring a Data Analyst to build data pipelines and dashboards for the "
  + "finance team. You will own ETL in Airflow, write SQL and Python, build Tableau and Looker dashboards, run A/B testing, and "
  + "report KPIs to stakeholders.\n\nRequirements: SQL, Python, Tableau, Looker, dbt, Snowflake, ETL, Airflow, A/B testing, BigQuery, "
  + "KPIs, data quality, forecasting, stakeholder reporting. Bachelor's degree in Statistics or a related field.";
await post("/api/session/start", { jd: JD });
const built = await post("/api/session/answer", { text: "Nothing new. Everything is in my saved profile. Build it." });
const BUILT = built.state || built;
check("a one-page resume was built", !!BUILT.pdf, `role "${BUILT.role || ""}", company "${BUILT.company || ""}"`);
const layout0 = await fetch(BASE + "/api/session/layout").then((r) => r.json());
check("the layout names the page's lines", (layout0.bullets || []).length > 5, `${(layout0.bullets || []).length} lines`);

// a line with room left, and the line the paste goes into
const STANBIC = layout0.bullets.filter((b) => /stanbic/i.test(b.org));
const PASTE_REF = (STANBIC[3] || STANBIC[0]).ref;
// the fullest line (least room on its last line) is where typing runs out first
const TYPE_REF = STANBIC.filter((b) => b.ref !== PASTE_REF && b !== STANBIC[2])
  .sort((a, b) => (a.room_pt || 0) - (b.room_pt || 0))[0].ref;
const LONG = "Automated the weekly loan-book reconciliation in Python and SQL, saving the analyst team about 10 hours every week "
  + "and cutting month-end posting errors by 40 percent across every branch.";
// a pasted paragraph from an old resume: far more than one line may hold
const PASTE = "Automated the weekly loan-book reconciliation in Python and SQL, replacing a manual Excel process that took "
  + "two analysts most of every Monday, saving the team about 10 hours a week and cutting month-end posting errors by 40 "
  + "percent across all twelve branches, which the internal audit team later adopted as the standard control for the region.";

// ---- 4. the browser -------------------------------------------------------------------------
browser = await chromium.launch({ headless: true });
if (SHOTS) fs.mkdirSync(SHOT_DIR, { recursive: true });

async function openApp({ width, height, scale, theme }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  await ctx.addInitScript((th) => {
    try { localStorage.setItem("tailor-theme", th); } catch {}
    // the desktop shell's bridge, so Apply shows as it does in the app (nothing is ever sent)
    const noop = () => Promise.resolve(null);
    window.tailorShell = new Proxy({ assistApply: noop, platform: "darwin" }, {
      get: (t, k) => (k in t ? t[k] : (typeof k === "string" && /^on[A-Z]/.test(k) ? () => () => {} : noop)) });
  }, theme);
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(BASE + "/");
  await page.waitForFunction(() => window.SJWsBridge && window.SJWorkspace, null, { timeout: 15000 });
  return { ctx, page, errs };
}

// The chat's own hand-off: a finished build arrives in applyState, as it does after "Build it".
async function land(page) {
  await page.evaluate(async (st) => {
    await window.SJWorkspace.detect();
    window.SJWsBridge.showBuild({ fresh: true });
    window.SJWsBridge.applyState(st);
  }, BUILT);
  await page.waitForFunction(() => document.querySelector("#view-resume.is-active #rwImg")?.naturalWidth > 0, null, { timeout: 20000 });
  await sleep(400);
}

async function measure(page) {
  return page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect();
    const se = document.scrollingElement;
    const vw = window.innerWidth;
    const img = r("#rwImg"), stage = r("#rwStage"), left = r("#rwRibbon"), right = r("#rwRight");
    const shown = (x) => x && x.width > 0;
    return {
      sideways: se.scrollWidth - se.clientWidth,
      leftIn: !shown(left) || (left.left >= 0 && left.right <= vw + 0.5),
      rightIn: !shown(right) || (right.left >= 0 && right.right <= vw + 0.5),
      imgIn: !!img && img.left >= stage.left - 0.5 && img.right <= stage.right + 0.5 && img.right <= vw,
      imgW: img ? Math.round(img.width) : 0, stageW: stage ? Math.round(stage.width) : 0,
      stageScroll: (() => { const s = document.querySelector("#rwStage"); return s ? s.scrollWidth - s.clientWidth : 0; })(),
    };
  });
}

async function shot(page, name, { keepMouse = false } = {}) {
  if (!SHOTS) return;
  if (!keepMouse) await page.mouse.move(2, 2);
  await page.screenshot({ path: path.join(SHOT_DIR, name + ".png") });
}

const text = (page, sel) => page.$eval(sel, (e) => (e.hidden ? "" : e.textContent.replace(/\s+/g, " ").trim())).catch(() => "");

async function run(view) {
  const tag = view.tag;
  const full = view.full;
  const { ctx, page, errs } = await openApp(view);
  await land(page);

  // One screen: the tools are there from the first second
  const mode = await page.$eval("#view-resume", (e) => e.dataset.mode);
  const row = await page.evaluate(() => [...document.querySelectorAll("#rwRibbon .rw-rt, #rwRibbon .rw-rmatch")].map((b) => ({
    t: b.textContent.replace(/\s+/g, " ").trim(), act: b.dataset.act, off: b.getAttribute("aria-disabled") === "true", why: b.dataset.why || "",
    w: b.getBoundingClientRect().width })));
  const words = row.map((b) => b.t).join(" | ");
  const cutOff = await page.$eval("#rwRibbon", (e) => e.scrollWidth - e.clientWidth);
  check(`[${tag}] a finished build lands on the editor, its tools in view, none cut off`, mode === "edit" && row.length >= 10 && row.every((b) => b.w > 0) && cutOff <= 0, `${words} (cut off ${cutOff}px)`);
  let m = await measure(page);
  check(`[${tag}] nothing clipped, no sideways scroll, the panel closed`, m.sideways <= 0 && m.leftIn && m.rightIn && m.imgIn && m.stageScroll <= 0
        && await page.$eval("#rwRight", (e) => e.hidden), JSON.stringify(m));
  await shot(page, `a-first-${tag}`);
  if (!full) { await ctx.close(); return errs; }
  check(`[${tag}] every tool is a word`, /Undo \| Redo \| Edit text \| Rewrite \| Shorten \| Move up \| Move down \| Hide \| Add line \| Jobs and projects \| Job words ?\d+ of \d+/.test(words), words);
  const lineTools = row.filter((b) => ["edit", "rewrite", "shorten", "up", "down", "hide"].includes(b.act));
  check(`[${tag}] the line tools are grey until a line is clicked, and say so`, lineTools.length === 6 && lineTools.every((b) => b.off && /Click a line first\./.test(b.why)));
  const bar = await page.evaluate(() => ({
    back: document.querySelector("#rwBack")?.textContent.trim(),
    dl: document.querySelector("#rwDownload")?.textContent.trim(),
    primary: [...document.querySelectorAll("#view-resume .btn-primary, #view-resume .is-primary")].filter((b) => b.offsetWidth).length,
    apply: !!document.querySelector("#rwApply")?.offsetWidth,
  }));
  check(`[${tag}] top bar: a back link, Download PDF, and Apply as the one primary`, bar.back === "Back" && bar.dl === "Download PDF" && bar.apply && bar.primary === 1, JSON.stringify(bar));
  await page.hover('#rwRibbon [data-act="rewrite"]');
  await sleep(200);
  check(`[${tag}] a grey tool explains itself on hover`, /Click a line first\./.test(await text(page, "#rwTip")));
  await page.mouse.move(2, 2);

  // Click a line: the cursor is in it and its tools wake up
  await page.click(`#rwBoxes .rw-line[data-ref="${TYPE_REF}"]`);
  await page.waitForFunction(() => !document.querySelector("#rwEditor").hidden);
  const sel = await page.evaluate((ref) => ({
    page: document.querySelector(`#rwBoxes .rw-line[data-ref="${ref}"]`)?.classList.contains("is-sel"),
    typing: document.activeElement === document.querySelector("#rwEditor"),
    on: ["edit", "rewrite", "shorten", "hide"].every((a) => document.querySelector(`#rwRibbon [data-act="${a}"]`).getAttribute("aria-disabled") !== "true"),
  }), TYPE_REF);
  check(`[${tag}] a click on a line puts the cursor in it and wakes its tools`, sel.page && sel.typing && sel.on, JSON.stringify(sel));
  await shot(page, `a-line-${tag}`);
  await page.keyboard.press("Escape");

  // Names, titles, places and dates are edited on the page too (no second editor)
  const flds = (await fetch(BASE + "/api/session/layout").then((r) => r.json())).fields || [];
  const has = (re) => flds.some((f) => re.test(f.ref) && f.lines.length);
  check(`[${tag}] the page map places the name, an employer, a title, a place and a date`,
        has(/^f:id-name$/) && has(/^f:ent-\d+-org$/) && has(/^f:ent-\d+-r0-title$/) && has(/^f:ent-\d+-location$/) && has(/^d:exp-/), `${flds.length} fields`);
  const TITLE = flds.find((f) => /^f:ent-\d+-r0-title$/.test(f.ref) && f.text === "Senior Data Analyst");
  await page.click(`#rwBoxes .rw-line[data-ref="${TITLE.ref}"]`);
  await page.waitForFunction(() => !document.querySelector("#rwEditor").hidden);
  const onField = await page.evaluate(() => ({
    text: document.querySelector("#rwEditor").textContent,
    edit: document.querySelector('#rwRibbon [data-act="edit"]').getAttribute("aria-disabled") !== "true",
    why: document.querySelector('#rwRibbon [data-act="rewrite"]').dataset.why || "" }));
  check(`[${tag}] a click on a title opens it for typing; the bullet tools say why they are grey`,
        onField.text === "Senior Data Analyst" && onField.edit && /bullet lines/.test(onField.why), JSON.stringify(onField));
  await page.keyboard.press("Meta+A");
  await page.keyboard.type("Lead Data Analyst");
  await shot(page, `a-field-${tag}`);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.SJWorkspace._state().undo === 1, null, { timeout: 40000 }).catch(() => {});
  const titleNow = ((await fetch(BASE + "/api/session/layout").then((r) => r.json())).fields || []).find((f) => f.ref === TITLE.ref);
  check(`[${tag}] Enter saves the title onto the page`, titleNow && titleNow.text === "Lead Data Analyst", titleNow ? titleNow.text : "gone");
  const DATE = flds.find((f) => /^d:exp-/.test(f.ref));
  await page.click(`#rwBoxes .rw-line[data-ref="${DATE.ref}"]`);
  await page.waitForFunction(() => !document.querySelector("#rwEditor").hidden);
  await page.keyboard.press("Meta+A");
  await page.keyboard.type("Feb 2022 - Present");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.SJWorkspace._state().undo === 2, null, { timeout: 40000 }).catch(() => {});
  const dateNow = ((await fetch(BASE + "/api/session/layout").then((r) => r.json())).fields || []).find((f) => f.ref === DATE.ref);
  check(`[${tag}] a date is typed over on the page the same way`, dateNow && /Feb 2022/.test(dateNow.text), `${DATE.text} -> ${dateNow ? dateNow.text : "gone"}`);
  // a step leaves Undo at once and lands on Redo when its save is done: wait for the landing
  await page.click('#rwRibbon [data-act="undo"]');
  await page.waitForFunction(() => window.SJWorkspace._state().redo === 1, null, { timeout: 40000 }).catch(() => {});
  await page.click('#rwRibbon [data-act="undo"]');
  await page.waitForFunction(() => window.SJWorkspace._state().redo === 2, null, { timeout: 40000 }).catch(() => {});
  const back2 = (await fetch(BASE + "/api/session/layout").then((r) => r.json())).fields || [];
  check(`[${tag}] Undo puts the date and the title back`, back2.find((f) => f.ref === TITLE.ref)?.text === "Senior Data Analyst" && back2.find((f) => f.ref === DATE.ref)?.text === DATE.text);
  await page.keyboard.press("Escape");

  // Back goes to the page the person came from, never to a full-page chat
  await page.click("#rwBack");
  await sleep(500);
  const afterBack = await page.evaluate(() => (document.querySelector(".view.is-active") || {}).id || "");
  check(`[${tag}] Back leaves for the app's own pages, never the chat screen`, afterBack !== "view-builder" && afterBack !== "view-resume" && afterBack !== "", afterBack);
  await page.evaluate(() => window.SJWorkspace.open());
  await page.waitForFunction(() => document.querySelector("#view-resume").classList.contains("is-active"), null, { timeout: 15000 }).catch(() => {});
  await sleep(400);

  // Change template opens the picker, and its Back returns to this page (not the chat)
  await page.click("#rwMore");
  const more = await text(page, "#rwMoreMenu");
  await page.click('#rwMoreMenu [data-more="template"]');
  await page.waitForFunction(() => document.querySelector("#view-templates")?.classList.contains("is-active"), null, { timeout: 10000 }).catch(() => {});
  const inPicker = await page.$eval("#view-templates", (e) => e.classList.contains("is-active"));
  await page.click("#tplBack");
  await page.waitForFunction(() => document.querySelector("#view-resume").classList.contains("is-active"), null, { timeout: 15000 }).catch(() => {});
  check(`[${tag}] the menu has no second editor, and the template picker's Back returns to the page`,
        !/Names/.test(more) && inPicker && await page.$eval("#view-resume", (e) => e.classList.contains("is-active")), `${more} picker=${inPicker}`);
  await page.evaluate(() => { document.querySelector("#rwStage").scrollTop = 0; });

  // Rewrite: a draft in the line, with Use this, Try again, Keep mine
  await page.click(`#rwBoxes .rw-line[data-ref="${STANBIC[2].ref}"]`);
  await page.click('#rwRibbon [data-act="rewrite"]');
  await page.waitForFunction(() => /Use this/.test(document.querySelector("#rwTools").textContent), null, { timeout: 30000 }).catch(() => {});
  const draft = await text(page, "#rwTools");
  check(`[${tag}] Rewrite shows a draft with Use this, Try again, Keep mine`, /Use this.*Try again.*Keep mine.*Before:/.test(draft), draft.slice(0, 120));
  await shot(page, `a-rewrite-${tag}`);
  await page.click('#rwTools [data-act="drop"]');
  await sleep(300);
  const keptMine = (await fetch(BASE + "/api/session/layout").then((r) => r.json())).bullets.find((b) => b.ref === STANBIC[2].ref).text;
  check(`[${tag}] Keep mine leaves the line as it was`, keptMine === STANBIC[2].text);

  // Move and Hide are steps: Undo takes each one back
  const order = async () => (await fetch(BASE + "/api/session/layout").then((r) => r.json())).bullets.filter((b) => /stanbic/i.test(b.org)).map((b) => b.text);
  const order0 = await order();
  await page.click(`#rwBoxes .rw-line[data-ref="${STANBIC[1].ref}"]`);
  await page.click('#rwRibbon [data-act="down"]');
  await page.waitForFunction(() => window.SJWorkspace._state().undo === 1, null, { timeout: 30000 }).catch(() => {});
  const order1 = await order();
  check(`[${tag}] Move down moves the line`, order1[2] === order0[1] && order1[1] === order0[2], order1.map((t) => t.slice(0, 18)).join(" / "));
  await page.click('#rwRibbon [data-act="hide"]');
  await page.waitForFunction(() => window.SJWorkspace._state().undo === 2, null, { timeout: 30000 }).catch(() => {});
  const order2 = await order();
  const hidNote = await text(page, "#rwPop");
  check(`[${tag}] Hide takes the line off and says where it went`, order2.length === order0.length - 1 && /Line hidden\. It is in Jobs and projects\./.test(hidNote), hidNote);
  await page.click('#rwRibbon [data-act="undo"]');
  await page.waitForFunction(() => window.SJWorkspace._state().undo === 1 && window.SJWorkspace._state().redo === 1, null, { timeout: 30000 }).catch(() => {});
  await page.click('#rwRibbon [data-act="undo"]');
  await page.waitForFunction(() => window.SJWorkspace._state().undo === 0 && window.SJWorkspace._state().redo === 2, null, { timeout: 30000 }).catch(() => {});
  const order3 = await order();
  check(`[${tag}] Undo, twice, puts the page back as it was`, JSON.stringify(order3) === JSON.stringify(order0), order3.map((t) => t.slice(0, 18)).join(" / "));
  await page.keyboard.press("Escape");

  // The panel: Job words, Jobs and projects, Versions, one at a time
  await page.click('#rwRibbon [data-act="match"]');
  await sleep(300);
  const jw = await text(page, "#rwRight");
  check(`[${tag}] Job words: the count, the missing words, the ones on the page`, /^Job words ?\d+ of \d+ ?of the job's words are on your resume.*Missing.*On your resume/.test(jw), jw.slice(0, 110));
  m = await measure(page);
  check(`[${tag}] with the panel open: nothing clipped`, m.sideways <= 0 && m.rightIn && m.imgIn && m.stageScroll <= 0, JSON.stringify(m));
  await shot(page, `a-job-words-${tag}`);
  await page.click('#rwRibbon [data-act="sections"]');
  await sleep(300);
  const jp = await text(page, "#rwRight");
  check(`[${tag}] Jobs and projects lists the roles with their switches`, /^Jobs and projects/.test(jp) && /Stanbic Bank/.test(jp) && /Hubtel/.test(jp)
        && (await page.$$("#rwRight .rw-sw")).length >= 3 && /Not on this resume/.test(jp), jp.slice(0, 90));
  await shot(page, `a-jobs-projects-${tag}`);
  await page.click("#rwVersions");
  await page.waitForFunction(() => document.querySelectorAll("#rwRight .rw-vr").length > 0, null, { timeout: 15000 }).catch(() => {});
  const vs = await text(page, "#rwRight");
  check(`[${tag}] Versions opens in the same panel`, /^Versions/.test(vs) && (await page.$$("#rwRight .rw-ph")).length === 1, vs.slice(0, 90));
  await shot(page, `a-versions-${tag}`);
  await page.click("#rwRight [data-panel-close]");
  check(`[${tag}] the panel closes`, await page.$eval("#rwRight", (e) => e.hidden));

  // Zoom: minus and plus step, the percent fits the whole page
  const z0 = await page.$eval("#rwZoomPct", (e) => e.textContent);
  await page.click("#rwZoomIn");
  const z1 = await page.$eval("#rwZoomPct", (e) => e.textContent);
  await page.click("#rwZoomPct");
  await sleep(300);
  const fit = await page.evaluate(() => { const i = document.querySelector("#rwImg").getBoundingClientRect(), s = document.querySelector("#rwStage").getBoundingClientRect();
    return { z: document.querySelector("#rwZoomPct").textContent, whole: i.top >= s.top - 1 && i.bottom <= s.bottom + 1 }; });
  check(`[${tag}] zoom steps up, and the percent fits the whole page`, parseInt(z1) > parseInt(z0) && fit.whole, `${z0} -> ${z1} -> ${fit.z}`);
  await page.evaluate(() => { document.querySelector("#rwStage").scrollTop = 0; });

  // Line full (frame 9): really type past the end
  await page.click(`#rwBoxes .rw-line[data-ref="${TYPE_REF}"]`);
  await page.waitForFunction(() => !document.querySelector("#rwEditor").hidden);
  const before = await page.$eval("#rwEditor", (e) => e.textContent);
  await page.keyboard.press("End");
  await page.keyboard.press("Meta+ArrowDown");
  // a real sentence, longer than the line may grow (the engine's max_lines): the real /fit stops it
  const typed = " and briefed the credit committee each month on the portfolio trends behind every change,"
    + " with a short written note for the board on what to watch next quarter";
  await page.keyboard.type(typed, { delay: 4 });
  // every key is checked; wait for the last answer (the note) rather than a fixed time
  await page.waitForFunction(() => !document.querySelector("#rwPop").hidden, null, { timeout: 30000 }).catch(() => {});
  await sleep(600);
  const after = await page.$eval("#rwEditor", (e) => e.textContent);
  const pop = await text(page, "#rwPop");
  check(`[${tag}] typing past the line's space is undone`, after.length < (before + typed).length && after.startsWith(before.trimEnd().slice(0, 30)),
        `${after.length - before.length} of ${typed.length} typed characters kept`);
  check(`[${tag}] and says why, politely`, /Line full\. Shorten something to add more\./.test(pop), pop);
  const fitNow = await post("/api/session/fit", { ref: TYPE_REF, text: after });
  check(`[${tag}] what is left still fits`, fitNow.fits, JSON.stringify(fitNow));
  await shot(page, `a-line-full-${tag}`);
  await page.keyboard.press("Escape");
  await sleep(300);

  // Paste over (frame 10): never cut, the extra words marked
  await page.click(`#rwBoxes .rw-line[data-ref="${PASTE_REF}"]`);
  await page.waitForFunction(() => !document.querySelector("#rwEditor").hidden);
  await page.keyboard.press("Meta+A");
  await page.evaluate((t) => navigator.clipboard.writeText(t), PASTE);
  await page.keyboard.press("Meta+V");
  await sleep(900);
  const pasted = await page.$eval("#rwEditor", (e) => e.textContent);
  const marked = await page.$eval("#rwEditor", (e) => e.querySelector("mark")?.textContent || "");
  const fix = await text(page, "#rwFix");
  check(`[${tag}] a long paste is kept whole`, pasted.trim() === PASTE, `${pasted.length} of ${PASTE.length} characters`);
  check(`[${tag}] the words past the fit are marked`, marked.trim().length > 0 && PASTE.endsWith(marked.trim()), `"${marked.trim().slice(0, 60)}..."`);
  check(`[${tag}] "Over by N words", "Shorten to fit" and "Cut the marked words"`, /Over by \d+ words?/.test(fix) && /Shorten to fit.*Cut the marked words/.test(fix), fix);
  const gate = await page.evaluate(() => ({
    dis: document.querySelector("#rwApply").getAttribute("aria-disabled"),
    note: document.querySelector("#rwApplyNote").hidden ? "" : document.querySelector("#rwApplyNote").textContent.trim(),
    meter: document.querySelector("#rwMeter").textContent.trim(),
  }));
  check(`[${tag}] Apply waits: "Fix 1 line to apply"`, gate.dis === "true" && gate.note === "Fix 1 line to apply", JSON.stringify(gate));
  check(`[${tag}] the meter shows the last one-page version`, /Showing your last one-page version while you fix this line\./.test(gate.meter), gate.meter);
  await shot(page, `a-paste-over-${tag}`);

  // Apply while over (frame 11): named, and the line opens
  await page.click("#rwApply", { force: true });
  await sleep(500);
  const why = await text(page, "#rwApplyWhy");
  check(`[${tag}] Apply names the line that is over`, /(line|bullet) \d+ is over by \d+ words?\./.test(why), why);
  await shot(page, `a-apply-blocked-${tag}`);

  // Cut the marked words
  await page.click('#rwFix [data-fix="cut"]', { force: true });
  await sleep(800);
  const cut = await page.evaluate(() => ({
    text: document.querySelector("#rwEditor").textContent,
    mark: !!document.querySelector("#rwEditor mark"),
    dis: document.querySelector("#rwApply").getAttribute("aria-disabled"),
  }));
  check(`[${tag}] "Cut the marked words" leaves a line that fits, and frees Apply`,
        !cut.mark && cut.dis !== "true" && PASTE.startsWith(cut.text.trim().slice(0, 40)), JSON.stringify(cut).slice(0, 160));

  // Save with Enter: the page picture is swapped for the new compile
  const src0 = await page.$eval("#rwImg", (e) => e.getAttribute("src"));
  await page.keyboard.press("Enter");
  await page.waitForFunction((s) => document.querySelector("#rwImg").getAttribute("src") !== s, src0, { timeout: 30000 }).catch(() => {});
  const src1 = await page.$eval("#rwImg", (e) => e.getAttribute("src"));
  const lay1 = await fetch(BASE + "/api/session/layout").then((r) => r.json());
  const saved = (lay1.bullets || []).find((b) => b.ref === PASTE_REF);
  check(`[${tag}] Enter saves the line and swaps in the new page`, src1 !== src0 && saved && saved.text.trim() === cut.text.trim(),
        saved ? saved.text.slice(0, 60) : "no line");
  // put the original back so the next pass starts from the same page
  const orig = layout0.bullets.find((b) => b.ref === PASTE_REF).text;
  await post("/api/session/bullet", { ref: PASTE_REF, text: orig });
  await page.evaluate(async () => { await window.SJWorkspace.detect(); });


  // Add line: the job's missing words and the Orb, and the reason when the page is full. If this
  // build left room, the page map is made to say full for this step, and the check says so.
  const realFree = Number(((await fetch(BASE + "/api/session/layout").then((r) => r.json())).fill || {}).free_lines) || 0;
  if (realFree > 0) {
    await page.route("**/api/session/layout*", async (route) => {
      const r = await route.fetch(); const j = await r.json();
      if (j.fill) j.fill.free_lines = 0;
      await route.fulfill({ response: r, json: j });
    });
    await page.evaluate(() => window.SJWorkspace.refresh());
    await sleep(300);
  }
  await page.keyboard.press("Escape");
  await page.click('#rwRibbon [data-act="addline"]');
  await sleep(300);
  const addMenu = await text(page, "#rwSecMenu");
  check(`[${tag}] "Add line" offers the job's missing words and the Orb, and says the page is full${realFree > 0 ? " (page made full in the browser)" : ""}`,
        /Add a job word/.test(addMenu) && /Write a new line/.test(addMenu) && /Page is full\. Hide or shorten a line to add one\./.test(addMenu)
        && (await page.$$("#rwSecMenu [data-miss]")).length > 0, addMenu.slice(0, 140));
  await shot(page, `a-add-line-${tag}`);
  await page.keyboard.press("Escape");
  await page.click('#rwRibbon [data-act="sections"]');
  await sleep(200);

  // Add a section: a menu, each greyed with why
  await page.click("#rwAddSec");
  await sleep(300);
  const menu = await text(page, "#rwSecMenu");
  check(`[${tag}] "Add a section" lists what is not on the page, with reasons`, menu.length > 0 && /(Needs about|does(n't| not) have|Already on)/.test(menu), menu.slice(0, 120));
  const still = await page.evaluate(() => ({ main: document.querySelector(".main").scrollTop,
    view: document.querySelector("#view-resume").scrollTop, head: Math.round(document.querySelector(".rw-head").getBoundingClientRect().top) }));
  check(`[${tag}] after editing, the top bar has not moved`, still.main === 0 && still.view === 0 && still.head >= 0, JSON.stringify(still));
  await shot(page, `a-add-section-${tag}`);
  await page.keyboard.press("Escape");
  await page.click("#rwRight [data-panel-close]");
  if (realFree > 0) { await page.unroute("**/api/session/layout*"); await page.evaluate(() => window.SJWorkspace.refresh()); }

  // The engine's "pdf" checker mode: /fit cannot say (fits:true, lines:null), so the save is the
  // gate. A long paste saved with Enter is refused by the real /api/session/bullet, the page keeps
  // the last good text, and the engine's message names the line.
  await page.route("**/api/session/fit", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    await route.fulfill({ json: { ok: true, lines: null, max_lines: 2, fits: true, room_pt: 0, fit_chars: String(body.text || "").length, checker: "pdf" } });
  });
  const keep = (await fetch(BASE + "/api/session/layout").then((r) => r.json())).bullets.find((b) => b.ref === PASTE_REF).text;
  await page.click(`#rwBoxes .rw-line[data-ref="${PASTE_REF}"]`);
  await page.waitForFunction(() => !document.querySelector("#rwEditor").hidden);
  await page.keyboard.press("Meta+A");
  await page.evaluate((t) => navigator.clipboard.writeText(t), PASTE + " " + PASTE);
  await page.keyboard.press("Meta+V");
  await sleep(400);
  const noMark = await page.$eval("#rwEditor", (e) => !e.querySelector("mark"));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector("#rwPop").hidden, null, { timeout: 30000 }).catch(() => {});
  const refused = await text(page, "#rwPop");
  const kept = (await fetch(BASE + "/api/session/layout").then((r) => r.json())).bullets.find((b) => b.ref === PASTE_REF).text;
  const boxText = await page.$eval(`#rwBoxes .rw-line[data-ref="${PASTE_REF}"]`, (e) => e.getAttribute("aria-label") || "");
  check(`[${tag}] pdf checker mode: nothing is marked while typing (fit cannot say)`, noMark);
  check(`[${tag}] pdf checker mode: the save refuses, names the line, keeps the last good text`,
        refused.length > 0 && kept === keep && boxText.includes(keep.slice(0, 40)), refused);
  await page.unroute("**/api/session/fit");
  await page.keyboard.press("Escape");

  // Apply check: the real one is clear; then a problem the engine names
  const clear = await fetch(BASE + "/api/session/apply_check").then((r) => r.json());
  check(`[${tag}] the real Apply check is clear on the saved page`, clear.ok !== false && (clear.problems || []).length === 0,
        JSON.stringify({ clear: clear.clear, pages: clear.pages, problems: (clear.problems || []).length }));
  await page.route("**/api/session/apply_check*", (route) => route.fulfill({ json: { ok: true, clear: false, pages: 2,
    problems: [{ ref: STANBIC[0].ref, label: "Hubtel, bullet 1", issue: "makes the page two pages" }] } }));
  await page.click("#rwApply", { force: true });
  await sleep(700);
  const why2 = await text(page, "#rwApplyWhy");
  check(`[${tag}] Apply asks the engine first and names its problem (problem set up in the browser)`,
        /Hubtel, bullet 1 makes the page two pages\./.test(why2), why2);
  await page.unroute("**/api/session/apply_check*");
  await page.keyboard.press("Escape");


  await ctx.close();
  return errs;
}

const VIEWS = [
  { tag: "1893-light", width: 1893, height: 1183, scale: 1, theme: "light", full: true },
  { tag: "1893-76pct-light", width: 2491, height: 1557, scale: 0.76, theme: "light", full: true },
  { tag: "1893-dark", width: 1893, height: 1183, scale: 1, theme: "dark", full: false },
  { tag: "1440-light", width: 1440, height: 806, scale: 1, theme: "light", full: false },
  { tag: "1200-light", width: 1200, height: 800, scale: 1, theme: "light", full: false },
];
let pageErrors = [];
try {
  for (const v of VIEWS) pageErrors = pageErrors.concat(await run(v));

  // an older engine (no /api/session/layout): the editor stays exactly as it is today
  const { ctx, page, errs } = await openApp({ width: 1893, height: 1183, scale: 1, theme: "light" });
  await page.route("**/api/session/layout*", (route) => route.fulfill({ status: 404, contentType: "text/html",
    body: "<!doctype html><title>404 Not Found</title><h1>Not Found</h1>" }));
  await page.reload();
  await page.waitForFunction(() => window.SJWsBridge && window.SJWorkspace, null, { timeout: 15000 });
  await page.evaluate(async (st) => {
    await window.SJWorkspace.detect();
    window.SJWsBridge.showBuild({ fresh: true });
    window.SJWsBridge.applyState(st);
  }, BUILT);
  await sleep(1500);
  const old = await page.evaluate(() => ({
    available: window.SJWorkspace.available,
    mode: document.querySelector("#view-resume").dataset.mode,
    builder: document.querySelector("#view-builder").classList.contains("is-active"),
  }));
  check("an engine without the layout route (set up in the browser) never takes the page over, and never shows the chat screen", old.available === false && old.mode === "build" && !old.builder, JSON.stringify(old));
  pageErrors = pageErrors.concat(errs);
  await ctx.close();
} catch (e) {
  check("the run finished", false, String(e && e.stack || e).slice(0, 400));
}
check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));

await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (SHOTS) console.log(`screenshots in ${SHOT_DIR}`);
process.exit(failed.length ? 1 : 0);
