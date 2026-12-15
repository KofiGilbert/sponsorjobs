// A list with no row for the planned answer (2026-12-14, Primerica's Workday "My Information", live):
// the required "How Did You Hear About Us?" is a select button over one flat list with no "Other".
// The plan's answer ("Other": the job was found in SponsorJobs, which no list names) is on no row, so
// the walk handed the field to the person ("no choice on this list means the answer"). Now the
// routine asks the engine's plan for the row (wd_input.js planPicker, the same call main.js makes);
// the engine answers with the closest TRUE row (autoapply/closest.py, tests/test_closest_true.py):
// "Corporate Website" for a job from Primerica's own Workday careers site. When no row is true the
// field is handed back by name with the row the engine would suggest. Real headless Chromium on
// tests/fixtures/forms/workday_source_select.html with real presses. Run by tests/test_closest_choice.py.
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
const PAGE = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_source_select.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
const HEAR = "How Did You Hear About Us?";
const PRIMERICA = ["Campus Recruiting", "Career Builder", "Corporate Website", "Dice", "I am a current employee",
  "I am a former Primerica employee", "I know someone at the company.", "Indeed", "Job Fair", "Linked In", "Monster",
  "Primerica Representative", "Recruiting Event", "Simply Hired", "Twitter"];

let browser;
async function open(query) {
  const p = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await p.goto(PAGE + (query || ""));
  await p.evaluate(CORE);
  await p.evaluate(POINTER);
  return p;
}
const drvOf = (p, logs) => ({
  js: (e) => p.evaluate(`(async () => (${e}))()`),
  click: (x, y) => p.mouse.click(x, y),
  key: (k) => (String(k).length === 1 ? p.keyboard.type(k) : p.keyboard.press(k)),
  insert: (t) => p.keyboard.insertText(t),
  alive: () => true,
  log: (l) => { if (logs) logs.push(l); },
});
const SRC = "#source--source";
const refOf = (p, sel) => p.evaluate(`window.TailorAutofill.refOf(document.querySelector(${JSON.stringify(sel)}))`);
const state = (p) => p.evaluate("fxState()");

// /api/autoapply/plan as the engine now answers the routine's one-field question (tests/test_closest_true.py):
// the closest true row as an op, or none true: the field left for the person with the row it would suggest
const engine = (answer, asked) => async (fields) => {
  const f = fields[0];
  if (asked) asked.push(f);
  if (answer.pick && f.options.includes(answer.pick)) return { ok: true, cost: 0, ops: [{ ref: f.ref, op: "select", text: answer.pick, from: "common_sense" }], left: [] };
  return { ok: false, needs_assist: true, cost: 0, left: [{ ref: f.ref, label: f.label, hold: true, why: "No saved answer for How Did You Hear About Us. Pick it here.",
                                                          ...(answer.suggest ? { suggest: answer.suggest } : {}) }] };
};
// the walk over the page, the plan's answer for the field as the planner gives it with its rows unread ("Other")
async function walk(p, plan) {
  const drv = drvOf(p);
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  const logs = [];
  const out = await guided.walk({
    js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => ({ ok: true, cost: 0, left: [],
      ops: fields.filter((f) => /hear about/i.test(f.label)).map((f) => ({ ref: f.ref, op: "select", text: "Other", from: "common_sense" })) }),
    prompt: (ref, intent, o) => wd.fillWorkdayPrompt(drv, ref, intent, Object.assign({}, o, { pick: wd.planPicker(plan) })),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), debug: (l) => logs.push(l),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  return { out, logs, m };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("Primerica's list (no Other): the routine takes the engine's closest true row, Corporate Website", async () => {
  const p = await open();
  const logs = [], asked = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Other", question: HEAR },
                                       { pick: wd.planPicker(engine({ pick: "Corporate Website" }, asked)) });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  const st = await state(p);
  eq(st.source, "Corporate Website", "the answer");
  eq(st.presses, ["Corporate Website"], "one press, on it");
  // the engine was asked with the question and EVERY row of the list
  assert(asked.length && asked[0].label === HEAR && PRIMERICA.every((x) => asked[0].options.includes(x)), "asked with the rows " + JSON.stringify(asked[0]));
  await p.close();
});

test("the rule alone (no engine answer): the employer's own site, Corporate Website, never the last row", async () => {
  // the application is made on Primerica's own careers site: its own-site row is true
  const p = await open();
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Other", question: HEAR }, {});
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  const st = await state(p);
  eq(st.source, "Corporate Website", "the answer");
  eq(st.presses, ["Corporate Website"], "one press, never Twitter (the last row)");
  await p.close();
});

test("a job board row on the list still comes first", async () => {
  const rows = ["Corporate Website", "Job Board", "Referral", "Twitter"];
  const p = await open("?rows=" + encodeURIComponent(JSON.stringify(rows)));
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, SRC), { want: "Other", question: HEAR }, {});
  assert(r.ok, JSON.stringify(r));
  eq((await state(p)).source, "Job Board", "the board");
  await p.close();
});

test("the walk on My Information: the plan's 'Other' is on no row; the field ends as Corporate Website, never handed over", async () => {
  const p = await open();
  const { out, logs } = await walk(p, engine({ pick: "Corporate Website" }));
  const why = "\n" + logs.join("\n");
  eq((await state(p)).source, "Corporate Website", "filled" + why);
  assert(!out.needs.some((x) => /hear about/i.test(x)), "not the person's " + JSON.stringify(out.needs) + why);
  await p.close();
});

test("no row is true: handed back by name, with the row the engine would suggest, and nothing pressed", async () => {
  const rows = ["I am a current employee", "I know someone at the company.", "Primerica Representative", "Job Fair"];
  const p = await open("?rows=" + encodeURIComponent(JSON.stringify(rows)));
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Other", question: HEAR },
                                       { pick: wd.planPicker(engine({ suggest: "Job Fair" })) });
  assert(!r.ok && r.suggest === "Job Fair", "handed back with the suggestion " + JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await state(p)).presses, [], "nothing pressed");
  await p.close();
  // through the walk: on the needs list by name, its note suggesting the row
  const p2 = await open("?rows=" + encodeURIComponent(JSON.stringify(rows)));
  const { out, logs: l2 } = await walk(p2, engine({ suggest: "Job Fair" }));
  const n = out.notes.find((x) => /hear about/i.test(x.label || ""));
  assert(out.needs.some((x) => /hear about/i.test(x)), "the person's " + JSON.stringify(out.needs) + "\n" + l2.join("\n"));
  assert(n && n.suggest === "Job Fair", "the note names the row " + JSON.stringify(out.notes) + "\n" + l2.join("\n"));
  eq((await state(p2)).source, "", "nothing chosen for them");
  await p2.close();
});

test("a row the engine names that is not on the list is never pressed, nor suggested", async () => {
  const rows = ["I am a current employee", "I know someone at the company.", "Primerica Representative", "Job Fair"];
  const p = await open("?rows=" + encodeURIComponent(JSON.stringify(rows)));
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, SRC), { want: "Other", question: HEAR },
                                       { pick: wd.planPicker(engine({ suggest: "Company Website" })) });
  assert(!r.ok && !r.suggest, JSON.stringify(r));
  eq((await state(p)).presses, [], "nothing pressed");
  await p.close();
});

(async () => {
  browser = await chromium.launch();
  let pass = 0, fail = 0;
  const only = process.argv[2] ? new RegExp(process.argv[2], "i") : null;
  for (const t of tests) {
    if (only && !only.test(t.name)) continue;
    try { await t.fn(); pass++; console.log("ok   " + t.name); }
    catch (e) { fail++; console.log("FAIL " + t.name + "\n     " + String(e && e.stack || e).split("\n").slice(0, 12).join("\n     ")); }
  }
  await browser.close();
  console.log(pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
