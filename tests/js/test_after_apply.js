// After the site confirms an application (ui/static/after_apply.js), under node with a fake pane and
// a fake clock: a sure confirmation (the success watch's matched record, or the apply agent's run
// ending on the confirmation) puts the Orb's computer away and celebrates at once, waits out the
// celebration, then closes the Browser and opens the Tracker on that card; anything less sure
// does nothing; a Browser that is not on screen, a visible batch, or the person moving on during
// the wait keeps the screen (the celebration still plays). tests/test_after_apply.py runs it.
"use strict";
const path = require("path");
const AA = require(path.join(__dirname, "..", "..", "ui", "static", "after_apply.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// a fake app: a clock, a pane, the active view, and a log of what happened, in order
function fakeApp() {
  const app = { now: 0, timers: [], log: [], view: "view-builder", paneShown: true };
  app.deps = {
    setTimeout: (f, ms) => { const t = { at: app.now + ms, f, off: false }; app.timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.off = true; },
    snapshot: () => ({ view: app.view, paneShown: app.paneShown }),
    endWork: () => { app.log.push("endWork"); },
    celebrate: () => { app.log.push("celebrate"); },
    closePane: () => { app.log.push("closePane"); app.paneShown = false; },
    showTracker: (sid, rid) => { app.log.push(`tracker:${sid}:${rid}`); app.view = "view-tracker"; },
  };
  app.tick = (ms) => {
    app.now += ms;
    for (const t of app.timers.splice(0)) {
      if (t.off) continue;
      if (t.at <= app.now) t.f(); else app.timers.push(t);
    }
  };
  return app;
}
const SURE = { ok: true, matched: true, record_id: 42, source_id: "amazon:10619093", stage: "applied" };

// ---- the sure confirmation: nothing during the celebration, then close, then the Tracker on that card
{
  const app = fakeApp();
  AA.plan(SURE, { paneShown: true }, app.deps);
  eq(app.log, ["endWork", "celebrate"], "the computer goes away and the ribbons play at once");
  app.tick(AA.WAIT_MS - 1);
  eq(app.log.length, 2, "nothing else moves while the Orb celebrates");
  app.tick(1);
  eq(app.log, ["endWork", "celebrate", "closePane", "tracker:amazon:10619093:42"], "the Browser closes, then the Tracker opens on the card");
  eq(app.view, "view-tracker", "the Tracker is what shows");
  assert(!app.paneShown, "the application pane is closed");
  app.tick(10000);
  eq(app.log.length, 4, "it happens once");
}
assert(AA.WAIT_MS >= 2500 && AA.WAIT_MS <= 4000, "about the length of the Orb's one celebration");

// ---- never on a false positive: no celebration, no close
for (const [why, info] of [
  ["no record matched this page", Object.assign({}, SURE, { matched: false, record_id: null })],
  ["the engine call failed", { ok: false }],
  ["no record id", Object.assign({}, SURE, { record_id: null })],
  ["matched is not literally true", Object.assign({}, SURE, { matched: "yes" })],
  ["the agent sent it but the page showed no confirmation",
   { agent: true, state: "submitted", record_id: 60, confirmed: false }],
  ["an agent line that is not a send", { agent: true, state: "ready", record_id: 60, confirmed: true }],
  ["an Auto run out of sight", { agent: true, state: "submitted", record_id: 60, confirmed: true, quiet: true }],
  ["no payload", null],
]) {
  const app = fakeApp();
  assert(!AA.isSure(info) && !AA.shouldClose(info, { paneShown: true }), "not sure: " + why);
  AA.plan(info, { paneShown: true }, app.deps);
  app.tick(AA.WAIT_MS * 3);
  eq(app.log, [], "nothing happens when " + why);
}

// ---- 2026-12-03, Capital One: the builder's Apply started the agent; its run ended on the
// confirmation. It celebrates, then closes and opens the Tracker (the old guard did nothing).
{
  const app = fakeApp();
  const agentLine = { agent: true, state: "submitted", record_id: 60, confirmed: true, steps: 6,
                      message: "Submitted. Marked as applied." };
  assert(AA.isSure(agentLine), "the agent's confirmed send is sure");
  AA.plan(agentLine, { paneShown: true, agentOn: true }, app.deps);
  eq(app.log, ["endWork", "celebrate"], "the computer is put away, the ribbons play");
  app.tick(AA.WAIT_MS);
  eq(app.log, ["endWork", "celebrate", "closePane", "tracker:null:60"], "then the Tracker, found by the record");
}
// ... and the success watch's road with the agent mode on (ctx.agentOn is not a reason to wait)
{
  const app = fakeApp();
  AA.plan(SURE, { paneShown: true, agentOn: true }, app.deps);
  app.tick(AA.WAIT_MS);
  eq(app.log.slice(-2), ["closePane", "tracker:amazon:10619093:42"], "agentOn: still closes");
}

// ---- the celebration plays but the screen stays: the Browser not on screen, or a visible batch
for (const [why, info, ctx] of [
  ["the Browser is not on screen", SURE, { paneShown: false }],
  ["a visible batch runs in the pane", SURE, { paneShown: true, batchOn: true }],
  ["the line is a batch's", { agent: true, state: "submitted", record_id: 61, confirmed: true, batch: true }, { paneShown: true }],
]) {
  const app = fakeApp();
  AA.plan(info, ctx, app.deps);
  app.tick(AA.WAIT_MS * 3);
  eq(app.log, ["endWork", "celebrate"], "celebrates, keeps the screen: " + why);
}

// ---- the person moves on during the celebration: their screen is left alone
{
  const app = fakeApp();
  AA.plan(SURE, { paneShown: true }, app.deps);
  app.tick(1000);
  app.view = "view-jobs";                     // opened Jobs from the side menu
  app.tick(AA.WAIT_MS);
  eq(app.log, ["endWork", "celebrate"], "another page opened: no close, no Tracker");
}
{
  const app = fakeApp();
  AA.plan(SURE, { paneShown: true }, app.deps);
  app.tick(1000);
  app.paneShown = false;                      // closed the Browser themselves
  app.tick(AA.WAIT_MS);
  eq(app.log, ["endWork", "celebrate"], "the Browser already closed: no Tracker jump");
}

// ---- a second confirmation replaces the first (one close, for the newest)
{
  const app = fakeApp();
  const cancel = AA.plan(SURE, { paneShown: true }, app.deps);
  app.tick(500);
  cancel();
  AA.plan(Object.assign({}, SURE, { record_id: 43, source_id: "gh:9" }), { paneShown: true }, app.deps);
  app.tick(AA.WAIT_MS);
  eq(app.log.filter((x) => !/endWork|celebrate/.test(x)), ["closePane", "tracker:gh:9:43"], "only the newest one acts");
}

// ---- a record the board keys by itself (no source_id from the engine) still opens the Tracker
{
  const app = fakeApp();
  AA.plan(Object.assign({}, SURE, { source_id: "" }), { paneShown: true }, app.deps);
  app.tick(AA.WAIT_MS);
  eq(app.log.slice(-2), ["closePane", "tracker:null:42"], "the Tracker opens, the card found by its record");
}

console.log("ok");
