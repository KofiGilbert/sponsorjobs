// The read-back (2026-12-02, U.S. Bank's Workday, live: the walk left "Yes" on "Have you previously
// worked ... for U.S. Bank?" while its log said "took"; the person never worked there). After every
// try the field's answer is read back as the person sees it and compared with the answer meant; a
// wrong one is undone (the meant one picked, else cleared), never left. Real headless Chromium on
// tests/fixtures/forms/workday_radio.html and workday_source_nested.html. Run by tests/test_readback.py.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const RADIO = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_radio.html");
const NESTED = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_source_nested.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
const PREV = /previously worked/i, HEAR = /How Did You Hear/;

let browser;
async function open(url) {
  const p = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await p.goto(url);
  await p.evaluate(CORE);
  await p.evaluate(POINTER);
  return p;
}
const mem = () => ({ done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() });
function walk(p, m, answers, from) {
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  return guided.walk({
    js, done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => {
      const ops = [], left = [];
      for (const f of fields) {
        const hit = Object.entries(answers).find(([re]) => new RegExp(re, "i").test(f.label));
        if (hit) ops.push({ ref: f.ref, op: f.type === "text" ? "fill" : "select", text: hit[1], from: from || "profile" });
        else left.push({ ref: f.ref, label: f.label });
      }
      return { ok: true, ops, left, cost: 0 };
    },
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("a Workday radio: the script's flip does not take, the option's own words do; Yes is never set", async () => {
  const p = await open(RADIO);
  const m = mem();
  const out = await walk(p, m, { "previously worked": "No", "^City$": "Austin" });
  eq(await p.evaluate("fxState()"), "No", "the answer meant");
  eq(await p.evaluate("fxHistory()"), ["No"], "never Yes, not even for a moment");
  eq(out.needs, [], "nothing for the person");
  assert([...m.values.values()].some((v) => /^no$/i.test(v)), "the walk's own value is kept for later corrections " + JSON.stringify([...m.values]));
  await p.close();
});

test("a radio whose 'No' words pick 'Yes' (a naive try's wrong answer): read back, undone, handed over honestly", async () => {
  const p = await open(RADIO + "?mislabel=1");
  const m = mem();
  const out = await walk(p, m, { "previously worked": "No" });
  eq(await p.evaluate("fxState()"), null, "the wrong Yes was taken back off the form");
  assert((await p.evaluate("fxHistory()")).includes("Yes"), "the wrong pick did happen (and was undone)");
  eq(out.notes.map((n) => [n.why_code, n.suggest]), [["list", "No"]], "handed over with the answer meant " + JSON.stringify(out.notes));
  eq(out.needs.length, 1, "outlined for the person");
  await p.close();
});

test("a wrong answer that cannot be undone: said so, and the field stays on the needs list though it is filled", async () => {
  const p = await open(RADIO + "?mislabel=1&stuck=1");
  const m = mem();
  const out = await walk(p, m, { "previously worked": "No" });
  eq(await p.evaluate("fxState()"), "Yes", "the page would not let it go");
  eq(out.notes.map((n) => [n.why_code, n.suggest]), [["wrong", "No"]], JSON.stringify(out.notes));
  eq((await p.evaluate("window.TailorAutofill.needsList()")).length, 1, "still on the needs list");
  const end = await p.evaluate("window.TailorAutofill.guideEnd()");
  eq([end.where, end.why_code, end.suggest], ["needs", "wrong", "No"], JSON.stringify(end));
  // the person picks No themselves: it leaves the list
  await p.evaluate("fxSet('No')");
  eq((await p.evaluate("window.TailorAutofill.needsList()")).length, 0, "answered by the person");
  await p.close();
});

test("the read-back itself: a radio's chosen words, compared with the answer meant", async () => {
  const p = await open(RADIO);
  const f = (await p.evaluate(() => window.TailorAutofill.extractForm({}))).find((x) => PREV.test(x.label));
  await p.evaluate("fxSet('Yes')");
  eq(await p.evaluate((r) => window.TailorAutofill.answerMatches(r, "No"), f.ref), { ok: false, actual: "yes" });
  const u = await p.evaluate((r) => window.TailorAutofill.undoAnswer(r, "No"), f.ref);
  eq(u.state, "fixed", JSON.stringify(u));
  eq(await p.evaluate("fxState()"), "No");
  await p.close();
});

test("a saved draft's answer: kept when the plan only guesses, corrected when the person's own material says otherwise", async () => {
  // the draft says Yes; common sense alone never changes it
  let p = await open(RADIO);
  await p.evaluate("fxSet('Yes')");
  await walk(p, mem(), { "previously worked": "No" }, "common_sense");
  eq(await p.evaluate("fxState()"), "Yes", "left as the draft has it");
  await p.close();
  // the profile says No: the draft's Yes is corrected, read back
  p = await open(RADIO);
  await p.evaluate("fxSet('Yes')");
  const out = await walk(p, mem(), { "previously worked": "No" }, "profile");
  eq(await p.evaluate("fxState()"), "No", "corrected from the person's own material");
  eq(out.needs, [], "nothing for the person");
  await p.close();
});

// ---- Workday's how-did-you-hear prompt, two levels (U.S. Bank: Job Boards -> the kind of board) ----
const USB = { "Campus Recruiting": null, "Internal": null, "Job Boards": ["LinkedIn", "Indeed", "Glassdoor", "ZipRecruiter", "Other"],
              "Referral": null };
const usb = (extra) => NESTED + "?btnonly=1&cats=" + encodeURIComponent(JSON.stringify(USB)) + (extra || "");
const state = (p) => p.evaluate("({ value: fxValue(), said: fxSelectedText(), open: fxOpen() })");

for (const [answer, want] of [["Job Boards > Other", "Other"], ["Job Boards > LinkedIn", "LinkedIn"], ["Job Boards", "Other"]]) {
  test(`the prompt: "${answer}" ends on the pill "${want}" and the read-back accepts it`, async () => {
    const p = await open(usb());
    const m = mem();
    const out = await walk(p, m, { "how did you hear": answer, "^First Name$": "Avery", "^Last Name$": "Example" });
    const s = await state(p);
    eq(s.value, [want], answer); eq(s.said, "1 item selected"); eq(s.open, false);
    eq(out.needs, [], "nothing for the person"); eq(out.notes, [], "not handed over");
    await p.close();
  });
}

test("the person's draft pick on the prompt ('Career Builder') is never replaced by a common-sense guess", async () => {
  const cats = Object.assign({}, USB, { "Career Builder": null });
  const p = await open(NESTED + "?btnonly=1&cats=" + encodeURIComponent(JSON.stringify(cats)));
  const f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
  await p.evaluate((r) => window.TailorAutofill.applyOpsAsync([{ ref: r, op: "select", text: "Career Builder" }]), f.ref);
  eq((await state(p)).value, ["Career Builder"], "the draft's pick");
  const clicks = (await p.evaluate("fxLeafClicks()")).length;
  await walk(p, mem(), { "how did you hear": "Job Boards > Other" }, "common_sense");
  eq((await state(p)).value, ["Career Builder"], "kept");
  eq((await p.evaluate("fxLeafClicks()")).length, clicks, "never touched");
  await p.close();
});

test("a prompt pick that lands on the wrong pill is taken out again with its own delete", async () => {
  const p = await open(usb());
  const f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
  // the wrong choice in it ("Indeed" when LinkedIn was meant)
  await p.evaluate((r) => window.TailorAutofill.applyOpsAsync([{ ref: r, op: "select", text: "Job Boards > Indeed" }]), f.ref);
  eq((await state(p)).value, ["Indeed"]);
  eq((await p.evaluate((r) => window.TailorAutofill.answerMatches(r, "Job Boards > LinkedIn"), f.ref)).ok, false);
  const u = await p.evaluate((r) => window.TailorAutofill.undoAnswer(r, "Job Boards > LinkedIn"), f.ref);
  eq(u.state, "cleared", JSON.stringify(u));
  eq((await state(p)).value, [], "the wrong pill is gone");
  await p.close();
});

test("a pick that never takes on the prompt: no wrong pill is ever left, and it is handed over", async () => {
  const p = await open(usb("&dead=1"));
  const m = mem();
  const out = await walk(p, m, { "how did you hear": "Job Boards > Other" });
  eq((await state(p)).value, [], "nothing left on it");
  eq(out.notes.map((n) => [n.why, n.suggest]), [["I couldn't work this list", "Job Boards → Other"]], JSON.stringify(out.notes));
  await p.close();
});

test("the prompt's second way presses the category's own words, then the choice under it (never its search)", async () => {
  const p = await open(usb("&rowdead=1"));
  const m = mem();
  const out = await walk(p, m, { "how did you hear": "Job Boards > Other" }, "common_sense");
  const s = await state(p);
  eq(s.value, ["Other"], "picked on the second way"); eq(s.said, "1 item selected");
  // and the second way on its own: the category by its words, then its Other, no search
  await p.evaluate("(() => { const d = document.querySelector(\"[data-automation-id='DELETE_charm']\"); d && d.click(); })()");
  eq((await state(p)).value, [], "cleared for the second way");
  const f = (await p.evaluate(() => window.TailorAutofill.extractForm({}))).find((x) => HEAR.test(x.label));
  const r = await p.evaluate((ref) => window.TailorAutofill.pickAnotherWay(ref, "Job Boards", { budgetMs: 5000 }), f.ref);
  eq([r.ok, (await state(p)).value], [true, ["Other"]], JSON.stringify(r));
  eq(await p.evaluate("fxSearches()"), 0, "never its search");
  eq(out.notes, [], "not handed over");
  await p.close();
});

// ---- the same answer in other words is never called wrong, and never cleared ------------------
test("the read-back's equivalence table", async () => {
  const p = await open(RADIO);
  const rows = [["united states of america", "United States", true], ["USA", "United States of America", true],
                ["Illinois", "IL", true], ["il", "Illinois", true], ["United States of America (+1)", "+1", true],
                ["United States of America (+1)", "United States", true], ["(630) 205-1184", "6302051184", true],
                ["+1 630-205-1184", "(630) 205-1184", true], ["Yes", "No", false], ["No", "Not sure", false],
                ["Career Builder", "Job Boards > Other", false], ["Texas", "IL", false]];
  const got = await p.evaluate((rs) => rs.map(([a, b]) => window.TailorAutofill.sameMeaning(a, b)), rows);
  eq(got, rows.map((r) => r[2]), JSON.stringify(rows.map((r, i) => [r[0], r[1], got[i]])));
  await p.close();
});

test("values already in the form that say the plan's answer in other words: left exactly as they are", async () => {
  const p = await browser.newPage();
  await p.setContent(`<form><label for="c">Country</label><select id="c"><option value="">Select One</option><option>Canada</option><option selected>United States of America</option></select>
    <label for="s">State</label><select id="s"><option value="">Select One</option><option selected>Illinois</option><option>Texas</option></select>
    <label for="pc">Country Phone Code</label><select id="pc"><option value="">Select One</option><option selected>United States of America (+1)</option><option>Canada (+1)</option></select></form>
    <script>window.changes = 0; document.addEventListener("change", () => window.changes++, true); document.addEventListener("input", () => window.changes++, true);</script>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const out = await walk(p, mem(), { "^Country$": "United States", "^State$": "IL", "Phone Code": "+1" }, "profile");
  eq(await p.evaluate("[c.value, s.value, pc.value]"), ["United States of America", "Illinois", "United States of America (+1)"], "untouched");
  eq(await p.evaluate("window.changes"), 0, "not one change event");
  eq(out.needs, [], "nothing for the person"); eq(out.notes, [], "nothing handed over");
  await p.close();
});

// ---- one walk per pane: a second Autofill while the first still walks (main.js guidedWalk) ---------
test("two Autofill presses in a row: the first walk stops touching the page, the second fills it whole", async () => {
  const p = await browser.newPage();
  await p.setContent(`<form><label for="a">Address Line 1</label><input id="a"><label for="ph">Phone Number</label><input id="ph">
    <label for="ci">City</label><input id="ci"></form>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  let token = 0;
  const start = () => {
    const run = ++token;
    const js = (e) => p.evaluate(`(async () => (${e}))()`);
    return guided.walk({
      js, alive: () => run === token, done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
      plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "fill",
        text: /Address/.test(f.label) ? "5035 S Example Ave" : /Phone/.test(f.label) ? "6302051184" : "Chicago" })) }),
      upload: async () => ({ n: 0, seen: [] }), timing: { min: 50, move: 20, scroll: 0, needs: 0, perChar: 40 },
    });
  };
  const first = start();
  await new Promise((r) => setTimeout(r, 400));             // the first is typing the address
  const second = start();
  const [a, b] = await Promise.all([first, second]);
  eq(a.superseded, true, "the first knows it was replaced");
  assert(!b.superseded, "the second is the page's walk");
  eq(await p.evaluate("[a.value, ph.value, ci.value]"), ["5035 S Example Ave", "6302051184", "Chicago"], "nothing truncated");
  await p.close();
});

// ---- a profile-grounded correction of a wrong Workday select actually happens (U.S. Bank's work
// authorization: "Yes" stayed while the agent said "Corrected") -----------------------------------
const WD_SELECT = `<div data-automation-id="formField-auth"><label id="ql">Are you currently authorized for employment in the U.S. without any restrictions to the length of employment period?</label>
  <button type="button" id="sel" aria-haspopup="listbox" aria-labelledby="ql" aria-required="true" data-automation-id="selectWidget">Yes</button></div>
  <script>
    const b = document.getElementById("sel"); let pop = null; window.picks = [];
    const close = () => { if (pop) pop.remove(); pop = null; b.setAttribute("aria-expanded", "false"); };
    b.addEventListener("click", () => {
      if (pop) { close(); return; }
      pop = document.createElement("ul"); pop.setAttribute("role", "listbox"); pop.id = "lb"; b.setAttribute("aria-controls", "lb");
      for (const t of ["Select One", "Yes", "No"]) { const li = document.createElement("li"); li.setAttribute("role", "option"); li.textContent = t;
        li.addEventListener("click", () => { if (t !== "Select One") { b.textContent = t; window.picks.push(t); } close(); }); pop.appendChild(li); }
      document.body.appendChild(pop); b.setAttribute("aria-expanded", "true");
    });
    document.addEventListener("mousedown", (e) => { if (pop && !pop.contains(e.target) && e.target !== b) close(); });
  </script>`;

test("a wrong answer already in a Workday select, contradicted by the profile: actually changed, read back", async () => {
  const p = await browser.newPage();
  await p.setContent(WD_SELECT);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const out = await walk(p, mem(), { "authorized for employment": "No" }, "workauth");
  eq(await p.evaluate("document.getElementById('sel').textContent"), "No", "the select now says No");
  eq(await p.evaluate("window.picks"), ["No"], "one change, to No");
  eq(out.needs, [], "nothing for the person");
  await p.close();
  // a guess (common sense) never changes it
  const p2 = await browser.newPage();
  await p2.setContent(WD_SELECT);
  await p2.evaluate(CORE); await p2.evaluate(POINTER);
  await walk(p2, mem(), { "authorized for employment": "No" }, "common_sense");
  eq(await p2.evaluate("document.getElementById('sel').textContent"), "Yes", "left as it was");
  await p2.close();
});

// ---- a superseded walk records nothing (its dropped calls once "handed over" every field) ---------
test("a superseded walk records no tries, notes or hand-overs", async () => {
  const p = await open(NESTED + "?dead=1");
  let token = 0;
  const memA = mem(), memB = mem();
  const start = (m) => {
    const run = ++token;
    const js = (e) => p.evaluate(`(async () => (${e}))()`);
    return guided.walk({ js, alive: () => run === token, done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
      plan: async (fields) => { await new Promise((r) => setTimeout(r, 50)); return { ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref,
        op: /Hear/.test(f.label) ? "select" : "fill", text: /Hear/.test(f.label) ? "Job Board > LinkedIn" : "x" })) }; },
      upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  };
  const a = start(memA);
  await new Promise((r) => setTimeout(r, 30));                // A is reading the page
  const b = start(memB);
  const [ra] = await Promise.all([a, b]);
  eq(ra.superseded, true);
  eq([memA.tries.size, memA.notes.size, ra.needs.length, ra.notes.length], [0, 0, 0, 0], "A recorded nothing");
  await p.close();
});

// ---- the caret is never taken from a field being typed in (U.S. Bank: "5035 S Eas", "63020511") ----
test("a needs item never takes the caret: not from the person typing elsewhere, not during a walk", async () => {
  const p = await open(RADIO + "?mislabel=1&stuck=1");
  const m = mem();
  await walk(p, m, { "previously worked": "No" });           // the radio is handed over (wrong, stuck): a needs item
  eq((await p.evaluate("window.TailorAutofill.needsList()")).length, 1, "a needs item exists");
  await p.evaluate("window.TailorAutofill.guideEnd()");       // the pointer is on it, the watch runs
  // the person types in another box, slowly, across several of the watch's ticks
  await p.click("#city");
  await p.keyboard.type("5035 S East End Ave", { delay: 90 });
  eq(await p.evaluate("document.getElementById('city').value"), "5035 S East End Ave", "every key landed");
  eq(await p.evaluate("document.activeElement.id"), "city", "the caret stayed");
  // and a walk typing while the needs item exists
  await p.evaluate("document.getElementById('city').value = ''");
  const out = await walk(p, mem(), { "^City$": "Chicago Heights, Illinois" });
  eq(await p.evaluate("document.getElementById('city').value"), "Chicago Heights, Illinois");
  eq(out.filled, 1);
  await p.close();
});

test("a number the box only spaces out is the same number (Walmart ZIP, 2026-12-13)", async () => {
  const p = await browser.newPage();
  // the ZIP box shows its digits spaced, as Walmart's did ("6 0 6 1 5" for 60615)
  await p.setContent(`<form><label for="zip">ZIP code</label><input id="zip"></form>
    <script>
      const z = document.getElementById("zip");
      z.addEventListener("input", () => { z.value = z.value.replace(/\\D+/g, "").split("").join(" "); });
    </script>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  eq(await p.evaluate(() => { const T = window.TailorAutofill; const f = T.extractForm({}); const r = f[0].ref;
    document.getElementById("zip").value = "6 0 6 1 5";
    return [T.textMatches(r, "60615"), T.textMatches(r, "60616"), T.textMatches(r, "606 15a")]; }),
     [true, false, false], "same digits pass; other digits or letters do not");
  await p.evaluate("document.getElementById('zip').value = ''");
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  const out = await guided.walk({ js, done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "fill", text: "60615" })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 10, burst: 14 } });
  eq(await p.evaluate("document.getElementById('zip').value"), "6 0 6 1 5", "the ZIP stays in the box");
  eq(out.notes.map((n) => n.label), [], "nothing handed to the person");
  await p.close();
});

test("a text box that holds only part of the answer never passes; it is set whole, else handed over empty", async () => {
  const p = await browser.newPage();
  // "ph" keeps at most 8 characters however it is set; "ad" loses what is typed after 10 keys, but takes a whole value
  await p.setContent(`<form><label for="ph">Phone Number</label><input id="ph"><label for="ad">Address Line 1</label><input id="ad"></form>
    <script>
      const ph = document.getElementById("ph"), ad = document.getElementById("ad");
      ph.addEventListener("input", () => { if (ph.value.length > 8) ph.value = ph.value.slice(0, 8); });
      let n = 0; ad.addEventListener("input", () => { n++; if (n > 3 && n < 12) ad.value = ad.value.slice(0, 10); });
    </script>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  eq(await p.evaluate(() => { const T = window.TailorAutofill; const f = T.extractForm({}); document.getElementById("ph").value = "63020511";
    return T.textMatches(f.find((x) => /Phone/.test(x.label)).ref, "6302051184"); }), false, "63020511 is not 6302051184");
  await p.evaluate("document.getElementById('ph').value = ''");
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  const out = await guided.walk({ js, done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "fill", text: /Phone/.test(f.label) ? "6302051184" : "5035 S East End Ave" })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 10, burst: 14 } });
  eq(await p.evaluate("document.getElementById('ad').value"), "5035 S East End Ave", "the cut typing was finished whole");
  eq(await p.evaluate("document.getElementById('ph').value"), "", "no partial number left behind");
  eq(out.notes.map((n) => [n.label, n.why_code, n.suggest]), [["Phone Number", "box", "6302051184"]], JSON.stringify(out.notes));
  await p.close();
});

test("a pre-filled list is corrected only with an answer it can hold (never a phone number into a code list)", async () => {
  const p = await browser.newPage();
  await p.setContent(`<form><label for="pc">Country Phone Code</label><select id="pc"><option value="">Select One</option><option selected>United States of America (+1)</option><option>Canada (+1)</option></select></form>
    <script>window.changes = 0; document.addEventListener("change", () => window.changes++, true);</script>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const out = await walk(p, mem(), { "Phone Code": "6302051184" }, "profile");
  eq([await p.evaluate("pc.value"), await p.evaluate("window.changes")], ["United States of America (+1)", 0], "kept, untouched");
  eq(out.notes, [], "nothing handed over"); eq(out.needs, []);
  await p.close();
});

// ---- a framework that only hears real input (U.S. Bank's Workday: the boxes showed the text, the
// site said "required and must have a value") ----------------------------------------------------
const STATEFUL = `<form><div><label for="fn">First Name</label><input id="fn" aria-required="true"></div>
  <div><label for="ln">Last Name</label><input id="ln" aria-required="true"></div>
  <button type="button" id="save">Save and Continue</button><div id="errs"></div></form>
  <script>
    // the form's own state: only a TRUSTED input event reaches it (a script's value is ignored and
    // put back from state on the next real event); a box is checked when it is left
    const state = { fn: "", ln: "" };
    for (const id of ["fn", "ln"]) {
      const el = document.getElementById(id);
      el.addEventListener("input", (e) => { if (e.isTrusted) state[id] = el.value; });
      el.addEventListener("blur", () => { el.setAttribute("aria-invalid", state[id] ? "false" : "true"); });
    }
    document.getElementById("save").addEventListener("click", () => {
      document.getElementById("errs").textContent = Object.keys(state).filter((k) => !state[k]).map((k) => "Error: " + k + " is required and must have a value").join("; ");
    });
    window.fxState = () => Object.assign({}, state);
  </script>`;

test("a form that only hears real keys: the walk's real typing fills its STATE and its Save passes", async () => {
  const p = await browser.newPage();
  await p.setContent(STATEFUL);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  // the shell's typeReal, with this browser's own real keys (main.js does the same over CDP)
  const type = async (ref, text) => {
    const r = await p.evaluate((x) => window.TailorAutofill.readyBox(x), ref);
    if (!r || !r.ok) return null;
    await p.keyboard.press("ControlOrMeta+a"); await p.keyboard.press("Backspace");
    await p.keyboard.type(text);
    return (await p.evaluate((x) => window.TailorAutofill.doneBox(x), ref)) === text;
  };
  const out = await guided.walk({ js, type, done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "fill", text: /First/.test(f.label) ? "Avery" : "Example" })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  eq(await p.evaluate("fxState()"), { fn: "Avery", ln: "Example" }, "the form's own state holds them");
  await p.click("#save");
  eq(await p.evaluate("document.getElementById('errs').textContent"), "", "Save passes");
  eq(out.needs, [], "nothing for the person"); eq(out.filled, 2);
  await p.close();
});

test("without real keys the same form refuses a script's text: never called filled, handed over", async () => {
  const p = await browser.newPage();
  await p.setContent(STATEFUL);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  const out = await guided.walk({ js, done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "fill", text: "Avery" })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  eq(out.filled, 0, "the site did not take it: not counted as filled");
  eq(out.notes.map((n) => n.why_code), ["box", "box"], "handed over honestly " + JSON.stringify(out.notes));
  // a box that holds the answer is never emptied: it stays on the needs list while the site marks it
  eq(await p.evaluate("[fn.value, ln.value]"), ["Avery", "Avery"], "the answer's text is never emptied");
  eq((await p.evaluate("window.TailorAutofill.needsList()")).length, 2, "both stay on the needs list while the site marks them");
  await p.close();
});

test("a mark that was there before the typing (a stale error, a hint that reads like one) never costs a correct value", async () => {
  const p = await browser.newPage();
  // "em" keeps aria-invalid until the form is sent; "pw" has a hint tied to it that says "must"
  await p.setContent(`<form><label for="em">Work city</label><input id="em" aria-invalid="true">
    <label for="pw">Legal name</label><input id="pw" aria-describedby="hint"><div id="hint">Your name must match your ID.</div></form>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const out = await walk(p, mem(), { "Work city": "Chicago", "Legal name": "Avery Example" });
  eq(await p.evaluate("[em.value, pw.value]"), ["Chicago", "Avery Example"], "both kept");
  eq(out.filled, 2); eq(out.notes, [], "nothing handed over"); eq(out.needs, []);
  await p.close();
});

test("tick boxes: an ARIA one and a native one are ticked and read back; a ticked one is left", async () => {
  const p = await browser.newPage();
  await p.setContent(`<form>
    <div id="a" role="checkbox" aria-checked="false" tabindex="0" aria-label="I agree to be contacted about this application"></div>
    <label><input type="checkbox" id="n"> I confirm the information is correct</label>
    <div id="t" role="checkbox" aria-checked="true" tabindex="0" aria-label="I have read the notice above"></div></form>
    <script>window.toggles = { a: 0, t: 0 };
      for (const id of ["a", "t"]) { const el = document.getElementById(id);
        el.addEventListener("click", () => { window.toggles[id]++; el.setAttribute("aria-checked", el.getAttribute("aria-checked") === "true" ? "false" : "true"); }); }</script>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  const out = await guided.walk({ js, done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "check", text: "Yes", from: "consent" })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  eq(await p.evaluate("[a.getAttribute('aria-checked'), n.checked, t.getAttribute('aria-checked')]"), ["true", true, "true"], "ticked, ticked, left ticked");
  eq(await p.evaluate("window.toggles"), { a: 1, t: 0 }, "the ticked one was never pressed");
  eq(out.notes, [], "nothing handed over"); eq(out.needs, []);
  await p.close();
});

test("the page's own typing leaves the box once (one blur), so a form that takes a value on leaving takes it", async () => {
  const p = await browser.newPage();
  await p.setContent(`<form><label for="x">City</label><input id="x"></form>
    <script>window.blurs = 0; window.kinds = []; x.addEventListener("blur", () => window.blurs++);
      x.addEventListener("input", (e) => window.kinds.push(e.inputType || ""));</script>`);
  await p.evaluate(CORE);
  const f = (await p.evaluate(() => window.TailorAutofill.extractForm({})))[0];
  const ok = await p.evaluate((r) => window.TailorAutofill.typeVisibly(r, "Chicago", { perChar: 10, burst: 14 }), f.ref);
  eq([ok, await p.evaluate("x.value"), await p.evaluate("window.blurs")], [true, "Chicago", 1]);
  assert((await p.evaluate("window.kinds")).every((k) => k === "insertText"), "typed text, as the framework hears it");
  await p.close();
});

// ---- a box the site draws anew once it is left (Tyson Foods on Workday: every text box was "handed
// over" although it held the right text) -----------------------------------------------------------
const REDRAW = `<form><div data-automation-id="formField-legalNameSection_firstName"><label for="first">First Name</label>
  <span id="slot"><input id="first" data-automation-id="legalNameSection_firstName" aria-required="true"></span></div>
  <div><label for="city">City</label><input id="city"></div></form>
  <script>
    // on blur the box is replaced by a new one with the same id and the value (as a framework re-draws it)
    let state = "";
    const wire = (el) => {
      el.addEventListener("input", (e) => { if (e.isTrusted) state = el.value; });
      el.addEventListener("blur", () => setTimeout(() => {
        const n = document.createElement("input"); n.id = "first"; n.setAttribute("data-automation-id", "legalNameSection_firstName");
        n.setAttribute("aria-required", "true"); n.value = state; n.setAttribute("aria-invalid", state ? "false" : "true");
        el.replaceWith(n); wire(n); window.redraws = (window.redraws || 0) + 1;
      }, 30));
    };
    wire(document.getElementById("first"));
    window.fxState = () => state;
  </script>`;

test("a box drawn anew after it is left is found again: it took, nothing handed over, never emptied", async () => {
  const p = await browser.newPage();
  await p.setContent(REDRAW);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  const type = async (ref, text, o) => {
    const r = await p.evaluate((x) => window.TailorAutofill.readyBox(x), ref);
    if (!r || !r.ok) return null;
    await p.keyboard.press("ControlOrMeta+a"); await p.keyboard.press("Backspace");
    if (o && o.whole) await p.keyboard.insertText(text); else await p.keyboard.type(text);
    return (await p.evaluate((x) => window.TailorAutofill.doneBox(x), ref)) === text;
  };
  const lines = [];
  const out = await guided.walk({ js, type, debug: (l) => lines.push(l), done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "fill", text: /First/.test(f.label) ? "Kofi" : "Chicago" })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  assert((await p.evaluate("window.redraws")) >= 1, "the box was drawn anew");
  eq(await p.evaluate("[document.getElementById('first').value, fxState(), city.value]"), ["Kofi", "Kofi", "Chicago"]);
  eq([out.filled, out.notes.length, out.needs.length], [2, 0, 0], JSON.stringify(out) + "\n" + lines.join("\n"));
  assert(lines.some((l) => /First Name.*\(real keys\).*took/.test(l)), "the line says real keys, took " + lines.join("\n"));
  await p.close();
});

test("a hand-over line says which check failed and what it compared", async () => {
  const p = await browser.newPage();
  await p.setContent(`<form><label for="ph">Phone Number</label><input id="ph"></form>
    <script>const ph = document.getElementById("ph"); ph.addEventListener("input", () => { if (ph.value.length > 8) ph.value = ph.value.slice(0, 8); });</script>`);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  const lines = [];
  await guided.walk({ js, debug: (l) => lines.push(l), done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.map((f) => ({ ref: f.ref, op: "fill", text: "6302051184" })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  const line = lines.find((l) => /handed over/.test(l)) || "";
  assert(/the page's own typing/.test(line) && /it holds something else: it holds \u201c63020511\u201d, the answer is \u201c6302051184\u201d/.test(line), line);
  await p.close();
});

// ---- the work history and education sections, from the person's profile (Tyson Foods' My
// Experience: only Job Title and Company were filled) ----------------------------------------------
const MY_EXPERIENCE = `<form>
  <h3>Work Experience</h3>
  <div role="group" aria-labelledby="we1"><h4 id="we1">Work Experience 1</h4>
    <div><label for="jt">Job Title</label><input id="jt"></div>
    <div><label for="co">Company</label><input id="co"></div>
    <div><label for="lo">Location</label><input id="lo"></div>
    <div><label><input type="checkbox" id="cur"> I currently work here</label></div>
    <div data-automation-id="formField-startDate"><label>From</label>
      <input id="fm" role="spinbutton" aria-label="Month" data-automation-id="dateSectionMonth-input">
      <input id="fy" role="spinbutton" aria-label="Year" data-automation-id="dateSectionYear-input"></div>
    <div data-automation-id="formField-endDate"><label>To</label>
      <input id="tm" role="spinbutton" aria-label="Month" data-automation-id="dateSectionMonth-input">
      <input id="ty" role="spinbutton" aria-label="Year" data-automation-id="dateSectionYear-input"></div>
    <div><label for="de">Role Description</label><textarea id="de"></textarea></div>
  </div>
  <div id="eduList"><h3>Education</h3><button type="button" id="addEdu">Add</button></div>
</form>
<script>
  document.getElementById("addEdu").addEventListener("click", () => {
    const g = document.createElement("div"); g.setAttribute("role", "group");
    g.innerHTML = '<h4>Education 1</h4><div><label for="sc">School or University</label><input id="sc"></div>'
      + '<div data-automation-id="formField-firstYearAttended"><label>From</label><input id="ey1" role="spinbutton" aria-label="Year" data-automation-id="dateSectionYear-input"></div>'
      + '<div data-automation-id="formField-lastYearAttended"><label>To</label><input id="ey2" role="spinbutton" aria-label="Year" data-automation-id="dateSectionYear-input"></div>';
    document.getElementById("eduList").insertBefore(g, document.getElementById("addEdu"));
  });
</script>`;
const PROFILE = { history: [{ title: "Senior AI Business Intelligence Manager", company: "BlackOrigin Inc.", location: "Chicago, IL",
                              description: "Led the analytics team.", current: true, start: { m: 3, y: 2026 }, end: null }],
                  education: [{ school: "DePaul University", start: { y: 2019 }, end: { y: 2021 } }] };

test("My Experience: the profile fills what the plan left (location, dates, description, current, a school)", async () => {
  const p = await browser.newPage();
  await p.setContent(MY_EXPERIENCE);
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  const lines = [];
  const out = await guided.walk({ js, debug: (l) => lines.push(l), done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(),
    // the plan answers only the title and the company (as the live plan did)
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.filter((f) => /Job Title|Company/.test(f.label))
      .map((f) => ({ ref: f.ref, op: "fill", text: /Job Title/.test(f.label) ? PROFILE.history[0].title : PROFILE.history[0].company })) }),
    extraPlan: () => p.evaluate((pr) => window.TailorAutofill.historyPlan(pr), PROFILE),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  const v = await p.evaluate(() => ({ jt: jt.value, co: co.value, lo: lo.value, cur: cur.checked, fm: fm.value, fy: fy.value, tm: tm.value, ty: ty.value, de: de.value,
    sc: (document.getElementById("sc") || {}).value, ey1: (document.getElementById("ey1") || {}).value, ey2: (document.getElementById("ey2") || {}).value }));
  eq(v, { jt: "Senior AI Business Intelligence Manager", co: "BlackOrigin Inc.", lo: "Chicago, IL", cur: true, fm: "03", fy: "2026", tm: "", ty: "", de: "Led the analytics team.",
          sc: "DePaul University", ey1: "2019", ey2: "2021" }, lines.join("\n"));
  eq(out.notes, [], "nothing handed over"); eq(out.needs, []);
  assert(lines.some((l) => /the profile's history answers \d+ more/.test(l)), lines.join("\n"));
  await p.close();
});

(async () => {
  browser = await chromium.launch();
  let passed = 0, failed = 0;
  const only = process.argv[2];
  try {
    for (const t of tests) {
      if (only && !t.name.includes(only)) continue;
      try { await t.fn(); passed++; console.log("ok   " + t.name); }
      catch (e) { failed++; console.log("FAIL " + t.name + "\n     " + String(e && e.stack || e).split("\n").slice(0, 6).join("\n     ")); }
    }
  } finally { await browser.close(); }
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
