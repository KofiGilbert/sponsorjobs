// A site's own pop-up while the app drives the pane (2026-12-12, Chewy: "You have Uploaded Resume
// Successfully. OK" stopped the fill for good). site_dialog.decide, and the same protocol path main.js
// uses (Page.enable, Page.javascriptDialogOpening, Page.handleJavaScriptDialog) in real headless
// Chromium: a notice gets OK and the page goes on; a question is never answered by the app.
// Run by tests/test_site_dialog.py.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
const { decide, quote } = require(path.join(ROOT, "shell-electron", "site_dialog.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}

// the decision
assert(decide({ type: "alert" }, true) === "ok", "a notice during the app's work: OK");
assert(decide({ type: "confirm" }, true) === "person", "a question is the person's");
assert(decide({ type: "prompt" }, true) === "person", "a prompt is the person's");
assert(decide({ type: "beforeunload" }, true) === "leave", "Leave site? has its own handler");
assert(decide({ type: "alert" }, false) === "leave", "nothing while the person drives");
assert(quote({ message: "You have Uploaded Resume\n  Successfully." }) === "You have Uploaded Resume Successfully.", "the words, on one line");

// the wiring in main.js: every debugger session on the pane watches for pop-ups
const MAIN = fs.readFileSync(path.join(ROOT, "shell-electron", "main.js"), "utf8");
const acq = MAIN.slice(MAIN.indexOf("function acquireDebugger(wc)"), MAIN.indexOf("function acquireDebugger(wc)") + 700);
assert(/watchSiteDialogs\(wc, dbg\)/.test(acq), "acquireDebugger watches the site's pop-ups");
assert(/Page\.javascriptDialogOpening/.test(MAIN) && /Page\.handleJavaScriptDialog/.test(MAIN) && /Page\.enable/.test(MAIN), "the protocol calls are there");

(async () => {
  const { chromium } = findPlaywright();
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    // a raw protocol session like the pane's debugger: Playwright's own dialog handling stays out of it
    const cdp = await ctx.newCDPSession(page);
    const seen = [];
    let driving = true;
    cdp.on("Page.javascriptDialogOpening", (p) => {
      const act = decide(p, driving);
      seen.push(act + ":" + p.type);
      if (act === "ok") cdp.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
    });
    await cdp.send("Page.enable");
    page.on("dialog", () => {});        // Playwright must not answer for us: leave the dialog to the session
    await page.setContent(`<button id="up">Upload</button><button id="rm">Remove</button><p id="s">waiting</p>
      <script>
        document.getElementById("up").onclick = () => { setTimeout(() => { alert("You have Uploaded Resume Successfully."); document.getElementById("s").textContent = "after notice"; }, 50); };
        document.getElementById("rm").onclick = () => { setTimeout(() => { document.getElementById("s").textContent = confirm("Remove this file?") ? "removed" : "kept"; }, 50); };
      </script>`);
    await cdp.send("Runtime.evaluate", { expression: "document.getElementById('up').click()" });
    await new Promise((r) => setTimeout(r, 600));
    const after = await cdp.send("Runtime.evaluate", { expression: "document.getElementById('s').textContent", returnByValue: true });
    assert(after.result.value === "after notice", "the page went on after the notice: " + JSON.stringify(after.result));
    assert(seen.includes("ok:alert"), "the notice got OK: " + seen);

    // a question: the app never answers; the page waits for the person
    await cdp.send("Runtime.evaluate", { expression: "document.getElementById('rm').click()" });
    await new Promise((r) => setTimeout(r, 600));
    assert(seen.includes("person:confirm"), "the question was seen and left: " + seen);
    // the person answers it (here: the test, as the person)
    await cdp.send("Page.handleJavaScriptDialog", { accept: false });
    await new Promise((r) => setTimeout(r, 200));
    const kept = await cdp.send("Runtime.evaluate", { expression: "document.getElementById('s').textContent", returnByValue: true });
    assert(kept.result.value === "kept", "the person's answer stands: " + JSON.stringify(kept.result));
    console.log("ok");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
