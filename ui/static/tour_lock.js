/* The tour holds the app (2026-12-23, the owner: "when a new user installs the app and the tour
 * begins, they can ignore the tour and be clicking around ... ensure that they cannot click any
 * button until they have finished clicking next through the tour").
 *
 * Research (2026-12-23): Shepherd.js blocks the page with its modal overlay and, with
 * canClickTarget false, the highlighted part too; Intro.js has disableInteraction plus
 * exitOnOverlayClick and exitOnEsc (both off for a tour that must be finished); Appcues' "hard
 * backdrop" blocks every app element; Userflow pairs "block clicks" with a button that moves the
 * tour on. The ARIA modal dialog pattern keeps Tab inside the dialog. Here no dim: the page under
 * the tour is what the tour shows, so the layer is clear.
 *
 * The pure parts, for the app page (app.js, "the tour holds the app"), Maud's page (orb.js) and
 * node tests (tests/js/test_tour_lock.js):
 *
 *  decide(s)        is the lock on? {want, bubble, missSince, now, grace} -> {on, missSince}. Wanted
 *                   from Maud's hello to Done; lifted when her bubble has not been on screen with its
 *                   buttons for `grace` ms (never a person locked out with no way on).
 *  verdict(e, s)    what one event does while it is on: "let" (the app's own click or focus, a
 *                   system pop-up's, the computer's own quit/close/hide/minimise keys), "block",
 *                   "nudge" (blocked, and Next is shown: a press, Enter or Space), "focus" (blocked,
 *                   and the keyboard goes to the bubble: Tab).
 *  trap(n, i, back) the next of n buttons for Tab (Shift+Tab: back), round and round.
 *  install(win, h)  the clear layer and the one listener that runs before every other (window,
 *                   capture). h: {pass(target), nudge(), focus()}. Returns {set(on, passMode), on()}.
 */
(function (root) {
  "use strict";
  const POINTER = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick",
    "contextmenu", "wheel", "touchstart", "touchmove", "touchend", "dragstart", "dragover", "drop"];
  const KEYS = ["keydown", "keypress", "keyup", "beforeinput", "paste", "cut"];
  const KEY_TYPES = new Set(["keydown", "keypress", "keyup"]);

  function decide(s) {
    s = s || {};
    const now = Number(s.now) || 0, grace = Number(s.grace) || 0;
    if (!s.want) return { on: false, missSince: 0 };
    if (s.bubble) return { on: true, missSince: 0 };
    const since = Number(s.missSince) || now;
    return { on: now - since < grace, missSince: since };
  }

  function verdict(e, s) {
    s = s || {};
    if (!e || !s.on || !e.isTrusted) return "let";           // the app's own clicks and focus pass
    if (s.pass) return "let";                                 // a system pop-up over the tour
    const t = e.type;
    if (KEY_TYPES.has(t)) {
      const k = String(e.key || "");
      if ((e.metaKey || e.ctrlKey) && /^[qwhm]$/i.test(k)) return "let";   // the computer's own
      if (t !== "keydown") return "block";
      if (k === "Tab") return "focus";
      if (k === "Enter" || k === " " || k === "Spacebar") return "nudge";
      return "block";
    }
    if (t === "pointerdown" || (t === "mousedown" && !s.pointerEvents)) return "nudge";
    return "block";
  }

  function trap(n, i, back) {
    n = Number(n) || 0;
    if (n <= 0) return -1;
    if (!(i >= 0 && i < n)) return back ? n - 1 : 0;
    return back ? (i - 1 + n) % n : (i + 1) % n;
  }

  function install(win, h) {
    h = h || {};
    const doc = win.document;
    let on = false, pass = false, layer = null;
    const hasPointer = typeof win.PointerEvent === "function";
    function el() {
      if (layer && layer.isConnected) return layer;
      layer = doc.createElement("div");
      layer.id = "tourShield";
      layer.className = "tour-shield";
      layer.setAttribute("aria-hidden", "true");
      layer.hidden = true;
      (doc.body || doc.documentElement).appendChild(layer);
      return layer;
    }
    function gate(e) {
      if (!on) return;
      let p = false;
      try { p = !!(h.pass && h.pass(e.target)); } catch (err) { p = false; }
      const v = verdict(e, { on, pass: p, pointerEvents: hasPointer });
      if (v === "let") return;
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
      if (v === "nudge" && h.nudge) { try { h.nudge(); } catch (err) { /* blocked all the same */ } }
      if (v === "focus" && h.focus) { try { h.focus(); } catch (err) { /* blocked all the same */ } }
    }
    for (const t of POINTER.concat(KEYS)) win.addEventListener(t, gate, { capture: true, passive: false });
    return {
      set(next, passMode) {
        next = !!next; pass = next && !!passMode;
        if (next || layer) {
          const l = el();
          // written only when it changes: setting `hidden` again is still a mutation, and the app
          // repaints Maud on every `hidden` mutation (a loop that froze the page after Done)
          if (l.hidden !== !next) l.hidden = !next;
          if (l.classList.contains("is-pass") !== pass) l.classList.toggle("is-pass", pass);   // a system pop-up takes its own clicks
        }
        if (next === on) return false;
        on = next;
        doc.documentElement.classList.toggle("tour-locked", on);
        if (on) {                                             // nothing typed lands in the page
          const a = doc.activeElement;
          if (a && a !== doc.body && a.blur && !(h.pass && h.pass(a))) { try { a.blur(); } catch (err) { /* fine */ } }
        }
        return true;
      },
      on: () => on,
    };
  }

  const api = { decide, verdict, trap, install, POINTER, KEYS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TourLock = api;
})(typeof window !== "undefined" ? window : globalThis);
