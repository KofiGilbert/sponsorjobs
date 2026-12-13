// Chewy's job page on Phenom (saved 2026-12-11): the end line said "press Browse Categories", a footer
// link read as an upload button by guestPath. An upload control is part of the form, never the page's
// footer, menu or banner. Real headless Chromium, the saved page offline. Run by
// tests/test_chewy_no_footer_upload.py.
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
const PAGE = fs.readFileSync(path.join(ROOT, "tests", "fixtures", "careersite", "chewy_phenom_job.html"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.route("**/*", (r) => r.request().url().startsWith("https://careers.chewy.example/") ? r.fulfill({ status: 200, contentType: "text/html", body: PAGE }) : r.abort());
    await page.goto("https://careers.chewy.example/us/en/job/R123/business-intelligence-analyst-ii", { waitUntil: "domcontentloaded" });
    // offline the page has no stylesheet: show its footer the way the live page does
    await page.addStyleTag({ content: "footer, footer * { display: block !important; visibility: visible !important; opacity: 1 !important; height: auto !important; width: auto !important; position: static !important; overflow: visible !important; }" });
    await page.addScriptTag({ content: CORE });
    const shown = await page.evaluate(() => [...document.querySelectorAll("a, button")].filter((b) => /browse categories/i.test(b.innerText || "")).length);
    assert(shown > 0, "the saved page shows its Browse Categories link");
    const g = await page.evaluate(() => window.TailorAutofill.guestPath());
    assert(!g || !/browse/i.test(g.button || ""), "the footer link is no upload control: " + JSON.stringify(g));
    assert(!g || !g.choice, "no first-time choice on a plain job page: " + JSON.stringify(g));
    const pt = await page.evaluate(() => window.TailorAutofill.uploadButtonPoint ? window.TailorAutofill.uploadButtonPoint("resume") : null);
    assert(!pt || !/browse/i.test(pt.text || ""), "the chooser never presses the footer link: " + JSON.stringify(pt));
    // a real form's Browse button still counts
    await page.setContent(`<!doctype html><body><footer><a href="/c">Browse Categories</a></footer>
      <h2>First time here?</h2><form><button type="button">Browse</button><input type="file" style="display:none"></form></body>`);
    await page.addScriptTag({ content: CORE });
    const g2 = await page.evaluate(() => window.TailorAutofill.guestPath());
    assert(g2 && g2.button === "Browse", "a form's Browse button is still the upload: " + JSON.stringify(g2));
    console.log("ok");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
