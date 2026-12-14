// After the site confirms an application (2026-12-03, the owner: "After applying for a job,
// shouldn't the job page close and leave the tracker page alone open, rather than half pages
// each?"). When the site's confirmation is SURE, the Orb puts his computer away and celebrates
// once (the ribbons), then the Browser closes (Apply mode with it) and the Tracker opens full width
// with that card in Applied, ringed for a moment. No prompt. The page is not thrown away: the
// Browser on the right rail still holds it, and the toast's "See the page" reopens it.
//
// Sure means one of the two roads a confirmation reaches the page by, both tied to a record:
//   * the shell's success watch, the engine having matched the record ("assist:applied",
//     ``matched: true``), whoever drives the pane;
//   * the apply agent's own run ending on the site's confirmation (a progress line with
//     ``state: "submitted"`` and ``confirmed: true``): the builder's Apply, the finishing agent,
//     a Send. Its run is over at that point, so it never "moves on by itself" (2026-12-03, Capital
//     One: the old guard waited for the agent and nothing happened, no ribbons, no Tracker).
// Never on a less sure signal: no record matched, the agent's "Sent. The page showed no
// confirmation" (``confirmed: false``), the person's "Yes, I sent it" (another event), an Auto run
// out of sight (``quiet``). The celebration plays for every sure confirmation; the close only when
// the Browser is on screen and no visible batch runs in it (``batch``: it opens its next job in
// this pane), and not if the person opened another page or closed it during the celebration.
//
// Pure (no DOM): tests/js/test_after_apply.js drives it under node with a fake pane and clock.
(function (root) {
  "use strict";

  const WAIT_MS = 3000;                   // the Orb's one celebration, then the tidy-up

  function isSure(info) {
    const i = info || {};
    if (i.ok === false || i.quiet) return false;
    if (i.record_id == null || i.record_id === "") return false;
    if (i.agent) return i.state === "submitted" && i.confirmed === true;
    return i.matched === true;
  }

  // ctx: {paneShown: the Browser is on screen, batchOn: a visible batch is running in the pane}.
  function shouldClose(info, ctx) {
    const c = ctx || {};
    return isSure(info) && !!c.paneShown && !c.batchOn && !(info || {}).batch;
  }

  // deps: {setTimeout, clearTimeout, snapshot() -> {view, paneShown}, endWork(), celebrate(),
  // closePane(), showTracker(sid, recordId)}. Returns a cancel function (a second confirmation
  // replaces the first).
  function plan(info, ctx, deps) {
    if (!isSure(info)) return () => {};
    // the work is over and it went through: the computer goes away, the ribbons play, at once
    if (deps.endWork) deps.endWork();
    if (deps.celebrate) deps.celebrate();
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

  const api = { isSure, shouldClose, plan, WAIT_MS };
  root.SJAfterApply = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
