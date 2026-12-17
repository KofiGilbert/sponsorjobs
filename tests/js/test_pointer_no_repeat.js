// (2026-12-14, Kofi: "The bubble and the cursor are all saying the same thing making the page look
// plenty with text, can we remove one?") When nothing on the page needs the person, Maud's bubble
// (or the bar with Maud off) says "All filled. Check it, then press Save and Continue", and the
// pointer rests ON the page's own button with NO words: the arrow points at it, the button shows its
// own words. Checked for the three ends where the pointer rests on the page's button:
//   * the person answers the last field left (needsNext): the bar hears the button, the pointer is bare;
//   * a run's end with nothing left (guideEnd) on a middle page and on the last page;
//   * a job page's Apply (the start of the application).
// The bar's line is app.js's own guideLine / allFilledLine, run under node. Real headless Chromium,
// made-up data. Run by tests/test_pointer_no_repeat.py.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const KEY = "0123456789abcdef0123456789abcdef";
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8")
  + ";window.TailorAutofill.setChannel(" + JSON.stringify(KEY) + ");";
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

// the bar's line, cut out of app.js (English fallbacks for T)
const APP = fs.readFileSync(path.join(ROOT, "ui", "static", "app.js"), "utf8");
const bar = new Function("FILL_CTX", "const T = (k, f) => f;\n"
  + APP.slice(APP.indexOf("  function guideLine(r) {"), APP.indexOf("  let GUIDE_MSG = null;"))
  + "\nreturn { guideLine, allFilledLine };")({ company: "" });

const FORM = (hear, button) => `<form onsubmit="return false">
  <div><label for="fn">Given Name(s) *</label><input id="fn" required value="Avery"></div>
  <div><label for="hear">How Did You Hear About Us? *</label><select id="hear" required>
    <option value="">Select One</option><option ${hear ? "selected" : ""}>Career Builder</option><option>LinkedIn</option></select></div>
  <button type="button" id="back">Back</button> <button type="button" id="btn">${button}</button>
</form>`;
const JOB = `<h1>Made-up role</h1><p>About the job.</p><button type="button" id="btn">Apply</button>`;

async function open(browser, html) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const told = [];
  page.on("console", (m) => { const t = m.text(); if (t.startsWith("__sj_needs__" + KEY)) told.push(JSON.parse(t.slice(("__sj_needs__" + KEY).length))); });
  await page.setContent(html);
  await page.evaluate(CORE); await page.evaluate(POINTER);
  await page.evaluate(() => {
    window.__clicks = 0;
    for (const b of document.querySelectorAll("button")) b.addEventListener("click", () => { window.__clicks++; });
    window.TailorAutofill.armSubmitGuard();
  });
  const js = (e) => page.evaluate(`(async () => (${e}))()`);
  return { page, told, js };
}
// the pointer now: its words, whether its word tag shows, and whether it rests ON #btn
const pointer = (page) => page.evaluate(() => {
  const st = window.TailorPointer.state(), t = window.TailorPointer.target();
  const r = document.getElementById("btn").getBoundingClientRect();
  const host = document.querySelector("[data-sj-pointer]");
  const tag = host && host.shadowRoot && host.shadowRoot.querySelector(".t");
  return { label: st ? st.label : null, side: st && st.side,
           tagShown: !!tag && getComputedStyle(tag).display !== "none" && !!tag.textContent,
           on: !!t && Math.abs(t.left - r.left) < 1 && Math.abs(t.top - r.top) < 1 && Math.abs(t.width - r.width) < 1 };
});
const END = "(async () => { const T = window.TailorAutofill; const gate = T.verifyAndMark(); await T.tidyMenus(); return { gate, end: await T.guideEnd() }; })()";
const bare = (p, what) => assert(p.on && p.label === "" && !p.tagShown,
  what + ": the pointer rests ON the button with no words " + JSON.stringify(p));

(async () => {
  const browser = await chromium.launch();
  try {
    // ---- the person answers the last field left: the bar says it, the pointer only points ---------
    {
      const { page, told, js } = await open(browser, FORM(false, "Save and Continue"));
      await js("window.TailorAutofill.leftover()");
      const { end } = await js(END);
      assert(end.where === "needs" && end.n === 1, "one left for the person " + JSON.stringify(end));
      await page.selectOption("#hear", "Career Builder");
      await page.waitForTimeout(1800);
      const last = told[told.length - 1];
      assert(last && last.n === 0 && last.button === "Save and Continue", "the bar hears the page's own button " + JSON.stringify(told));
      // what Maud's bubble (or the bar) says now (app.js onNeeds: allFilledLine(d.button))
      const line = bar.allFilledLine(last.button);
      assert(line === "I filled it all. Check it, then press Save and Continue", "the bubble keeps its sentence: " + line);
      bare(await pointer(page), "after the last answer");
      assert((await page.evaluate("window.__clicks")) === 0, "never pressed");
      await page.close();
    }

    // ---- a run's end with nothing left, on a middle page and on the last page ------------------------
    for (const [words, kind] of [["Save and Continue", "next"], ["Submit application", "submit"]]) {
      const { page, js } = await open(browser, FORM(true, words));
      const { gate, end } = await js(END);
      await page.waitForTimeout(900);
      assert(gate.needs === 0 && end.where === kind && end.button === words, "the end is the page's own button " + JSON.stringify({ gate, end }));
      const line = bar.guideLine({ filled: 2, guide: Object.assign({ verified: 2, needs: 0 }, end) });
      assert(line === "I filled it all. Check it, then press " + words, "the bubble keeps its sentence: " + line);
      bare(await pointer(page), "the end on " + words);
      assert((await page.evaluate("window.__clicks")) === 0, "never pressed");
      await page.close();
    }

    // ---- a job page: the bar says "Click Apply to start", the pointer only points at Apply ----------
    {
      const { page, js } = await open(browser, JOB);
      const { end } = await js(END);
      await page.waitForTimeout(900);
      assert(end.where === "start" && end.button === "Apply", "the job page's Apply " + JSON.stringify(end));
      const line = bar.guideLine({ filled: 0, guide: Object.assign({ verified: 0, needs: 0 }, end) });
      assert(line === "This is the job page. Click Apply to start your application", "the bar says what to do: " + line);
      bare(await pointer(page), "the job page's Apply");
      await page.close();
    }
  } finally {
    await browser.close();
  }
  process.stdout.write("ok\n");
})().catch((e) => { process.stdout.write(String(e && e.stack || e) + "\n"); process.exit(1); });
