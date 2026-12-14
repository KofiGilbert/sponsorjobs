// The apply agent's final-Submit guard in a real page (extension/agent_view.js finalSubmit, used
// by its own click and by the shell): any submit, finish or send wording, and a form's own last
// submit control unless its words step through the form (Next, Continue). A sign-in form's
// button, a request for a code, and a step through the form are not the Submit.
"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..");
const AGENT = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

function findPlaywright() {
  const cands = [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                 path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")];
  for (const c of cands) { if (c && fs.existsSync(path.join(c, "package.json"))) return require(c); }
  throw new Error("playwright not found");
}

const PAGE = `<!doctype html><html><body>
<form id="steps"><label>First name <input name="f"></label>
  <button type="button" id="add">Add another</button><button id="next">Next</button></form>
<form id="final"><label>Why us? <textarea name="w"></textarea></label>
  <button type="button" id="upload">Upload</button><button id="apply">Apply</button></form>
<form id="words"><label>City <input name="c"></label>
  <button type="button" id="mine">Submit my application</button>
  <button type="button" id="arrow">Submit Application &rarr;</button>
  <button type="button" id="fin">Finish application</button>
  <button type="button" id="code">Send verification code</button></form>
<form id="signin"><label>Email <input name="e" type="email"></label>
  <label>Password <input name="p" type="password"></label><button id="signbtn">Submit</button></form>
<form id="hiddenonly"><input type="hidden" name="t" value="1"><button id="start">Apply now</button></form>
<input type="submit" id="loose" value="Go">
</body></html>`;

(async () => {
  const { chromium } = findPlaywright();
  const browser = await chromium.launch(process.env.SJ_CHROME ? { executablePath: process.env.SJ_CHROME } : {});
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    await page.evaluate(AGENT);
    await page.evaluate("window.TailorAgent.view({})");
    const idx = (id) => page.evaluate((i) => {
      const refs = window.TailorAgent.refs(); const el = document.getElementById(i);
      let n = refs.indexOf(el);
      if (n < 0) { refs.push(el); window.__tailorAgentRefs = refs; n = refs.length - 1; }
      for (let k = 0; k < 400; k++) if (window.TailorAgent.element(k) === el) return k;
      return -1;
    }, id);
    const final = async (id) => page.evaluate((i) => window.TailorAgent.finalSubmit(i), await idx(id));
    const want = { next: false, add: false, upload: false, apply: true, mine: true, arrow: true, fin: true,
                   code: false, signbtn: false, start: false, loose: false };
    for (const [id, w] of Object.entries(want)) assert((await final(id)) === w, id + " should be " + w);
    // the page's own click refuses the Submit and leaves it unclicked
    await page.evaluate(() => { window.__clicked = []; document.addEventListener("click", (e) => window.__clicked.push(e.target.id), true);
                                document.addEventListener("submit", (e) => e.preventDefault(), true); });
    const act = async (id) => page.evaluate((i) => window.TailorAgent.act({ op: "click", index: i }), await idx(id));
    const r = await act("apply");
    assert(r && r.ok === false && r.note === "submit-guard", "Apply refused " + JSON.stringify(r));
    const r2 = await act("arrow");
    assert(r2 && r2.note === "submit-guard", "Submit Application arrow refused " + JSON.stringify(r2));
    const r3 = await act("next");
    assert(r3 && r3.note !== "submit-guard", "Next is clicked " + JSON.stringify(r3));
    const clicked = await page.evaluate(() => window.__clicked);
    assert(!clicked.includes("apply") && !clicked.includes("arrow") && clicked.includes("next"), "clicks " + clicked);
    console.log("final submit guard ok");
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
