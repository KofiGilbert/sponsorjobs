// (2026-12-17) Maud says why she leaves each field. In real headless Chromium on the made-up form
// tests/fixtures/forms/maud_reasons.html, the page engine (autofill_core.js):
//   1. keeps the plan's class for each field it leaves (noteReason) and hands it on, one beside each
//      item, from the final check (verifyAndMark reasons) and on the end (guideEnd reason);
//   2. reads a file box as "file" by itself, and an upload the site refused stays "file_refused";
//   3. never takes an unknown class, and a field with no class has none ("").
// Prints "ok". Run by tests/test_maud_explains_autofill.py.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto("file://" + path.join(ROOT, "tests", "fixtures", "forms", "maud_reasons.html"));
    for (const [sel, v] of [["#first_name", "Avery"], ["#last_name", "Example"], ["#email", "avery@example.com"], ["#phone", "3125550100"]]) await page.fill(sel, v);
    await page.evaluate(CORE);
    const fields = await page.evaluate("window.TailorAutofill.extractForm({})");
    const ref = (word) => (fields.find((f) => new RegExp(word, "i").test(f.label)) || {}).ref;
    const [sms, resume, why, fork, shift, gender] = ["SMS code", "Resume", "Why do you", "forklift", "shift", "Gender"].map(ref);
    assert(sms && resume && why && fork && shift && gender, "the fields " + JSON.stringify(fields.map((f) => f.label)));
    await page.evaluate(([a, b, c, d]) => {
      const T = window.TailorAutofill;
      T.noteReason(a, "code"); T.noteReason(b, "per_job"); T.noteReason(c, "new"); T.noteReason(d, "eeo_ask");
      return T.noteReason(a, "made-up");
    }, [sms, why, fork, gender]);
    let gate = await page.evaluate("window.TailorAutofill.verifyAndMark()");
    const by = (g) => Object.fromEntries(g.items.map((l, i) => [l, g.reasons[i]]));
    let r = by(gate);
    assert(gate.reasons.length === gate.items.length, "one reason beside each item " + JSON.stringify(gate));
    assert(r["SMS code sent to your phone"] === "code", "the plan's class stays (an unknown one is refused) " + JSON.stringify(r));
    assert(r["Resume"] === "file", "a file box is a file by itself " + JSON.stringify(r));
    assert(r["Why do you want to work at Northwind Logistics?"] === "per_job" && r["Do you hold a current forklift certification?"] === "new"
           && r["Gender"] === "eeo_ask", JSON.stringify(r));
    assert(r["Which shift do you prefer?"] === "", "no class, no reason " + JSON.stringify(r));
    await page.evaluate(([f]) => { window.TailorAutofill.noteReason(f, "file_refused"); window.TailorAutofill.noteReason(f, "file"); }, [resume]);
    gate = await page.evaluate("window.TailorAutofill.verifyAndMark()");
    r = by(gate);
    assert(r["Resume"] === "file_refused", "a refused upload stays refused " + JSON.stringify(r));
    const end = await page.evaluate("window.TailorAutofill.guideEnd()");
    assert(end.where === "needs" && end.reason === "code" && /SMS code/.test(end.label), "the end carries its reason " + JSON.stringify(end));
    console.log("ok");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
