// The walk's hand-over reaches the finish after Autofill (2026-12-02, U.S. Bank's Workday, live:
// the walk left "How Did You Hear About Us?" for the person because the plan had no answer for it,
// but only fields whose two tries failed were recorded as handed over, so the finish saw
// "handed": [] and acted on the list four times; at the end it went silent with the list open).
// A real headless Chromium page (tests/fixtures/forms/workday_source_nested.html?reveal=1&title=1)
// for the walk, then the agent under node with a fake pane that shows the same page after it, and
// the SAME per-page memory the shell shares (main.js fieldMemory). Run by tests/test_finish_handed.py.
//   1. the walk: a required list the plan could not answer is handed over with its why and the
//      saved answer as the suggestion; the field its answer revealed ("reason for leaving") is not
//      (free text: the finish may draft it); the trail's sections never take the job's title;
//   2. finish.js: the agent goes (the revealed field), and the handed list's error mark is not a reason;
//   3. the finish run: zero actions on the handed list, the revealed field is filled, Save and
//      Continue is held, the run hands back after closing every list, never its own ask;
//   4. Autofill's end on the page: the needs line's item with why and suggestion, the list closed.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-reveal-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_RETRY_MS = "20";
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const { chromium } = findPlaywright();
const { createAgent } = require(path.join(ROOT, "shell-electron", "agent.js"));
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const finishRules = require(path.join(ROOT, "shell-electron", "finish.js"));
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const AGENT = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_source_nested.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const HEAR = /How Did You Hear/;
const URL0 = "https://usbank.wd1.myworkdayjobs.com/en-US/US_Bank_Careers/job/R1/apply/applyManually";

(async () => {
  const browser = await chromium.launch();
  const mem = { walked: new Set(), tries: new Map(), notes: new Map() };
  let out, said = [], page;
  try {
    // ---- 1. the walk --------------------------------------------------------------------------
    page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    // dead=1: the list takes no pick, so the plan's answer is tried twice and then handed over
    await page.goto(FIX + "?reveal=1&title=1&dead=1");
    for (const src of [CORE, AGENT, POINTER]) await page.evaluate(src);
    const js = (e) => page.evaluate(`(async () => (${e}))()`);
    out = await guided.walk({
      js, page: 1, done: new Set(), asked: new Set(), walked: mem.walked, tries: mem.tries, notes: mem.notes,
      say: (x) => said.push(x),
      plan: async (fields) => {
        const ops = [], left = [];
        for (const f of fields) {
          const l = String(f.label || "").replace(/\s*\*\s*$/, "");
          if (l === "First Name") ops.push({ ref: f.ref, op: "fill", text: "Avery" });
          else if (l === "Last Name") ops.push({ ref: f.ref, op: "fill", text: "Example" });
          else if (/previously worked/i.test(l)) ops.push({ ref: f.ref, op: "select", text: "Yes" });
          else if (HEAR.test(l)) ops.push({ ref: f.ref, op: "select", text: "Job Boards", from: "common_sense" });
          else left.push({ ref: f.ref, label: f.label });       // the revealed reason: no answer
        }
        return { ok: true, ops, left, cost: 0 };
      },
      upload: async () => ({ n: 0, seen: [] }),
      wait: () => Promise.resolve(),
      timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
    });
    assert(await page.evaluate("!document.getElementById('reasonBox').hidden"), "the answer revealed the reason box");
    const heard = out.notes.filter((n) => HEAR.test(n.label));
    assert(heard.length === 1 && heard[0].why_code === "list" && heard[0].suggest === "Job Boards", "the list is handed over with its note " + JSON.stringify(out.notes));
    assert((await page.evaluate("fxLeafClicks()")).length >= 1, "the plan's answer was tried first");
    assert([...mem.tries.values()].includes(2), "after its two tries " + JSON.stringify([...mem.tries]));
    assert(!out.notes.some((n) => /reason for leaving/i.test(n.label)), "a free-text box the plan left is not handed over " + JSON.stringify(out.notes));
    const names = said.filter((x) => x.trail && x.trail.kind === "section").map((x) => String(x.trail.name || ""));
    assert(names.length && !names.some((n) => /Strategist|Small Business/i.test(n)), "never the job's title as a section " + JSON.stringify(names));

    // ---- 2. finish.js ---------------------------------------------------------------------------
    const left = await page.evaluate("window.TailorAutofill.leftover()");
    assert(left.some((l) => HEAR.test(l)) && left.some((l) => /reason for leaving/i.test(l)), "both are left " + JSON.stringify(left));
    const invalid = await page.evaluate(`[...document.querySelectorAll('[aria-invalid="true"]')].filter((e) => !window.TailorAutofill.isHanded(e)).length`);
    assert(invalid === 0, "the handed list's own error mark does not count (" + invalid + ")");
    const handed = [...new Set(out.notes.map((n) => n.label))];
    const d = finishRules.needsFinish({ ok: true, filled: out.filled, left, handed }, { invalid, handed });
    assert(d.go && d.why === "empty", "the agent goes for the revealed field " + JSON.stringify(d));
    const dOnly = finishRules.needsFinish({ ok: true, filled: out.filled, left: left.filter((l) => HEAR.test(l)), handed }, { invalid, handed });
    assert(!dOnly.go, "with only the list left, no agent " + JSON.stringify(dOnly));

    // ---- 3. the finish run, with the walk's own memory ----------------------------------------------
    const P = { acts: [], saves: 0, reason: "", closed: 0, exprs: [] };
    const hearLabel = heard[0].label;
    const view = () => ["My Information", "Step 1 of 6",
      '[3]<input label="First Name" value="Avery" required>',
      '[4]<select label="Have you previously worked for us?" value="Yes" required>',
      `[6]<textarea label="What was your reason for leaving?" value="${P.reason}" required>`,
      `[9]<combobox label="${hearLabel}" value="" required>`,
      "[12]<button>Save and Continue</button>"].join("\n");
    const wc = {
      getURL: () => URL0, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null, reload: () => {},
      navigationHistory: { canGoBack: () => false, goBack: () => {}, getActiveIndex: () => 0, getEntryAtIndex: () => ({ url: URL0 }) },
      executeJavaScript: async (expr) => {
        P.exprs.push(expr.slice(0, 80));
        if (expr.includes("closeLists")) { P.closed++; return 0; }
        if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
        if (expr.includes("__tailorQuiet.at")) return "5000|complete";
        if (expr.includes("pageSignature")) return { labels: ["my information"] };
        if (expr.includes("termsItems")) return [];
        if (expr.includes("crossOriginFrames")) return 0;
        if (expr.includes("resumeInputOpen") || expr.includes("hasResumeUpload")) return false;
        if (expr.includes("pageShape")) return { fields: 4, buttons: 1, skeleton: false, words: 80 };
        if (expr.includes("TailorAgent.view(")) return { text: "URL: " + URL0 + "\n" + view() };
        if (expr.includes("TailorAutofill.leftover()")) return [hearLabel].concat(P.reason ? [] : ["What was your reason for leaving?"]);
        if (expr.includes("comboOptions(") || expr.includes("agentOptions(")) return { options: ["Job Board", "Website"], partial: false };
        if (expr.includes("popupOpen(")) return false;
        if (expr.includes("pageCheck")) return { required_empty: [hearLabel].concat(P.reason ? [] : ["What was your reason for leaving?"]), errors: [] };
        if (expr.includes("innerText || el.value")) return /element\(12\)/.test(expr) ? "Save and Continue" : "";
        if (expr.includes("TailorAgent.act(")) {
          const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
          P.acts.push(a);
          if (a.index === 6 && a.op === "type") P.reason = a.text;
          if (a.index === 12) P.saves++;
          return { ok: true };
        }
        return true;
      },
    };
    // the brain goes for the list again and again (three steps of only that would end the run: the
    // person is asked), with the revealed box between
    const pane = { webContents: wc };
    const plan = [
      [{ op: "type", index: 9, text: "Job Boards" }],
      [{ op: "list_options", index: 9 }, { op: "type", index: 6, text: "I moved to another city." }],
      [{ op: "select", index: 9, option: "Job Board" }],
      [{ op: "click", index: 12 }],
    ];
    let n = 0;
    const progress = [], posts = [];
    const agent = createAgent({
      noPolling: true, getPane: () => pane, openInPane: () => {}, waitPaneLoad: async () => {},
      autofillCore: () => "", agentViewSource: () => "",
      runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: [] }),
      sendProgress: (info) => progress.push(JSON.parse(JSON.stringify(info))),
      acquireDebugger: () => null, frames: {},
      applyDecision: async () => ({ fill: true, click_submit: false }),
      isNewPage: () => false, attachResume: async () => false,
      fieldMemory: () => mem,
      getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : { hosts: ["usbank.wd1.myworkdayjobs.com"] }),
      postApp: async (p, b) => {
        posts.push([p, b]);
        if (p === "/api/autoapply/agent/step") return Object.assign({ ok: true, summary: "Working", cost: 0.01, done: null },
          n < plan.length ? { actions: plan[n++] } : { actions: [], done: { outcome: "ready_to_submit" } });
        if (p === "/api/autoapply/agent/ask") return b.known_only ? { ok: false, answers: {}, origins: {}, select: {}, open: (b.questions || []).map((q) => q.question) } : { ok: true, id: b.id, answers: {} };
        return { ok: true };
      },
    });
    const r = await agent.run(41, { url: URL0, company: "U.S. Bank", lane: "assisted", autonomous: false, finish: true,
                                    finishWhy: "Some required fields are still empty", resume: { entry: null, state: null, samePage: true } });
    if (process.env.DBG) console.log(JSON.stringify({ r, steps: posts.filter(([p]) => p.endsWith("/step")).length, prog: progress.map((x) => x.state + ":" + String(x.message).slice(0, 80)), obs: posts.filter(([p]) => p.endsWith("/step")).map(([, b]) => b.observations) }, null, 1));
    assert(!P.acts.some((a) => a.index === 9), "zero actions on the handed list " + JSON.stringify(P.acts));
    assert(P.reason === "I moved to another city.", "the revealed field was filled " + JSON.stringify(P.acts));
    assert(P.saves === 0, "Save and Continue was held (" + P.saves + ")");
    assert(r && r.reason === "needs-you" && r.handed, "handed back " + JSON.stringify(r));
    assert(P.closed >= 1, "every list closed before the hand-back");
    assert(!progress.some((x) => x.state === "guide" || x.state === "ask"), "never its own ask");

    // ---- 4. Autofill's end on the page: the needs item with its note, the list closed ---------------
    // the revealed box as the finish left it (filled), then Autofill's end on the page
    await page.evaluate(() => { const t = document.getElementById("reason"); t.value = "I moved to another city."; t.dispatchEvent(new Event("input", { bubbles: true })); });
    const end = await page.evaluate("(async () => { await window.TailorAutofill.closeLists(); return window.TailorAutofill.guideEnd(); })()");
    assert(end.where === "needs" && end.why === "I couldn't work this list" && end.suggest === "Job Boards", JSON.stringify(end));
    assert(!(await page.evaluate("fxOpen()")), "no list left open");
    // and a list a step left open is closed by closeLists
    await page.evaluate("document.getElementById('source--source').click()");
    assert(await page.evaluate("fxOpen()"), "the list is open");
    await page.evaluate("window.TailorAutofill.closeLists()");
    assert(!(await page.evaluate("fxOpen()")), "closeLists closed it");
  } finally { await browser.close(); }

  // ---- 5. section names: a heading over everything (the posting's title) is never a section, a
  //         long one is cut at a word with an ellipsis -------------------------------------------------
  {
    const b2 = await chromium.launch();
    try {
      const p = await b2.newPage();
      await p.setContent(`<title>Careers</title><main><div><h2>Small Business Data Intelligence Strategist II</h2></div>
        <form><div><label for="a">First</label><input id="a"></div><div><label for="b">Last</label><input id="b"></div></form></main>`);
      await p.evaluate(CORE);
      let f = await p.evaluate(() => window.TailorAutofill.extractForm({}));
      let sec = await p.evaluate((refs) => window.TailorAutofill.formSections(refs), f.map((x) => x.ref));
      assert(Object.values(sec).every((v) => !v), "one heading over every field is no section " + JSON.stringify(sec));
      await p.setContent(`<form><fieldset><legend>Your contact details and how we reach you best</legend><label for="a">Email</label><input id="a"><label for="c">Phone</label><input id="c"></fieldset>
        <h3>Work history</h3><div><label for="b">Employer</label><input id="b"><label for="d">Title</label><input id="d"></div></form>`);
      await p.evaluate(CORE);
      f = await p.evaluate(() => window.TailorAutofill.extractForm({}));
      sec = await p.evaluate((refs) => window.TailorAutofill.formSections(refs), f.map((x) => x.ref));
      const vals = Object.values(sec);
      assert(vals.includes("Your contact details and how…"), "cut at a word with an ellipsis " + JSON.stringify(sec));
      // Workday's progress bar step: its screen-reader place never runs into the name
      const steps = await p.evaluate(() => ["current step 1 of 5My Information", "1 of 5My Information", "Step 2 of 6 My Experience"].map(window.TailorAutofill.stepName));
      assert(JSON.stringify(steps) === JSON.stringify(["My Information", "My Information", "My Experience"]), JSON.stringify(steps));
      // ---- 6. the trail says each section once, in page order; a field with no heading of its own
      //         belongs to the section above it; a section with nothing filled is never a line ------
      await p.setContent(`<form>
        <div><label for="e">Email</label><input id="e"></div>
        <section><h3>Legal Name</h3><div><label for="f">First Name</label><input id="f"></div><div><label for="l">Last Name</label><input id="l"></div></section>
        <section><h3>Address</h3><div><label for="c">City</label><input id="c"></div><div><label for="z">Postal Code</label><input id="z"></div></section>
        <div><div><div><div><div><label for="ph">Phone</label><input id="ph"></div></div></div></div></div>
        <section><h3>Source</h3><div><label for="s1">Referral code</label><input id="s1" aria-required="true"></div><div><label for="s2">Referrer</label><input id="s2" aria-required="true"></div></section>
      </form>`);
      for (const src of [CORE, POINTER]) await p.evaluate(src);
      const said2 = [];
      const js2 = (e) => p.evaluate(`(async () => (${e}))()`);
      await guided.walk({ js: js2, page: 1, done: new Set(), asked: new Set(), say: (x) => said2.push(x),
        plan: async (fields) => ({ ok: true, cost: 0,
          ops: fields.filter((f) => !/Referral|Referrer/.test(f.label)).map((f) => ({ ref: f.ref, op: "fill", text: "x" + f.ref })),
          left: fields.filter((f) => /Referral|Referrer/.test(f.label)).map((f) => ({ ref: f.ref, label: f.label })) }),
        upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
      const secTrail = said2.filter((x) => x.trail && x.trail.kind === "section").map((x) => x.trail.op + " " + x.message);
      assert(JSON.stringify(secTrail) === JSON.stringify(["step Page 1", "done Page 1: 1 filled", "step Legal Name", "done Legal Name: 2 filled",
        "step Address", "done Address: 3 filled"]), "each section once, in order, Phone with Address, Source (nothing filled) never " + JSON.stringify(secTrail));
    } finally { await b2.close(); }
  }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; })
  .finally(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* temp */ } process.exit(process.exitCode || 0); });
