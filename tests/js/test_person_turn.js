// The person's turn on the page (2026-12-03, Mass General Brigham on Workday). Kofi pressed Back from
// Review to put My Experience right; the page watch filled the page again and the finishing agent
// pressed Save and Continue while he typed. Then, after his own Submit, the Orb was still typing on
// "Application Submitted", and the Review step's check took too long. Under node with a fake pane
// and a fake brain; run by tests/test_person_turn.py.
//   1. finish.js watchSkip: the page watch fills a page by itself only when the run moves FORWARD
//      onto a page it has not been on; never after Back, never a page it was on, never once the run
//      reached Review (until the person's own Autofill);
//   2. the agent never presses Save and Continue while the person is working on the page: it waits
//      for them to stop, and still busy, the page is theirs (handed back, their open list left open);
//   3. a read-only Review step: no model step and no check of its own, ready at once;
//   4. a run stopped because its page is gone ends without a word of its own ("page-gone").
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-person-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_RETRY_MS = "20";
process.env.SJ_PERSON_WAIT_MS = "1500";
process.env.SJ_PERSON_POLL_MS = "100";
process.env.SJ_HUMAN_POLL_MS = "40";
const ROOT = path.join(__dirname, "..", "..");
const { createAgent } = require(path.join(ROOT, "shell-electron", "agent.js"));
const finishRules = require(path.join(ROOT, "shell-electron", "finish.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

// Amazon's long question (the view cuts a label at 80 characters; the walk keeps it whole)
const GOVT = "Are you currently or, in the past three years, have you been a direct employee of any government entity, or an employee of a company owned by a government entity?";
const GOVT_NO = "I was NEVER a government employee OR I left government employment more than three years ago";
const URL0 = "https://massgeneralbrigham.wd1.myworkdayjobs.com/en-US/MGBExternal/job/R1/apply/applyManually";

function fakePane(P) {
  const view = () => (P.avature && !P.attached
    ? ["SELECT YOUR RESUME", "Already registered? Login (Username/Password)", '[3]<input label="Username" value="">', '[4]<input type=password label="Password" value="">',
       "[5]<button>Login</button>", "First time here?", "[6]<button>Without Resume</button>", "[7]<button>My Computer</button>"]
    : P.job
    ? ["Business Analysis Manager - SBB Deposits Strategy", "McLean, VA", "Basic Qualifications", "[9]<a>Apply</a>"]
    : P.review
    ? ["Review", "Step 5 of 5", "My Experience", "Viva Technologies Ghana", "[9]<button>Submit</button>"]
    : ["My Experience", "Step 3 of 5",
       '[3]<input label="Job Title" value="Product and Operations Analyst" required>',
       '[4]<input label="Company" value="Viva Technologies Ghana" required>']
      .concat(P.govt ? [`[43]<radio label="${GOVT.slice(0, 80)}" option="${GOVT_NO.slice(0, 40)}" checked=false>`] : [])
      .concat(["[9]<button>Save and Continue</button>"])).join("\n");
  const wc = {
    getURL: () => P.url || URL0, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
    reload: () => { if (P.human > 0) P.navDuringCheck = (P.navDuringCheck || 0) + 1; },
    navigationHistory: { canGoBack: () => true, goBack: () => { if (P.human > 0) P.navDuringCheck = (P.navDuringCheck || 0) + 1; }, getActiveIndex: () => 0, getEntryAtIndex: () => ({ url: URL0 }) },
    executeJavaScript: async (expr) => {
      // (Capital One) Cloudflare's human check after Apply: it shows for P.human looks
      if (expr.includes("guestPath")) return P.avature && !P.attached ? { upload: true, button: "My Computer", files: 1, offers: true, login: true, fields: 0, choice: true, held: !!P.held } : null;
      if (expr.includes("sj-human")) { if (P.human > 0) { P.human--; return { captcha: true, x: 40, y: 300, words: true }; } return { captcha: false }; }
      if (expr.includes("reviewReadOnly")) return P.review ? { review: true, boxes: 0, button: "Submit", name: "Review" } : P.job ? { review: false, boxes: 0, button: "", name: "", job_page: true } : { review: false, boxes: 2 };
      if (expr.includes("closeLists")) { P.closed++; return 0; }
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("__tailorQuiet.at")) return "5000|complete";
      if (expr.includes("pageSignature")) return { labels: ["my experience"] };
      if (expr.includes("termsItems")) return [];
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("resumeInputOpen") || expr.includes("hasResumeUpload")) return false;
      if (expr.includes("pageShape")) return { fields: 2, buttons: 1, skeleton: false, words: 80 };
      if (expr.includes("TailorAgent.view(")) {
        // (Capital One) the page navigates while a step reads it: Electron's own rejection
        if (P.navThrow && ++P.views === P.navThrow) throw new Error("Script failed to execute, this normally means an error was thrown. Check the renderer console for the error.");
        return { text: "URL: " + URL0 + "\n" + view() };
      }
      if (expr.includes("TailorAutofill.leftover()")) return [];
      if (expr.includes("personChose")) return false;
      if (expr.includes("pageCheck")) return { required_empty: [], errors: [] };
      if (expr.includes("innerText || el.value")) return /element\(9\)/.test(expr) ? (P.review ? "Submit" : P.job ? "Apply" : "Save and Continue") : "";
      if (expr.includes("TailorAgent.act(")) {
        const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
        P.acts.push(a);
        if (P.human > 0) P.actedDuringCheck = (P.actedDuringCheck || 0) + 1;
        if (a.index === 9) { P.saves++; return { ok: true }; }
        return { ok: true };
      }
      return true;
    },
  };
  return { webContents: wc };
}

function setup(brain, P0, depsMore) {
  const P = Object.assign({ acts: [], saves: 0, closed: 0, review: false }, P0 || {});
  const pane = fakePane(P);
  const posts = [], progress = [];
  const deps = Object.assign({
    noPolling: true,
    getPane: () => pane, openInPane: () => {}, waitPaneLoad: async () => {},
    autofillCore: () => "", agentViewSource: () => "",
    runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: [] }),
    sendProgress: (info) => progress.push(JSON.parse(JSON.stringify(info))),
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: false }),
    isNewPage: () => false, attachResume: async () => false,
    fieldMemory: () => P.mem || { walked: new Set(), tries: new Map(), notes: new Map() },
    getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : { hosts: ["massgeneralbrigham.wd1.myworkdayjobs.com"] }),
    postApp: async (p, b) => {
      posts.push([p, JSON.parse(JSON.stringify(b || {}))]);
      if (p === "/api/autoapply/agent/step") return brain(P, b, posts);
      if (p === "/api/autoapply/agent/ask") return { ok: false, answers: {}, origins: {}, select: {}, open: [] };
      if (p === "/api/autoapply/agent/critic") { P.critics = (P.critics || 0) + 1; return { ok: true, issues: [] }; }
      return { ok: true };
    },
  }, depsMore || {});
  const agent = createAgent(deps);
  return { agent, posts, progress, P };
}
const ok = (actions, extra) => Object.assign({ ok: true, summary: "Working on the page", actions, done: null, cost: 0.01 }, extra || {});
const READY = ok([], { done: { outcome: "ready_to_submit" } });
const runFinish = (s) => s.agent.run(41, { url: URL0, company: "Mass General Brigham", lane: "assisted", autonomous: false, finish: true,
                                          finishWhy: "Some required fields are still empty", resume: { entry: null, state: null, samePage: true } });
const steps = (s) => s.posts.filter(([p]) => p === "/api/autoapply/agent/step");

(async () => {
  // ---- 1. the page watch: forward onto a new page only ---------------------------------------------
  {
    const sig = (step, name) => ({ step, page_name: name, labels: [name] });
    const st = { visited: new Set([finishRules.watchPageKey(sig(3, "My Experience"))]), maxStep: 3 };
    assert(finishRules.watchSkip(st, sig(4, "Voluntary Disclosures"), false) === "", "forward onto step 4: filled");
    assert(finishRules.watchSkip(st, sig(5, "Review"), false) === "", "forward onto Review: filled (read only, ready at once)");
    assert(finishRules.watchSkip(st, sig(3, "My Experience"), false) === "back", "Back to step 3: the person's correction, never filled");
    assert(finishRules.watchSkip(st, sig(4, "Voluntary Disclosures"), false) === "back", "forward again to a step below the furthest: not filled");
    assert(finishRules.watchSkip(st, sig(5, "Review"), false) === "visited", "Review again: a page the run was on");
    const st2 = { visited: new Set(), maxStep: 0 };
    assert(finishRules.watchSkip(st2, { labels: ["Email", "Phone"] }, false) === "", "a form without steps: a new page is filled");
    assert(finishRules.watchSkip(st2, { labels: ["Phone", "Email"] }, false) === "visited", "the same questions again: the person's");
    assert(finishRules.watchSkip(st2, { labels: ["Cover letter"] }, true) === "ready", "after Review the run is over until Autofill");
  }

  // ---- 2. no Save and Continue while the person is working on the page ------------------------------
  {
    // they keep typing: it waits, then hands the page back, their open list left alone
    let asked = 0;
    const s = setup(() => ok([{ op: "click", index: 9 }]), {}, { personActive: async () => { asked++; return { active: true, why: "typing" }; } });
    const t0 = Date.now();
    const r = await runFinish(s);
    assert(s.P.saves === 0, "Save and Continue never pressed while the person typed (" + s.P.saves + ")");
    assert(r && r.reason === "needs-you" && r.handed, "the page is theirs " + JSON.stringify(r));
    assert(asked >= 3 && Date.now() - t0 >= 1400, "it waited for them first (" + asked + " looks)");
    assert(s.progress.some((x) => x.state === "handover" && /working on this page.*Save and Continue/.test(x.message)), "it says so " + JSON.stringify(s.progress.map((x) => x.message)));
    assert(s.P.closed === 0, "the person's open list was left open");
  }
  {
    // they stop a moment later: it presses on then
    let n = 0;
    const s = setup((P) => (P.saves ? READY : ok([{ op: "click", index: 9 }])), {}, { personActive: async () => ({ active: n++ < 3, why: "in-box" }) });
    await runFinish(s);
    assert(s.P.saves === 1, "pressed once they had stopped (" + s.P.saves + ")");
  }
  {
    // nobody at the page: pressed at once
    const s = setup((P) => (P.saves ? READY : ok([{ op: "click", index: 9 }])), {}, { personActive: async () => ({ active: false, why: "" }) });
    await runFinish(s);
    assert(s.P.saves === 1, "pressed (" + s.P.saves + ")");
  }

  // ---- 3. a read-only Review step: ready at once, no model step, no check of its own ------------------
  {
    const s = setup(() => { throw new Error("no model step on a read-only review page"); }, { review: true });
    const t0 = Date.now();
    const r = await runFinish(s);
    const took = Date.now() - t0;
    assert(steps(s).length === 0, "no model step " + steps(s).length);
    assert(!s.P.critics, "no check of its own");
    assert(r && r.ready, "ready to submit " + JSON.stringify(r));
    assert(took < 2000, "within 2 s (" + took + "ms)");
    assert(s.P.saves === 0, "Submit never pressed");
  }

  // ---- 3a. a JOB page (Capital One) is no review step: the agent runs and presses its Apply ---------
  {
    let n = 0;
    const s = setup((P) => (P.saves ? READY : (n++, ok([{ op: "click", index: 9 }]))), { job: true });
    await runFinish(s);
    assert(steps(s).length >= 1, "the agent ran on the job page");
    assert(s.P.saves >= 1, "and pressed its Apply (" + s.P.saves + ")");
  }

  // ---- 3b. a question the walk handed over is never answered by the agent, its radios included ------
  {
    const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
    const mem = { walked: new Set(), tries: new Map([[guided.fieldKey({ label: GOVT, type: "radio" }), 2]]),
                  notes: new Map([[guided.fieldKey({ label: GOVT, type: "radio" }), { why: "I couldn't tell which one is yours", why_code: "choice", suggest: "" }]]) };
    let n = 0;
    const s = setup(() => (n++ < 2 ? ok([{ op: "click", index: 43, source: "resume", class: "factual" }]) : READY), { govt: true, mem });
    await runFinish(s);
    assert(!s.P.acts.some((a) => a.index === 43), "the handed question's radio was never clicked " + JSON.stringify(s.P.acts));
    const obs = steps(s).map(([, b]) => b).flatMap((b) => b.observations || []);
    assert(obs.some((o) => /is left for the person/.test(o)), "the brain was told it is the person's");
  }

  // ---- 3c. a page that changes under a step: read again and carry on, never an error line ------------
  {
    const s = setup((P) => (P.saves ? READY : ok([{ op: "click", index: 9 }])), { navThrow: 2, views: 0 });
    const r = await runFinish(s);
    const said = s.progress.map((x) => String(x.message || "")).join(" | ");
    assert(!/Script failed|Something went wrong|renderer console/i.test(said), "no raw error on the bubble: " + said);
    assert(!(r && r.reason === "error"), "the run did not stop on it " + JSON.stringify(r));
    assert(s.P.views >= 3 && steps(s).length >= 1, "it read the page again and carried on (" + s.P.views + " reads)");
  }

  // ---- 3e. Avature's sign-in page with a first-time way in (Intuit): taken once, read back, no loop ------
  const avRun = (s) => s.agent.run(41, { url: URL0, company: "Intuit", lane: "assisted", autonomous: false, finish: true, resumePath: "/tmp/Kofi Gilbert Resume.pdf",
                                          finishWhy: "Some required fields are still empty", resume: { entry: null, state: null, samePage: true } });
  {
    // My Computer's chooser took the resume and the site moved on (its parse, then Register)
    let presses = 0;
    const hold = {};
    const s = setup(() => READY, { avature: true }, { attachViaChooser: async () => { presses++; hold.P.attached = true; hold.P.url = URL0.replace(/apply\/applyManually$/, "Register"); return true; },
                                                     attachResume: async () => { throw new Error("not the hidden box first"); } });
    hold.P = s.P;
    const r = await avRun(s);
    const said = s.progress.map((x) => String(x.message || ""));
    assert(!said.some((l) => /can't sign in for you/i.test(l)), "never 'I can't sign in for you' " + JSON.stringify(said));
    assert(presses === 1, "My Computer pressed once (" + presses + ")");
    assert(said.some((l) => /first-time way|Attached your resume/.test(l)), "and it says so " + JSON.stringify(said));
    assert(!(r && r.reason === "sign-in"), "not stopped at the sign-in " + JSON.stringify(r));
  }
  {
    // (live) the press "worked" but nothing moved and no file box holds a file: never claimed, never
    // tried again, handed over once
    let presses = 0, attaches = 0;
    const s = setup(() => READY, { avature: true }, { attachViaChooser: async () => { presses++; return true; }, attachResume: async () => { attaches++; return true; } });
    const t0 = Date.now();
    const r = await avRun(s);
    const said = s.progress.map((x) => String(x.message || ""));
    assert(presses === 1 && attaches === 1, "one try each way, never a loop (" + presses + "/" + attaches + ")");
    assert(!said.some((l) => /Attached your resume|first-time way/.test(l)), "nothing claimed " + JSON.stringify(said));
    assert(said.some((l) => /First time here: press My Computer and choose your resume/.test(l)) || (r && r.reason === "needs-you"), "handed over once " + JSON.stringify(said) + " " + JSON.stringify(r));
    assert(Date.now() - t0 < 60000, "and quickly");
  }

  // ---- 3d. a human check (Cloudflare's Turnstile on Workday): nothing touched, one line, then on ------
  {
    const s = setup((P) => (P.saves ? READY : ok([{ op: "click", index: 9 }])), { job: true, human: 6 });
    const r = await runFinish(s);
    const lines = s.progress.map((x) => String(x.message || ""));
    assert(lines.some((l) => l === "Workday wants to check you're human. Tick the box, then I'll carry on."), "one plain line naming it " + JSON.stringify(lines));
    assert(!s.P.actedDuringCheck, "nothing pressed while it showed");
    assert(!s.P.navDuringCheck, "never went back or reloaded while it showed (" + s.P.navDuringCheck + ")");
    assert(s.P.human === 0 && s.P.saves >= 1, "once it went, the run carried on and pressed Apply " + JSON.stringify({ human: s.P.human, saves: s.P.saves, acts: s.P.acts, msgs: s.progress.map((x) => x.state + ":" + x.message) }));
    assert(!(r && r.reason === "captcha"), "not parked: it waited " + JSON.stringify(r));
  }

  // ---- 4. the page is gone: the run ends without a word of its own -----------------------------------
  {
    let sp = null;
    sp = setup((P) => { sp.agent.stop("page-gone"); return ok([{ op: "type", index: 3, text: "Product and Operations Analyst" }]); }, {});
    const r = await runFinish(sp);
    assert(r && r.reason === "page-gone", "ended as page-gone " + JSON.stringify(r));
    assert(!sp.progress.some((x) => x.state === "stopped"), "no Stopped line " + JSON.stringify(sp.progress.map((x) => x.state + ":" + x.message)));
    assert(sp.P.saves === 0, "nothing pressed after");
  }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; })
  .finally(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* temp */ } process.exit(process.exitCode || 0); });
