/* The fill's trail (2026-12-02, the owner): ONE bubble that updates in place while a form is
 * filled. (2026-12-03, the owner: "no ticks, no stacked list") it shows ONE line, the step now,
 * the way a status line does; when the next step starts the old line fades out as the new one
 * fades in (app.js trailDraw, the CSS; a plain swap under reduced motion). No tick, no count:
 *
 *   Reading the page…  ->  Filling Work Experience 2…  ->  Checking your answers…
 *
 * A step that finishes keeps its line until the next step (its final words, "Contact details: 6
 * filled", are the chat's checklist's, never the bubble's).
 *
 * Steps are SECTIONS of the form (shell-electron/guided.js sends them), never single fields.
 * Every change stays on screen at least ``minMs`` (2 s): updates that come faster wait in a queue,
 * and when the queue falls behind the older steps are passed over (they are in the chat's
 * checklist all the same). While the person's pointer rests on the bubble its timer stops. The
 * line that ends the fill (what needs the person, or all done) replaces the trail, after the last
 * step's 2 s. hold(msg) shows one line for at least 2 s and makes the next one wait ("Got it ✓
 * Carrying on.").
 *
 * Pure: the clock, the timers and the drawing are passed in, so node and the browser tests run it
 * (tests/js/test_fill_trail.js). app.js owns the drawing (the Browser bar, which the Orb's bubble
 * copies). */
(function (root) {
  "use strict";
  const MAX = 1;

  // o: { render(view), now?, setTimeout?, clearTimeout?, minMs? }. view is
  //   { lines: [{ text, done }] }  the trail (1 to 3 lines, oldest first), or
  //   { msg }                      the line after it (app.js say()'s message).
  function createTrail(o) {
    const opts = o || {};
    const minMs = Number(opts.minMs) >= 0 ? Number(opts.minMs) : 2000;
    const now = opts.now || (() => Date.now());
    const later = opts.setTimeout || ((f, ms) => setTimeout(f, ms));
    const cancel = opts.clearTimeout || ((t) => clearTimeout(t));
    const render = opts.render || (() => {});
    let lines = [];            // this trail's steps: { key, text, done }
    let queue = [];            // what waits to be shown
    let shownAt = -Infinity;   // when the bubble last changed
    let holdUntil = 0;         // a held line keeps the next one waiting until then
    let timer = null, hovered = false, active = false;

    // the step now: the newest line, in the words it started with
    function view() {
      return lines.slice(-MAX).map((l) => ({ text: l.step || l.text, done: false }));
    }
    function apply(op) {
      // (2026-12-02: "Read the page ✓ / Read the page ✓", "Clicking Save / Clicking Save") the same
      // words as the line before are never a second line
      const lastLine = lines[lines.length - 1];
      const sameWords = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
      if (op.kind === "step" && lastLine && sameWords(lastLine.text, op.text)) { lastLine.key = op.key || lastLine.key; lastLine.done = false; return; }
      if (op.kind === "done" && op.text) {
        const mine = lines.filter((x) => !x.done && (!op.key || x.key === op.key)).pop();
        const before = mine ? lines[lines.indexOf(mine) - 1] : lastLine;
        if (before && before !== mine && before.done && sameWords(before.text, op.text)) { if (mine) lines.splice(lines.indexOf(mine), 1); return; }
      }
      if (op.kind === "step") {
        for (const l of lines) l.done = true;            // a new step: the one before it finished
        lines.push({ key: op.key || "", text: String(op.text || ""), step: String(op.text || ""), done: false });
      } else if (op.kind === "done") {
        const l = lines.filter((x) => !x.done && (!op.key || x.key === op.key)).pop();
        if (l) { l.done = true; if (op.text) l.text = String(op.text); if (op.plain) l.plain = true; }
        else lines.push(Object.assign({ key: op.key || "", text: String(op.text || ""), step: String(op.text || ""), done: true }, op.plain ? { plain: true } : {}));
      } else if (op.kind === "drop") {
        lines = lines.filter((x) => x.key !== op.key);
      }
      if (lines.length > 12) lines = lines.slice(-12);
    }
    function pump() {
      if (timer || hovered || !queue.length) return;
      const wait = Math.max(shownAt + minMs, holdUntil) - now();
      if (wait > 0) { timer = later(() => { timer = null; pump(); }, wait); return; }
      let op = queue.shift();
      if (op.kind === "end") {
        // the trail is over: its last line gives way to the message (a later one wins, but a
        // "nothing to say" never wipes a real line waiting beside it: the bar went blank at the end)
        while (queue.length && queue[0].kind === "end") { const nx = queue.shift(); if (nx.msg || !op.msg) op = nx; }
        active = false; lines = [];
        shownAt = now();
        holdUntil = op.hold ? shownAt + minMs : 0;
        render({ msg: op.msg });
        if (queue.length) pump();
        return;
      }
      const was = JSON.stringify(view());
      apply(op);
      // one visible change: a step that finished and the step after it go together
      while (queue.length && op.kind === "done" && queue[0].kind === "step") apply(op = queue.shift());
      // fallen behind (more than two sections waiting): straight to the newest, the rest are
      // in the chat's checklist
      const steps = () => queue.filter((x) => x.kind === "step").length;
      while (steps() > 2 && queue[0] && queue[0].kind !== "end") apply(queue.shift());
      // a step that finished with no new one after it changes nothing on screen: no drawing, and
      // the next line does not wait for it
      if (JSON.stringify(view()) !== was || !lines.length) {
        shownAt = now();
        render({ lines: view() });
      }
      if (queue.length) pump();
    }
    const push = (op) => { queue.push(op); pump(); };

    return {
      // a new step (the step before it finishes): "Work history"
      step(key, text) { active = true; push({ kind: "step", key, text }); },
      // the step ``key`` finished, with its final words: "Contact details: 6 filled"; ``plain``: no
      // tick (a step nothing read back, so it is never claimed as done)
      done(key, text, plain) { if (!active && !lines.length && !queue.length) return; push({ kind: "done", key, text, plain: !!plain }); },
      // the step ``key`` did not do what it said: it leaves the trail
      drop(key) { if (!lines.length && !queue.length) return; push({ kind: "drop", key }); },
      // the trail ends: ``msg`` replaces it once the last line has had its time
      end(msg) { push({ kind: "end", msg }); },
      // one line held for at least minMs ("Got it. Carrying on."), the next waits for it
      hold(msg) { push({ kind: "end", msg, hold: true }); },
      // the person's pointer rests on the bubble: nothing changes until it leaves
      hover(on) {
        hovered = !!on;
        if (hovered && timer) { cancel(timer); timer = null; }
        if (!hovered) pump();
      },
      // is a line queued to end the trail (the fill's own last line)?
      ending() { return queue.some((x) => x.kind === "end" && x.msg); },
      // does a message have to wait its turn (a trail runs, a line is held, a change is queued)?
      busy() { return active || queue.length > 0 || now() < holdUntil; },
      active() { return active; },
      // the bar was cleared or taken over: everything waiting is dropped
      reset() { if (timer) cancel(timer); timer = null; queue = []; lines = []; active = false; holdUntil = 0; },
      _view: view,
    };
  }

  const api = { createTrail, MAX };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FillTrail = api;
})(typeof window !== "undefined" ? window : globalThis);
