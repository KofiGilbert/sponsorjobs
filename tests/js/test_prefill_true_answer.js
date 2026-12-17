// A value the site kept from an earlier application (2026-12-14, Capital One's Workday, live): the
// person had applied there before, so "How Did You Hear About Us?" came pre-filled with "Capital One
// Event", which is not how they found this job. The plan's answer ("Other": found in SponsorJobs) is
// on no row of the list, and the walk kept the stale row ("kept (the plan's answer is not one of its
// choices)"); the application went out with a false source. Now a pre-fill is kept only when it
// says the plan's answer, or the plan has none. When the plan has an answer the pre-fill does not
// say, the field is walked like an empty one: the list's routine takes the closest TRUE row (the
// engine's pick, wd_input.js planPicker, as in test_closest_choice.js); with no true row it is the
// person's, named with why, never kept in silence. Real headless Chromium on
// tests/fixtures/forms/workday_source_select.html (?pre= is the kept value) with real presses.
// Run by tests/test_prefill_true_answer.py.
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
const HEAR = /hear about/i;

let browser;
async function open(o) {
  const qs = new URLSearchParams();
  if (o && o.rows) qs.set("rows", JSON.stringify(o.rows));
  if (o && o.pre) qs.set("pre", o.pre);
  const p = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await p.goto(PAGE + (qs.toString() ? "?" + qs.toString() : ""));
  await p.evaluate(CORE);
  await p.evaluate(POINTER);
  return p;
}
const state = (p) => p.evaluate("fxState()");
const drvOf = (p) => ({
  js: (e) => p.evaluate(`(async () => (${e}))()`),
  click: (x, y) => p.mouse.click(x, y),
  key: (k) => (String(k).length === 1 ? p.keyboard.type(k) : p.keyboard.press(k)),
  insert: (t) => p.keyboard.insertText(t),
  alive: () => true,
  log: () => {},
});
// the engine's answer to the routine's one-field question (tests/test_closest_true.py): the closest
// true row as an op, or none true (left for the person with the row it would suggest)
const engine = (answer) => async (fields) => {
  const f = fields[0];
  if (answer.pick && f.options.includes(answer.pick)) return { ok: true, cost: 0, ops: [{ ref: f.ref, op: "select", text: answer.pick, from: "common_sense" }], left: [] };
  return { ok: false, needs_assist: true, cost: 0, left: [{ ref: f.ref, label: f.label, hold: true, why: "No saved answer for How Did You Hear About Us. Pick it here.",
                                                          ...(answer.suggest ? { suggest: answer.suggest } : {}) }] };
};
// the walk over the page; ``text`` is the plan's answer for the field (none: left for the person)
async function walk(p, text, eng) {
  const drv = drvOf(p);
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  const logs = [];
  const out = await guided.walk({
    js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => {
      const mine = fields.filter((f) => HEAR.test(f.label));
      return text ? { ok: true, cost: 0, left: [], ops: mine.map((f) => ({ ref: f.ref, op: "select", text, from: "common_sense" })) }
                  : { ok: true, cost: 0, ops: [], left: mine.map((f) => ({ ref: f.ref, label: f.label })) };
    },
    prompt: (ref, intent, o) => wd.fillWorkdayPrompt(drv, ref, intent, Object.assign({}, o, { pick: wd.planPicker(eng || engine({})) })),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), debug: (l) => logs.push(l),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  return { out, why: "\n" + logs.join("\n") };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("a stale pre-fill the plan's answer contradicts: replaced with the closest true row, never kept", async () => {
  const p = await open({ pre: "Recruiting Event" });
  const { out, why } = await walk(p, "Other", engine({ pick: "Corporate Website" }));
  const st = await state(p);
  eq(st.source, "Corporate Website", "the closest true row" + why);
  eq(st.presses, ["Corporate Website"], "one press, on it" + why);
  assert(!out.needs.some((x) => HEAR.test(x)), "not the person's " + JSON.stringify(out.needs) + why);
  await p.close();
});

test("a pre-fill that says the plan's answer (case and spacing aside): kept, the list never opened", async () => {
  for (const text of ["Corporate Website", "corporate  website"]) {
    const p = await open({ pre: "Corporate Website" });
    const { out, why } = await walk(p, text, engine({ pick: "Corporate Website" }));
    const st = await state(p);
    eq(st.source, "Corporate Website", "kept" + why);
    eq([st.presses, st.opens], [[], 0], "never reopened" + why);
    eq(out.needs, [], "nothing for the person" + why);
    await p.close();
  }
});

test("the plan has no answer: the pre-fill is kept, the list never opened", async () => {
  const p = await open({ pre: "Recruiting Event" });
  const { out, why } = await walk(p, "", engine({ pick: "Corporate Website" }));
  const st = await state(p);
  eq(st.source, "Recruiting Event", "kept" + why);
  eq([st.presses, st.opens], [[], 0], "never touched" + why);
  eq(out.needs, [], "nothing for the person" + why);
  await p.close();
});

test("a contradicting pre-fill and no true row: the person's, named with why, never kept in silence", async () => {
  const rows = ["I am a current employee", "I know someone at the company.", "Primerica Representative", "Job Fair", "Recruiting Event"];
  const p = await open({ rows, pre: "Recruiting Event" });
  const { out, why } = await walk(p, "Other", engine({ suggest: "Job Fair" }));
  assert(out.needs.some((x) => HEAR.test(x)), "named to the person " + JSON.stringify(out.needs) + why);
  const n = out.notes.find((x) => HEAR.test(x.label || ""));
  assert(n && n.why, "with why " + JSON.stringify(out.notes) + why);
  eq(n.suggest, "Job Fair", "the note names the row the engine would suggest" + why);
  assert(!/: kept \(/.test(why), "never logged as kept" + why);
  // while it still shows the stale row it stays handed (the finish presses no Next past it)
  const handed = await p.evaluate("window.TailorAutofill.handedOpen()");
  assert(handed.some((x) => HEAR.test(x.label)), "still handed while it holds the stale row " + JSON.stringify(handed));
  eq((await state(p)).presses, [], "no row chosen for them" + why);
  await p.close();
});

(async () => {
  browser = await chromium.launch();
  let pass = 0, fail = 0;
  const only = process.argv[2] ? new RegExp(process.argv[2], "i") : null;
  for (const t of tests) {
    if (only && !only.test(t.name)) continue;
    try { await t.fn(); pass++; console.log("ok   " + t.name); }
    catch (e) { fail++; console.log("FAIL " + t.name + "\n     " + String(e && e.stack || e).split("\n").slice(0, 14).join("\n     ")); }
  }
  await browser.close();
  console.log(pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
