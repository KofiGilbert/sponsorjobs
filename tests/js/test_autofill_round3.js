// Autofill round 3 (2026-12-24, the eyes builder's live runs on real jobs). Run by
// tests/test_autofill_round3.py.
//   1. Mirantis (SmartRecruiters): a tick step reads the box first and presses nothing when it
//      already holds the answer; and after Autofill the recovery ladder never reloads the filled
//      page (the reload threw away the form and unticked the privacy box).
//   2. PayPal (Eightfold): "United States" never picks "U. S. Virgin Islands (+1)" or "United States
//      Minor Outlying Islands (+1)"; two countries sharing +1 are not the same answer.
//   3. A filled box with only a stale "This field is required" line is not listed as the person's.
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
const ROOT = path.join(__dirname, "..", "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-r3-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_HANG_S = "1";
process.env.SJ_AGENT_WAITFORM_S = "1";
process.env.SJ_AGENT_RETRY_MS = "20";
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const VIEW = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const { notReady } = require(path.join(ROOT, "shell-electron", "agent.js"));
const wdInput = require(path.join(ROOT, "shell-electron", "wd_input.js"));
const { createAgent } = require(path.join(ROOT, "shell-electron", "agent.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

async function tickTests() {
  // a fake driver: the box's state is read through the engine's tickPoint / tickOn
  const mk = (on) => {
    const d = { on, clicks: 0 };
    d.drv = {
      js: async (expr) => {
        if (/tickPoint/.test(expr)) return { on: d.on, ok: true, x: 10, y: 10 };
        if (/tickOn/.test(expr)) return d.on;
        return null;
      },
      click: async () => { d.clicks++; d.on = !d.on; },
    };
    return d;
  };
  { const d = mk(true); const r = await wdInput.tickReal(d.drv, "t1", true);
    assert(r.ok && r.how === "held" && d.clicks === 0 && d.on === true, "a ticked box asked to be ticked is never pressed: " + JSON.stringify(r) + " clicks " + d.clicks); }
  { const d = mk(false); const r = await wdInput.tickReal(d.drv, "t1", false);
    assert(r.ok && d.clicks === 0 && d.on === false, "an unticked box asked to stay unticked is never pressed"); }
  { const d = mk(false); const r = await wdInput.tickReal(d.drv, "t1", true);
    assert(r.ok && d.clicks === 1 && d.on === true, "an unticked box is pressed once: " + JSON.stringify(r)); }
  // ... and a second walk over the same ticked box presses nothing
  { const d = mk(false); await wdInput.tickReal(d.drv, "t1", true); await wdInput.tickReal(d.drv, "t1", true);
    assert(d.clicks === 1 && d.on === true, "the re-walk leaves the tick: clicks " + d.clicks + ", on " + d.on); }
}

async function ladderTests() {
  const URL1 = "https://jobs.smartrecruiters.com/oneclick-ui/company/Mirantis/publication/x/screening";
  const PAGE = "Preliminary questions\n*[1]<input type=text label=\"What is your LinkedIn profile URL?\" value=\"(filled)\" required>\n[3]<checkbox label=\"You declare that you have read and agree to the privacy notice of Mirantis.\" checked=true>\n[5]<button>Back</button>";
  const run = async (finish) => {
    const P = { reloads: 0, back: 0 };
    const wc = {
      getURL: () => URL1, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
      reload: () => { P.reloads++; }, navigationHistory: { canGoBack: () => true, goBack: () => { P.back++; } },
      executeJavaScript: async (expr) => {
        if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
        if (expr.includes("__tailorQuiet")) return "5000|complete|";
        if (expr.includes("pageSignature")) return { labels: ["LinkedIn"] };
        if (expr.includes("termsItems")) return [];
        if (expr.includes("crossOriginFrames")) return 0;
        if (expr.includes("pageShape")) return { fields: 2, buttons: 2, skeleton: false, words: 80 };
        if (expr.includes("TailorAutofill.leftover()")) return [];
        if (expr.includes("TailorAgent.view(")) return { text: "URL: " + URL1 + "\n" + PAGE };
        if (expr.includes("resumeInputOpen")) return false;
        if (expr.includes("TailorAgent.act(")) return { ok: true };
        return true;
      },
    };
    const pane = { webContents: wc };
    const agent = createAgent({
      noPolling: true, getPane: () => pane, openInPane: () => {}, waitPaneLoad: async () => {},
      autofillCore: () => "", agentViewSource: () => "", pointerSource: () => "/* pointer */",
      runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: [], cost: 0 }),
      sendProgress: () => {}, acquireDebugger: () => null, frames: {},
      applyDecision: async () => ({ fill: true, click_submit: true }), isNewPage: () => false, attachResume: async () => false,
      getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : { hosts: [] }),
      postApp: async (p, b) => {
        // the model sees only Submit left, the page shows none: an empty step, again and again
        if (p === "/api/autoapply/agent/step") return { ok: true, summary: "", actions: [], done: null, cost: 0 };
        if (p === "/api/autoapply/agent/ask" && b && b.known_only) return { ok: true, answers: {} };
        if (p === "/api/autoapply/agent/critic") return { ok: true, issues: [] };
        return { ok: true };
      },
    });
    const opts = { url: URL1, company: "Mirantis", lane: "assisted", autonomous: true, finish, finishWhy: "Some required fields are still empty",
                   resume: { entry: null, state: null, samePage: true } };
    const p = agent.run(41, opts);
    setTimeout(() => agent.stop(), 9000);
    await p;
    return P;
  };
  const f = await run(true);
  assert(f.reloads === 0 && f.back === 0, "after Autofill the ladder never reloads or goes back from the filled page: " + JSON.stringify(f));
  const a = await run(false);
  assert(a.reloads + a.back > 0, "the apply agent's own ladder still has its reload: " + JSON.stringify(a));
}

async function pageTests() {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage();
    await p.setContent(`<form>
      <label for="fn">First Name*</label><input id="fn" required aria-invalid="true" aria-describedby="fn-err" value="Kofi">
      <div id="fn-err" class="error" role="alert">This field is required</div>
      <label for="em">Email*</label><input id="em" required aria-describedby="em-err" value="kofi@">
      <div id="em-err" class="error" role="alert">Enter a valid email address</div>
      <label for="ln">Last Name*</label><input id="ln" required value="">
      <input type="checkbox" id="pv" required aria-invalid="true" aria-describedby="pv-err" checked><label for="pv">I agree to the privacy notice*</label>
      <div id="pv-err" class="error">Please check this box</div>
    </form>`);
    await p.evaluate(CORE);
    const r = await p.evaluate(() => {
      const T = window.TailorAutofill;
      const sc = T.valueScorer("United States", true);
      const opts = ["U. S. Virgin Islands (+1)", "United States Minor Outlying Islands (+1)", "United States of America (+1)", "Uganda (+256)"];
      const best = opts.map((o) => [o, sc(o)]).sort((a, b) => b[1] - a[1])[0][0];
      const flag = ["🇻🇮 (+1) U.S. Virgin Islands", "🇺🇸 (+1) United States of America"].map((o) => [o, sc(o)]).sort((a, b) => b[1] - a[1])[0][0];
      return {
        best, flag,
        vi: T.sameMeaning("United States of America (+1)", "U. S. Virgin Islands (+1)"),
        code: T.sameMeaning("+1", "United States of America (+1)"),
        usa: T.sameMeaning("United States", "United States of America (+1)"),
        gate: T.verifyAndMark().items,
      };
    });
    assert(r.best === "United States of America (+1)", "the US is picked, not the Virgin Islands: " + r.best);
    assert(/United States of America/.test(r.flag), "with flags too: " + r.flag);
    assert(r.vi === false, "two countries sharing +1 are not the same answer");
    assert(r.code === true && r.usa === true, "the code alone, and the country's name, still say the US");
    assert(!r.gate.some((x) => /First Name/.test(x)), "a filled box with a stale 'required' line is not the person's: " + JSON.stringify(r.gate));
    assert(!r.gate.some((x) => /privacy/i.test(x)), "a ticked box is not the person's: " + JSON.stringify(r.gate));
    assert(r.gate.some((x) => /Email/.test(x)), "a filled box the site says is wrong still is: " + JSON.stringify(r.gate));
    assert(r.gate.some((x) => /Last Name/.test(x)), "an empty required box still is: " + JSON.stringify(r.gate));
    // SmartRecruiters: Submit is a button in a shadow root whose words are slotted in
    const p2 = await browser.newPage();
    await p2.setContent(`<form><label for="li">What is your LinkedIn profile URL?*</label><input id="li" required value="x">
      <spl-button id="back"><span>Back</span></spl-button><spl-button id="sub"><span>Submit</span></spl-button></form>`);
    await p2.evaluate(() => {
      for (const h of document.querySelectorAll("spl-button")) {
        const r = h.attachShadow({ mode: "open" });
        r.innerHTML = "<button type='button'><slot></slot></button>";
      }
    });
    await p2.evaluate(CORE);
    await p2.evaluate(VIEW);
    const v = await p2.evaluate(() => window.TailorAgent.view().text);
    assert(/<button[^>]*>Submit<\/button>/.test(v), "the shadow Submit is named by its slotted words: " + v);
    assert(notReady(v) === "", "and the ready gate sees it: " + notReady(v));
  } finally { await browser.close(); }
}

(async () => {
  await tickTests();
  await pageTests();
  await ladderTests();
  console.log("ok");
})().catch((e) => { console.error(e); process.exit(1); });
