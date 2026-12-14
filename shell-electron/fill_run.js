// (2026-12-07, Google Careers: "Checking your answers" for more than 8 hours, no way to stop it)
// Every Autofill run has an end that always comes, kept apart from main.js so it is tested
// without Electron (tests/js/test_fill_run.js):
//
//   * the person's Stop ends the run at once ("stopped"): the page is theirs from that moment;
//   * a run with no sign of life for idleMs ends itself ("stalled"): a page or a frame that never
//     answers a call never holds the Orb, the bar or the person;
//   * a run longer than maxMs ends itself ("too-long"), whatever it is doing;
//   * (2026-12-08, Microsoft Careers: Maud sat on "Reading the page..." and nothing happened, the
//     owner: "there should be a limit of how much time she can waste before she asks for help")
//     while the walk goes field by field, a field it has not finished in stuckMs ends the run
//     ("stuck"), and the field it was on is named so the person is asked about THAT field.
//     Progress is a field reached (field()), never only a line said: a run can talk and be stuck.
//
// run(work) races the work against that end. A cut run's work may still be pending somewhere
// (a call that never answers): its late result is dropped, and onCut lets the caller drop its
// calls too (the walk's run number, the agent's stop, the pointer).
"use strict";

const IDLE_MS = 120000;
const MAX_MS = 15 * 60000;
const STUCK_MS = 45000;

function createRunGuard(o) {
  o = o || {};
  const idleMs = Number(o.idleMs) > 0 ? Number(o.idleMs) : IDLE_MS;
  const maxMs = Number(o.maxMs) > 0 ? Number(o.maxMs) : MAX_MS;
  const stuckMs = Number(o.stuckMs) > 0 ? Number(o.stuckMs) : STUCK_MS;
  const pollMs = Number(o.pollMs) > 0 ? Number(o.pollMs) : 1000;
  const now = o.now || Date.now;
  // busy(): work outside the run's own lines that is alive and has its own limits (the finishing
  // agent waiting on the person's answer): a beat while it lasts
  const busy = typeof o.busy === "function" ? o.busy : () => false;
  let cur = null, seq = 0;

  function beat() { if (cur) cur.lastBeat = now(); }
  // the walk reached a field ({ name, ref, ... }): progress, and the field a stuck run names
  // field(null): the walk is between fields (reading the page again, planning): no field in hand
  function field(info) { if (!cur) return; const t = now(); cur.lastBeat = t; cur.lastField = info ? t : 0; cur.field = info || null; }
  // the walk is over (its end, the finish): the stuck limit is the walk's only
  function walkDone() { if (cur) { cur.lastField = 0; cur.field = null; } }

  function run(work) {
    if (cur) cur.end("superseded");                    // ONE run per pane: a new Autofill ends the old
    const r = { id: ++seq, started: now(), lastBeat: now(), lastField: 0, field: null, done: false, reason: "" };
    cur = r;
    let resolveEnd = null;
    const ended = new Promise((res) => { resolveEnd = res; });
    const timer = setInterval(() => {
      if (r.done) return;
      const t = now();
      if (busy()) r.lastBeat = t;
      if (t - r.started > maxMs) r.end("too-long");
      else if (r.lastField && t - r.lastField > stuckMs) r.end("stuck");
      else if (t - r.lastBeat > idleMs) r.end("stalled");
    }, pollMs);
    const close = () => { r.done = true; clearInterval(timer); if (cur === r) cur = null; };
    r.end = (reason) => {
      if (r.done) return;
      close();
      r.reason = reason;
      try { if (o.onCut) o.onCut(reason, r); } catch (e) { /* the end still comes */ }
      const out = { ok: false, reason: reason === "stopped" || reason === "superseded" || reason === "stuck" ? reason : "stalled", cut: reason };
      if (reason === "stuck" && r.field && r.field.name) out.field = String(r.field.name);
      resolveEnd(out);
    };
    const p = Promise.resolve().then(work).then(
      (v) => { if (!r.done) close(); return v; },
      (e) => { if (!r.done) close(); throw e; });
    return Promise.race([p, ended]);
  }

  // the person's Stop: true when a run was ended
  function stop() { if (!cur) return false; cur.end("stopped"); return true; }
  function active() { return !!cur; }
  // the field the run is on now (the stuck end points at it), or null
  function current() { return cur ? cur.field : null; }
  return { run, beat, field, walkDone, stop, active, current };
}

// The bar's one line when a run was cut. "stopped": the person's own Stop; else the page stopped
// answering and the Orb let go (what is left is named by the end line that follows, if it can read).
function cutLine(reason, field) {
  if (reason === "stopped") return "Stopped. The page is yours from here.";
  if (reason === "stuck") return field ? "I got stuck on \u201c" + field + "\u201d. Please fill it here, then press Done." : "I got stuck here. Please carry on from here, then press Done.";
  return "The page stopped answering, so I stopped. The page is yours from here.";
}

module.exports = { createRunGuard, cutLine, IDLE_MS, MAX_MS, STUCK_MS };
