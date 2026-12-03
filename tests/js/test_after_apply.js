// After the site confirms an application (ui/static/after_apply.js), under node with a fake pane and
// a fake clock: a confirmation that marked the application Applied waits out the Orb's one
// celebration, then closes the Browser and opens the Tracker on that card; anything less sure, a
// run the apply agent owns, a Browser that is not on screen, or the person moving on during the
// wait leaves the screen alone. tests/test_after_apply.py runs it.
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
  AA.plan(SURE, { paneShown: true, agentOn: false }, app.deps);
  app.tick(AA.WAIT_MS - 1);
  eq(app.log, [], "nothing moves while the Orb celebrates");
  app.tick(1);
  eq(app.log, ["closePane", "tracker:amazon:10619093:42"], "the Browser closes, then the Tracker opens on the card");
  eq(app.view, "view-tracker", "the Tracker is what shows");
  assert(!app.paneShown, "the application pane is closed");
  app.tick(10000);
  eq(app.log.length, 2, "it happens once");
}
assert(AA.WAIT_MS >= 2500 && AA.WAIT_MS <= 4000, "about the length of the Orb's one celebration");

// ---- never on a false positive, or when it is not the person's screen
for (const [why, info, ctx] of [
  ["no record matched this page", Object.assign({}, SURE, { matched: false, record_id: null }), { paneShown: true }],
  ["the engine call failed", { ok: false }, { paneShown: true }],
  ["no record id", Object.assign({}, SURE, { record_id: null }), { paneShown: true }],
  ["matched is not literally true", Object.assign({}, SURE, { matched: "yes" }), { paneShown: true }],
  ["the Browser is not on screen (a quiet Auto run)", SURE, { paneShown: false }],
  ["the apply agent owns the pane", SURE, { paneShown: true, agentOn: true }],
  ["no payload", null, { paneShown: true }],
]) {
  const app = fakeApp();
  assert(!AA.shouldClose(info, ctx), "shouldClose is false: " + why);
  AA.plan(info, ctx, app.deps);
  app.tick(AA.WAIT_MS * 3);
  eq(app.log, [], "nothing closes when " + why);
}

// ---- the person moves on during the celebration: their screen is left alone
{
  const app = fakeApp();
  AA.plan(SURE, { paneShown: true }, app.deps);
  app.tick(1000);
  app.view = "view-jobs";                     // opened Jobs from the side menu
  app.tick(AA.WAIT_MS);
  eq(app.log, [], "another page opened: no close, no Tracker");
}
{
  const app = fakeApp();
  AA.plan(SURE, { paneShown: true }, app.deps);
  app.tick(1000);
  app.paneShown = false;                      // closed the Browser themselves
  app.tick(AA.WAIT_MS);
  eq(app.log, [], "the Browser already closed: no Tracker jump");
}

// ---- a second confirmation replaces the first (one close, for the newest)
{
  const app = fakeApp();
  const cancel = AA.plan(SURE, { paneShown: true }, app.deps);
  app.tick(500);
  cancel();
  AA.plan(Object.assign({}, SURE, { record_id: 43, source_id: "gh:9" }), { paneShown: true }, app.deps);
  app.tick(AA.WAIT_MS);
  eq(app.log, ["closePane", "tracker:gh:9:43"], "only the newest one acts");
}

// ---- a record the board keys by itself (no source_id from the engine) still opens the Tracker
{
  const app = fakeApp();
  AA.plan(Object.assign({}, SURE, { source_id: "" }), { paneShown: true }, app.deps);
  app.tick(AA.WAIT_MS);
  eq(app.log, ["closePane", "tracker:null:42"], "the Tracker opens, no card to ring");
}

console.log("ok");
