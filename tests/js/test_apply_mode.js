// Apply mode (2026-12-02), under node: the rules in ui/static/apply_mode.js and the pane's
// geometry with the real pane_view.js / panegeom.js (tests/test_apply_mode.py runs it).
// Everything here is made up.
"use strict";
const path = require("path");
const ROOT = path.join(__dirname, "..", "..");
const AM = require(path.join(ROOT, "ui", "static", "apply_mode.js"));
const paneView = require(path.join(ROOT, "shell-electron", "pane_view.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
let n = 0;
const t = (name, fn) => { fn(); n++; };

// Kofi's window: 1893 x 1183 points. In CSS pixels the page is that divided by the app's zoom.
// The side menu is 104 CSS px; the Browser bar 45 CSS px tall (its status line hidden: the Orb
// shows it). The split puts the panel at min(44vw, 760) beside the 42 px icon rail.
const MENU = 104, BAR = 45, RAIL = 42;
function slots(zoom) {
  const W = 1893 / zoom, H = 1183 / zoom;
  const panelW = Math.min(0.44 * W, 760);
  return {
    W, H,
    split: { x: W - RAIL - panelW, y: BAR, width: panelW, height: H - BAR },
    apply: { x: MENU, y: BAR, width: W - MENU, height: H - BAR },
  };
}

t("Apply enters Apply mode, named for where it was pressed", () => {
  const s = AM.next(AM.CLOSED, { type: "enter", origin: "builder", sid: "s1" });
  eq([s.on, s.drawer, s.origin, s.sid], [true, false, "builder", "s1"], "enter");
  eq(AM.backLabel("builder"), ["applyMode.backResume", "Back to my resume"], "builder label");
  eq(AM.backLabel("tracker"), ["applyMode.backTracker", "Back to Tracker"], "tracker label");
  eq(AM.backLabel("nowhere")[1], "Back", "unknown origin");
});

t("Back leaves Apply mode (the split, same page underneath)", () => {
  let s = AM.next(AM.CLOSED, { type: "enter", origin: "builder", sid: "s1" });
  s = AM.next(s, { type: "drawer", open: true });
  s = AM.next(s, { type: "back" });
  eq([s.on, s.drawer], [false, false], "back");
});

t("Escape closes the drawer and never leaves Apply mode", () => {
  let s = AM.next(AM.CLOSED, { type: "enter", origin: "tracker" });
  s = AM.next(s, { type: "escape" });
  eq([s.on, s.drawer], [true, false], "escape with no drawer");
  s = AM.next(s, { type: "drawer", open: true });
  s = AM.next(s, { type: "escape" });
  eq([s.on, s.drawer], [true, false], "escape closes only the drawer");
});

t("the drawer never opens outside Apply mode", () => {
  eq(AM.next(AM.CLOSED, { type: "drawer", open: true }).drawer, false, "closed");
});

t("the panel closing or leaving the Browser tab ends Apply mode; the Browser tab keeps it", () => {
  const on = AM.next(AM.CLOSED, { type: "enter", origin: "builder" });
  eq(AM.next(on, { type: "panel", open: true, tab: "browser" }).on, true, "browser");
  eq(AM.next(on, { type: "panel", open: true, tab: "cv" }).on, false, "cv tab");
  eq(AM.next(on, { type: "panel", open: false, tab: "browser" }).on, false, "closed");
});

t("another page opening in the app goes back to the split; the same page does not", () => {
  const on = AM.next(AM.CLOSED, { type: "enter", origin: "builder" });
  eq(AM.next(on, { type: "view", name: "builder" }).on, true, "same view");
  eq(AM.next(on, { type: "view", name: "tracker" }).on, false, "other view");
});

t("the pane takes the whole content area in Apply mode, at 100% and 76% zoom", () => {
  for (const zoom of [1, 0.76]) {
    const g = slots(zoom);
    const sync = paneView.createPaneSync({ setBounds: () => {}, setVisible: () => {} });
    const split = sync.layout({ open: true, quiet: false, slot: AM.paneRect(g.split, null), zoom });
    const full = sync.layout({ open: true, quiet: false, slot: AM.paneRect(g.apply, null), zoom });
    // in window points: from the side menu's edge to the window's right edge, under the bar
    eq(full.rect.x, Math.round(MENU * zoom), `x at ${zoom}`);
    assert(Math.abs(full.rect.x + full.rect.width - 1893) <= 1, `right edge at ${zoom}: ${JSON.stringify(full.rect)}`);
    assert(Math.abs(full.rect.y + full.rect.height - 1183) <= 1, `bottom edge at ${zoom}: ${JSON.stringify(full.rect)}`);
    eq(full.rect.y, Math.round(BAR * zoom), `y at ${zoom}`);
    assert(full.visible, "visible");
    // much wider than the split, which leaves room for the chat and the rail
    assert(full.rect.width > split.rect.width * 2, `wider at ${zoom}: ${full.rect.width} vs ${split.rect.width}`);
    assert(split.rect.x + split.rect.width <= 1893 - Math.round(RAIL * zoom) + 1, "split leaves the rail");
  }
});

t("the Resume drawer insets the pane, and closing it restores the full width", () => {
  for (const zoom of [1, 0.76]) {
    const g = slots(zoom);
    const dw = Math.max(420, 0.36 * g.apply.width);
    const drawer = { x: g.W - dw, y: BAR, width: dw, height: g.H - BAR };
    const inset = AM.paneRect(g.apply, drawer);
    eq(inset.x, g.apply.x, "same left");
    assert(Math.abs(inset.x + inset.width - drawer.x) < 0.01, "ends where the drawer begins");
    const sync = paneView.createPaneSync({ setBounds: () => {}, setVisible: () => {} });
    const out = sync.layout({ open: true, quiet: false, slot: inset, zoom });
    assert(out.rect.x + out.rect.width <= Math.round(drawer.x * zoom) + 1, `pane clear of the drawer at ${zoom}`);
    assert(out.visible, "the site stays visible beside the drawer");
    const back = AM.paneRect(g.apply, null);
    eq(back, g.apply, "drawer closed: the whole area again");
    // a hidden drawer (0 x 0) never insets
    eq(AM.paneRect(g.apply, { x: 0, y: 0, width: 0, height: 0 }), g.apply, "hidden drawer");
  }
});

t("a pane with no slot stays hidden", () => {
  eq(AM.paneRect(null, null), { x: 0, y: 0, width: 0, height: 0 }, "no slot");
  eq(AM.paneRect({ x: 1, y: 1, width: 0, height: 10 }, null).width, 0, "no width");
});

t("per session: Apply mode is remembered for the Orb's pick-up, and Back forgets it", () => {
  const mem = {};
  const store = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
  AM.remember(store, "s1", true);
  AM.remember(store, 42, true);
  assert(AM.wasOn(store, "s1") && AM.wasOn(store, "42"), "remembered");
  assert(!AM.wasOn(store, "s2") && !AM.wasOn(store, null), "others not");
  AM.remember(store, "s1", false);
  assert(!AM.wasOn(store, "s1") && AM.wasOn(store, 42), "forgot only s1");
  AM.remember(store, null, true);
  assert(!AM.wasOn(store, "null"), "no session, nothing kept");
  // a broken or missing store never throws
  const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  AM.remember(bad, "s1", true);
  assert(!AM.wasOn(bad, "s1"), "blocked store");
  mem[AM.KEY] = "not json";
  assert(!AM.wasOn(store, "s1"), "bad json");
  for (let i = 0; i < 60; i++) AM.remember(store, "x" + i, true);
  assert(JSON.parse(mem[AM.KEY]).length <= 40, "bounded");
});

console.log(`ok ${n} apply mode checks`);
