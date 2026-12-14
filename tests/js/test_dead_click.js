// The same control pressed twice with nothing changed is never pressed a third time (2026-12-14,
// The Home Depot: the job page's Apply is a link that opens a new tab, the shell denied every window
// the app's own click opened, and the agent pressed Apply nine times in 80 s). Under node with a
// fake pane and a fake brain; run by tests/test_dead_click.py.
//   1. a link that opens a new tab: before the press the shell is told its address (appLink, on the
//      job page), so the tab it opens loads in the pane;
//   2. that link changing nothing twice: its own address is loaded in the pane, once, and never a
//      third press of the control;
//   3. a button with no link changing nothing twice: the run hands back with a plain line naming it;
//   4. a link the shell would never follow (a sign-in, LinkedIn): handed back, never loaded.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(process.env.SJ_TEST_TMP || os.tmpdir(), "sj-dead-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_RETRY_MS = "20";
const ROOT = path.join(__dirname, "..", "..");
const { createAgent } = require(path.join(ROOT, "shell-electron", "agent.js"));
const popupPolicy = require(path.join(ROOT, "shell-electron", "popup_policy.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

// made-up employer pages
const JOB = "https://careers.employer.example/job/123/senior-analyst";
const APPLY = "https://employer.wd5.myworkdayjobs.example/en-US/careers/job/123/apply";

function fakePane(P) {
  const view = () => ["Senior Analyst", "Atlanta, GA. Full time.", "About the role: analysis and reporting for the stores team.",
    P.control, "Share this job"].join("\n");
  const wc = {
    getURL: () => P.url, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
    reload: () => {},
    loadURL: (u) => { P.loaded.push(u); return Promise.resolve(); },
    navigationHistory: { canGoBack: () => false, goBack: () => {}, getActiveIndex: () => 0, getEntryAtIndex: () => ({ url: P.url }) },
    executeJavaScript: async (expr) => {
      if (expr.includes("/*sj-link*/")) return P.link;
      if (expr.includes("querySelectorAll('input,select,textarea,button,a,[role],[jsaction]')")) return "1200|40";
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("__tailorQuiet.at")) return "5000|complete";
      if (expr.includes("pageSignature")) return { labels: [] };
      if (expr.includes("termsItems")) return [];
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("resumeInputOpen") || expr.includes("hasResumeUpload")) return false;
      if (expr.includes("pageShape")) return { fields: 0, buttons: 1, skeleton: false, words: 300 };
      if (expr.includes("TailorAgent.view(")) return { text: "URL: " + P.url + "\n" + view() };
      if (expr.includes("TailorAutofill.leftover()")) return [];
      if (expr.includes("pageCheck")) return { required_empty: [], errors: [] };
      if (expr.includes("innerText || el.value")) return /element\(3\)/.test(expr) ? "Apply" : "";
      if (expr.includes("TailorAgent.act(")) {
        const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
        P.acts.push(a);
        return { ok: true, note: "", changed: false };
      }
      return true;
    },
  };
  return { webContents: wc };
}

function setup(P0) {
  const P = Object.assign({ acts: [], loaded: [], url: JOB, appLinks: [] }, P0);
  const pane = fakePane(P);
  const posts = [], progress = [];
  let n = 0;
  const deps = {
    noPolling: true,
    getPane: () => pane, openInPane: () => {}, waitPaneLoad: async () => {},
    autofillCore: () => "", agentViewSource: () => "",
    runAutoApplyOnPane: async () => ({ ok: false, reason: "no-fields" }),
    sendProgress: (info) => progress.push(JSON.parse(JSON.stringify(info))),
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: false }),
    isNewPage: () => false, attachResume: async () => false,
    appLink: (l) => P.appLinks.push(l),
    linkFollowable: (u) => popupPolicy.linkFollowable(u),
    getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : { hosts: ["careers.employer.example"] }),
    postApp: async (p, b) => {
      posts.push([p, JSON.parse(JSON.stringify(b || {}))]);
      // the brain presses Apply every step, by a different route each time (as it did live)
      if (p === "/api/autoapply/agent/step") {
        n++;
        if (n > 12) return { ok: true, summary: "Done", actions: [], done: { outcome: "ready_to_submit" }, cost: 0.01 };
        return { ok: true, summary: "Clicking Apply again to start", actions: [{ op: "click", index: 3 }], done: null, cost: 0.01 };
      }
      if (p === "/api/autoapply/agent/ask") return { ok: false, answers: {}, origins: {}, select: {}, open: [] };
      if (p === "/api/autoapply/agent/critic") return { ok: true, issues: [] };
      return { ok: true };
    },
  };
  return { agent: createAgent(deps), posts, progress, P };
}
const run = (s, id) => s.agent.run(id, { url: JOB, company: "Employer", lane: "assisted", autonomous: false, finish: true,
                                         finishWhy: "This is the job page", resume: { entry: null, state: null, samePage: true } });
// one press of the brain is one act, and its plain retry inside the same press (a.plain)
const presses = (s) => s.P.acts.filter((a) => a.op === "click" && a.index === 3 && !a.plain).length;
const said = (s) => s.progress.map((x) => String(x.message || "")).join(" | ");

(async () => {
  // ---- 1 + 2. a new-tab Apply link that does nothing: the shell is told, then its address loads once ----
  {
    const s = setup({ control: '[3]<a href="' + APPLY + '" target="_blank">Apply</a>', link: { href: APPLY, newTab: true } });
    const r = await run(s, 41);
    assert(s.P.appLinks.length >= 1 && s.P.appLinks[0].href === APPLY && s.P.appLinks[0].jobStage === true,
           "the shell was told the link before the press, on the job page " + JSON.stringify(s.P.appLinks));
    assert(JSON.stringify(s.P.loaded) === JSON.stringify([APPLY]), "its own address loaded in the pane once " + JSON.stringify(s.P.loaded));
    assert(presses(s) === 2, "two presses, never a third: " + presses(s) + " presses");
    assert(r && r.reason === "dead-click" && r.handed, "then, the page unchanged, handed back " + JSON.stringify(r));
  }
  // ---- 3. a button with no link that does nothing: handed back after two presses, with a plain line ----
  {
    const s = setup({ control: "[3]<button>Apply</button>", link: null });
    const r = await run(s, 42);
    assert(presses(s) === 2, "two presses, never a third: " + presses(s));
    assert(!s.P.loaded.length, "nothing loaded " + JSON.stringify(s.P.loaded));
    assert(r && r.reason === "dead-click" && r.handed, "handed back " + JSON.stringify(r));
    assert(/Pressing Apply on .* did nothing twice, so I stopped\. Press it yourself/.test(said(s)), "the line names the button: " + said(s));
    assert(!/[–—]/.test(said(s)), "no dashes in the line");
  }
  // ---- 4. a link the shell never follows: handed back, never loaded ----
  {
    const SIGN = "https://www.linkedin.com/jobs/view/123";
    const s = setup({ control: '[3]<a href="' + SIGN + '" target="_blank">Apply</a>', link: { href: SIGN, newTab: true } });
    const r = await run(s, 43);
    assert(!s.P.loaded.length, "LinkedIn is never loaded by the app " + JSON.stringify(s.P.loaded));
    assert(presses(s) === 2 && r && r.reason === "dead-click", "two presses, then the person's " + presses(s) + " " + JSON.stringify(r));
  }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; })
  .finally(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* temp */ } process.exit(process.exitCode || 0); });
