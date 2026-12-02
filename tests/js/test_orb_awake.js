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

const LOOPS = new Set(["orbRest", "orbWrite", "orbSleep", "orbType"]);
const SCENES = ["orbRest", "orbGetwork", "orbPutaway", "orbWrite", "orbDoze", "orbSleep", "orbWake", "orbScratch", "orbGetcomp", "orbType", "orbPutcomp"];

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

console.log("ok");
