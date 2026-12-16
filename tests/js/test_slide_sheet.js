// The shared slide-in sheet (ui/static/slide_sheet.js), under node with a fake element and a
// hand-cranked frame clock: .is-in lands two frames after the unhide (never in the same frame, or
// the slide is skipped), a close hides only once the slide has ended, a re-open mid-close
// re-targets without hiding, and `now` skips the motion. tests/test_slide_sheet.py runs it.
"use strict";
const path = require("path");
let frames = [];
globalThis.requestAnimationFrame = (fn) => frames.push(fn);
const tick = () => { const f = frames; frames = []; f.forEach((fn) => fn()); };
const realSet = setTimeout;
const { slide, isOpen } = require(path.join(__dirname, "..", "..", "ui", "static", "slide_sheet.js"));

function fakeEl() {
  const cls = new Set(), ls = {};
  return {
    hidden: true,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    addEventListener: (t, fn) => { (ls[t] = ls[t] || []).push(fn); },
    removeEventListener: (t, fn) => { ls[t] = (ls[t] || []).filter((x) => x !== fn); },
    fire(t, target) { (ls[t] || []).slice().forEach((fn) => fn({ target: target || this })); },
    listeners: (t) => (ls[t] || []).length,
  };
}
let bad = 0;
const ok = (c, n) => { if (!c) { bad++; console.log("WRONG", n); } };

// open: unhidden at once, .is-in only after two frames
let s = fakeEl(), sc = fakeEl();
slide(s, sc, true);
ok(!s.hidden && !sc.hidden, "unhidden at once");
ok(!s.classList.contains("is-in"), "no .is-in in the unhide frame");
tick(); ok(!s.classList.contains("is-in"), "no .is-in after one frame");
tick(); ok(s.classList.contains("is-in") && sc.classList.contains("is-in"), ".is-in after two frames");
ok(isOpen(s), "isOpen");

// close: .is-in drops now, hidden only when the slide ends
let hiddenCalls = 0;
slide(s, sc, false, { onHidden: () => hiddenCalls++ });
ok(!s.classList.contains("is-in") && !sc.classList.contains("is-in"), ".is-in dropped on close");
ok(!s.hidden, "still shown while sliding out");
s.fire("transitionend", {});           // a child's transition bubbling up does not count
ok(!s.hidden, "a child's transitionend does not hide it");
s.fire("transitionend");
ok(s.hidden && sc.hidden && hiddenCalls === 1, "hidden once its own slide ends");
ok(s.listeners("transitionend") === 0, "listener removed");

// re-open mid-close re-targets: never hidden, .is-in back at once
slide(s, sc, true); tick(); tick();
slide(s, sc, false, { onHidden: () => hiddenCalls++ });
slide(s, sc, true);
ok(!s.hidden && s.classList.contains("is-in"), "mid-close re-open goes back in without a frame gap");
s.fire("transitionend");
ok(!s.hidden && hiddenCalls === 1, "the old close does not hide the re-opened sheet");

// a double open waits for its frames once
s = fakeEl();
slide(s, null, true); slide(s, null, true);
ok(!s.classList.contains("is-in"), "second open in the same frame does not skip the slide");
tick(); tick(); ok(s.classList.contains("is-in"), "in after two frames");

// close before the frames run: it never goes in
s = fakeEl();
slide(s, null, true); slide(s, null, false); tick(); tick();
ok(!s.classList.contains("is-in"), "closed before its frames: stays out");

// now: no motion either way
s = fakeEl(); let h2 = 0;
slide(s, null, true, { now: true }); ok(s.classList.contains("is-in") && !s.hidden, "now opens in place");
slide(s, null, false, { now: true, onHidden: () => h2++ }); ok(s.hidden && h2 === 1, "now hides at once");

// ride: the edge tab takes .is-in in the same frame as the sheet and leaves with it, but is never hidden
s = fakeEl(); let tab = fakeEl(); tab.hidden = false;
slide(s, null, true, { ride: [tab, null] });
ok(!tab.classList.contains("is-in"), "ride: not in during the unhide frame");
tick(); tick(); ok(tab.classList.contains("is-in") && s.classList.contains("is-in"), "ride: in with the sheet");
slide(s, null, false, { ride: [tab] });
ok(!tab.classList.contains("is-in"), "ride: out with the sheet");
s.fire("transitionend"); ok(s.hidden && !tab.hidden, "ride: the sheet hides, the rider never does");
slide(s, null, true, { now: true, ride: [tab] }); ok(tab.classList.contains("is-in"), "ride: now opens it in place");
slide(s, null, false, { now: true, ride: [tab] }); ok(!tab.classList.contains("is-in") && !tab.hidden, "ride: now closes it in place");

// the fallback timer hides it when no transitionend comes (reduced motion, a tab in the background)
s = fakeEl();
slide(s, null, true); tick(); tick();
slide(s, null, false, { ms: 30 });
realSet(() => {
  ok(s.hidden, "the timer hides it without a transitionend");
  if (bad) { console.log(bad + " wrong"); process.exit(1); }
  console.log("ok");
}, 80);
