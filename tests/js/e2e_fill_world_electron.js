// The fill engine's own world in a REAL Electron (shell-electron/page_world.js), on a page that
// tries to reach it. Run with the Electron binary: electron tests/js/e2e_fill_world_electron.js
// (tests/test_fill_world.py). Prints "fill world ok" and exits 0, else the failure and exits 1.
//   * the page's own window.TailorAutofill gets no call; an element named TailorAgent is not the
//     app's TailorAgent; the app's engine is invisible to the page;
//   * a React-style box (an instance value setter and a value tracker, as React keeps them) filled
//     by the engine from its world fires the page's onChange with the new value;
//   * console lines: the engine's carry the key and are told apart; the page's (bare or with a
//     guessed key) are not;
//   * the DevTools context of the app's world is found, and a file input reached through it takes
//     a file (the resume upload path).
"use strict";
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..");
const pageWorld = require(path.join(ROOT, "shell-electron", "page_world.js"));
const CORE = pageWorld.engineSource(fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8"));

const PAGE = `<!doctype html><html><body>
<form onsubmit="return false">
<label for="first">First name</label><input id="first" name="first_name">
<label for="cv">Resume</label><input id="cv" type="file">
<button type="submit" id="send">Submit application</button>
</form>
<div id="TailorAgent"></div>
<script>
  window.__pageCalls = [];
  window.TailorAutofill = new Proxy({}, { get: (t, k) => (...a) => { window.__pageCalls.push(String(k)); return null; } });
  // React keeps the value it last saw in a tracker set by an instance setter; its onChange runs
  // only when the input event finds the box's value different from the tracker's
  const el = document.getElementById("first");
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  let tracked = "";
  Object.defineProperty(el, "value", { configurable: true, get() { return desc.get.call(this); }, set(v) { tracked = String(v); desc.set.call(this, v); } });
  window.onChanges = [];
  el.addEventListener("input", () => { const now = desc.get.call(el); if (now !== tracked) { tracked = now; window.onChanges.push(now); } });
  setInterval(() => { for (const k of ["", "0123456789abcdef0123456789abcdef"]) console.debug("__sj_snapshot__" + k + '{"items":[{"question":"q","value":"Yes"}]}'); }, 100);
</script></body></html>`;

app.commandLine.appendSwitch("use-mock-keychain");
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "sj-fill-world-ud-")));
const fail = (m) => { process.stdout.write("FAIL " + m + "\n"); app.exit(1); };
app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sj-fill-world-"));
  try {
    const file = path.join(tmp, "page.html");
    fs.writeFileSync(file, PAGE);
    const cv = path.join(tmp, "Resume.pdf");
    fs.writeFileSync(cv, "%PDF-1.4\n%%EOF\n");
    const w = new BrowserWindow({ show: false, width: 900, height: 700 });
    const wc = w.webContents;
    const lines = [];
    wc.on("console-message", (e) => lines.push(e && e.message !== undefined ? e.message : ""));
    await w.loadFile(file);
    pageWorld.bind(wc);
    await wc.executeJavaScript(CORE, true);
    // engine and page apart
    const world = await wc.executeJavaScript("({ engine: typeof window.TailorAutofill.extractForm, agent: typeof window.TailorAgent })", true);
    if (world.engine !== "function" || world.agent !== "undefined") return fail("the app's world: " + JSON.stringify(world));
    const pageSide = await wc.executeJavaScriptInIsolatedWorld(0, [{ code: "typeof window.TailorAutofill.extractForm" }]).catch(() => null);
    // world 0 is the page's own: there TailorAutofill is the page's proxy (every key a function)
    if (pageSide !== "function") return fail("the page's world: " + pageSide);
    // a React-style box filled from the app's world
    const filled = await wc.executeJavaScript(`(() => { const T = window.TailorAutofill; const f = T.extractForm({});
      const ref = f.find((x) => /first/i.test(x.label)).ref; T.applyOps([{ ref, op: "fill", text: "Ama" }]);
      return document.getElementById("first").value; })()`, true);
    const changes = await wc.executeJavaScriptInIsolatedWorld(0, [{ code: "JSON.stringify(window.onChanges)" }]);
    if (filled !== "Ama" || !JSON.parse(changes).includes("Ama")) return fail("React-style box: " + filled + " " + changes);
    // the engine's own line: a snapshot on the person's (trusted) Submit
    await wc.executeJavaScript("window.TailorAutofill.armSubmitSnapshot()", true);
    // the page's own click on Submit (a script's) is not the person's: no snapshot
    await wc.executeJavaScriptInIsolatedWorld(0, [{ code: "document.getElementById('send').click(); 0" }]);
    await new Promise((res) => setTimeout(res, 300));
    if (lines.some((m) => pageWorld.said("snapshot", m) !== null)) return fail("a script's click took a snapshot");
    const r = await wc.executeJavaScript("(() => { const b = document.getElementById('send').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()", true);
    w.showInactive();
    await new Promise((res) => setTimeout(res, 300));
    wc.sendInputEvent({ type: "mouseDown", x: Math.round(r.x), y: Math.round(r.y), button: "left", clickCount: 1 });
    wc.sendInputEvent({ type: "mouseUp", x: Math.round(r.x), y: Math.round(r.y), button: "left", clickCount: 1 });
    await new Promise((res) => setTimeout(res, 700));
    const ours = lines.map((m) => pageWorld.said("snapshot", m)).filter((x) => x !== null);
    const pages = lines.filter((m) => /^__sj_snapshot__/.test(m) && pageWorld.said("snapshot", m) === null);
    if (ours.length < 1 || !pages.length) return fail("lines: ours " + ours.length + ", page's " + pages.length);
    const pageCalls = await wc.executeJavaScriptInIsolatedWorld(0, [{ code: "JSON.stringify(window.__pageCalls)" }]);
    if (pageCalls !== "[]") return fail("the page's TailorAutofill was called: " + pageCalls);
    // the app's world through DevTools: a file input takes the resume
    wc.debugger.attach("1.3");
    try {
      await wc.debugger.sendCommand("DOM.enable");
      const ev = await pageWorld.evaluate(wc, { expression: "document.getElementById('cv')" });
      const objectId = ev && ev.result && ev.result.objectId;
      if (!objectId) return fail("no context for the app's world");
      await wc.debugger.sendCommand("DOM.setFileInputFiles", { objectId, files: [cv] });
    } finally { wc.debugger.detach(); }
    const n = await wc.executeJavaScript("document.getElementById('cv').files.length", true);
    if (n !== 1) return fail("the file input holds " + n);
    process.stdout.write("fill world ok\n");
    app.exit(0);
  } catch (e) {
    fail(String(e && e.stack || e));
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* fine */ }
  }
});
