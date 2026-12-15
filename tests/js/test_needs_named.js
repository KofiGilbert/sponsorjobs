// (2026-12-02, U.S. Bank's Workday page 2) "Page 2: filled 8. 1 need you": the field was named only
// under Details, the line was stale (the field already held "Career Builder") and the grammar was
// wrong. The end of a page's fill now names the field and points at it, live from the page:
//   * one required field left: the end rests ON it (scrolled into view), named;
//   * the person answers it: the bar hears "nothing left" with the page's own button words, and the
//     pointer rests ON that button with no words (2026-12-14: the bar says "All filled. Check it,
//     then press Save and Continue"; the pointer never repeats it), never pressed;
//   * a stale "left" list (the site filled the field after the fill looked) is never reported;
//   * a box answered by typing moves on only once the person leaves it, never while they type.
// Real headless Chromium, made-up data. Run by tests/test_needs_named.py.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const KEY = "0123456789abcdef0123456789abcdef";   // the shell's key for the engine's console lines (page_world.js)
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8")
  + ";window.TailorAutofill.setChannel(" + JSON.stringify(KEY) + ");";
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

// a Workday-like "My Information" page: three answers in, "How Did You Hear About Us?" far down
const PAGE2 = (hear) => `<form onsubmit="return false">
  <div><label for="fn">Given Name(s) *</label><input id="fn" required value="Avery"></div>
  <div><label for="ln">Family Name *</label><input id="ln" required value="Example"></div>
  <div><label for="ph">Phone Number *</label><input id="ph" required value="555 0100"></div>
  <div style="height:1500px"></div>
  <div><label for="hear">How Did You Hear About Us? *</label><select id="hear" required>
    <option value="">Select One</option><option ${hear ? "selected" : ""}>Career Builder</option><option>LinkedIn</option></select></div>
  <div style="height:300px"></div>
  <button type="button" id="back">Back</button> <button type="button" id="next">Save and Continue</button>
</form>`;

async function open(browser, html) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const told = [];
  page.on("console", (m) => { const t = m.text(); if (t.startsWith("__sj_needs__" + KEY)) told.push(JSON.parse(t.slice(("__sj_needs__" + KEY).length))); });
  await page.setContent(html);
  await page.evaluate(CORE); await page.evaluate(POINTER);
  await page.evaluate(() => {
    window.__clicks = 0;
    for (const id of ["next", "back"]) { const b = document.getElementById(id); if (b) b.addEventListener("click", () => { window.__clicks++; }); }
    window.TailorAutofill.armSubmitGuard();
  });
  const js = (e) => page.evaluate(`(async () => (${e}))()`);
  return { page, told, js };
}
// what the shell's guideEnd runs on the page: the final check, then the end
const END = "(async () => { const T = window.TailorAutofill; const gate = T.verifyAndMark(); await T.tidyMenus(); return { gate, end: await T.guideEnd() }; })()";
const pointerOn = (page, id) => page.evaluate((id) => {
  // the element the pointer names now (pointer_overlay target()), and whether it is in sight
  const st = window.TailorPointer.state(); const r = document.getElementById(id).getBoundingClientRect();
  const t = window.TailorPointer.target();
  return { label: st && st.label, on: !!t && Math.abs(t.left - r.left) < 1 && Math.abs(t.top - r.top) < 1 && Math.abs(t.width - r.width) < 1,
           inView: r.top >= 0 && r.bottom <= innerHeight };
}, id);

(async () => {
  const browser = await chromium.launch();
  try {
    // ---- one field left: named, pointed at; answered: the page's own Next, never pressed ---------
    {
      const { page, told, js } = await open(browser, PAGE2(false));
      const left = await js("window.TailorAutofill.leftover()");
      assert(left.includes("How Did You Hear About Us?"), "the fill saw it empty " + JSON.stringify(left));
      const { gate, end } = await js(END);
      await page.waitForTimeout(700);
      assert(gate.needs === 1 && end.where === "needs" && end.n === 1 && end.label === "How Did You Hear About Us?",
             "the end names the one field " + JSON.stringify({ gate, end }));
      const at = await pointerOn(page, "hear");
      assert(at.on && at.inView, "the pointer is ON it, scrolled into view " + JSON.stringify(at));
      assert(told.some((d) => d.n === 1 && d.label === "How Did You Hear About Us?" && !d.going), "the bar hears its name " + JSON.stringify(told));
      // the person picks an answer
      await page.selectOption("#hear", "Career Builder");
      await page.waitForTimeout(1800);
      const last = told[told.length - 1];
      assert(last && last.n === 0 && last.button === "Save and Continue" && last.where === "next",
             "nothing left: the bar hears the page's own button " + JSON.stringify(told));
      const nx = await pointerOn(page, "next");
      assert(nx.on && nx.label === "", "the pointer rests ON Save and Continue, no words (the bar says them) " + JSON.stringify(nx));
      assert((await page.evaluate("window.__clicks")) === 0, "never pressed");
      await page.close();
    }

    // ---- a stale list: the site filled the field after the fill looked -------------------------
    {
      const { page, js } = await open(browser, PAGE2(false));
      const left = await js("window.TailorAutofill.leftover()");
      assert(left.includes("How Did You Hear About Us?"), "the snapshot has it " + JSON.stringify(left));
      await page.evaluate(() => { const s = document.getElementById("hear"); s.selectedIndex = 1; s.dispatchEvent(new Event("change", { bubbles: true })); });
      const { gate, end } = await js(END);
      await page.waitForTimeout(900);
      assert(gate.needs === 0 && !gate.items.includes("How Did You Hear About Us?"), "the live check does not report it " + JSON.stringify(gate));
      assert(end.where === "next" && end.n === 0 && end.button === "Save and Continue", "the end is the page's Next " + JSON.stringify(end));
      const nx = await pointerOn(page, "next");
      assert(nx.on && nx.label === "", "the pointer ON it, no words " + JSON.stringify(nx));
      assert((await page.evaluate("window.__clicks")) === 0, "never pressed");
      await page.close();
    }

    // ---- the last page: its Submit by its own words ---------------------------------------------
    {
      const { page, js } = await open(browser, `<form onsubmit="return false"><div><label for="a">City *</label><input id="a" required value="Springfield"></div>
        <button type="button" id="back">Back</button> <button type="button" id="next">Submit</button></form>`);
      const { end } = await js(END);
      assert(end.where === "submit" && end.button === "Submit", "the last page ends on Submit " + JSON.stringify(end));
      await page.close();
    }

    // ---- typed answers: nothing moves while the person types; leaving the box moves on ----------
    {
      const { page, told, js } = await open(browser, `<form onsubmit="return false">
        <div><label for="a">Your city *</label><input id="a" type="text" required></div>
        <div><label for="b">Years of experience *</label><input id="b" type="text" required></div>
        <div><label for="c">Notes</label><input id="c" type="text"></div>
        <button type="button" id="next">Next</button></form>`);
      const { end } = await js(END);
      assert(end.where === "needs" && end.n === 2 && end.label === "Your city", "two left, the first named " + JSON.stringify(end));
      await page.keyboard.type("Spring");
      await page.waitForTimeout(1600);
      const mid = await page.evaluate("document.activeElement && document.activeElement.id");
      assert(mid === "a" && told[told.length - 1].n === 2, "nothing moves while they type " + JSON.stringify([mid, told.slice(-2)]));
      await page.click("body", { position: { x: 900, y: 650 } });      // they leave the box
      await page.waitForTimeout(1600);
      const now = told[told.length - 1];
      assert(now.n === 1 && now.label === "Years of experience", "on to the next one, the count live " + JSON.stringify(told.slice(-3)));
      // they click into a box that is not a needs field and type: the caret is never taken
      await page.click("#c"); await page.keyboard.type("hello");
      await page.waitForTimeout(1600);
      assert((await page.evaluate("document.activeElement.id")) === "c" && (await page.evaluate("document.getElementById('c').value")) === "hello",
             "the caret stays where the person put it");
      await page.close();
    }
    // ---- (2026-12-02, Chewy) a job page with a job-alert box and a chat widget: the job page ------
    // Not a form; nothing needs the person; the end rests ON "Apply Now" in its own words; the
    // alert email and the chat box are never offered, filled, outlined, or "read".
    {
      const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
      const told = [];
      page.on("console", (m) => { const t = m.text(); if (t.startsWith("__sj_needs__" + KEY)) told.push(JSON.parse(t.slice(("__sj_needs__" + KEY).length))); });
      await page.goto("file://" + path.join(ROOT, "tests", "fixtures", "forms", "job_page_side_widgets.html"));
      await page.evaluate(CORE); await page.evaluate(POINTER);
      const js = (e) => page.evaluate(`(async () => (${e}))()`);
      const T = "window.TailorAutofill";
      const form = await js(`${T}.applicationForm()`);
      const labels = (await js(`${T}.extractForm({})`)).map((f) => f.label);
      const frames = await js(`${T}.crossOriginFrames()`);
      const modal = await js(`${T}.siteModal()`);
      const step = await js(`${T}.emailStep()`);           // (live, Chewy) the alert box is not an email-first step
      // live Chewy: the chat is a frame of its own, so the alert's email box is the ONLY box on the page
      const stepAlone = await js(`(() => { const c = document.getElementById('chatBox'); const keep = c.style.display; c.style.display = 'none';
        const r = ${T}.emailStep(); c.style.display = keep; return r; })()`);
      const alertRef = await js(`${T}.fieldRef(document.getElementById('alertEmail'))`);
      const marked = await js(`${T}.markNeeds(${JSON.stringify(alertRef)})`);
      const { gate, end } = await js(END);
      await page.waitForTimeout(900);
      const st = await page.evaluate(() => { const s = window.TailorPointer.state(); const t = window.TailorPointer.target();
        const on = ["applyTop", "applyBottom"].find((id) => { const r = document.getElementById(id).getBoundingClientRect(); return t && Math.abs(t.left - r.left) < 1 && Math.abs(t.top - r.top) < 1; });
        return { label: s && s.label, on: on || "" }; });
      const needs = await js(`${T}.needsList()`);
      const clicked = await page.evaluate("window.__clicked || []");
      const alertVal = await page.evaluate("document.getElementById('alertEmail').value + '|' + document.getElementById('chatBox').value");
      await page.close();
      assert(form === false, "a job page is not an application form");
      assert(step === null && stepAlone === null, "the job alert's email box is not an email-first step " + JSON.stringify({ step, stepAlone }));
      assert(!labels.some((l) => /Email address|Ask anything/i.test(l)), "the alert box and the chat box are never offered " + JSON.stringify(labels));
      assert(frames === 0 && modal === null, "the chat widget is not a window to read " + JSON.stringify({ frames, modal }));
      assert(marked === false && needs.length === 0 && gate.needs === 0, "nothing needs the person " + JSON.stringify({ marked, needs, gate }));
      assert(end.where === "start" && end.button === "Apply Now" && end.label === "Click Apply Now to start your application",
             "the end is the job page's Apply Now, in its own words " + JSON.stringify(end));
      assert(st.on && st.label === "", "the pointer rests ON Apply Now, no words (the bar says them) " + JSON.stringify(st));
      assert(!told.some((d) => d.n > 0), "the bar never hears a needs-you item " + JSON.stringify(told));
      assert(clicked.length === 0 && alertVal === "|", "nothing pressed, nothing typed " + JSON.stringify({ clicked, alertVal }));
    }

    // ---- a real one-page application (name, email, resume, "Apply") still ends on its Submit -----
    {
      const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
      await page.setContent(`<h1>Made-up role</h1><form id="app" onsubmit="window.__sent=1; return false">
        <div><label for="nm">Full name *</label><input id="nm" required></div>
        <div><label for="em">Email *</label><input id="em" type="email" required></div>
        <div><label for="cv">Resume *</label><input id="cv" type="file" required></div>
        <button type="submit" id="go">Apply</button></form>
        <div id="chat" role="dialog" aria-label="Helper" style="position:fixed;right:10px;bottom:10px;width:300px;height:300px;background:#fff">
          <h3>Helper</h3><input id="ask" aria-label="Ask anything"><button>Send</button></div>`);
      await page.evaluate(CORE); await page.evaluate(POINTER);
      const js = (e) => page.evaluate(`(async () => (${e}))()`);
      const form = await js("window.TailorAutofill.applicationForm()");
      const labels = (await js("window.TailorAutofill.extractForm({})")).map((f) => f.label);
      await page.fill("#nm", "Avery Example"); await page.fill("#em", "avery@example.com");
      const tmp = path.join(require("os").tmpdir(), "sj-needs-named-cv.pdf");
      fs.writeFileSync(tmp, "%PDF-1.4 made-up");
      await page.setInputFiles("#cv", tmp);
      fs.unlinkSync(tmp);
      const { gate, end } = await js(END);
      const sent = await page.evaluate("window.__sent || 0");
      await page.close();
      assert(form === true, "a real application form is a form");
      assert(labels.some((l) => /Full name/.test(l)) && labels.some((l) => /Email/.test(l)) && !labels.some((l) => /Ask anything/.test(l)),
             "its fields are offered, the chat box is not " + JSON.stringify(labels));
      assert(gate.needs === 0 && end.where === "submit" && end.button === "Apply", "it rests on its Apply as the Submit " + JSON.stringify({ gate, end }));
      assert(!sent, "never sent");
    }
  } finally {
    await browser.close();
  }
  process.stdout.write("ok\n");
})().catch((e) => { process.stdout.write("FAIL " + (e && e.stack || e) + "\n"); process.exit(1); });
