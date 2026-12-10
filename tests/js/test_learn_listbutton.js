// Learn from your answers on Workday's select buttons (2026-12-03, Capital One / Gartner / Mass General
// Brigham, live: the person's answers to "Select One" buttons were never learned, so the next employer
// asked them again). Real headless Chromium, a made-up Workday-like step. Run by
// tests/test_learn_answers_js.py.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const KEY = "0123456789abcdef0123456789abcdef";   // the shell's key for the engine's console lines (page_world.js)
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8")
  + ";window.TailorAutofill.setChannel(" + JSON.stringify(KEY) + ");";
const assert = (c, m) => { if (!c) throw new Error(m); };

const Q1 = "Do you meet all of the Basic Qualifications for this role as specified in the job posting?";
const Q2 = "Are you related to a Senior Government Official?";
const field = (id, q) => `
  <div data-automation-id="formField-${id}"><label id="${id}-label" for="${id}">${q}<abbr>*</abbr></label>
    <button type="button" id="${id}" aria-haspopup="listbox" aria-controls="${id}-list" aria-label="${q} Select One Required">Select One</button>
    <ul role="listbox" id="${id}-list" hidden>
      <li role="option">Yes</li><li role="option">No</li></ul></div>`;
const PAGE = `<!doctype html><html><body>
  <ol><li data-automation-id="progressBarActiveStep">current step 3 of 6 Application Questions</li></ol>
  <h2>Application Questions</h2>${field("q1", Q1)}${field("q2", Q2)}
  <button type="button" data-automation-id="pageFooterNextButton" id="next">Save and Continue</button>
  <script>
    for (const b of document.querySelectorAll("button[aria-haspopup='listbox']")) {
      const list = document.getElementById(b.getAttribute("aria-controls"));
      b.addEventListener("click", () => { list.hidden = !list.hidden; });
      for (const o of list.querySelectorAll("[role='option']")) o.addEventListener("click", () => {
        b.textContent = o.textContent; b.setAttribute("aria-label", b.getAttribute("aria-label").replace(/ (Select One|Yes|No) Required$/, " " + o.textContent + " Required"));
        list.hidden = true; b.focus();
      });
    }
    document.getElementById("next").addEventListener("click", () => { document.body.innerHTML = "<h2>Voluntary Disclosures</h2>"; });
  </script></body></html>`;

(async () => {
  const b = await chromium.launch();
  try {
    const page = await b.newPage({ viewport: { width: 1000, height: 800 } });
    const lines = [];
    page.on("console", (m) => { const t = m.text(); if (t.startsWith("__sj_learn__" + KEY)) lines.push(JSON.parse(t.slice(("__sj_learn__" + KEY).length))); });
    await page.setContent(PAGE);
    await page.addScriptTag({ content: CORE });
    await page.evaluate(() => window.TailorAutofill.armLearn());
    // the person answers both select buttons, then presses the site's Save and Continue
    await page.click("#q1"); await page.click("#q1-list >> text=Yes");
    await page.click("#q2"); await page.click("#q2-list >> text=No");
    await page.click("#next");
    await page.waitForTimeout(300);
    const commit = lines.filter((l) => l.commit).pop();
    assert(commit, "a commit on Save and Continue " + JSON.stringify(lines));
    const got = Object.fromEntries(commit.items.map((x) => [x.question, x.value]));
    assert(got[Q1] === "Yes" && got[Q2] === "No", "both select-button answers, by their questions " + JSON.stringify(commit.items));
    const it = commit.items.find((x) => x.question === Q1);
    assert(it.kind === "listbutton" && it.options.includes("Yes") && it.options.includes("No"), "with its choices " + JSON.stringify(it));
    // the placeholder alone is never an answer
    await page.setContent(PAGE);
    await page.addScriptTag({ content: CORE });
    lines.length = 0;
    await page.evaluate(() => window.TailorAutofill.armLearn());
    await page.click("#q1"); await page.click("#q1");                 // opened and closed, nothing chosen
    await page.click("#next");
    await page.waitForTimeout(300);
    assert(!lines.some((l) => (l.items || []).length), "nothing learned from a 'Select One' " + JSON.stringify(lines));
  } finally { await b.close(); }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
