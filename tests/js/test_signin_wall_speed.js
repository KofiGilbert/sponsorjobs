// Autofill stops at a sign-in wall within moments of it showing (2026-12-01, U.S. Bank on
// Workday: 37 s and about 8 model steps), without Electron (tests/test_signin_wall_speed.py runs it).
// The page is a small timed state machine shaped like the real one (checked in a hidden window on
// the real job page): it never falls quiet, Apply opens the "Start Your Application" chooser while
// a frame under it keeps loading, Apply Manually goes to a new page that draws its Create Account
// form 1.5 s later.
//   1. Apply -> chooser -> Apply Manually -> Create Account: the stop comes as the form is drawn,
//      with no model step after the Apply click, and the shell clicks Apply Manually within ~1 s
//      of Apply (it waited out an 8 s cap before);
//   2. a Sign In dialog that opens a beat after the click on a page that never falls quiet: the
//      stop within ~1 s of it opening, one model step in all;
//   3. a dialog that is no sign-in (a question the site asks): the next step reads it at once,
//      not after the 8 s cap.
// Made-up values only.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-wallspeed-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "1500";
process.env.SJ_AGENT_FILL_MS = "1500";
process.env.SJ_AGENT_RETRY_MS = "20";
process.env.SJ_AGENT_GUIDE_MS = "10";
const A = require(path.join(__dirname, "..", "..", "shell-electron", "agent.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

const JOB_URL = "https://acme.wd1.myworkdayjobs.com/Acme_Careers/job/Remote/Data-Lead_R1";
const HEAD = "[Start of page]\n[1]<a>Skip to main content</a>\n[2]<button>Sign In</button>\n[3]<button>Home</button>\n";
const JOB = "Title: Data Lead\n" + HEAD + "Data Lead\n[9]<button role=button>Apply</button>\nA made-up job description.\n[End of page]";
const CHOOSER = "Title: Data Lead\n[Start of page]\n*[1]<button>Close</button>\nStart Your Application\nData Lead\n"
  + "*[2]<button role=button>Autofill with Resume</button>\n*[3]<button role=button>Apply Manually</button>\n"
  + "*[4]<button role=button>Use My Last Application</button>\n[End of page]";
const BLANK = "Title: Data Lead\n" + HEAD + "[4]<button>Back to Job Posting</button>\nData Lead\n[End of page]";
const CREATE = "Title: Create Account\n" + HEAD + "[4]<button>Back to Job Posting</button>\nData Lead\nCreate Account\n"
  + "[10]<input type=text label=\"Email Address\" value=\"\" required>\n[11]<input type=password label=\"Password\" value=\"\" required>\n"
  + "[12]<input type=password label=\"Verify New Password\" value=\"\" required>\n"
  + "[14]<checkbox label=\"I confirm that I have read and acknowledge Acme's privacy notice\" checked=false>\n"
  + "[15]<button role=button>Create Account</button>\nAlready have an account?\n[16]<button>Sign In</button>\n[17]<button>Forgot your password?</button>\n[End of page]";
const SIGNIN_DIALOG = "Title: Sign In\n[Start of page]\n*[1]<button>Close</button>\n*[2]<input type=text label=\"Email Address\" value=\"\" required>\n"
  + "*[3]<input type=password label=\"Password\" value=\"\" required>\n*[4]<button role=button>Sign In</button>\nDon't have an account yet?\n"
  + "*[5]<button>Create Account</button>\n*[6]<button>Forgot your password?</button>\n[End of page]";
const QUESTION = "Title: Data Lead\n[Start of page]\n*[1]<button>Close</button>\nAre you a current employee?\n*[2]<button>Yes</button>\n*[3]<button>No</button>\n[End of page]";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The page: P.state names what is drawn; P.at(ms, fn) changes it later. ``P.dialog`` / ``P.wall``
// are what the page itself shows (PAGE_NOW_JS); the view is P.view(). A frame that keeps loading
// makes isLoading() true while P.loadingUntil is ahead.
function setup(o) {
  const t0 = Date.now();
  const P = { url: JOB_URL, page: JOB, dialog: "", wall: false, loadingUntil: 0, clicks: [], brain: 0, tClick: {}, said: [] };
  const listeners = { "did-start-navigation": new Set(), "did-finish-load": new Set() };
  const nav = (d) => { for (const fn of [...listeners["did-start-navigation"]]) fn(d, P.url, !!d.isSameDocument, d.isMainFrame); };
  const loadDone = () => { for (const fn of [...listeners["did-finish-load"]]) fn(); };
  // a frame of the page starts loading (Electron's did-start-navigation for a subframe)
  P.frameNav = () => nav({ isMainFrame: false, isSameDocument: false });
  P.go = (url, page, loadMs) => {
    P.url = url; P.page = page; P.dialog = ""; P.wall = false;
    nav({ isMainFrame: true, isSameDocument: false });
    P.loadingUntil = Date.now() + loadMs;
    setTimeout(loadDone, loadMs);
  };
  const wc = {
    getURL: () => P.url, isDestroyed: () => false, session: null, reload: () => {}, navigationHistory: { canGoBack: () => false },
    isLoading: () => Date.now() < P.loadingUntil,
    on: (ev, fn) => { if (listeners[ev]) listeners[ev].add(fn); },
    once: (ev, fn) => { if (listeners[ev]) { const w = (...a) => { listeners[ev].delete(w); fn(...a); }; listeners[ev].add(w); } },
    removeListener: (ev, fn) => { if (listeners[ev]) listeners[ev].delete(fn); },
    executeJavaScript: async (expr) => {
      if (expr.includes("sj-now")) return "sj-now|" + (P.wall ? "wall" : "") + "|" + (P.wall ? 1 : 0) + "|" + P.dialog;
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("window.__tailorQuiet ? Date.now()")) return "0|complete|";         // never quiet, like the real page
      if (expr.includes("pageSignature")) return { labels: [], blocker: /type=password/.test(P.page) ? "auth" : "" };
      if (expr.includes("termsItems")) return [];
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("pageShape")) return { fields: 0, buttons: 4, skeleton: false, words: 80 };
      if (expr.includes("TailorAutofill.leftover()")) return null;
      if (expr.includes("readErrors")) return [];
      if (expr.includes("needsList")) return 0;
      if (expr.includes("siteModal")) return null;
      if (expr.includes("TailorAgent.has(")) return false;
      if (expr.includes("!!window.TailorPointer")) return true;
      if (expr.includes("TailorPointer.at(")) { P.said.push("pointer"); return true; }
      if (expr.includes("sj-highlight")) return true;
      if (expr.includes("TailorAgent.view(")) return { text: "URL: " + P.url + "\n" + P.page };
      if (expr.includes("resumeInputOpen")) return false;
      if (expr.includes("TailorAgent.element(")) {
        const i = Number((/TailorAgent\.element\((\d+)\)/.exec(expr) || [])[1]);
        const ln = P.page.split("\n").find((l) => new RegExp("^\\*?\\[" + i + "\\]<").test(l)) || "";
        return /<(button|a)\b/.test(ln) ? A.lineName(ln) : "";
      }
      if (expr.includes("TailorAgent.act(")) {
        const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
        if (a.op === "click") {
          const name = A.lineName(P.page.split("\n").find((l) => new RegExp("^\\*?\\[" + a.index + "\\]<").test(l)) || "");
          P.clicks.push(name);
          P.tClick[name] = Date.now();
          o.onClick(name, P);
        }
        return { ok: true, note: "", changed: true };
      }
      return true;
    },
  };
  const progress = [];
  const pane = { webContents: wc };
  const deps = {
    noPolling: true, getPane: () => pane,
    // main.js's own wait: until the pane is not loading, or its main frame's did-finish-load
    waitPaneLoad: (ms = 25000) => (!wc.isLoading() ? Promise.resolve() : new Promise((res) => {
      const done = () => { clearTimeout(t); wc.removeListener("did-finish-load", done); res(); };
      const t = setTimeout(done, ms);
      wc.once("did-finish-load", done);
    })),
    openInPane: () => {}, autofillCore: () => "", agentViewSource: () => "", pointerSource: () => "/* pointer */",
    runAutoApplyOnPane: async () => ({ ok: false, reason: "not-a-form", filled: 0, left: [] }),
    sendProgress: (info) => progress.push(Object.assign({ t: Date.now() - t0 }, JSON.parse(JSON.stringify(info)))),
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: false }),
    isNewPage: () => false, attachResume: async () => false,
    getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : p.startsWith("/api/inbox/status") ? { configured: false } : { hosts: [] }),
    postApp: async (p, b) => {
      if (p !== "/api/autoapply/agent/step") return { ok: true };
      P.brain++;
      const v = String(b.view || "");
      const idx = (re) => Number((re.exec(v) || [])[1] || 0);
      const apply = idx(/^\*?\[(\d+)\]<button role=button>Apply</m);
      const yes = idx(/^\*?\[(\d+)\]<button>No</m);
      const act = apply ? { op: "click", index: apply } : yes ? { op: "click", index: yes } : { op: "scroll", direction: "down" };
      return { ok: true, summary: "Working on it", actions: [act], done: null, cost: 0.01 };
    },
  };
  return { agent: A.createAgent(deps), P, progress };
}
const FINISH = { url: JOB_URL, company: "Acme Inc.", lane: "assisted", autonomous: false, finish: true, finishWhy: "",
                 resume: { entry: null, state: null, samePage: true } };
const LINE = "I can't sign in for you. Sign in or create your Acme account here, then press Autofill and I'll fill in the rest.";

(async () => {
  // ---- 1. Apply -> the chooser -> Apply Manually -> the Create Account page -------------------
  {
    let tForm = 0;
    const { agent, P, progress } = setup({
      onClick: (name, P) => {
        if (name === "Apply") {
          // the chooser comes up in 0.3 s; the "Apply With LinkedIn" frame in it loads for 3 s
          setTimeout(() => { P.page = CHOOSER; P.dialog = "1:129/33"; }, 300);
          setTimeout(() => { P.frameNav(); P.loadingUntil = Date.now() + 3000; }, 200);
        }
        if (name === "Apply Manually") {
          P.go(JOB_URL + "/apply/applyManually", BLANK, 300);
          setTimeout(() => { P.page = CREATE; P.wall = true; tForm = Date.now(); }, 1500);
        }
      },
    });
    const r = await agent.run(1, FINISH);
    const stop = progress.filter((x) => x.state === "stopped").pop() || {};
    assert(r && r.reason === "sign-in", "stopped at the sign-in wall: " + JSON.stringify(r));
    assert(stop.message === LINE, "the Orb's line: " + stop.message);
    assert(P.clicks.join(",") === "Apply,Apply Manually", "Apply, then the shell's Apply Manually: " + P.clicks.join(","));
    assert(P.brain === 1, "one model step (the job page), none after the Apply click: " + P.brain);
    const toManual = P.tClick["Apply Manually"] - P.tClick.Apply;
    assert(toManual < 1500, "Apply Manually within moments of the chooser, not after the 8 s cap: " + toManual + " ms");
    const tStop = Date.now();
    assert(tForm && tStop - tForm < 1000, "the stop as the form is drawn: " + (tStop - tForm) + " ms after it");
    console.log("1. Apply -> stop in " + (tStop - P.tClick.Apply) + " ms (Apply Manually at +" + toManual + " ms, the form at +" + (tForm - P.tClick.Apply) + " ms)");
  }

  // ---- 2. a Sign In dialog a beat after the click, on a page that never falls quiet -----------
  {
    let tDialog = 0;
    const { agent, P } = setup({
      onClick: (name, P) => {
        if (name === "Apply") setTimeout(() => { P.page = SIGNIN_DIALOG; P.dialog = "1:120/30"; P.wall = true; tDialog = Date.now(); }, 700);
      },
    });
    const r = await agent.run(2, FINISH);
    const tStop = Date.now();
    assert(r && r.reason === "sign-in", "stopped: " + JSON.stringify(r));
    assert(P.brain === 1 && P.clicks.join(",") === "Apply", "one model step, one click: " + P.brain + " " + P.clicks.join(","));
    assert(tDialog && tStop - tDialog < 1000, "the stop within moments of the dialog: " + (tStop - tDialog) + " ms");
    console.log("2. Sign In dialog -> stop " + (tStop - tDialog) + " ms after it opened");
  }

  // ---- 3. a dialog that is no sign-in: read at once, not after the cap ------------------------
  {
    const { agent, P } = setup({
      onClick: (name, P) => {
        if (name === "Apply") setTimeout(() => { P.page = QUESTION; P.dialog = "1:40/6"; }, 300);
        if (name === "No") setTimeout(() => { P.page = SIGNIN_DIALOG; P.dialog = "1:120/30"; P.wall = true; }, 300);
      },
    });
    const r = await agent.run(3, FINISH);
    assert(r && r.reason === "sign-in", "stopped: " + JSON.stringify(r));
    const gap = P.tClick.No - P.tClick.Apply;
    assert(P.clicks.join(",") === "Apply,No" && P.brain === 2, "the question went to the model once: " + P.clicks.join(",") + " " + P.brain);
    assert(gap < 2000, "the next step read the dialog at once: " + gap + " ms");
    console.log("3. a question dialog read " + gap + " ms after the click");
  }

  // ---- 4. the in-page check itself is exported and tagged -------------------------------------
  assert(/sj-now/.test(A.PAGE_NOW_JS) && /signInContent/.test(A.PAGE_NOW_JS) && /createAccountSubmitButton/.test(A.PAGE_NOW_JS),
         "PAGE_NOW_JS reads Workday's own sign-in ids");

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log("signin wall speed ok");
  process.exit(0);
})().catch((e) => { console.error(e); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (x) { /* fine */ } process.exit(1); });
