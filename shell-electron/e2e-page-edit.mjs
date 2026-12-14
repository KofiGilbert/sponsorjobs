/* End-to-end test: everything on the resume page is edited in place (2026-12-07). On top of the
 * names, titles, places and dates (e2e-workspace.mjs), a click on any of these opens the same
 * edit box on its words, and Enter saves it through the engine's one-page gate:
 *
 *   a section heading      (POST /api/session/heading; empty gives the template's own back)
 *   a contact link         (the box shows the full address over "In"; empty removes the link)
 *   a skills line          ("Category: items", both parts in the one box)
 *   the summary            (a wrapping box over the paragraph)
 *   the Interests line
 *
 * Undo takes each one back and the page stays one page. Runs at Kofi's window (1893x1183) and at
 * 1440x806, on the Summary template (it prints every one of these), in a throwaway data folder,
 * on its own port (57121), on the test model.
 *
 *   node e2e-page-edit.mjs            assert only
 *   SHOTS=1 SHOT_DIR=... node e2e-page-edit.mjs    also write the screenshots
 */
import { spawn, spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const { chromium } = await import("playwright").catch(() =>
  import(process.env.PLAYWRIGHT_MJS || "/Users/kofigilbert/sponsorjobs/shell-electron/node_modules/playwright/index.mjs"));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const PY = process.env.TAILOR_PYTHON || "/Users/kofigilbert/code/resume-agent/.venv/bin/python";
const PORT = Number(process.env.WS_PORT || 57121);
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
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-page-edit-"));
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


// The Summary template prints a summary, skills, and the Interests line under its own heading.
const switched = await post("/api/session/template", { name: "summary" });
check("the resume is rebuilt in the Summary template, one page", switched.template_ok === true && switched.one_page === true,
      JSON.stringify({ ok: switched.template_ok, err: switched.template_error || "" }));
const STATE = switched;
const layout = async () => fetch(BASE + "/api/session/layout").then((r) => r.json());
const fieldsNow = async () => (await layout()).fields || [];
const onePage = async () => (await fetch(BASE + "/api/session/state").then((r) => r.json())).one_page === true;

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
  }, STATE);
  await page.waitForFunction(() => document.querySelector("#view-resume.is-active #rwImg")?.naturalWidth > 0, null, { timeout: 20000 });
  await sleep(400);
}

async function shot(page, name, { keepMouse = false } = {}) {
  if (!SHOTS) return;
  if (!keepMouse) await page.mouse.move(2, 2);
  await page.screenshot({ path: path.join(SHOT_DIR, name + ".png") });
}

const text = (page, sel) => page.$eval(sel, (e) => (e.hidden ? "" : e.textContent.replace(/\s+/g, " ").trim())).catch(() => "");


// The edit box sits on the field's words and its text is the page's size.
async function boxOn(page, ref) {
  return page.evaluate((ref) => {
    const ed = document.querySelector("#rwEditor");
    const boxes = [...document.querySelectorAll(`#rwBoxes .rw-line[data-ref="${CSS.escape(ref)}"] .rw-lbox`)].map((b) => b.getBoundingClientRect());
    const e = ed.getBoundingClientRect();
    const first = boxes[0];
    const fs = parseFloat(getComputedStyle(ed).fontSize);
    return {
      open: !ed.hidden, text: ed.textContent, focused: document.activeElement === ed,
      onWords: !!first && e.top <= first.top + 2 && e.bottom >= first.bottom - 2 && e.left <= first.left + 2,
      covers: !!first && e.right >= Math.max(...boxes.map((b) => b.right)) - 2,
      sizeRatio: first ? +(fs / first.height).toFixed(2) : 0,
      smallCaps: getComputedStyle(ed).fontVariantCaps === "small-caps" || getComputedStyle(ed).fontVariant === "small-caps",
      edit: document.querySelector('#rwRibbon [data-act="edit"]').getAttribute("aria-disabled") !== "true",
      why: document.querySelector('#rwRibbon [data-act="rewrite"]').dataset.why || "",
    };
  }, ref);
}

async function editField(page, tag, f, typed, shotName, { link = false } = {}) {
  await page.click(`#rwBoxes .rw-line[data-ref="${f.ref}"]`);
  await page.waitForFunction(() => !document.querySelector("#rwEditor").hidden, null, { timeout: 10000 });
  const at = await boxOn(page, f.ref);
  check(`[${tag}] ${f.label}: a click opens it on its words, the page's text size, bullet tools say why`,
        at.open && at.focused && at.text === f.text && at.onWords && (link || at.covers) && at.sizeRatio >= 0.8 && at.sizeRatio <= (f.kind === "heading" ? 2.2 : 1.6)
        && at.edit && /bullet lines/.test(at.why), JSON.stringify(at));
  if (f.kind === "heading") check(`[${tag}] the heading's box types in the heading's own small capitals and size`, at.smallCaps && at.sizeRatio > 1.1, JSON.stringify(at));
  await shot(page, `pe-${shotName}-${tag}`);
  const n = (await page.evaluate(() => window.SJWorkspace._state().undo));
  await page.keyboard.press("Meta+A");
  if (typed) await page.keyboard.type(typed); else await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await page.waitForFunction((n) => window.SJWorkspace._state().undo === n + 1, n, { timeout: 60000 }).catch(() => {});
  return (await fieldsNow()).find((x) => x.ref === f.ref) || null;
}

async function run(view) {
  const tag = view.tag;
  const { ctx, page, errs } = await openApp(view);
  await land(page);
  const flds0 = await fieldsNow();
  const by = (ref) => flds0.find((f) => f.ref === ref);
  const HEAD = by("h:experience"), LINKED = by("f:id-linkedin"), GH = by("f:id-github"), SKILL = by("f:skill-0"),
        INTS = by("f:interests"), SUM = by("f:summary"), HEAD_ADD = by("h:additional");
  check(`[${tag}] the page map places the headings, both links, the skills lines, the summary and the Interests line`,
        HEAD && HEAD_ADD && LINKED && LINKED.link && GH && SKILL && SKILL.block && INTS && SUM && SUM.block && SUM.lines.length >= 1,
        flds0.filter((f) => !/^(f:ent|d:|f:edu)/.test(f.ref)).map((f) => f.ref).join(" "));
  if (!(HEAD && LINKED && GH && SKILL && INTS && SUM)) { await ctx.close(); return errs; }
  check(`[${tag}] a link's text is its full address, not the word the page prints`, /^https?:\/\/.*linkedin\.com\/in\//.test(LINKED.text), LINKED.text);

  // a heading
  const SKILLS0 = flds0.filter((f) => /^f:skill-/.test(f.ref)).map((f) => f.text);
  let now = await editField(page, tag, HEAD, "Work History", "heading");
  check(`[${tag}] Enter renames the heading on the page, still one page`, now && now.text === "Work History" && await onePage(), now ? now.text : "gone");
  // a link: the full address is shown and saved
  const NEWURL = "https://www.linkedin.com/in/ama-mensah-data";
  now = await editField(page, tag, LINKED, NEWURL, "link", { link: true });
  check(`[${tag}] a new LinkedIn address is saved and the page still prints "In"`, now && now.text === NEWURL && await onePage(), now ? now.text : "gone");
  // an empty link is removed from the page
  now = await editField(page, tag, GH, "", "link-empty", { link: true });
  check(`[${tag}] emptying the GitHub address removes the link from the page`, now === null && await onePage(), now ? now.text : "removed");
  // a skills line: category and items in one box
  // a term already on another line moves to this one ("one term, one line"); Undo puts both back
  const SKILLNEW = "Programming: SQL, Python, Excel, Git, R, dbt";
  now = await editField(page, tag, SKILL, SKILLNEW, "skills");
  check(`[${tag}] a skills line saves its new category and items`, now && now.text === SKILLNEW && await onePage(), now ? now.text : "gone");
  // the summary
  const SUMNEW = "Data analyst with six years in banking and telecom, building SQL and Python pipelines and the dashboards leaders use.";
  now = await editField(page, tag, SUM, SUMNEW, "summary");
  check(`[${tag}] the summary is typed over on the page`, now && now.text === SUMNEW && await onePage(), now ? now.text : "gone");
  // the Interests line
  const INTNEW = "Chess, running, cooking jollof for friends";
  now = await editField(page, tag, INTS, INTNEW, "interests");
  check(`[${tag}] the Interests line is typed over on the page`, now && /cooking jollof/.test(now.text) && await onePage(), now ? now.text : "gone");

  // Undo takes every step back, one at a time
  for (let i = 1; i <= 6; i++) {
    await page.click('#rwRibbon [data-act="undo"]');
    await page.waitForFunction((i) => window.SJWorkspace._state().redo === i, i, { timeout: 60000 }).catch(() => {});
  }
  const back = await fieldsNow();
  const txt = (ref) => (back.find((f) => f.ref === ref) || {}).text;
  const same = [HEAD, LINKED, GH, SKILL, SUM, INTS].map((f) => [f.label, txt(f.ref) === f.text]);
  check(`[${tag}] Undo puts back the heading, both links, the skills line, the summary and the Interests line; one page`,
        same.every((x) => x[1]) && await onePage(), same.filter((x) => !x[1]).map((x) => x[0]).join(", "));
  const SKILLS1 = back.filter((f) => /^f:skill-/.test(f.ref)).map((f) => f.text);
  check(`[${tag}] Undo puts every skills line back, not only the one typed in`, JSON.stringify(SKILLS1) === JSON.stringify(SKILLS0),
        JSON.stringify(SKILLS1));
  await shot(page, `pe-after-undo-${tag}`);
  await ctx.close();
  return errs;
}

const VIEWS = [
  { tag: "1893x1183", width: 1893, height: 1183, scale: 1, theme: "light" },
  { tag: "1440x806", width: 1440, height: 806, scale: 1, theme: "light" },
];
let pageErrors = [];
try {
  for (const v of VIEWS) pageErrors = pageErrors.concat(await run(v));
  check("no script errors on the page", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
} catch (e) {
  check("the run finished", false, String(e && e.stack || e));
}
await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
