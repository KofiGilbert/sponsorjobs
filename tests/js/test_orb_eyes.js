// (2026-12-02, Kofi: "go ahead with the eyes following my mouse") ui/static/orb.js run in Node on a
// tiny stand-in for its page (the same one as test_orb_awake.js) with a fake clock: while he rests,
// the pointer picks one of nine stills (eight directions and "at you"), a still pointer brings the rest
// clip back after 2.5 s, work / doze / sleep / scratch take over, and a sector border does not flicker.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.resolve(__dirname, "..", "..", "ui", "static", "orb.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(a === b, `${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

const LOOPS = new Set(["orbRest", "orbWrite", "orbSleep", "orbType"]);
const LOOKS = ["c", "r", "ur", "u", "ul", "l", "dl", "d", "dr"];
const SCENES = ["orbRest", "orbGetwork", "orbPutaway", "orbWrite", "orbDoze", "orbSleep", "orbWake", "orbScratch", "orbGetcomp", "orbType", "orbPutcomp"];

function makePage({ feed = true, scratchMs = 1e9, cursor = true, reduce = false, looks = true } = {}) {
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
  if (looks) for (const k of LOOKS) els["orbLook-" + k] = Object.assign(el("orbLook-" + k), { complete: true, naturalWidth: 778 });
  // the ball's box: 148x140 CSS px at the page's top left; his eyes at (72.5, 66.6)
  els.orb.getBoundingClientRect = () => ({ left: 0, top: 0, width: 148, height: 140 });
  for (const id of SCENES) {
    const v = el(id);
    Object.assign(v, { paused: true, loop: LOOPS.has(id), currentTime: 0, readyState: 4, duration: 6,
                       play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; } });
    els[id] = v;
  }
  const winLs = {};
  const events = [];
  let onUpdate = null, onIdle = null, onCursor = null;
  const shell = {
    onUpdate: (cb) => { onUpdate = cb; }, size() {}, drag() {}, dragEnd() {}, move() {}, reset() {},
    event: (d) => events.push(d),
  };
  if (feed) shell.onIdle = (cb) => { onIdle = cb; };
  if (cursor) shell.onCursor = (cb) => { onCursor = cb; };
  const window = {
    orbShell: shell, __orbScratchMs: scratchMs,
    addEventListener(t, f) { (winLs[t] = winLs[t] || []).push(f); },
    matchMedia: () => ({ matches: reduce }),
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
    // the gaze still that shows (the top one fully on), or "" when the rest clip shows
    gaze() {
      const on = LOOKS.filter((k) => els["orbLook-" + k].classList.contains("is-on"));
      on.sort((a, b) => Number(els["orbLook-" + b].style.zIndex || 0) - Number(els["orbLook-" + a].style.zIndex || 0));
      return on[0] || "";
    },
    onCount: () => LOOKS.filter((k) => els["orbLook-" + k].classList.contains("is-on")).length,
    leaving: () => LOOKS.filter((k) => els["orbLook-" + k].classList.contains("is-leaving")),
    // the pointer dx, dy CSS px from his eyes (y down), through the shell's feed or, without it, the page
    cursor(dx, dy) {
      const x = 148 * 0.49 + dx, y = 140 * 0.476 + dy;
      if (onCursor) onCursor({ x, y });
      else for (const f of winLs.pointermove || []) f({ type: "pointermove", clientX: x, clientY: y });
    },
    rest: els.orbRest,
  };
  return api;
}


const DIRS = { r: [1, 0], ur: [1, -1], u: [0, -1], ul: [-1, -1], l: [-1, 0], dl: [-1, 1], d: [0, 1], dr: [1, 1] };

// ---- 1. the pointer in each of the 8 directions picks that still; near him: looking at you
{
  const p = makePage();
  p.state();
  eq(p.clip(), "rest", "resting");
  eq(p.gaze(), "", "no pointer yet: the rest clip shows, no still");
  for (const [k, [x, y]] of Object.entries(DIRS)) {
    p.cursor(x * 300, y * 300);
    p.advance(200);
    eq(p.gaze(), k, "pointer to the " + k);
    eq(p.onCount(), 1, "one still on after the fade (" + k + ")");
  }
  p.cursor(10, -12); p.advance(200);
  eq(p.gaze(), "c", "pointer on him: looks at you");
  p.cursor(-40, 30); p.advance(200);
  eq(p.gaze(), "c", "near him: still at you");
  p.cursor(0, 900); p.advance(200);
  eq(p.gaze(), "d", "far below the screen's middle: down");
  eq(p.clip(), "rest", "the scene is still rest under the stills");
  assert(p.rest.paused && p.rest.currentTime === 0, "the rest clip waits on its first frame under the still");
}

// ---- 2. the fade: the new still on top first, the old one dropped after ~120 ms
{
  const p = makePage();
  p.state();
  p.cursor(300, 0);
  eq(p.gaze(), "r", "fading in");
  assert(!p.rest.paused, "the clip still plays under the fading still");
  p.advance(130);
  assert(p.rest.paused, "faded in: the clip pauses");
  p.cursor(-300, 0);
  eq(p.gaze(), "l", "the new still is on top at once");
  eq(p.onCount(), 2, "the old one stays under it while it fades in (no see-through dip)");
  p.advance(130);
  eq(p.onCount(), 1, "then only the new one");
}

// ---- 3. still for 2.5 s: back to the rest clip from its first frame
{
  const p = makePage();
  p.state();
  p.cursor(-300, -300); p.advance(200);
  eq(p.gaze(), "ul", "looking up-left");
  p.advance(2000);
  eq(p.gaze(), "ul", "2.2 s still: still looking");
  p.cursor(-301, -300); p.advance(2000);
  eq(p.gaze(), "ul", "the pointer moved a pixel: the 2.5 s start again");
  p.advance(600);
  eq(p.gaze(), "", "2.5 s without movement: the rest clip again");
  eq(p.leaving().join(), "ul", "the still fades out over the clip");
  assert(!p.rest.paused && p.rest.currentTime === 0, "the clip plays again from its first frame (the centre still)");
  p.advance(200);
  eq(p.leaving().length, 0, "faded out");
  p.cursor(0, 300); p.advance(200);
  eq(p.gaze(), "d", "a new move: looks again");
}

// ---- 4. no flip-flop on a sector border
{
  const p = makePage();
  p.state();
  const at = (deg, r = 300) => p.cursor(r * Math.cos(deg * Math.PI / 180), -r * Math.sin(deg * Math.PI / 180));
  at(20); p.advance(200);
  eq(p.gaze(), "r", "20 degrees: right");
  const seen = new Set();
  for (let i = 0; i < 40; i++) { at(i % 2 ? 21.5 : 23.5); p.advance(40); seen.add(p.gaze()); }
  eq([...seen].join(), "r", "jitter across the 22.5 degree border keeps the same still");
  at(30); p.advance(200);
  eq(p.gaze(), "r", "30 degrees: still right (inside the 8 degree slack)");
  at(32); p.advance(200);
  eq(p.gaze(), "ur", "32 degrees: up-right wins");
  for (let i = 0; i < 20; i++) { at(i % 2 ? 21 : 24); p.advance(40); }
  eq(p.gaze(), "ur", "back near the border: up-right stays");
  // the edge of the "at you" zone
  p.cursor(70, 0); p.advance(200);
  eq(p.gaze(), "r", "70 px out, coming from outside: right");
  p.cursor(60, 0); p.advance(200);
  eq(p.gaze(), "c", "60 px: at you");
  const s2 = new Set();
  for (let i = 0; i < 20; i++) { p.cursor(i % 2 ? 66 : 72, 0); p.advance(40); s2.add(p.gaze()); }
  eq([...s2].join(), "c", "jitter at the zone's edge keeps looking at you");
}

// ---- 5. work, a doze, sleep and a scratch take over at once; he does not look while they play
{
  const p = makePage();
  p.state();
  p.cursor(300, 0); p.advance(200);
  eq(p.gaze(), "r", "looking right");
  p.state({ state: "writing" });
  eq(p.clip(), "getwork", "work: he gets to work at once");
  eq(p.gaze(), "", "the still is gone at once");
  p.cursor(-300, 0); p.advance(200);
  eq(p.gaze(), "", "working: the pointer is ignored");
  p.finish();
  eq(p.clip(), "write", "writing");
  p.cursor(0, 300); p.advance(200);
  eq(p.gaze(), "", "writing: no stills");
  p.state();
  p.advance(20);
  eq(p.clip(), "putaway", "puts the board away");
  p.cursor(0, -300); p.advance(200);
  eq(p.gaze(), "", "putting away: no stills");
  p.finish();
  eq(p.clip(), "rest", "rest again");
  p.cursor(0, -300); p.advance(200);
  eq(p.gaze(), "u", "resting: looks again");

  // the computer too
  p.state({ state: "typing", work: "type" });
  eq(p.clip(), "getcomp", "typing work takes over");
  eq(p.gaze(), "", "no still");
  p.finish(); p.state(); p.advance(20); p.finish();
  eq(p.clip(), "rest", "back to rest");

  // a doze: five minutes without input (the shell's report) while he looks
  p.cursor(300, 300); p.advance(200);
  eq(p.gaze(), "dr", "looking down-right");
  p.away(0, 300);
  eq(p.clip(), "doze", "away 5 minutes: dozes");
  eq(p.gaze(), "", "no still while dozing");
  p.finish();
  eq(p.clip(), "sleep", "asleep");
  p.cursor(-300, 0); p.advance(200);
  eq(p.gaze(), "", "asleep: the eyes stay shut, the pointer alone does not wake him (the shell's idle report does)");
  p.idle(0);
  eq(p.clip(), "wake", "input: wakes");
  p.cursor(-300, 0); p.advance(100);
  eq(p.gaze(), "", "waking: no still yet");
  p.finish();
  eq(p.clip(), "rest", "rest");
  p.cursor(-300, 0); p.advance(200);
  eq(p.gaze(), "l", "awake and resting: looks");
}

// ---- 6. the head scratch never starts while he looks, and takes over from the still otherwise
{
  const p = makePage({ scratchMs: 1000 });
  p.state();
  for (let i = 0; i < 80; i++) { p.cursor(300, (i % 2) * 2); p.advance(500); }
  eq(p.clip(), "rest", "40 s of a moving pointer: no scratch while he looks");
  eq(p.gaze(), "r", "still looking");
  p.advance(60_000);
  eq(p.clip(), "scratch", "pointer still: back to the clip, then the scratch comes");
  eq(p.gaze(), "", "no still during the scratch");
  p.cursor(0, 300); p.advance(200);
  eq(p.gaze(), "", "scratching: the pointer is ignored");
  p.finish();
  eq(p.clip(), "rest", "rest");
}

// ---- 7. a bubble does not stop it (he rests either way)
{
  const p = makePage();
  p.state({ bubble: { tag: "span", c: [{ t: "Your resume is ready" }] } });
  p.cursor(-300, -300); p.advance(200);
  eq(p.gaze(), "ul", "a bubble shows: he still watches the pointer");
}

// ---- 8. reduced motion: no fades, the eyes still follow
{
  const p = makePage({ reduce: true });
  p.state();
  p.cursor(300, 0);
  eq(p.gaze(), "r", "at once");
  eq(p.onCount(), 1, "no fade: the old still is gone at once");
  p.cursor(0, 300);
  eq(p.onCount(), 1, "switching: one still, no fade");
  eq(p.gaze(), "d", "down");
  p.advance(2600);
  eq(p.gaze(), "", "back to the (still) rest frame");
  eq(p.leaving().length, 0, "no fade out");
  assert(p.rest.paused, "reduced motion: the rest clip stays on its first frame");
}

// ---- 9. outside Electron (no cursor feed): the pointer over the page
{
  const p = makePage({ cursor: false });
  p.state();
  p.cursor(5, 5); p.advance(200);
  eq(p.gaze(), "c", "pointer over him in the page: looks at you");
  p.cursor(70, -60); p.advance(200);
  eq(p.gaze(), "ur", "page corner: up-right");
}

// ---- 10. no stills on the page (an old page, a failed load): the rest clip as before
{
  const p = makePage({ looks: false });
  p.state();
  p.cursor(300, 0); p.advance(200);
  eq(p.clip(), "rest", "rest");
  assert(!p.rest.paused, "the clip keeps playing");
}

console.log("ok");
