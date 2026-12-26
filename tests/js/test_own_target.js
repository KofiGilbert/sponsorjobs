// A real press or key reaches only the page's own controls (shell-electron/own_target.js), in a
// real headless Chromium. Run by tests/test_own_target.py.
"use strict";
const path = require("path"), http = require("http"), assert = require("assert");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const SHELL = path.join(__dirname, "..", "..", "shell-electron");
const T = require(path.join(SHELL, "own_target.js"));
const K = require(path.join(SHELL, "fill_keys.js"));
const S = require(path.join(SHELL, "signin_auto.js"));
const WD = require(path.join(SHELL, "wd_input.js"));

const BOX = "display:block;width:300px;height:100px;box-sizing:border-box;margin:0;border:0";
const serve = (fn) => new Promise((res) => { const s = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(fn(q.url)); }).listen(0, "127.0.0.1", () => res(s)); });
const IN = `<body style="margin:0"><input id="i" style="${BOX}">`;

(async () => {
  const other = await serve(() => `<body style="margin:0"><input id="o" autofocus style="${BOX}" oninput="document.title=this.value">`);
  const far = "http://localhost:" + other.address().port + "/";
  const page1 = `<!doctype html><body style="margin:0;height:4000px"><div style="height:1500px"></div>
    <input id="plain" style="${BOX}"><div id="shut" style="${BOX}"></div><iframe id="same" src="/in" style="${BOX}"></iframe>
    <iframe id="far" src="${far}" style="${BOX}"></iframe><div id="shutown" style="${BOX}"></div><div id="open" style="${BOX}"></div>
    <script>document.getElementById("shut").attachShadow({ mode: "closed" }).innerHTML = '<iframe src="${far}" style="${BOX}"></iframe>';
    document.getElementById("shutown").attachShadow({ mode: "closed" }).innerHTML = '<input style="${BOX}">';
    document.getElementById("open").attachShadow({ mode: "open" }).innerHTML = '<iframe src="/in" style="${BOX}"></iframe>';</script>`;
  // a sign-in form and a Workday-like box, each with another site's frame drawn over its box
  const over = (id) => `<div id="cover" style="position:absolute;left:0;top:0;width:300px;height:100px"></div>
    <script>const s = document.getElementById("cover").attachShadow({ mode: "closed" }); s.innerHTML = '<iframe src="${far}" style="${BOX}"></iframe>'; window.__f = s.firstChild;</script>`;
  const site = await serve((u) => u === "/in" ? IN : u === "/over" ? `<!doctype html><body style="margin:0"><input id="b" data-sj-signin="pass" data-tailor-ref="b" style="${BOX}">${over()}` : page1);
  const b = await chromium.launch();
  try {
    const page = await b.newPage({ viewport: { width: 800, height: 700 } });
    await page.goto("http://127.0.0.1:" + site.address().port + "/");
    await page.evaluate(() => scrollTo(0, 1500));
    await page.waitForTimeout(300);
    const cdp = await page.context().newCDPSession(page);
    const io = { js: (e) => page.evaluate(e), send: (m, p) => cdp.send(m, p || {}) };
    const at = async (y) => T.ownPoint(io, 50, y);
    assert.strictEqual(await at(50), true, "the page's box");
    assert.strictEqual(await at(150), false, "another site's frame in a closed shadow root");
    assert.strictEqual(await at(250), true, "a box in a same-origin frame");
    assert.strictEqual(await at(350), false, "another site's frame");
    assert.strictEqual(await at(450), true, "the page's own box in a closed shadow root");
    assert.strictEqual(await at(550), true, "a same-origin frame in an open shadow root");
    assert.strictEqual(await T.ownPoint(io, 50, 5000), false, "outside the page");
    assert.strictEqual(await T.ownPoint({ js: io.js, send: async () => ({}) }, 50, 50), false, "nothing certain");
    // the focus
    await page.focus("#plain"); assert.strictEqual(await T.ownFocus(io.js), true, "the page's box has the focus");
    await page.evaluate(() => document.getElementById("same").contentDocument.getElementById("i").focus()); assert.strictEqual(await T.ownFocus(io.js), true, "a same-origin frame's box");
    await page.evaluate(() => document.getElementById("far").focus()); assert.strictEqual(await T.ownFocus(io.js), false, "another site's frame has the focus");
    await page.evaluate(() => { const d = document.getElementById("shutown"); d.tabIndex = 0; d.focus(); }); assert.strictEqual(await T.ownFocus(io.js), true, "a part of the page made to take the focus");

    // every way the shell presses or types: nothing goes to a frame of another site over the box
    await page.goto("http://127.0.0.1:" + site.address().port + "/over");
    await page.waitForTimeout(300);
    const sent = [];
    const send = (m, p) => { if (/^Input\./.test(m)) sent.push(m + ":" + (p.type || "")); return cdp.send(m, p || {}); };
    const drv = { evalJs: (e) => /searchTarget/.test(e) ? { x: 50, y: 50, w: 300 } : /TailorAutofill/.test(e) ? { open: false } : page.evaluate(e), send };
    await K.searchPicks(drv, [{ ref: "b", kind: "field", want: ["x"], queries: ["x"], label: "L" }], { resultsMs: 1, claimMs: 50 });
    assert.deepStrictEqual(sent, [], "a list search");
    const wc = { isDestroyed: () => false, executeJavaScript: (e) => page.evaluate(e), debugger: { sendCommand: send } };
    const w = WD.cdpDriver(wc, {});
    await w.click(50, 50); await w.down(50, 50); await w.up(50, 50);
    assert.deepStrictEqual(sent, [], "a press on a list");
    await page.evaluate(() => window.__f.focus());
    await w.key("a"); await w.insert("abc");
    assert.deepStrictEqual(sent, [], "keys while another site's frame has the focus");
    assert.strictEqual(await S.typeInto({ evalJs: (e) => page.evaluate(e), send }, "pass", "made-up"), false, "a sign-in box under a frame");
    assert.deepStrictEqual(sent, [], "a sign-in");
    // the same box with nothing over it: typed; a focus that moves away mid-word stops it
    await page.evaluate(() => { document.getElementById("cover").style.pointerEvents = "none"; });
    assert.strictEqual(await S.typeInto({ evalJs: (e) => page.evaluate(e), send }, "pass", "made-up"), true, "a clear sign-in box");
    assert.strictEqual(await page.evaluate(() => document.getElementById("b").value), "made-up");
    await page.evaluate(() => { const i = document.getElementById("b"); i.value = ""; i.addEventListener("input", () => { if (i.value.length === 3) window.__f.focus(); }); });
    assert.strictEqual(await S.typeInto({ evalJs: (e) => page.evaluate(e), send }, "pass", "made-up"), false, "the focus moved");
    await page.waitForTimeout(100);
    const heard = await Promise.all(page.frames().map((f) => f.evaluate(() => document.title)));
    assert.ok(heard.every((t) => !t), "nothing typed into the other site: " + heard);
  } finally { await b.close(); site.close(); other.close(); }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
