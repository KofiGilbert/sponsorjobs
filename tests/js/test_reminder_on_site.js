// (2027-01-01) Maud's reminders wait while a site's page is on screen (app.js orbOnSite, orbPoll).
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(path.join(__dirname, "..", "..", "ui", "static", "app.js"), "utf8");
const a = src.indexOf('  let orbSiteUrl = "";'), z = src.indexOf("  // Saved-search news used to be its own desktop notification", a);
assert(a > 0 && z > a);
(async () => {
  const seen = { asked: [], shown: [], hid: 0, on: {} };
  let open = true;
  const ready = { id: 7, type: "ready", text: "Resume ready for Acme" };
  const ORB = { on: true, cfg: { nudges: true }, seenAt: 0, nudge: null };
  const box = { ORB, URLSearchParams, Date, Number, String, BG_BUILD: null, AGENT: {}, console,
    window: { Panel: { isOpen: (t) => t === "browser" && open }, tailorShell: { isFocused: async () => true } },
    document: { hidden: false, addEventListener: (ev, fn) => { seen.on[ev] = fn; } },
    orbAutofillBar: () => null, orbTyping: () => false, orbWelcomeBusy: () => false, orbPush: () => {},
    orbHideMsg: () => { seen.hid++; ORB.nudge = null; }, orbShowNudge: (n) => { seen.shown.push(n.text); ORB.nudge = n; },
    // the engine: a bubble unless the page only looks (peek)
    orbApi: async (u) => { seen.asked.push(u); return { nudge: /peek=1/.test(u) ? null : ready, waiting: [ready], count: 1, badge: 0 }; } };
  vm.runInNewContext(src.slice(a, z) + "\nthis.poll = orbPoll;", box);
  const go = (url) => seen.on["sj:pane-url"]({ detail: { url } });
  go("https://accounts.google.com/v3/signin/challenge/pk");
  await box.poll();
  assert.deepStrictEqual(seen.shown, [], "no reminder over a site's page");
  assert(/peek=1/.test(seen.asked[0]) && ORB.waiting.length === 1, "only looked: not spent, and still in the chat's list");
  open = false; await box.poll();
  assert.deepStrictEqual(seen.shown, [ready.text], "the page closed: it shows");
  open = true; go("https://careers.acme.example/apply");
  assert.strictEqual(seen.hid, 1, "one already up steps back when a site opens");
  ORB.nudge = { id: "support" }; go("https://careers.acme.example/next");
  assert.strictEqual(seen.hid, 1, "the team's answer stays");
  console.log("ok");
})().catch((e) => { console.error(e); process.exit(1); });
