// shell-electron/fill_run.js under node (2026-12-07, Google Careers: "Checking your answers" for
// more than 8 hours with no Stop). Every Autofill run ends: the person's Stop, no sign of life, or
// too long. tests/test_agent_engineer.py runs it.
"use strict";
const path = require("path");
const R = require(path.join(__dirname, "..", "..", "shell-electron", "fill_run.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const never = () => new Promise(() => {});              // a frame call that never answers

(async () => {
  // 1. a run that finishes on its own gives its own result, and the guard is free again
  {
    const g = R.createRunGuard({ idleMs: 200, pollMs: 10 });
    const v = await g.run(async () => { await sleep(20); return { ok: true, filled: 3 }; });
    assert(v && v.ok && v.filled === 3, "the run's own result: " + JSON.stringify(v));
    assert(!g.active(), "nothing running after it");
  }
  // 2. a run waiting on a call that never answers ends by itself, and says why
  {
    const cuts = [];
    const g = R.createRunGuard({ idleMs: 80, pollMs: 10, onCut: (why) => cuts.push(why) });
    const t0 = Date.now();
    const v = await g.run(never);
    assert(v && v.ok === false && v.reason === "stalled" && v.cut === "stalled", "a silent run is cut: " + JSON.stringify(v));
    assert(Date.now() - t0 < 1000, "and soon, not hours later");
    assert(cuts.join() === "stalled", "the caller hears it once to drop its calls: " + cuts.join());
    assert(!g.active(), "the guard is free");
  }
  // 3. a run that keeps saying what it does is never cut while it moves
  {
    const g = R.createRunGuard({ idleMs: 60, pollMs: 10 });
    const v = await g.run(async () => { for (let i = 0; i < 10; i++) { await sleep(25); g.beat(); } return { ok: true }; });
    assert(v && v.ok === true, "a long walk that moves runs to its end: " + JSON.stringify(v));
  }
  // 4. the finishing agent waiting on the person (busy) is alive
  {
    let agentBusy = true;
    const g = R.createRunGuard({ idleMs: 50, pollMs: 10, busy: () => agentBusy });
    const v = await g.run(async () => { await sleep(200); return { ok: true, agent: true }; });
    assert(v && v.ok === true, "an agent waiting on the person is never cut as silent: " + JSON.stringify(v));
    agentBusy = false;
  }
  // 5. the person's Stop ends the run at once, the page is theirs
  {
    const cuts = [];
    const g = R.createRunGuard({ idleMs: 100000, pollMs: 10, onCut: (why) => cuts.push(why) });
    const p = g.run(never);
    await sleep(20);
    const t0 = Date.now();
    assert(g.stop() === true, "Stop ended a run");
    const v = await p;
    assert(v.reason === "stopped" && Date.now() - t0 < 50, "stopped at once: " + JSON.stringify(v));
    assert(cuts.join() === "stopped", "the caller drops its calls: " + cuts.join());
    assert(g.stop() === false, "a second Stop has nothing to end");
  }
  // 6. too long, even while it keeps beating
  {
    const g = R.createRunGuard({ idleMs: 100000, maxMs: 60, pollMs: 10 });
    let going = true;
    const v = await g.run(async () => { while (going) { await sleep(10); g.beat(); } });
    going = false;
    assert(v.reason === "stalled" && v.cut === "too-long", "a run past its cap ends: " + JSON.stringify(v));
  }
  // 7. a new Autofill ends the old run (superseded, said by nothing), the new one runs
  {
    const cuts = [];
    const g = R.createRunGuard({ idleMs: 100000, pollMs: 10, onCut: (why) => cuts.push(why) });
    const old = g.run(never);
    const fresh = g.run(async () => ({ ok: true, fresh: true }));
    const [a, b] = await Promise.all([old, fresh]);
    assert(a.reason === "superseded" && b.fresh, "old superseded, new done: " + JSON.stringify([a, b]));
  }
  // 8. a late answer from a cut run changes nothing, and a work that throws still throws
  {
    const g = R.createRunGuard({ idleMs: 30, pollMs: 10 });
    let late = null;
    const v = await g.run(() => new Promise((res) => { late = res; }));
    late({ ok: true, late: true });
    await sleep(5);
    assert(v.reason === "stalled" && !g.active(), "the late answer is dropped");
    let threw = false;
    try { await g.run(async () => { throw new Error("boom"); }); } catch (e) { threw = /boom/.test(e.message); }
    assert(threw && !g.active(), "an error is the caller's, the guard is free");
  }
  // 10. (2026-12-08, Microsoft Careers) a field the walk cannot get past ends the run as stuck,
  // naming the field, even while lines keep coming (talking is not progress)
  {
    const cuts = [];
    const g = R.createRunGuard({ idleMs: 100000, stuckMs: 60, pollMs: 10, onCut: (why, r) => cuts.push(why + ":" + (r.field && r.field.ref)) });
    const t0 = Date.now();
    let going = true;
    const v = await g.run(async () => { g.field({ name: "Where would you like to apply", ref: "r7", top: true }); while (going) { await sleep(10); g.beat(); } });
    going = false;
    assert(v.ok === false && v.reason === "stuck" && v.cut === "stuck" && v.field === "Where would you like to apply", "stuck, named: " + JSON.stringify(v));
    assert(Date.now() - t0 < 1000, "soon");
    assert(cuts.join() === "stuck:r7", "the caller gets the field to hand over: " + cuts.join());
  }
  // 11. fields that keep coming are progress; between fields (a page read again, the plan) and
  // after the walk (the finish) there is no field in hand, so no stuck end
  {
    const g = R.createRunGuard({ idleMs: 100000, stuckMs: 60, pollMs: 10 });
    const v = await g.run(async () => {
      for (let i = 0; i < 8; i++) { g.field({ name: "f" + i, ref: "r" + i }); await sleep(30); }
      g.field(null); await sleep(150);                  // round 2's read and plan
      assert(g.current() === null, "no field in hand between rounds");
      g.field({ name: "late", ref: "rl" }); await sleep(20); g.walkDone(); await sleep(150);   // the finish
      return { ok: true };
    });
    assert(v && v.ok === true, "a walk that moves is never stuck: " + JSON.stringify(v));
  }
  // 9. the end lines: plain, the page is the person's
  assert(/stuck on \u201cLocation\u201d.*Done/.test(R.cutLine("stuck", "Location")) && /Done/.test(R.cutLine("stuck")), R.cutLine("stuck", "Location"));
  assert(/^Stopped\. The page is yours/.test(R.cutLine("stopped")), R.cutLine("stopped"));
  assert(/stopped answering/.test(R.cutLine("stalled")) && /yours/.test(R.cutLine("too-long")), R.cutLine("stalled"));
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

// (2026-12-07) the frames' CDP adapter: a command that never answers ends with an error in time,
// a frame read through it (evalIn) fails instead of holding the fill forever
(async () => {
  const F = require(path.join(__dirname, "..", "..", "shell-electron", "frames.js"));
  const EventEmitter = require("events");
  const dbg = new EventEmitter();
  dbg.sendCommand = (method) => (method === "Page.getFrameTree" ? Promise.resolve({ frameTree: {} }) : new Promise(() => {}));
  const cdp = F.electronCdp(dbg, { ms: 40, awaitMs: 60 });
  const t0 = Date.now();
  let err = "";
  try { await F.evalIn(cdp, { contextId: 1, sessionId: "s" }, "window.TailorAutofill.pageBlocker()"); } catch (e) { err = e.message; }
  assert(/no answer in 60ms/.test(err) && Date.now() - t0 < 500, "a frame that never answers: an error in time: " + err);
  err = "";
  try { await cdp.send("DOM.getFrameOwner", { frameId: "x" }, "s"); } catch (e) { err = e.message; }
  assert(/DOM\.getFrameOwner: no answer in 40ms/.test(err), "every command has a limit: " + err);
  const ok = await cdp.send("Page.getFrameTree", {});
  assert(ok && ok.frameTree, "a command that answers is untouched");
  assert(F.cdpLimit("Runtime.evaluate", { awaitPromise: true }) === F.CDP_AWAIT_MS && F.cdpLimit("Runtime.evaluate", {}) === F.CDP_MS,
         "only an awaited evaluate gets the long limit");
  cdp.dispose();
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
