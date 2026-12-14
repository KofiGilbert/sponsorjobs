// (2026-12-12, Walmart) the email-first step: a terms box the site does not mark required is one to
// tick, and the line names the step's own button ("Continue"), never a "Next" the page does not have.
// Run by tests/test_email_step_words.py.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const MAIN = fs.readFileSync(path.join(ROOT, "shell-electron", "main.js"), "utf8");
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "email_terms.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
// the shell's own line, as main.js has it
const src = MAIN.slice(MAIN.indexOf("function emailStepLine("), MAIN.indexOf("\n}\n", MAIN.indexOf("function emailStepLine(")) + 2);
const emailStepLine = new Function(src + "; return emailStepLine;")();

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  for (const [q, tick, button] of [["", true, "Continue"], ["?alerts", false, "Next"]]) {
    await p.goto(FIX + q);
    await p.evaluate(CORE);
    const es = await p.evaluate(() => window.TailorAutofill.emailStep());
    assert(es && es.tick === tick && es.button === button, q + ": " + JSON.stringify(es));
  }
  await b.close();
  assert(emailStepLine({ state: "typed", tick: true, button: "Continue" }) === "Tick the check box and press Continue. I'll fill the form after.", "typed line");
  assert(emailStepLine({ state: "self", button: "Continue" }) === "Fill in your email and press Continue. I'll fill the form after.", "self line");
  assert(emailStepLine({ state: "typed", tick: false }) === "Press Next. I'll fill the form after.", "no button read: Next");
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
