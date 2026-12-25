// Maud shows where (2026-12-25, ui/static/maud_point.js). Run directly (node tests/js/test_maud_point.js)
// or through tests/test_maud_point.py.
//
// Part 1, pure (node, a small fake page and a fake clock): only the app's own ids point (the generated
// list of every control, orb/controls.generated.json, and the hand-made TARGETS), a control that is
// not shown gets no pointer, and the pointer goes on each way it should (the control pressed, a press
// elsewhere, Esc, another page, 10 s, the control gone, another pointer taking over), one at a time,
// never on the app's own clicks. Part 2, a real page in a headless Chromium with the real drawn pointer
// (extension/pointer_overlay.js): the press on the control goes through, the pointer never blocks a
// click, and a control scrolled away is found. Part 2 is skipped without playwright.
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const M = require(path.join(ROOT, "ui", "static", "maud_point.js"));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || "assertion failed"); };
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((m || "not equal") + ": " + x + " !== " + y); };

// ------------------------------------------------------------------ a small fake page
function fakeEl(opts) {
  const o = Object.assign({ shown: true, connected: true, tag: "button", text: "" }, opts || {});
  const cls = new Set();
  const el = {
    kids: [], parent: null, textContent: o.text,
    get isConnected() { return o.connected; },
    set connected(v) { o.connected = v; },
    set shown(v) { o.shown = v; },
    getClientRects: () => (o.shown ? [{}] : []),
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 }),
    closest: (sel) => (sel === "[hidden], .view:not(.is-active)" ? (o.hiddenAbove ? {} : null) : (o.closestMap || {})[sel] || null),
    contains: (x) => x === el || el.kids.includes(x),
    matches: (sel) => /button/.test(sel) && o.tag === "button",
    querySelector: () => null,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
  };
  return el;
}
function fakeDoc(map) {
  const handlers = {};
  return {
    handlers,
    querySelector: (sel) => map[sel] || null,
    querySelectorAll: (sel) => (map[sel] ? [].concat(map[sel]) : []),
    addEventListener: (t, f) => { (handlers[t] = handlers[t] || []).push(f); },
    removeEventListener: (t, f) => { handlers[t] = (handlers[t] || []).filter((x) => x !== f); },
    fire: (t, e) => (handlers[t] || []).slice().forEach((f) => f(e)),
  };
}
function fakeClock() {
  let now = 0, seq = 0;
  const timers = new Map();
  return {
    setTimeout: (f, ms) => { const id = ++seq; timers.set(id, { f, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (f, ms) => { const id = ++seq; timers.set(id, { f, at: now + ms, every: ms }); return id; },
    clearInterval: (id) => timers.delete(id),
    tick(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        const [id, t] = next;
        now = t.at;
        if (t.every) t.at = now + t.every; else timers.delete(id);
        t.f();
      }
      now = end;
    },
  };
}
function rig(map) {
  const doc = fakeDoc(map), clock = fakeClock(), log = [], drawn = [];
  let alive = true;
  const pt = M.create(Object.assign({
    doc, idleMs: 10000,
    draw: (el, label) => { el.classList.add("tour-ring"); drawn.push(label); },
    erase: (el) => { el.classList.remove("tour-ring"); log.push("erase"); },
    alive: () => alive,
    onClear: (why) => log.push(why),
  }, clock));
  return { doc, clock, log, drawn, pt, take: () => { alive = false; } };
}

(async () => {
  // ================================================================== part 1: pure
  await test("every id in orb/help.py POINTS is one the page knows, and the hand-made ones are in the list", () => {
    const gen = JSON.parse(fs.readFileSync(path.join(ROOT, "orb", "controls.generated.json"), "utf8")).controls;
    const ids = gen.map((c) => c.id);
    assert(ids.length > 200, "every control: " + ids.length);
    for (const c of gen) {
      assert(M.known(c.id), c.id + " is known to the page");
      eq(M.pageOf(c.id), c.page, c.id + " page");
      if (c.via) { eq(M.viaOf(c.id), c.via, c.id + " via"); assert(M.known(c.via), c.id + " via " + c.via + " is known"); }
    }
    for (const id of Object.keys(M.TARGETS)) assert(ids.includes(id), id + " is in the generated list");
    // the generated entries the page holds are the same ids (the file the app loads)
    eq(Object.keys(M.CONTROLS).sort(), ids.slice().sort(), "maud_controls.generated.js");
  });
  await test("a generated control is found by its own selector; a tick box by its label; never one of another id", () => {
    const saved = fakeEl({ text: "Saved" });
    eq(M.find("jfSaved", fakeDoc({ "#jfSaved": saved })), saved);
    eq(M.find("jfSaved", fakeDoc({ "#jfSaved": fakeEl({ shown: false }) })), null, "not drawn: no pointer");
    const lab = fakeEl({ tag: "label", text: "Sponsors a visa" });
    const tick = fakeEl({ tag: "input", shown: false, closestMap: { label: lab } });
    eq(M.find("visa-SPONSORED", fakeDoc({ '[data-visa="SPONSORED"]': tick })), lab, "the tick box's label");
    eq(M.viaOf("visa-SPONSORED"), "jobs_sponsorship", "its menu first, when it is shut");
    eq(M.viaOf("jfSaved"), "", "shown on its page: nothing first");
    eq(M.pageOf("setAnswersOpen"), "settings:applying");
    eq(M.pageOf("menuSettings"), "menu");
    eq(M.viaOf("tracker_status"), "tracker_card", "a card's side panel: the card first");
    eq(M.find("toString", fakeDoc({})), null);
    eq(M.known("hasOwnProperty"), false);
  });
  await test("an id outside the list, or a selector, points at nothing", () => {
    const doc = fakeDoc({ "#homeGo": fakeEl() });
    eq(M.find("nope", doc), null);
    eq(M.find("#homeGo", doc), null);
    eq(M.find("constructor", doc), null);
    eq(M.find("__proto__", doc), null);
    assert(M.find("home_start", doc), "a real id finds its control");
  });
  await test("a control that is not shown gets no pointer (hidden, not drawn, gone, another view)", () => {
    eq(M.find("tracker_add", fakeDoc({})), null, "not there at all (the Tracker has jobs)");
    eq(M.find("home_start", fakeDoc({ "#homeGo": fakeEl({ shown: false }) })), null, "not drawn");
    eq(M.find("home_start", fakeDoc({ "#homeGo": fakeEl({ connected: false }) })), null, "gone");
    eq(M.find("home_start", fakeDoc({ "#homeGo": fakeEl({ hiddenAbove: true }) })), null, "in a hidden view");
  });
  await test("no resume yet: no Download to point at; a resume: the first shown row's", () => {
    eq(M.find("resumes_download", fakeDoc({})), null);
    const rowA = fakeEl({ shown: false }), rowB = fakeEl();
    const a = fakeEl({ tag: "a", closestMap: { ".cv-row": rowA } }), b = fakeEl({ tag: "a", closestMap: { ".cv-row": rowB } });
    eq(M.find("resumes_download", fakeDoc({ "#cvManager .cv-row [data-act=download]": [a, b] })), b);
  });
  await test("Maud's chat over the first Download: find takes the next one the check accepts", () => {
    const rows = [fakeEl(), fakeEl(), fakeEl()];
    const btns = rows.map((r) => fakeEl({ tag: "a", closestMap: { ".cv-row": r } }));
    const doc = fakeDoc({ "#cvManager .cv-row [data-act=download]": btns });
    eq(M.find("resumes_download", doc, (el) => el !== btns[0]), btns[1]);
    eq(M.find("resumes_download", doc, () => false), null, "none clear: no pointer");
    eq(M.find("home_start", fakeDoc({ "#homeGo": fakeEl() }), () => { throw new Error("x"); }), null, "a failing check accepts nothing");
  });
  await test("under: Maud's view over the control, or over the arrow just right of a button", () => {
    const el = fakeEl();                                     // 10..110 x 10..40
    eq(M.under(el, null, false), false);
    eq(M.under(el, { x: 500, y: 500, w: 300, h: 300 }, false), false, "far away");
    eq(M.under(el, { x: 60, y: 0, w: 300, h: 300 }, false), true, "over it");
    eq(M.under(el, { x: 140, y: 0, w: 300, h: 300 }, false), true, "where the arrow goes");
    eq(M.under(el, { x: 140, y: 0, w: 300, h: 300 }, true), false, "a wide box: the tip is on it");
    eq(M.under(el, { x: 0, y: 0, w: 0, h: 0 }, false), false, "no view");
  });
  await test("a long box (Home's paste box): covered only at its left end, or half hidden; others by any overlap", () => {
    const wide = fakeEl(); wide.getBoundingClientRect = () => ({ left: 100, top: 100, right: 1100, bottom: 200, width: 1000, height: 100 });
    eq(M.under(wide, { x: 900, y: 0, w: 400, h: 800 }, true, true), false, "its right end under the chat: the tip and words are clear");
    eq(M.under(wide, { x: 500, y: 0, w: 900, h: 800 }, true, true), true, "more than half hidden");
    eq(M.under(wide, { x: 0, y: 0, w: 150, h: 800 }, true, true), true, "the chat on its left end");
    eq(M.under(wide, { x: 900, y: 300, w: 400, h: 400 }, true, true), false, "the chat below it");
    eq(M.under(wide, { x: 900, y: 0, w: 400, h: 800 }, true), true, "not a long box (the interview tiles): any overlap");
    eq(M.TARGETS.home_paste.part, true);
  });
  await test("settle: waits until a control stops moving", async () => {
    const el = fakeEl(); let x = 0, looks = 0;
    el.getBoundingClientRect = () => { looks++; if (looks < 4) x += 10; return { left: x, top: 0, width: 10, height: 10 }; };
    eq(await M.settle(el, () => Promise.resolve()), true);
    assert(looks >= 4, "looked until it stopped");
    const moving = fakeEl(); let y = 0;
    moving.getBoundingClientRect = () => ({ left: 0, top: (y += 5), width: 10, height: 10 });
    eq(await M.settle(moving, () => Promise.resolve()), false, "gives up after a while");
  });
  await test("Maud's chat grows over it later and nothing clears it: the pointer goes", () => {
    const doc = fakeDoc({}), clock = fakeClock(), log = [];
    let cov = false;
    const pt = M.create(Object.assign({ doc, draw: (el) => el.classList.add("tour-ring"), erase: () => log.push("erase"),
      alive: () => true, covered: () => cov, onClear: (why) => log.push(why) }, clock));
    pt.show("home_start", fakeEl(), "x", { page: "dashboard" });
    clock.tick(500);
    eq(log, [], "clear of it");
    cov = true;
    clock.tick(500);
    eq(log, ["erase", "covered"]);
  });
  await test("Interview: the choice while it shows, its Start interview on a setup page (and back)", () => {
    const tiles = fakeEl({ tag: "div" }), start = fakeEl({ shown: false });
    const doc = fakeDoc({ "#prepTiles": tiles, "#prepStart": start });
    eq(M.find("interview_choice", doc), tiles);
    eq(M.find("interview_start", doc), tiles, "no setup open: the choice stands in");
    eq(M.idOf("interview_start", tiles, doc), "interview_choice", "and it is labelled as the choice");
    tiles.shown = false; start.shown = true;
    eq(M.find("interview_choice", doc), start);
    eq(M.idOf("interview_choice", start, doc), "interview_start");
  });
  await test("a button's own words label it (Open resume, Manage plan); a card keeps the label", () => {
    eq(M.labelFor("jobs_tailor", fakeEl({ text: "  Open resume → " })), "Open resume");
    eq(M.labelFor("settings_plan", fakeEl({ text: "Manage plan" })), "Manage plan");
    eq(M.labelFor("projects_ideas", fakeEl({ tag: "div", text: "A fraud detection dashboard with alerts and charts" })), "Project ideas");
    eq(M.labelFor("jobs_sponsorship", fakeEl({ text: "Anything" })), "Sponsorship filter", "fixed labels stay fixed");
    eq(M.labelFor("home_start", fakeEl(), (k, e) => (k === "home.start" ? "Anpassen starten" : e)), "Anpassen starten", "translated");
  });

  const trusted = (target) => ({ isTrusted: true, target });
  await test("pressing the pointed control: the pointer goes, and nothing stops the press", () => {
    const btn = fakeEl(), inner = fakeEl();
    btn.kids.push(inner);
    const r = rig({});
    r.pt.show("home_start", btn, "Start tailoring", { page: "dashboard" });
    eq(r.drawn, ["Start tailoring"]);
    let stopped = false;
    const e = Object.assign(trusted(inner), { preventDefault: () => { stopped = true; }, stopPropagation: () => { stopped = true; } });
    r.doc.fire("pointerdown", e);
    eq(r.log, ["erase", "clicked"]);
    assert(!stopped, "the press goes on to the control");
    eq(r.pt.current(), null);
    eq((r.doc.handlers.pointerdown || []).length, 0, "its listeners are gone");
  });
  await test("a press anywhere else, or Esc: the pointer goes", () => {
    const r = rig({});
    r.pt.show("home_start", fakeEl(), "x", { page: "dashboard" });
    r.doc.fire("pointerdown", trusted(fakeEl()));
    eq(r.log, ["erase", "elsewhere"]);
    const r2 = rig({});
    r2.pt.show("home_start", fakeEl(), "x", { page: "dashboard" });
    r2.doc.fire("keydown", { key: "a" });
    eq(r2.pt.current() && r2.pt.current().id, "home_start", "another key keeps it");
    r2.doc.fire("keydown", { key: "Escape" });
    eq(r2.log, ["erase", "esc"]);
  });
  await test("the app's own clicks (navTo's) never take it away", () => {
    const r = rig({});
    r.pt.show("home_start", fakeEl(), "x", { page: "dashboard" });
    r.doc.fire("pointerdown", { isTrusted: false, target: fakeEl() });
    assert(r.pt.current(), "still there");
  });
  await test("another page: the pointer goes; its own page keeps it", () => {
    const r = rig({});
    r.pt.show("jobs_search", fakeEl(), "x", { page: "jobs" });
    r.pt.page("jobs");
    assert(r.pt.current(), "same page");
    r.pt.page("tracker");
    eq(r.log, ["erase", "page"]);
  });
  await test("10 seconds with nothing done: the pointer goes", () => {
    const r = rig({});
    r.pt.show("home_start", fakeEl(), "x", { page: "dashboard" });
    r.clock.tick(9900);
    assert(r.pt.current(), "not yet");
    r.clock.tick(200);
    eq(r.log, ["erase", "idle"]);
  });
  await test("the control leaves the page: the pointer goes", () => {
    const r = rig({}), el = fakeEl();
    r.pt.show("jobs_tailor", el, "x", { page: "jobs" });
    el.connected = false;
    r.clock.tick(500);
    eq(r.log, ["erase", "gone"]);
  });
  await test("another pointer took over (the tour, a bubble): it lets go without hiding that one", () => {
    const r = rig({});
    r.pt.show("home_start", fakeEl(), "x", { page: "dashboard" });
    r.take();
    r.clock.tick(500);
    eq(r.log, ["taken"], "no erase: the other pointer stays");
  });
  await test("one pointer at a time: a new one replaces the last", () => {
    const r = rig({}), a = fakeEl(), b = fakeEl();
    r.pt.show("home_start", a, "A", { page: "dashboard" });
    r.pt.show("home_paste", b, "B", { page: "dashboard" });
    eq(r.log, ["erase", "replaced"]);
    assert(!a.classList.contains("tour-ring") && b.classList.contains("tour-ring"), "one ring");
    eq(r.pt.current().id, "home_paste");
    eq((r.doc.handlers.pointerdown || []).length, 1, "one set of listeners");
  });
  await test("Download shows on its row while pointed, and hides again after", () => {
    const row = fakeEl(), a = fakeEl({ tag: "a", closestMap: { ".cv-row": row } });
    const r = rig({});
    r.pt.show("resumes_download", a, "Download", { page: "cvs" });
    assert(row.classList.contains("is-maud-pointed"));
    r.pt.clear("esc");
    assert(!row.classList.contains("is-maud-pointed"));
  });

  // ================================================================== part 2: a real page
  let pw = null;
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) { pw = require(c); break; }
  }
  if (!pw) { console.log("skip the page checks: no playwright"); console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }

  const SRC = fs.readFileSync(path.join(ROOT, "ui", "static", "maud_point.js"), "utf8");
  const CTL = fs.readFileSync(path.join(ROOT, "ui", "static", "maud_controls.generated.js"), "utf8");
  const SCR = fs.readFileSync(path.join(ROOT, "ui", "static", "maud_screen.js"), "utf8");
  const PTR = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
  const PAGE = `<!doctype html><html><body style="margin:0;font:14px sans-serif">
    <section class="view is-active" id="view-dashboard">
      <div class="home-promptbox" style="width:600px;margin:20px"><textarea id="homePrompt"></textarea></div>
      <button id="homeGo" style="margin:20px">Start tailoring</button>
      <button id="other" style="margin:20px">Something else</button>
      <div style="height:2400px"></div>
      <button id="trkEmptyAdd">Add a job by hand</button>
    </section>
    <section class="view" id="view-jobs"><button id="jfVisaSummary">Sponsorship</button></section>
    <section class="view is-active" id="view-extra" style="position:absolute;left:600px;top:20px">
      <div class="set-row"><span class="set-row-n">Your answers</span><button id="setAnswersOpen">Open</button></div>
      <div class="set-row"><span class="set-row-n">Theme</span><button data-theme-opt="light">Light</button><button data-theme-opt="dark">Dark</button></div>
      <div id="feedDetail"><a href="#x" id="viewPost">View posting \u2197</a><button id="saveOff" disabled>Saved 3</button></div>
      <nav class="sidebar"><button id="barBtn">Projects only here</button></nav>
      <button id="hiddenBtn" hidden>Hidden one</button>
      <details id="jfMoreDD"><summary id="jfMoreSummary">Filters</summary><div style="position:absolute"><select id="jfRemote"><option>Any type</option></select></div></details>
    </section>
  </body></html>`;
  const browser = await pw.chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.setContent(PAGE);
  await page.addScriptTag({ content: PTR });
  await page.addScriptTag({ content: SCR });
  await page.addScriptTag({ content: CTL });
  await page.addScriptTag({ content: SRC });
  await page.evaluate(() => {
    window.__log = []; window.__clicks = 0;
    document.getElementById("homeGo").addEventListener("click", () => { window.__clicks++; });
    window.__pt = MaudPoint.create({
      doc: document,
      draw: (n, label) => { n.classList.add("tour-ring"); if (!TailorPointer.at(n, label, { on: false, own: true, stay: true, now: true })) throw new Error("not drawn"); },
      erase: (n) => { n.classList.remove("tour-ring"); TailorPointer.hide(); },
      alive: (n) => n.classList.contains("tour-ring") && !!TailorPointer.state(),
      onClear: (why) => window.__log.push(why),
    });
    window.__point = (id) => { const n = MaudPoint.find(id, document); return n ? __pt.show(id, n, MaudPoint.labelFor(id, n), { page: "dashboard" }) : false; };
  });

  await test("page: the control on another view is not found; one on this view is", async () => {
    eq(await page.evaluate(() => !!MaudPoint.find("jobs_sponsorship", document)), false);
    eq(await page.evaluate(() => !!MaudPoint.find("home_start", document)), true);
  });
  await test("page: a generated control is found, and a row's one button is named by its row", async () => {
    const out = await page.evaluate(() => {
      const a = MaudPoint.find("setAnswersOpen", document), d = MaudPoint.find("theme-opt-dark", document);
      return { a: a && a.id, al: MaudPoint.labelFor("setAnswersOpen", a, (k, e) => e), d: d && d.textContent,
               dl: MaudPoint.labelFor("theme-opt-dark", d, (k, e) => e), n: Object.keys(MaudPoint.CONTROLS).length };
    });
    eq(out.a, "setAnswersOpen"); eq(out.al, "Your answers", "one button in its row: the row's name");
    eq(out.d, "Dark"); eq(out.dl, "Dark", "one of several: its own words");
    assert(out.n > 200, "the generated list loaded on the page");
  });
  await test("page: a control inside a shut menu is not shown (its menu is pointed at instead); open, it is", async () => {
    const out = await page.evaluate(() => {
      const shut = MaudPoint.find("jfRemote", document), sum = MaudPoint.find("jfMoreSummary", document);
      document.getElementById("jfMoreDD").open = true;
      const open = MaudPoint.find("jfRemote", document);
      document.getElementById("jfMoreDD").open = false;
      return { shut: !!shut, sum: sum && sum.id, open: open && open.id, via: MaudPoint.viaOf("jfRemote") };
    });
    eq(out, { shut: false, sum: "jfMoreSummary", open: "jfRemote", via: "jfMoreSummary" });
  });
  await test("page: a SCREEN label finds that visible control, never the left bar, a hidden one or a near miss", async () => {
    const out = await page.evaluate(() => ({
      post: (MaudPoint.findLabel("View posting", document) || {}).id,
      postArrow: (MaudPoint.findLabel("View posting \u2197", document) || {}).id,
      caseless: (MaudPoint.findLabel("view POSTING.", document) || {}).id,
      off: (MaudPoint.findLabel("Saved (off)", document) || {}).id,
      bar: MaudPoint.findLabel("Projects only here", document),
      hidden: MaudPoint.findLabel("Hidden one", document),
      near: MaudPoint.findLabel("View post", document),
      sel: MaudPoint.findLabel("#viewPost", document),
    }));
    eq(out.post, "viewPost"); eq(out.postArrow, "viewPost"); eq(out.caseless, "viewPost");
    eq(out.off, "saveOff", "an (off) button and its count read as SCREEN wrote them");
    eq(out.bar, null, "the left bar is never read"); eq(out.hidden, null); eq(out.near, null); eq(out.sel, null);
  });
  await test("page: pressing the pointed control goes through, and the pointer goes", async () => {
    eq(await page.evaluate(() => __point("home_start")), true);
    eq(await page.evaluate(() => !!TailorPointer.state()), true, "drawn");
    const pe = await page.evaluate(() => getComputedStyle(document.querySelector("[data-sj-pointer]")).pointerEvents);
    eq(pe, "none", "the pointer is a picture: no clicks");
    await page.click("#homeGo");
    eq(await page.evaluate(() => window.__clicks), 1, "the click reached the button");
    eq(await page.evaluate(() => window.__log), ["clicked"]);
    eq(await page.evaluate(() => !!TailorPointer.state()), false, "gone");
  });
  await test("page: a press where the arrow is drawn reaches the page, not the pointer", async () => {
    await page.evaluate(() => __point("home_start"));
    const st = await page.evaluate(() => TailorPointer.state());
    // a real press where the drawn arrow sits: the element under it gets it, never the pointer
    const under = await page.evaluate(([x, y]) => !document.elementFromPoint(x, y).closest("[data-sj-pointer]"), [st.x + 4, st.y + 4]);
    eq(under, true, "the page is under the arrow, not the pointer");
    await page.click("#other");
    eq(await page.evaluate(() => window.__log.slice(-1)), ["elsewhere"]);
  });
  await test("page: Esc takes it away", async () => {
    await page.evaluate(() => __point("home_start"));
    await page.keyboard.press("Escape");
    eq(await page.evaluate(() => window.__log.slice(-1)), ["esc"]);
    eq(await page.evaluate(() => !!TailorPointer.state()), false);
  });
  await test("page: a control scrolled away is still found (the app scrolls it into view)", async () => {
    eq(await page.evaluate(() => !!MaudPoint.find("tracker_add", document)), true);
  });
  await test("page: a Download under Maud's chat is scrolled clear of it, the chat never moves", async () => {
    const out = await page.evaluate(() => {
      const box = document.createElement("div");
      box.innerHTML = `<div id="cvScroll" style="position:fixed;left:0;top:0;width:1200px;height:800px;overflow:auto">
        <div style="height:300px"></div><div id="cvManager">${Array.from({ length: 12 }, (_, i) =>
          `<div class="cv-row" style="height:60px;display:flex;justify-content:flex-end"><a data-act="download" id="dl${i}" style="display:inline-block;width:60px;height:30px;margin-right:100px">Download</a></div>`).join("")}</div>
        <div style="height:900px"></div></div>`;
      document.body.appendChild(box);
      const chat = { x: 800, y: 200, w: 380, h: 580 };       // the open chat, bottom right
      const first = MaudPoint.find("resumes_download", document);
      const before = MaudPoint.under(first, chat, false);
      const el = MaudPoint.find("resumes_download", document, (e) => MaudPoint.clearOf(e, chat, false));
      const r = el.getBoundingClientRect();
      const res = { before, id: el.id, clear: !MaudPoint.under(el, chat, false), above: r.bottom <= chat.y, scrolled: document.getElementById("cvScroll").scrollTop };
      box.remove();
      return res;
    });
    eq(out.before, true, "the first Download starts under the chat");
    eq(out.id, "dl0", "the same Download, scrolled");
    eq(out.clear && out.above, true, "now above the chat");
    assert(out.scrolled > 0, "the list scrolled");
  });
  await test("page: no room to scroll it clear: no pointer, and the page is put back", async () => {
    const out = await page.evaluate(() => {
      const box = document.createElement("div");
      box.innerHTML = `<div id="cvScroll" style="position:fixed;left:0;top:0;width:1200px;height:800px;overflow:auto"><div id="cvManager">
        <div class="cv-row" style="height:60px;margin-top:400px;display:flex;justify-content:flex-end"><a data-act="download" id="only" style="display:inline-block;width:60px;height:30px;margin-right:100px">Download</a></div></div></div>`;
      document.body.appendChild(box);
      const chat = { x: 800, y: 0, w: 380, h: 800 };          // the chat as tall as the window
      const el = MaudPoint.find("resumes_download", document, (e) => MaudPoint.clearOf(e, chat, false));
      const res = { found: !!el, top: document.getElementById("cvScroll").scrollTop };
      box.remove();
      return res;
    });
    eq(out, { found: false, top: 0 });
  });
  await test("page: the pointer's words keep off Maud's chat", async () => {
    const out = await page.evaluate(() => {
      const b = document.createElement("button");
      b.textContent = "Go"; b.style.cssText = "position:fixed;left:700px;top:100px;width:60px;height:30px";
      document.body.appendChild(b);
      const chat = { left: 830, top: 0, right: 1200, bottom: 800 };   // clear of the button and its arrow (under)
      TailorPointer.at(b, "A label that would sit to the right", { own: true, stay: true, now: true, avoid: chat });
      return new Promise((res) => setTimeout(() => {
        const host = document.querySelector("[data-sj-pointer]");
        const tags = [...host.shadowRoot.querySelectorAll("*")].filter((n) => n.textContent === "A label that would sit to the right" && !n.children.length);
        const r = tags[0].getBoundingClientRect();
        TailorPointer.hide(); b.remove();
        res({ right: r.right, left: r.left, w: r.width });
      }, 400));
    });
    assert(out.w > 0, "label drawn");
    assert(out.right <= 830, "label left of the chat: " + JSON.stringify(out));
  });
  await test("page: the pointer's words keep off every box it is given (the chat and the left bar)", async () => {
    const out = await page.evaluate(() => {
      const box = document.createElement("input");
      box.style.cssText = "position:fixed;left:160px;top:300px;width:420px;height:40px";
      document.body.append(box);
      const words = "Search job title or company";
      // the chat on the right, and a second box where the words would go first (under the arrow)
      const chat = { left: 600, top: 0, right: 1200, bottom: 800 }, other = { left: 0, top: 330, right: 600, bottom: 800 };
      const place = (avoid) => new Promise((res) => {
        TailorPointer.at(box, words, { on: true, own: true, stay: true, now: true, avoid });
        setTimeout(() => {
          const host = document.querySelector("[data-sj-pointer]");
          const t = [...host.shadowRoot.querySelectorAll("*")].find((n) => n.textContent === words && !n.children.length);
          const r = t.getBoundingClientRect();
          TailorPointer.hide();
          res({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width });
        }, 400);
      });
      return place([chat]).then((one) => place([chat, other]).then((both) => { box.remove(); return { one, both }; }));
    });
    const hits = (r, k) => r.left < k.right && k.left < r.right && r.top < k.bottom && k.top < r.bottom;
    const chat = { left: 600, top: 0, right: 1200, bottom: 800 }, other = { left: 0, top: 330, right: 600, bottom: 800 };
    assert(out.both.w > 0, "label drawn");
    assert(hits(out.one, other), "with the chat alone it sits under the arrow: " + JSON.stringify(out.one));
    assert(!hits(out.both, chat) && !hits(out.both, other), "given both, it keeps off both: " + JSON.stringify(out.both));
  });
  await browser.close();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
