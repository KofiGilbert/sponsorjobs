// (2026-12-12, Walmart's "Add work experience") a site window that is a piece of the form is filled,
// and only its own boxes (nothing behind it is touched while it is open); a notice still stops the
// walk before anything is touched. Run by tests/test_form_window.py.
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
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "modal_form.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const WANT = { "First Name": "Avery", "Last Name": "Example", "Job title": "Data Analyst", "Company": "Example Corp" };

function planFor(fields, seen) {
  const ops = [], left = [];
  for (const f of fields) {
    const lab = String(f.label || "").replace(/\s*\*\s*$/, "");
    seen.push(lab);
    if (WANT[lab]) ops.push({ ref: f.ref, op: "fill", text: WANT[lab] });
    else left.push({ ref: f.ref, label: f.label });
  }
  return { ok: true, ops, left, cost: 0 };
}

async function walk(b, query) {
  const page = await b.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(FIX + (query || ""));
  await page.evaluate(CORE); await page.evaluate(POINTER);
  const js = (e) => page.evaluate(`(async () => (${e}))()`);
  const seen = [];
  const out = await guided.walk({ js, plan: async (f) => planFor(f, seen), upload: async () => ({ n: 0, seen: [] }),
    wait: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))) });
  const v = await page.evaluate("window.fxValues()");
  const m = await js("window.TailorAutofill.siteModal()");
  await page.close();
  return { out, v, seen, m };
}

(async () => {
  const b = await chromium.launch();
  const f = await walk(b);
  assert(f.m && f.m.form === true && f.m.title === "Add work experience", "a form window: " + JSON.stringify(f.m));
  assert(!f.out.modal, "the walk did not stop for it: " + JSON.stringify(f.out.modal));
  assert(f.v.title === "Data Analyst" && f.v.company === "Example Corp", "the window's boxes filled: " + JSON.stringify(f.v));
  assert(f.v.first === "" && f.v.last === "", "nothing behind the window touched: " + JSON.stringify(f.v));
  assert(!f.seen.some((l) => /First Name|Last Name/.test(l)), "the boxes behind it were not even planned: " + JSON.stringify(f.seen));
  const n = await walk(b, "?notice");
  assert(n.m && !n.m.form, "a notice is no form window: " + JSON.stringify(n.m));
  assert(n.out.modal === "Privacy notice", "a notice stops the walk: " + JSON.stringify(n.out.modal));
  assert(n.v.first === "" && n.seen.length === 0, "nothing touched or planned under a notice: " + JSON.stringify(n));
  const a = await walk(b, "?account");
  assert(a.m && !a.m.form, "an account window is no form window: " + JSON.stringify(a.m));
  assert(a.out.modal === "Create your profile" && a.seen.length === 0, "an account window stops the walk: " + JSON.stringify(a));
  await b.close();
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
