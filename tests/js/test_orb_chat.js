// The Orb's mini chat (2026-12-02, owner approved). Run directly (node tests/js/test_orb_chat.js) or
// through tests/test_orb_mini_chat.py.
//
// Part 1, pure (node): which messages and quick replies the app page sends (ui/static/orb_chat_core.js),
// and the view's rules (shell-electron/orb_view.js): the panel shrinks to one line when the full panel
// would cover the field being filled, Cmd/Ctrl+J from the site, a click on the clear part lands under it.
// Part 2, the Orb's real page (ui/templates/orb.html with orb.js and orb_chat.js) in a headless
// Chromium with a stand-in for the shell: one click opens it at once (a double click is one open, never
// a reset), Escape and the x close it, Cmd/Ctrl+J toggles it, it shows the chat it is sent, the bubble
// is its last row, a click on the bubble opens it at that row, it never opens or takes the keys by
// itself, and a click beside it goes on to the page under it. Part 2 is skipped without playwright.
"use strict";
const fs = require("fs");
const http = require("http");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const C = require(path.join(ROOT, "ui", "static", "orb_chat_core.js"));
const V = require(path.join(ROOT, "shell-electron", "orb_view.js"));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || "assertion failed"); };
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((m || "not equal") + ": " + x + " !== " + y); };

// ---- a tiny stand-in for the chat's DOM: just what textOf / buttonsOf / messages read
const t = (v) => ({ nodeType: 3, nodeValue: v });
function e(tag, cls, kids, extra) {
  return Object.assign({ nodeType: 1, tagName: tag.toUpperCase(), className: cls || "", childNodes: kids || [], attrs: {},
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    get textContent() { return this.childNodes.map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent)).join(""); } }, extra || {});
}

(async () => {
  // ================================================================== part 1: pure
  await test("a message's words keep their line breaks and leave buttons and scripts out", () => {
    const m = e("div", "msg agent", [e("div", "msg-bubble msg-flow", [t("Your resume is ready."), e("br"), t("  Apply now?  "),
      e("p", "", [t("Second   paragraph")]), e("button", "btn", [t("Apply")]), e("script", "", [t("alert(1)")]),
      e("span", "", [t("hidden words")], { hidden: true })])]);
    eq(C.textOf(m), "Your resume is ready.\nApply now?\nSecond paragraph");
  });
  await test("long words are cut at a word with an ellipsis", () => {
    // (2026-12-07) the small chat is the only chat: a long question shows in full (it scrolls in
    // the panel); only a runaway text is cut
    const whole = C.textOf(e("div", "msg agent", [t("word ".repeat(300))]));
    eq(whole.length, 1499, "a long question is whole");
    const s = C.textOf(e("div", "msg agent", [t("word ".repeat(1200))]));
    assert(s.length <= 4000 && s.endsWith("\u2026") && !/\s\u2026$/.test(s), s.slice(-20));
  });
  await test("messages: roles, every button of a message (picked ones marked), the last fourteen, keyed", () => {
    const list = [];
    for (let i = 0; i < 20; i++) list.push(e("div", "msg user", [e("div", "msg-bubble", [t("line " + i)])]));
    list.push(e("div", "msg agent", [e("div", "msg-bubble", [t("Here you go")]),
      e("div", "agent-acts", [e("button", "btn btn-sm btn-primary", [t("Apply")]), e("button", "btn", [t("Not now")], { disabled: true }),
        e("button", "btn", [t("Edit")]), e("button", "btn", [t("Download")]), e("button", "btn kw-chip is-on", [t("+ SQL")])])]));
    list.push(e("div", "msg agent is-working", [e("div", "msg-bubble", [e("span", "spin"), t("Thinking...")])]));
    list.push(e("div", "msg agent", [t("gone")], { hidden: true }));
    const keys = new Map();
    const out = C.messages(list, (el) => { if (!keys.has(el)) keys.set(el, "k" + keys.size); return keys.get(el); });
    eq(out.length, 14, "fourteen at most");
    eq(out[out.length - 1].role, "working");
    const a = out[out.length - 2];
    eq(a.role, "agent"); eq(a.text, "Here you go");
    eq(a.btns, [{ i: 0, label: "Apply", primary: true, on: false }, { i: 1, label: "Edit", primary: false, on: false },
                { i: 2, label: "Download", primary: false, on: false }, { i: 3, label: "+ SQL", primary: false, on: true }]);
    eq(out[0].role, "user"); eq(out[0].text, "line 8");
  });
  await test("the chat is the conversation only: a fill's checklist and a run's live steps never show; a finished run is one short card; the same words twice are one (Kofi, 2026-12-03)", () => {
    const qs = (kids) => ({ querySelector(sel) { for (const k of kids) if (sel.split(",").some((x) => (" " + k.className + " ").includes(" " + x.trim().replace(/^\./, "") + " "))) return k; return null; } });
    const head = e("span", "ap-head-t", [t("Applying to Staff Business Data Analyst at Intuit")]);
    const steps = e("div", "bm-live", [e("p", "", [t("Attached your resume (the first-time way)")]), e("p", "", [t("Attached your resume (the first-time way)")])]);
    const end = e("div", "ap-now", [t("Check your answers, then press Submit")]);
    const card = e("div", "msg agent apply-msg", [e("div", "msg-bubble bm-bubble", [head, steps, end])], qs([head, end]));
    const list = [
      e("div", "msg user", [e("div", "msg-bubble", [t("Tailor me a resume for Intuit")])]),
      e("div", "msg agent build-msg fill-msg", [e("div", "msg-bubble", [t("Read the page"), e("br"), t("Page 1: 16 filled; yours: Home country")])]),
      e("div", "msg agent apply-msg is-live", [e("div", "msg-bubble", [t("Clicking Apply Now to start"), e("br"), t("Attached your resume")])]),
      card,
      e("div", "msg agent", [e("div", "msg-bubble", [t("Your resume is ready.")])]),
      e("div", "msg agent", [e("div", "msg-bubble", [t("Your resume is ready.")])]),
    ];
    const out = C.messages(list, (el) => String(list.indexOf(el)));
    eq(out.map((m) => [m.role, m.text]), [
      ["user", "Tailor me a resume for Intuit"],
      ["agent", "Applying to Staff Business Data Analyst at Intuit\nCheck your answers, then press Submit"],
      ["agent", "Your resume is ready."]], "no progress, one card, no repeat");
  });
  await test("a row of suggestions with no words still shows, as its buttons", () => {
    const out = C.messages([e("div", "agent-acts orb-suggest", [e("button", "btn", [t("What's waiting on me?")])])], () => "x");
    eq(out.length, 1); eq(out[0].text, ""); eq(out[0].btns[0].label, "What's waiting on me?");
  });

  const ids = (ctx) => C.chips(ctx).map((c) => c.id);
  await test("chips while a form is filled: Pause (only with a Stop to press), Why (only once something is left)", () => {
    eq(ids({ filling: true, stop: true, needs: true, convo: "resume" }), ["pause", "why"]);
    eq(ids({ filling: true, stop: false, needs: false, convo: "resume" }), []);
    eq(ids({ filling: true, stop: true, needs: false, convo: "none", job: true, application: true }), ["pause"]);
  });
  await test("chips when idle on an application: Continue my application (and Why after a fill left things)", () => {
    eq(ids({ application: true, convo: "resume" }), ["cont"]);
    eq(ids({ application: true, needs: true, convo: "resume" }), ["cont", "why"]);
  });
  await test("chips on a job page: Tailor for this job, Similar jobs; three at most", () => {
    eq(ids({ job: true, convo: "none" }), ["tailor", "similar"]);
    eq(ids({ job: true, application: true, needs: true, convo: "resume" }), ["cont", "why", "tailor"]);
  });
  await test("chips with nothing going on: What's waiting, never inside a resume chat", () => {
    eq(ids({ convo: "none" }), ["waiting"]);
    eq(ids({ convo: "assistant" }), ["waiting"]);
    eq(ids({ convo: "resume" }), []);
    const c = C.chips({ job: true });
    eq(c.map((x) => [x.k, x.f]), [["orbChat.chip.tailor", "Tailor for this job"], ["orbChat.chip.similar", "Similar jobs"]]);
  });
  await test("Cmd+J on a Mac, Ctrl+J elsewhere; never with Shift or Alt", () => {
    assert(C.isToggleKey({ key: "j", metaKey: true }, true));
    assert(C.isToggleKey({ key: "J", ctrlKey: true }, false));
    assert(!C.isToggleKey({ key: "j", ctrlKey: true }, true));
    assert(!C.isToggleKey({ key: "j", metaKey: true }, false));
    assert(!C.isToggleKey({ key: "j", metaKey: true, shiftKey: true }, true));
    assert(!C.isToggleKey({ key: "k", metaKey: true }, true));
    assert(V.isChatKey({ type: "keyDown", key: "j", meta: true }, "darwin"));
    assert(V.isChatKey({ type: "keyDown", key: "j", control: true }, "win32"));
    assert(!V.isChatKey({ type: "keyUp", key: "j", meta: true }, "darwin"));
    assert(!V.isChatKey({ type: "keyDown", key: "j", control: true }, "darwin"));
    assert(!V.isChatKey({ type: "keyDown", key: "j", meta: true, alt: true }, "darwin"));
  });
  await test("Similar jobs searches the job's plain title", () => {
    eq(C.similarQuery("Senior Data Analyst, Payments (Remote)"), "Data Analyst");
    eq(C.similarQuery("Software Engineer - Platform"), "Software Engineer");
    eq(C.similarQuery("Staff Product Designer"), "Product Designer");
  });

  const WIN = { width: 1893, height: 1183 };
  const pane = { x: 104, y: 45, width: 1789, height: 1138 };          // Apply mode at 100%
  const FULL = { w: 368, h: 600 };                                    // the full panel above the ball
  for (const zoom of [1, 0.76]) {
    await test(`the Orb never moves for the panel; over a field it folds to one line (${zoom * 100}%)`, () => {
      // (2026-12-03, Kofi: "stop shifting the orb around ... the user can do that") a field near the
      // bottom right, where the Orb sits: the Orb stays; the full panel would cover it, so it folds
      const field = { x: 1500, y: 900, width: 300, height: 40 };
      const still = V.orbRect({ anchor: pane, offset: null, content: FULL, win: WIN, zoom });
      const r = V.orbRect({ anchor: pane, offset: null, content: FULL, win: WIN, zoom, avoid: [field] });
      eq(r.rect, still.rect, "never moved");
      assert(!r.moved, "never moved");
      assert(V.chatCompact({ anchor: pane, offset: null, win: WIN, zoom, avoid: [field] }, FULL), "the panel folds to one line over the field");
      // nothing it would cover: the full panel
      assert(!V.chatCompact({ anchor: pane, offset: null, win: WIN, zoom, avoid: [] }, FULL));
      const far = { x: 120, y: 60, width: 200, height: 30 };
      assert(!V.chatCompact({ anchor: pane, offset: null, win: WIN, zoom, avoid: [far] }, FULL), "a field elsewhere changes nothing");
    });
  }
  await test("a click on the clear part lands in window points", () => {
    eq(V.windowPoint({ x: 1500, y: 560, width: 368, height: 600 }, { x: 20, y: 30 }, 1), { x: 1520, y: 590 });
    eq(V.windowPoint({ x: 1500, y: 560, width: 368, height: 600 }, { x: 20, y: 30 }, 0.76), { x: 1515, y: 583 });
  });

  // ================================================================== part 2: the real page
  let pw = null;
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) { pw = require(c); break; }
  }
  if (!pw) { console.log("skip the page checks: no playwright"); console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }

  const STATIC = path.join(ROOT, "ui", "static");
  const html = fs.readFileSync(path.join(ROOT, "ui", "templates", "orb.html"), "utf8")
    .replace(/\{\{\s*url_for\('static',\s*filename='([^']+)'\)\s*\}\}/g, "/static/$1");
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/orb") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(html); return; }
    const f = path.join(STATIC, path.normalize(decodeURIComponent(u.pathname.replace(/^\/static\//, ""))));
    if (!f.startsWith(STATIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    const type = f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : f.endsWith(".webp") ? "image/webp"
               : f.endsWith(".webm") ? "video/webm" : "application/octet-stream";
    res.writeHead(200, { "Content-Type": type }); fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await pw.chromium.launch();
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } });
  await page.addInitScript(() => {
    const cbs = [];
    window.__events = []; window.__through = [];
    window.orbShell = {
      onUpdate: (cb) => cbs.push(cb), onIdle() {}, onCursor() {}, size() {}, drag() {}, dragEnd() {}, move() {},
      reset: () => window.__events.push({ kind: "__reset" }),
      event: (d) => window.__events.push(JSON.parse(JSON.stringify(d))),
      through: (d) => window.__through.push(d),
    };
    window.__push = (d) => cbs.forEach((cb) => cb(d));
  });
  await page.goto(base + "/orb");
  const mac = await page.evaluate(() => /Mac/i.test(navigator.platform || navigator.userAgent || ""));
  const MOD = mac ? "Meta" : "Control";
  const events = () => page.evaluate(() => window.__events.splice(0));
  const push = (d) => page.evaluate((x) => window.__push(x), d);
  const shown = (sel) => page.evaluate((s) => { const el = document.querySelector(s); return !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== "none"; }, sel);
  const BAR = { tag: "div", cls: "bb-fill", c: [{ tag: "span", cls: "bb-fill-text is-one", c: [{ t: "1 needs you: remote or office?" }] },
    { tag: "button", cls: "btn btn-sm btn-ghost", c: [{ t: "Previous" }] }, { tag: "button", cls: "btn btn-sm btn-primary", c: [{ t: "Next" }] }] };
  const CHAT = (over) => Object.assign({ open: true, at: 0, focus: 0, title: "Northwind Labs \u00b7 Data Analyst",
    msgs: [{ k: "m1", role: "user", text: "Make it shorter", btns: [] },
           { k: "m2", role: "agent", text: "Done. Your resume is one page.", btns: [{ i: 0, label: "Apply", primary: true }] }],
    chips: [{ id: "pause", label: "Pause" }, { id: "why", label: "Why did you skip that?" }], busy: false,
    labels: { name: "Maud", close: "Close", ask: "Ask anything", send: "Send" } }, over || {});
  const base0 = { state: "idle", labels: {}, place: { side: "right", vert: "up" } };
  await push(Object.assign({}, base0, { chat: { open: false } }));
  await events();

  await test("page: closed at first, and updates alone never open it or take the keys", async () => {
    for (let i = 0; i < 5; i++) await push(Object.assign({}, base0, { bubble: BAR, count: 2, chat: { open: false } }));
    assert(!(await shown("#orbChat")), "hidden");
    assert(await shown("#orbBubble"), "the bubble shows while it is closed");
    eq(await page.evaluate(() => document.activeElement === document.body || document.activeElement === null), true, "no focus taken");
    eq(await page.getAttribute("#orb", "aria-expanded"), "false");
  });
  await test("page: ONE click on the Orb opens at once; a double click is one open and never a reset", async () => {
    await page.click("#orb");
    eq(await events(), [{ kind: "open", how: "click" }], "at once, no wait");
    await page.dblclick("#orb");
    const ev = await events();
    eq(ev.filter((x) => x.kind === "open").length, 1, "the second click of a double click is ignored");
    assert(!ev.some((x) => x.kind === "reset" || x.kind === "__reset"), "no reset on a double click");
    await page.focus("#orb"); await page.keyboard.press("Enter");
    eq(await events(), [{ kind: "open", how: "key" }], "Enter on the focused Orb");
  });
  await test("page: open shows the chat it is sent; the bubble is its last row; the badge steps aside", async () => {
    await push(Object.assign({}, base0, { bubble: BAR, count: 2, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(50);
    assert(await shown("#orbChat"), "open");
    assert(!(await shown("#orbBubble")), "the floating bubble folds into the panel");
    assert(!(await shown("#orbBadge")), "no badge over the open panel");
    eq(await page.$$eval("#ocList .oc-msg", (ls) => ls.map((l) => [l.className, l.querySelector(".oc-text").textContent])),
       [["oc-msg is-user", "Make it shorter"], ["oc-msg is-agent", "Done. Your resume is one page."]]);
    eq(await page.$eval("#ocList li:last-child", (l) => l.classList.contains("oc-status") && l.textContent.includes("remote or office?")), true);
    eq(await page.$eval("#ocSub", (x) => x.textContent), "Northwind Labs \u00b7 Data Analyst");
    eq(await page.$$eval("#ocChips .oc-chip", (b) => b.map((x) => x.textContent)), ["Pause", "Why did you skip that?"]);
    eq(await page.evaluate(() => document.activeElement && document.activeElement.id), "ocIn", "opened by the person: the keys go to its box");
    eq(await page.getAttribute("#orb", "aria-expanded"), "true");
  });
  await test("page: new messages never move the keys", async () => {
    await page.evaluate(() => document.activeElement.blur());
    await push(Object.assign({}, base0, { bubble: BAR, chat: CHAT({ focus: 1, msgs: CHAT().msgs.concat([{ k: "m3", role: "agent", text: "Filled 8 of 9.", btns: [] }]) }) }));
    await page.waitForTimeout(50);
    assert(await page.evaluate(() => document.activeElement !== document.querySelector("#ocIn")), "focus stayed off the box");
    eq(await page.$$eval("#ocList .oc-msg", (ls) => ls.length), 3);
  });
  await test("page: chips, a message's button and the status row's buttons say what was pressed", async () => {
    await events();
    await page.click("#ocChips .oc-chip >> nth=0");
    await page.click("#ocList .oc-btn");
    await page.click("#ocList .oc-status button >> text=Next");
    eq(await events(), [{ kind: "chat", op: "chip", id: "pause", label: "Pause" }, { kind: "chat", op: "btn", k: "m2", i: 0, label: "Apply" },
                        { kind: "act", op: "click", p: [2], label: "Next" }]);
  });
  await test("page: Ask anything sends the line and clears the box; busy holds it", async () => {
    await page.fill("#ocIn", "Why this salary?");
    await page.press("#ocIn", "Enter");
    eq(await events(), [{ kind: "chat", op: "send", text: "Why this salary?" }]);
    eq(await page.inputValue("#ocIn"), "");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, busy: true }) }));
    await page.fill("#ocIn", "second");
    await page.press("#ocIn", "Enter");
    eq(await events(), [], "not while the chat is busy");
    eq(await page.inputValue("#ocIn"), "second", "the words wait in the box");
  });
  await test("page: Escape and the x close it; nothing opens a full-page chat", async () => {
    await page.focus("#ocIn"); await page.keyboard.press("Escape");
    await page.click("#ocClose");
    eq(await events(), [{ kind: "chat", op: "close" }, { kind: "chat", op: "close" }]);
    eq(await page.$$eval("#ocFull, #ocLineFull, .oc-full", (x) => x.length), 0);
  });
  await test("page: Scout's panel: 360 wide, as tall as the window allows, no size switch", async () => {
    await push(Object.assign({}, base0, { place: { side: "right", vert: "up", compact: false, room: { w: 1440, h: 806 } }, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(60);
    const r = await page.$eval("#orbChat", (x) => { const b = x.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; });
    eq(r.w, 360);
    assert(r.h >= 560 && r.h <= 700, "tall like Scout: " + r.h);
    eq(await page.$$eval("#ocBig, .oc-size", (x) => x.length), 0);
  });
  await test("page: an intake question with many chips: every one shows, wrapped, picked ones marked, each pressable", async () => {
    const btns = [];
    for (let i = 0; i < 12; i++) btns.push({ i, label: "+ Skill " + i, primary: false, on: i === 2 });
    btns.push({ i: 12, label: "Swap it in", primary: true, on: false });
    const long = "Which of these should I show for this role? ".repeat(30).trim();
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, msgs: [{ k: "q1", role: "agent", text: long, btns }] }) }));
    await page.waitForTimeout(40);
    const got = await page.$$eval("#ocList .oc-btn", (xs) => xs.map((x) => ({ t: x.textContent, on: x.classList.contains("is-on"), r: x.getBoundingClientRect() })));
    eq(got.length, 13);
    assert(got[2].on && !got[3].on, "the picked chip is marked");
    const panel = await page.$eval("#orbChat", (x) => x.getBoundingClientRect());
    assert(got.every((b) => b.r.left >= panel.left - 1 && b.r.right <= panel.right + 1), "every chip inside the panel");
    assert(new Set(got.map((b) => Math.round(b.r.top))).size > 1, "they wrap to more rows");
    eq(await page.$eval("#ocList .oc-text", (x) => x.textContent.length), long.length, "the question is whole");
    assert(await page.$eval("#ocList", (x) => x.scrollHeight > x.clientHeight), "it scrolls inside the panel");
    await events();
    await page.$eval("#ocList", (x) => { x.scrollTop = x.scrollHeight; });
    await page.click("#ocList .oc-btn >> text=Swap it in");
    eq(await events(), [{ kind: "chat", op: "btn", k: "q1", i: 12, label: "Swap it in" }]);
  });
  await test("page: words handed over land in the box once, never over typing", async () => {
    await page.fill("#ocIn", "");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, draft: { text: "Add a line about ", at: 7 } }) }));
    await page.waitForTimeout(30);
    eq(await page.inputValue("#ocIn"), "Add a line about ");
    await page.fill("#ocIn", "mine");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, draft: { text: "Add a line about ", at: 7 } }) }));
    await page.waitForTimeout(30);
    eq(await page.inputValue("#ocIn"), "mine");
    await page.fill("#ocIn", "");
  });
  await test("page: the upload button sits at the left of the box and sends the picked file as data", async () => {
    await push(Object.assign({}, base0, { place: { side: "right", vert: "up", compact: false, room: { w: 1440, h: 806 } }, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(30);
    const r = await page.evaluate(() => {
      const a = document.querySelector("#ocAttach").getBoundingClientRect(), i = document.querySelector("#ocIn").getBoundingClientRect();
      return { left: a.right <= i.left + 1, label: document.querySelector("#ocAttach").getAttribute("aria-label"),
               accept: document.querySelector("#ocFile").getAttribute("accept") };
    });
    assert(r.left, "left of the input");
    eq(r.label, "Upload a resume, transcript or certificate");
    eq(r.accept, ".docx,.pdf,.pptx,.png,.jpg,.jpeg,.bmp,.tif,.tiff,.webp", "the same files as the old chat's button");
    await events();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("#ocAttach")]);
    await chooser.setFiles({ name: "transcript.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 hi") });
    await page.waitForTimeout(80);
    const ev = await events();
    eq(ev.length, 1);
    eq([ev[0].op, ev[0].name, ev[0].type], ["upload", "transcript.pdf", "application/pdf"]);
    eq(Buffer.from(ev[0].data.split(",")[1], "base64").toString(), "%PDF-1.4 hi", "the bytes arrive whole");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, busy: true }) }));
    await page.waitForTimeout(20);
    eq(await page.$eval("#ocAttach", (x) => x.disabled), true, "not while the chat is busy");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1 }) }));
  });
  await test("page: Cmd/Ctrl+J toggles from the Orb's page", async () => {
    await page.focus("#ocIn"); await page.keyboard.press(MOD + "+j");
    await page.focus("#orb"); await page.keyboard.press(MOD + "+KeyJ");
    eq(await events(), [{ kind: "chat", op: "toggle", how: "key" }, { kind: "chat", op: "toggle", how: "key" }]);
  });
  await test("page: no room: one line with the latest words and the x", async () => {
    await push(Object.assign({}, base0, { bubble: BAR, place: { side: "right", vert: "up", compact: true }, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(30);
    assert(await shown("#ocLine") && !(await shown("#ocList")) && !(await shown("#ocAsk")) && !(await shown(".oc-head")), "one line only");
    eq(await page.$eval("#ocLineT", (x) => x.textContent), "1 needs you: remote or office?");
    const h = await page.$eval("#orbChat", (x) => x.getBoundingClientRect().height);
    assert(h < 50, "a single line, " + h);
  });
  await test("page: closed again, a click on the bubble's words opens it at that line; its buttons only act", async () => {
    await push(Object.assign({}, base0, { bubble: BAR, chat: { open: false } }));
    await events();
    await page.click("#orbBubble .bb-fill-text");
    await page.click("#orbBubble button >> text=Next");
    // (the bubble's hover pauses the fill's trail, #388: not a chat event)
    eq((await events()).filter((x) => x.kind !== "hover"), [{ kind: "chat", op: "open", at: "latest" }, { kind: "act", op: "click", p: [2], label: "Next" }]);
    await push(Object.assign({}, base0, { bubble: BAR, chat: CHAT({ focus: 2, at: 5 }) }));
    await page.waitForTimeout(60);
    const atEnd = await page.$eval("#ocList", (l) => l.scrollHeight - l.scrollTop - l.clientHeight < 2);
    assert(atEnd, "at the latest line");
    assert(await page.$eval("#ocList .oc-status", (x) => x.classList.contains("is-flash")), "that line is marked");
  });
  await test("page: a press beside the panel goes on to the page under it", async () => {
    await page.evaluate(() => { window.__through.length = 0; });
    const r = await page.$eval("#orbRoot", (x) => { const b = x.getBoundingClientRect(), o = document.querySelector("#orb").getBoundingClientRect();
      return { x: b.left + 6, y: o.top + o.height / 2 }; });           // left of the ball, under the panel: the clear part
    await page.mouse.click(r.x, r.y);
    const th = await page.evaluate(() => window.__through);
    eq(th.map((x) => x.type), ["down", "up"]);
    assert(Math.abs(th[0].x - r.x) < 1 && Math.abs(th[0].y - r.y) < 1, JSON.stringify(th[0]));
    eq((await events()).filter((x) => x.kind !== "hover"), [], "and nothing in the Orb reacts");
  });
  await browser.close(); srv.close();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
