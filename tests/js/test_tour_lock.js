// (2026-12-23, the owner) The tour holds the app: from Maud's hello to Done the person's own clicks
// and keys reach nothing but the tour's bubble. The pure parts (ui/static/tour_lock.js) and the
// shell's clear layer over the Browser pane (shell-electron/tour_shield.js), on stand-ins.
// The real mechanism with real (trusted) clicks and keys: tests/js/tour_lock_browser.js.
"use strict";
const path = require("path");

const TL = require(path.resolve(__dirname, "..", "..", "ui", "static", "tour_lock.js"));
const TS = require(path.resolve(__dirname, "..", "..", "shell-electron", "tour_shield.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

// ---------------------------------------------------------------- decide: on from the hello to Done
{
  const G = 4000;
  eq(TL.decide({ want: false, bubble: true, now: 10 }), { on: false, missSince: 0 }, "no hello, no tour: off");
  eq(TL.decide({ want: true, bubble: true, now: 10, grace: G }), { on: true, missSince: 0 }, "hello or tour with its bubble: on");
  // the bubble not there yet: held a moment (its view draws), then let go
  let r = TL.decide({ want: true, bubble: false, missSince: 0, now: 1000, grace: G });
  eq(r, { on: true, missSince: 1000 }, "bubble missing: still on inside the grace");
  r = TL.decide({ want: true, bubble: false, missSince: r.missSince, now: 4999, grace: G });
  assert(r.on, "3999 ms without the bubble: still on");
  r = TL.decide({ want: true, bubble: false, missSince: r.missSince, now: 5000, grace: G });
  assert(!r.on, "the bubble missing for the grace: the lock lifts (never locked out)");
  r = TL.decide({ want: true, bubble: true, missSince: r.missSince, now: 9000, grace: G });
  eq(r, { on: true, missSince: 0 }, "the bubble back: on again, the watch reset");
  eq(TL.decide({ want: false, bubble: false, missSince: 1000, now: 99999, grace: G }), { on: false, missSince: 0 }, "Done: off at once");
}

// ---------------------------------------------------------------- verdict: what one event does
{
  const ev = (type, extra) => Object.assign({ type, isTrusted: true }, extra || {});
  const on = { on: true, pointerEvents: true };
  eq(TL.verdict(ev("click"), { on: false }), "let", "lock off: everything passes");
  eq(TL.verdict(ev("click", { isTrusted: false }), on), "let", "the tour's own element.click() passes");
  eq(TL.verdict(ev("keydown", { key: "Tab", isTrusted: false }), on), "let", "the app's own synthetic keys pass");
  eq(TL.verdict(ev("click"), on), "block", "a person's click: blocked");
  eq(TL.verdict(ev("pointerdown"), on), "nudge", "a person's press: blocked, Next shown");
  eq(TL.verdict(ev("mousedown"), on), "block", "mousedown after pointerdown: blocked, one nudge only");
  eq(TL.verdict(ev("mousedown"), { on: true, pointerEvents: false }), "nudge", "no pointer events: mousedown nudges");
  for (const t of ["wheel", "contextmenu", "dblclick", "auxclick", "drop", "dragover", "touchstart", "paste", "beforeinput"]) {
    eq(TL.verdict(ev(t), on), "block", t);
  }
  eq(TL.verdict(ev("keydown", { key: "Tab" }), on), "focus", "Tab: the keyboard goes to the bubble");
  eq(TL.verdict(ev("keydown", { key: "Tab", shiftKey: true }), on), "focus", "Shift+Tab too");
  eq(TL.verdict(ev("keydown", { key: "Enter" }), on), "nudge", "Enter on the page: nothing, Next shown");
  eq(TL.verdict(ev("keydown", { key: " " }), on), "nudge", "Space on the page: nothing, Next shown");
  eq(TL.verdict(ev("keydown", { key: "Escape" }), on), "block", "Esc does not act on the app");
  eq(TL.verdict(ev("keydown", { key: "a" }), on), "block", "typing does not land in the page");
  eq(TL.verdict(ev("keydown", { key: "j", metaKey: true }), on), "block", "app shortcuts (Cmd+J chat) wait");
  eq(TL.verdict(ev("keydown", { key: "k", ctrlKey: true }), on), "block", "Ctrl shortcuts wait");
  eq(TL.verdict(ev("keyup", { key: "Tab" }), on), "block", "keyup: blocked, no second move");
  for (const k of ["q", "w", "h", "m", "Q"]) eq(TL.verdict(ev("keydown", { key: k, metaKey: true }), on), "let", "the computer's own Cmd+" + k);
  eq(TL.verdict(ev("click"), { on: true, pass: true }), "let", "a system pop-up over the tour takes its own clicks");
  eq(TL.verdict(ev("keydown", { key: "Escape" }), { on: true, pass: true }), "let", "and its own keys");
}

// ---------------------------------------------------------------- trap: Tab goes round the bubble
{
  eq(TL.trap(0, -1, false), -1, "no buttons: nowhere");
  eq(TL.trap(3, -1, false), 0, "focus outside: the first");
  eq(TL.trap(3, -1, true), 2, "Shift+Tab from outside: the last");
  eq(TL.trap(3, 0, false), 1, "on");
  eq(TL.trap(3, 2, false), 0, "round from the last to the first");
  eq(TL.trap(3, 0, true), 2, "round from the first back to the last");
}

// ---------------------------------------------------------------- install: the layer and the listener
function fakeWindow() {
  const listeners = {};
  const classes = new Set();
  const make = (tag) => {
    const cl = new Set();
    return {
      tagName: tag.toUpperCase(), hidden: false, isConnected: false, attrs: {}, id: "", className: "",
      classList: { toggle: (c, v) => { if (v) cl.add(c); else cl.delete(c); }, contains: (c) => cl.has(c) },
      setAttribute(k, v) { this.attrs[k] = v; }, blurred: 0, blur() { this.blurred += 1; doc.activeElement = doc.body; },
    };
  };
  const body = make("body");
  const doc = {
    body, activeElement: body,
    documentElement: { classList: { toggle: (c, v) => { if (v) classes.add(c); else classes.delete(c); } } },
    createElement: make,
  };
  body.appendChild = (n) => { n.isConnected = true; doc.layer = n; };
  const win = {
    document: doc, PointerEvent: function () {},
    addEventListener(t, fn, o) { (listeners[t] = listeners[t] || []).push({ fn, o }); },
  };
  const fire = (type, extra) => {
    const e = Object.assign({ type, isTrusted: true, cancelable: true, target: body, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } }, extra || {});
    for (const l of listeners[type] || []) l.fn(e);
    return e;
  };
  return { win, doc, listeners, classes, fire, make };
}
{
  const F = fakeWindow();
  let nudges = 0, focuses = 0, passing = null;
  const ctl = TL.install(F.win, { pass: (t) => t === passing, nudge: () => { nudges += 1; }, focus: () => { focuses += 1; } });
  // one listener per event, capture, not passive (so a wheel turn can be stopped), on the window
  for (const t of TL.POINTER.concat(TL.KEYS)) {
    assert(F.listeners[t] && F.listeners[t].length === 1, "listens for " + t);
    assert(F.listeners[t][0].o.capture === true && F.listeners[t][0].o.passive === false, t + ": capture, not passive");
  }
  for (const t of ["click", "pointerdown", "mousedown", "keydown", "wheel", "contextmenu"]) assert(F.listeners[t], t);
  // off: nothing is stopped, no layer is made
  let e = F.fire("click");
  assert(!e.prevented && !e.stopped, "off: a click goes through");
  assert(!F.doc.layer, "off before any lock: no layer in the page");
  // the hello shows: an input that had the keyboard lets go of it
  const input = F.make("input"); F.doc.activeElement = input;
  assert(ctl.set(true, false) === true, "set on: changed");
  assert(input.blurred === 1, "on: the focused box lets go (typing cannot land in the page)");
  assert(F.doc.layer && F.doc.layer.hidden === false && F.doc.layer.id === "tourShield", "on: the clear layer shows");
  assert(F.doc.layer.attrs["aria-hidden"] === "true", "the layer is hidden from screen readers");
  assert(F.classes.has("tour-locked"), "on: <html class=tour-locked>");
  assert(ctl.on() === true && ctl.set(true, false) === false, "set on again: no change");
  e = F.fire("click"); assert(e.prevented && e.stopped, "on: a person's click is stopped before every other listener");
  e = F.fire("click", { isTrusted: false }); assert(!e.prevented && !e.stopped, "on: the tour's own .click() goes through");
  e = F.fire("pointerdown"); assert(e.stopped && nudges === 1, "a press: stopped, Next shown");
  e = F.fire("keydown", { key: "Tab" }); assert(e.prevented && focuses === 1, "Tab: stopped, the keyboard goes to the bubble");
  e = F.fire("keydown", { key: "Escape" }); assert(e.prevented && e.stopped, "Esc: stopped");
  e = F.fire("keydown", { key: "q", metaKey: true }); assert(!e.prevented, "Cmd+Q still quits");
  e = F.fire("wheel"); assert(e.prevented && e.stopped, "a wheel turn: stopped");
  // a system pop-up over the tour: the layer lets clicks through, the pop-up's own pass
  ctl.set(true, true);
  assert(F.doc.layer.classList.contains("is-pass"), "a pop-up: the layer lets clicks through to it");
  passing = F.make("button");
  e = F.fire("click", { target: passing }); assert(!e.prevented && !e.stopped, "the pop-up's own button works");
  e = F.fire("click", { target: F.doc.body }); assert(e.prevented, "anything else still waits");
  ctl.set(true, false);
  assert(!F.doc.layer.classList.contains("is-pass"), "the pop-up gone: the layer takes clicks again");
  // Done: everything is the person's again
  assert(ctl.set(false) === true, "set off: changed");
  assert(F.doc.layer.hidden === true && !F.classes.has("tour-locked"), "off: no layer, no class");
  e = F.fire("click"); assert(!e.prevented && !e.stopped, "after Done: clicks work");
  e = F.fire("keydown", { key: "Tab" }); assert(!e.prevented && focuses === 1, "after Done: Tab is the page's");
}

// ---------------------------------------------------------------- the shell's layer over the Browser pane
{
  eq(TS.shieldRect({ locked: false, pane: { open: true, visible: true, bounds: { x: 1, y: 2, width: 3, height: 4 } } }), null, "not locked: none");
  eq(TS.shieldRect({ locked: true, pane: null }), null, "no pane: none");
  eq(TS.shieldRect({ locked: true, pane: { open: true, visible: false, bounds: { x: 1, y: 2, width: 3, height: 4 } } }), null, "pane out of sight: none");
  eq(TS.shieldRect({ locked: true, pane: { open: true, visible: true, bounds: { x: 0, y: 0, width: 0, height: 4 } } }), null, "no size: none");
  eq(TS.shieldRect({ locked: true, pane: { open: true, visible: true, bounds: { x: 10.4, y: 20, width: 300, height: 400 } } }),
     { x: 10, y: 20, width: 300, height: 400 }, "locked, pane showing: exactly over it");

  let now = 1000;
  const added = [], views = [];
  let paneInfo = { open: true, visible: true, bounds: { x: 600, y: 50, width: 700, height: 800 } };
  let raised = 0;
  class FakeView {
    constructor(o) { this.o = o; this.bounds = null; this.visible = false; this.bg = ""; views.push(this);
      this.webContents = { url: "", setWindowOpenHandler() {}, on() {}, loadURL: (u) => { this.webContents.url = u; }, close() {} }; }
    setBackgroundColor(c) { this.bg = c; }
    setBounds(r) { this.bounds = r; }
    setVisible(v) { this.visible = v; }
  }
  const win = { isDestroyed: () => false, contentView: { addChildView: (v) => added.push(v), removeChildView() {} } };
  const realSet = global.setTimeout, realClear = global.clearTimeout;
  const pending = [];
  global.setTimeout = (fn, ms) => { pending.push({ fn, at: now + ms }); return pending.length; };
  global.clearTimeout = () => { pending.length = 0; };
  try {
    const sh = TS.createTourShield({ win, WebContentsView: FakeView, now: () => now, pane: () => paneInfo, raiseOrb: () => { raised += 1; } });
    sh.layout();
    assert(views.length === 0, "not locked: no layer made");
    sh.lock(true);
    assert(sh.locked(), "locked");
    assert(views.length === 1 && added[0] === views[0], "locked with the pane showing: the layer goes on top");
    assert(raised === 1, "Maud's view goes above the layer");
    eq(views[0].bounds, { x: 600, y: 50, width: 700, height: 800 }, "over the pane");
    assert(views[0].visible && views[0].bg === "#00000000", "showing, clear");
    assert(views[0].o.webPreferences.sandbox === true && /^data:text\/html/.test(views[0].webContents.url), "an empty sandboxed page");
    paneInfo = { open: true, visible: true, bounds: { x: 500, y: 50, width: 800, height: 800 } };
    sh.layout();
    eq(views[0].bounds, { x: 500, y: 50, width: 800, height: 800 }, "the pane moves (a resize): the layer follows");
    sh.raise();
    assert(added.length === 2 && raised === 2, "a new pane: the layer and Maud on top again");
    paneInfo = { open: false, visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } };
    sh.layout();
    assert(!views[0].visible, "the pane closed: the layer hides");
    paneInfo = { open: true, visible: true, bounds: { x: 600, y: 50, width: 700, height: 800 } };
    sh.layout();
    assert(views[0].visible, "the pane back while locked: the layer back");
    // not renewed: it lets go by itself
    now += TS.TTL_MS + 60;
    pending.splice(0).forEach((p) => p.fn());
    assert(!sh.locked() && !views[0].visible, "the page stopped renewing (a reload, a crash): the layer lets go by itself");
    sh.lock(true); assert(views[0].visible, "renewed: back");
    sh.lock(false);
    assert(!sh.locked() && !views[0].visible, "Done: the layer goes at once");
  } finally { global.setTimeout = realSet; global.clearTimeout = realClear; }
}

console.log("ok");
