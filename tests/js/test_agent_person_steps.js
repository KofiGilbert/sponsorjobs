// The person's steps inside the agent loop (2026-12-10, Walmart's "Contact details" page: the agent
// typed the email five times, pressed Continue three times on one page, and the bar said "Email
// address: this one's yours."). Run by tests/test_person_steps.py.
//
// Part A reads the SAVED Walmart page (tests/fixtures/forms/walmart_contact_details.html) with the
// real engine and agent view in headless Chromium: the email-first page is found, the site's own
// error is read, and the page before and after the press is the same form. Part B drives the agent
// loop (shell-electron/agent.js) on those very views, without Electron, with a scripted brain:
//   1. the email-first page: the run ends before any model step, nothing typed, nothing pressed;
//   2. a forward button is pressed once per page: an error after it ends the run with the site's
//      words; a page that stays put holds the second press and ends the run;
//   3. a box for a code: "<Site> emailed you a code. Enter it here; it expires soon.", at the start
//      of a step and right after a press;
//   plus the saved "always accept" terms answer (never on the email page, and in the list when it
//   fires), Accept / I agree buttons, a social sign-in with no other way in, and the "What I did"
//   list (runlog.didLines) with what the site showed after each press.
// Never touches a real site: one local static server. Made-up values only.
"use strict";
const os = require("os");
const fs = require("fs");
const http = require("http");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-person-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_DEBUG = "1";
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_RETRY_MS = "20";
process.env.SJ_AGENT_GUIDE_MS = "10";
process.env.SJ_AGENT_CONSENT_WAIT_S = "1";
process.env.SJ_AGENT_SIGNIN_WAIT_S = "1";
const ROOT = path.resolve(__dirname, "..", "..");
const A = require(path.join(ROOT, "shell-electron", "agent.js"));
const R = require(path.join(ROOT, "shell-electron", "runlog.js"));
const { createAgent } = A;
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const AGENT_VIEW = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const FIXTURES = path.join(ROOT, "tests", "fixtures", "forms");
const assert = (c, m) => { if (!c) throw new Error(m); };
let passed = 0;
const check = (c, m) => { assert(c, m); passed++; };

function findPlaywright() {
  const cands = [process.env.SJ_PLAYWRIGHT_DIR,
                 path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                 path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")];
  for (const c of cands) { if (c && fs.existsSync(path.join(c, "package.json"))) return require(c); }
  throw new Error("playwright not found (shell-electron devDependency)");
}
function serve(dir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const f = path.join(dir, path.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^[/\\]+/, ""));
      if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

const WURL = "https://careers.walmart.com/us/en/jobs/contact-details?from=%2Fus%2Fen%2Fjobs%2Fapply&lang=en&country=us";
const JOB_URL = "https://careers.walmart.com/us/en/jobs/R-0000001";
const ERR = "Invalid input. Please check your information and try again.";
const CODE_LINE = "Walmart emailed you a code. Enter it here; it expires soon.";
// the view without its URL line: the fake pane puts its own on
const body = (t) => String(t || "").replace(/^URL: .*\n/, "");
const idxOf = (text, re) => Number(((text.split("\n").find((l) => re.test(l)) || "").match(/^\*?\[(\d+)\]/) || [])[1]) || 0;

// ------------------------------------------------------------------ part A: the saved page
async function readSavedPage() {
  const srv = await serve(FIXTURES);
  const base = "http://127.0.0.1:" + srv.address().port + "/";
  const { chromium } = findPlaywright();
  const browser = await chromium.launch();
  const out = {};
  try {
    const page = await browser.newPage();
    await page.goto(base + "walmart_contact_details.html");
    await page.evaluate(CORE);
    await page.evaluate(AGENT_VIEW);
    // as saved: after one Continue, the site's error under the email box
    out.es = await page.evaluate("(() => { const e = window.TailorAutofill.emailStep(); return e ? { ref: !!e.ref, tick: !!e.tick } : null; })()");
    out.says = await page.evaluate("window.TailorAutofill.siteSaysOf(document.getElementById('email'))");
    out.errView = (await page.evaluate("window.TailorAgent.view()")).text;
    out.errRead = await page.evaluate("window.TailorAgent.readErrors()");
    // the same page before the press: no error, no mark
    await page.evaluate("document.querySelector('[role=alert]').remove(); document.getElementById('email').removeAttribute('aria-invalid')");
    out.okView = (await page.evaluate("window.TailorAgent.view()")).text;
    out.okRead = await page.evaluate("window.TailorAgent.readErrors()");
    out.okSays = await page.evaluate("window.TailorAutofill.siteSaysOf(document.getElementById('email'))");
    // a code screen in the same frame (made up: Walmart's own was never reached)
    await page.evaluate(`document.querySelector("main").innerHTML = '<h1>Check your email</h1><p>We sent a 6-digit code to your email.</p>'
      + '<form><label for="otp">Enter code</label><input id="otp" type="text" autocomplete="one-time-code"><button type="submit">Verify</button></form>'`);
    out.codeView = (await page.evaluate("window.TailorAgent.view()")).text;
  } finally {
    await browser.close();
    srv.close();
  }
  return out;
}

// ------------------------------------------------------------------ part B: the fake pane
function setup(first, onClick, brain, o) {
  o = o || {};
  const P = { page: first, url: o.url || WURL, clicks: [], typed: [], errors: [], personKind: "", terms: [], said: [], fills: 0 };
  const wc = {
    getURL: () => P.url, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
    reload: () => {}, navigationHistory: { canGoBack: () => false },
    executeJavaScript: async (expr) => {
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("__tailorQuiet")) return "5000|complete|";
      if (expr.includes("pageSignature")) return { labels: ["Email"], blocker: "" };
      if (expr.includes("input[type=password]")) return P.personKind;          // PERSON_PAGE_JS
      if (expr.includes("termsItems")) { const t = P.terms; if (P.termsOnce) P.terms = []; return t; }      // a ticked box is not listed again
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("pageShape")) return { fields: 2, buttons: 3, skeleton: false, words: 80 };
      if (expr.includes("TailorAutofill.leftover()")) return null;
      if (expr.includes("readErrors")) return P.errors;
      if (expr.includes("needsList")) return 0;
      if (expr.includes("TailorAgent.has(")) return false;
      if (expr.includes("!!window.TailorPointer")) return true;
      if (expr.includes("TailorPointer.at(")) { P.said.push(expr.slice(0, 200)); return true; }
      if (expr.includes("TailorAgent.view(")) return { text: "URL: " + P.url + "\n" + P.page };
      if (expr.includes("resumeInputOpen")) return false;
      if (expr.includes("TailorAgent.element(")) {
        const i = Number((/TailorAgent\.element\((\d+)\)/.exec(expr) || [])[1]);
        const ln = P.page.split("\n").find((l) => new RegExp("^\\*?\\[" + i + "\\]<").test(l)) || "";
        return /<(button|a)\b/.test(ln) ? A.lineName(ln) : "";
      }
      if (expr.includes("TailorAgent.act(")) {
        const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
        if (a.op === "click") { P.clicks.push(a.index); const next = onClick(a.index, P); if (next) P.page = next; }
        if (a.op === "type") P.typed.push(a.index + ":" + (a.placeholder ? "{{" + a.placeholder + "}}" : a.text));
        return { ok: true, note: "", changed: true };
      }
      return true;
    },
  };
  const posts = [], progress = [], pane = { webContents: wc };
  const deps = {
    noPolling: true, getPane: () => pane, waitPaneLoad: async () => {},
    openInPane: () => {}, autofillCore: () => "", agentViewSource: () => "", pointerSource: () => "/* pointer */",
    runAutoApplyOnPane: async () => { P.fills++; return o.fill ? o.fill(P) : { ok: true, filled: 0, left: [] }; },
    sendProgress: (info) => progress.push(JSON.parse(JSON.stringify(info))),
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: false }),
    isNewPage: () => false, attachResume: async () => false,
    getApp: async (p) => {
      if (p.startsWith("/api/autoapply/agent/parked")) return { ok: true, parked: [] };
      if (p.startsWith("/api/inbox/status")) return { configured: false };
      if (p.startsWith("/api/autoapply/agent/portal-account")) return { ok: true, exists: false, confirmed: false, known_account: false };
      return { hosts: [] };
    },
    postApp: async (p, b) => {
      posts.push([p, b]);
      if (p === "/api/autoapply/agent/step") return brain(P, b, posts);
      if (p === "/api/autoapply/agent/terms") return { ok: true, decision: "accept", via: "always" };     // the saved yes
      if (p === "/api/autoapply/agent/ask") return { ok: false, reason: "stopped" };
      return { ok: true };
    },
  };
  return { agent: createAgent(deps), posts, progress, P };
}
const ok = (actions, extra) => Object.assign({ ok: true, summary: "Working on it", actions, done: null, cost: 0.01 }, extra || {});
const stop = () => ok([], { done: { outcome: "blocked", reason: "captcha" } });
const steps = (posts) => posts.filter(([p]) => p === "/api/autoapply/agent/step");
const FIN = { url: JOB_URL, company: "Walmart", finish: true, resume: { entry: null, state: null, samePage: true } };
const lastLine = (progress) => ((progress.filter((x) => x.message).pop()) || {}).message || "";
const EMAIL_STEP = { ok: false, reason: "email-step", email_step: { host: "careers.walmart.com", state: "ask", tick: false }, page: 2 };

(async () => {
  // ---- pure decisions ----------------------------------------------------------------------
  for (const n of ["Continue", "Next", "Save and Continue", "Submit", "Submit application", "Create Account", "Review"]) check(A.isForward(n), "forward: " + n);
  for (const n of ["Save", "Apply", "Read more", "Add another", "Back", "Upload"]) check(!A.isForward(n), "not forward: " + n);
  for (const l of ['[4]<input type=text label="Verification code" value="">', '[4]<input type=text label="Enter the code" value="">',
                   '[4]<input type=text label="Security Code" value="">', '[4]<input type=text label="One-time passcode" value="">']) {
    check(A.codeScreen("Title: x\n" + l) && A.codeScreen("Title: x\n" + l).index === 4, "a code box: " + l);
  }
  check(A.codeScreen("We've sent a code to your email.\n[4]<input type=text label=\"Code\" value=\"\">").index === 4, "a 'Code' box under 'we sent a code'");
  check(A.codeScreen("We sent a verification code to your email.\n[3]<button>Resend</button>").index === 0, "the page says it sent one, no box named");
  for (const l of ['[4]<input type=text label="Zip code" value="">', '[4]<input type=text label="Promo code" value="">',
                   '[4]<input type=text label="Country code" value="">', '[4]<input type=text label="Postal Code" value="">', '[4]<input type=text label="Email address" value="">']) {
    check(A.codeScreen("Title: x\n" + l) === null, "not a code box: " + l);
  }
  check(A.siteLabel("", WURL) === "Walmart" && A.siteLabel("", "https://acme.wd1.myworkdayjobs.com/x") === "Acme"
        && A.siteLabel("Walmart Inc.", "") === "Walmart" && A.siteLabel("", "https://boards.greenhouse.io/x") === "The site", "site names");
  check(A.codeLine("Walmart") === CODE_LINE, A.codeLine("Walmart"));
  check(A.codeLine("Acme", "We texted a code to your phone number ending in 42.") === "Acme sent a code to your phone. Enter it here; it expires soon.", "a texted code says phone");
  check(A.codeLine("Acme", "We emailed a code. Or we can send an SMS instead.") === "Acme emailed you a code. Enter it here; it expires soon.", "mail wins when both are named");
  check(A.accountKindOfView('[3]<input type=email label="Email" value="">\n[4]<input type=password label="Password" value="">') === "sign-in", "one password box: sign-in");
  check(A.accountKindOfView('[4]<input type=password label="Password" value="">\n[5]<input type=password label="Verify" value="">') === "create-account", "two password boxes: create account");
  check(A.accountKindOfView('[7]<input label="Phone" value="">') === "", "an application form is no account page");
  check(A.personKind(true) === "" && A.personKind("sign-in") === "sign-in", "only the probe's own answers count");
  check(/Do what it says here, then press Autofill\.$/.test(A.accountErrorLine("Acme", "Create Account", "An account already exists.")), A.accountErrorLine("Acme", "Create Account", "An account already exists."));
  check(A.forwardErrorLine("Walmart", "Continue", ERR) === "I pressed Continue once and Walmart showed an error: “" + ERR.replace(/\.$/, "") + ".” Check the page, fix what it names, then press Continue yourself.",
        A.forwardErrorLine("Walmart", "Continue", ERR));
  for (const s of [A.codeLine("Walmart"), A.forwardErrorLine("Walmart", "Continue", ERR), A.forwardStillLine("Walmart", "Next"), A.emailPageLine("Walmart"),
                   A.socialLine("Walmart", "Google"), A.acceptLine("Walmart"), A.codeLine("Acme", "texted"), A.accountErrorLine("Acme", "Create Account", "Taken")]) {
    check(!/[–—]/.test(s) && !/yours\.$/.test(s), "no dashes, never a bare 'yours': " + s);
    check(/\b(press|enter|sign in|type|check|fill|read)\b/i.test(s.split(/[.;]\s/).slice(1).join(" ") || s), "says what to do next: " + s);
  }
  {
    const list = [];
    A.didPush(list, "Typed your email"); A.didPush(list, "Typed your email"); A.didPush(list, "Typed your email"); A.didPush(list, "Pressed Continue once");
    check(JSON.stringify(list) === JSON.stringify(["Typed your email (3 times)", "Pressed Continue once"]), "repeats fold: " + JSON.stringify(list));
    const typed = A.didForAction({ op: "type", index: 11, placeholder: "email", text: "someone@example.com" }, '[11]<input type=text label="Email address" value="">');
    check(typed === "Typed your email" && !/@/.test(typed), "the list never holds a value: " + typed);
    check(A.didForAction({ op: "type", index: 3, text: "made up answer" }, '[3]<input type=text label="Why us?" value="">') === "Typed an answer into “Why us?”", "an answer is named by its box");
  }

  // ---- part A: the saved Walmart page ------------------------------------------------------
  const W = await readSavedPage();
  check(W.es && W.es.ref, "the engine finds the email-first page on the saved Walmart page: " + JSON.stringify(W.es));
  check(W.says.marked === true && W.says.error === ERR, "the site's own words on the email box: " + JSON.stringify(W.says));
  check(W.okSays.marked === false && W.okSays.error === "", "no words before the press: " + JSON.stringify(W.okSays));
  const EMAIL_I = idxOf(W.okView, /<input type=text label="Email address"/);
  const CONT_I = idxOf(W.okView, /<button[^>]*>Continue<\/button>/);
  const BOX_I = idxOf(W.okView, /<checkbox /);
  check(EMAIL_I && CONT_I && BOX_I, "the view lists the email box, the terms box and Continue: " + W.okView);
  check(A.formKey(WURL, W.okView) === A.formKey(WURL, W.errView), "the same form before and after the press (the error is not the form)");
  const errs = W.errRead.map(String);
  check(errs.some((e) => e.includes(ERR)), "readErrors has the site's error: " + JSON.stringify(errs));
  const rep = A.forwardReply({ url: WURL, key: A.formKey(WURL, W.okView), errors: W.okRead.map(String) },
                             { url: WURL, key: A.formKey(WURL, W.errView), errors: errs.map((e) => e.replace(/^error\b[:\s-]*/i, "")), code: !!A.codeScreen(W.errView) });
  check(rep.saw === "error" && rep.text === ERR, "the press is read as an error with the site's words: " + JSON.stringify(rep));
  check(A.codeScreen(W.okView) === null && A.codeScreen(W.errView) === null, "the email page is not a code page");
  const stale = A.forwardReply({ url: WURL, key: "k", errors: [ERR] }, { url: WURL, key: "k", errors: [ERR] });
  check(stale.saw === "nothing", "an error already showing before the press is not the site's reply: " + JSON.stringify(stale));
  const moved = A.forwardReply({ url: WURL, key: "k", errors: [] }, { url: WURL, key: "k2", errors: [ERR] });
  check(moved.saw === "changed", "a press that moved on is a change, even with an error on the new page: " + JSON.stringify(moved));
  const CODE_I = idxOf(W.codeView, /label="Enter code"/);
  check(CODE_I && A.codeScreen(W.codeView) && A.codeScreen(W.codeView).index === CODE_I, "a code box on a real view: " + W.codeView);

  const OK = body(W.okView), BAD = body(W.errView), CODE = body(W.codeView);
  const JOB = "Title: Cashier - Walmart Careers\n[Start of page]\n[1]<a>Skip to main content</a>\nCashier\n[2]<button>Apply</button>\n[End of page]";

  // ---- 1. the email-first page: no model step, nothing typed, nothing pressed ----------------
  {
    const brain = (P) => (/Cashier/.test(P.page) ? ok([{ op: "click", index: 2 }]) : ok([{ op: "type", index: EMAIL_I, placeholder: "email", sensitive: true, text: "(secret)" }, { op: "click", index: CONT_I }]));
    const { agent, posts, P } = setup(JOB, (i, P) => (i === 2 ? OK : ""), brain,
      { url: JOB_URL, fill: (P) => (/Cashier/.test(P.page) ? { ok: false, reason: "no-fields", page: 1 } : EMAIL_STEP) });
    const r = await agent.run(1, FIN);
    check(r.reason === "email-step" && r.handed, "the run ends on the email page: " + JSON.stringify(r));
    check(steps(posts).length === 1, "one model step (the job page's Apply), none on the email page: " + steps(posts).length);
    check(!P.typed.length && P.clicks.join() === "2", "nothing typed, only Apply pressed: " + JSON.stringify({ typed: P.typed, clicks: P.clicks }));
    check(r.did.some((l) => /Walmart's email page\. That page is yours/.test(l)), "the list says so: " + JSON.stringify(r.did));
  }
  // the saved "always accept" never ticks the email page's box
  {
    const brain = () => ok([], { done: { outcome: "blocked", reason: "needs-consent" } });
    const { agent, posts, P } = setup(OK, () => "", brain, { fill: () => ({ ok: true, filled: 0, left: [] }) });
    P.terms = [{ index: BOX_I, title: "Website Terms", kind: "checkbox" }];
    P.personKind = "email-step";
    await agent.run(2, Object.assign({}, FIN, { url: WURL }));
    check(!posts.some(([p]) => p === "/api/autoapply/agent/terms/accepted"), "not accepted on the email page");
    check(!P.clicks.includes(BOX_I), "the box was never pressed: " + P.clicks.join());
  }
  // ...and when it fires on a form page, the list says so
  {
    let n = 0;
    const brain = () => (++n === 1 ? ok([], { done: { outcome: "blocked", reason: "needs-consent" } }) : stop());
    const form = "Title: Application\n[Start of page]\n[1]<input type=text label=\"Phone\" value=\"\">\n[2]<checkbox label=\"I accept the terms\" checked=false>\n[3]<button>Next</button>\n[End of page]";
    const { agent, posts, P } = setup(form, () => "", brain, { url: "https://careers.walmart.com/us/en/jobs/apply/form" });
    P.terms = [{ index: 2, title: "Terms", kind: "checkbox" }];
    P.termsOnce = true;
    const r = await agent.run(3, Object.assign({}, FIN, { url: "https://careers.walmart.com/us/en/jobs/apply/form" }));
    check(posts.some(([p]) => p === "/api/autoapply/agent/terms/accepted"), "accepted on a form page under the saved answer");
    check((r.did || []).some((l) => l === "Ticked Walmart's Terms box (your saved answer: always accept)"), "in the list: " + JSON.stringify(r.did));
  }

  // ---- 2. a forward button once per page ----------------------------------------------------
  {
    // the Walmart run: the email typed, Continue pressed, the site's error -> stopped at once
    let n = 0;
    const brain = () => { n++; return ok([{ op: "type", index: EMAIL_I, placeholder: "email", sensitive: true, text: "(secret)" }, { op: "click", index: CONT_I }]); };
    const { agent, posts, progress, P } = setup(OK, (i, P) => { if (i === CONT_I) { P.page = BAD; P.errors = ["Error: " + ERR]; } return ""; }, brain,
      { fill: () => ({ ok: true, filled: 0, left: [] }) });
    const r = await agent.run(4, Object.assign({}, FIN, { url: WURL }));
    check(P.clicks.filter((i) => i === CONT_I).length === 1, "Continue pressed once: " + P.clicks.join());
    check(steps(posts).length === 1, "no model step after the error: " + steps(posts).length);
    check(r.reason === "site-error" && r.person, "ended as the person's: " + JSON.stringify(r));
    const line = A.forwardErrorLine("Walmart", "Continue", ERR);
    check(progress.some((x) => x.message === line), "the bar names the site's words and what to do: " + lastLine(progress));
    check(r.replies.length === 1 && r.replies[0].saw === "error" && r.replies[0].text === ERR && r.replies[0].button === "Continue", "the site's reply is kept: " + JSON.stringify(r.replies));
    check(JSON.stringify(r.did.slice(0, 4)) === JSON.stringify(["Typed your email", "Pressed Continue once", "Walmart showed an error: “" + ERR + "”", "Stopped so you can fix it"]),
          "What I did: " + JSON.stringify(r.did));
    const lines = R.didLines({ filled: 0, reason: "needs-you" }, { did: r.did, decision: "sent" });
    check(lines[0] === "Typed your email" && lines.includes("Pressed Continue once"), "the run log's list: " + JSON.stringify(lines));
    const ev = R.runFinished({ id: "abcdefghijkm", part: 1, decision: "sent", did: r.did, replies: r.replies }, { ok: false, reason: "needs-you" }, { url: WURL });
    check(ev.detail.replies[0].saw === "error" && ev.detail.did.length === lines.length, "the run log event carries both: " + JSON.stringify(ev.detail));
  }
  {
    // a page that stays put with no error: the second press is held and the run ends
    let n = 0;
    const brain = () => { n++; return n <= 3 ? ok([{ op: "click", index: CONT_I }]) : stop(); };
    const { agent, P, progress } = setup(OK, () => "", brain, { fill: () => ({ ok: true, filled: 0, left: [] }) });
    const r = await agent.run(5, Object.assign({}, FIN, { url: WURL }));
    check(P.clicks.filter((i) => i === CONT_I).length === 1, "pressed once, the second held: " + P.clicks.join());
    check(r.reason === "pressed-once", "ended: " + JSON.stringify(r));
    check(progress.some((x) => x.message === A.forwardStillLine("Walmart", "Continue")), "the bar: " + lastLine(progress));
  }
  {
    // a press that moves on is not held on the next page
    const P2 = "Title: Application\n[Start of page]\n[1]<input type=text label=\"Phone\" value=\"\">\n[2]<button>Continue</button>\n[End of page]";
    let n = 0;
    const brain = (P) => { n++; if (n > 2) return stop(); return ok([{ op: "click", index: /Phone/.test(P.page) ? 2 : CONT_I }]); };
    const { agent, P } = setup(OK, (i, P) => (i === CONT_I && !/Phone/.test(P.page) ? P2 : ""), brain, { fill: () => ({ ok: true, filled: 0, left: [] }) });
    const r = await agent.run(6, Object.assign({}, FIN, { url: WURL }));
    check(P.clicks.length === 2, "one press on each page: " + P.clicks.join());
    check(r.replies[0].saw === "changed", "the first press opened the next page: " + JSON.stringify(r.replies));
  }

  // ---- 3. a box for a code ------------------------------------------------------------------
  {
    // right after the press
    const brain = () => ok([{ op: "click", index: CONT_I }]);
    const { agent, P, progress, posts } = setup(OK, (i, P) => (i === CONT_I ? CODE : ""), brain, { fill: () => ({ ok: true, filled: 0, left: [] }) });
    const r = await agent.run(7, Object.assign({}, FIN, { url: WURL }));
    check(r.reason === "code" && progress.some((x) => x.message === CODE_LINE), "the code line after the press: " + lastLine(progress));
    check(r.replies[0].saw === "code" && steps(posts).length === 1, "one step, the reply is the code box: " + JSON.stringify(r.replies));
    check(!P.typed.length, "nothing typed into the code box");
  }
  {
    // a step that starts on a code page: no model step at all
    const { agent, posts, progress } = setup(CODE, () => "", () => ok([{ op: "type", index: CODE_I, text: "123456" }]), { fill: () => ({ ok: true, filled: 0, left: [] }) });
    const r = await agent.run(8, Object.assign({}, FIN, { url: WURL }));
    check(r.reason === "code" && steps(posts).length === 0 && progress.some((x) => x.message === CODE_LINE), "stopped before the brain: " + JSON.stringify(r));
  }

  // ---- the person's presses held in code ----------------------------------------------------
  {
    const form = "Title: Application\n[Start of page]\n[1]<input type=text label=\"Phone\" value=\"\">\nOur terms\n[2]<button>I Agree</button>\n[3]<button>Next</button>\n[End of page]";
    const { agent, P, progress } = setup(form, () => "", () => ok([{ op: "click", index: 2 }]), { fill: () => ({ ok: true, filled: 0, left: [] }), url: "https://careers.walmart.com/us/en/jobs/apply/form" });
    const r = await agent.run(9, Object.assign({}, FIN, { url: "https://careers.walmart.com/us/en/jobs/apply/form" }));
    check(!P.clicks.includes(2) && r.reason === "needs-consent" && progress.some((x) => x.message === A.acceptLine("Walmart")), "I Agree is never pressed by the brain: " + JSON.stringify(r));
  }
  {
    const signin = "Title: Sign in\n[Start of page]\n[1]<button>Continue with Google</button>\n[End of page]";
    const { agent, P, progress } = setup(signin, () => "", () => ok([{ op: "click", index: 1 }]), { fill: () => ({ ok: true, filled: 0, left: [] }) });
    const r = await agent.run(10, Object.assign({}, FIN, { url: WURL }));
    check(!P.clicks.length && r.reason === "social" && progress.some((x) => x.message === A.socialLine("Walmart", "Google")), "a social sign-in is the person's: " + JSON.stringify(r));
  }

  // ---- the run log keeps the list and the replies, nothing else ------------------------------
  {
    const ev = R.runFinished({ id: "abcdefghijkm", part: 1, decision: "", did: [], replies: [{ button: "Continue", saw: "weird" }, { button: "Next", saw: "nothing", text: "", page: 2 }] },
                             { ok: false, reason: "email-step" }, { url: WURL });
    check(ev.outcome === "email_step" && ev.detail.did[0] === "Found the site's email page. That page is yours, so I stopped there", "a stage-1 email page in the list: " + JSON.stringify(ev.detail.did));
    check(ev.detail.replies.length === 1 && ev.detail.replies[0].saw === "nothing", "only known replies: " + JSON.stringify(ev.detail.replies));
  }
  console.log(passed + " passed, 0 failed");
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); console.log(passed + " passed, 1 failed"); process.exit(1); });
