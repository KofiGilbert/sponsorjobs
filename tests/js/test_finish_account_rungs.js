// (2026-12-10) In an Autofill run the account steps are the person's (PR #389): the recovery
// ladder never creates an account, resets a password, signs in again or waits for a site's mail,
// whatever page it is stuck on. Run by tests/test_finish_account_rungs.py. The harness is
// tests/js/test_autofill_finish.js's.
// Below, the old header of that file, for the harness only:
//   1. the trigger rule: the agent steps in only for required fields still empty or invalid,
//      further pages, or a job page instead of the form;
//   2. the AI plan is skipped on a page whose fields it was already asked about;
//   3. the agent carries on from the page Autofill filled: the job is never opened again, the
//      ladder never reopens it, and nothing is set aside to carry on by itself later;
//   4. one cost figure for the whole application (Autofill's plan, the steps, a letter), and the
//      $0.30 cap stops the run with what is left said in plain words;
//   5. Ready to send without Send: the person clicks the site's Submit; nothing here presses it.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-finish-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_HANG_S = "1";
process.env.SJ_AGENT_WAITFORM_S = "1";
process.env.SJ_AGENT_RETRY_MS = "20";
const F = require(path.join(__dirname, "..", "..", "shell-electron", "finish.js"));
const { createAgent } = require(path.join(__dirname, "..", "..", "shell-electron", "agent.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

const URL1 = "https://job-boards.greenhouse.io/acme/jobs/123";
function fakePane(page) {
  const P = { page, acts: [], views: 0, pointer: [] };
  const wc = {
    getURL: () => URL1, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
    reload: () => { P.reloads = (P.reloads || 0) + 1; }, navigationHistory: { canGoBack: () => false },
    executeJavaScript: async (expr) => {
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("__tailorQuiet")) return "5000|complete|";
      if (expr.includes("pageSignature")) return { labels: ["Name"] };
      if (expr.includes("termsItems")) return [];
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("pageShape")) return { fields: 3, buttons: 3, skeleton: false, words: 80 };
      if (expr.includes("TailorAutofill.leftover()")) return [];
      if (expr === "!!window.TailorPointer") return true;
      if (expr.includes("TailorPointer.at(")) { P.pointer.push(/TailorPointer\.at\(el, ("[^"]*")\)/.exec(expr)[1]); return true; }
      if (expr.includes("TailorPointer.hide()")) { P.hidden = (P.hidden || 0) + 1; return true; }
      if (expr.includes("TailorAgent.view(")) {
        P.views++;
        return { text: "URL: " + URL1 + "\n" + (typeof P.page === "function" ? P.page(P) : P.page) };
      }
      if (expr.includes("resumeInputOpen")) return false;
      if (expr.includes("TailorAgent.act(")) { P.acts.push(expr); return { ok: true }; }
      if (expr.includes("highlightSubmit")) { P.outlined = true; return true; }
      return true;
    },
  };
  return { pane: { webContents: wc }, P };
}
function setup(page, brain, extra) {
  const { pane, P } = fakePane(page);
  const posts = [], progress = [], opened = [];
  const deps = Object.assign({
    noPolling: true,
    getPane: () => pane, openInPane: (u) => opened.push(u), waitPaneLoad: async () => {},
    autofillCore: () => "", agentViewSource: () => "", pointerSource: () => "/* pointer */",
    runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: [], cost: 0 }),
    sendProgress: (info) => progress.push(JSON.parse(JSON.stringify(info))),
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: true }),     // even a site the list allows
    isNewPage: () => false, attachResume: async () => false,
    getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : { hosts: [] }),
    postApp: async (p, b) => {
      posts.push([p, b]);
      if (p === "/api/autoapply/agent/step") return brain(P, b, posts);
      if (p === "/api/autoapply/agent/ask" && b && b.known_only) return { ok: true, answers: {} };
      if (p === "/api/autoapply/agent/critic") return { ok: true, issues: [] };
      return { ok: true };
    },
  }, extra || {});
  return { agent: createAgent(deps), posts, progress, opened, P };
}
const steps = (posts) => posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);
const ok = (actions, extra) => Object.assign({ ok: true, summary: "Working on it", actions, done: null, cost: 0.01 }, extra || {});
const READY = ok([], { done: { outcome: "ready_to_submit", reason: "only Submit is left" } });
const FINISH = { url: URL1, company: "Acme", lane: "assisted", autonomous: true, finish: true, finishWhy: "Some required fields are still empty",
                 resume: { entry: null, state: null, samePage: true } };

(async () => {
  // A page the run cannot get past, offering "Create account" (no password box, so it is no
  // sign-in wall and the run does not stop on it): before the guard the ladder clicked it.
  const PAGE = "Apply\n[7]<input label=\"Why us?\" value=\"\" required>\n[8]<button>Next</button>\n[9]<button>Create account</button>\n[10]<a>Forgot password?</a>";
  const stuck = () => ok([{ op: "type", index: 7, text: "Because" }], { cost: 0 });
  const clicked = (P, i) => P.acts.some((e) => new RegExp('"op":"click","index":' + i + "[,}]").test(e));
  {
    const { agent, P, progress } = setup(PAGE, stuck);
    const p = agent.run(31, FINISH);
    setTimeout(() => agent.stop(), 9000);
    await p;
    assert(!clicked(P, 9), "Autofill never clicks Create account: " + P.acts.filter((e) => /click/.test(e)).join(" | "));
    assert(!clicked(P, 10), "nor Forgot password");
    assert(!progress.some((x) => /creating the account|resetting the password|signing in again|waiting for the site's email/.test(JSON.stringify(x))),
           "and never says it is doing an account step");
  }
  // The same page in a run of the apply agent (not Autofill): the rung is still on offer there.
  {
    const { agent, P } = setup(PAGE, stuck);
    const p = agent.run(32, Object.assign({}, FINISH, { finish: false }));
    setTimeout(() => agent.stop(), 9000);
    await p;
    assert(clicked(P, 9), "the apply agent's ladder still has the rung: " + P.acts.filter((e) => /click/.test(e)).join(" | "));
  }
  console.log("ok");
})().catch((e) => { console.error(e); process.exit(1); });
