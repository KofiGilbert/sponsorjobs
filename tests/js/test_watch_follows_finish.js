// (2026-12-14, C.H. Robinson on Workday R50412) Autofill was pressed on the job page; the finishing
// agent opened the form and walked My Information, My Experience and Application Questions, then
// handed back for the person's Survale consent. The person answered it, pressed Save and Continue,
// and Voluntary Disclosures was never filled: the job page arms no page watch (no form), and the
// agent's walks never arm one (fromWatch), so nothing was watching. Run by
// tests/test_watch_follows_finish.py.
//   1. after a finish that hands back (or ends short of Review) the watch follows the run to the
//      page it ended on: the person's answer on that page fills nothing, their Next onto a new step
//      fills it, their Back to a step the run was on fills nothing;
//   2. a watch armed on an earlier page (stale labels) is brought to the page the run ended on, so
//      the page just handed back is never filled again by itself;
//   3. never after Review (ready), a page that went, or the person's Stop;
//   4. main.js wires it: finishAfterAutofill follows the finish, the watch's check decides with
//      isNewPage + watchSkip.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
const finishRules = require(path.join(ROOT, "shell-electron", "finish.js"));
const { isNewPage } = require(path.join(ROOT, "shell-electron", "pagewatch.js"));
const MAIN = fs.readFileSync(path.join(ROOT, "shell-electron", "main.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

assert(typeof finishRules.watchAfterFinish === "function" && typeof finishRules.anchorWatch === "function",
       "the finish has a rule for the page watch after it ends");

const sig = (step, name, labels) => ({ step, page_name: name, labels, empty: 3 });
const INFO = sig(1, "My Information", ["first name", "last name", "address line 1", "city", "state", "postal code", "phone number"]);
const EXP = sig(2, "My Experience", ["school or university", "degree", "to (actual or expected)", "linkedin"]);
const QS = sig(3, "Application Questions", ["are you legally authorized to work in the united states?",
  "will you now or in the future require work visa sponsorship?", "what is your desired compensation? (optional)",
  "c.h. robinson has partnered with survale to help us understand and make improvements to our hiring process."]);
const VOL = sig(4, "Voluntary Disclosures", ["ethnicity", "gender", "veteran's status", "i agree to the terms"]);
// armPageWatch's state, as main.js makes it
const arm = (page, s) => ({ page, labels: new Set(s.labels), visited: new Set([finishRules.watchPageKey(s)]), maxStep: Number(s.step) || 0 });
// the watch's check (main.js armPageWatch): a new page, then whether it is filled by itself
const look = (st, s, ready) => {
  if (!st) return "no watch";
  if (!isNewPage(st.labels, s)) return "same page";
  const skip = finishRules.watchSkip(st, s, ready);
  if (skip) { st.labels = new Set(s.labels); return "skip:" + skip; }
  st.page += 1; st.labels = new Set(s.labels);
  return "fill";
};
// main.js finishAfterAutofill's end: follow the run (anchor the watch there, or arm one)
const follow = (st, s, page, res) => {
  if (!finishRules.watchAfterFinish(res)) return st;
  return st ? finishRules.anchorWatch(st, s, page) : arm(page, s);
};
const HANDED = { ok: false, reason: "needs-you", handed: true, fields: ["Do you consent to Survale contacting you?"] };

// ---- 1. the live case: no watch (Autofill on the job page), the finish hands back on page 3 ------
{
  let st = null;                                        // the job page armed nothing
  assert(look(st, QS) === "no watch", "before: nothing watches the page");
  st = follow(st, QS, 3, HANDED);
  assert(st && st.page === 3, "the watch follows the finish to page 3 " + JSON.stringify(st && st.page));
  const answered = Object.assign({}, QS, { empty: 2 });  // the person picked Yes on the consent
  assert(look(st, answered) === "same page", "the person's answer on the page fills nothing");
  assert(look(st, VOL) === "fill", "their Save and Continue onto Voluntary Disclosures: filled by itself");
  assert(st.page === 4, "page 4 now");
  assert(look(st, QS) === "skip:back", "their Back to Application Questions: theirs");
}
// ---- 2. a watch armed on page 1 (stale) is brought to the page the run ended on -----------------
{
  let st = arm(1, INFO);                                // Autofill pressed on My Information
  // without following, the stale watch would refill the page just handed back
  const stale = arm(1, INFO);
  assert(look(stale, QS) === "fill", "a stale watch sees the handed-back page as new (the trap)");
  st = follow(st, QS, 3, HANDED);
  assert(look(st, QS) === "same page", "the handed-back page is never filled again by itself");
  assert(look(st, EXP) === "skip:back", "Back to My Experience: theirs");
  assert(look(st, VOL) === "fill", "forward onto Voluntary Disclosures: filled");
}
// ---- 3. never after Review, a page that went, or the person's Stop -------------------------------
{
  for (const res of [{ ok: true, ready: true }, { ok: false, reason: "page-gone" }, { ok: false, reason: "stopped" },
                     { ok: true, submitted: true }, { ok: false, reason: "email-step" }, null]) {
    assert(!finishRules.watchAfterFinish(res), "no watch after " + JSON.stringify(res));
  }
  for (const res of [HANDED, { ok: false, reason: "needs-you" }, { ok: false, reason: "cost-cap" }, { ok: true, reason: "" }]) {
    assert(finishRules.watchAfterFinish(res), "the watch follows " + JSON.stringify(res));
  }
  // Review reached: the watch (if any) skips whatever comes next
  const st = arm(3, QS);
  assert(finishRules.watchSkip(st, VOL, true) === "ready", "after Review nothing runs by itself");
}
// ---- 4. main.js wires it -------------------------------------------------------------------------
{
  const i = MAIN.indexOf("async function finishAfterAutofill(o, r) {");
  const j = MAIN.indexOf("\nconst _finishMsg", i);
  const f = MAIN.slice(i, j);
  const run = f.indexOf("res = await agent.run(");
  const fol = f.indexOf("finishRules.watchAfterFinish(res)");
  assert(run > 0 && fol > run, "finishAfterAutofill follows the finish after the agent's run");
  assert(f.indexOf("if (work.gone()) return") < fol, "never for a page that went");
  assert(f.slice(fol, fol + 900).includes("finishRules.anchorWatch(w, sig, pg)") && f.slice(fol, fol + 900).includes("armPageWatch(wc, o.recordId, pg, sig)"),
         "anchors the watch it has, or arms one");
  const c = MAIN.slice(MAIN.indexOf("function armPageWatch(wc, recordId, page, sig) {"));
  assert(c.includes("if (!isNewPage(st.labels, s) && !framed)") && c.includes("finishRules.watchSkip(st, s, recordId != null && _readyReached.has(String(recordId)))"),
         "the watch's check decides with isNewPage and watchSkip");
}
console.log("ok");
