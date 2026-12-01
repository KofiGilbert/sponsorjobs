// The person's turn on a sign-in wall (2026-12-01, NVIDIA and U.S. Bank on Workday), without
// Electron (tests/test_signin_handover.py runs it):
//   1. the agree box of a create-account form is never ticked by the agent: when the brain
//      reaches for it (refused as a consent), the shell points at it, says so in one plain line,
//      watches it, and carries on by itself once the person ticks it;
//   2. the brain reports needs-consent on a create form: the same handover (never "I could not
//      find where" when the box is there); not ticked in time: parked with the same line, and the
//      stop log names the real cause (sign_in_wall);
//   3. no box anywhere: the old "could not find where" line, unchanged;
//   4. "an account already exists" for an account the app's password never knew: the sign-in is
//      handed to the person (the create form's Sign In link, the pointer on the form), and the run
//      carries on once they are signed in; Workday's Candidate Home opens the job again;
//   5. the person already applied on this site (the tracker says so): handed over at once, the
//      saved account is never typed;
//   6. the create form comes back empty after Create Account: stopped at the second time with the
//      real cause, not 20 steps of the same form;
//   7. Workday's own agree box (its automation id) is handed over before anything is typed;
//   8. no mailbox connected: no reset password, no waiting for mail; the sign-in is the person's.
// Made-up values only.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-handover-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_DEBUG = "1";
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_RETRY_MS = "20";
process.env.SJ_AGENT_GUIDE_MS = "10";
process.env.SJ_AGENT_CONSENT_WAIT_S = "1";
process.env.SJ_AGENT_SIGNIN_WAIT_S = "1";
const A = require(path.join(__dirname, "..", "..", "shell-electron", "agent.js"));
const { createAgent, agreeBox, emptyAuthForm, signedInView, isCreateView, authForm } = A;
const assert = (c, m) => { if (!c) throw new Error(m); };

const HOST = "acme.wd1.myworkdayjobs.com";
const URL1 = "https://" + HOST + "/en-US/Careers/job/Remote/Analyst_R1/apply/applyManually";
const AGREE = "Yes, I have read and consent to the terms and conditions";
const EXISTS = "An account already exists for this email address.";
const HEAD = "[Start of page]\n[1]<a>Skip to main content</a>\n[2]<a>careers home</a>\n[3]<button>Back to Job Posting</button>\nAnalyst\n";
// Workday's create form: email, password, verify, the agree box, Create Account, the Sign In link.
const create = (o) => {
  o = o || {};
  const f = o.filled ? "(filled)" : "";
  return "Title: Create Account\n" + HEAD + "Create Account\n"
    + "[4]<input type=text label=\"Email Address\" value=\"" + f + "\" required>\n"
    + "[5]<input type=password label=\"Password\" value=\"" + f + "\" required>\n"
    + "[6]<input type=password label=\"Verify New Password\" value=\"" + f + "\" required>\n"
    + (o.error ? "Error: " + o.error + "\n" : "")
    + (o.box === false ? "" : "[7]<checkbox label=\"" + AGREE + "\" checked=" + (o.ticked ? "true" : "false") + ">\n")
    + "[8]<button role=button>Create Account</button>\nAlready have an account?\n[9]<button>Sign In</button>\n[End of page]";
};
const SIGNIN = "Title: Sign In\n" + HEAD + "Sign In\n[4]<input type=text label=\"Email Address\" value=\"\" required>\n"
  + "[5]<input type=password label=\"Password\" value=\"\" required>\n[6]<button role=button>Sign In</button>\nDon't have an account yet?\n"
  + "[7]<button>Create Account</button>\n[8]<button>Forgot your password?</button>\n[End of page]";
const SIGNIN_ONLY = SIGNIN.replace("Don't have an account yet?\n[7]<button>Create Account</button>\n", "");
const INSIDE = "Title: My Information\n" + HEAD + "My Information\n[4]<input type=text label=\"First Name\" value=\"\" required>\n"
  + "[5]<input type=text label=\"Last Name\" value=\"\" required>\n[6]<input type=text label=\"Phone\" value=\"\" required>\n[7]<button>Save and Continue</button>\n[End of page]";
const HOME = "Title: Candidate Home\n[Start of page]\n[1]<a>Skip to main content</a>\n[2]<button>Search for Jobs</button>\nCandidate Home\nMy Applications\n[End of page]";

// A pane whose page is a small state machine. ``P.page`` is the view; the agree box's ticked
// state is ``P.ticked``; ``P.onPoll`` runs on each look the shell takes while it waits.
function setup(first, onClick, brain, o) {
  o = o || {};
  const P = { page: first, clicks: [], ticked: false, lit: [], said: [], polls: 0, opened: [], handing: "" };
  const look = () => { if (P.handing) { P.polls++; if (o.onPoll) o.onPoll(P); } };
  const wc = {
    getURL: () => URL1, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
    reload: () => {}, navigationHistory: { canGoBack: () => false },
    executeJavaScript: async (expr) => {
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("__tailorQuiet")) return "5000|complete|";
      if (expr.includes("pageSignature")) return { labels: ["Email"], blocker: /type=password/.test(P.page) ? "auth" : "" };
      if (expr.includes("termsItems")) return [];
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("pageShape")) return { fields: 3, buttons: 3, skeleton: false, words: 80 };
      if (expr.includes("TailorAutofill.leftover()")) return null;
      if (expr.includes("readErrors")) return [];
      if (expr.includes("needsList")) return 0;
      if (expr.includes("TailorAgent.has(")) return !!o.workday && /createAccountCheckbox/.test(expr) && !P.ticked && /<checkbox/.test(P.page);
      if (expr.includes("!!window.TailorPointer")) return true;
      if (expr.includes("TailorPointer.at(")) { P.said.push(JSON.parse(/at\(el, ("(?:[^"\\]|\\.)*")\)/.exec(expr)[1])); return true; }
      if (expr.includes("sj-checked")) { look(); return /<checkbox/.test(P.page) ? P.ticked : null; }
      if (expr.includes("sj-highlight")) { P.lit.push(Number(/element\((\d+)\)/.exec(expr)[1])); return true; }
      if (expr.includes("TailorAgent.view(")) {
        look();
        const page = P.ticked ? P.page.replace("checked=false", "checked=true") : P.page;
        return { text: "URL: " + URL1 + "\n" + page };
      }
      if (expr.includes("resumeInputOpen")) return false;
      if (expr.includes("TailorAgent.element(")) {
        const i = Number((/TailorAgent\.element\((\d+)\)/.exec(expr) || [])[1]);
        const ln = P.page.split("\n").find((l) => new RegExp("^\\*?\\[" + i + "\\]<").test(l)) || "";
        return /<(button|a)\b/.test(ln) ? A.lineName(ln) : "";
      }
      if (expr.includes("TailorAgent.act(")) {
        const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
        if (a.op === "click") { P.clicks.push(a.index + ":" + (/^Title: (.*)$/m.exec(P.page) || [])[1]); const next = onClick(a.index, P); if (next) P.page = next; }
        if (a.op === "type") P.typed = (P.typed || 0) + 1;
        return { ok: true, note: "", changed: true };
      }
      return true;
    },
  };
  const posts = [], progress = [], gets = [], pane = { webContents: wc };
  const deps = {
    noPolling: true, getPane: () => pane, waitPaneLoad: async () => {},
    openInPane: (u) => { P.opened.push(u); if (o.onOpen) { const nx = o.onOpen(u, P); if (nx) P.page = nx; } },
    autofillCore: () => "", agentViewSource: () => "", pointerSource: () => "/* pointer */",
    runAutoApplyOnPane: async () => ({ ok: true, filled: 0, left: [] }),
    sendProgress: (info) => {
      progress.push(JSON.parse(JSON.stringify(info)));
      if (info.state === "guide" && info.handover) P.handing = info.handover;
      else if (info.state !== "guide") P.handing = "";
    },
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: false }),
    isNewPage: () => false, attachResume: async () => false,
    getApp: async (p) => {
      gets.push(p);
      if (p.startsWith("/api/autoapply/agent/parked")) return { ok: true, parked: [] };
      if (p.startsWith("/api/inbox/status")) return { configured: o.mailbox !== false };
      if (p.startsWith("/api/autoapply/agent/portal-account")) return { ok: true, exists: true, confirmed: false, known_account: !!o.known };
      return { hosts: [HOST] };
    },
    postApp: async (p, b) => {
      posts.push([p, b]);
      if (p === "/api/autoapply/agent/step") return brain(P, b, posts);
      if (p === "/api/autoapply/agent/portal-account") return b.confirm ? { ok: true, confirmed: true } : { ok: true, created: o.created !== false };
      if (p === "/api/autoapply/agent/ask") return { ok: false, reason: "stopped" };
      return { ok: true };
    },
  };
  return { agent: createAgent(deps), posts, progress, gets, P };
}
const ok = (actions, extra) => Object.assign({ ok: true, summary: "Working on it", actions, done: null, cost: 0.01 }, extra || {});
const stop = () => ok([], { done: { outcome: "blocked", reason: "captcha" } });       // ends a run
const steps = (posts) => posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);
const parkMsg = (posts) => ((posts.filter(([p]) => p === "/api/autoapply/agent/park").pop() || [])[1] || {}).message || "";
const stopEvents = (posts) => posts.filter(([p]) => p === "/api/autoapply/stoplog").map(([, b]) => b.events[0]);
const title = (P) => (/^Title: (.*)$/m.exec(P.page) || [])[1];
const guides = (progress) => progress.filter((x) => x.state === "guide" && x.handover);
const TYPE3 = [{ op: "type", index: 4, placeholder: "portal_email", sensitive: true, text: "(secret)" },
               { op: "type", index: 5, placeholder: "portal_password", sensitive: true, text: "(secret)" },
               { op: "type", index: 6, placeholder: "portal_password", sensitive: true, text: "(secret)" }];
const CONSENT = "Acme needs you to agree to its terms to create your account. Tick the box I'm pointing at and I'll carry on.";
const CONSENT_PARK = "Acme needs you to agree to its terms to create your account. Tick the box I'm pointing at, then press Continue.";
const SIGNIN_LINE = "Sign in to your Acme account and I'll carry on.";

(async () => {
  // ---- 0. the pure decisions -----------------------------------------------------------------
  {
    const c = create();
    assert(isCreateView(c) && authForm(c).button === 8, "a create form, its own button [8]: " + JSON.stringify(authForm(c)));
    assert(JSON.stringify(agreeBox(c, null)) === JSON.stringify({ index: 7, label: AGREE }), "the one unticked box of a create form: " + JSON.stringify(agreeBox(c, null)));
    assert(agreeBox(create({ ticked: true }), null) === null, "never a ticked box");
    assert(agreeBox(SIGNIN, null) === null && agreeBox(INSIDE, null) === null, "no box, no handover");
    const two = c.replace("[8]<button", "[10]<checkbox label=\"Send me job alerts\" checked=false>\n[8]<button");
    assert(agreeBox(two, null) === null, "two unticked boxes and no word from the brain: not guessed");
    assert(agreeBox(two, { index: 7, label: "" }).index === 7, "the brain's own box decides");
    assert(agreeBox(two.replace("[7]<checkbox", "[11]<checkbox"), { index: 7, label: AGREE }).index === 11, "found again by its label after a redraw");
    assert(emptyAuthForm(c) && !emptyAuthForm(create({ filled: true })) && !emptyAuthForm(INSIDE), "an empty create form is read as one");
    assert(signedInView(INSIDE) && signedInView(HOME) && !signedInView(SIGNIN) && !signedInView(c), "signed in: no password box");
    // Workday's sign-in chooser (NVIDIA, 2026-12-01): no password box yet, and not signed in
    const CHOOSER = "Title: CAREERS AT NVIDIA\n[Start of page]\n[1]<a>Skip to main content</a>\n[2]<button>Sign In</button>\n[3]<button>Home</button>\n"
      + "[4]<button>Back to Job Posting</button>\nSign In\n[5]<button>Sign in with Google</button>\n[6]<button>Sign in with LinkedIn</button>\nOR\n[7]<button>Sign in with email</button>\n[End of page]";
    assert(!signedInView(CHOOSER), "the sign-in chooser is not signed in");
    assert(A.signinTarget(CHOOSER) === 7 && A.signinTarget(SIGNIN) === 4, "the pointer goes to the way in by email, or the form's email box");
    assert(!signedInView("Title: x\n[Start of page]\n[1]<button>Sign In</button>\n[2]<button>Home</button>\n[End of page]"), "a page still loading under the Sign In header is not signed in");
    assert(!signedInView(HOME.replace("\nCandidate Home\n", "\nPlease verify your account\n")) && !signedInView(""), "a verification page is not signed in");
    assert(A.consentLine("Acme", true) === CONSENT && A.consentParkLine("Acme", true) === CONSENT_PARK, A.consentLine("Acme", true));
    assert(A.consentLine("", false) === "This site needs you to agree to its terms to apply. Tick the box I'm pointing at and I'll carry on.", A.consentLine("", false));
    assert(A.consentPoint("Acme") === "Tick this to agree to Acme's terms", A.consentPoint("Acme"));
    assert(A.signinLine("Acme") === SIGNIN_LINE && A.signinParkLine("Acme") === "Sign in to your Acme account, then press Continue.", A.signinLine("Acme"));
    assert(A.createLoopLine("Acme", true) === "Acme's create-account form came back empty twice: its agree box was not ticked. Tick it and create the account on the page, then press Continue.",
      A.createLoopLine("Acme", true));
    assert(A.createLoopLine("", false) === "The create-account form came back empty twice and the site did not say why. Fill it and create the account on the page, then press Continue.",
      A.createLoopLine("", false));
    for (const s of [CONSENT, CONSENT_PARK, SIGNIN_LINE, A.createLoopLine("Acme", true)]) assert(!/[–—]/.test(s), "no dashes: " + s);
    assert(A.blockedMessage("needs-consent") === "This site needs you to accept its terms to apply, and I could not find where. Have a look at the page.", "the not-found line stays");
  }

  // ---- 1. the brain reaches for the agree box: handed over, watched, carried on --------------
  {
    let n = 0;
    const onClick = (i, P) => (title(P) === "Create Account" && i === 8 ? (P.ticked ? INSIDE : create()) : "");
    const brain = (P) => {
      n++;
      if (title(P) === "My Information") return stop();
      // the engine took the click on [7] out (a consent: the person's) and said so
      if (n === 1) return ok(TYPE3, { rejected: [{ index: 7, label: AGREE, hard: "5" }], observations: ["Your click on [7] was not done: a consent"] });
      return ok([{ op: "click", index: 8 }]);
    };
    const { agent, posts, progress, P } = setup(create(), onClick, brain, { onPoll: (P) => { if (P.handing === "consent" && P.polls >= 3) P.ticked = true; } });
    await agent.run(1, { url: URL1, company: "Acme" });
    const g = guides(progress);
    assert(g.length === 1 && g[0].message === CONSENT && g[0].handover === "consent", "one handover, the plain line: " + JSON.stringify(g.map((x) => x.message)));
    assert(P.lit.includes(7) && P.said.includes("Tick this to agree to Acme's terms"), "the box lit and pointed at: " + JSON.stringify({ lit: P.lit, said: P.said }));
    assert(!P.clicks.some((c) => c.startsWith("7:")), "the agent never clicked the box: " + P.clicks.join(", "));
    assert(title(P) === "My Information" && P.clicks.join() === "8:Create Account", "carried on and created the account after the tick: " + P.clicks.join(", ") + " -> " + title(P));
    assert(steps(posts).some((b) => JSON.stringify(b.nudges || []).includes("The person ticked the site's agree box themselves")), "the brain is told the person ticked it");
    assert(progress.some((x) => x.state === "running" && x.message === "Thanks. Carrying on"), "the bar says it carries on");
    assert(!progress.some((x) => /could not find where/.test(x.message || "")), "never 'could not find where'");
    assert(steps(posts).length === 3, "three brain steps, not 14: " + steps(posts).length);
  }

  // ---- 2. needs-consent on a create form, never ticked: parked with the same line ------------
  {
    const brain = (P) => (title(P) === "Create Account" ? ok([], { done: { outcome: "blocked", reason: "needs-consent" }, evaluation: "Checkbox click was refused as a consent hard limit; page unchanged." }) : stop());
    const { agent, posts, progress, P } = setup(create({ filled: true }), () => "", brain);
    const r = await agent.run(2, { url: URL1, company: "Acme" });
    assert(r.parked && r.kind === "person", "parked: " + JSON.stringify(r));
    assert(guides(progress).length === 1 && guides(progress)[0].message === CONSENT, "handed over first: " + JSON.stringify(guides(progress).map((x) => x.message)));
    assert(parkMsg(posts) === CONSENT_PARK, "then parked with the same line: " + parkMsg(posts));
    assert(P.lit.includes(7) && !P.clicks.length, "pointed at the box, clicked nothing: " + P.clicks.join(", "));
    const ev = stopEvents(posts).pop() || {};
    assert(ev.type === "sign_in_wall" && /agree box/.test(ev.reason) && !/refused as a consent hard limit/.test(ev.reason), "the stop log names the real cause: " + JSON.stringify(ev));
  }

  // ---- 3. no box anywhere: the old line ------------------------------------------------------
  {
    const brain = () => ok([], { done: { outcome: "blocked", reason: "needs-consent" } });
    const { agent, progress, P } = setup(INSIDE, () => "", brain);
    const r = await agent.run(3, { url: URL1, company: "Acme" });
    const last = progress[progress.length - 1] || {};
    assert(r.reason === "needs-consent" && last.message === A.blockedMessage("needs-consent"), "the not-found line when nothing was found: " + last.message);
    assert(!guides(progress).length && !P.lit.length, "no handover without a box");
  }

  // ---- 4. "already exists" for an account the app never knew: the sign-in is the person's ----
  {
    const onClick = (i, P) => {
      if (title(P) === "Create Account" && i === 8) return create({ filled: true, error: EXISTS, box: false });
      if (title(P) === "Create Account" && i === 9) return SIGNIN;
      return "";
    };
    let n = 0;
    const brain = (P) => (title(P) === "My Information" || ++n > 6 ? stop() : ok(TYPE3.concat([{ op: "click", index: 8 }])));
    const { agent, posts, progress, P } = setup(create({ box: false }), onClick, brain,
      { onPoll: (P) => { if (P.handing === "sign_in" && P.polls >= 3) P.page = HOME; }, onOpen: (u, P) => (title(P) === "Candidate Home" ? INSIDE : "") });
    await agent.run(4, { url: URL1, company: "Acme" });
    assert(P.clicks.join() === "8:Create Account,9:Create Account", "Create once, then the form's Sign In link, nothing else: " + P.clicks.join(", "));
    const g = guides(progress);
    assert(g.length === 1 && g[0].message === SIGNIN_LINE && g[0].handover === "sign_in", "the sign-in handed over: " + JSON.stringify(g.map((x) => x.message)));
    assert(P.lit.includes(4) && P.said.includes("Sign in here"), "the pointer on the sign-in form: " + JSON.stringify({ lit: P.lit, said: P.said }));
    assert(P.opened.includes(URL1) && title(P) === "My Information", "Candidate Home: the job's Apply again, and on: " + JSON.stringify(P.opened) + " " + title(P));
    assert(!steps(posts).some((b) => /Sign In/.test(String(b.view || "").split("\n")[1] || "")), "the brain never saw the sign-in form");
    assert(!P.clicks.some((c) => /Forgot|^8:Sign In/.test(c)), "no reset, no sign-in with a password the app does not have");
    assert(steps(posts).some((b) => JSON.stringify(b.nudges || []).includes("The person signed in to their own account")), "the brain is told");
  }

  // ---- 5. the person already applied on this site: handed over at once -----------------------
  {
    const brain = (P) => (title(P) === "My Information" ? stop() : ok([{ op: "type", index: 4, placeholder: "portal_email", sensitive: true, text: "(secret)" }]));
    const { agent, posts, progress, gets, P } = setup(SIGNIN, () => "", brain, { known: true, onPoll: (P) => { if (P.handing === "sign_in" && P.polls >= 2) P.page = INSIDE; } });
    await agent.run(5, { url: URL1, company: "Acme" });
    assert(gets.some((g) => g.startsWith("/api/autoapply/agent/portal-account?host=" + HOST) && g.includes("record_id=5")), "asked the engine about this site: " + JSON.stringify(gets));
    assert(guides(progress).length === 1 && guides(progress)[0].message === SIGNIN_LINE, "handed over at once");
    assert(!P.typed && !P.clicks.length && title(P) === "My Information", "the saved account never typed, nothing clicked: " + P.typed + " " + P.clicks.join(", "));
    assert(!steps(posts).some((b) => /type=password/.test(String(b.view || ""))), "no brain step on the sign-in form");
  }

  // ---- 6. the create form comes back empty: stopped at the second time -----------------------
  {
    const onClick = (i, P) => (title(P) === "Create Account" && i === 8 ? create({ box: false }) : "");
    const brain = () => ok(TYPE3.concat([{ op: "click", index: 8 }]));
    const { agent, posts, P } = setup(create({ box: false }), onClick, brain);
    const r = await agent.run(6, { url: URL1, company: "Acme" });
    assert(r.parked && parkMsg(posts) === A.createLoopLine("Acme", false), "parked with the real cause: " + parkMsg(posts));
    assert(P.clicks.filter((c) => c === "8:Create Account").length === 2, "two creates, not twenty: " + P.clicks.join(", "));
    const ev = stopEvents(posts).pop() || {};
    assert(ev.type === "sign_in_wall" && /came back empty twice/.test(ev.reason), "logged as a sign-in wall: " + JSON.stringify(ev));
  }
  {
    // with the agree box: handed over after the first empty form; the site clears it again ->
    // the second time stops, naming the box
    const onClick = (i, P) => { if (title(P) === "Create Account" && i === 8) { P.ticked = false; return create(); } return ""; };
    const brain = () => ok(TYPE3.concat([{ op: "click", index: 8 }]));
    const { agent, posts, progress, P } = setup(create(), onClick, brain, { onPoll: (P) => { if (P.handing === "consent" && P.polls >= 2) P.ticked = true; } });
    const r = await agent.run(7, { url: URL1, company: "Acme" });
    assert(r.parked && parkMsg(posts) === A.createLoopLine("Acme", true), "the box named: " + parkMsg(posts));
    assert(guides(progress).length === 1, "one handover between: " + guides(progress).length);
    assert(P.clicks.filter((c) => c === "8:Create Account").length === 2 && !P.clicks.some((c) => c.startsWith("7:")), P.clicks.join(", "));
  }

  // ---- 7. Workday's own agree box: handed over before anything is typed ----------------------
  {
    const onClick = (i, P) => (title(P) === "Create Account" && i === 8 && P.ticked ? INSIDE : "");
    const brain = (P) => (title(P) === "My Information" ? stop() : ok(TYPE3.concat([{ op: "click", index: 8 }])));
    const { agent, posts, progress, P } = setup(create(), onClick, brain, { workday: true, onPoll: (P) => { if (P.handing === "consent" && P.polls >= 2) P.ticked = true; } });
    await agent.run(8, { url: URL1, company: "Acme" });
    const firstGuide = progress.findIndex((x) => x.state === "guide" && x.handover === "consent");
    assert(firstGuide >= 0, "handed over");
    assert(steps(posts).length === 2 && title(P) === "My Information", "the first brain step came after the tick: " + steps(posts).length + " " + title(P));
    assert(/checked=true/.test(steps(posts)[0].view), "the brain saw the box ticked by the person");
  }

  // ---- 8. no mailbox: no reset, no wait for mail; the sign-in is the person's -----------------
  {
    const bad = SIGNIN_ONLY.replace("Sign In\n[4]", "Sign In\nError: Invalid credentials\n[4]");
    const onClick = (i, P) => (title(P) === "Sign In" && i === 6 ? bad : title(P) === "Sign In" && i === 8 ? "Title: Forgot Password\n[1]<button>x</button>" : "");
    const SIGN2 = [{ op: "type", index: 4, placeholder: "portal_email", sensitive: true, text: "(secret)" },
                   { op: "type", index: 5, placeholder: "portal_password", sensitive: true, text: "(secret)" }, { op: "click", index: 6 }];
    const brain = (P) => (title(P) === "My Information" ? stop() : ok(SIGN2));
    const { agent, posts, progress, P } = setup(SIGNIN_ONLY, onClick, brain,
      { mailbox: false, onPoll: (P) => { if (P.handing === "sign_in" && P.polls >= 2) P.page = INSIDE; } });
    await agent.run(9, { url: URL1, company: "Acme" });
    assert(!P.clicks.some((c) => c.startsWith("8:")), "Forgot password never clicked: " + P.clicks.join(", "));
    assert(guides(progress).some((x) => x.message === SIGNIN_LINE), "the sign-in handed over");
    assert(!stopEvents(posts).some((e) => /waiting for the site's email/.test(e.reason || "")) && !progress.some((x) => /Waiting for the site's email/.test(x.message || "")), "never waits for mail");
    assert(title(P) === "My Information", "carried on: " + title(P));
  }
  {
    // the brain itself reports await_email with no mailbox: parked with a plain line
    const brain = () => ok([], { done: { outcome: "await_email", reason: "code" } });
    const { agent, posts } = setup(INSIDE, () => "", brain, { mailbox: false });
    const r = await agent.run(10, { url: URL1, company: "Acme" });
    assert(r.parked && parkMsg(posts) === "Acme emailed you a code. Type it on the page, then press Continue.", parkMsg(posts));
    assert(!posts.some(([p]) => p === "/api/inbox/await"), "the inbox is never asked");
  }
  console.log("ok");
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
