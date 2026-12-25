// (2026-12-12) The item's plain name beside the pointer: a long notice is "the terms" or "the
// privacy notice", but a question keeps its own words (a non-compete question was called "the
// terms"). Run by tests/test_short_name.py.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };
const NONCOMPETE = "Do you have any restrictive covenants (non-compete, non-solicitation, confidentiality agreement) with either your current or any prior employer?";
const TERMS = "I have read and agree to the terms and conditions of this application and acknowledge that the information I provide is accurate";
// (2026-12-14, Primerica) the export-control question opens with its notice: named by its question
const EXPORT = "Certain positions may involve access to information and technology subject to export controls under U.S. law. Are you a citizen, national, or resident of Cuba, Iran, North Korea, Syria, or the Crimea region?";
const BANK = "Please describe any previous employment with U.S. Bank or its affiliates, including the dates and the roles you held there?";
const PRIVACY = "I acknowledge that I have read the privacy notice describing how my personal information will be processed by the company";
(async () => {
  const b = await chromium.launch();
  try {
    const page = await b.newPage();
    await page.setContent(`<form>
      <label for="q1">${NONCOMPETE} *</label><select id="q1"><option>Select...</option><option>Yes</option><option>No</option></select>
      <label><input type="checkbox" id="q2"> ${TERMS}</label>
      <label><input type="checkbox" id="q3"> ${PRIVACY}</label>
      <label for="q4">Email</label><input id="q4">
      <label for="q5">${EXPORT} *</label><select id="q5"><option>Select One</option><option>Yes</option><option>No</option></select>
      <label for="q6">${BANK}</label><input id="q6">
    </form>`);
    await page.addScriptTag({ content: CORE });
    const got = await page.evaluate(() => ["q1", "q2", "q3", "q4", "q5", "q6"].map((id) => window.TailorAutofill.shortName(document.getElementById(id))));
    assert(got[0] !== "the terms" && /^Do you have any restrictive covenants/.test(got[0]) && got[0].endsWith("..."), "question keeps its words: " + got[0]);
    assert(got[1] === "the terms", "terms box: " + got[1]);
    assert(got[2] === "the privacy notice", "privacy box: " + got[2]);
    assert(got[3] === "Email", "short label: " + got[3]);
    // (2026-12-24, TMEIC) the asking sentence whole when it fits in 100 characters
    assert(got[4] === "Are you a citizen, national, or resident of Cuba, Iran, North Korea, Syria, or the Crimea region?", "named by its question: " + got[4]);
    assert(/^Please describe any previous employment with U\.S\. Bank/.test(got[5]), "U.S. is no sentence end: " + got[5]);
    // the finish's hand-back names it the same way (shell-electron/agent.js)
    const { askOf } = require(path.join(ROOT, "shell-electron", "agent.js"));
    assert(/^Are you a citizen, national, or resident of Cuba.*\?$/.test(askOf(EXPORT)), "hand-back: " + askOf(EXPORT));
    assert(askOf(BANK) === BANK && askOf("Email") === "Email", "kept: " + askOf(BANK));
    console.log("ok");
  } finally { await b.close(); }
})().catch((e) => { console.log("FAIL " + e.message); process.exit(1); });
