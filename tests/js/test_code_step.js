// (2026-12-11, Walmart) A one-time code page is the person's: the code is in their email or phone.
// Checks, in real headless Chromium against offline made-up pages:
//   1. codeStep() sees Walmart's six "Digit N of 6" boxes and points at the first empty one;
//   2. extractForm() (what the plan and the guided walk work from) leaves every code box out;
//   3. fill() types nothing into a code box, even with a profile full of values;
//   4. a normal form with a middle-initial box and a row of three initial boxes is not a code page,
//      but a lone autocomplete="one-time-code" box on it is still left alone.
// Prints JSON {ok, problems}. Run by tests/test_code_step.py.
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
const FORMS = path.join(ROOT, "tests", "fixtures", "forms");
const PROFILE = { fields: { first_name: "Avery", last_name: "Example", email: "avery@example.com", phone: "5550100",
                            zip: "10001", postal_code: "10001", middle_initial: "Q", code: "123456" } };

(async () => {
  const problems = [];
  const bad = (m) => problems.push(m);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // 1-3: the code page
    await page.goto("file://" + path.join(FORMS, "code_step.html"));
    await page.evaluate(CORE);
    const cs = await page.evaluate("window.TailorAutofill.codeStep()");
    if (!cs || !cs.ref || cs.boxes !== 6 || cs.filled) bad("the code page was not seen: " + JSON.stringify(cs));
    const first = cs && cs.ref ? await page.evaluate((r) => { const e = document.querySelector(`[data-tailor-ref="${r}"]`) || null; return e && e.id; }, cs.ref) : null;
    if (cs && cs.ref && first !== "d1" && typeof cs.ref === "string") bad("the pointer would go to " + first + ", not the first box");
    const fields = await page.evaluate("window.TailorAutofill.extractForm({})");
    if (fields.length) bad("extractForm handed " + fields.length + " code box(es) to the plan: " + JSON.stringify(fields.map((f) => f.label)));
    await page.evaluate((p) => window.TailorAutofill.fill(p), PROFILE);
    const typed = await page.evaluate(() => [...document.querySelectorAll("input")].filter((e) => e.value).map((e) => e.id));
    if (typed.length) bad("fill typed into code box(es): " + typed.join(", "));
    if (await page.evaluate("window.__submits || 0")) bad("the code form was submitted");
    // after the person typed the code: still the code page, now filled
    await page.evaluate(() => document.querySelectorAll(".otp input").forEach((e, i) => { e.value = String(i + 1); }));
    const done = await page.evaluate("window.TailorAutofill.codeStep()");
    if (!done || !done.filled) bad("a typed code was not read as filled: " + JSON.stringify(done));

    // 4: look-alikes on a normal form
    await page.goto("file://" + path.join(FORMS, "code_step_lookalikes.html"));
    await page.evaluate(CORE);
    const box = await page.evaluate(() => ["mi", "zip", "fn"].map((id) => window.TailorAutofill.codeBox(document.getElementById(id)))
      .concat([...document.querySelectorAll(".initials input")].map((e) => window.TailorAutofill.codeBox(e))));
    if (box.some(Boolean)) bad("a normal box was read as a code box: " + JSON.stringify(box));
    if (!(await page.evaluate(() => window.TailorAutofill.codeBox(document.getElementById("otc"))))) bad("the one-time-code box was not read as one");
    const names = await page.evaluate("window.TailorAutofill.extractForm({}).map((f) => f.label + '|' + (f.name || ''))");
    if (names.some((n) => /security code|sms/i.test(n))) bad("extractForm kept the one-time-code box: " + JSON.stringify(names));
    if (!names.some((n) => /middle initial/i.test(n))) bad("extractForm dropped the middle initial: " + JSON.stringify(names));
    await page.evaluate((p) => window.TailorAutofill.fill(p), PROFILE);
    if (await page.evaluate(() => document.getElementById("otc").value)) bad("fill typed into the one-time-code box");
  } catch (e) {
    bad("crashed: " + (e && e.stack || e));
  } finally {
    await browser.close();
  }
  process.stdout.write(JSON.stringify({ ok: !problems.length, problems }) + "\n");
})();
