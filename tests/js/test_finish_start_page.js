// (2026-12-12, Amazon atoz.amazon, Hyatt careers.hyatt.com) a finish run starts where Autofill
// left the pane, even when the job's stored link is on the site that handed it on; a banned board
// or a sign-in provider still stops. Without Electron (tests/test_finish_start_page.py runs it).
// The harness is test_autofill_finish.js's:
// (tests/test_autofill_finish.py runs it):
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
    getURL: () => P.url || URL1, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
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
        return { text: "URL: " + (P.url || URL1) + "\n" + (typeof P.page === "function" ? P.page(P) : P.page) };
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
  const form = "Apply\n[7]<input label=\"Why us?\" value=\"\" required>\n[9]<button>Submit application</button>";
  const run = async (paneUrl, jobUrl) => {
    const s = setup(form, (Pp, b, all) => (steps(all).length >= 1 ? READY : ok([{ op: "click", index: 7 }])));
    s.P.url = paneUrl;
    const r = await s.agent.run(21, Object.assign({}, FINISH, { url: jobUrl }));
    return Object.assign(s, { r });
  };
  // Hyatt: the job's link is on Taleo, Hyatt's own script sent the page to careers.hyatt.com
  {
    const s = await run("https://careers.hyatt.com/en-US/careers/jobdetails/PHO004667/apply", "https://hyatt.taleo.net/careersection/1/jobdetail.ftl?job=PHO004667");
    assert(s.r.reason !== "left-site", "Hyatt: not 'sent me somewhere else' " + JSON.stringify(s.r));
    assert(steps(s.posts).length >= 1, "Hyatt: the AI took the page");
  }
  // Amazon: the job's link is on amazon.jobs, the application on atoz.amazon
  {
    const s = await run("https://atoz.amazon/apply/10625070", "https://www.amazon.jobs/en/jobs/10625070/business-analyst");
    assert(s.r.reason !== "left-site" && steps(s.posts).length >= 1, "Amazon: carries on " + JSON.stringify(s.r));
  }
  // a board that forbids automation is never taken on
  {
    const s = await run("https://www.linkedin.com/jobs/view/123/apply", URL1);
    assert(s.r.reason === "prohibited-board" && steps(s.posts).length === 0, "LinkedIn: set aside " + JSON.stringify(s.r));
  }
  // a sign-in provider's page is the person's
  {
    const s = await run("https://accounts.google.com/signin/v2", URL1);
    assert(steps(s.posts).length === 0 && s.r.reason !== "left-site", "Google sign-in: the person's " + JSON.stringify(s.r));
  }
  // ---- a finish on a form Autofill filled tells the page so with each press (the page then leaves
  // a button that would send the form to the person); on the job page the press is as before
  {
    const press = async (opts) => {
      const review = "Review\n[9]<button>Postuler</button>";
      const s = setup(review, (Pp, b, all) => (steps(all).length >= 2 ? READY : ok([{ op: "click", index: 9 }])));
      await s.agent.run(22, Object.assign({}, FINISH, opts));
      const first = s.P.acts.find((x) => /"op":"click","index":9/.test(x)) || "";
      return { held: /"held":true/.test(first), pressed: !!first };
    };
    const a = await press({ held: true }), b = await press({});
    assert(a.pressed && a.held, "a filled form: the press says so " + JSON.stringify(a));
    assert(b.pressed && !b.held, "the job page: a plain press " + JSON.stringify(b));
    // the page refused the button: with it named, the page counts as ready for the person
    const A0 = require(path.join(__dirname, "..", "..", "shell-electron", "agent.js"));
    const v = "Review\n[9]<button>Postuler</button>";
    assert(A0.notReady(v) && !A0.notReady(v, "Postuler") && A0.notReady(v, "Envoyer"), "ready on a page whose send button is in another language");
  }
  // ---- the same employer under another of its names (Amazon's atoz-login.amazon.work) ----------
  const A = require(path.join(__dirname, "..", "..", "shell-electron", "agent.js"));
  const se = A.sameEmployer;
  assert(se("atoz-login.amazon.work", "www.amazon.jobs", "Amazon.com Services LLC"), "amazon.work = amazon.jobs");
  assert(se("atoz.amazon", "www.amazon.jobs", "Amazon.com Services"), "a brand ending: atoz.amazon");
  assert(se("careers.hyatt.com", "hyatt.taleo.net", "Hyatt") === false, "a hiring system's tenant is not the employer's name");
  assert(!se("amazon-careers.example.com", "www.amazon.jobs", "Amazon"), "a look-alike never");
  assert(!se("amazon.scam.net", "www.amazon.jobs", "Amazon"), "a label further left never");
  assert(!se("acme.herokuapp.com", "acme.com", "Acme Corp"), "shared hosting never");
  assert(!se("www.amazon.jobs", "amazon.work", "Walmart"), "the company's own name only");
  assert(!se("ibm.com", "ibm.jobs", "IBM"), "a name under 4 letters is too loose");
  const V = (h, from, company, extra) => A.offSiteVerdict(Object.assign({ host: h, fence: {}, fromHost: from, company, applyHost: from }, extra || {}));
  assert(V("atoz-login.amazon.work", "www.amazon.jobs", "Amazon.com Services") === "adopt", "Amazon adopts");
  assert(V("www.linkedin.com", "www.linkedin.com", "LinkedIn") === "left", "a banned board never, even its own name");
  assert(V("evil.example", "www.amazon.jobs", "Amazon") === "left", "elsewhere stops");
  console.log("ok");
})().catch((e) => { console.log("FAIL " + (e && e.stack || e)); process.exit(1); });
