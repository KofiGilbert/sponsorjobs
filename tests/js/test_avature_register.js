// Intuit's Avature "Register" step after the site parsed the resume (2026-12-03, live): a register-AND-
// apply form whose Work experience and Education are repeating datasets (.datasetField__row). The walk
// had put "BlackOrigin Inc." / "Senior AI Business Intelligence Manager" in EVERY work row (the plan's
// single answer for "Employer" / "Position title"), left Home country, Current position?, the dates,
// the school (a select2 autocomplete), Did you graduate? unfilled. Real headless Chromium, the real
// engine and walk (shell-electron/guided.js) on tests/fixtures/forms/avature_register.html.
// Run by tests/test_avature_flow.py.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const PAGE = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "avature_register.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));

const PAYLOAD = {
  history: [
    { title: "Senior AI Business Intelligence Manager", company: "BlackOrigin Inc.", location: "Chicago, IL", description: "", start: { m: 3, y: 2026 }, end: null, current: true },
    { title: "Relationship Manager", company: "Stanbic Bank", location: "Accra, Ghana", description: "", start: { m: 2, y: 2018 }, end: { m: 9, y: 2024 }, current: false },
    { title: "Business Analyst", company: "Viva Technologies Ghana", location: "Accra, Ghana", description: "", start: { m: 9, y: 2016 }, end: { m: 1, y: 2018 }, current: false },
    { title: "Research Assistant", company: "CSIR", location: "Accra, Ghana", description: "", start: { m: 9, y: 2015 }, end: { m: 8, y: 2016 }, current: false }],
  education: [
    { school: "DePaul University", degree: "MBA - Business Analytics (STEM)", level: "masters", field: "Business Analytics", start: { m: 9, y: 2024 }, end: { m: 12, y: 2025 }, current: false },
    { school: "University of Cape Coast", degree: "Bachelor of Arts in Economics and Sociology", level: "bachelors", field: "Economics and Sociology", start: { m: 9, y: 2011 }, end: { m: 5, y: 2015 }, current: false }],
  fields: { street: "5035 S East End Ave", address: "5035 S East End Ave, Chicago, IL 60615" }, today: "2026-12-03",
};

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const p = await browser.newPage({ viewport: { width: 1100, height: 1200 } });
    await p.goto(PAGE);
    await p.evaluate(CORE);
    const logs = [];
    const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
    const out = await guided.walk({
      js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
      // the plan as it was live: one answer for every "Employer" / "Position title" box (the current
      // job), the country from the profile, nothing for the rest
      plan: async (fields) => {
        const ops = [], left = [];
        for (const f of fields) {
          if (/^employer/i.test(f.label)) ops.push({ ref: f.ref, op: "fill", text: "BlackOrigin Inc.", from: "profile" });
          else if (/^position title/i.test(f.label)) ops.push({ ref: f.ref, op: "fill", text: "Senior AI Business Intelligence Manager", from: "profile" });
          else if (/^home country/i.test(f.label)) ops.push({ ref: f.ref, op: "select", text: "United States", from: "profile" });
          else if (/^email/i.test(f.label)) ops.push({ ref: f.ref, op: "fill", text: "kofi@example.com", from: "profile" });
          else left.push({ ref: f.ref, label: f.label });
        }
        return { ok: true, ops, left, cost: 0 };
      },
      extraPlan: async () => p.evaluate(`window.TailorAutofill.historyPlan(${JSON.stringify(PAYLOAD)})`),
      upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
      debug: (l) => logs.push(l),
      timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
    });
    const st = await p.evaluate("fxState()");
    const why = "\n" + logs.join("\n");
    if (process.env.SJ_TEST_LOG) console.log(logs.join("\n"));
    eq(st.country, "United States", "Home country" + why);
    eq(st.works, [
      ["BlackOrigin Inc.", "Senior AI Business Intelligence Manager", "Yes", "2026-03", ""],
      ["Stanbic Bank", "Relationship Manager", "No", "2018-02", "2024-09"],
      ["Viva Technologies Ghana", "Business Analyst", "No", "2016-09", "2018-01"],
      ["CSIR", "Research Assistant", "No", "2015-09", "2016-08"]], "row n is job n, never the current job again" + why);
    eq(st.edus, [
      ["Master's Degree", "DePaul University", "Business Analytics", "Yes"],
      ["Bachelor's Degree", "University of Cape Coast", "Economics and Sociology", "Yes"]], "each school its own row" + why);
    assert(!out.needs.some((n) => /home country|employer|position|current position|start date|school|graduate/i.test(n)), "none of them handed over " + JSON.stringify(out.needs) + why);
  } finally { await browser.close(); }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
