// A start date as a whole date (2026-12-14, Primerica's Workday "Application Questions", live): "What
// is your desired start date?" is Month / Day / Year. The plan said "March" (the saved availability),
// the walk typed only the month, and the finish typed into it three times and left it empty. Now the
// plan carries the whole date beside its words (``when``: "2027-03-01", autoapply/commonsense.py
// start_date_when, tests/test_start_date_whole.py), and the walk types all three parts from it.
// Real headless Chromium with real keys on tests/fixtures/forms/workday_start_date.html. Run by
// tests/test_start_date_whole.py.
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
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const wd = require(path.join(ROOT, "shell-electron", "wd_input.js"));
const PAGE = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_start_date.html");
const assert = (c, m) => { if (!c) throw new Error(m); };

let browser;
async function walk(op) {
  const p = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await p.goto(PAGE);
  await p.evaluate(CORE);
  await p.evaluate(POINTER);
  const drv = { js: (e) => p.evaluate(`(async () => (${e}))()`), click: (x, y) => p.mouse.click(x, y),
    key: (k) => (String(k).length === 1 ? p.keyboard.type(k) : p.keyboard.press(k)), insert: (t) => p.keyboard.insertText(t),
    alive: () => true, log: () => {} };
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  const logs = [];
  const out = await guided.walk({
    js: drv.js, done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    // the engine's plan for each of the three boxes (they share the question)
    plan: async (fields) => ({ ok: true, cost: 0, left: [],
      ops: fields.filter((f) => /start date|month|day|year/i.test(f.label)).map((f) => Object.assign({ ref: f.ref, op: "fill", from: "library" }, op)) }),
    typeDate: (ref, when) => wd.typeDate(drv, ref, when, {}),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), debug: (l) => logs.push(l),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  const v = await p.evaluate("fxValues()");
  await p.close();
  return { out, v, why: "\n" + logs.join("\n") };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("the saved 'March' with its whole date: Month, Day and Year all typed", async () => {
  const { out, v, why } = await walk({ text: "March", when: "2027-03-01" });
  assert(v.date === "03/01/2027", "the whole date " + JSON.stringify(v) + why);
  assert(!out.needs.length, "nothing left for the person " + JSON.stringify(out.needs) + why);
});

test("nothing saved: two weeks from today as the plan gives it, all three parts", async () => {
  const { out, v, why } = await walk({ text: "12/28/2026", when: "2026-12-28", from: "common_sense" });
  assert(v.date === "12/28/2026", "the whole date " + JSON.stringify(v) + why);
  assert(!out.needs.length, JSON.stringify(out.needs) + why);
});

test("a month alone and no whole date (the bug): never a half date passed off as done", async () => {
  const { out, v, why } = await walk({ text: "March" });
  assert(v.date === "//" && v.keys === 0, "nothing half typed " + JSON.stringify(v) + why);
  assert(out.needs.some((x) => /desired start date/i.test(x)), "the person's, by name " + JSON.stringify(out.needs) + why);
  const n = out.notes.find((x) => /desired start date/i.test(x.label || ""));
  assert(n && n.suggest === "03", "with what the plan meant " + JSON.stringify(out.notes) + why);
});

(async () => {
  browser = await chromium.launch();
  let pass = 0, fail = 0;
  for (const t of tests) {
    try { await t.fn(); pass++; console.log("ok   " + t.name); }
    catch (e) { fail++; console.log("FAIL " + t.name + "\n     " + String(e && e.stack || e).split("\n").slice(0, 12).join("\n     ")); }
  }
  await browser.close();
  console.log(pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
