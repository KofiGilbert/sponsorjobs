// (2026-12-14) The app's own Enter never sends a form. With the submit guard armed (the app is
// filling), a TRUSTED Enter carrying the Enter character (the CDP key the shell sends, e.g. the
// Workday list search in shell-electron/wd_input.js) in any one-line box of a form, a site's list
// box (role=combobox, aria-autocomplete, an open list) included, does not send the form and does
// not click its default button, while the site's own keydown handler still gets the Enter.
// Without the guard the browser's own rule is untouched. Real headless Chromium on
// tests/fixtures/forms/enter_guard.html. Run by tests/test_enter_never_submits.py.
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
const PAGE = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "enter_guard.html");
const assert = (c, m) => { if (!c) throw new Error(m); };

const KEY = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
async function trustedEnter(cdp) {
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyDown", text: "\r", unmodifiedText: "\r" }, KEY));
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, KEY));
}
async function press(guard, id) {
  const p = await browser.newPage();
  const cdp = await p.context().newCDPSession(p);
  await p.goto(PAGE);
  await p.evaluate(CORE);
  if (guard) await p.evaluate("window.TailorAutofill.armSubmitGuard()");
  await p.focus("#" + id);
  await trustedEnter(cdp);
  await p.waitForTimeout(60);
  const r = await p.evaluate(`({ subs: window.__subs, clicks: window.__clicks, keydown: window.__keydowns[${JSON.stringify(id)}] })`);
  await p.close();
  return r;
}

let browser;
(async () => {
  browser = await chromium.launch();
  const fails = [];
  for (const id of ["combo", "auto", "plain", "tick"]) {
    const r = await press(true, id);
    if (r.subs !== 0 || r.clicks !== 0) fails.push(`${id}: guarded Enter sent the form ${JSON.stringify(r)}`);
    if (r.keydown !== 1) fails.push(`${id}: the site's own keydown Enter did not run ${JSON.stringify(r)}`);
  }
  // the person's own typing on a page the app is not filling: the browser's rule, untouched
  for (const id of ["combo", "plain"]) {
    const r = await press(false, id);
    if (r.subs !== 1 || r.clicks !== 1 || r.keydown !== 1) fails.push(`${id}: unguarded Enter changed ${JSON.stringify(r)}`);
  }
  await browser.close();
  assert(fails.length === 0, fails.join("\n"));
  console.log("ok");
})().catch(async (e) => { console.error(e && e.stack || e); try { await browser.close(); } catch (x) { /* gone */ } process.exit(1); });
