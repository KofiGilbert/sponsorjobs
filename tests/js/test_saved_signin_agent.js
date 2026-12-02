// Saved sign-ins in the finishing agent (2026-12-02, the owner): at a sign-in wall with a sign-in
// the person saved for the site, the shell signs in once (deps.savedSignin, main.js) and the run
// carries on; a failure hands the page over with an honest line and is never retried; with none
// saved the #389 stop line is unchanged. The page is the same timed fake as
// tests/js/test_signin_wall_speed.js (its setup, copied). Made-up values only; the agent never
// sees a password (savedSignin answers {ok, why, site} only). tests/test_remember_signins.py runs it.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-savedsignin-"));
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
  return { agent: A.createAgent(Object.assign(deps, o.deps || {})), P, progress };
}
const FINISH = { url: JOB_URL, company: "Acme Inc.", lane: "assisted", autonomous: false, finish: true, finishWhy: "",
                 resume: { entry: null, state: null, samePage: true } };
const LINE = "I can't sign in for you. Sign in or create your Acme account here, then press Autofill and I'll fill in the rest.";

const FORM = "Title: My Information\n[Start of page]\nMy Information\n[2]<input type=text label=\"First Name\" value=\"\" required>\n[3]<button>No</button>\n[End of page]";
const apply2Signin = (name, P) => { if (name === "Apply") setTimeout(() => { P.page = SIGNIN_DIALOG; P.dialog = "1:120/30"; P.wall = true; }, 300); };

(async () => {
  // ---- 1. none saved: the #389 stop, word for word ----------------------------------------
  {
    let asked = 0;
    const { agent, progress } = setup({ onClick: apply2Signin, deps: { savedSignin: async () => { asked++; return null; } } });
    const r = await agent.run(1, FINISH);
    const stop = progress.filter((x) => x.state === "stopped").pop() || {};
    assert(r && r.reason === "sign-in", "stopped: " + JSON.stringify(r));
    assert(stop.message === LINE, "the #389 line unchanged: " + stop.message);
    assert(asked >= 1, "the shell was asked for a saved sign-in");
    console.log("1. none saved: the #389 line");
  }
  // ---- 2. saved and it works: signed in once, the run carries on to the form ------------------
  {
    let asked = 0, brainBefore = 0;
    const { agent, P, progress } = setup({
      onClick: (name, P) => {
        apply2Signin(name, P);
        // the form after the sign-in asks one question, whose answer opens the sign-in again
        if (name === "No") setTimeout(() => { P.page = SIGNIN_DIALOG; P.dialog = "1:120/30"; P.wall = true; }, 200);
      },
      deps: { savedSignin: async (wc, url) => {
        asked++;
        assert(/acme\.wd1\.myworkdayjobs\.com/.test(url), "the wall's own address: " + url);
        if (asked > 1) return null;                 // main.js: a sign-in a moment ago worked, the wall is theirs
        brainBefore = P.brain;
        P.page = FORM; P.dialog = ""; P.wall = false;
        return { ok: true, why: "", site: "Acme", host: "acme.wd1.myworkdayjobs.com" };
      } },
    });
    const r = await agent.run(2, FINISH);
    const lines = progress.map((x) => x.message || "");
    assert(lines.includes("Signed in ✓"), "the trail says Signed in: " + JSON.stringify(lines));
    assert(P.brain > brainBefore, "the run carried on after the sign-in (a model step on the form)");
    assert(P.clicks.includes("No"), "the form after the sign-in was worked on: " + P.clicks.join(","));
    assert(asked === 2 && r.reason === "sign-in", "the second wall is the person's: " + asked + " " + JSON.stringify(r));
    const stop = progress.filter((x) => x.state === "stopped").pop() || {};
    assert(stop.message === LINE, "then the #389 line: " + stop.message);
    console.log("2. saved: signed in, carried on");
  }
  // ---- 3. saved but wrong: one try, handed over with an honest line ---------------------------
  for (const [why, want] of [["wrong", "Your saved U.S. Bank password didn't work. Sign in here and I'll update it."],
                             ["captcha", "U.S. Bank wants to check you're a person. Do that here, then press Autofill and I'll fill in the rest."],
                             ["code", "U.S. Bank sent you a code. Enter it here, then press Autofill and I'll fill in the rest."],
                             ["verify", "U.S. Bank wants you to verify your email first. Do that, then press Autofill and I'll fill in the rest."],
                             ["locked", "U.S. Bank says your account is locked. Sign in here once it's open again, and I'll update your saved sign-in."]]) {
    let asked = 0;
    const { agent, P, progress } = setup({ onClick: apply2Signin,
      deps: { savedSignin: async () => { asked++; return { ok: false, why, site: "U.S. Bank", host: "acme.wd1.myworkdayjobs.com" }; } } });
    const r = await agent.run(3, FINISH);
    const stop = progress.filter((x) => x.state === "stopped").pop() || {};
    assert(r && r.reason === "sign-in" && asked === 1, why + ": one try, then stopped: " + asked + " " + JSON.stringify(r));
    assert(stop.message === want, why + ": the line: " + stop.message);
    assert(!P.clicks.some((c) => /forgot|create/i.test(c)), why + ": never Forgot or Create: " + P.clicks.join(","));
    console.log("3. " + why + ": handed over");
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log("saved signin agent ok");
  process.exit(0);
})().catch((e) => { console.error(e); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (x) { /* fine */ } process.exit(1); });
