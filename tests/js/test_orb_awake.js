// (2026-12-02, Kofi) "the orb should never fall asleep when I am on the computer or moving the mouse
// around in the app; only after about 5 mins of inactivity." ui/static/orb.js run in Node on a tiny
// stand-in for its page, with a fake clock: the shell's idle report (main.js, orb:idle) and, without
// it, input on the page decide when he sleeps; quiet hours never put him to sleep by themselves.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.resolve(__dirname, "..", "..", "ui", "static", "orb.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(a === b, `${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

const LOOPS = new Set(["orbRest", "orbWrite", "orbSleep", "orbType", "orbDeskwait"]);
const SCENES = ["orbRest", "orbGetwork", "orbPutaway", "orbWrite", "orbDoze", "orbSleep", "orbWake", "orbScratch", "orbGetcomp", "orbType", "orbPutcomp", "orbDeskturn", "orbDeskwait", "orbDeskturnback"];

function makePage({ feed = true, scratchMs = 1e9 } = {}) {
  // ---- a fake clock
  let now = 1_000_000, seq = 0;
  const timers = new Map();
  const setT = (fn, ms) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, id }); return id; };
  const clearT = (id) => { timers.delete(id); };
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const t of timers.values()) if (t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
      if (!next) break;
      timers.delete(next.id);
      now = next.at;
      next.fn();
    }
    now = end;
  }
  class FakeDate extends Date { static now() { return now; } }

  // ---- a fake page
  function el(id) {
    const ls = {};
    const cls = new Set();
    return {
      id, dataset: {}, hidden: false, textContent: "", attrs: {}, style: {},
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c),
                   toggle: (c, on) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); } },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(t, f) { (ls[t] = ls[t] || []).push(f); },
      dispatch(t, e) { for (const f of ls[t] || []) f(Object.assign({ type: t, preventDefault() {}, target: this }, e || {})); },
      appendChild() {}, contains() { return false; }, focus() {}, querySelector() { return null }, querySelectorAll() { return []; },
      getBoundingClientRect() { return { width: 72, height: 72 }; }, setPointerCapture() {}, releasePointerCapture() {},
    };
  }
  const els = {};
  for (const id of ["orbRoot", "orb", "orbBubble", "orbMenu", "orbBadge", "orbMute", "orbOff"]) els[id] = el(id);
  for (const id of SCENES) {
    const v = el(id);
    Object.assign(v, { paused: true, loop: LOOPS.has(id), currentTime: 0, readyState: 4, duration: 6,
                       play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; } });
    els[id] = v;
  }
  const winLs = {};
  const events = [];
  let onUpdate = null, onIdle = null;
  const shell = {
    onUpdate: (cb) => { onUpdate = cb; }, size() {}, drag() {}, dragEnd() {}, move() {}, reset() {},
    event: (d) => events.push(d),
  };
  if (feed) shell.onIdle = (cb) => { onIdle = cb; };
  const window = {
    orbShell: shell, __orbScratchMs: scratchMs,
    addEventListener(t, f) { (winLs[t] = winLs[t] || []).push(f); },
    matchMedia: () => ({ matches: false }),
  };
  const document = {
    querySelector: (s) => els[s.replace(/^#/, "")] || null,
    documentElement: el("html"), activeElement: null,
    createElement: (tag) => el(tag), createTextNode: (t) => ({ nodeType: 3, nodeValue: t }),
  };
  const ctx = {
    window, document, Date: FakeDate, Math, JSON, Number, String, Object, Set, Map, Array, Promise, CSS: { escape: (x) => x },
    setTimeout: setT, clearTimeout: clearT, requestAnimationFrame: (f) => setT(f, 16), cancelAnimationFrame: clearT,
    queueMicrotask: (f) => f(), ResizeObserver: class { observe() {} }, matchMedia: window.matchMedia,
    AudioContext: class {}, console,
  };
  window.window = window;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);

  const clip = () => (SCENES.find((id) => els[id].classList.contains("is-on")) || "").replace(/^orb/, "").toLowerCase();
  // play a one-shot clip to its end (doze, wake, getwork, scratch...)
  function finish() {
    const id = SCENES.find((x) => els[x].classList.contains("is-on"));
    if (id && !LOOPS.has(id)) els[id].dispatch("ended");
  }
  const api = {
    els, events, clip, finish, advance,
    state: (d) => onUpdate(Object.assign({ state: "idle", labels: {} }, d || {})),
    idle: (s, locked) => onIdle({ idle: s, locked: !!locked }),
    input: (type) => { for (const f of winLs[type || "pointermove"] || []) f({ type: type || "pointermove" }); },
    // the shell reports every second; the person does nothing for n seconds starting at s0
    away(s0, n, locked) { for (let i = 0; i < n; i++) { advance(1000); api.idle(s0 + i + 1, locked); } },
    look: () => els.orbRoot.dataset.state,
  };
  return api;
}

// ---- 1. with the shell's report: input within 5 minutes, never asleep
{
  const p = makePage();
  p.state();
  eq(p.clip(), "rest", "he starts awake, resting");
  p.away(0, 299);
  eq(p.clip(), "rest", "299 s without input: still awake");
  p.idle(0);                                          // a mouse move anywhere
  p.away(0, 299);
  p.idle(1);
  p.away(1, 200);
  eq(p.clip(), "rest", "input every few minutes for ten minutes: never dozes");
  eq(p.look(), "idle", "the drawn ball keeps its eyes open");
}

// ---- 2. five minutes without input: doze, then sleep; input: wake, then rest
{
  const p = makePage();
  p.state();
  p.away(0, 300);
  eq(p.clip(), "doze", "300 s without input: he dozes off");
  p.finish();
  eq(p.clip(), "sleep", "then sleeps");
  eq(p.look(), "sleeping", "the drawn ball closes its eyes");
  p.away(300, 120);
  eq(p.clip(), "sleep", "stays asleep while nobody is there");
  p.advance(1000); p.idle(0);                         // the person is back
  eq(p.clip(), "wake", "input: the wake clip at once");
  p.finish();
  eq(p.clip(), "rest", "then rest, waiting for work");
  p.away(0, 60);
  eq(p.clip(), "rest", "and awake again for the next five minutes");
}

// ---- 3. back during the doze: the doze ends, then he opens his eyes
{
  const p = makePage();
  p.state();
  p.away(0, 300);
  eq(p.clip(), "doze", "dozing");
  p.idle(0);
  p.finish();
  eq(p.clip(), "wake", "the doze ends in the wake clip, not in sleep");
  p.finish();
  eq(p.clip(), "rest", "awake");
}

// ---- 4. quiet hours: awake while the person is there, asleep only after 5 minutes without input
{
  const p = makePage();
  p.state({ state: "sleeping" });                     // the app's quiet hours
  p.away(0, 10);
  eq(p.clip(), "rest", "quiet hours and active: awake, resting");
  eq(p.look(), "idle", "quiet hours and active: eyes open");
  p.away(10, 290);
  eq(p.clip(), "doze", "quiet hours and 5 minutes without input: dozes");
  p.finish();
  eq(p.clip(), "sleep", "and sleeps");
  p.idle(0);
  p.finish();
  eq(p.clip(), "rest", "quiet hours, input again: awake");
}

// ---- 5. a locked screen: he may sleep at once
{
  const p = makePage();
  p.state();
  p.away(0, 5, true);
  assert(["doze", "sleep"].includes(p.clip()), "a locked screen: asleep without the 5 minute wait (" + p.clip() + ")");
  p.finish();
  p.advance(1000); p.idle(1, false);
  eq(p.clip(), "wake", "unlocked: awake");
}

// ---- 6. away, but something needs him: no sleep with a bubble, work or a needs-you state
{
  const p = makePage();
  p.state({ bubble: { tag: "span", c: [{ t: "1 field needs you" }] } });
  p.away(0, 400);
  eq(p.clip(), "rest", "a bubble shows: he stays awake");
  p.state({ state: "needs" });
  eq(p.clip(), "rest", "needs you: awake");
  p.state({ state: "typing", work: "type" });
  eq(p.clip(), "getcomp", "work while the person is away: he works");
  p.finish();
  eq(p.clip(), "type", "typing");
  p.state();                                          // the work ends, the person is still away
  p.advance(20);                                      // the put away waits for the loop's seam (paused here: at once)
  eq(p.clip(), "putcomp", "puts the computer away");
  p.finish();
  eq(p.clip(), "doze", "then, still nobody there, dozes off");
}

// ---- 7. no report from the shell (a plain page): input on the page is the signal
{
  const p = makePage({ feed: false });
  p.state();
  p.advance(200_000);
  p.input("pointermove");
  p.advance(299_000);
  eq(p.clip(), "rest", "input on the page restarts the 5 minutes");
  p.advance(1_100);
  eq(p.clip(), "doze", "5 minutes without input on the page: dozes");
  p.finish();
  eq(p.clip(), "sleep", "sleeps");
  p.input("keydown");
  eq(p.clip(), "wake", "a key: wakes at once");
  p.finish();
  eq(p.clip(), "rest", "rest");
}

// ---- 8. a poke wakes him and does nothing else; a click while awake opens the chat
{
  const p = makePage({ feed: false });
  p.state();
  p.advance(301_000);
  p.finish();
  eq(p.clip(), "sleep", "asleep");
  p.input("pointerdown");
  p.els.orb.dispatch("click", { detail: 1 });
  p.advance(500);
  eq(p.clip(), "wake", "the poke wakes him");
  assert(!p.events.some((e) => e.kind === "open"), "the waking click opens nothing");
  p.finish();
  p.input("pointerdown");
  p.els.orb.dispatch("click", { detail: 1 });
  p.advance(500);
  assert(p.events.some((e) => e.kind === "open"), "awake, a click opens the chat");
}

// ---- 9. the head scratch still comes now and then while he rests
{
  const p = makePage({ scratchMs: 25000 });
  p.state();
  let scratched = false;
  for (let i = 0; i < 60 && !scratched; i++) { p.advance(1000); p.idle(0); if (p.clip() === "scratch") scratched = true; }
  assert(scratched, "a scratch within a minute of resting");
  p.finish();
  eq(p.clip(), "rest", "back to rest after the scratch");
}

// ---- 10. (2026-12-14, the owner) one application keeps the computer out: two page fills in a row,
// waiting at the desk (not typing) between them; while the PERSON is asked something she turns from
// the screen and looks at them (deskturn, then the deskwait loop), and turns back when the fill goes on
{
  const p = makePage();
  p.state();
  const desk = (d) => p.state(Object.assign({ desk: true, work: "type" }, d));
  desk({ state: "typing" });                          // page 1 fills
  eq(p.clip(), "getcomp", "page 1: the computer comes out");
  p.finish();
  eq(p.clip(), "type", "page 1: typing");
  assert(!p.els.orbType.paused, "page 1: the typing loop plays");
  desk({ state: "idle" });                            // page 1 is filled, nothing asked: the next page loads
  p.advance(20);
  eq(p.clip(), "type", "between pages: still at the computer, never put away");
  assert(p.els.orbType.paused && p.els.orbType.currentTime === 0, "between pages: held on the key frame, not typing");
  assert(!p.els.orbPutcomp.classList.contains("is-on"), "no put away between pages");
  desk({ state: "needs" });                           // a question waits on the person
  eq(p.clip(), "deskturn", "asked: she turns from the screen to the person");
  p.finish();
  eq(p.clip(), "deskwait", "then waits looking at them");
  assert(!p.els.orbDeskwait.paused, "the waiting loop plays");
  p.away(0, 400);                                     // the person takes their time
  eq(p.clip(), "deskwait", "waiting on the person: no doze, still looking at them");
  p.idle(0);
  desk({ state: "idle" });                            // the person pressed Next themselves: the next page loads
  p.advance(20);
  eq(p.clip(), "deskturnback", "their part done: she turns back to the screen");
  p.finish();
  eq(p.clip(), "type", "back on the key frame, waiting at the desk");
  assert(p.els.orbType.paused && p.els.orbType.currentTime === 0, "held on the key frame");
  desk({ state: "typing" });                          // page 2 fills
  eq(p.clip(), "type", "page 2: typing again at once, no get-out clip");
  assert(!p.els.orbType.paused, "page 2: the typing loop plays");
  desk({ state: "needs" });                           // mid-typing the person is asked: at the loop's seam she looks up
  p.advance(20);
  eq(p.clip(), "deskturn", "page 2: from the typing loop's seam she turns to the person");
  p.finish();
  eq(p.clip(), "deskwait", "and waits looking at them");
  desk({ state: "typing" });                          // answered: the fill goes on
  p.advance(20);
  eq(p.clip(), "deskturnback", "the fill goes on: she turns back first");
  p.finish();
  eq(p.clip(), "type", "then types");
  assert(!p.els.orbType.paused, "the typing loop plays");
  // asked again, and the fill resumes while she is in her blink: the blink finishes first
  desk({ state: "needs" });
  p.advance(20); p.finish();
  eq(p.clip(), "deskwait", "waiting again");
  p.els.orbDeskwait.currentTime = 3.0;               // inside the blink
  desk({ state: "typing" });
  p.advance(100);
  eq(p.clip(), "deskwait", "mid-blink: still waiting");
  p.els.orbDeskwait.currentTime = 3.5;               // the blink is over
  p.advance(100);
  eq(p.clip(), "deskturnback", "blink over: she turns back");
  p.finish();
  eq(p.clip(), "type", "typing");
  // submitted while she waits: she turns back, then the computer goes away
  desk({ state: "needs" });
  p.advance(20); p.finish();
  eq(p.clip(), "deskwait", "waiting on the person");
  p.state({ state: "celebrating" });
  p.advance(20);
  eq(p.clip(), "deskturnback", "submitted: back to the screen first");
  p.finish();
  eq(p.clip(), "putcomp", "then the computer goes away");
  p.finish();
  eq(p.clip(), "rest", "then rest");
}

// ---- 11. Stop (or leaving Apply mode, or another job): the application ends, the computer goes away
{
  const p = makePage();
  p.state();
  p.state({ state: "typing", work: "type", desk: true });
  p.finish();
  eq(p.clip(), "type", "typing");
  p.state({ state: "idle" });                          // Stop pressed mid-fill: desk off and no fill
  p.advance(20);
  eq(p.clip(), "putcomp", "Stop mid-fill: the computer goes away at the loop's seam");
  p.finish();
  eq(p.clip(), "rest", "rest");
  p.state({ state: "typing", work: "type", desk: true });
  p.finish();
  p.state({ state: "idle", work: "type", desk: true });
  p.advance(20);
  assert(p.els.orbType.paused, "waiting at the desk");
  p.state({ state: "idle" });                          // left Apply mode while waiting
  eq(p.clip(), "putcomp", "left Apply mode while waiting: the computer goes away at once");
  p.finish();
  eq(p.clip(), "rest", "rest");
  // a needs-you with no application open (no desk): she rests, no computer
  p.state({ state: "needs" });
  eq(p.clip(), "rest", "asked with no application open: rest, no desk clips");
  // the person asked before the computer is out: get it out, then look at them
  p.state({ state: "needs", work: "type", desk: true });
  eq(p.clip(), "getcomp", "first ask of an application: the computer comes out");
  p.finish();
  eq(p.clip(), "deskturn", "then she looks at the person");
  p.finish();
  eq(p.clip(), "deskwait", "and waits");
  p.state({ state: "idle" });                          // Stop while she waits
  p.advance(20);
  eq(p.clip(), "deskturnback", "Stop while waiting: back to the screen");
  p.finish();
  eq(p.clip(), "putcomp", "then the computer goes away");
}

// ---- 12. the app's side (ui/static/app.js): which events keep the desk and which end it
{
  const APP = fs.readFileSync(path.resolve(__dirname, "..", "..", "ui", "static", "app.js"), "utf8");
  const a = APP.indexOf("  const ORB_FILL_LINGER_MS = 9000;");
  const b = APP.indexOf("\n", APP.indexOf("  window.orbWorkDone = "));
  assert(a > 0 && b > a, "the Orb's fill block is in app.js");
  let now = 5000;
  const pushes = { n: 0 }, celebrated = { n: 0 };
  const ctx = { window: {}, Date: { now: () => now }, Math, setTimeout: () => 0,
                ORB: { on: true }, orbPush: () => { pushes.n++; }, orbCelebrate: () => { celebrated.n++; }, orbPoll: () => {} };
  vm.createContext(ctx);
  vm.runInContext(APP.slice(a, b) + "\nwindow.orbFillingNow = orbFillingNow;", ctx);
  const W = ctx.window, ORB = ctx.ORB;
  W.orbFilling(+1);
  assert(ORB.desk === true && W.orbFillingNow(), "a fill starts: at the desk, typing");
  W.orbFilling(-1);
  assert(ORB.desk === true && !W.orbFillingNow(), "the page is filled: at the desk, not typing (no linger)");
  W.orbFillStop();                                    // the person's own Next: the page they were on is gone
  assert(ORB.desk === true, "the page moving on keeps the desk");
  W.orbFilling(+1);
  assert(ORB.desk === true && W.orbFillingNow(), "page 2: typing again");
  W.orbFilling(-1);
  W.orbSubmitted();
  assert(ORB.desk === false && !W.orbFillingNow() && celebrated.n === 1, "submitted: the desk ends and she celebrates");
  W.orbFilling(+1);
  W.orbDeskEnd();                                     // Stop, leaving Apply mode, another job
  assert(ORB.desk === false && !W.orbFillingNow(), "Stop mid-fill: no desk, no typing");
  W.orbFilling(-1);
  assert(ORB.filling === 0, "the stopped run's own end never goes below zero");
  W.orbFillHold();                                    // the finishing agent's step
  assert(ORB.desk === true && W.orbFillingNow(), "the finishing agent types at the desk");
  now += 10000;
  assert(ORB.desk === true && !W.orbFillingNow(), "its step over: waiting at the desk");
  W.orbWorkDone();
  assert(ORB.desk === false, "a sure confirmation: the desk ends");
}

console.log("ok");
