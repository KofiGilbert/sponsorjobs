// What Maud can see (2026-12-23, ui/static/maud_screen.js). Run directly (node tests/js/test_maud_screen.js)
// or through tests/test_maud_knows_the_app.py.
//
// Part 1, pure (node): a control's label. Part 2, a real page in a headless Chromium: only what is
// on screen is read (not hidden, not scrolled away, not in another view), never the chat, a posting's
// text, the left bar, a job row or a contact link; a tile reads by its title; and an open modal dialog
// is the whole screen.
// Part 2 is skipped without playwright.
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const S = require(path.join(ROOT, "ui", "static", "maud_screen.js"));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || "assertion failed"); };
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((m || "not equal") + ": " + x + " !== " + y); };
const fake = (text, attrs) => ({ textContent: text, getAttribute: (k) => (attrs || {})[k] ?? null });

(async () => {
  // ================================================================== part 1: pure
  await test("a label is what the button says, its name when it is an icon", () => {
    eq(S.labelOf(fake("  Open   your resume → ")), "Open your resume →");
    eq(S.labelOf(fake("", { "aria-label": "Save" })), "Save");
    eq(S.labelOf(fake("⋮", { "aria-label": "More" })), "More");
    eq(S.labelOf(fake("", { title: "Download PDF" })), "Download PDF");
  });
  await test("data is never a label: addresses, numbers, long text, symbols alone", () => {
    eq(S.labelOf(fake("kofi@example.com")), "");
    eq(S.labelOf(fake("https://jobs.example.com/123")), "");
    eq(S.labelOf(fake("(312) 555-0100")), "");
    eq(S.labelOf(fake("Senior Data Analyst, Payments and Risk Platform Team Chicago Illinois")), "");
    eq(S.labelOf(fake("42")), "");
    eq(S.labelOf(fake("")), "");
  });

  // ================================================================== part 2: a real page
  let pw = null;
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) { pw = require(c); break; }
  }
  if (!pw) { console.log("skip the page checks: no playwright"); console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }

  const SRC = fs.readFileSync(path.join(ROOT, "ui", "static", "maud_screen.js"), "utf8");
  const PAGE = `<!doctype html><html><body style="margin:0">
    <aside class="sidebar"><button class="nav-item">Jobs</button></aside>
    <main>
      <section class="view is-active" id="view-jobs">
        <h1>Jobs</h1>
        <button class="feed-row" data-sid="g::1">Data Analyst Mercy Health</button>
        <div id="feedDetail"><h2>Data Analytics and AI Product Manager</h2>
          <button class="btn">Open your resume →</button>
          <button aria-label="Save"><svg width="10" height="10"></svg></button>
          <button disabled>Job closed</button>
          <button class="prep-tile"><span><span>01</span><span>Round 1 only</span></span><span>Five timed questions on camera, recorded and scored.</span><span>Start →</span><span hidden>Plan tag hidden</span></button>
          <div class="pz-jd"><a href="#x">Apply on our site now</a></div>
          <a href="mailto:hr@mercy.example">Email the recruiter</a>
          <button hidden>Hidden thing</button>
          <button style="display:none">Gone thing</button>
          <div style="height:3000px"></div>
          <button>Far below</button>
        </div>
        <div id="chatScroll"><div class="msg"><button>Chat button</button></div></div>
      </section>
      <section class="view" id="view-cvs" hidden><button>Other page button</button></section>
    </main>
    <div role="dialog" aria-modal="true" aria-labelledby="dh" id="dlg" style="position:fixed;top:40px;left:40px;width:400px;background:#fff" hidden>
      <h2 id="dh">Settings</h2><button>Sign out</button><button>Close settings</button>
    </div>
  </body></html>`;

  const browser = await pw.chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.setContent(PAGE);
  await page.addScriptTag({ content: SRC });

  await test("page: only what is on screen, with exact labels, never data or other views", async () => {
    const got = await page.evaluate(() => window.MaudScreen.describe(document, window));
    eq(got.dialog, "");
    eq(got.headings, ["Jobs", "Data Analytics and AI Product Manager"]);
    eq(got.controls, ["Open your resume →", "Save", "Job closed (off)", "Round 1 only"]);
  });
  await test("page: an open modal dialog is the whole screen", async () => {
    await page.evaluate(() => { document.getElementById("dlg").hidden = false; });
    const got = await page.evaluate(() => window.MaudScreen.describe(document, window));
    eq(got.dialog, "Settings");
    eq(got.controls, ["Sign out", "Close settings"]);
  });
  await browser.close();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
