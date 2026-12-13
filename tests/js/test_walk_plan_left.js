// (2026-12-12, Walmart) The agent's later walks of the same page do not send the model a field an
// earlier plan on that page gave no answer ("Select country code" was planned again on 8 steps,
// about 1.5 s of model each, nothing new). The person's own Autofill plans everything again.
// Run by tests/test_walk_plan_left.py.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const KEY = "0123456789abcdef0123456789abcdef";
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8")
  + ";window.TailorAutofill.setChannel(" + JSON.stringify(KEY) + ");";
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const finish = require(path.join(ROOT, "shell-electron", "finish.js"));
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "guided_form.html");
const assert = (c, m) => { if (!c) throw new Error(m); };

// answers everything but the veteran question (the plan leaves it), like a list it cannot place
function planFor(fields) {
  const want = { "First Name": "Avery", "Last Name": "Example", "Email": "apply.person@example.com",
                 "Are you at least 18 years of age?": "Yes" };
  const ops = [], left = [];
  for (const f of fields) {
    const v = want[String(f.label || "").replace(/\s*\*\s*$/, "")];
    if (v) ops.push({ ref: f.ref, op: f.type === "text" || f.type === "email" ? "fill" : "select", text: v });
    else left.push({ ref: f.ref, label: f.label });
  }
  return { ok: true, ops, left, cost: 0 };
}

(async () => {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(FIX);
  await page.evaluate(CORE); await page.evaluate(POINTER);
  const js = (e) => page.evaluate(`(async () => (${e}))()`);
  const planned = [];
  const planLeft = new Set();
  const walk = (skipLeft, failPlan) => guided.walk({
    js, upload: async () => ({ n: 0, seen: [] }), wait: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
    plan: async (f) => { planned.push(f.map((x) => String(x.label || ""))); return failPlan ? { ok: false, reason: "no plan" } : planFor(f); },
    planLeft, sigOf: finish.fieldSig, skipLeft,
  });
  await walk(false);
  const first = planned.flat();
  assert(first.some((l) => /veteran/i.test(l)), "the first walk plans the veteran question: " + JSON.stringify(first));
  assert([...planLeft].some((s) => /veteran/.test(s)), "the plan left it: noted " + JSON.stringify([...planLeft]));
  // the agent's next walk of the same page: the veteran question is not sent again
  planned.length = 0;
  await walk(true);
  assert(!planned.flat().some((l) => /veteran/i.test(l)), "planned again: " + JSON.stringify(planned));
  // a plan that failed outright leaves every field it was given: none is sent again either
  const fresh = new Set();
  planned.length = 0;
  await guided.walk({ js, upload: async () => ({ n: 0, seen: [] }), wait: (ms) => new Promise((r) => setTimeout(r, 20)),
    plan: async (f) => { planned.push(f.length); return { ok: false, reason: "no plan" }; }, planLeft: fresh, sigOf: finish.fieldSig, skipLeft: true });
  const n = planned.reduce((a, x) => a + x, 0);
  assert(fresh.size > 0, "a failed plan notes its fields");
  planned.length = 0;
  await guided.walk({ js, upload: async () => ({ n: 0, seen: [] }), wait: (ms) => new Promise((r) => setTimeout(r, 20)),
    plan: async (f) => { planned.push(f.length); return { ok: false, reason: "no plan" }; }, planLeft: fresh, sigOf: finish.fieldSig, skipLeft: true });
  assert(planned.reduce((a, x) => a + x, 0) === 0, "the failed fields were planned again: " + JSON.stringify(planned) + " of " + n);
  // the person's own Autofill (skipLeft false): planned again
  planned.length = 0;
  await walk(false);
  assert(planned.flat().some((l) => /veteran/i.test(l)), "the person's Autofill plans it again: " + JSON.stringify(planned));
  await b.close();
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
