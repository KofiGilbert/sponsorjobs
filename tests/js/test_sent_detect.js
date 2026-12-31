// shell-electron/sent_detect.js under node: each kind of evidence on its own, the way they
// combine, once per record, the click they depend on, and the one ask when the person moves on
// with no evidence. tests/test_sent_detection.py runs it. Made-up sites and ids.
"use strict";
const fs = require("fs");
const path = require("path");
const D = require(path.join(__dirname, "..", "..", "shell-electron", "sent_detect.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ------------------------------------------------------------------ the network classifier
const NET = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "fixtures", "sent", "network_patterns.json"), "utf8"));
for (const r of NET.sent) {
  const c = D.classifyRequest(r, new Set());
  assert(c && c.kind === "network-ats" && c.ats === r.ats, `${r.ats} submit is recognised: ${JSON.stringify(c)}`);
  assert(!/[?]/.test(c.path) && !/7000001|0000-4000/.test(c.path), `${r.ats}: only a path shape is kept, never the query or ids: ${c.path}`);
  eq(Object.keys(c).sort(), ["ats", "host", "kind", "method", "path", "status"], `${r.ats}: nothing but method, host, path shape, status`);
}
for (const r of NET.not_sent) {
  const sites = new Set(["example.com", "ashbyhq.com"]);
  const c = D.classifyRequest(r, sites);
  if (r.at_most === "network") assert(!c || c.kind === "network", `${r.why}: never a known submit`);
  else assert(c === null, `${r.why}: not an application being sent, got ${JSON.stringify(c)}`);
}
// a generic form post to the application's own site, and only to it
eq(D.classifyRequest({ method: "POST", url: "https://careers.example.com/apply/submit-form", status: 200, type: "Document" }, new Set(["example.com"])).kind,
   "network", "a form post to the application's own site");
eq(D.classifyRequest({ method: "POST", url: "https://careers.example.com/apply/submit-form", status: 200 }, new Set(["other.com"])),
   null, "the same post to a site the application is not on");
eq(D.classifyRequest({ method: "POST", url: "https://careers.example.com/a.png", status: 200, type: "Image" }, new Set(["example.com"])),
   null, "an image is not a form post");
eq(D.pathShape("/acme/jobs/7000001"), "/acme/jobs/:n", "numbers blanked");
eq(D.pathShape("/x/00000000-0000-4000-8000-000000000006/apply"), "/x/:id/apply", "ids blanked");

// ------------------------------------------------------------------------- the combiner
let clock = 10_000_000;
// the shell's own looks at the page after a send with no thank-you text: every few seconds, clean
const watched = (det) => { det.look(); clock += D.HOLD_MS + 1; det.look(); };
const fired = [], asked = [];
const mk = () => D.createDetector({ now: () => clock, onFire: (r) => fired.push(r), onAsk: (a) => asked.push(a) });
const GH = "https://job-boards.greenhouse.io/acme/jobs/7000001";

// (2026-12-24, Outreach and BioMarin marked Applied with no Submit press) with no press of the
// person's own Submit in this watch, no thank-you text counts
let d = mk();
d.arm({ recordId: 21, startUrl: GH, fillUrl: GH });
d.signal({ kind: "page", how: "marker", pageUrl: GH });
d.signal({ kind: "page", how: "model", pageUrl: GH });
eq(fired.length, 0, "a thank-you text with no Submit press never fires");
// a press older than this watch (the job page's Apply) is no Submit either
d = mk();
d.arm({ recordId: 22, startUrl: GH, fillUrl: GH });
d.signal({ kind: "probe", clickAt: clock - 60_000, filledAtClick: 0, filledNow: 0, fieldsNow: 4 });
d.signal({ kind: "page", how: "marker", pageUrl: GH });
eq(fired.length, 0, "a press from before the watch never makes a thank-you text count");
// the page seen a moment before the click note is read: counted once the click comes first
d = mk();
d.arm({ recordId: 23, startUrl: GH, fillUrl: GH });
d.signal({ kind: "page", how: "marker", pageUrl: GH + "/confirmation" });
d.signal({ kind: "probe", clickAt: clock, filledAtClick: 8, filledNow: 0, fieldsNow: 0 });
eq([fired.length, fired[0] && fired[0].recordId], [1, 23], "a thank-you page right after the click fires");
fired.length = 0;

// (a) after the Submit press, the thank-you page alone is enough: the recipe's marker, or the model's reading
d = mk();
d.arm({ recordId: 1, startUrl: GH, fillUrl: GH });
d.signal({ kind: "submit-click", at: clock, filled: 10 });
d.signal({ kind: "page", how: "marker", pageUrl: GH + "/confirmation" });
eq(fired.length, 1, "a marker fires");
eq([fired[0].recordId, fired[0].how, fired[0].label], [1, "marker", "thank-you page"], "what fired");
d.signal({ kind: "page", how: "model", pageUrl: GH + "/confirmation" });
eq(fired.length, 1, "once per record: a second signal adds nothing");
d.arm({ recordId: 1, startUrl: GH, fillUrl: GH });
d.signal({ kind: "page", how: "marker" });
eq(fired.length, 1, "the same record re-armed in this session never fires twice");
d.forget(1);
d.arm({ recordId: 1, startUrl: GH, fillUrl: GH });
d.signal({ kind: "submit-click", at: clock + 1, filled: 10 });
d.signal({ kind: "page", how: "model", res: { matched: true, record_id: 1 } });
eq([fired.length, fired[1].how, !!fired[1].res], [2, "model", true], "Fill again: a new send counts, the model's own reply rides along");

// a confirmation inside a frame is page evidence too
d = mk();
d.arm({ recordId: 2, startUrl: "https://www.example-careers.com/job/9", fillUrl: "https://www.example-careers.com/job/9" });
d.signal({ kind: "submit-click", at: clock, filled: 10 });
d.signal({ kind: "page", how: "marker", frame: true, pageUrl: "https://boards.greenhouse.io/embed/job_app?for=x" });
eq(fired[fired.length - 1].recordId, 2, "a frame's thank-you page fires");

// (b) + (c) the Instacart case: the form sits in a Greenhouse frame; after the person's click it
// posts to Greenhouse, then the frame resets to a blank form. Neither alone fires, together they do.
const INSTA = "https://instacart.careers/job/?gh_jid=7000007";
const FRAME = "https://boards.greenhouse.io/embed/job_app?for=instacart&token=7000007";
d = mk();
let n = fired.length;
d.arm({ recordId: 3, startUrl: INSTA, fillUrl: INSTA });
d.signal({ kind: "network", method: "POST", url: FRAME.replace("?", "/x?"), status: 200 });
eq(fired.length, n, "a post before any click of the person's is not evidence");
d.signal({ kind: "probe", frame: true, frameUrl: FRAME, url: FRAME, clickAt: clock - 1000, filledAtClick: 14, filledNow: 14, fieldsNow: 20 });
d.signal({ kind: "network", method: "POST", url: "https://boards.greenhouse.io/embed/job_app?for=instacart&token=7000007", status: 302 });
eq(fired.length, n, "the Greenhouse post alone (0.8) does not fire: a 200 with errors keeps the form");
assert(d.state().evidence.some((e) => e.label === "sent to Greenhouse"), "but it is kept as evidence");
clock += 3000;
d.signal({ kind: "probe", frame: true, frameUrl: FRAME, url: FRAME, clickAt: clock - 4000, filledAtClick: 14, filledNow: 0, fieldsNow: 20 });
eq(fired.length, n, "post + the frame reset to blank waits for a look at the page");
watched(d);
eq(fired.length, n + 1, "and fires when the page stays clean");
const last = fired[fired.length - 1];
eq(last.how, "combined", "two kinds together");
eq(last.evidence.map((e) => e.kind), ["network-ats", "form-reset"], "the evidence, strongest first");
assert(last.confidence >= D.FIRE_AT, "over the bar");

// the real order in the shell: the site's post answers in under a second, the page's click note
// is read a few seconds later; the post still counts once the click turns out to have come first
d = mk(); n = fired.length;
d.arm({ recordId: 30, startUrl: INSTA, fillUrl: INSTA });
const clickAt = clock;
clock += 700;
d.signal({ kind: "network", method: "POST", url: "https://boards.greenhouse.io/embed/job_app?for=instacart&token=7000007", status: 200 });
eq(d.state().evidence.length, 0, "a post with no click known yet waits");
clock += 2000;
d.signal({ kind: "probe", frame: true, frameUrl: FRAME, url: FRAME, clickAt, filledAtClick: 14, filledNow: 0, fieldsNow: 20 });
watched(d);
eq([fired.length, fired[fired.length - 1].evidence.map((e) => e.kind).join("+")], [n + 1, "network-ats+form-reset"],
   "the waiting post counts once the click is read, with the reset it fires");
// a post from BEFORE the click never counts
d = mk(); n = fired.length;
d.arm({ recordId: 31, startUrl: INSTA, fillUrl: INSTA });
d.signal({ kind: "network", method: "POST", url: "https://boards.greenhouse.io/embed/job_app?for=instacart", status: 200 });
clock += 500;
d.signal({ kind: "probe", frame: true, frameUrl: FRAME, url: FRAME, clickAt: clock, filledAtClick: 14, filledNow: 14, fieldsNow: 20 });
eq(d.state().evidence.length, 0, "a post that came before the person's click is not about it");

// a reset alone never fires, and a post to the site's own address with it does not either: any save
// looks the same (2026-12-31, JPMorgan Chase on Oracle). The page's own words decide.
d = mk(); n = fired.length;
d.arm({ recordId: 4, startUrl: "https://jobs.example.com/apply/1", fillUrl: "https://jobs.example.com/apply/1" });
d.signal({ kind: "probe", url: "https://jobs.example.com/apply/1", clickAt: clock - 500, filledAtClick: 9, filledNow: 9, fieldsNow: 12 });
d.signal({ kind: "probe", url: "https://jobs.example.com/apply/1", clickAt: clock - 500, filledAtClick: 9, filledNow: 0, fieldsNow: 12 });
eq(fired.length, n, "a cleared form alone is not proof (a site may clear on an error)");
d.signal({ kind: "network", method: "POST", url: "https://jobs.example.com/api/applications", status: 201, type: "Fetch" });
watched(d);
eq(fired.length, n, "a form post to the site + the cleared form is not proof");
d.signal({ kind: "page", how: "model", pageUrl: "https://jobs.example.com/apply/1/done" });
eq([fired.length, fired[fired.length - 1].label], [n + 1, "thank-you page"], "the page's own words are");

// a reset needs a form that was really filled, and the click
d = mk(); n = fired.length;
d.arm({ recordId: 5, startUrl: "https://jobs.example.com/a", fillUrl: "https://jobs.example.com/a" });
d.signal({ kind: "probe", url: "https://jobs.example.com/a", clickAt: clock - 100, filledAtClick: 1, filledNow: 0, fieldsNow: 3 });
eq(d.state().evidence.length, 0, "a job page's Apply button (nothing filled) is no reset");
d.signal({ kind: "form-reset", filledBefore: 8, filledAfter: 0 });
eq(d.state().evidence.length, 1, "the frame walk's own reset signal counts");

// a new click starts the click-bound evidence over: an earlier failed post never adds to a later one
d = mk(); n = fired.length;
d.arm({ recordId: 6, startUrl: GH, fillUrl: GH });
d.signal({ kind: "submit-click", at: clock - 100, filled: 12 });
d.signal({ kind: "network", method: "POST", url: GH, status: 200 });
clock += 60_000;
d.signal({ kind: "submit-click", at: clock, filled: 12 });
eq(d.state().evidence.length, 0, "the second click drops the first click's post");
d.signal({ kind: "probe", url: GH, clickAt: clock, filledAtClick: 12, filledNow: 0, fieldsNow: 0 });
eq(fired.length, n, "a reset after the second click, without its own post, does not fire");
// and evidence too long after the click is not about it
clock += D.CLICK_WINDOW_MS + 1000;
d.signal({ kind: "network", method: "POST", url: GH, status: 200 });
eq(fired.length, n, "a post minutes after the click is not about it");

// (d) a window the site opens right after the click is a hint, never enough alone
d = mk(); n = fired.length;
d.arm({ recordId: 7, startUrl: GH, fillUrl: GH });
d.signal({ kind: "submit-click", at: clock, filled: 10 });
d.signal({ kind: "popup", url: "https://job-boards.greenhouse.io/acme/thanks" });
eq([fired.length, d.state().evidence[0].kind], [n, "popup"], "a popup is kept, not fired on");

// (f) said yes
d.signal({ kind: "said-yes" });
eq(fired[fired.length - 1].how, "said-yes", "the person's yes decides, whatever hints came before");
eq(fired[fired.length - 1].label, "you said yes", "the strongest is the person's own word");

// a signal for another record never lands on this one
d = mk(); n = fired.length;
d.arm({ recordId: 8, startUrl: GH, fillUrl: GH });
d.signal({ kind: "page", how: "marker", recordId: 9 });
eq(fired.length, n, "another record's signal is ignored");

// ------------------------------------------------------------------- the last-resort ask
d = mk();
d.arm({ recordId: 10, startUrl: GH, fillUrl: GH });
eq(d.leave("timeout"), null, "the watch timing out lets go without asking (the Tracker asks later)");
d.arm({ recordId: 11, startUrl: GH, fillUrl: GH });
const a1 = d.leave("left-site");
eq([a1.recordId, a1.reason, a1.clicked], [11, "left-site", false], "leaving the site with no evidence asks");
eq(d.leave("closed"), null, "asked once: the watch is gone");
d.arm({ recordId: 12, startUrl: GH, fillUrl: GH });
d.signal({ kind: "submit-click", at: clock, filled: 10 });
d.arm({ recordId: 13, startUrl: GH, fillUrl: GH });
eq([asked[asked.length - 1].recordId, asked[asked.length - 1].reason, asked[asked.length - 1].clicked], [12, "switched", true],
   "starting another job asks about the one left behind, saying the person did press Submit");
d.arm({ recordId: 13, startUrl: GH, fillUrl: GH + "/page2" });
eq(asked[asked.length - 1].recordId, 12, "the next page of the same application is not a switch");
d.signal({ kind: "submit-click", at: clock, filled: 10 });
d.signal({ kind: "page", how: "marker" });
eq(d.leave("closed"), null, "a sent application is never asked about");
d.arm({ recordId: 14, startUrl: GH, fillUrl: GH });
eq(d.leave("agent"), null, "the agent recorded the send itself: no ask");


// ------------------------------------------------ the site did not take it (audit case 12)
// After the person's Submit, the application's own send answered 4xx (a field it wants, an
// expired session) or 5xx (the site's trouble): said once, plainly, and never a send.
{
  const probs = [];
  const dp = D.createDetector({ now: () => clock, onFire: (r) => fired.push(r), onProblem: (p) => probs.push(p) });
  const nf = fired.length;
  dp.arm({ recordId: 21, startUrl: GH, fillUrl: GH });
  dp.signal({ kind: "network", method: "POST", url: GH, status: 422 });
  eq(probs.length, 0, "a refused post before any click of the person's is not about their Submit");
  clock += 1000;
  dp.signal({ kind: "submit-click", at: clock, filled: 9 });
  eq(probs.length, 0, "and the click does not take it up later");
  dp.signal({ kind: "network", method: "POST", url: "https://www.google-analytics.com/collect", status: 500 });
  eq(probs.length, 0, "a tracker's error is not the application's");
  dp.signal({ kind: "network", method: "POST", url: GH, status: 422 });
  eq([probs.length, probs[0] && probs[0].kind, probs[0] && probs[0].recordId, probs[0] && probs[0].ats], [1, "rejected", 21, "Greenhouse"], "a 422 to Greenhouse's submit: the site did not take it");
  dp.signal({ kind: "network", method: "POST", url: GH, status: 422 });
  eq(probs.length, 1, "said once per click");
  eq(fired.length, nf, "a refused send never marks it applied");
  clock += 5000;
  dp.signal({ kind: "submit-click", at: clock, filled: 9 });
  dp.signal({ kind: "network", method: "POST", url: GH, status: 503 });
  eq([probs.length, probs[1] && probs[1].kind], [2, "server"], "the next Submit answered 503: the site's own trouble");
  clock += 5000;
  dp.signal({ kind: "submit-click", at: clock, filled: 9 });
  dp.signal({ kind: "network", method: "POST", url: GH, status: 200 });
  dp.signal({ kind: "form-reset", filledBefore: 9, filledAfter: 0 });
  watched(dp);
  eq(fired.length, nf + 1, "a later Submit that goes through still fires");
  assert(D.classifyAny({ method: "POST", url: GH, status: 500 }, new Set()).kind === "network-ats", "classifyAny reads the send whatever the answer");
  assert(dp.state() === null || dp.state().fired, "the state says it fired");
}

// (2026-12-03, Tyson Foods on Workday) the job page's "Apply Manually", pressed minutes before the
// application's watch began and kept by the page across its steps, is not the person's Submit: a
// later step change never reads as leaving after a send ("Did you send it?" mid-run)
{
  const asks = [];
  const ds = D.createDetector({ now: () => clock, onFire: () => {}, onAsk: (a) => asks.push(a) });
  ds.arm({ recordId: 40, startUrl: "https://acme.wd5.myworkdayjobs.com/en-US/Acme/job/Here/Analyst_R1", fillUrl: "https://acme.wd5.myworkdayjobs.com/en-US/Acme/job/Here/Analyst_R1/apply/applyManually" });
  ds.signal({ kind: "probe", url: "https://acme.wd5.myworkdayjobs.com/x", clickAt: clock - 3 * 60 * 1000, filledAtClick: 0, filledNow: 9, fieldsNow: 20 });
  eq(ds.state().clicked, false, "a press from before the watch is not a Submit");
  clock += 20000;
  ds.signal({ kind: "probe", url: "https://acme.wd5.myworkdayjobs.com/x", clickAt: clock - 1000, filledAtClick: 12, filledNow: 12, fieldsNow: 20 });
  eq(ds.state().clicked, true, "the person's own Submit after it still is");
}

// ------------------------------------------------ sent, but the page says fix this (2026-12-31)
// JPMorgan Chase on Oracle: the person pressed Submit, the site answered 200, folded the form into
// cards ("Fields to fix: 1") and said "You have 2 issues that need to be fixed". Not sent.
{
  const JPM = "https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1/apply/section/2";
  const POST = { kind: "network", method: "POST", url: "https://acme.fa.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobApplications", status: 200, type: "XHR" };
  const asks = [];
  const mkd = () => D.createDetector({ now: () => clock, onFire: (r) => fired.push(r), onAsk: (a) => asks.push(a) });
  let nf = fired.length;
  let o = mkd();
  o.arm({ recordId: 50, startUrl: JPM, fillUrl: JPM });
  let at = clock; clock += 800;
  o.signal(POST);
  o.signal({ kind: "probe", url: JPM, clickAt: at, filledAtClick: 6, filledNow: 0, fieldsNow: 0, trouble: 0 });
  watched(o); watched(o);
  eq(fired.length, nf, "the form folded away after a save is not a send");
  o.leave("left-site");
  eq([asks.length, asks[0] && asks[0].clicked], [1, true], "leaving with no thank-you page asks the person instead");

  // a known hiring system's submit answered 200, the form gone, and the page shows what is wrong
  for (const how of ["the page marks it", "the model reads it"]) {
    o = mkd(); clock += 5000;
    o.arm({ recordId: how, startUrl: GH, fillUrl: GH });
    at = clock; clock += 800;
    o.signal({ kind: "network", method: "POST", url: GH, status: 200 });
    o.signal({ kind: "probe", url: GH, clickAt: at, filledAtClick: 9, filledNow: 0, fieldsNow: 0, trouble: how === "the page marks it" ? 2 : 0 });
    o.look({ trouble: how === "the model reads it" });
    watched(o);
    o.signal({ kind: "probe", url: GH, clickAt: at, filledAtClick: 9, filledNow: 0, fieldsNow: 0, trouble: 0 });   // the message closed
    o.signal({ kind: "network", method: "POST", url: GH, status: 200 });                                          // a late save
    watched(o);
    eq(fired.length, nf, how + ": that press never counts, even once the message is gone");
    // fixed, and Submit pressed again: the new press counts
    at = clock; clock += 800;
    o.signal({ kind: "network", method: "POST", url: GH, status: 200 });
    o.signal({ kind: "probe", url: GH, clickAt: at, filledAtClick: 10, filledNow: 0, fieldsNow: 0, trouble: 0 });
    watched(o);
    eq(fired.length, ++nf, how + ": the next Submit, taken by the site, does");
  }
  // held and clean, then the person leaves the page: it was sent
  o = mkd(); clock += 5000;
  o.arm({ recordId: 53, startUrl: GH, fillUrl: GH });
  at = clock; clock += 800;
  o.signal({ kind: "network", method: "POST", url: GH, status: 200 });
  o.signal({ kind: "probe", url: GH, clickAt: at, filledAtClick: 9, filledNow: 0, fieldsNow: 0, trouble: 0 });
  o.look();
  o.leave("left-site");
  eq([fired.length, asks.length], [nf + 1, 1], "leaving a clean page after a real send marks it, with no question");
}

// ------------------------------------------------------------------- the page probe
assert(/isTrusted/.test(D.CLICK_PROBE_JS), "only the person's own click counts");
assert(!/\.value\s*\)\s*;?\s*return|JSON\.stringify\(\{[^}]*value/.test(D.CLICK_PROBE_JS), "the probe keeps counts, never a value");
assert(/sessionStorage/.test(D.CLICK_PROBE_JS), "the click survives a navigation or a frame reset");

// the shared detector is the one other shell code (the frame walk) feeds
D.configure({ onFire: () => {}, onAsk: () => {} });
assert(typeof D.signal === "function" && D.shared() === D.shared(), "one shared detector");

console.log("sent_detect ok");
