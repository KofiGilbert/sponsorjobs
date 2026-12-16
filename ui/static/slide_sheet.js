// One slide-in sheet for the whole app (2026-12-16): the Tracker's job panel, the Applications
// drawer and the job pane's "At a glance" sheet all enter from the right edge and leave by the
// same path, with their scrim fading in step.
//
// The CSS owns the look: the sheet's own rule is its "out" place (translateX(100%)), `.is-in` its
// "in" place, each with a transition. This owns the timing. Opening unhides the sheet and its
// scrim, then adds .is-in two frames later: adding it in the same frame as the unhide lets the
// browser skip straight to the end (the first style it ever computes is already "in"), so the
// sheet appears instead of sliding. Closing drops .is-in and hides once the slide has ended (or
// after `ms`, whichever comes first). Opening again mid-close re-targets from wherever the sheet
// is, because a CSS transition always starts from the current value. `ride` elements (the job
// pane's At a glance edge tab) take .is-in in the same frame as the sheet, so they move with it,
// but are never hidden. No DOM is touched at load,
// so tests/js/test_slide_sheet.js drives it under node with a fake element.
(function (root) {
  "use strict";

  const raf = (fn) => (root.requestAnimationFrame ? root.requestAnimationFrame(fn) : setTimeout(fn, 16));

  /** Show or hide `sheet` (and `scrim`, optional) with the slide.
   *  opts.ms: the longest the close may take before the sheet is hidden anyway (default 420).
   *  opts.now: skip the motion (a job change or a resize that takes the sheet's room away).
   *  opts.onHidden: called once the sheet is hidden after a close (not after a re-open).
   *  opts.ride: elements that take .is-in in step with the sheet but are never hidden. */
  function slide(sheet, scrim, open, opts) {
    if (!sheet) return;
    const o = opts || {}, els = [sheet, scrim].filter(Boolean), all = els.concat((o.ride || []).filter(Boolean));
    const st = sheet._slide || (sheet._slide = { open: false, timer: 0, end: null, wait: false });
    clearTimeout(st.timer);
    if (st.end) { sheet.removeEventListener("transitionend", st.end); st.end = null; }
    st.open = !!open;
    if (open) {
      const fromHidden = sheet.hidden;
      els.forEach((x) => { x.hidden = false; });
      if (o.now) { all.forEach((x) => x.classList.add("is-in")); return; }
      if (!fromHidden && !st.wait) { all.forEach((x) => x.classList.add("is-in")); return; }   // mid-close: re-target
      if (st.wait) return;                                                                     // already on its way in
      st.wait = true;
      raf(() => raf(() => { st.wait = false; if (st.open) all.forEach((x) => x.classList.add("is-in")); }));
      return;
    }
    all.forEach((x) => x.classList.remove("is-in"));
    const done = () => {
      if (st.open) return;
      clearTimeout(st.timer);
      if (st.end) { sheet.removeEventListener("transitionend", st.end); st.end = null; }
      const was = !sheet.hidden;
      els.forEach((x) => { x.hidden = true; });
      if (was && o.onHidden) o.onHidden();
    };
    if (o.now || sheet.hidden) { done(); return; }
    st.end = (e) => { if (e.target === sheet) done(); };
    sheet.addEventListener("transitionend", st.end);
    st.timer = setTimeout(done, o.ms || 420);
  }

  /** Is the sheet open (or on its way in)? */
  const isOpen = (sheet) => !!(sheet && sheet._slide && sheet._slide.open);

  const api = { slide, isOpen };
  root.SJSlide = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
