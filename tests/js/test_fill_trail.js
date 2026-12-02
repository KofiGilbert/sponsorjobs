// The fill's trail (ui/static/fill_trail.js, 2026-12-02): ONE bubble that updates in place, at
// most three lines (the last two finished steps with a tick, the step now), each change at least
// 2 s on screen, the timer stopped while the pointer rests on it, and the fill's last line after
// the trail's. Run by tests/test_fill_trail.py.
//   1. a fake clock: the queue's rules, exactly;
//   2. a real headless Chromium page with real timers: the drawn bubble, sampled every 50 ms.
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
const SRC = fs.readFileSync(path.join(ROOT, "ui", "static", "fill_trail.js"), "utf8");
const { createTrail } = require(path.join(ROOT, "ui", "static", "fill_trail.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));

// A fake clock: timers run when the test moves time on.
function clock() {
  let t = 0, seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (f, ms) => { const id = ++seq; timers.set(id, { at: t + ms, f }); return id; },
    clearTimeout: (id) => timers.delete(id),
    go(ms) {
      const end = t + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        timers.delete(next[0]); t = next[1].at; next[1].f();
      }
      t = end;
    },
  };
}
const words = (v) => (v.lines ? v.lines.map((l) => l.text + (l.done ? " ✓" : "…")) : ["MSG " + (v.msg && v.msg.line)]);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("each change stays at least 2 s; a finished step and the next go together; ticks on finished steps", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push([c.now(), words(v)]) });
  // a fast walk: everything arrives within 300 ms
  tr.step("read", "Reading the page");
  c.go(100); tr.done("read", "Read the page"); tr.step("s:contact", "Contact details");
  c.go(100); tr.done("s:contact", "Contact details: 6 filled"); tr.step("s:work", "Work history");
  c.go(100); tr.done("s:work", "Work history: 2 filled"); tr.step("check", "Checking your answers");
  c.go(20000);
  const times = seen.map((x) => x[0]);
  for (let i = 1; i < times.length; i++) assert(times[i] - times[i - 1] >= 2000, "a change after " + (times[i] - times[i - 1]) + " ms " + JSON.stringify(seen));
  eq(seen[0][1], ["Reading the page…"], "first");
  eq(seen[1][1], ["Read the page ✓", "Contact details…"], "a done and the next step in one change");
  eq(seen[2][1], ["Read the page ✓", "Contact details: 6 filled ✓", "Work history…"]);
  eq(seen[3][1], ["Contact details: 6 filled ✓", "Work history: 2 filled ✓", "Checking your answers…"], "three lines at most, the oldest goes");
  assert(seen.every((x) => x[1].length <= 3), "never more than three lines");
});

test("the fill's last line replaces the trail after the trail's last 2 s; then lines go straight through", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push([c.now(), words(v)]) });
  tr.step("read", "Reading the page");
  c.go(500);
  assert(tr.busy(), "busy while the trail runs");
  tr.end({ line: "One for you: how you found the job?" });
  c.go(1000);
  eq(seen.length, 1, "the end waits for the trail's 2 s");
  c.go(600);
  eq(seen[1], [2000, ["MSG One for you: how you found the job?"]]);
  assert(!tr.busy() && !tr.active(), "over");
});

test("hold: 'Got it' stays 2 s, the next line waits for it", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push([c.now(), words(v)]) });
  c.go(10000);
  tr.hold({ line: "Got it ✓ Carrying on." });
  eq(seen.length, 1, "shown at once");
  assert(tr.busy(), "the next line must wait");
  tr.end({ line: "Needs you: Phone (2 of 3)" });
  c.go(1999);
  eq(seen.length, 1, "not before 2 s");
  c.go(1);
  eq(seen[1][1], ["MSG Needs you: Phone (2 of 3)"]);
});

test("hover stops the timer; leaving lets the queue go on", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push([c.now(), words(v)]) });
  tr.step("read", "Reading the page");
  tr.hover(true);
  tr.done("read", "Read the page"); tr.step("s:a", "Contact details");
  c.go(8000);
  eq(seen.length, 1, "nothing changes while hovered");
  tr.hover(false);
  eq(seen.length, 2, "on as soon as the pointer leaves (the 2 s had passed)");
  eq(seen[1][1], ["Read the page ✓", "Contact details…"]);
});

test("a walk far ahead of the bubble: it catches up, never more than two sections behind", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push([c.now(), words(v)]) });
  tr.step("read", "Reading the page");
  for (let i = 1; i <= 8; i++) { tr.done("", "S" + (i - 1) + " done"); tr.step("s" + i, "S" + i); }
  c.go(2000);
  eq(seen[1][1].slice(-1), ["S6…"], "the second change skips ahead to two sections behind " + JSON.stringify(seen[1][1]));
  c.go(10000);
  eq(seen[seen.length - 1][1].slice(-1), ["S8…"]);
  assert(seen.length <= 4, "few changes " + seen.length);
});

test("a late 'nothing to say' never wipes the fill's last line waiting in the queue (the bar went blank)", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push(words(v)) });
  tr.step("a", "Reason for leaving");
  tr.end({ line: "One for you: how you found the job? I've pointed to it." });
  assert(tr.ending(), "the last line is queued");
  tr.end(null);                                           // the safety net after the fill
  c.go(3000);
  eq(seen[seen.length - 1], ["MSG One for you: how you found the job? I've pointed to it."], "the real line stays");
});

test("the same words twice in a row are one line", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push(words(v)) });
  tr.step("read:1", "Reading the page"); tr.done("read:1", "Read the page");
  tr.step("read:2", "Reading the page"); tr.done("read:2", "Read the page");
  tr.step("a1", "Clicking Save"); tr.step("a2", "Clicking Save"); tr.step("a3", "Attached your resume");
  c.go(30000);
  for (const v of seen) for (let i = 1; i < v.length; i++) assert(v[i].replace(/[^a-z ]/gi, "") !== v[i - 1].replace(/[^a-z ]/gi, ""), "a repeated line " + JSON.stringify(v));
  const last = seen[seen.length - 1];
  assert(last.filter((x) => /Clicking Save/.test(x)).length <= 1 && last.filter((x) => /Read the page/.test(x)).length <= 1, JSON.stringify(last));
});

test("reset drops everything (the bar cleared, or the agent's own line took it)", () => {
  const c = clock(), seen = [];
  const tr = createTrail({ now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, render: (v) => seen.push(words(v)) });
  tr.step("read", "Reading the page"); tr.step("s", "Contact details");
  tr.reset();
  c.go(10000);
  eq(seen.length, 1, "nothing after the reset");
  assert(!tr.busy(), "not busy");
});

// ---- a real page, real timers -----------------------------------------------------------------
test("in a browser: the bubble keeps every drawing 2 s or more, at most 3 lines, ticks on finished ones", async () => {
  const { chromium } = findPlaywright();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="bubble" role="status" aria-live="polite"></div>`);
    await page.addScriptTag({ content: SRC });
    await page.evaluate(() => {
      const bubble = document.getElementById("bubble");
      window.__draws = [];
      // the same markup app.js trailDraw makes
      const draw = (v) => {
        bubble.textContent = "";
        if (v.lines) {
          const ol = document.createElement("ol"); ol.className = "bb-trail";
          for (const l of v.lines) {
            const li = document.createElement("li"); li.className = "bb-tr " + (l.done ? "is-done" : "is-now");
            li.textContent = l.done ? l.text : l.text + "…";
            if (l.done) { const mk = document.createElement("span"); mk.className = "bb-tr-mk"; mk.textContent = "✓"; li.appendChild(mk); }
            ol.appendChild(li);
          }
          bubble.appendChild(ol);
        } else bubble.textContent = (v.msg && v.msg.line) || "";
        window.__draws.push([performance.now(), bubble.textContent]);
      };
      window.__tr = window.FillTrail.createTrail({ render: draw });
      const tr = window.__tr;
      tr.step("read", "Reading the page");
      setTimeout(() => { tr.done("read", "Read the page"); tr.step("a", "Contact details"); }, 150);
      setTimeout(() => { tr.done("a", "Contact details: 6 filled"); tr.step("b", "Work history"); }, 300);
      setTimeout(() => { tr.done("b", "Work history: 2 filled"); tr.step("c", "Checking your answers"); }, 450);
      setTimeout(() => tr.end({ line: "One for you: how you found the job?" }), 600);
    });
    const samples = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 9500) {
      samples.push(await page.evaluate(() => ({ n: document.querySelectorAll("#bubble li").length,
        done: [...document.querySelectorAll("#bubble li.is-done")].every((li) => li.querySelector(".bb-tr-mk")),
        now: document.querySelectorAll("#bubble li.is-now").length })));
      await new Promise((r) => setTimeout(r, 50));
    }
    const draws = await page.evaluate(() => window.__draws);
    for (let i = 1; i < draws.length; i++) assert(draws[i][0] - draws[i - 1][0] >= 1990, "a drawing lasted " + Math.round(draws[i][0] - draws[i - 1][0]) + " ms");
    eq(draws.length, 5, "read, contact, work, check, the end line " + JSON.stringify(draws.map((d) => d[1])));
    eq(draws[4][1], "One for you: how you found the job?");
    assert(samples.every((s) => s.n <= 3), "never more than three lines");
    assert(samples.every((s) => s.done), "every finished line has its tick");
    assert(samples.every((s) => s.now <= 1), "one step at a time is bold");
    eq(await page.evaluate(() => document.getElementById("bubble").getAttribute("aria-live")), "polite");
  } finally { await browser.close(); }
});

(async () => {
  let passed = 0, failed = 0;
  const only = process.argv[2];
  for (const t of tests) {
    if (only && !t.name.includes(only)) continue;
    try { await t.fn(); passed++; console.log("ok   " + t.name); }
    catch (e) { failed++; console.log("FAIL " + t.name + "\n     " + String(e && e.stack || e).split("\n").slice(0, 6).join("\n     ")); }
  }
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
