// The pane's preload tells the shell of a new-tab link pressed on the page (2026-12-14, The Home
// Depot: the person pressed the job page's Apply, a target=_blank link, and the application opened
// in a small window of its own over the job page; the owner then had two copies and asked which one
// to sign in to). In headless Chromium with made-up pages; run by tests/test_dead_click.py.
//   1. a real press on a new-tab link on the job page: its address, jobStage true;
//   2. the same on a page that shows an application form: jobStage false (a window from a held
//      form still gets its own small window);
//   3. a page script's click, and a link that opens in the same tab: nothing.
"use strict";
const fs = require("fs");
const path = require("path");
const SHELL = path.join(__dirname, "..", "..", "shell-electron");
const assert = (c, m) => { if (!c) throw new Error(m); };

function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(SHELL, "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  return null;
}
const APPLY = "https://employer.wd5.myworkdayjobs.example/en-US/careers/job/123/apply";
const PRIVACY = "https://www.employer.example/privacy";
// the page keeps the press from opening anything in the test browser
const HOLD = "<script>document.addEventListener('click', (e) => { if (e.target.closest('a')) e.preventDefault(); });</script>";
const JOB_PAGE = "<!doctype html><html><body><div role='search'><input type='text' aria-label='Keyword'><input type='text' aria-label='Location'></div>"
  + "<input type='search' aria-label='Search jobs'><h1>Senior Analyst</h1><p>Atlanta, GA. Full time.</p>"
  + "<a id='apply' href='" + APPLY + "' target='_blank' style='display:inline-block;padding:10px'>Apply</a>"
  + "<a id='same' href='" + APPLY + "' style='display:inline-block;padding:10px'>Apply here</a>" + HOLD + "</body></html>";
const FORM_PAGE = "<!doctype html><html><body><h1>My Information</h1><label>First Name <input type='text'></label>"
  + "<label>Last Name <input type='text'></label><a id='privacy' href='" + PRIVACY + "' target='_blank' style='display:inline-block;padding:10px'>Privacy</a>"
  + HOLD + "</body></html>";

(async () => {
  const pw = findPlaywright();
  if (!pw) { console.log("skipped: no playwright"); return; }
  const pre = fs.readFileSync(path.join(SHELL, "pane_preload.js"), "utf8");
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage();
    const links = () => page.evaluate("window.__sjPaneLinks || []");
    // 1. the job page's new-tab Apply, a real press
    await page.setContent(JOB_PAGE);
    await page.evaluate(pre);
    await page.evaluate("window.__sjPaneLinks = []");
    await page.click("#apply");
    let got = await links();
    assert(got.length >= 1 && got.every((d) => d.href === APPLY && d.jobStage === true),
           "the Apply link's address, on the job page (a search box is no form): " + JSON.stringify(got));
    // 3. a page script's click and a same-tab link: nothing
    await page.setContent(JOB_PAGE);
    await page.evaluate(pre);
    await page.evaluate("window.__sjPaneLinks = []");
    await page.evaluate(() => document.getElementById("apply").click());
    await page.click("#same");
    got = await links();
    assert(!got.length, "never a page script's click, never a same-tab link: " + JSON.stringify(got));
    // 2. a page that shows an application form
    await page.setContent(FORM_PAGE);
    await page.evaluate(pre);
    await page.evaluate("window.__sjPaneLinks = []");
    await page.click("#privacy");
    got = await links();
    assert(got.length >= 1 && got.every((d) => d.href === PRIVACY && d.jobStage === false), "a form is shown: no job stage " + JSON.stringify(got));
  } finally { await browser.close(); }
  console.log("pane link ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
