// (2026-12-14, C.H. Robinson on Workday, "Application Questions") Autofill filled three of four
// fields; the fourth was a required consent list that is the person's own choice ("C.H. Robinson has
// partnered with Survale ... Please select yes below if you consent to Survale contacting you ...",
// Select One). The finish handed back with "Waiting on you for C.H. Robinson has partnered with
// Survale to help us understand and make improvem...", the end check counted nothing (needs 0), so the
// bar, and Maud's bubble with it, went blank while she waited. Run by tests/test_waiting_named.py.
//   1. the bar (app.js guideSay): a hand-back for the person's field with nothing on the needs line
//      still names the field in one plain line with what to do, and keeps Done; a needs item whose
//      note is "choice" says the same; nothing else changes;
//   2. the page (autofill_core.js, real Chromium): the long question is named by the part that asks;
//      a Workday select button showing "Select One" is never read as answered by its value
//      attribute; markPersons marks the field from the agent's 80-character label, and the end
//      (guideEnd) points at it with the "choice" note; answered, it leaves the list.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
const APP = fs.readFileSync(path.join(ROOT, "ui", "static", "app.js"), "utf8");
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };
const cut = (from, to) => { const i = APP.indexOf(from), j = APP.indexOf(to, i); assert(i >= 0 && j > i, "cut " + from); return APP.slice(i, j); };

const QUESTION = "C.H. Robinson has partnered with Survale to help us understand and make improvements to our hiring process. "
  + "Please select yes below if you consent to Survale contacting you for a short survey about your experience.";
const NAME = "Do you consent to Survale contacting you?";
const LINE = "Your choice: answer “" + NAME + "”, then I'll carry on.";

// ---- 1. the bar ----------------------------------------------------------------------------------
function bar() {
  const src = "const T = (k, f) => f; const FILL_CTX = { company: '' }; let TRAIL_CLOSED = false, AGENT_LIVE = true;\n"
    + "let NEEDS_N = 0; let said = []; const say = (m) => said.push(m); const $ = () => null; const didButton = () => {}; const tourFillQuiet = () => false;\n"
    + "const window = { tailorShell: { guideStep: async () => ({ n: 0 }) } };\n"
    + "const applyMessage = (r) => (r && r.agent && r.agent.message) || '';\n"
    + cut("  function guideLine(r) {", "  let GUIDE_MSG = null;")
    + "\n  let GUIDE_MSG = null;\n"
    + cut("  function guideSay(r) {", "  async function pkgFill(here) {")
    + "\nmodule.exports = { guideSay, needsLineFor, said: () => said, reset: () => { said = []; } };";
  const m = { exports: {} };
  new Function("module", src)(m);
  return m.exports;
}
const B = bar();
const handover = (extra) => Object.assign({ ok: false, ready: false, reason: "needs-you", why: "pages", person: false, state: "handover",
  message: "Waiting on you for C.H. Robinson has partnered with Survale to help us understand and make improvem…" }, extra || {});
const base = (agent, guide) => ({ ok: true, filled: 3, did: [], agent,
  guide: Object.assign({ where: "next", needs: 0, label: "", button: "Save and Continue", verified: 3, total: 4, items: [] }, guide || {}) });
{
  // the shell names the field (main.js: r.agent.fields from the page's markPersons)
  B.reset(); B.guideSay(base(handover({ fields: [NAME] })));
  let m = B.said().pop();
  assert(m && m.line === LINE, "names the field and what to do: " + JSON.stringify(m && m.line));
  assert(m.whole && m.actions.some((a) => a.label === "Done"), "never cut, and Done stays " + JSON.stringify(m));
  assert(!/[–—]/.test(m.line) && !/improvem/.test(m.line), "plain words, no pasted question " + m.line);
  // an older shell: only its own words ("Waiting on you for X"): still a line naming X, never blank
  B.reset(); B.guideSay(base(handover({ message: "Waiting on you for Are you over 18?" })));
  m = B.said().pop();
  assert(m && m.line === "Your choice: answer “Are you over 18?”, then I'll carry on.", "named from its words " + JSON.stringify(m && m.line));
  // the needs line counts it (the page marked it): its "choice" note says the same line, with Next
  B.reset(); B.guideSay(base(handover({ fields: [NAME] }), { where: "needs", needs: 1, label: NAME, why: "Your choice", why_code: "choice", items: [NAME] }));
  m = B.said().pop();
  assert(m && m.line === LINE && m.actions.some((a) => a.label === "Next"), "the needs line, with Next " + JSON.stringify(m));
  assert(B.needsLineFor(1, NAME, 1, { why_code: "choice" }) === LINE, "a live needs update says the same");
  // nothing handed back: unchanged
  B.reset(); B.guideSay(base({ ok: true, ready: false, message: "", state: "done" }));
  m = B.said().pop();
  assert(m && m.line === "I filled it all. Check it, then press Save and Continue", "unchanged without a hand-back " + JSON.stringify(m && m.line));
  // a stop that is the person's keeps its own words
  B.reset(); B.guideSay(base(handover({ person: true, message: "Walmart emailed you a code. Type it in, then press Verify." , fields: [NAME] })));
  m = B.said().pop();
  assert(m && /^Walmart emailed you a code/.test(m.line), "the person's stop keeps its line " + JSON.stringify(m && m.line));
}

// ---- 2. the page ---------------------------------------------------------------------------------
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
if (!fs.existsSync(path.join(PW, "package.json"))) { console.log("ok (the page part skipped: no playwright)"); process.exit(0); }
const { chromium } = require(PW);
(async () => {
  const b = await chromium.launch();
  try {
    const page = await b.newPage();
    // a Workday select button carries a value attribute whatever it shows
    await page.setContent(`<h2>Application Questions</h2><form>
      <div data-automation-id="formField-auth"><label for="q1">Are you legally authorized to work in the United States?*</label>
        <button type="button" id="q1" aria-haspopup="listbox" aria-required="true" value="a1b2c3">Yes</button></div>
      <div data-automation-id="formField-survale"><label for="q4">${QUESTION}*</label>
        <button type="button" id="q4" aria-haspopup="listbox" aria-required="true" value="d4e5f6">Select One</button></div>
      <div><button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button></div></form>`);
    await page.addScriptTag({ content: CORE });
    const got = await page.evaluate((q) => {
      const T = window.TailorAutofill;
      const el = document.getElementById("q4");
      const v = T.verifyForm();
      const agentLabel = q.slice(0, 80);                  // the agent's view cuts a label at 80
      const marked = T.markPersons([agentLabel + "…"]);
      return { name: T.shortName(el), auth: T.shortName(document.getElementById("q1")), needs: v.needs.map((x) => x.label),
               filled: v.filled, marked, list: T.needsList().length,
               bank: T.askPart("Please describe any previous employment with U.S. Bank or its affiliates, including the dates and the roles you held there?"),
               one: T.askPart("Do you have any restrictive covenants (non-compete, non-solicitation, confidentiality agreement) with either your current or any prior employer?") };
    }, QUESTION);
    assert(got.name === NAME, "the long question by the part that asks: " + got.name);
    assert(got.auth === "Are you legally authorized to work in the United States?", "a short one keeps its words: " + got.auth);
    // "U.S." is no sentence end: the question is never named "Bank or its affiliates..."
    assert(got.bank === "", "U.S. is no sentence end: one sentence keeps its own words " + JSON.stringify(got.bank));
    assert(got.one === "", "a one-sentence question keeps its own words (shortName's cut) " + JSON.stringify(got.one));
    assert(JSON.stringify(got.needs) === JSON.stringify([NAME]), "the end check counts the unanswered list, never its value attribute " + JSON.stringify(got));
    assert(got.filled === 1, "the answered one is filled " + JSON.stringify(got));
    assert(got.marked.length === 1 && got.marked[0].label === NAME && got.list === 1, "marked from the agent's cut label " + JSON.stringify(got));
    const end = await page.evaluate("window.TailorAutofill.guideEnd()");
    assert(end && end.where === "needs" && end.n === 1 && end.label === NAME && end.why_code === "choice", "the end points at it, the person's choice " + JSON.stringify(end));
    await page.evaluate(() => { document.getElementById("q4").textContent = "Yes"; });
    const after = await page.evaluate(() => [window.TailorAutofill.needsList().length, window.TailorAutofill.verifyForm().needs.length]);
    assert(after[0] === 0 && after[1] === 0, "answered: off the list " + JSON.stringify(after));
    console.log("ok");
  } finally { await b.close(); }
})().catch((e) => { console.log("FAIL " + (e && e.stack || e)); process.exit(1); });
