// Apply mode (2026-12-02, the owner): pressing Apply gives the job site the WHOLE content area,
// everything right of the app's side menu, instead of the right half beside the resume chat. A
// slim bar on top holds the way back ("Back to my resume", named for where Apply was pressed),
// Resume (the tailored resume as a drawer over the site), Autofill this page and Open in browser.
// The Orb stays on the site. Agent browsers do the same: the site gets the space and the
// assistant sits on top of it, and switching views costs attention (NN/g, serial task switching).
//
// The rules, pure (no DOM) so tests/js/test_apply_mode.js drives them under node:
//   * next(state, event): what Apply mode is after something happened;
//   * paneRect(slot, drawer): where the native browser pane goes (the drawer insets it, because
//     the pane is a native view drawn above the page and would cover the drawer);
//   * backLabel(origin): the back link's words, named for the page Apply was pressed on;
//   * remember / wasOn: per resume session, whether its application was in Apply mode, so the
//     Orb's "Pick up where you left off" lands back on the site the same way.
(function (root) {
  "use strict";

  const CLOSED = Object.freeze({ on: false, drawer: false, origin: "", sid: null });

  // event: {type: "enter", origin, sid} | {type: "back"} | {type: "drawer", open} |
  //        {type: "escape"} | {type: "panel", open, tab} | {type: "view", name}
  // Escape only closes the drawer: forms use Escape (a list, a date picker), so it never leaves.
  // The panel closing, the panel showing anything but the Browser, or another page opening in the
  // app (the side menu, a toast's Open) all leave Apply mode: it only ever frames the Browser.
  function next(state, ev) {
    const s = Object.assign({}, CLOSED, state || {});
    const e = ev || {};
    switch (e.type) {
      case "enter":
        return { on: true, drawer: false, origin: String(e.origin || s.origin || ""), sid: e.sid != null ? e.sid : (s.on ? s.sid : null) };
      case "back":
        return Object.assign({}, CLOSED);
      case "drawer":
        return s.on ? Object.assign({}, s, { drawer: !!e.open }) : s;
      case "escape":
        return s.drawer ? Object.assign({}, s, { drawer: false }) : s;
      case "panel":
        return s.on && (!e.open || e.tab !== "browser") ? Object.assign({}, CLOSED) : s;
      case "view":
        return s.on && e.name && e.name !== s.origin ? Object.assign({}, CLOSED) : s;
      default:
        return s;
    }
  }

  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

  // slot: the Browser slot's rect; drawer: the Resume drawer's rect while it shows (else null).
  // The pane keeps the slot's top, left and height and ends where the drawer begins.
  function paneRect(slot, drawer) {
    if (!slot || !(num(slot.width) > 0) || !(num(slot.height) > 0)) return { x: 0, y: 0, width: 0, height: 0 };
    const r = { x: num(slot.x), y: num(slot.y), width: num(slot.width), height: num(slot.height) };
    if (drawer && num(drawer.width) > 0 && num(drawer.height) > 0) {
      const left = num(drawer.x);
      if (left < r.x + r.width) r.width = Math.max(0, left - r.x);
    }
    return r;
  }

  // [i18n key, English] for the back link, named for where Apply was pressed (tailor-ux: a back
  // link names where it goes, never a close).
  const BACK = {
    builder: ["applyMode.backResume", "Back to my resume"],
    package: ["applyMode.backResume", "Back to my resume"],
    tracker: ["applyMode.backTracker", "Back to Tracker"],
    jobs: ["applyMode.backJobs", "Back to Jobs"],
    dashboard: ["applyMode.backHome", "Back to Home"],
    cvs: ["applyMode.backResumes", "Back to Resumes"],
    autoapply: ["applyMode.backApplications", "Back to Applications"],
  };
  function backLabel(origin) {
    return BACK[origin] || ["applyMode.back", "Back"];
  }

  // Per resume session: was its application left in Apply mode? store: localStorage-like
  // ({getItem, setItem}); any failure (a private window) just forgets.
  const KEY = "sj.applyMode";
  const MAX = 40;
  function read(store) {
    try { const v = JSON.parse((store && store.getItem(KEY)) || "[]"); return Array.isArray(v) ? v.map(String) : []; }
    catch (e) { return []; }
  }
  function remember(store, sid, on) {
    if (sid == null || sid === "") return;
    const id = String(sid);
    const list = read(store).filter((x) => x !== id);
    if (on) list.push(id);
    try { store.setItem(KEY, JSON.stringify(list.slice(-MAX))); } catch (e) { /* forgets */ }
  }
  function wasOn(store, sid) {
    return sid != null && sid !== "" && read(store).includes(String(sid));
  }

  const api = { next, paneRect, backLabel, remember, wasOn, CLOSED, KEY };
  root.SJApplyMode = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
