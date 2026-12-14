// Autofill run logging (2026-12-10; shell-electron/runlog.js, autoapply/stoplog.py), the shell's
// side, without Electron (tests/test_stoplog.py runs it):
//   1. how a run ended (outcomeOf), read from the run's end report;
//   2. the events: run_finished, finish_decision and popup_stop carry the run's id, counts and the
//      LABELS left (never a value), and one id holds for every part of a run;
//   3. the agent's own stop events carry the Autofill run's id, so stops and run ends join;
//   4. a post that throws or rejects never breaks a run, and main.js never waits on one.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-runlog-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_HANG_S = "1";
process.env.SJ_AGENT_WAITFORM_S = "1";
process.env.SJ_AGENT_RETRY_MS = "20";
const L = require(path.join(__dirname, "..", "..", "shell-electron", "runlog.js"));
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
      // the page's look (agent.js PAGE_FP_JS): each press here changes the page, so it is never a dead press
      if (expr.includes("[role],[jsaction]")) return "fp" + P.acts.length;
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
const events = (posts) => posts.filter(([p]) => p === "/api/autoapply/stoplog").map(([, b]) => b.events[0]);

(async () => {
  // ---- 1. how a run ended --------------------------------------------------------------------
  const O = L.outcomeOf;
  const g = (where, x) => Object.assign({ ok: true, filled: 9, left: [], guide: Object.assign({ where, needs: 0 }, x || {}) });
  assert(O(g("submit")) === "ready_to_submit", "the pointer on Submit");
  assert(O(Object.assign(g("none"), { review: true })) === "ready_to_submit", "a read-only review page");
  assert(O(g("next")) === "next_page", "the person's Next");
  assert(O(g("needs", { needs: 2 })) === "needs_person", "fields for the person");
  assert(O(Object.assign(g("submit"), { left: ["Why us?"] })) === "needs_person", "a field left is never ready");
  assert(O(g("password")) === "needs_person" && O(g("guest")) === "needs_person", "a password, a first-time choice");
  assert(O(g("assessment")) === "assessment" && O(g("start")) === "job_page", "assessment, start");
  assert(O(Object.assign(g("submit"), { agent: { reason: "job-closed" } })) === "closed_posting", "closed");
  assert(O(Object.assign(g("needs", { needs: 1 }), { agent: { reason: "cost-cap" } })) === "cost_cap", "the cost cap");
  assert(O(Object.assign(g("none"), { agent: { ready: true } })) === "ready_to_submit", "the agent reached Ready to send");
  assert(O({ ok: false, reason: "blocked", blocker: "auth" }) === "sign_in" && O({ ok: false, reason: "blocked", blocker: "captcha" }) === "captcha", "walls");
  // a reCAPTCHA iframe on a filled form is no wall: where the pointer rests decides
  assert(O(Object.assign(g("submit"), { reason: "captcha" })) === "ready_to_submit", "an invisible captcha frame");
  for (const [reason, want] of [["stopped", "stopped"], ["superseded", "superseded"], ["page-gone", "page_gone"], ["stalled", "stalled"],
                                ["stuck", "stalled"], ["email-step", "email_step"], ["linkedin", "handed_back"], ["fill-by-hand", "handed_back"],
                                ["inject-failed", "error"], ["not-a-form", "job_page"], ["no-fields", "no_form"]]) {
    assert(O({ ok: false, reason }) === want, reason + " -> " + O({ ok: false, reason }));
  }
  assert(O({ ok: true, modal: "Cookie settings", filled: 3, left: [] }) === "popup", "a pop-up");
  assert(O(null) === "error" && O({ ok: true }) === "other", "no report; nothing said");
  for (const x of [g("submit"), { ok: false, reason: "zzz" }, null]) assert(L.OUTCOMES.includes(O(x)), "a listed outcome");

  // ---- 2. the events ---------------------------------------------------------------------------
  {
    const runs = L.createRuns();
    const a = runs.begin(7);
    assert(/^[a-z]{12}$/.test(a.id), "a random id of letters: " + a.id);
    assert(runs.current(7) === a && runs.current("7") === a, "the same run after the press");
    const b = runs.begin(7);
    assert(b.id !== a.id, "a new Autofill press is a new run");
    a.decision = "x";
    const p2 = runs.part(7);
    assert(p2 === b && p2.part === 2 && p2.id === b.id && p2.decision === "", "a page after the person's Next: the same run, part 2");
    assert(runs.current(null).id && runs.current(null) === runs.current(undefined), "no record: one run of its own");
    for (let i = 0; i < 60; i++) runs.begin(1000 + i);
    assert(runs.size() <= 40, "at most 40 remembered");
    const odd = { toString() { throw new Error("no"); } };
    assert(runs.current(odd).id === "" && runs.begin(odd).id === "", "never throws: a run with no id instead");

    const run = { id: "abcDEF123_-x", part: 1, decision: "sent", agentSteps: 6, agentPage: 3 };
    const left = Array.from({ length: 30 }, (_, i) => (i % 2 ? { label: "Q" + i } : "Q" + i)).concat(["", "Q0"]);
    const ended = { ok: true, filled: 4, page: 1, cost: 0.01, left, guide: { where: "needs", needs: 3, verified: 11 },
                    agent: { ok: true, ready: false, reason: "needs-you", cost: 0.12 }, values: { email: "a@b.test" } };
    const e = L.runFinished(run, ended, { url: URL1, version: "0.9.1" });
    assert(e.type === "run_finished" && e.run_id === run.id && e.outcome === "needs_person", JSON.stringify(e));
    assert(e.filled === 11 && e.pages === 3 && e.steps === 6 && e.cost === 0.12 && e.version === "0.9.1", JSON.stringify(e));
    assert(e.left.length === L.MAX_LEFT && e.left[0] === "Q0" && e.left[1] === "Q1" && !e.left.includes(""), JSON.stringify(e.left));
    assert(e.detail.part === 1 && e.detail.agent === "sent", JSON.stringify(e.detail));
    assert(!JSON.stringify(e).includes("a@b.test"), "never a value");
    const plain = L.runFinished({ id: "abcDEF123456", part: 2, decision: "" }, { ok: true, filled: 5, page: 2, cost: 0.02, left: [] }, {});
    assert(plain.filled === 5 && plain.pages === 2 && plain.steps === 0 && plain.cost === 0.02 && plain.detail.part === 2, JSON.stringify(plain));

    const d = L.finishDecision(run, "refused", { go: true, why: "empty" }, { left: 2, handed: 1, invalid: 0, next: true, modal: false },
                               { url: URL1, cost: 0.01, version: "0.9.1", refused: "paid_only" });
    assert(d.type === "finish_decision" && d.outcome === "refused" && d.run_id === run.id, JSON.stringify(d));
    assert(JSON.stringify(d.detail) === JSON.stringify({ why: "empty", refused: "paid_only", left: 2, handed: 1, invalid: 0, next: true, modal: false }), JSON.stringify(d.detail));
    const jp = L.finishDecision(run, "sent", { go: true, why: "job-page" }, {}, {});
    assert(jp.page_kind === "job_page" && jp.detail.refused === "" && jp.detail.left === 0, JSON.stringify(jp));

    const pu = L.popupStop(run, "We value your privacy", { url: URL1, cost: 0.003 });
    assert(pu.type === "popup_stop" && pu.question === "We value your privacy" && pu.run_id === run.id && pu.page_kind === "form", JSON.stringify(pu));
  }

  // ---- 4a. send is fire-and-forget --------------------------------------------------------------
  {
    const got = [];
    assert(L.send((p, b) => { got.push([p, b]); return Promise.resolve(null); }, { type: "run_finished" }) === undefined, "nothing to wait on");
    assert(got.length === 1 && got[0][0] === "/api/autoapply/stoplog" && got[0][1].events[0].type === "run_finished", JSON.stringify(got));
    L.send(() => { throw new Error("engine gone"); }, { type: "x" });            // a throw is dropped
    L.send(() => Promise.reject(new Error("offline")), { type: "x" });           // a rejection is dropped
    L.sendWith(() => { throw new Error("never called"); }, () => { throw new Error("build failed"); });
    L.send(() => { throw new Error("not called for nothing"); }, null);
    await new Promise((r) => setTimeout(r, 20));                               // no unhandled rejection kills the process
  }

  // ---- 3. the agent's stop events carry the run's id ---------------------------------------------
  {
    // (2026-12-10) a button that does not move the page: Next is pressed once per page now (test_agent_person_steps.js)
    const form = "Apply\n[7]<input label=\"Why us?\" value=\"\" required>\n[9]<button>Add another</button>";
    const { agent, posts } = setup(form, () => ok([{ op: "click", index: 9 }], { cost: 0.08, evaluation: "Next does not move on" }), {
      runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: ["Why us?"], cost: 0 }), version: "0.9.1",
    });
    const r = await agent.run(31, Object.assign({}, FINISH, { startCost: 0, runId: "runABC123456" }));
    assert(r.reason === "cost-cap", JSON.stringify(r));
    const e = events(posts);
    assert(e.length === 1 && e[0].type === "cost_cap" && e[0].run_id === "runABC123456", JSON.stringify(e));
  }
  {
    // no run id given (an agent run of its own): no run_id key at all, as before
    // (2026-12-10) a button that does not move the page: Next is pressed once per page now (test_agent_person_steps.js)
    const form = "Apply\n[7]<input label=\"Why us?\" value=\"\" required>\n[9]<button>Add another</button>";
    const { agent, posts } = setup(form, () => ok([{ op: "click", index: 9 }], { cost: 0.08 }), {
      runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: ["Why us?"], cost: 0 }),
    });
    await agent.run(32, Object.assign({}, FINISH, { startCost: 0 }));
    assert(events(posts).length === 1 && !("run_id" in events(posts)[0]), JSON.stringify(events(posts)));
  }

  // ---- 4b. a stop log that throws or rejects never breaks the run --------------------------------
  for (const bad of ["throw", "reject"]) {
    // (2026-12-10) a button that does not move the page: Next is pressed once per page now (test_agent_person_steps.js)
    const form = "Apply\n[7]<input label=\"Why us?\" value=\"\" required>\n[9]<button>Add another</button>";
    let tried = 0;
    // the stop log fails; everything else answers as the scaffold does
    const { agent } = setup(form, () => ok([{ op: "click", index: 9 }], { cost: 0.08 }), {
      runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: ["Why us?"], cost: 0 }),
      postApp: async (p, b) => {
        if (p === "/api/autoapply/stoplog") { tried++; if (bad === "throw") throw new Error("engine gone"); return Promise.reject(new Error("offline")); }
        if (p === "/api/autoapply/agent/step") return ok([{ op: "click", index: 9 }], { cost: 0.08 });
        if (p === "/api/autoapply/agent/ask" && b && b.known_only) return { ok: true, answers: {} };
        if (p === "/api/autoapply/agent/critic") return { ok: true, issues: [] };
        return { ok: true };
      },
    });
    const r = await agent.run(33, Object.assign({}, FINISH, { startCost: 0, runId: "runFAIL12345" }));
    assert(tried >= 1 && r.reason === "cost-cap", bad + ": the run ends as before: " + JSON.stringify(r));
  }

  // ---- 4c. main.js: the run log is never waited on, and every event carries the run's id -----------
  {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "shell-electron", "main.js"), "utf8");
    assert(!/await\s+(runlog\.|logRunEnd|_runs\.)/.test(src), "never awaited");
    assert(/runlog\.sendWith\(postApp, \(\) => runlog\.popupStop\(/.test(src), "the pop-up stop is logged");
    assert(/\.finally\(\(\) => \{ _fillBusy--; \}\)\.then\(ended\)/.test(src), "assist:finish logs the run's end after it");
    assert((src.match(/decided\("(sent|skipped|refused)"/g) || []).length >= 4, "every finish decision is logged");
    assert(/runId: run\.id/.test(src) && (src.match(/run_id: run\.id/g) || []).length >= 2, "the run's id goes to the agent and the fast fill's stops");
    assert(/_runs\.begin\(opts && opts\.recordId\)/.test(src) && /_runs\.part\(recordId\)/.test(src), "a press begins a run, a page after Next is its next part");
  }
  console.log("ok");
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
