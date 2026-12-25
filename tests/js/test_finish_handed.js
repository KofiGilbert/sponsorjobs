// The finish after Autofill and the fields the walk handed to the person (2026-12-02, U.S. Bank's
// Workday "My Information": the walk handed "How Did You Hear About Us?" over after its two tries;
// the finishing agent then typed into it, opened it, picked in it and pressed Save and Continue
// three times for 24 steps, and ended on its own ask with "Skip this job"). Under node with a fake
// pane and a fake brain; run by tests/test_finish_handed.py.
//   1. finish.js: a page whose only empty field is a handed one sends no agent at all, and more
//      pages are no reason while one is empty;
//   2. a finish run on a page with a handed field: no action of any kind reaches that field, no
//      Next / Save and Continue is pressed, the run hands back ("needs-you", handed) at once, and
//      never asks with "Skip this job";
//   3. one try cap per field across the walk and the agent: the walk's one failed try plus the
//      agent's one = two, then the field is the person's (and its note is kept for later walks);
//   4. no Next while a required field the agent could fill is still empty; a filled box is never
//      typed into again.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-finish-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_RETRY_MS = "20";
const ROOT = path.join(__dirname, "..", "..");
const { createAgent, fieldQuestion } = require(path.join(ROOT, "shell-electron", "agent.js"));
const finishRules = require(path.join(ROOT, "shell-electron", "finish.js"));
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

const HEAR_Q = "How Did You Hear About Us?";
const URL0 = "https://usbank.wd1.myworkdayjobs.com/en-US/US_Bank_Careers/job/R1/apply/applyManually";
const OPTS = ["Associations", "Event/Conference", "Job Boards", "Social Media", "University", "Website"];

function fakePane(P) {
  const view = () => ["My Information", "Step 1 of 6",
    '[3]<input label="First Name" value="Avery" required>',
    `[4]<input label="City" value="${P.city || ""}" required>`,
    `[5]<combobox label="${HEAR_Q}" value="${P.picked ? "(filled)" : ""}" required>`,
    `[6]<radio label="Have you previously worked for U.S. Bank?" option="Yes" checked=${(P.radio || "No") === "Yes"}>`,
    `[7]<radio label="Have you previously worked for U.S. Bank?" option="No" checked=${(P.radio || "No") === "No"}>`,
    "[9]<button>Save and Continue</button>"].join("\n");
  const wc = {
    getURL: () => URL0, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
    reload: () => { P.reloads++; },
    navigationHistory: { canGoBack: () => false, goBack: () => {}, getActiveIndex: () => 0, getEntryAtIndex: () => ({ url: URL0 }) },
    executeJavaScript: async (expr) => {
      // the fields the walk handed to the person that the page still shows empty (its needs marks)
      if (expr.includes("TailorAutofill.handedOpen")) return P.handedOnPage && !P.picked ? [{ ref: "r5", label: HEAR_Q }] : [];
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("__tailorQuiet.at")) return "5000|complete";
      if (expr.includes("pageSignature")) return { labels: ["my information"] };
      if (expr.includes("termsItems")) return [];
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("resumeInputOpen") || expr.includes("hasResumeUpload")) return false;
      if (expr.includes("pageShape")) return { fields: 4, buttons: 1, skeleton: false, words: 80 };
      if (expr.includes("TailorAgent.view(")) return { text: "URL: " + URL0 + "\n" + view() };
      if (expr.includes("TailorAutofill.leftover()")) return [].concat(P.picked ? [] : [HEAR_Q], P.city ? [] : ["City"]);
      if (expr.includes("selectOptions(")) return null;
      if (expr.includes("comboOptions(") || expr.includes("agentOptions(")) return { options: OPTS, partial: false };
      if (expr.includes("chosenIs(")) return !!P.picked;
      if (expr.includes("popupOpen(")) return false;
      if (expr.includes("personChose")) return !!P.personChose;
      if (expr.includes("markPersons(")) { P.marked = (P.marked || []).concat([expr]); return P.markPersons || []; }
      // (?checkMisses: Primerica's select button, which the page check did not list)
      if (expr.includes("pageCheck")) return { required_empty: [].concat(P.city ? [] : ["City"], P.picked || P.checkMisses ? [] : [HEAR_Q]), errors: [] };
      if (expr.includes("innerText || el.value")) return /element\(9\)/.test(expr) ? "Save and Continue" : "";
      if (expr.includes("TailorAgent.act(")) {
        const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
        P.acts.push(a);
        if (a.index === 5 && a.op === "select") return { ok: false, note: "the pick did not take" };
        if (a.index === 4 && a.op === "type") { P.city = a.text; return { ok: true }; }
        if (a.index === 9) { P.saves++; return { ok: true }; }
        if (a.index === 6 && a.op === "click") { P.radio = "Yes"; return { ok: true }; }
        if (a.index === 7 && a.op === "click") { P.radio = "No"; return { ok: true }; }
        return { ok: true };
      }
      return true;
    },
  };
  return { webContents: wc };
}

function setup(brain, mem, P0) {
  const P = Object.assign({ acts: [], reloads: 0, saves: 0, fills: 0, picked: "", city: "" }, P0 || {});
  const pane = fakePane(P);
  const posts = [], progress = [];
  const deps = {
    noPolling: true,
    getPane: () => pane, openInPane: () => {}, waitPaneLoad: async () => {},
    autofillCore: () => "", agentViewSource: () => "",
    runAutoApplyOnPane: async () => { P.fills++; return { ok: true, filled: 0, left: [] }; },
    sendProgress: (info) => progress.push(JSON.parse(JSON.stringify(info))),
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: false }),
    isNewPage: () => false, attachResume: async () => false,
    fieldMemory: (rid, u) => mem,
    getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : { hosts: ["usbank.wd1.myworkdayjobs.com"] }),
    postApp: async (p, b) => {
      posts.push([p, JSON.parse(JSON.stringify(b || {}))]);
      if (p === "/api/autoapply/agent/step") return brain(P, b, posts);
      if (p === "/api/autoapply/agent/ask") {
        if (b.known_only) return { ok: false, answers: {}, origins: {}, select: {}, open: (b.questions || []).map((q) => q.question) };
        return { ok: true, id: b.id, answers: {} };
      }
      if (p === "/api/autoapply/agent/critic") return { ok: true, issues: [] };
      return { ok: true };
    },
  };
  return { agent: createAgent(deps), posts, progress, P };
}
const ok = (actions, extra) => Object.assign({ ok: true, summary: "Working on the page", actions, done: null, cost: 0.01 }, extra || {});
const READY = ok([], { done: { outcome: "ready_to_submit" } });
const runFinish = (s) => s.agent.run(31, { url: URL0, company: "U.S. Bank", lane: "assisted", autonomous: false, finish: true,
                                          finishWhy: "Some required fields are still empty", resume: { entry: null, state: null, samePage: true } });
const freshMem = () => ({ walked: new Set(), tries: new Map(), notes: new Map() });
const KEY = guided.fieldKey({ label: HEAR_Q, type: "select" });
const NOTE = { why: "I couldn't work this list", why_code: "list", suggest: "Job Boards" };

(async () => {
  // ---- 1. finish.js ----------------------------------------------------------------------------
  {
    let d = finishRules.needsFinish({ ok: true, filled: 4, left: [HEAR_Q + "*"], handed: [HEAR_Q], next_page: true }, { invalid: 0 });
    assert(!d.go && d.why === "handed", "only the handed field left: no agent " + JSON.stringify(d));
    d = finishRules.needsFinish({ ok: true, filled: 4, left: [HEAR_Q, "City"], handed: [HEAR_Q] }, { invalid: 0 });
    assert(d.go && d.why === "empty", "another empty field: the agent goes " + JSON.stringify(d));
    d = finishRules.needsFinish({ ok: true, filled: 4, left: [], handed: [HEAR_Q], next_page: true }, { invalid: 0 });
    assert(!d.go, "more pages are no reason while a handed field is the person's " + JSON.stringify(d));
    d = finishRules.needsFinish({ ok: true, filled: 4, left: [], next_page: true }, { invalid: 0 });
    assert(d.go && d.why === "pages", "unchanged without a handed field");
    assert(fieldQuestion('[5]<combobox label="Q1" value="">', { op: "click", index: 5 }) === "Q1", "a click on a field names it");
    assert(fieldQuestion("[9]<button>Save and Continue</button>", { op: "click", index: 9 }) === "", "a button is no field");
  }

  // ---- 2. a finish run on a page with a handed field: hands back at once, touches nothing ---------
  {
    const mem = freshMem();
    mem.tries.set(KEY, 2); mem.notes.set(KEY, NOTE);
    // the brain goes for the list every way it can, then presses Save and Continue
    const plan = [
      [{ op: "type", index: 5, text: "Job Boards" }],
      [{ op: "click", index: 5 }],
      [{ op: "list_options", index: 5 }],
      [{ op: "select", index: 5, option: "Job Boards" }],
      [{ op: "click", index: 9 }],
    ];
    let n = 0;
    const s = setup(() => (n < plan.length ? ok(plan[n++]) : READY), mem, { city: "Austin" });
    const r = await runFinish(s);
    const onField = s.P.acts.filter((a) => a.index === 5);
    assert(!onField.length, "no action reached the handed field " + JSON.stringify(onField));
    assert(s.P.saves === 0, "Save and Continue was never pressed (" + s.P.saves + ")");
    assert(s.P.reloads === 0, "never reloaded");
    assert(r && r.reason === "needs-you" && r.handed, "handed back " + JSON.stringify(r));
    assert(!s.progress.some((x) => x.state === "guide"), "never its own ask (no Skip this job)");
    assert(s.progress.some((x) => x.state === "handover" && x.finish), "the hand-back line " + JSON.stringify(s.progress.map((x) => x.state)));
    const steps = s.posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);
    // (2026-12-14, C.H. Robinson) the only empty required field is the person's: handed back before
    // any model step, named, and marked on the page for the needs line
    assert(steps.length === 0, "handed back before any model step: " + steps.length + " steps");
    assert(Array.isArray(r.fields) && r.fields[0] === HEAR_Q, "the hand-back names the field " + JSON.stringify(r));
    assert((s.P.marked || []).some((e) => e.includes(JSON.stringify([HEAR_Q]))), "the field is marked on the page as the person's");
    assert(s.progress.some((x) => x.state === "handover" && Array.isArray(x.fields) && x.fields[0] === HEAR_Q), "the hand-back line carries it");
  }

  // ---- 3. the cap is shared: the walk's one failed try + the agent's one = the person's ------------
  {
    const mem = freshMem();
    mem.tries.set(KEY, 1);                                  // the walk tried once; its second way was out of time
    let n = 0;
    const s = setup(() => (n++ < 6 ? ok([{ op: "select", index: 5, option: n % 2 ? "Job Boards" : "LinkedIn" }]) : READY), mem, { city: "Austin" });
    const r = await runFinish(s);
    const picks = s.P.acts.filter((a) => a.index === 5);
    assert(picks.length === 1, "one more pick only (two in all with the walk's) " + JSON.stringify(picks));
    assert(mem.tries.get(KEY) === 2, "the shared count " + JSON.stringify([...mem.tries]));
    assert(mem.notes.get(KEY) && mem.notes.get(KEY).why_code === "list" && !mem.notes.get(KEY).suggest, "its note (the list would not work, no guess) is kept for later walks " + JSON.stringify([...mem.notes]));
    assert(r && r.reason === "needs-you", "then handed back " + JSON.stringify(r));
    assert(s.P.saves === 0, "and no Save pressed");
  }

  // ---- 4. no Next while a field the agent can fill is empty; a filled box is never retyped ---------
  {
    const mem = freshMem();
    mem.tries.set(KEY, 2); mem.notes.set(KEY, NOTE);
    const plan = [
      [{ op: "click", index: 9 }],                          // City still empty: held
      [{ op: "type", index: 3, text: "Avery" }],            // First Name already holds "Avery": held
      [{ op: "type", index: 4, text: "Austin" }],           // City: fine
      [{ op: "click", index: 9 }],                          // only the handed field left: hands back
    ];
    let n = 0;
    const s = setup(() => (n < plan.length ? ok(plan[n++]) : READY), mem);
    const r = await runFinish(s);
    assert(s.P.saves === 0, "Save and Continue never pressed (" + s.P.saves + ")");
    assert(!s.P.acts.some((a) => a.index === 3), "the filled First Name was not typed into again");
    assert(s.P.city === "Austin", "City was filled");
    const steps = s.posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);
    assert(steps.some((b) => (b.observations || []).some((o) => /required fields still empty: City/.test(o))), "the brain heard City is empty");
    assert(steps.some((b) => (b.observations || []).some((o) => /already holds an answer/.test(o))), "and that First Name is filled");
    assert(r && r.reason === "needs-you" && r.handed, "handed back at the second Save " + JSON.stringify(r));
  }
  // ---- 5. an answered question's radio is never pressed again ------------------------------------
  {
    const s = setup((P) => {
      if (!P.radioTried) { P.radioTried = true; return ok([{ op: "click", index: 7 }]); }
      return READY;
    }, freshMem(), { city: "Austin", picked: "x" });
    await s.agent.run(32, { url: URL0, company: "U.S. Bank", lane: "assisted", autonomous: false, finish: true, resume: { entry: null, state: null, samePage: true } });
    assert(!s.P.acts.some((a) => a.index === 7), "the answered radio was not pressed " + JSON.stringify(s.P.acts));
    const steps = s.posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);
    assert(steps.some((b) => (b.observations || []).some((o) => /already answered.*never press its choices again/.test(o))), "the brain heard why");
  }
  // ---- 6. the app's own wrong radio may be corrected (once); the person's never ----------------------
  {
    const RQ = "have you previously worked for u.s. bank?|radio";
    // the walk left "Yes" (its own value, recorded); the brain corrects it to No, then tries again
    const mem = freshMem(); mem.values = new Map([[RQ, "yes"]]);
    let n = 0;
    const s = setup((P) => (n++ < 2 ? ok([{ op: "click", index: n === 1 ? 7 : 6 }]) : READY), mem, { city: "Austin", picked: "x", radio: "Yes" });
    await s.agent.run(33, { url: URL0, company: "U.S. Bank", lane: "assisted", autonomous: false, finish: true, resume: { entry: null, state: null, samePage: true } });
    const clicks = s.P.acts.filter((a) => a.index === 6 || a.index === 7).map((a) => a.index);
    assert(JSON.stringify(clicks) === "[7]", "the app's own Yes corrected to No once, then left alone " + JSON.stringify(clicks));
    assert(s.P.radio === "No", "No now");
    // the person's own Yes (no value the app set): never changed
    const s2 = setup((P) => (P.tried ? READY : (P.tried = true, ok([{ op: "click", index: 7 }]))), freshMem(), { city: "Austin", picked: "x", radio: "Yes" });
    await s2.agent.run(34, { url: URL0, company: "U.S. Bank", lane: "assisted", autonomous: false, finish: true, resume: { entry: null, state: null, samePage: true } });
    assert(!s2.P.acts.some((a) => a.index === 7), "the person's answer stands " + JSON.stringify(s2.P.acts));
    // a draft's Yes (nobody chose it on this page), and the brain's No grounded in the profile:
    // (2026-12-07, the owner: the finish must not change answers it did not give) left as it is
    const s3 = setup((P) => (P.tried ? READY : (P.tried = true, ok([{ op: "click", index: 7, source: "profile", evidence: "job1: never at U.S. Bank", class: "factual" }]))),
                     freshMem(), { city: "Austin", picked: "x", radio: "Yes" });
    await s3.agent.run(35, { url: URL0, company: "U.S. Bank", lane: "assisted", autonomous: false, finish: true, resume: { entry: null, state: null, samePage: true } });
    assert(!s3.P.acts.some((a) => a.index === 7) && s3.P.radio === "Yes", "an answer the app did not give is never overwritten " + JSON.stringify(s3.P.acts));
    // the same, but the person clicked Yes themselves on this page: theirs
    const s4 = setup((P) => (P.tried ? READY : (P.tried = true, ok([{ op: "click", index: 7, source: "profile", evidence: "job1", class: "factual" }]))),
                     freshMem(), { city: "Austin", picked: "x", radio: "Yes", personChose: true });
    await s4.agent.run(36, { url: URL0, company: "U.S. Bank", lane: "assisted", autonomous: false, finish: true, resume: { entry: null, state: null, samePage: true } });
    assert(!s4.P.acts.some((a) => a.index === 7), "the person's own click stands " + JSON.stringify(s4.P.acts));
  }
  // ---- 7. a filled form step starts no finish; the finish never goes back a page -------------------
  {
    let d = finishRules.needsFinish({ ok: false, reason: "no-fields" }, { onForm: true });
    assert(!d.go, "a form step with nothing to fill: no finish " + JSON.stringify(d));
    d = finishRules.needsFinish({ ok: false, reason: "no-fields" }, {});
    assert(d.go && d.why === "job-page", "a page that is no form step: unchanged");
    const s = setup(() => ok([{ op: "back" }]), freshMem(), { city: "Austin", picked: "x" });
    const r = await runFinish(s);
    assert(r && r.reason === "needs-you" && r.handed, "handed back after two tries to go back " + JSON.stringify(r));
    assert(!s.progress.some((x) => /Looping|could not find a question/i.test(String(x.message))), "never the run's own narration");
    const steps = s.posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);
    assert(steps.length <= 3 && steps.some((b) => (b.observations || []).some((o) => /never go back a page/.test(o))), "held, and told why");
  }
  // ---- 8. the page check misses the handed list (Primerica, 2026-12-14): its needs mark still holds
  //         Save and Continue, and the hand-back names the field --------------------------------------
  {
    const mem = freshMem();
    mem.tries.set(KEY, 2); mem.notes.set(KEY, NOTE);
    let n = 0;
    const s = setup(() => (n++ < 1 ? ok([{ op: "click", index: 9 }]) : READY), mem, { city: "Austin", checkMisses: true, handedOnPage: true });
    const r = await runFinish(s);
    assert(s.P.saves === 0, "Save and Continue never pressed while the handed list is empty (" + s.P.saves + ")");
    assert(r && r.reason === "needs-you" && r.handed, "handed back first " + JSON.stringify(r));
    assert(s.progress.some((x) => x.state === "handover" && /How Did You Hear About Us\?/.test(String(x.message || ""))),
           "the hand-back names the field " + JSON.stringify(s.progress.filter((x) => x.state === "handover").map((x) => x.message)));
    // the person picked it: the same press goes ahead
    const s2 = setup(() => (s2.P.saves ? READY : ok([{ op: "click", index: 9 }])), freshMem(), { city: "Austin", checkMisses: true, handedOnPage: true, picked: "x" });
    await runFinish(s2);
    assert(s2.P.saves === 1, "pressed once the field holds an answer (" + s2.P.saves + ")");
  }
  // ---- 9. (2026-12-14, C.H. Robinson on Workday) the brain leaves a required consent question for the
  // person and nothing else is empty: handed back at once (no more model steps that can only end at a
  // held Save and Continue), the field marked on the page and named by its plain name
  {
    let n = 0;
    const s = setup(() => (n++ === 0 ? ok([], { done: { outcome: "blocked", reason: "needs-answers" } }) : ok([{ op: "click", index: 9 }])),
                    freshMem(), { city: "Austin", markPersons: [{ ref: "r5", label: "How did you find the job?" }] });
    const t0 = Date.now();
    const r = await runFinish(s);
    const steps = s.posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);
    assert(r && r.reason === "needs-you" && r.handed, "handed back " + JSON.stringify(r));
    assert(steps.length === 1, "no model step after the question was left for the person: " + steps.length);
    assert(s.P.saves === 0, "Save and Continue never pressed");
    assert(JSON.stringify(r.fields) === JSON.stringify(["How did you find the job?"]), "named by the page's plain name " + JSON.stringify(r.fields));
    const h = s.progress.find((x) => x.state === "handover");
    assert(h && h.message === "Waiting on you for How did you find the job?" && h.fields[0] === "How did you find the job?", "the hand-back line " + JSON.stringify(h));
    assert(Date.now() - t0 < 20000, "promptly: " + (Date.now() - t0) + "ms");
  }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; })
  .finally(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* temp */ } process.exit(process.exitCode || 0); });
