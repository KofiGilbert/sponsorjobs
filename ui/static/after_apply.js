// After the site confirms an application (2026-12-03, the owner: "After applying for a job,
// shouldn't the job page close and leave the tracker page alone open, rather than half pages
// each?"). When the shell's sent detector is sure the site took it AND the engine marked the
// application Applied (main.js sentFired -> "assist:applied" with matched: true), the Orb
// celebrates once, then the Browser closes (Apply mode with it) and the Tracker opens full width
// with that card in Applied, highlighted for a moment. No prompt. The page is not thrown away: the
// Browser on the right rail still holds it, and the toast's "See the page" reopens it.
//
// Never on a false positive: a confirmation the engine could not tie to an application
// (matched: false), an answer the person gave ("Yes, I sent it": a different event), or a run the
// apply agent owns (it moves on by itself) leaves everything where it is. The person moving on
// during the celebration (another page opened, the Browser closed) cancels it.
//
// Pure (no DOM): tests/js/test_after_apply.js drives it under node with a fake pane and clock.
(function (root) {
  "use strict";

  const WAIT_MS = 3000;                   // the Orb's one celebration, then the tidy-up

  // info: the "assist:applied" payload ({ok, matched, record_id, source_id, ...});
  // ctx: {paneShown: the Browser is on screen, agentOn: the apply agent owns the pane}.
  function shouldClose(info, ctx) {
    const i = info || {}, c = ctx || {};
    if (i.ok === false || i.matched !== true || i.record_id == null || i.record_id === "") return false;
    if (!c.paneShown || c.agentOn) return false;
    return true;
  }

  // deps: {setTimeout, clearTimeout, snapshot() -> {view, paneShown}, closePane(), showTracker(sid,
  // recordId)}. Returns a cancel function (a second confirmation replaces the first).
  function plan(info, ctx, deps) {
    if (!shouldClose(info, ctx)) return () => {};
    const before = deps.snapshot ? deps.snapshot() : null;
    let done = false;
    const t = deps.setTimeout(() => {
      if (done) return;
      done = true;
      const now = deps.snapshot ? deps.snapshot() : null;
      // the person moved on while the Orb celebrated: leave their screen alone
      if (before && now && (now.view !== before.view || !now.paneShown)) return;
      deps.closePane();
      deps.showTracker(info.source_id || null, info.record_id);
    }, WAIT_MS);
    return () => { if (!done) { done = true; if (deps.clearTimeout) deps.clearTimeout(t); } };
  }

  const api = { shouldClose, plan, WAIT_MS };
  root.SJAfterApply = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
